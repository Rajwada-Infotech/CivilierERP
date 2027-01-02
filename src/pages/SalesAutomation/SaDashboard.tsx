import React, { useMemo, useState, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { saDashboardPart } from "@/hooks/useLeadActivities";
import { SHEET_CSS, Detail, Skel, n0, fmtInt, money, share } from "@/components/sheet/Sheet";
import { LEAD_CLASSIFICATIONS, LEAD_CLOSED_STATUSES, LEAD_STAGES } from "@/components/sa/leadStages";
import { useSalesKind } from "@/components/sa/LeadActions";
import { ADVICE, cost, each, fmtDay, plural } from "@/components/sa/saCells";
import { getStatusLabel } from "@/components/StatusBadge";

// Sales Automation dashboard, drawn on the same sheet as the CRM and Admin dashboards: how the month is going, what is
// stuck, and where bookings come from. Nothing to set or pick; every figure opens the records it counts.
//
// Three requests (backend/routes/saDashboard.js): overview, attention (also the menu's counts) and campaigns, which is
// empty for anyone who may not see campaign money. A salesperson sees their own leads, a team lead their team's.

interface TeamRow { Id: number; Name: string; Target: number | null; Booked: number; Value: number; NewLeads: number; Calls: number; Visits: number; Overdue: number }
interface Overview {
  dates: { today: string; day: number; monthDays: number; monthStart: string; lastStart: string; lastEnd: string; backStart: string };
  backDays: number; stuckDays: number; target: { Bookings: number | null; Value: number | null };
  month: Record<"Booked" | "LastBooked" | "BookingValue" | "LastValue" | "Received" | "NewLeads" | "LastLeads" | "Visits" | "LastVisits", number>;
  results: Record<"Leads" | "Reached" | "Visited" | "Booked", number>;
  stages: Record<string, { Leads: number; Stuck: number }>; interest: Record<string, number>;
  trend: { Month: string; Leads: number; Booked: number }[]; lost: { Reason: string | null; Leads: number }[];
  team: { teams: (TeamRow & { LeadId: number; people: TeamRow[] })[]; noTeam: TeamRow[] } | null;
}
interface CampaignPart { Running: number; Spent: number; Leads: number; Booked: number; Undated: number; more: number; advice: { Id: number; Name: string; Advice: keyof typeof ADVICE; AdviceWhy: string }[] }

const SA = "/sales-automation";
const leadsPath = (o: Record<string, string | number>) => `${SA}/leads?${new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]))}`;

// What "Waiting on someone" checks — counts from GET /api/sa/dashboard/attention.
// Hot items are the ones costing leads right now. A null count (approvals, for non-admins) leaves the item out entirely.
// The days are Setup's.
type Limits = { notCalledDays: number; coldDays: number };
const ATTENTION: { key: string; label: string; note: string | ((a: Limits) => string); path: string; hot: boolean }[] = [
  { key: "followupsOverdue", label: "Follow-ups overdue", note: "Promised call date has passed", path: `${SA}/calls?figure=Overdue`, hot: true },
  { key: "notCalled", label: "Leads never called", note: (a: Limits) => `With a salesperson over ${plural(a.notCalledDays, "day")}, no call yet`, path: leadsPath({ figure: "NotCalled" }), hot: true },
  { key: "goingCold", label: "Interested, going cold", note: (a: Limits) => `Hot or warm, not spoken to for ${plural(a.coldDays, "day")}`, path: leadsPath({ figure: "GoingCold" }), hot: true },
  { key: "visitsToday", label: "Site visits today", note: "Scheduled for today, not yet completed", path: `${SA}/site-visits`, hot: false },
  { key: "toDistribute", label: "Waiting to be distributed", note: "No team lead or no salesperson yet", path: `${SA}/distribution`, hot: false },
  { key: "tasksOverdue", label: "Tasks overdue", note: "Past their due date, not done", path: `${SA}/lead-tasks?figure=Overdue`, hot: false },
  { key: "transfersPending", label: "Transfer requests", note: "Awaiting approval", path: `${SA}/lead-transfers`, hot: false },
];
const OPEN_STAGES = LEAD_STAGES.filter((s) => !LEAD_CLOSED_STATUSES.includes(s.key));
const RESULTS = ["Leads", "Reached", "Visited", "Booked"] as const;
const lastDay = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${new Date(y, m, 0).getDate()}`; };
const monthName = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(y, m - 1, 1).toLocaleString("en-IN", { month: "short" }); };

// The sheet's parts this page adds: figures that open their records, and bars.
const CSS = `
.crm-sheet a.open { color: inherit; text-decoration: none; }
.crm-sheet a.open:hover, .crm-sheet a.open:hover .figure { color: var(--blue); text-decoration: underline; text-underline-offset: 3px; }
.crm-sheet a:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.crm-sheet .kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 18px 24px; }
.crm-sheet .note { font-size: 12px; color: var(--graphite); }
.crm-sheet .bar { display: grid; align-items: center; gap: 12px; padding: 6px 0; font-size: 13px; }
.crm-sheet .track { height: 10px; background: var(--rule-soft); display: block; }
.crm-sheet .track > span { display: block; height: 10px; background: var(--blue); }
.crm-sheet .months { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 6px; }
@media (min-width: 1024px) { .crm-sheet .even { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 1023px) { .crm-sheet .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
/* Twelve names do not fit side by side on a phone, so there they stand upright. */
@media (max-width: 720px) { .crm-sheet .months { gap: 3px; } .crm-sheet .months .month { writing-mode: vertical-rl; transform: rotate(180deg); height: 34px; margin-inline: auto; } }
`;

const Kpi: React.FC<{ label: string; value: string; note: string; to: string }> = ({ label, value, note, to }) => (
  <Link to={to} className="open" style={{ display: "block", minWidth: 0 }}>
    <span className="label" style={{ display: "block", marginBottom: 8 }}>{label}</span>
    <span className="figure" style={{ display: "block", fontSize: "clamp(24px, 2.8vw, 38px)", whiteSpace: "nowrap" }}>{value}</span>
    <span className="note" style={{ display: "block", marginTop: 7 }}>{note}</span>
  </Link>
);

const Bar: React.FC<{ width: number; color?: string }> = ({ width, color }) => (
  <span className="track"><span className="grow" style={{ width: `${width}%`, background: color }} /></span>
);

/** A figure that opens its records; a zero opens nothing. */
const Fig: React.FC<{ n: number; to?: string; tone?: string; text?: string }> = ({ n, to, tone, text }) => {
  const shown = text ?? fmtInt(n);
  return n && to ? <Link to={to} className="open" style={{ color: tone }}>{shown}</Link> : <span style={{ color: n ? tone : "var(--graphite)" }}>{shown}</span>;
};

const Failed: React.FC<{ onRetry: () => void }> = ({ onRetry }) => (
  <p style={{ fontSize: 13, color: "var(--graphite)" }}>Couldn't load this part. <button type="button" className="link" onClick={onRetry}>Try again</button></p>
);

const SaDashboard: React.FC = () => {
  usePageRights("sa-leads");
  const qc = useQueryClient();
  const overview = useQuery(saDashboardPart("overview"));
  const campaigns = useQuery(saDashboardPart("campaigns"));
  const waiting = useQuery({ ...saDashboardPart("attention"), staleTime: 0 });
  const fetching = overview.isFetching || campaigns.isFetching || waiting.isFetching;
  const readAt = new Date(overview.dataUpdatedAt || Date.now());

  const o = overview.data as Overview | null | undefined;
  const c = campaigns.data as CampaignPart | null | undefined;

  const attention = useMemo(() => {
    const a = waiting.data ?? {};
    const items = ATTENTION.filter((i) => a[i.key] != null).map((i) => ({ ...i, note: typeof i.note === "function" ? i.note(a) : i.note, count: n0(a[i.key]) }));
    const open = items.filter((i) => i.count > 0).sort((x, y) => Number(y.hot) - Number(x.hot) || y.count - x.count);
    return { open, clear: items.filter((i) => i.count === 0), max: Math.max(1, ...open.map((i) => i.count)) };
  }, [waiting.data]);

  /** One part of the overview: its drawing, a wait, or what to do when it didn't load. */
  const part = (draw: (d: Overview) => React.ReactNode, h = 120) =>
    o ? draw(o) : overview.isLoading ? <><Skel h={30} w="55%" /><Skel h={h} /></> : <Failed onRetry={() => overview.refetch()} />;

  const month = (d: Overview) => {
    const { month: m, target: t, dates } = d;
    const booked = share(m.Booked, t.Bookings);
    const gone = share(dates.day, dates.monthDays);
    const left = n0(t.Bookings) - m.Booked;
    const bookedLeads = leadsPath({ result: "Booked", bookedFrom: dates.monthStart });
    return (
      <>
        <div className="kpis">
          <Kpi label="Booked" value={fmtInt(m.Booked)} note={t.Bookings ? `of ${fmtInt(t.Bookings)} target` : `${fmtInt(m.LastBooked)} last month`} to={bookedLeads} />
          <Kpi label="Booking value" value={money(m.BookingValue)} note={t.Value ? `of ${money(t.Value)} target` : `${money(m.LastValue)} last month`} to={bookedLeads} />
          <Kpi label="New leads" value={fmtInt(m.NewLeads)} note={`${fmtInt(m.LastLeads)} last month`} to={leadsPath({ from: dates.monthStart })} />
          <Kpi label="Visits done" value={fmtInt(m.Visits)} note={`${fmtInt(m.LastVisits)} last month`} to={`${SA}/site-visits?view=all&status=Completed&from=${dates.monthStart}&to=${dates.today}`} />
          <Kpi label="Received" value={money(m.Received)} note="on these bookings" to={bookedLeads} />
        </div>
        {t.Bookings ? (
          <>
            <div style={{ position: "relative", marginTop: 20 }}>
              <Bar width={booked} />
              <span title={`${Math.round(gone)}% of the month gone`} style={{ position: "absolute", top: -4, left: `min(${gone}%, calc(100% - 2px))`, width: 2, height: 18, background: "var(--ink)" }} />
            </div>
            <p className="note" style={{ margin: "10px 0 0" }}>
              {Math.round((m.Booked / t.Bookings) * 100)}% of the booking target, {Math.round(gone)}% of the month gone. {left > 0 ? `${plural(left, "more booking")} needed.` : "Target reached."}
            </p>
          </>
        ) : <p className="note" style={{ margin: "16px 0 0" }}>No booking target is set for this month.</p>}
      </>
    );
  };

  const funnel = (d: Overview) => {
    const drops = RESULTS.slice(1).map((k, i) => ({ from: RESULTS[i], to: k, of: d.results[RESULTS[i]], lost: d.results[RESULTS[i]] - d.results[k] }));
    const worst = drops.reduce((a, b) => (b.lost > a.lost ? b : a));
    if (!d.results.Leads) return <p className="note" style={{ fontSize: 13 }}>No leads came in the last {d.backDays} days.</p>;
    return (
      <>
        {RESULTS.map((k) => (
          <div key={k} className="bar" style={{ gridTemplateColumns: "64px minmax(0, 1fr) 48px 40px" }}>
            <span>{k}</span>
            <Bar width={share(d.results[k], d.results.Leads)} />
            <span className="num" style={{ fontWeight: 600 }}><Fig n={d.results[k]} to={leadsPath({ ...(k === "Leads" ? {} : { result: k }), from: d.dates.backStart })} /></span>
            <span className="num note">{k === "Leads" ? "" : `${Math.round(share(d.results[k], d.results.Leads))}%`}</span>
          </div>
        ))}
        {worst.lost > 0 && <p style={{ margin: "14px 0 0", fontSize: 13, color: "var(--ink-2)" }}>Most leads stop between <b style={{ fontWeight: 600, color: "var(--ink)" }}>{worst.from} and {worst.to}</b>: {fmtInt(worst.lost)} of {fmtInt(worst.of)}.</p>}
      </>
    );
  };

  const stages = (d: Overview) => {
    const max = Math.max(1, ...OPEN_STAGES.map((s) => n0(d.stages[s.key]?.Leads)));
    const mostStuck = Math.max(1, ...OPEN_STAGES.map((s) => n0(d.stages[s.key]?.Stuck)));
    const rated = [...LEAD_CLASSIFICATIONS.map((k) => [k, getStatusLabel(k)] as const), ["none", "Not rated"] as const].filter(([k]) => ["Hot", "Warm", "Cold", "none"].includes(k) || d.interest[k]);
    return (
      <>
        {OPEN_STAGES.map((s) => {
          const { Leads, Stuck } = d.stages[s.key] ?? { Leads: 0, Stuck: 0 };
          return (
            <div key={s.key} className="bar" style={{ gridTemplateColumns: "104px minmax(0, 1fr) 44px 64px" }}>
              <span>{s.label}</span>
              <Bar width={share(Leads, max)} />
              <span className="num" style={{ fontWeight: 600 }}><Fig n={Leads} to={leadsPath({ stage: s.key })} /></span>
              <span className="num" style={{ fontSize: 12, fontWeight: Stuck === mostStuck ? 600 : 400 }}>
                <Fig n={Stuck} text={`${fmtInt(Stuck)} stuck`} to={`${SA}/pipeline?figure=Stuck&stage=${s.key}`} tone={Stuck === mostStuck ? "var(--red)" : "var(--graphite)"} />
              </span>
            </div>
          );
        })}
        <p className="note" style={{ margin: "12px 0 0", lineHeight: 1.8 }}>
          Stuck: {d.stuckDays} days or more in the same stage
          {rated.map(([k, label]) => <React.Fragment key={k}> · <Fig n={n0(d.interest[k])} text={`${label} ${fmtInt(d.interest[k])}`} to={leadsPath({ figure: "OpenLeads", interest: k })} /></React.Fragment>)}
        </p>
      </>
    );
  };

  const teamRow = (p: TeamRow, d: Overview, team?: number) => {
    const whose: Record<string, string | number> = team ? { team } : { salesperson: p.Id };
    const strong = team ? 600 : 400;
    return (
      <tr key={`${team ? "t" : "p"}${p.Id}`} style={{ fontWeight: strong }}>
        <td style={{ paddingLeft: team ? 0 : 16, whiteSpace: "nowrap" }}><Link to={`${SA}/my-day?who=${team ?? p.Id}`} className="open" title="Open their day">{p.Name}</Link></td>
        <td className="num">{p.Target ?? "—"}</td>
        <td className="num"><Fig n={p.Booked} to={leadsPath({ ...whose, result: "Booked", bookedFrom: d.dates.monthStart })} /></td>
        <td className="num">{p.Value ? money(p.Value) : "—"}</td>
        <td className="num"><Fig n={p.NewLeads} to={leadsPath({ ...whose, from: d.dates.monthStart })} /></td>
        <td className="num"><Fig n={p.Calls} /></td>
        <td className="num"><Fig n={p.Visits} to={team ? undefined : `${SA}/site-visits?view=all&status=Completed&whose=${p.Id}&from=${d.dates.monthStart}&to=${d.dates.today}`} /></td>
        <td className="num"><Fig n={p.Overdue} to={leadsPath({ ...whose, figure: "Overdue" })} tone="var(--red)" /></td>
      </tr>
    );
  };
  const team = (d: Overview) => {
    const { teams, noTeam } = d.team!;
    if (!teams.length && !noTeam.length) return <p style={{ fontSize: 13, color: "var(--graphite)" }}>No teams yet.</p>;
    return (
      <div style={{ overflowX: "auto" }}>
        <table style={{ minWidth: 640 }}>
          <thead><tr>{["Name", "Target", "Booked", "Value", "New leads", "Calls", "Visits", "Overdue"].map((h, i) => <th key={h} className={i ? "num" : ""} style={i ? { textAlign: "right" } : undefined}>{h}</th>)}</tr></thead>
          <tbody>
            {teams.map((t) => <React.Fragment key={t.Id}>{teamRow(t, d, t.LeadId)}{t.people.map((p) => teamRow(p, d))}</React.Fragment>)}
            {noTeam.length > 0 && <tr><td colSpan={8} style={{ fontWeight: 600 }}>No team</td></tr>}
            {noTeam.map((p) => teamRow(p, d))}
          </tbody>
        </table>
      </div>
    );
  };

  const trend = (d: Overview) => {
    const max = Math.max(1, ...d.trend.map((x) => x.Leads));
    return (
      <>
        <div className="months">
          {d.trend.map((x) => {
            const from = `${x.Month}-01`, to = lastDay(x.Month);
            return (
              <div key={x.Month} style={{ textAlign: "center", minWidth: 0 }}>
                <Link to={leadsPath({ from, to })} className="open" aria-label={`${monthName(x.Month)}: ${plural(x.Leads, "lead")}`} style={{ height: 140, display: "flex", flexDirection: "column", justifyContent: "flex-end", gap: 5 }}>
                  <span style={{ fontSize: 11, fontWeight: 600 }}>{fmtInt(x.Leads)}</span>
                  <span style={{ height: Math.max(2, (x.Leads / max) * 115), background: "var(--blue)" }} />
                </Link>
                <span className="note month" style={{ display: "block", marginTop: 6, fontSize: 11 }}>{monthName(x.Month)}</span>
                <span style={{ fontSize: 12, fontWeight: 600 }}><Fig n={x.Booked} to={leadsPath({ result: "Booked", bookedFrom: from, bookedTo: to })} /></span>
              </div>
            );
          })}
        </div>
        <p className="note" style={{ margin: "10px 0 0" }}>Bars are leads. The number under each month is bookings.</p>
      </>
    );
  };

  const lost = (d: Overview) => (d.lost.length === 0 ? <p style={{ fontSize: 13, color: "var(--graphite)" }}>No leads were lost in the last {d.backDays} days.</p> : (
    <>
      {d.lost.map((l) => (
        <div key={l.Reason ?? "none"} className="bar" style={{ gridTemplateColumns: "minmax(0, 118px) minmax(0, 1fr) 40px" }}>
          <span>{l.Reason ?? "No reason given"}</span>
          <Bar width={share(l.Leads, d.lost[0].Leads)} />
          <span className="num" style={{ fontWeight: 600 }}><Fig n={l.Leads} to={leadsPath({ lostFrom: d.dates.backStart, reason: l.Reason ?? "none" })} /></span>
        </div>
      ))}
    </>
  ));

  // The Campaigns part is left out for anyone who may not see campaign money; the letters follow what is shown.
  const showCampaigns = campaigns.isLoading || !!c;
  const shown = ["month", "waiting", "funnel", "stages", ...(showCampaigns ? ["campaigns"] : []), ...(!o || o.team ? ["team"] : []), "trend", "lost"];
  const tag = (k: string) => String.fromCharCode(65 + shown.indexOf(k));
  const people = o?.team ? o.team.teams.reduce((n, t) => n + t.people.length, o.team.noTeam.length) : 0;

  const stagesPart = <Detail tag={tag("stages")} title="Open leads by stage" note={o ? `${fmtInt(OPEN_STAGES.reduce((n, s) => n + n0(o.stages[s.key]?.Leads), 0))} open` : undefined}>{part(stages, 180)}</Detail>;

  return (
    <div>
      <style>{SHEET_CSS + CSS}</style>
      <Breadcrumbs items={["Dashboard", "Sales Automation"]} />

      <div className="crm-sheet sheet-in">
        {/* Title block */}
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "stretch" }}>
          <div style={{ flex: "1 1 320px", padding: "22px 22px 20px", minWidth: 0 }}>
            <p className="label">CivilierERP · Sales automation</p>
            <h1 className="title" style={{ fontSize: "clamp(28px, 3.4vw, 44px)", margin: "8px 0 0", lineHeight: 1.05 }}>Sales dashboard</h1>
            <p style={{ margin: "8px 0 0", fontSize: 13, color: "var(--ink-2)", maxWidth: "60ch" }}>How the month is going, what is stuck, and where bookings come from.</p>
          </div>
          <div className="mono titleblock" style={{ flex: "1 1 280px", maxWidth: 380, minWidth: 240, display: "grid", gridTemplateColumns: "1fr 1fr", borderLeft: "1px solid var(--ink)", fontSize: 13 }}>
            <div style={{ gridColumn: "1 / -1", padding: "10px 14px", borderBottom: "1px solid var(--ink)" }}>
              <span className="label" style={{ display: "block", marginBottom: 3 }}>Date</span>
              {readAt.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
            </div>
            <div style={{ padding: "10px 14px", borderRight: "1px solid var(--ink)" }}>
              <span className="label" style={{ display: "block", marginBottom: 3 }}>Read at</span>
              {readAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
            </div>
            <div style={{ padding: "10px 14px", display: "flex", alignItems: "flex-end" }}>
              <button onClick={() => qc.invalidateQueries({ queryKey: ["sa-dashboard"] })} disabled={fetching} className="label link" style={{ color: "var(--blue)" }}>
                {fetching ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>
        </div>

        <Detail tag={tag("month")} title="This month" note={o ? `Compared with ${fmtDay(o.dates.lastStart)} – ${fmtDay(o.dates.lastEnd)}` : undefined}>{part(month, 60)}</Detail>

        <div className="grid2 even">
          <Detail tag={tag("waiting")} title="Waiting on someone" note={waiting.data ? `${attention.open.length} open · ${attention.clear.length} clear` : undefined}>
            {waiting.isLoading ? (<><Skel h={30} /><Skel h={30} /><Skel h={30} /></>) : !waiting.data ? <Failed onRetry={() => waiting.refetch()} /> : attention.open.length === 0 ? (
              <p style={{ fontSize: 14, color: "var(--ink-2)", margin: 0 }}>Nothing is waiting. All {attention.clear.length} checks are clear.</p>
            ) : (
              <>
                {attention.open.map((a, i) => (
                  <Link key={a.key} to={a.path} className={`row${a.hot ? " hot" : ""}`}>
                    <span className="mono" style={{ fontSize: 10, color: a.hot ? "var(--red)" : "var(--graphite)" }}>{String(i + 1).padStart(2, "0")}</span>
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: "block", fontSize: 13.5, fontWeight: 600, color: a.hot ? "var(--red)" : "var(--ink)" }}>{a.label}</span>
                      <span style={{ display: "block", height: 3, marginTop: 6, background: "var(--rule-soft)" }}>
                        <span className="grow" style={{ display: "block", height: 3, width: `${(a.count / attention.max) * 100}%`, background: a.hot ? "var(--red)" : "var(--blue)" }} />
                      </span>
                      <span style={{ display: "block", fontSize: 11.5, color: "var(--graphite)", marginTop: 5 }}>{a.note}</span>
                    </span>
                    <span className="figure" style={{ fontSize: 22, textAlign: "right", color: a.hot ? "var(--red)" : "var(--ink)" }}>{fmtInt(a.count)}</span>
                  </Link>
                ))}
                {attention.clear.length > 0 && <p className="note" style={{ margin: "12px 0 0", lineHeight: 1.7 }}>Clear: {attention.clear.map((x) => x.label).join(" · ")}</p>}
              </>
            )}
          </Detail>
          <Detail tag={tag("funnel")} title="From lead to booking" note={o ? `Leads of the last ${o.backDays} days` : undefined}>{part(funnel)}</Detail>
        </div>

        {!showCampaigns ? stagesPart : (
          <div className="grid2 even">
            {stagesPart}
            <Detail tag={tag("campaigns")} title="Campaigns" note={c ? `${fmtInt(c.Running)} running` : undefined}>
              {!c ? <><Skel h={30} w="60%" /><Skel h={120} /></> : (
                <>
                  <Link to={`${SA}/campaigns?period=month`} className="open" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12, marginBottom: 14, alignItems: "end" }}>
                    {[["Spent this month", money(c.Spent)], ["Per lead", cost(each(c.Spent, c.Leads))], ["Per booking", cost(each(c.Spent, c.Booked))]].map(([label, value]) => (
                      <span key={label}><span className="label" style={{ display: "block", marginBottom: 6 }}>{label}</span><span className="figure" style={{ fontSize: 22 }}>{value}</span></span>
                    ))}
                  </Link>
                  {c.Undated > 0 && <p className="note" style={{ margin: "0 0 10px" }}>Leaves out {plural(c.Undated, "campaign")} whose spend was typed on its ads, without a date.</p>}
                  {c.advice.length === 0 ? <p style={{ fontSize: 13, color: "var(--graphite)" }}>No running campaign needs a change.</p> : c.advice.map((a) => (
                    <Link key={a.Id} to={`${SA}/campaigns?open=${a.Id}`} className="row" style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }}>
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: "block", fontSize: 13.5, fontWeight: 600 }}>{a.Name}</span>
                        <span className="note">{a.AdviceWhy}</span>
                      </span>
                      <span className={`rounded border px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${ADVICE[a.Advice].cls}`}>{ADVICE[a.Advice].label}</span>
                    </Link>
                  ))}
                  {c.more > 0 && <p className="note" style={{ margin: "10px 0 0" }}><Link to={`${SA}/campaigns`} className="link">{fmtInt(c.more)} more to look at</Link></p>}
                </>
              )}
            </Detail>
          </div>
        )}

        {shown.includes("team") && <Detail tag={tag("team")} title="Team this month" note={o?.team ? `${plural(o.team.teams.length, "team")} · ${plural(people, "salesperson", "salespeople")}` : undefined}>{part(team)}</Detail>}

        <div className="grid2">
          <Detail tag={tag("trend")} title="Leads and bookings" note={o ? `Last ${o.trend.length} months` : undefined}>{part(trend, 160)}</Detail>
          <Detail tag={tag("lost")} title="Why leads were lost" note={o ? `Last ${o.backDays} days · ${fmtInt(o.lost.reduce((n, l) => n + l.Leads, 0))} lost` : undefined}>{part(lost)}</Detail>
        </div>
      </div>
    </div>
  );
};

// A salesperson's day starts on My Day: the module opens there once per sign-in, and the Dashboard link still opens
// the dashboard after that.
const SaHome: React.FC = () => {
  const { currentUser } = useAuth();
  const { ready, person } = useSalesKind();
  const [opened] = useState(() => sessionStorage.getItem("sa_opened") === String(currentUser?.id));
  const toMyDay = person && !opened;
  useEffect(() => { if (toMyDay) sessionStorage.setItem("sa_opened", String(currentUser?.id)); }, [toMyDay, currentUser?.id]);
  if (!ready && !opened) return null;
  return toMyDay ? <Navigate to="/sales-automation/my-day" replace /> : <SaDashboard />;
};

export default SaHome;
