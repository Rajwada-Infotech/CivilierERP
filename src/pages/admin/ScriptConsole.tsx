import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, Copy, Loader2, Play, Plus, RefreshCw, Save, Square, Trash2, X } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell, SheetMark, type MarkTone } from "@/components/sheet/Sheet";
import { fmtIstDateTime } from "@/lib/istTime";
import { CodeEditor } from "@/components/CodeEditor";
import {
  deleteScript, getHistoryRun, getRun, getConsoleStatus, listHistory, listScripts,
  saveScript, startRun, stopRun,
  type Chunk, type EnvRow, type HistoryRun, type RunStatus, type SavedScript,
} from "@/api/scriptConsoleApi";

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const RULE = "1px solid hsl(var(--foreground))";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-[color,background-color,border-color,transform] duration-100 active:scale-[0.96] active:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed";
const KEY_INK = `${KEY} bg-foreground text-card border border-foreground hover:bg-foreground/85`;
const KEY_LINE = `${KEY} border border-foreground text-foreground hover:bg-primary/10`;

function CopyKey({ text, label, className, iconSize, doneMessage }: { text: string; label: string; className: string; iconSize: number; doneMessage: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    if (!text) return toast.error("Nothing to copy yet.");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
      toast.success(doneMessage);
    } catch {
      toast.error("Couldn't copy. Your browser blocked it.");
    }
  };
  return (
    <button type="button" className={className} onClick={() => void copy()} aria-live="polite">
      {copied ? <Check size={iconSize} /> : <Copy size={iconSize} />} {copied ? "Copied" : label}
    </button>
  );
}
const INPUT = "border border-foreground/40 focus:border-foreground bg-card text-foreground placeholder:text-muted-foreground/60 outline-none";

