// Engineering → Progress (the Checking page): quality checks on an approved BOQ's activity lines. Pick a BOQ, then a line; its units (made from the
// line quantity — Pile 1 … Pile 120 — or the whole line) run down, the activity's checks across, in order. A check
// opens once the one before it is approved for that unit. Parts under ./checking: CheckDialog (one check),
// MaterialsDialog (material used per unit). Checks and their order are set in Engineering Activity Master; the checks
// themselves in Check Master.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Package, RefreshCw, Search } from "lucide-react";
import { SearchableSelect } from "@/components/SearchableSelect";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell, SheetMark } from "@/components/sheet/Sheet";
import { KEY_LINE, SheetStats } from "@/components/sheet/sheetParts";
import { usePageRights } from "@/hooks/usePageRights";
import { fmtDate } from "@/lib/format";
import { cellState, getCheck, getCheckBoqs, getLine, type CheckBoq, type CheckUnit, type LineCheck, type LineDetail } from "@/api/engChecksApi";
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

const LineGrid: React.FC<{ detail: LineDetail; rights: ReturnType<typeof usePageRights>; openCheckId?: number | null }> = ({ detail, rights, openCheckId }) => {
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE_ROWS);
  const [open, setOpen] = useState<{ unit: CheckUnit; check: LineCheck } | null>(null);
  const [materials, setMaterials] = useState<CheckUnit | null>(null);
  const { checks, units } = detail;
  const approvedBoq = detail.boq.status === "Approved";

  // Opened from the Approval Inbox (?check=): open that check once its line is here.
  const opened = useRef(false);
  useEffect(() => {
    if (!openCheckId || opened.current) return;
    for (const u of units) for (const c of checks) {
      if (u.checks[c.checkTypeId]?.id === openCheckId) {
        opened.current = true;
        setOpen({ unit: u, check: c });
        return;
      }
    }
  }, [openCheckId, units, checks]);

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
    return units.filter((u) => (filter === "all" || unitState(u, checks) === filter) && (!term || u.label.toLowerCase().includes(term) || (u.type ?? "").toLowerCase().includes(term)));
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
            {detail.line.breakdown.length && detail.line.unitName
              ? `BOQ breakdown ${detail.line.breakdown.length} type${detail.line.breakdown.length === 1 ? "" : "s"} · ${detail.line.breakdown.reduce((n, b) => n + b.count, 0).toLocaleString("en-IN")} nos · checked one by one`
              : `BOQ quantity ${detail.line.quantity.toLocaleString("en-IN")} ${detail.line.uom || ""} · ${detail.line.unitName ? `checked per ${detail.line.unitName.toLowerCase()}` : "checked as one line"}`}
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
          {/* Scrolls inside its own box so the checks row stays on top while the piles scroll under it. */}
          <div className="overflow-auto max-h-[calc(100vh-11rem)]">
            <table className="w-full text-sm" style={{ minWidth: 180 + checks.length * 120 }}>
              <thead>
                <tr>
                  <th className={`${LBL} text-left px-3 py-2 sticky left-0 top-0 z-30 bg-card`} style={{ boxShadow: "inset 0 -1px 0 hsl(var(--foreground) / 0.25)" }}>{unitWord}</th>
                  {checks.map((c, i) => (
                    <th key={c.checkTypeId} className={`${LBL} text-left px-3 py-2 whitespace-nowrap sticky top-0 z-20 bg-card`} style={{ boxShadow: "inset 0 -1px 0 hsl(var(--foreground) / 0.25)" }} title={c.isActive ? undefined : "Inactive in Check Master"}>
                      <span className="tabular-nums">{i + 1}</span> · <span className={c.isActive ? "text-foreground" : ""}>{c.name}</span>
                    </th>
                  ))}
                  <th className={`${LBL} text-right px-3 py-2 sticky top-0 z-20 bg-card`} style={{ boxShadow: "inset 0 -1px 0 hsl(var(--foreground) / 0.25)" }}>Material</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((u, i, list) => (
                  <React.Fragment key={u.id}>
                  {/* A line broken down by type in the BOQ: a band at the start of each type. */}
                  {u.type && u.type !== list[i - 1]?.type && (
                    <tr>
                      <td colSpan={checks.length + 2} className="px-3 pt-4 pb-2 bg-muted border-y border-foreground/40">
                        <span className="font-heading text-sm font-bold uppercase tracking-[0.06em] text-foreground">{u.type}</span>
                        <span className="font-heading text-xs font-semibold tabular-nums text-muted-foreground ml-2.5">
                          {(detail.line.breakdown.find((b) => b.type === u.type)?.count ?? rows.filter((x) => x.type === u.type).length).toLocaleString("en-IN")} nos
                        </span>
                      </td>
                    </tr>
                  )}
                  <tr className="border-b border-foreground/10 last:border-0 hover:bg-foreground/[0.02]">
                    <td className="px-3 py-2 sticky left-0 bg-card whitespace-nowrap">
                      <span className="font-heading font-semibold tabular-nums text-foreground">{u.type ? `${detail.line.unitName || "No."} ${u.typeNo}` : u.label}</span>
                      {u.beyondBoq && <span className={`${LBL} text-destructive ml-2`} title={u.type ? "The BOQ breakdown was lowered after this unit was checked" : "The BOQ quantity was lowered after this unit was checked"}>Beyond BOQ</span>}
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
                  </React.Fragment>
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

const boqPlace = (b: CheckBoq) => [b.projectName, b.blockName, b.floorNo ? `Floor ${b.floorNo}` : null].filter(Boolean).join(" · ");
const boqTotals = (b: CheckBoq) => b.lines.reduce(
  (t, l) => ({ total: t.total + l.units * l.checkTypes, approved: t.approved + l.approved, pending: t.pending + l.pending, rejected: t.rejected + l.rejected }),
  { total: 0, approved: 0, pending: 0, rejected: 0 },
);
const TH = `${LBL} text-left px-4 py-2 whitespace-nowrap`;
const TH_LINE = { borderBottom: "1px solid hsl(var(--foreground) / 0.25)" };

// Step 1 — no BOQ picked yet: every approved BOQ with checks, to pick one from.
const BoqTable: React.FC<{ boqs: CheckBoq[]; onPick: (b: CheckBoq) => void }> = ({ boqs, onPick }) => (
  <div className="bg-card" style={{ border: RULE }}>
    <div className="px-4 py-3 flex items-baseline gap-2" style={{ borderBottom: RULE }}>
      <span className={HEAD}>Pick a BOQ</span>
      <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">{boqs.length}</span>
    </div>
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr>
            <th className={TH} style={TH_LINE}>BOQ</th>
            <th className={TH} style={TH_LINE}>Project</th>
            <th className={TH} style={TH_LINE}>Lines</th>
            <th className={`${TH} text-right`} style={TH_LINE}>Checks approved</th>
            <th className={`${TH} text-right`} style={TH_LINE}>Waiting</th>
            <th className={`${TH} text-right`} style={TH_LINE}>Sent back</th>
          </tr>
        </thead>
        <tbody>
          {boqs.map((b) => {
            const t = boqTotals(b);
            return (
              <tr key={b.boqId} onClick={() => onPick(b)} className="border-b border-foreground/10 last:border-0 cursor-pointer hover:bg-foreground/[0.04]">
                <td className="px-4 py-2.5 whitespace-nowrap">
                  <button type="button" onClick={(e) => { e.stopPropagation(); onPick(b); }} className="font-heading font-semibold text-foreground hover:underline">{b.boqNo}</button>
                  <span className="block text-xs text-muted-foreground">{fmtDate(b.boqDate)}</span>
                </td>
                <td className="px-4 py-2.5 text-foreground">{boqPlace(b) || "—"}</td>
                <td className="px-4 py-2.5 text-muted-foreground">{b.lines.map((l) => l.activityName).join(", ")}</td>
                <td className="px-4 py-2.5 text-right font-heading tabular-nums whitespace-nowrap text-foreground">
                  {t.total ? `${t.approved.toLocaleString("en-IN")} / ${t.total.toLocaleString("en-IN")}` : <span className="text-muted-foreground">Not started</span>}
                </td>
                <td className="px-4 py-2.5 text-right font-heading tabular-nums text-foreground">{t.pending || "—"}</td>
                <td className={`px-4 py-2.5 text-right font-heading tabular-nums ${t.rejected ? "text-destructive" : "text-foreground"}`}>{t.rejected || "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  </div>
);

export default function Checking() {
  const rights = usePageRights("engineering-checking");
  const [params, setParams] = useSearchParams();
  const boqId = Number(params.get("boq")) || null;
  const checkParam = Number(params.get("check")) || null;
  const [q, setQ] = useState("");

  // ?check=<id> alone (from the Approval Inbox): find its BOQ line, then keep the id so the line opens that check.
  const { data: linked } = useQuery({ queryKey: ["eng-check", checkParam], queryFn: () => getCheck(checkParam as number), enabled: rights.canView && !!checkParam && !boqId });
  useEffect(() => {
    if (linked?.boqId && linked.activityId && !boqId) setParams({ boq: String(linked.boqId), activity: String(linked.activityId), check: String(linked.id) }, { replace: true });
  }, [linked, boqId, setParams]);

  const { data: boqs = [], isLoading, refetch, isFetching } = useQuery({ queryKey: ["eng-check-boqs"], queryFn: getCheckBoqs, enabled: rights.canView });
  const boq = boqs.find((b) => b.boqId === boqId) || null;
  // Step 2 — the BOQ's activity lines; the first one opens unless another is picked.
  const activityId = Number(params.get("activity")) || boq?.lines[0]?.activityId || null;
  const { data: detail, isLoading: lineLoading, error } = useQuery({
    queryKey: ["eng-check-line", boqId, activityId],
    queryFn: () => getLine(boqId as number, activityId as number),
    enabled: rights.canView && !!boqId && !!activityId,
  });

  const shownBoqs = useMemo(() => {
    const term = q.trim().toLowerCase();
    return boqs.filter((b) => !term || [b.boqNo, b.projectName, b.blockName, ...b.lines.map((l) => l.activityName)].some((x) => String(x || "").toLowerCase().includes(term)));
  }, [boqs, q]);
  const boqOptions = useMemo(() => boqs.map((b) => ({ value: String(b.boqId), label: `${b.boqNo} · ${boqPlace(b)}` })), [boqs]);

  const pickBoq = (id: number | null) => setParams(id ? { boq: String(id) } : {});
  const pickLine = (a: number) => boqId && setParams({ boq: String(boqId), activity: String(a) });

  return (
    <>
      <Breadcrumbs items={[{ label: "Engineering", path: "/engineering" }, { label: "Progress" }]} />
      <SheetShell
        eyebrow="CivilierERP · Engineering"
        title="Progress"
        subtitle="Pick a BOQ, then check its lines — each pile or unit goes through its checks one after another, with readings, images and approval."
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
        ) : isLoading ? (
          <div className="h-40 border border-foreground/20 bg-muted/30 animate-pulse" />
        ) : boqs.length === 0 ? (
          <div className="p-10 text-center text-sm text-muted-foreground" style={{ border: "1px dashed hsl(var(--foreground) / 0.4)" }}>
            No approved BOQ has an activity with checks yet. Set the checks on an activity in <Link to="/masters/engineering-activity" className="underline text-foreground">Engineering Activity Master</Link>.
          </div>
        ) : (
          <div className="space-y-4">
            {/* The BOQ being checked — or the search over BOQs before one is picked. */}
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-full sm:w-[26rem]">
                <span className={LBL}>BOQ</span>
                <div className="mt-1">
                  <SearchableSelect sheet options={boqOptions} value={boqId ? String(boqId) : ""} onChange={(v) => pickBoq(Number(v) || null)} placeholder="Pick a BOQ…" searchPlaceholder="BOQ no. or project…" />
                </div>
              </div>
              {boq ? (
                <button type="button" onClick={() => pickBoq(null)} className={`${KEY_LINE} h-9 px-3`}>
                  <ArrowLeft size={13} /> All BOQs
                </button>
              ) : boqs.length > 6 ? (
                <div className="relative w-full sm:w-64">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter BOQs…" className={`${INPUT} pl-7`} />
                </div>
              ) : null}
            </div>

            {!boq ? (
              boqId ? (
                <div className="p-6 text-sm text-muted-foreground" style={{ border: "1px dashed hsl(var(--foreground) / 0.4)" }}>That BOQ isn't approved or has no activity with checks. Pick another.</div>
              ) : shownBoqs.length ? (
                <BoqTable boqs={shownBoqs} onPick={(b) => pickBoq(b.boqId)} />
              ) : (
                <p className="p-6 text-center text-sm text-muted-foreground" style={{ border: RULE }}>No BOQ matches.</p>
              )
            ) : (
              <>
                {/* The BOQ's activity lines — pick one to check. */}
                <div className="bg-card flex flex-wrap items-stretch" style={{ border: RULE }}>
                  {boq.lines.map((l) => {
                    const active = l.activityId === activityId;
                    return (
                      <button
                        key={l.activityId}
                        type="button"
                        onClick={() => pickLine(l.activityId)}
                        className={`px-4 py-2.5 text-left border-r border-foreground/15 ${active ? "bg-primary/10" : "hover:bg-foreground/5"}`}
                        style={{ boxShadow: active ? "inset 0 -2px 0 hsl(var(--foreground))" : undefined }}
                        aria-pressed={active}
                      >
                        <span className="block text-sm font-semibold text-foreground">{l.activityName}</span>
                        <span className="block font-heading text-[0.6875rem] tabular-nums text-muted-foreground mt-0.5">
                          {l.units ? `${l.approved} / ${l.units * l.checkTypes} approved` : "Not opened yet"}
                          {l.pending ? ` · ${l.pending} waiting` : ""}
                          {l.rejected ? <span className="text-destructive"> · {l.rejected} sent back</span> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {lineLoading ? (
                  <div className="h-40 border border-foreground/20 bg-muted/30 animate-pulse" />
                ) : error ? (
                  <div className="p-6 text-sm text-destructive" style={{ border: "1px solid hsl(var(--destructive))" }}>{(error as Error).message}</div>
                ) : detail ? (
                  <LineGrid key={`${boqId}-${activityId}`} detail={detail} rights={rights} openCheckId={checkParam} />
                ) : null}
              </>
            )}
          </div>
        )}
      </SheetShell>
    </>
  );
}
