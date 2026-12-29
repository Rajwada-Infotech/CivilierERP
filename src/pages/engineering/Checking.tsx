// Engineering → Checking: quality checks on an approved BOQ's activity lines. Pick a line; its units (made from the
// line quantity — Pile 1 … Pile 120 — or the whole line) run down, the activity's checks across, in order. A check
// opens once the one before it is approved for that unit. Parts under ./checking: CheckDialog (one check),
// MaterialsDialog (material used per unit). Checks and their order are set in Engineering Activity Master; the checks
// themselves in Check Master.
import React, { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Package, RefreshCw, Search } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell, SheetMark } from "@/components/sheet/Sheet";
import { KEY_LINE, SheetStats } from "@/components/sheet/sheetParts";
import { usePageRights } from "@/hooks/usePageRights";
import { fmtDate } from "@/lib/format";
import { cellState, getCheckBoqs, getLine, type CheckUnit, type LineCheck, type LineDetail } from "@/api/engChecksApi";
import { CheckDialog, INPUT, LBL, RULE } from "./checking/CheckDialog";
import { MaterialsDialog } from "./checking/MaterialsDialog";

const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const PAGE_ROWS = 100;
type Filter = "all" | "action" | "waiting" | "done";

// Where a unit stands across all its checks.
// "action": a draft, a sent-back check or the next check is open to do.
function unitState(unit: CheckUnit, checks: LineCheck[]): "done" | "waiting" | "action" {
  const cells = checks.map((c) => unit.checks[c.checkTypeId]);
  if (cells.length && cells.every((c) => c?.status === "Approved")) return "done";
  if (cells.some((c) => c?.status === "Pending")) return "waiting";
  return "action";
}