// The Admin module styles every ".font-mono" as nowrap (index.css), which would run every output line together, so the
// output panel and the editor set their font and wrapping themselves.
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
const OUTPUT_STYLE = { fontFamily: MONO, whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

const message = (e: unknown) => (e instanceof Error ? e.message : "The script couldn't be run. Please try again.");
const STATUS_TONE: Record<RunStatus, MarkTone> = { running: "moving", done: "done", failed: "stopped", killed: "stopped", timeout: "stopped", interrupted: "stopped" };
const STATUS_TEXT: Record<RunStatus, string> = { running: "Running", done: "Finished", failed: "Failed", killed: "Stopped", timeout: "Timed out", interrupted: "Interrupted" };

// ── The runner ───────────────────────────────────────────────────────────────────────────────────────────────────────
const TIMEOUTS = [1, 5, 10, 30, 60];
const STARTER = `// Runs like \`docker compose exec backend node -\`: the backend folder is the working directory,
// so require("./db") works, and the variables below are in process.env.
const { connectDB, getPool, closeDB } = require("./db");
(async () => {
  await connectDB();
  const r = await getPool().request().query("SELECT TOP 5 id, email FROM dbo.users");
  console.table(r.recordset);
  await closeDB?.();
  process.exit(0);
})();
`;

function Runner() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [script, setScript] = useState(STARTER);
  const [env, setEnv] = useState<EnvRow[]>([]);
  const [timeoutMinutes, setTimeoutMinutes] = useState(10);
  const [libId, setLibId] = useState<number | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const [runStatus, setRunStatus] = useState<RunStatus | null>(null);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [finishedAt, setFinishedAt] = useState<number | null>(null);
  const [side, setSide] = useState<"saved" | "history">("saved");
  const [viewing, setViewing] = useState<HistoryRun | null>(null);
  const [, tick] = useState(0);
  const nextRef = useRef(0);
  const outRef = useRef<HTMLPreElement>(null);

  const guard = useCallback((e: unknown) => { toast.error(message(e)); }, []);

  const library = useQuery({ queryKey: ["script-console", "library"], queryFn: listScripts, retry: false });
  const history = useQuery({ queryKey: ["script-console", "history"], queryFn: listHistory, retry: false, refetchInterval: runStatus === "running" ? false : 30_000 });
  useEffect(() => { if (library.error) guard(library.error); }, [library.error, guard]);
  useEffect(() => { if (history.error) guard(history.error); }, [history.error, guard]);

  // A run that was going when the page opened (or after a reload) is picked up again.
  const status = useQuery({ queryKey: ["script-console", "status"], queryFn: getConsoleStatus, refetchInterval: 15_000 });
  const attached = useRef(false);
  useEffect(() => {
    if (attached.current || !status.data?.running) return;
    attached.current = true;
    setRunId(status.data.running.id);
    setRunStatus("running");
    setStartedAt(status.data.running.startedAt);
    nextRef.current = 0;
  }, [status.data]);

  // Follow the running script: poll its output until it ends.
  useEffect(() => {
    if (!runId || runStatus !== "running") return;
    let stop = false;
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return; // a slow answer must not be asked for twice: that printed lines two and three times
      inFlight = true;
      try {
        const from = nextRef.current;
        const v = await getRun(runId, from);
        if (stop || from !== nextRef.current) return; // another poll got there first
        if (v.chunks.length) setChunks((c) => [...c, ...v.chunks]);
        nextRef.current = v.next;
        setStartedAt(v.startedAt);
        if (v.status !== "running") {
          setRunStatus(v.status); setExitCode(v.exitCode); setFinishedAt(v.finishedAt);
          void qc.invalidateQueries({ queryKey: ["script-console", "history"] });
          void qc.invalidateQueries({ queryKey: ["script-console", "status"] });
        }
      } catch (e) { if (!stop) guard(e); } finally { inFlight = false; }
    };
    void poll();
    const t = setInterval(poll, 800);
    const clock = setInterval(() => tick((n) => n + 1), 1000);
    return () => { stop = true; clearInterval(t); clearInterval(clock); };
  }, [runId, runStatus, guard, qc]);

  useEffect(() => { if (outRef.current) outRef.current.scrollTop = outRef.current.scrollHeight; }, [chunks]);

  const cleanEnv = useMemo(() => env.filter((r) => r.key.trim()), [env]);
  const running = runStatus === "running";

  const run = async () => {
    setViewing(null);
    try {
      const r = await startRun({ script, env: cleanEnv, name: name.trim() || undefined, timeoutMinutes });
      setRunId(r.id); setChunks([]); setRunStatus("running"); setExitCode(null); setStartedAt(r.startedAt); setFinishedAt(null);
      nextRef.current = 0;
      void qc.invalidateQueries({ queryKey: ["script-console", "history"] });
      toast.success("Script started.");
    } catch (e) { guard(e); }
  };
  const stop = async () => { if (runId) try { await stopRun(runId); toast.success("Stopping the script."); } catch (e) { guard(e); } };

  const save = async (asNew: boolean) => {
    const label = name.trim();
    if (!label) return toast.warning("Give the script a name first.");
    try {
      const r = await saveScript({ id: asNew ? undefined : libId ?? undefined, name: label, script, env: cleanEnv });
      setLibId(r.id);
      toast.success("Saved.");
      void qc.invalidateQueries({ queryKey: ["script-console", "library"] });
    } catch (e) { guard(e); }
  };
  const load = (s: SavedScript) => { setViewing(null); setLibId(s.id); setName(s.name); setScript(s.script); setEnv(s.env); toast.success(`Loaded "${s.name}" into the editor.`); setSide("saved"); };
  const remove = async (s: SavedScript) => {
    if (!window.confirm(`Delete the saved script "${s.name}"?`)) return;
    try { await deleteScript(s.id); if (libId === s.id) setLibId(null); toast.success(`Deleted "${s.name}".`); void qc.invalidateQueries({ queryKey: ["script-console", "library"] }); } catch (e) { guard(e); }
  };
  const openHistory = async (id: string) => { try { setViewing(await getHistoryRun(id)); } catch (e) { guard(e); } };

  const elapsed = startedAt ? Math.max(0, Math.round(((finishedAt ?? Date.now()) - startedAt) / 1000)) : 0;
  const shownChunks: Chunk[] = viewing ? [{ s: "o", t: viewing.output }] : chunks;
  const shownStatus = viewing ? viewing.status : runStatus;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 space-y-5">
        {/* Editor */}
        <div className="bg-card" style={{ border: RULE }}>
          <div className="flex flex-wrap items-center gap-2 px-4 py-3" style={{ borderBottom: RULE }}>
            <span className={HEAD}>Script</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (to save it)" maxLength={200} className={`${INPUT} h-8 min-w-0 flex-1 px-3 text-xs`} />
            <button type="button" className={`${KEY_LINE} h-8 px-3`} onClick={() => void save(false)}><Save size={12} /> {libId ? "Save" : "Save script"}</button>
            {libId && <button type="button" className={`${KEY_LINE} h-8 px-3`} onClick={() => void save(true)}><Plus size={12} /> Save as new</button>}
          </div>
          <CodeEditor value={script} onChange={setScript} label="Script" />
          <p className="px-4 py-2 text-[0.6875rem] text-muted-foreground" style={{ borderTop: "1px solid hsl(var(--border) / 0.55)" }}>
            Runs as Node.js (JavaScript), like <span className="font-semibold">node -</span>. Shell commands such as docker or sqlcmd are not scripts: run those in the server terminal.
          </p>
          <div className="space-y-2 px-4 py-3" style={{ borderTop: RULE }}>
            <div className="flex items-center justify-between">
              <span className={LBL}>Environment variables (like <span className="normal-case tracking-normal">-e APPLY=1</span>)</span>
              <button type="button" className={`${KEY_LINE} h-7 px-2.5`} onClick={() => setEnv((e) => [...e, { key: "", value: "" }])}><Plus size={11} /> Add</button>
            </div>
            {env.map((r, i) => (
              <div key={i} className="flex gap-2">
                <input value={r.key} placeholder="NAME" onChange={(e) => setEnv((all) => all.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} className={`${INPUT} h-8 w-40 px-2 font-mono text-xs`} aria-label="Variable name" />
                <input value={r.value} placeholder="value" onChange={(e) => setEnv((all) => all.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} className={`${INPUT} h-8 min-w-0 flex-1 px-2 font-mono text-xs`} aria-label="Variable value" />
                <button type="button" className={`${KEY_LINE} h-8 w-8`} aria-label="Remove variable" onClick={() => setEnv((all) => all.filter((_, j) => j !== i))}><X size={12} /></button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" style={{ borderTop: RULE }}>
            <label className="flex items-center gap-2">
              <span className={LBL}>Stop after</span>
              <select value={timeoutMinutes} onChange={(e) => setTimeoutMinutes(Number(e.target.value))} className={`${INPUT} h-8 px-2 text-xs`}>
                {TIMEOUTS.map((m) => <option key={m} value={m}>{m} min</option>)}
              </select>
            </label>
            {running ? (
              <button type="button" className={`${KEY} h-10 border border-destructive bg-destructive px-6 text-destructive-foreground`} onClick={() => void stop()}><Square size={12} /> Stop</button>
            ) : (
              <button type="button" className={`${KEY_INK} h-10 px-6`} disabled={!script.trim()} onClick={() => void run()}><Play size={12} /> Run script</button>
            )}
          </div>
        </div>

        {/* Output */}
        <div className="bg-card" style={{ border: RULE }}>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3" style={{ borderBottom: RULE }}>
            <span className="flex items-center gap-3">
              <span className={HEAD}>Output</span>
              {shownStatus && <SheetMark text={STATUS_TEXT[shownStatus]} tone={STATUS_TONE[shownStatus]} />}
              {viewing ? (
                <span className={LBL}>{viewing.userEmail} · {fmtIstDateTime(viewing.startedAt)}</span>
              ) : (
                runStatus && <span className={`${LBL} tabular-nums`}>{elapsed}s{exitCode !== null ? ` · exit ${exitCode}` : ""}</span>
              )}
            </span>
            <span className="flex gap-2">
              {viewing && <button type="button" className={`${KEY_LINE} h-7 px-2.5`} onClick={() => { setName(viewing.name ?? ""); setScript(viewing.script); setEnv(viewing.env); setLibId(null); setViewing(null); toast.success("Loaded into the editor."); }}>Load into editor</button>}
              <CopyKey text={shownChunks.map((c) => c.t).join("")} label="Copy" className={`${KEY_LINE} h-7 px-2.5`} iconSize={10} doneMessage="Output copied." />
              {!viewing && !running && chunks.length > 0 && <button type="button" className={`${KEY_LINE} h-7 px-2.5`} onClick={() => { setChunks([]); setRunStatus(null); toast.success("Output cleared."); }}><Trash2 size={10} /> Clear</button>}
              {viewing && <button type="button" className={`${KEY_LINE} h-7 px-2.5`} onClick={() => setViewing(null)}><X size={10} /> Close</button>}
            </span>
          </div>
          <pre ref={outRef} className="m-0 max-h-[460px] min-h-[140px] overflow-auto px-4 py-3 text-[0.6875rem] leading-relaxed text-foreground" style={OUTPUT_STYLE}>
            {shownChunks.length === 0 ? <span className="text-muted-foreground">{running ? "Waiting for output…" : "Nothing run yet."}</span> : shownChunks.map((c, i) => <span key={i} className={c.s === "e" ? "text-destructive" : undefined}>{c.t}</span>)}
          </pre>
        </div>
      </div>

      {/* Saved scripts / history */}
      <div className="min-w-0 bg-card self-start" style={{ border: RULE }}>
        <div className="flex" style={{ borderBottom: RULE }}>
          {(["saved", "history"] as const).map((k) => (
            <button key={k} type="button" onClick={() => setSide(k)} aria-pressed={side === k}
              className={`flex-1 px-3 py-3 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] ${side === k ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground"}`}>
              {k === "saved" ? `Saved scripts${library.data ? ` · ${library.data.length}` : ""}` : "History"}
            </button>
          ))}
        </div>
        <div className="max-h-[640px] overflow-y-auto">
          {side === "saved" ? (
            library.isLoading ? <p className="p-4 text-xs text-muted-foreground">Loading…</p>
            : !library.data?.length ? <p className="p-4 text-xs text-muted-foreground">Nothing saved yet. Name a script and press Save: it is stored encrypted.</p>
            : library.data.map((s) => (
              <div key={s.id} className={`group flex items-start gap-2 px-4 py-3 hover:bg-primary/5 ${libId === s.id ? "bg-primary/10" : ""}`} style={{ borderBottom: "1px solid hsl(var(--border) / 0.55)" }}>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => load(s)}>
                  <p className="truncate text-sm font-semibold">{s.name}</p>
                  <p className={`${LBL} mt-0.5`}>{s.env.length ? `${s.env.length} variable(s) · ` : ""}{s.updatedAt ? fmtIstDateTime(s.updatedAt, { day: "2-digit", month: "short", year: "numeric" }) : ""}</p>
                </button>
                <button type="button" className={`${KEY_LINE} h-6 w-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100`} aria-label={`Delete ${s.name}`} onClick={() => void remove(s)}><Trash2 size={10} /></button>
              </div>
            ))
          ) : history.isLoading ? <p className="p-4 text-xs text-muted-foreground">Loading…</p>
          : !history.data?.length ? <p className="p-4 text-xs text-muted-foreground">No runs yet.</p>
          : (
            <>
              <div className="flex justify-end px-4 py-2" style={{ borderBottom: "1px solid hsl(var(--border) / 0.55)" }}>
                <button type="button" className={`${KEY_LINE} h-6 px-2`} disabled={history.isFetching} onClick={() => void history.refetch().then((r) => { if (!r.isError) toast.success("History refreshed."); })}><RefreshCw size={10} className={history.isFetching ? "animate-spin" : ""} /> Refresh</button>
              </div>
              {history.data.map((h) => (
                <button key={h.RunId} type="button" onClick={() => void openHistory(h.RunId)} className="block w-full px-4 py-3 text-left hover:bg-primary/5" style={{ borderBottom: "1px solid hsl(var(--border) / 0.55)" }}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-semibold">{h.Name || "(unnamed)"}</span>
                    <SheetMark text={STATUS_TEXT[h.Status] ?? h.Status} tone={STATUS_TONE[h.Status] ?? "draft"} />
                  </div>
                  <p className={`${LBL} mt-1`}>{fmtIstDateTime(h.StartedAt, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true })} · {h.UserEmail}{h.ExitCode !== null && h.ExitCode !== undefined ? ` · exit ${h.ExitCode}` : ""}</p>
                </button>
              ))}
            </>
          )}
        </div>
        <p className="px-4 py-3 text-[0.6875rem] text-muted-foreground" style={{ borderTop: "1px solid hsl(var(--border) / 0.55)" }}>
          Super admin only. Every run is recorded, encrypted, with who ran it.
        </p>
      </div>
    </div>
  );
}

// ── The page ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export default function ScriptConsole() {
  return (
    <>
      <Breadcrumbs items={["Dashboard", "Admin", "Script Console"]} />
      <SheetShell
        eyebrow="CivilierERP · Admin · Super admin only"
        title="Script Console"
        subtitle="Run server scripts from here, like docker exec. Only a super admin can open it."
      >
        <Runner />
      </SheetShell>
    </>
  );
}
