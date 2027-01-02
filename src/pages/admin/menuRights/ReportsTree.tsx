import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowRight, BarChart3, Check, ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, ListChecks, Loader2, Minus, Redo2, RotateCcw, Save, Search, ShieldCheck, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { getRolePermissions } from "@/api/roleApi";
import { getUserEffectivePermissions, type PagePermission } from "@/api/userApi";
import { isPrivilegedRole } from "@/contexts/auth.utils";
import { MODULE_SECTIONS, REPORT_MAP, reportRight } from "@/pages/reports/registry";
import type { PageAction, PageDef } from "./config";
import type { MenuRightsState } from "./useMenuRights";

// Reports Rights as a tree: the role or person is the trunk, each module a branch, each report a leaf.
// Everything starts closed; the branches and leaves show what is given inside, in the colours of the Reports page.

type Level = "none" | "view" | "export";
const LEVELS: { key: Level; label: string; means: string; actions: PageAction[] }[] = [
  { key: "none", label: "None", means: "Not given", actions: [] },
  { key: "view", label: "View", means: "View", actions: ["view"] },
  { key: "export", label: "Export", means: "View and Export", actions: ["view", "export"] },
];
const levelInfo = (k: Level) => LEVELS.find((l) => l.key === k)!;
const rank = (k: Level) => LEVELS.findIndex((l) => l.key === k);
const offered = (p: PageDef) => LEVELS.filter((l) => l.actions.every((a) => p.actions.includes(a)));
/** The actions this report gets at a level, or at the nearest one below that it offers. */
const actionsFor = (p: PageDef, k: Level) => levelInfo(k).actions.filter((a) => p.actions.includes(a));
const levelOf = (has: (a: PageAction) => boolean): Level => (has("export") ? "export" : has("view") ? "view" : "none");

/** The most this report offers. */
const most = (p: PageDef) => levelOf((a) => p.actions.includes(a));

type Show = "all" | "given" | "none" | "different" | "changed";
const NOTHING: Record<Show, string> = {
  all: "No report matches the search.", given: "No reports have been given yet.", none: "Every report has been given.",
  different: "Nothing is different from the role.", changed: "Nothing is waiting to be saved.",
};

const moduleOf = new Map(MODULE_SECTIONS.map((s) => [s.label, s]));
const reportOf = (p: PageDef) => REPORT_MAP.get(p.key.replace(/^report-/, ""));
const tint = (color?: string) => ({ "--a": color ?? "var(--ink)" }) as CSSProperties;
const plain = (s?: string) => s?.replace(/_/g, " ") ?? "";

/** One choice that fills up: View lights View, Export lights View and Export. It stands for one report or several:
 *  a right is lit when every one of them has it. */
function Choice({ now, label, levels = LEVELS, disabled, onPick }: { now: Level[]; label: string; levels?: typeof LEVELS; disabled: boolean; onPick: (k: Level) => void }) {
  const least = now.reduce((a, b) => (rank(b) < rank(a) ? b : a), now[0]);
  const same = now.every((k) => k === least);
  return (
    <span className="rt-choice" role="group" aria-label={label}>
      {levels.map(({ key, label: text, means }) => {
        const lit = key !== "none" && rank(key) <= rank(least);
        return (
          <button key={key} type="button" className={`${key} ${lit ? "lit" : ""}`} aria-pressed={same && least === key} aria-label={`${means} — ${label}`} disabled={disabled} onClick={() => onPick(key)}
            title={key === "view" ? (least === "export" ? "View is included in Export. Click for View only" : "View only") : means}>{text}</button>
        );
      })}
    </span>
  );
}

/** Select all: gives every report it stands for everything it offers, or takes them all away. */
function AllTick({ levels, text, label, disabled, onPick }: { levels: { now: Level; most: Level }[]; text: string; label: string; disabled: boolean; onPick: (k: Level) => void }) {
  const state = levels.every((l) => l.now === l.most) ? true : levels.some((l) => l.now !== "none") ? "mixed" : false;
  return (
    <button type="button" role="checkbox" className="rt-tick" aria-checked={state} aria-label={`All — ${label}`} disabled={disabled}
      title={state === true ? "Take them all away" : "Give View and Export on all of them"} onClick={() => onPick(state === true ? "none" : "export")}>
      <span>{state === true ? <Check size={11} strokeWidth={3.5} /> : state === "mixed" ? <Minus size={11} strokeWidth={3.5} /> : null}</span>{text}
    </button>
  );
}

function Figure({ label, value, of }: { label: string; value: number; of?: number }) {
  return <div className="rt-figure"><dt>{label}</dt><dd>{value}{of !== undefined && <small> / {of}</small>}</dd></div>;
}

type Line = { d: string; color?: string; width: number };