const LineGrid: React.FC<{ detail: LineDetail; rights: ReturnType<typeof usePageRights> }> = ({ detail, rights }) => {
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE_ROWS);
  const [open, setOpen] = useState<{ unit: CheckUnit; check: LineCheck } | null>(null);
  const [materials, setMaterials] = useState<CheckUnit | null>(null);
  const { checks, units } = detail;
  const approvedBoq = detail.boq.status === "Approved";

  const counts = useMemo(() => {
    let approved = 0, pending = 0, sentBack = 0;
    for (const u of units) for (const c of checks) {
      const s = u.checks[c.checkTypeId]?.status;
      if (s === "Approved") approved++;
      else if (s === "Pending") pending++;
      else if (s === "Rejected") sentBack++;
    }
    const byState = { done: 0, waiting: 0, action: 0 };
    for (const u of units) byState[unitState(u, checks)]++;
    return { approved, pending, sentBack, byState, total: units.length * checks.length };
  }, [units, checks]);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return units.filter((u) => (filter === "all" || unitState(u, checks) === filter) && (!term || u.label.toLowerCase().includes(term)));
  }, [units, checks, filter, q]);

  const unitWord = detail.line.unitName || "Line";
  const tabs: { key: Filter; label: string; n: number }[] = [
    { key: "all", label: `All ${detail.line.unitName ? `${unitWord.toLowerCase()}s` : ""}`.trim(), n: units.length },
    { key: "action", label: "To do", n: counts.byState.action },
    { key: "waiting", label: "Waiting approval", n: counts.byState.waiting },
    { key: "done", label: "All checks done", n: counts.byState.done },
  ];

  return (
    <div className="space-y-4">
      <div className="bg-card" style={{ border: RULE }}>
        <div className="px-4 py-3 flex flex-wrap items-baseline gap-x-3 gap-y-1" style={{ borderBottom: RULE }}>
          <span className={HEAD}>{detail.line.activityName}</span>
          <span className="text-xs text-muted-foreground">
            {detail.boq.boqNo} · {[detail.boq.projectName, detail.boq.blockName, detail.boq.floorNo ? `Floor ${detail.boq.floorNo}` : null].filter(Boolean).join(" · ")}
          </span>
          <span className="flex-1" />
          <span className="font-heading text-xs tabular-nums text-muted-foreground">
            BOQ quantity {detail.line.quantity.toLocaleString("en-IN")} {detail.line.uom || ""} · {detail.line.unitName ? `checked per ${detail.line.unitName.toLowerCase()}` : "checked as one line"}
          </span>
        </div>
        <div style={{ padding: "16px 16px 18px" }}>
          <SheetStats
            items={[
              { label: detail.line.unitName ? `${unitWord}s` : "Units", value: units.length.toLocaleString("en-IN"), note: `${checks.length} check${checks.length === 1 ? "" : "s"} each` },
              { label: "Checks approved", value: `${counts.approved.toLocaleString("en-IN")} / ${counts.total.toLocaleString("en-IN")}` },
              { label: "Waiting approval", value: counts.pending.toLocaleString("en-IN") },
              { label: "Sent back", value: counts.sentBack.toLocaleString("en-IN"), red: counts.sentBack > 0 },
            ]}
          />
        </div>
      </div>

      {detail.note && (
        <div className="px-4 py-3 text-sm bg-destructive/10 text-foreground" style={{ border: "1px solid hsl(var(--destructive))" }}>{detail.note}</div>
      )}

      {checks.length === 0 ? (
        <div className="p-6 text-sm text-muted-foreground text-center" style={{ border: "1px dashed hsl(var(--foreground) / 0.4)" }}>
          This activity has no checks set any more. Set them in <Link to="/masters/engineering-activity" className="underline text-foreground">Engineering Activity Master</Link>.
        </div>
      ) : (
        <div className="bg-card" style={{ border: RULE }}>
          <div className="flex flex-wrap items-stretch" style={{ borderBottom: RULE }}>
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => { setFilter(t.key); setShown(PAGE_ROWS); }}
                className={`px-4 py-2.5 text-left border-r border-foreground/15 ${filter === t.key ? "bg-primary/10" : "hover:bg-foreground/5"}`}
                style={{ boxShadow: filter === t.key ? "inset 0 -2px 0 hsl(var(--foreground))" : undefined }}
                aria-pressed={filter === t.key}
              >
                <span className={LBL}>{t.label}</span>
                <span className="block font-heading text-sm font-bold tabular-nums text-foreground">{t.n.toLocaleString("en-IN")}</span>
              </button>
            ))}
            <span className="flex-1" />
            {units.length > 12 && (
              <div className="relative self-center px-3">
                <Search size={13} className="absolute left-5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE_ROWS); }} placeholder={`Find a ${unitWord.toLowerCase()}…`} className={`${INPUT} w-48 pl-7`} />
              </div>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" style={{ minWidth: 180 + checks.length * 120 }}>
              <thead>
                <tr>
                  <th className={`${LBL} text-left px-3 py-2 sticky left-0 bg-card`} style={{ borderBottom: "1px solid hsl(var(--foreground) / 0.25)" }}>{unitWord}</th>
                  {checks.map((c, i) => (
                    <th key={c.checkTypeId} className={`${LBL} text-left px-3 py-2 whitespace-nowrap`} style={{ borderBottom: "1px solid hsl(var(--foreground) / 0.25)" }} title={c.isActive ? undefined : "Inactive in Check Master"}>
                      <span className="tabular-nums">{i + 1}</span> · <span className={c.isActive ? "text-foreground" : ""}>{c.name}</span>
                    </th>
                  ))}
                  <th className={`${LBL} text-right px-3 py-2`} style={{ borderBottom: "1px solid hsl(var(--foreground) / 0.25)" }}>Material</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((u) => (
                  <tr key={u.id} className="border-b border-foreground/10 last:border-0 hover:bg-foreground/[0.02]">
                    <td className="px-3 py-2 sticky left-0 bg-card whitespace-nowrap">
                      <span className="font-heading font-semibold tabular-nums text-foreground">{u.label}</span>
                      {u.beyondBoq && <span className={`${LBL} text-destructive ml-2`} title="The BOQ quantity was lowered after this unit was checked">Beyond BOQ</span>}
                    </td>
                    {checks.map((c, i) => {
                      const cell = u.checks[c.checkTypeId];
                      const prevOk = i === 0 || u.checks[checks[i - 1].checkTypeId]?.status === "Approved";
                      const st = cellState(cell, prevOk);
                      const canOpen = !!cell || (prevOk && approvedBoq && c.isActive && rights.canCreate);
                      return (
                        <td key={c.checkTypeId} className="px-1.5 py-1">
                          {canOpen ? (
                            <button
                              type="button"
                              onClick={() => setOpen({ unit: u, check: c })}
                              className={`w-full text-left px-1.5 py-1.5 border border-transparent hover:border-foreground/40 ${!cell ? "border-dashed !border-foreground/30" : ""}`}
                              title={cell ? `${c.name} · ${st.word}${cell.checkDate ? ` · ${fmtDate(cell.checkDate)}` : ""}` : `Start ${c.name}`}
                            >
                              <SheetMark text={st.word} tone={st.tone === "none" ? "draft" : st.tone} />
                            </button>
                          ) : (
                            <span className="block px-1.5 py-1.5 text-muted-foreground/60" title={i > 0 && !prevOk ? `${checks[i - 1].name} has to be approved first` : undefined}>
                              <span className="font-heading text-[0.5625rem] uppercase tracking-[0.1em]">—</span>
                            </span>
                          )}
                        </td>
                      );
                    })}
                    <td className="px-3 py-1 text-right">
                      <button type="button" onClick={() => setMaterials(u)} className={`${KEY_LINE} h-8 px-3`} title="Material used">
                        <Package size={12} /> <span className="tabular-nums">{u.materialCount}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">Nothing here.</p>}
            {rows.length > shown && (
              <div className="p-3 text-center" style={{ borderTop: "1px solid hsl(var(--foreground) / 0.15)" }}>
                <button type="button" onClick={() => setShown((n) => n + PAGE_ROWS)} className={`${KEY_LINE} h-8 px-3`}>
                  Show more · {(rows.length - shown).toLocaleString("en-IN")} left
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {open && <CheckDialog detail={detail} unit={detail.units.find((u) => u.id === open.unit.id) || open.unit} check={open.check} rights={rights} onClose={() => setOpen(null)} />}
      {materials && <MaterialsDialog detail={detail} unit={materials} rights={rights} onClose={() => setMaterials(null)} />}
    </div>
  );
};

export default function Checking() {
  const rights = usePageRights("engineering-checking");
  const [params, setParams] = useSearchParams();
  const boqId = Number(params.get("boq")) || null;
  const activityId = Number(params.get("activity")) || null;
  const [q, setQ] = useState("");

  const { data: boqs = [], isLoading, refetch, isFetching } = useQuery({ queryKey: ["eng-check-boqs"], queryFn: getCheckBoqs, enabled: rights.canView });
  const { data: detail, isLoading: lineLoading, error } = useQuery({
    queryKey: ["eng-check-line", boqId, activityId],
    queryFn: () => getLine(boqId as number, activityId as number),
    enabled: rights.canView && !!boqId && !!activityId,
  });

  const lines = useMemo(() => {
    const term = q.trim().toLowerCase();
    return boqs.flatMap((b) => b.lines.map((l) => ({ b, l }))).filter(({ b, l }) =>
      !term || [b.boqNo, b.projectName, b.blockName, l.activityName].some((x) => String(x || "").toLowerCase().includes(term)),
    );
  }, [boqs, q]);

  const pick = (b: number, a: number) => setParams({ boq: String(b), activity: String(a) });

  return (
    <>
      <Breadcrumbs items={[{ label: "Engineering", path: "/engineering" }, { label: "Checking" }]} />
      <SheetShell
        eyebrow="CivilierERP · Engineering"
        title="Checking"
        subtitle="Quality checks on approved BOQ lines — one after another, each with its readings, images and approval."
        action={
          rights.canView ? (
            <button type="button" onClick={() => refetch()} disabled={isFetching} className={`${KEY_LINE} h-9 px-3`}>
              <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /> Refresh
            </button>
          ) : undefined
        }
      >
        {!rights.canView ? (
          <div className="p-8 text-center text-sm text-muted-foreground border border-dashed border-foreground/40">You don't have access to this page.</div>
        ) : (
          <div className="grid gap-4 xl:grid-cols-[19rem_1fr] items-start">
            <div className="bg-card" style={{ border: RULE }}>
              <div className="px-4 py-3 flex items-baseline gap-2" style={{ borderBottom: RULE }}>
                <span className={HEAD}>BOQ lines</span>
                <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">{isLoading ? "…" : lines.length}</span>
              </div>
              {boqs.length > 6 && (
                <div className="p-3 relative" style={{ borderBottom: "1px solid hsl(var(--foreground) / 0.15)" }}>
                  <Search size={13} className="absolute left-5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="BOQ, project or activity…" className={`${INPUT} pl-7`} />
                </div>
              )}
              <div className="max-h-[40vh] xl:max-h-[70vh] overflow-y-auto">
                {isLoading ? (
                  <p className="p-4 text-sm text-muted-foreground">Loading…</p>
                ) : lines.length === 0 ? (
                  <p className="p-4 text-sm text-muted-foreground">
                    {boqs.length ? "No line matches." : <>No approved BOQ has an activity with checks yet. Set the checks on an activity in <Link to="/masters/engineering-activity" className="underline text-foreground">Engineering Activity Master</Link>.</>}
                  </p>
                ) : (
                  lines.map(({ b, l }) => {
                    const total = l.units * l.checkTypes;
                    const active = b.boqId === boqId && l.activityId === activityId;
                    return (
                      <button
                        key={`${b.boqId}-${l.activityId}`}
                        type="button"
                        onClick={() => pick(b.boqId, l.activityId)}
                        className={`w-full text-left px-4 py-3 border-b border-foreground/10 last:border-0 ${active ? "bg-primary/10" : "hover:bg-foreground/5"}`}
                        style={{ boxShadow: active ? "inset 3px 0 0 hsl(var(--foreground))" : undefined }}
                      >
                        <p className={LBL}>{b.boqNo} · {fmtDate(b.boqDate)}</p>
                        <p className="text-sm font-semibold text-foreground mt-0.5">{l.activityName}</p>
                        <p className="text-xs text-muted-foreground truncate">{[b.projectName, b.blockName, b.floorNo ? `Floor ${b.floorNo}` : null].filter(Boolean).join(" · ")}</p>
                        <p className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground mt-1">
                          {l.units ? `${l.approved} / ${total} approved` : "Not opened yet"}
                          {l.pending ? ` · ${l.pending} waiting` : ""}
                          {l.rejected ? <span className="text-destructive"> · {l.rejected} sent back</span> : null}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="min-w-0">
              {!boqId || !activityId ? (
                <div className="p-10 text-center text-sm text-muted-foreground" style={{ border: "1px dashed hsl(var(--foreground) / 0.4)" }}>
                  Pick a BOQ line to see its {boqs.length ? "units and their checks" : "checks"}.
                </div>
              ) : lineLoading ? (
                <div className="h-40 border border-foreground/20 bg-muted/30 animate-pulse" />
              ) : error ? (
                <div className="p-6 text-sm text-destructive" style={{ border: "1px solid hsl(var(--destructive))" }}>{(error as Error).message}</div>
              ) : detail ? (
                <LineGrid key={`${boqId}-${activityId}`} detail={detail} rights={rights} />
              ) : null}
            </div>
          </div>
        )}
      </SheetShell>
    </>
  );
}
