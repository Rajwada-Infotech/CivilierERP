// The Recurring Report's day grid: tasks down the side (sub-tasks under their parent), the range's days across the top,
// each period a cell — spanning its days for a weekly or monthly task — marked by its state. A cell opens its entry.
import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Image as ImageIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { RecurringEntry, ReportTask } from "@/api/followupRecurringApi";
import { DIALOG, EntryMark, KEY_LINE, LBL, PhotoDialog, RULE, RULE_SOFT, TH, fmtWhen } from "../../recurring/parts";

const parse = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
const addDays = (ymd: string, n: number) => {
  const d = parse(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}
/** Closed periods that were updated, as a percentage ("—" with none closed yet). */
export const onTime = (c: { updated: number; notUpdated: number; missing: number }) => {
  const closed = c.updated + c.notUpdated + c.missing;
  return closed ? `${Math.round((c.updated / closed) * 100)}%` : "—";
};

const STATE_TEXT: Record<string, string> = { Updated: "Updated", NotUpdated: "Not updated", Missing: "Missing", Pending: "Pending" };

/** One period's mark: solid = Updated, red with a cross = Not updated, red outline = Missing, hatched = Pending. */
function Cell({ e }: { e: RecurringEntry }) {
  const corrected = !!e.correctedAt;
  const base = "block h-4 w-full min-w-[0.75rem] border";
  if (e.status === "Updated") return <span className={`${base} ${corrected ? "bg-foreground/60 border-foreground/60" : "bg-foreground border-foreground"}`} />;
  if (e.status === "NotUpdated")
    return <span className={`${base} bg-destructive border-destructive text-destructive-foreground text-[0.625rem] leading-[0.875rem] text-center font-bold`}>×</span>;
  if (e.status === "Missing") return <span className={`${base} border-destructive border-2 ${corrected ? "bg-destructive/20" : ""}`} />;
  return <span className={`${base} border-foreground/40`} style={{ background: "repeating-linear-gradient(135deg, transparent 0 3px, hsl(var(--foreground) / 0.25) 3px 4px)" }} />;
}

export function Legend() {
  const items: Array<[string, RecurringEntry["status"]]> = [["Updated", "Updated"], ["Not updated", "NotUpdated"], ["Missing", "Missing"], ["Pending", "Pending"]];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {items.map(([label, status]) => (
        <span key={status} className="inline-flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
          <span className="w-4"><Cell e={{ status, correctedAt: null } as RecurringEntry} /></span>
          {label}
        </span>
      ))}
      <span className="text-[0.6875rem] text-muted-foreground">Lighter: a Missing entry corrected afterwards.</span>
    </div>
  );
}