export function ReportsTree({ m }: { m: MenuRightsState }) {
  const { subject, isAdminTier, users, roles, selectedUser, selectedRole, pageDefs, pageSearch, setPageSearch, permissions, saved, isChecked, isSaved, inRole, getPageOrigin, togglePermission, setReports, restore, saving, handleSave, handleFollowRole, hasUserOverrides } = m;
  const person = subject === "user";
  // super_admin, admin and dba have every report whatever is ticked, so that is what the tree shows, with nothing to change.
  const fullAccess = isPrivilegedRole(person ? selectedUser?.role : selectedRole?.RName);
  const canEdit = m.rights.canEdit && !fullAccess;
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [show, setShow] = useState<Show>("all");
  const [panel, setPanel] = useState<"copy" | "review" | null>(null);

  const given = (p: PageDef) => (fullAccess ? most(p) : levelOf((a) => isChecked(p.key, a)));
  const before = (p: PageDef) => (fullAccess ? most(p) : levelOf((a) => isSaved(p.key, a)));
  const changed = (p: PageDef) => given(p) !== before(p);
  const origin = (p: PageDef) => (fullAccess ? null : getPageOrigin(p.key));
  const differs = (p: PageDef) => origin(p) === "custom" || origin(p) === "revoked";
  const leafState = (p: PageDef) => (given(p) === "none" && origin(p) === "revoked" ? "revoked" : given(p));
  const leafMeans = (p: PageDef) => (leafState(p) === "revoked" ? "Revoked" : levelInfo(given(p)).means);

  // ── Changing, with undo ────────────────────────────────────────────────────
  const [past, setPast] = useState<PagePermission[][]>([]);
  const [future, setFuture] = useState<PagePermission[][]>([]);
  const act = (change: () => void) => {
    if (!canEdit || saving) return;
    setPast((p) => [...p, permissions]);
    setFuture([]);
    change();
  };
  const levels = (reports: PageDef[]) => reports.map((p) => ({ now: given(p), most: most(p) }));
  const give = (reports: PageDef[], level: (p: PageDef) => Level) => {
    const rows = reports.filter((p) => given(p) !== level(p)).map((p) => ({ page: p.key, actions: actionsFor(p, level(p)) }));
    if (rows.length) act(() => setReports(rows));
  };
  const undo = () => {
    if (!past.length || saving) return;
    setFuture([permissions, ...future]);
    setPast(past.slice(0, -1));
    restore(past[past.length - 1]);
  };
  const redo = () => {
    if (!future.length || saving) return;
    setPast([...past, permissions]);
    setFuture(future.slice(1));
    restore(future[0]);
  };
  const keys = useRef({ undo, redo });
  useEffect(() => { keys.current = { undo, redo }; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.target as HTMLElement).closest?.("input, textarea, select")) return;
      const key = e.key.toLowerCase();
      const back = key === "z" && !e.shiftKey;
      if (!back && key !== "y" && key !== "z") return;
      e.preventDefault();
      if (back) keys.current.undo(); else keys.current.redo();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // ── What is shown ──────────────────────────────────────────────────────────
  // The modules, reports and order of the Reports page: a report it lists under two modules is under both here, with one right.
  const sections = useMemo(() => {
    const by = new Map(pageDefs.map((p) => [p.key, p]));
    const listed = MODULE_SECTIONS.map((s) => [s.label, s.reportIds.flatMap((id) => by.get(reportRight(id)) ?? [])] as [string, PageDef[]]);
    const placed = new Set(listed.flatMap(([, reports]) => reports));
    // The sales reports are listed by the server, so they come by the module saved with their right.
    for (const p of pageDefs) {
      if (placed.has(p)) continue;
      const own = listed.find(([label]) => label === p.group);
      if (own) own[1].push(p); else listed.push([p.group, [p]]);
    }
    return listed.filter(([, reports]) => reports.length > 0);
  }, [pageDefs]);
  const alsoIn = (p: PageDef, here: string) => sections.filter(([label, reports]) => label !== here && reports.includes(p)).map(([label]) => label);
  const sees = pageDefs.filter((p) => given(p) !== "none");
  const exportsCount = pageDefs.filter((p) => given(p) === "export").length;
  const different = pageDefs.filter(differs);
  const edits = pageDefs.filter(changed);
  const pageOpen = fullAccess || isChecked("reports", "view");
  const pageEdited = !fullAccess && isChecked("reports", "view") !== isSaved("reports", "view");
  const waiting = edits.length + (pageEdited ? 1 : 0);
  const people = selectedRole ? users.filter((u) => u.role === selectedRole.RName).length : 0;

  const wanted: Record<Show, (p: PageDef) => boolean> = {
    all: () => true, given: (p) => given(p) !== "none", none: (p) => given(p) === "none", different: differs, changed: () => false,
  };
  const search = pageSearch.trim().toLowerCase();
  const shown = sections
    .map(([name, reports]) => ({
      name,
      reports,
      rows: reports.filter((p) =>
        (!search || name.toLowerCase().includes(search) || p.label.toLowerCase().includes(search))
        // A report just changed stays in sight until it is saved.
        && (wanted[show](p) || changed(p))),
    }))
    .filter((s) => s.rows.length > 0);
  const inSight = [...new Set(shown.flatMap((s) => s.rows))];

  const allOpen = shown.length > 0 && shown.every((s) => open.has(s.name));
  const toggle = (name: string) => setOpen((prev) => { const next = new Set(prev); if (!next.delete(name)) next.add(name); return next; });
  const name = plain(person ? selectedUser?.name : selectedRole?.RName);
  const tabs: [Show, string, number][] = [
    ["all", "All", pageDefs.length], ["given", "Given", sees.length], ["none", "Not given", pageDefs.length - sees.length],
    ...(person ? [["different", "Different", different.length] as [Show, string, number]] : []),
    ["changed", "Unsaved", edits.length],
  ];

  // ── The lines: trunk to module, module to its reports ──────────────────────
  const tree = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const measure = () => {
    const box = tree.current?.getBoundingClientRect();
    const trunk = tree.current?.querySelector(".rt-trunk")?.getBoundingClientRect();
    if (!box || !trunk) return;
    const n = Math.round;
    // Beside each other: a curve. One under the other: down the left side, then across.
    const link = (from: DOMRect, to: DOMRect, fromY: number, indent: number) => {
      const y = n(to.top - box.top + to.height / 2), end = n(to.left - box.left);
      if (to.left >= from.right) {
        const x = n(from.right - box.left), mid = (x + end) / 2;
        return `M${x} ${n(fromY)}C${mid} ${n(fromY)} ${mid} ${y} ${end} ${y}`;
      }
      const x = n(from.left - box.left + indent);
      return `M${x} ${n(from.bottom - box.top)}V${y - 6}Q${x} ${y} ${x + 6} ${y}H${end}`;
    };
    const next: Line[] = [];
    tree.current!.querySelectorAll<HTMLElement>(".rt-branch").forEach((el, i, all) => {
      const mod = el.querySelector(".rt-mod")!.getBoundingClientRect();
      const share = Number(el.dataset.share);
      const color = share ? el.dataset.color : undefined;
      const beside = mod.left >= trunk.right;
      const spread = trunk.height * (0.2 + (0.6 * (i + 0.5)) / all.length);
      next.push({ d: link(trunk, mod, trunk.top - box.top + spread, share ? 4 + 1.8 * (all.length - 1 - i) : 2), color, width: !share ? 1.25 : beside ? 2 + 4 * share : 2 });
      const strip = el.querySelector(".rt-strip")!.getBoundingClientRect();
      const modY = mod.top - box.top + mod.height / 2;
      if (strip.left >= mod.right) next.push({ d: link(mod, strip, modY, 0), color, width: share ? 2 : 1.25 });
      el.querySelectorAll<HTMLElement>(".rt-row").forEach((row) =>
        next.push({ d: link(mod, row.getBoundingClientRect(), modY, 12), color: row.dataset.on ? el.dataset.color : undefined, width: row.dataset.on ? 1.75 : 1.25 }));
    });
    // The coloured ones lie on top.
    next.sort((a, b) => Number(!!a.color) - Number(!!b.color));
    setLines((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined" || !tree.current) return;
    const watch = new ResizeObserver(measure);
    watch.observe(tree.current);
    return () => watch.disconnect();
  }, []);

  return (
    <div className="rt">
      <style>{CSS}</style>

      {fullAccess && <p role="note" className="rt-full"><ShieldCheck size={16} aria-hidden />This role always has every report. Nothing needs ticking here.</p>}

      {/* Finding and changing */}
      <div className="rt-tools">
        <div className="rt-tabs" role="group" aria-label="Show">
          {tabs.map(([key, text, n]) => (
            <button key={key} type="button" aria-pressed={show === key} onClick={() => setShow(key)}>{text}<span>{n}</span></button>
          ))}
        </div>
        <label className="rt-search">
          <Search size={14} aria-hidden />
          <input placeholder="Search report…" value={pageSearch} onChange={(e) => setPageSearch(e.target.value)} />
          {pageSearch && <button type="button" aria-label="Clear search" onClick={() => setPageSearch("")}><X size={14} /></button>}
        </label>
        <div className="rt-keys">
          {canEdit && (
            <>
              <button type="button" className="rt-btn icon" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!past.length || saving} onClick={undo}><Undo2 size={15} /></button>
              <button type="button" className="rt-btn icon" aria-label="Redo" title="Redo (Ctrl+Y)" disabled={!future.length || saving} onClick={redo}><Redo2 size={15} /></button>
              <button type="button" className="rt-btn" aria-expanded={panel === "copy"} onClick={() => setPanel(panel === "copy" ? null : "copy")}><Copy size={13} />Copy from</button>
            </>
          )}
          <button type="button" className="rt-btn" disabled={!!search} onClick={() => setOpen(allOpen ? new Set() : new Set(shown.map((s) => s.name)))}>
            {allOpen ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />}{allOpen ? "Collapse all" : "Expand all"}
          </button>
        </div>
      </div>

      {panel === "copy" && (
        <CopyFrom
          name={name}
          roles={roles.filter((r) => person || r.RId !== selectedRole?.RId).map((r) => ({ id: r.RId, name: plain(r.RName), role: r.RName }))}
          people={isAdminTier ? users.filter((u) => !person || u.id !== selectedUser?.id).map((u) => ({ id: u.id, name: u.name, role: u.role })) : []}
          reports={pageDefs}
          given={given}
          onClose={() => setPanel(null)}
          onCopy={(level) => { give(pageDefs, level); setPanel(null); }}
        />
      )}

      {/* The tree */}
      <div className="rt-tree" ref={tree}>
        <svg className="rt-lines" aria-hidden="true">
          {lines.map((l, i) => <path key={i} d={l.d} className={l.color ? "on" : ""} style={{ stroke: l.color, strokeWidth: l.width }} />)}
        </svg>

        <div className="rt-trunk">
          <p className="rt-kind">{person ? plain(selectedUser?.role) : "Role"}</p>
          <p className="rt-name">{name}</p>
          <p className="rt-big">{sees.length}<small>of {pageDefs.length} reports</small></p>
          <span className="rt-share" aria-hidden="true">
            {sections.map(([title, reports]) => (
              <i key={title} title={title} style={{ ...tint(moduleOf.get(title)?.accent), flexGrow: reports.length }}>
                <b style={{ width: `${(reports.filter((p) => given(p) !== "none").length / reports.length) * 100}%` }} />
              </i>
            ))}
          </span>
          <dl>
            <Figure label="Can export" value={exportsCount} of={pageDefs.length} />
            <Figure label="Modules" value={sections.filter(([, r]) => r.some((p) => given(p) !== "none")).length} of={sections.length} />
            {person ? <Figure label="Different from role" value={different.length} /> : isAdminTier && !fullAccess && <Figure label="People with this role" value={people} />}
          </dl>
          {/* The same right as Reports in Menu Rights. Giving a report opens it. */}
          <button type="button" role="switch" aria-checked={pageOpen} className="rt-switch" disabled={!canEdit || saving} onClick={() => act(() => togglePermission("reports", "view"))}>
            <span>Reports page</span><b>{pageOpen ? "Open" : "Closed"}</b><i aria-hidden="true" />
          </button>
          {!pageOpen && sees.length > 0 && <p className="rt-closed">The reports given here stay hidden while the page is closed.</p>}
          {canEdit && inSight.length > 0 && (
            <div className="rt-whole">
              <AllTick levels={levels(inSight)} text={inSight.length === pageDefs.length ? `All ${pageDefs.length} reports` : `These ${inSight.length} reports`} label="every report in sight" disabled={saving} onPick={(k) => give(inSight, () => k)} />
              <Choice now={inSight.map(given)} label="every report in sight" disabled={saving} onPick={(k) => give(inSight, () => k)} />
            </div>
          )}
        </div>

        <div className="rt-branches">
          {shown.length === 0 && <p className="rt-empty">{search ? NOTHING.all : NOTHING[show]}</p>}
          {shown.map(({ name: title, reports, rows }) => {
            const mod = moduleOf.get(title);
            const Icon = mod?.icon ?? BarChart3;
            const count = reports.filter((p) => given(p) !== "none").length;
            const nCustom = reports.filter((p) => origin(p) === "custom").length;
            const nRevoked = reports.filter((p) => origin(p) === "revoked").length;
            const opened = !!search || open.has(title);
            return (
              <section key={title} aria-label={title} data-share={count / reports.length} data-color={mod?.accent} className={`rt-branch ${count ? "has" : ""}`} style={tint(mod?.accent)}>
                <button type="button" aria-expanded={opened} disabled={!!search} onClick={() => toggle(title)} className="rt-mod" title={mod?.description}>
                  <span className="rt-mark"><Icon size={18} /></span>
                  <span className="rt-mod-text">
                    <b>{title}</b>
                    <span>{count ? `${count} of ${reports.length}` : "None given"}</span>
                    {(nCustom > 0 || nRevoked > 0 || reports.some(changed)) && (
                      <span className="rt-tags">
                        {nCustom > 0 && <em>{nCustom} custom</em>}
                        {nRevoked > 0 && <em className="bad">{nRevoked} revoked</em>}
                        {reports.some(changed) && <em className="wait">Unsaved</em>}
                      </span>
                    )}
                  </span>
                  <ChevronRight size={16} aria-hidden className="rt-chev" />
                </button>

                <div className="rt-crown">
                  <div className="rt-strip">
                    {/* For the reports in sight: all of them, or those the search or the tab left. */}
                    <div className="rt-all">
                      <AllTick levels={levels(rows)} text={rows.length === reports.length ? "All" : `These ${rows.length}`} label={`every report in ${title}`} disabled={!canEdit || saving} onPick={(k) => give(rows, () => k)} />
                      <Choice now={rows.map(given)} label={`every report in ${title}`} disabled={!canEdit || saving} onPick={(k) => give(rows, () => k)} />
                    </div>
                    <div className="rt-leaves">
                      {reports.map((p) => {
                        const steps = offered(p);
                        const LIcon = reportOf(p)?.icon ?? Icon;
                        const next = steps[(steps.findIndex((l) => l.key === given(p)) + 1) % steps.length];
                        return (
                          <button
                            key={p.key} type="button" tabIndex={-1} title={`${p.label}: ${leafMeans(p)}`} disabled={!canEdit || saving}
                            className={`rt-leaf ${leafState(p)} ${changed(p) ? "edited" : ""} ${rows.includes(p) ? "" : "dim"}`} onClick={() => give([p], () => next.key)}
                          ><i><LIcon size={14} /></i></button>
                        );
                      })}
                    </div>
                  </div>

                  {opened && (
                    <ul className="rt-rows">
                      {rows.map((p) => {
                        const report = reportOf(p);
                        const RIcon = report?.icon ?? Icon;
                        return (
                          <li key={p.key} data-on={given(p) !== "none" || undefined} className={`rt-row ${given(p)}`}>
                            <span className="rt-mark small"><RIcon size={14} /></span>
                            <span className="rt-row-text">
                              <span className="rt-label">
                                <b>{p.label}</b>
                                {origin(p) === "role" && <em className="soft">From role</em>}
                                {differs(p) && <em className={origin(p) === "revoked" ? "bad" : ""}>{origin(p) === "revoked" ? "Revoked" : "Custom"}</em>}
                                {changed(p) && <em className="wait">Unsaved</em>}
                              </span>
                              {report?.description && <span className="rt-desc">{report.description}</span>}
                              {alsoIn(p, title).length > 0 && <span className="rt-desc">Also under {alsoIn(p, title).join(" and ")}: one right for both</span>}
                              {differs(p) && <span className="rt-desc">The role has: {levelInfo(levelOf((a) => inRole(p.key, a))).means}</span>}
                            </span>
                            <Choice now={[given(p)]} levels={offered(p)} label={p.label} disabled={!canEdit || saving} onPick={(k) => give([p], () => k)} />
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>

      <ul className="rt-legend" aria-label="What the leaves mean">
        {LEVELS.map((l) => <li key={l.key}><span className={`rt-leaf ${l.key}`}><i /></span>{l.means}</li>)}
        {person && <li><span className="rt-leaf revoked"><i /></span>Revoked</li>}
        <li><span className="rt-leaf none edited"><i /></span>Unsaved</li>
        {canEdit && <li className="rt-hint">Click a leaf to change it</li>}
      </ul>

      {/* What changed, and saving it */}
      {canEdit && (
        <div className={`rt-save ${waiting ? "on" : ""}`}>
          {panel === "review" && waiting > 0 && (
            <div className="rt-review" role="region" aria-label="Changes to save">
              {!person && people > 0 && <p>{people === 1 ? "1 person has" : `${people} people have`} this role. They get these changes as soon as you save.</p>}
              <ul>
                {pageEdited && (
                  <li><b>Reports page</b><span className="rt-move">{isSaved("reports", "view") ? "Open" : "Closed"}<ArrowRight size={12} aria-label="to" /><strong>{pageOpen ? "Open" : "Closed"}</strong></span>
                    <button type="button" aria-label="Put back Reports page" onClick={() => act(() => togglePermission("reports", "view"))}>Put back</button></li>
                )}
                {edits.map((p) => (
                  <li key={p.key} style={tint(moduleOf.get(p.group)?.accent)}>
                    <b>{p.label}</b><small>{p.group}</small>
                    <span className="rt-move">{levelInfo(before(p)).means}<ArrowRight size={12} aria-label="to" /><strong>{levelInfo(given(p)).means}</strong></span>
                    <button type="button" aria-label={`Put back ${p.label}`} onClick={() => give([p], before)}>Put back</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="rt-save-row">
            <div className="rt-count">
              <p aria-live="polite">{waiting ? <b>{waiting} unsaved</b> : "Everything is saved"}</p>
              {waiting > 0 && <button type="button" className="rt-btn" aria-expanded={panel === "review"} onClick={() => setPanel(panel === "review" ? null : "review")}><ListChecks size={13} />Review</button>}
            </div>
            <div className="rt-save-keys">
              {person && <button type="button" className="rt-btn" onClick={() => { setPast([]); setFuture([]); handleFollowRole(); }} disabled={saving || !hasUserOverrides}><RotateCcw size={13} />Follow role</button>}
              <button type="button" className="rt-btn" onClick={() => act(() => restore(saved))} disabled={saving || !waiting}><X size={13} />Discard</button>
              <button type="button" className="rt-btn ink" aria-label="Save permissions" onClick={handleSave} disabled={saving || !waiting}>
                {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}{saving ? "Saving…" : <span>Save<span className="rt-wide"> permissions</span></span>}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type Source = { id: number; name: string; role: string };

/** Takes the reports of another role or person, after showing what that would change. Nothing is saved by it. */
function CopyFrom({ name, roles, people, reports, given, onCopy, onClose }: {
  name: string; roles: Source[]; people: Source[]; reports: PageDef[];
  given: (p: PageDef) => Level; onCopy: (level: (p: PageDef) => Level) => void; onClose: () => void;
}) {
  const [from, setFrom] = useState("");
  const [theirs, setTheirs] = useState<Map<string, string[]> | null>(null);
  const [kind, id] = from.split(":");
  useEffect(() => {
    setTheirs(null);
    if (!from) return;
    let gone = false;
    (kind === "role" ? getRolePermissions(Number(id)) : getUserEffectivePermissions(Number(id)).then((e) => e.rightsJson))
      .then((list) => { if (!gone) setTheirs(new Map(list.map((p) => [String(p.page).toLowerCase(), p.actions ?? []]))); })
      .catch(() => { if (!gone) { toast.error("Couldn't load the permissions."); setFrom(""); } });
    return () => { gone = true; };
  }, [from, kind, id]);

  const everything = isPrivilegedRole((kind === "role" ? roles : people).find((s) => String(s.id) === id)?.role);
  const level = (p: PageDef) => everything ? most(p) : levelOf((a) => p.actions.includes(a) && !!theirs?.get(p.key.toLowerCase())?.includes(a));
  const more = reports.filter((p) => rank(level(p)) > rank(given(p))).length;
  const less = reports.filter((p) => rank(level(p)) < rank(given(p))).length;
  const empty = !!theirs && reports.every((p) => level(p) === "none");
  return (
    <div className="rt-copy" role="region" aria-label="Copy from">
      <label>
        <span>Copy reports to <b>{name}</b> from</span>
        <select value={from} className={from && "capitalize"} onChange={(e) => setFrom(e.target.value)}>
          <option value="">Choose a role{people.length > 0 && " or a person"}…</option>
          <optgroup label="Roles">{roles.map((r) => <option key={r.id} value={`role:${r.id}`}>{r.name}</option>)}</optgroup>
          {people.length > 0 && <optgroup label="People">{people.map((u) => <option key={u.id} value={`user:${u.id}`}>{u.name}</option>)}</optgroup>}
        </select>
      </label>
      <p aria-live="polite">
        {from && !theirs && "Loading…"}
        {empty ? "No reports are ticked there." : theirs && (more + less === 0 ? "Already the same." : <><b>{more}</b> would go up, <b>{less}</b> would go down.</>)}
      </p>
      <div className="rt-keys">
        {theirs && !empty && more + less > 0 && <button type="button" className="rt-btn ink" onClick={() => onCopy(level)}>Make the same</button>}
        {theirs && more > 0 && less > 0 && <button type="button" className="rt-btn" onClick={() => onCopy((p) => (rank(level(p)) > rank(given(p)) ? level(p) : given(p)))}>Only add</button>}
        <button type="button" className="rt-btn icon" aria-label="Close" onClick={onClose}><X size={14} /></button>
      </div>
    </div>
  );
}

// On the sheet frame's variables (--ink, --rule, --graphite, --blue-wash); --a is the module's own colour.
const CSS = `
.rt { --paper: hsl(var(--card)); --bad: hsl(var(--destructive)); container-type: inline-size; display: flex; flex-direction: column; gap: 16px; color: var(--ink); }
.rt em { font: 600 9px/1.3 "Sora", sans-serif; letter-spacing: .07em; text-transform: uppercase; padding: 2px 5px; border: 1px solid var(--ink); white-space: nowrap; }
.rt em.soft { border-color: var(--rule); color: var(--graphite); }
.rt em.bad { border: 1px dashed var(--bad); color: var(--bad); }
.rt em.wait { background: var(--ink); color: var(--paper); }
.rt-full { display: flex; align-items: center; gap: 9px; padding: 11px 14px; border: 1px solid var(--blue); border-left-width: 5px; background: color-mix(in srgb, var(--blue) 10%, var(--paper)); font-size: 13.5px; font-weight: 600; }
.rt-full svg { flex-shrink: 0; color: var(--blue); }
.rt-tools, .rt-keys { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rt-tabs { display: inline-flex; border: 1px solid var(--ink); background: var(--paper); max-width: 100%; }
.rt-tabs button { min-height: 36px; padding: 0 11px; display: inline-flex; align-items: center; gap: 7px; font: 600 12px "Sora", sans-serif; color: var(--graphite); white-space: nowrap; }
.rt-tabs button + button { border-left: 1px solid var(--rule); }
.rt-tabs button span { font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; }
.rt-tabs button:hover { background: var(--blue-wash); color: var(--ink); }
.rt-tabs button[aria-pressed="true"] { background: var(--ink); color: var(--paper); }
.rt-search { flex: 1 1 180px; min-height: 38px; display: flex; align-items: center; gap: 8px; padding: 0 12px; border: 1px solid var(--rule); background: var(--paper); color: var(--graphite); }
.rt-search:focus-within { border-color: var(--ink); }
.rt-search input { flex: 1; min-width: 0; background: none; border: 0; outline: 0; font-size: 13px; color: var(--ink); }
.rt-btn { min-height: 38px; padding: 0 13px; display: inline-flex; align-items: center; justify-content: center; gap: 7px; border: 1px solid var(--ink); background: var(--paper); color: var(--ink); font: 600 12px "Sora", sans-serif; white-space: nowrap; transition: background-color .15s; }
.rt-btn.icon { width: 38px; padding: 0; }
.rt-btn:hover:not(:disabled), .rt-btn[aria-expanded="true"] { background: var(--blue-wash); }
.rt-btn.ink { background: var(--ink); color: var(--paper); }
.rt-btn.ink:hover:not(:disabled) { background: var(--ink); opacity: .88; }
.rt-btn:disabled { opacity: .38; cursor: not-allowed; }
.rt-copy { display: flex; align-items: center; gap: 10px 18px; flex-wrap: wrap; padding: 12px 14px; border: 1px solid var(--ink); background: var(--paper); font-size: 13px; color: var(--graphite); }
.rt-copy b { color: var(--ink); text-transform: capitalize; }
.rt-copy label { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.rt-copy select { min-height: 38px; min-width: 210px; max-width: 100%; padding: 0 10px; border: 1px solid var(--rule); background: var(--paper); color: var(--ink); }
.rt-copy .rt-keys { margin-left: auto; }
.rt-tree { position: relative; display: grid; grid-template-columns: 206px minmax(0, 1fr); column-gap: 52px; align-items: start; }
.rt-lines { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.rt-lines path { fill: none; stroke: var(--rule); stroke-dasharray: 3 4; transition: stroke-width .25s, stroke .25s; }
.rt-lines path.on { stroke-dasharray: none; stroke-linecap: round; }
.rt-trunk { position: relative; background: var(--ink); color: var(--paper); padding: 18px 16px; box-shadow: 5px 5px 0 var(--blue); }
.rt-kind { font-size: 12px; opacity: .75; text-transform: capitalize; }
.rt-name { font: 700 20px/1.2 "Sora", sans-serif; letter-spacing: -.015em; text-transform: capitalize; overflow-wrap: anywhere; margin-top: 2px; }
.rt-big { font: 700 44px/1 "Sora", sans-serif; letter-spacing: -.04em; font-variant-numeric: tabular-nums; margin-top: 18px; }
.rt-big small { font: 500 12px "DM Sans", sans-serif; letter-spacing: 0; opacity: .75; margin-left: 8px; }
.rt-share { display: flex; gap: 2px; height: 8px; margin-top: 12px; }
.rt-share i { flex: 1 1 0; background: color-mix(in srgb, var(--paper) 22%, transparent); }
.rt-share b { display: block; height: 100%; background: var(--a); transition: width .25s; }
.rt-trunk dl { margin-top: 16px; }
.rt-figure { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; padding: 7px 0; border-top: 1px solid color-mix(in srgb, var(--paper) 22%, transparent); font-size: 12px; }
.rt-figure dt { opacity: .78; }
.rt-figure dd { font: 600 14px "Sora", sans-serif; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rt-figure small { font-size: 11px; font-weight: 500; opacity: .7; }
.rt-switch { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 38px; border-top: 1px solid color-mix(in srgb, var(--paper) 22%, transparent); border-bottom: 1px solid color-mix(in srgb, var(--paper) 22%, transparent); font-size: 12px; text-align: left; }
.rt-switch span { flex: 1; opacity: .78; }
.rt-switch b { font: 600 12px "Sora", sans-serif; }
.rt-switch i { width: 30px; height: 16px; padding: 2px; border: 1px solid var(--paper); flex-shrink: 0; transition: background-color .15s; }
.rt-switch i::before { content: ""; display: block; width: 10px; height: 10px; background: var(--paper); transition: transform .15s; }
.rt-switch[aria-checked="true"] i { background: var(--blue); }
.rt-switch[aria-checked="true"] i::before { transform: translateX(14px); }
.rt-switch:disabled { cursor: default; }
.rt-closed { margin-top: 8px; font-size: 12px; line-height: 1.4; padding-left: 9px; border-left: 3px solid var(--paper); }
.rt-whole { margin-top: 12px; font-size: 12px; }
.rt-whole .rt-tick { min-height: 32px; margin-bottom: 4px; }
.rt-whole .rt-tick:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 3px; }
.rt-whole .rt-choice { width: 100%; }
.rt-whole .rt-choice button { flex: 1; justify-content: center; padding: 0 4px; }
.rt-branches { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.rt-empty { padding: 44px 16px; text-align: center; font-size: 14px; color: var(--graphite); border: 1px dashed var(--rule); background: var(--paper); position: relative; }
.rt-branch { --d: color-mix(in srgb, var(--a) 80%, black); display: grid; grid-template-columns: 224px minmax(0, 1fr); column-gap: 30px; align-items: start; }
.rt-mod { position: relative; display: flex; align-items: center; gap: 11px; width: 100%; min-height: 58px; padding: 8px 10px 8px 9px; text-align: left; border: 1px solid var(--rule); background: var(--paper); transition: border-color .15s, box-shadow .15s; }
.rt-mod:hover:not(:disabled), .rt-mod[aria-expanded="true"] { border-color: var(--ink); }
.rt-branch.has .rt-mod { border: 1.5px solid var(--a); background: color-mix(in srgb, var(--a) 9%, var(--paper)); }
.rt-branch.has .rt-mod:hover:not(:disabled) { box-shadow: 3px 3px 0 color-mix(in srgb, var(--a) 35%, transparent); }
.rt-mark { width: 38px; height: 38px; flex-shrink: 0; display: grid; place-items: center; border: 1px solid var(--rule); background: var(--paper); color: var(--graphite); }
.rt-mod .rt-mark { border-color: color-mix(in srgb, var(--a) 40%, var(--paper)); background: color-mix(in srgb, var(--a) 10%, var(--paper)); color: var(--d); }
.rt-branch.has .rt-mod .rt-mark { background: var(--a); border-color: var(--a); color: #fff; }
.rt-mark.small { width: 28px; height: 28px; }
.rt-row.view .rt-mark, .rt-row.export .rt-mark { border-color: var(--a); color: var(--a); background: color-mix(in srgb, var(--a) 12%, var(--paper)); }
.rt-mod-text { flex: 1; min-width: 0; font-size: 12px; color: var(--graphite); font-variant-numeric: tabular-nums; }
.rt-mod-text b { display: block; font: 700 14px/1.25 "Sora", sans-serif; letter-spacing: -.01em; color: var(--ink); }
.rt-tags { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 4px; }
.rt-chev { flex-shrink: 0; color: var(--graphite); transition: transform .2s; }
.rt-mod[aria-expanded="true"] .rt-chev { transform: rotate(90deg); color: var(--ink); }
.rt-strip { position: relative; min-height: 58px; display: flex; align-items: center; gap: 14px; padding: 8px 12px 8px 10px; border: 1px solid color-mix(in srgb, var(--a) 28%, var(--paper)); background: color-mix(in srgb, var(--a) 5%, var(--paper)); transition: background-color .2s, border-color .2s; }
.rt-branch.has .rt-strip { border-color: color-mix(in srgb, var(--a) 60%, var(--paper)); background: color-mix(in srgb, var(--a) 11%, var(--paper)); }
.rt-leaves { display: flex; flex-wrap: wrap; gap: 6px; }
.rt-leaf { width: 27px; height: 27px; display: grid; flex: none; }
.rt-leaf i { display: grid; place-items: center; border-radius: 10px 0 10px 0; border: 1px solid color-mix(in srgb, var(--a) 36%, var(--paper)); background: var(--paper); color: color-mix(in srgb, var(--a) 62%, var(--graphite)); transition: transform .15s, background-color .15s, color .15s; }
button.rt-leaf:hover:not(:disabled) i { transform: translateY(-2px) scale(1.12); border-color: var(--d); color: var(--d); }
button.rt-leaf.export:hover:not(:disabled) i { color: #fff; }
.rt-leaf.view i { border-color: var(--d); background: color-mix(in srgb, var(--a) 32%, var(--paper)); color: var(--d); }
.rt-leaf.export i { border-color: var(--d); background: var(--d); color: #fff; }
.rt-leaf.revoked i { border: 1.5px dashed var(--bad); color: var(--bad); }
.rt-leaf.edited i { box-shadow: 0 0 0 1px var(--paper), 0 0 0 2px var(--ink); }
.rt-leaf.dim { opacity: .25; }
.rt-choice { display: inline-flex; border: 1px solid var(--rule); background: var(--paper); color: var(--graphite); flex-shrink: 0; }
.rt-choice button { min-height: 32px; padding: 0 9px; display: inline-flex; align-items: center; gap: 5px; font: 600 11px "Sora", sans-serif; transition: background-color .15s, color .15s; }
.rt-choice button + button { border-left: 1px solid var(--rule); }
.rt-choice button:hover:not(:disabled):not(.lit), .rt-choice:has(.export:hover:not(:disabled)) .view:not(.lit) { background: color-mix(in srgb, var(--a, var(--blue)) 20%, var(--paper)); color: var(--ink); }
.rt-choice button.lit { background: var(--d, var(--ink)); color: #fff; }
.rt-choice button.lit:hover:not(:disabled) { background: color-mix(in srgb, var(--d, var(--ink)) 86%, white); }
.rt-choice button.lit + button.lit { border-left-color: color-mix(in srgb, var(--d, var(--ink)) 60%, white); }
.rt-choice button.none[aria-pressed="true"] { background: color-mix(in srgb, var(--a, var(--ink)) 13%, var(--paper)); color: var(--ink); }
.rt-choice button:disabled { cursor: not-allowed; opacity: .6; }
.rt-all { display: flex; align-items: stretch; flex-shrink: 0; border: 1px solid color-mix(in srgb, var(--a) 55%, var(--paper)); background: var(--paper); }
.rt-tick { display: inline-flex; align-items: center; gap: 7px; font: 700 11px "Sora", sans-serif; white-space: nowrap; }
.rt-tick > span { width: 16px; height: 16px; display: grid; place-items: center; flex-shrink: 0; border: 1.5px solid currentColor; }
.rt-tick:disabled { opacity: .55; cursor: not-allowed; }
.rt-all .rt-tick { padding: 0 9px 0 8px; background: color-mix(in srgb, var(--a) 18%, var(--paper)); border-right: 1px solid color-mix(in srgb, var(--a) 55%, var(--paper)); color: var(--ink); transition: background-color .15s; }
.rt-all .rt-tick > span { border-color: var(--d); background: var(--paper); color: var(--d); }
.rt-all .rt-tick[aria-checked="true"] > span { background: var(--d); color: #fff; }
.rt-all .rt-tick:hover:not(:disabled) { background: color-mix(in srgb, var(--a) 36%, var(--paper)); }
.rt-all .rt-choice button { padding: 0 8px; }
.rt-all .rt-choice { border: 0; }
.rt-rows { display: flex; flex-direction: column; gap: 6px; padding: 8px 0 12px; max-width: 920px; }
.rt-row { position: relative; display: flex; align-items: center; gap: 10px; padding: 7px 8px; border: 1px solid var(--rule); background: var(--paper); }
.rt-row.view, .rt-row.export { border-color: color-mix(in srgb, var(--a) 60%, var(--paper)); }
.rt-row-text { flex: 1; min-width: 0; }
.rt-label { display: flex; align-items: center; flex-wrap: wrap; gap: 2px 7px; }
.rt-label b { font-size: 13.5px; font-weight: 600; }
.rt-desc { display: block; font-size: 12px; line-height: 1.35; color: var(--graphite); }
.rt-legend { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 12px; color: var(--graphite); --a: var(--ink); --d: var(--ink); }
.rt-legend li { display: inline-flex; align-items: center; gap: 7px; }
.rt-legend .rt-leaf { width: 16px; height: 16px; }
.rt-legend .rt-leaf i { border-radius: 6px 0 6px 0; }
.rt-hint { margin-left: auto; }
.rt-save { position: sticky; bottom: 0; z-index: 20; border: 1px solid var(--ink); background: var(--paper); font-size: 13px; color: var(--graphite); }
.rt-save.on { border-top: 4px solid var(--blue); }
.rt-save b { color: var(--ink); font-weight: 700; }
.rt-save-row { display: flex; align-items: center; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap; padding: 11px 14px; }
.rt-count { display: flex; align-items: center; gap: 14px; }
.rt-save-keys { display: flex; gap: 8px; flex-wrap: wrap; }
.rt-review { max-height: min(40vh, 340px); overflow: auto; border-bottom: 1px solid var(--ink); }
.rt-review > p { padding: 10px 14px; border-bottom: 1px solid var(--rule); }
.rt-review li { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, .8fr) minmax(0, 1.3fr) auto; align-items: center; gap: 4px 12px; padding: 8px 14px; border-left: 4px solid var(--a, var(--ink)); }
.rt-review li > b { grid-column: 1; }
.rt-review li + li { border-top: 1px solid var(--rule); }
.rt-review small { font-size: 12px; }
.rt-move { grid-column: 3; display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.rt-move strong { color: var(--ink); font-weight: 600; }
.rt-review li button { grid-column: 4; font-weight: 600; color: var(--ink); text-decoration: underline; text-underline-offset: 3px; min-height: 28px; }
@container (max-width: 900px) {
  .rt-tree { grid-template-columns: minmax(0, 1fr); row-gap: 20px; }
  .rt-branches { padding-left: 30px; }
  .rt-trunk dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); column-gap: 20px; }
}
@container (max-width: 620px) {
  .rt-tabs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; }
  .rt-tabs button { justify-content: space-between; border-left: 0; }
  .rt-tabs button:nth-child(even) { border-left: 1px solid var(--rule); }
  .rt-tabs button:nth-child(n + 3) { border-top: 1px solid var(--rule); }
  .rt-tabs button:nth-child(odd):last-child { grid-column: 1 / -1; }
  .rt-keys { width: 100%; flex-wrap: nowrap; }
  .rt-keys .rt-btn:not(.icon) { flex: 1 1 0; min-width: 0; padding: 0 4px; font-size: 11px; }
  .rt-tools .rt-btn:not(.icon) svg { display: none; }
  .rt-trunk dl { grid-template-columns: minmax(0, 1fr); }
  .rt-branches { padding-left: 22px; }
  .rt-branch { grid-template-columns: minmax(0, 1fr); }
  .rt-strip { min-height: 0; margin: 6px 0 0 24px; padding: 8px; gap: 10px; flex-direction: column; align-items: stretch; }
  .rt-leaves { gap: 8px; }
  .rt-leaves .rt-leaf { width: 32px; height: 32px; }
  .rt-rows { padding-left: 24px; }
  .rt-row { flex-wrap: wrap; }
  .rt-row > .rt-choice { width: 100%; }
  .rt-all { width: 100%; flex-direction: column; }
  .rt-all .rt-tick { min-height: 40px; border-right: 0; border-bottom: 1px solid color-mix(in srgb, var(--a) 55%, var(--paper)); }
  .rt-all > .rt-choice { flex: 1; }
  .rt-row > .rt-choice button, .rt-all .rt-choice button { flex: 1; min-width: 0; padding: 0 2px; min-height: 40px; justify-content: center; }
  .rt-hint { margin-left: 0; }
  .rt-review li { grid-template-columns: minmax(0, 1fr) auto; }
  .rt-review small { display: none; }
  .rt-move { grid-column: 1; grid-row: 2; }
  .rt-review li button { grid-column: 2; grid-row: 1 / 3; }
  .rt-save-row { padding: 8px 10px; gap: 8px; }
  .rt-count { width: 100%; justify-content: space-between; }
  .rt-count .rt-btn { min-height: 32px; }
  .rt-save-keys { width: 100%; flex-wrap: nowrap; gap: 6px; }
  .rt-save-keys .rt-btn { flex: 1 1 auto; padding: 0 5px; font-size: 11px; }
  .rt-save-keys .rt-btn svg, .rt-wide { display: none; }
}
/* Above the phone's own menu bar. */
@media (max-width: 767px) { .rt-save { bottom: calc(64px + env(safe-area-inset-bottom, 0px)); } .rt-save:not(.on) { position: static; } }
@media (prefers-reduced-motion: reduce) { .rt * { transition: none !important; } }
`;
