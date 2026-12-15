// Candidates → Linked Google Sheet: the server re-reads the sheet on a timer and adds its new rows.
import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, ChevronUp, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { HR_FIELD, HR_LBL, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE } from "@/components/sheet/sheetParts";
import { getCandidateSheetSync, runCandidateSheetSync, saveCandidateSheetSync, type CandidateSheetSync } from "@/api/candidateMasterApi";
import { fmtDate as fmtDateWith } from "@/lib/format";

const fmt = (iso?: string | null) => fmtDateWith(iso, { format: { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" } });

export const CandidateSheetSyncPanel: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["candidate-sheet-sync"], queryFn: getCandidateSheetSync, refetchInterval: 60_000 });
  const [url, setUrl] = useState("");
  const [auto, setAuto] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (data?.ready) { setUrl(data.sheetUrl || ""); setAuto(!!data.autoSync); } }, [data?.sheetUrl, data?.autoSync, data?.ready]);

  const after = (d: CandidateSheetSync) => { qc.setQueryData(["candidate-sheet-sync"], d); qc.invalidateQueries({ queryKey: ["candidate-master"] }); };
  const save = useMutation({
    mutationFn: (v: { sheetUrl: string; autoSync: boolean }) => saveCandidateSheetSync(v),
    onSuccess: (d) => { after(d); toast.success(d.autoSync ? `Saved. The sheet is checked every ${d.everyMinutes} minutes.` : "Saved. Auto sync is off."); },
    onError: (e: Error) => toast.error(e.message),
  });
  const run = useMutation({
    mutationFn: runCandidateSheetSync,
    onSuccess: (d) => {
      after(d);
      if (d.lastError) toast.error(d.lastError);
      else toast.success(`${d.lastAdded ?? 0} new candidate${d.lastAdded === 1 ? "" : "s"} added${d.lastFailed ? ` · ${d.lastFailed} row(s) need fixing` : ""}`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!data) return null;
  if (!data.ready) return null; // migration 751 not run yet
  if (!canEdit && !data.sheetUrl) return null;

  const dirty = url.trim() !== (data.sheetUrl || "") || auto !== !!data.autoSync;
  const problems = data.problems ?? [];
  const status = data.lastError
    ? <span className="text-destructive">{data.lastError}</span>
    : data.lastSyncAt
      ? <span><b className="tabular-nums">{data.lastAdded ?? 0}</b> added · <span className="tabular-nums">{data.lastSkipped ?? 0}</span> already there{data.lastFailed ? <> · <span className="text-destructive tabular-nums">{data.lastFailed} need fixing</span></> : null}</span>
      : <span className="text-muted-foreground">Not synced yet</span>;

  return (
    <div className="bg-card mb-5" style={{ border: HR_RULE }}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left">
        <span className={HR_LBL}>Linked Google Sheet</span>
        <span className={`text-[0.625rem] font-semibold uppercase tracking-[0.1em] px-2 py-0.5 ${data.autoSync ? "bg-foreground text-background" : "border border-foreground/30 text-muted-foreground"}`}>
          {data.autoSync ? `Auto sync · every ${data.everyMinutes} min` : "Auto sync off"}
        </span>
        <span className="text-xs">Last sync {fmt(data.lastSyncAt)} · {status}</span>
        <span className="ml-auto text-muted-foreground">{open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</span>
      </button>

      {open && (
        <div className="px-4 pb-4 space-y-3" style={{ borderTop: HR_RULE }}>
          <p className="text-xs text-muted-foreground pt-3">
            New rows added to this sheet become candidates automatically. Use the import template's headings in row 1 and share the sheet as
            "Anyone with the link can view". Rows already in Candidates (same e-mail, or same phone when there is no e-mail) are skipped.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input value={url} onChange={(e) => setUrl(e.target.value)} disabled={!canEdit} placeholder="https://docs.google.com/spreadsheets/d/…"
              className={`${HR_FIELD} flex-1 min-w-[16rem]`} aria-label="Linked Google Sheet link" />
            {data.sheetUrl && <a href={data.sheetUrl} target="_blank" rel="noreferrer" className={`${KEY_LINE} h-9 px-3`} title="Open the sheet"><ExternalLink size={13} /></a>}
          </div>
          {canEdit && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="h-4 w-4 accent-foreground" />
                Add new rows automatically (every {data.everyMinutes} minutes)
              </label>
              <div className="ml-auto flex gap-2">
                <button type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate({ sheetUrl: url.trim(), autoSync: auto })} className={`${KEY_INK} h-9 px-4`}>
                  {save.isPending && <Loader2 size={13} className="animate-spin" />} Save
                </button>
                <button type="button" disabled={!data.sheetUrl || dirty || run.isPending} onClick={() => run.mutate()} className={`${KEY_LINE} h-9 px-4`} title={dirty ? "Save first" : "Read the sheet now"}>
                  {run.isPending ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Sync now
                </button>
              </div>
            </div>
          )}
          {data.updatedByName && <p className="text-[0.6875rem] text-muted-foreground">Linked by {data.updatedByName}. They are notified when candidates are added or rows need fixing.</p>}
          {problems.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs text-destructive">Fix these rows in the Google Sheet; they are added on the next sync.</p>
              <div className="max-h-56 overflow-y-auto" style={{ border: HR_RULE }}>
                <table className="w-full text-xs">
                  <thead><tr className={`${HR_LBL} text-left`}><th className="px-3 py-1.5">Row</th><th className="px-3 py-1.5">Name</th><th className="px-3 py-1.5">Problem</th></tr></thead>
                  <tbody className="divide-y divide-foreground/15">
                    {problems.map((p) => (
                      <tr key={p.rowNo} className="align-top"><td className="px-3 py-1.5 tabular-nums">{p.rowNo}</td><td className="px-3 py-1.5">{p.name || "—"}</td><td className="px-3 py-1.5 text-destructive">{p.errors.join("; ")}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