function EntryDialog({ entry, onClose }: { entry: RecurringEntry | null; onClose: () => void }) {
  const [photoOf, setPhotoOf] = useState<RecurringEntry | null>(null);
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`max-w-md ${DIALOG}`} style={{ border: RULE }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-base font-bold">{entry?.title}</DialogTitle>
          <DialogDescription className="text-xs">
            {entry?.parentTitle ? `Under ${entry.parentTitle} · ` : ""}{entry?.frequency} · {entry?.periodLabel} · {entry?.assigneeName ?? "—"}
          </DialogDescription>
        </DialogHeader>
        {entry && (
          <div className="space-y-3 text-sm">
            <EntryMark e={entry} />
            {entry.updateText && (
              <div className="space-y-1">
                <span className={`block ${LBL}`}>{entry.status === "NotUpdated" ? "Reason" : "Update"}</span>
                <p className="whitespace-pre-line">{entry.updateText}</p>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {entry.submittedAt
                ? `${entry.status === "NotUpdated" ? "Reported" : "Posted"} ${fmtWhen(entry.submittedAt)}`
                : entry.missedMarkedAt ? `Marked missing ${fmtWhen(entry.missedMarkedAt)}` : "Still open"}
            </p>
            {entry.correctedAt && (
              <p className="text-xs text-muted-foreground">Corrected by {entry.correctedByName || "—"} on {fmtWhen(entry.correctedAt)}: {entry.correctionNote}</p>
            )}
            {entry.hasPhoto && (
              <button className={`${KEY_LINE} h-8 px-3`} onClick={() => setPhotoOf(entry)}><ImageIcon size={12} /> Photo</button>
            )}
          </div>
        )}
        <PhotoDialog entry={photoOf} onClose={() => setPhotoOf(null)} />
      </DialogContent>
    </Dialog>
  );
}

export function ReportGrid({ tasks, from, to, today }: { tasks: ReportTask[]; from: string; to: string; today: string }) {
  const days = useMemo(() => daysBetween(from, to), [from, to]);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<RecurringEntry | null>(null);

  const rows = useMemo(() => {
    const ids = new Set(tasks.map((t) => t.id));
    const kids = new Map<number, ReportTask[]>();
    const roots: ReportTask[] = [];
    for (const t of tasks) {
      if (t.parentTaskId != null && ids.has(t.parentTaskId)) {
        if (!kids.has(t.parentTaskId)) kids.set(t.parentTaskId, []);
        kids.get(t.parentTaskId)!.push(t);
      } else roots.push(t);
    }
    const out: Array<{ task: ReportTask; depth: number; childCount: number }> = [];
    const seen = new Set<number>();
    const walk = (t: ReportTask, depth: number) => {
      if (seen.has(t.id)) return;
      seen.add(t.id);
      const children = kids.get(t.id) ?? [];
      out.push({ task: t, depth, childCount: children.length });
      if (!collapsed.has(t.id)) children.forEach((c) => walk(c, depth + 1));
    };
    roots.forEach((r) => walk(r, 0));
    return out;
  }, [tasks, collapsed]);

  // A row's cells: each period spans its days inside the range; a day with no period is blank.
  const cellsFor = (t: ReportTask) => {
    const out: Array<{ key: string; span: number; entry: RecurringEntry | null }> = [];
    const sorted = [...t.entries].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
    let i = 0;
    while (i < days.length) {
      const d = days[i];
      const e = sorted.find((x) => x.periodStart <= d && x.periodEnd >= d);
      if (e) {
        const end = e.periodEnd < to ? e.periodEnd : to;
        const span = days.slice(i).filter((x) => x <= end).length;
        out.push({ key: `${e.id}`, span, entry: e });
        i += span;
      } else {
        out.push({ key: `blank-${d}`, span: 1, entry: null });
        i++;
      }
    }
    return out;
  };

  const toggle = (id: number) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      <div className="overflow-x-auto thin-scroll">
        <table className="text-sm border-collapse">
          <thead>
            <tr style={{ borderBottom: RULE }}>
              <th className={`${TH} sticky left-0 z-10 bg-card min-w-[15rem]`}>Task</th>
              {days.map((d, i) => {
                const dt = parse(d);
                const first = i === 0 || dt.getUTCDate() === 1;
                return (
                  <th key={d} className={`px-0.5 py-1.5 text-center font-heading text-[0.5625rem] font-semibold tabular-nums ${d === today ? "text-foreground" : "text-muted-foreground"}`}
                    style={{ minWidth: "1.5rem", borderLeft: first && i ? RULE_SOFT : undefined }}
                    title={dt.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}>
                    <div className="h-3 uppercase tracking-[0.08em]">{first ? dt.toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" }) : ""}</div>
                    <div>{dt.getUTCDate()}</div>
                    <div className="uppercase">{dt.toLocaleDateString("en-IN", { weekday: "narrow", timeZone: "UTC" })}</div>
                  </th>
                );
              })}
              <th className={`${TH} text-right pl-4`}>Upd</th>
              <th className={`${TH} text-right`}>Not</th>
              <th className={`${TH} text-right`}>Miss</th>
              <th className={`${TH} text-right`}>Pend</th>
              <th className={`${TH} text-right`}>On time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ task: t, depth, childCount }) => (
              <tr key={t.id} style={{ borderBottom: RULE_SOFT }} className={t.isActive ? "" : "text-muted-foreground"}>
                <td className="px-3 py-2 sticky left-0 z-10 bg-card">
                  <div className="flex items-start gap-1.5" style={{ paddingLeft: depth * 18 }}>
                    {childCount > 0 ? (
                      <button type="button" onClick={() => toggle(t.id)} className="mt-0.5 shrink-0" aria-label={collapsed.has(t.id) ? "Show sub-tasks" : "Hide sub-tasks"}>
                        {collapsed.has(t.id) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                      </button>
                    ) : <span className="w-[13px] shrink-0" />}
                    <div className="min-w-0">
                      <div className="font-medium leading-tight">{t.title}</div>
                      <div className="text-[0.6875rem] text-muted-foreground">
                        {t.frequency} · {t.assigneeName || "—"}
                        {depth === 0 && t.parentTitle ? ` · under ${t.parentTitle}` : ""}
                        {!t.inRange ? " · no period in range" : ""}
                      </div>
                    </div>
                  </div>
                </td>
                {cellsFor(t).map((c) => (
                  <td key={c.key} colSpan={c.span} className="px-0.5 py-2">
                    {c.entry ? (
                      <button type="button" className="block w-full" onClick={() => setOpen(c.entry)}
                        title={`${c.entry.periodLabel}: ${STATE_TEXT[c.entry.status]}${c.entry.updateText ? ` — ${c.entry.updateText}` : ""}`}>
                        <Cell e={c.entry} />
                      </button>
                    ) : null}
                  </td>
                ))}
                <td className="px-2 py-2 pl-4 text-right tabular-nums">{t.counts.updated}</td>
                <td className={`px-2 py-2 text-right tabular-nums ${t.counts.notUpdated ? "text-destructive" : ""}`}>{t.counts.notUpdated}</td>
                <td className={`px-2 py-2 text-right tabular-nums ${t.counts.missing ? "text-destructive font-semibold" : ""}`}>{t.counts.missing}</td>
                <td className="px-2 py-2 text-right tabular-nums">{t.counts.pending}</td>
                <td className="px-3 py-2 text-right tabular-nums">{t.inRange ? onTime(t.counts) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <EntryDialog entry={open} onClose={() => setOpen(null)} />
    </>
  );
}
