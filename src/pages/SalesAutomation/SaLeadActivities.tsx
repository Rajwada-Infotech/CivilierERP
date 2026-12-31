import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Mail, MapPin, MessageCircle, MessageSquarePlus, Pencil, Phone, Plus, StickyNote, Trash2, Users, X } from "lucide-react";
import type { ExportColumn } from "@/lib/export";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { toWhatsAppNumber } from "@/lib/phone";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { CALL_OUTCOMES, refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { CallDialog } from "@/components/crm/ContactActionBar";
import { ExportMenu } from "@/components/ExportMenu";
import { DateInput } from "@/components/ui/date-input";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { SaTabs } from "@/components/sa/SaTabs";
import { CONTACT_TYPES, FormDialog, inputCls, Labelled, LeadConfirm, LogDialog, send, useSalesUsers, ymd } from "@/components/sa/LeadActions";
import { dueIn, Fig, FigureButton, fmtDay, fmtPct, GridBar, GridSelect, leadPath, Pager, PeriodPicker, periodOf, plural, RecordGrid, RowMenu, SummaryBand, type GridCol, type RowAction } from "@/components/sa/saCells";

// What was done with the leads, day by day and by whom. Who to call next is the Calls page.

const API = "/api/sa/lead-activities";
interface Activity {
  Id: number; LeadId: number; LeadUid?: string; CustomerName?: string; Mobile?: string; Classification?: string; ActivityType: string; Outcome?: string; Summary?: string; DurationSeconds?: number;
  Day: string; Time: string; DayTotal: number; DayCalls: number; NextFollowupDate?: string; CreatedBy?: number; CreatedByName?: string;
  /** Late: its next call is overdue and nobody has been in touch since. Sent: a message that went out from here. */
  Late: boolean; Sent: boolean;
}
// The keys are the server's (FIGURES in backend/routes/saLeadActivities.js).
type FigureKey = "Activities" | "Calls" | "Spoken" | "Missed" | "Messages" | "Meetings" | "Leads";
type Figures = Record<FigureKey, number>;
interface Person extends Figures { Id: number; Name: string; LastDay?: string; LastTime?: string }
interface ActivityList { rows: Activity[]; total: number; figures: Figures }

async function load<T>(path: string): Promise<T> {
  const res = await fetchWithAuth(`${API}${path}`);
  if (!res.ok) throw await failure(res, "Couldn't load the activities.");
  return res.json();
}
const FIGURE_BUTTONS: { key: FigureKey; label: string; tone?: string }[] = [
  { key: "Activities", label: "Activities" }, { key: "Calls", label: "Calls" }, { key: "Spoken", label: "Spoken to", tone: "text-emerald-300" },
  { key: "Missed", label: "Not reached", tone: "text-amber-300" }, { key: "Messages", label: "Messages" }, { key: "Leads", label: "Leads contacted" },
];
const TYPES = [...CONTACT_TYPES, "SiteVisit"];
const typeLabel = (t: string) => (t === "SiteVisit" ? "Site visit" : t);
const ICONS: Record<string, React.ElementType> = { Call: Phone, WhatsApp: MessageCircle, SMS: MessageCircle, Email: Mail, Meeting: Users, SiteVisit: MapPin, Note: StickyNote };
const USUAL = "today";
const PAGE = 25;

const clock = (t?: string) => (t ? new Date(`2000-01-01T${t}`).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "");
const minutes = (s?: number) => (s ? (s < 60 ? `${s} sec` : `${Math.round(s / 60)} min`) : "");
const headline = (a: Activity) => [typeLabel(a.ActivityType), a.Outcome, minutes(a.DurationSeconds)].filter(Boolean).join(" · ");
const by = (a: Activity) => a.CreatedByName || (a.Sent ? "Sent by the system" : "System");
const dayName = (d: string) => { const n = dueIn(d); return `${n === 0 ? "Today, " : n === -1 ? "Yesterday, " : ""}${fmtDay(d)}`; };
/** What was said, unless it only repeats the outcome. */
const said = (a: Activity) => (a.Summary && a.Summary !== a.Outcome ? a.Summary : "");

const exportColumns: ExportColumn[] = [
  { header: "Date", accessor: "Date" }, { header: "Time", accessor: "At" }, { header: "Lead ID", accessor: "LeadUid" }, { header: "Customer", accessor: "CustomerName" }, { header: "Mobile", accessor: "Mobile" },
  { header: "Type", accessor: "Type" }, { header: "Outcome", accessor: "Outcome" }, { header: "Minutes", accessor: "Minutes" }, { header: "What was said", accessor: "Summary" }, { header: "Next call", accessor: "Next" }, { header: "By", accessor: "By" },
];
const toRecord = (a: Activity) => ({ ...a, Date: fmtDay(a.Day), At: clock(a.Time), Type: typeLabel(a.ActivityType), Minutes: a.DurationSeconds ? Math.round(a.DurationSeconds / 6) / 10 : "", Next: a.NextFollowupDate ? fmtDay(a.NextFollowupDate) : "", By: by(a) });
const peopleColumns: ExportColumn[] = [
  { header: "Person", accessor: "Name" }, { header: "Activities", accessor: "Activities" }, { header: "Calls", accessor: "Calls" }, { header: "Spoken to", accessor: "Spoken" }, { header: "Not reached", accessor: "Missed" },
  { header: "Messages", accessor: "Messages" }, { header: "Meetings", accessor: "Meetings" }, { header: "Leads", accessor: "Leads" }, { header: "Last activity", accessor: "Last" },
];
const lastOf = (p: Person) => (p.LastDay ? (dueIn(p.LastDay) === 0 ? clock(p.LastTime) : fmtDay(p.LastDay)) : "None yet");

/** Corrects what was noted, when it was noted wrong. */
const CorrectDialog: React.FC<{ activity: Activity; onClose: () => void }> = ({ activity: a, onClose }) => {
  const [f, setF] = useState({ Outcome: a.Outcome ?? "", Summary: a.Summary ?? "", NextFollowupDate: ymd(a.NextFollowupDate) });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  const outcomes = a.Outcome && !CALL_OUTCOMES.includes(a.Outcome) ? [a.Outcome, ...CALL_OUTCOMES] : CALL_OUTCOMES;
  return (
    <FormDialog title="Correct the note" leadId={a.LeadId} done="Note corrected" canSave={!!f.Summary.trim()} onClose={onClose} onSave={() => send(`${API}/${a.Id}`, "PUT", f, "Couldn't correct the note.")}>
      <p className="sm:col-span-2 text-sm text-muted-foreground break-words">{[a.CustomerName || a.LeadUid, typeLabel(a.ActivityType), `${fmtDay(a.Day)}, ${clock(a.Time)}`].filter(Boolean).join(" · ")}</p>
      <Labelled text="Outcome">
        {a.ActivityType === "Call" ? <select value={f.Outcome} onChange={set("Outcome")} className={inputCls}><option value="">Not noted</option>{outcomes.map((o) => <option key={o} value={o}>{o}</option>)}</select>
          : <input value={f.Outcome} maxLength={50} onChange={set("Outcome")} className={inputCls} />}
      </Labelled>
      <Labelled text="Next call"><DateInput value={f.NextFollowupDate} onChange={set("NextFollowupDate")} className={inputCls} /></Labelled>
      <Labelled text="What was said" className="sm:col-span-2"><textarea rows={3} value={f.Summary} onChange={set("Summary")} className={`${inputCls} resize-none`} /></Labelled>
    </FormDialog>
  );
};

const SaLeadActivities: React.FC = () => {
  const qc = useQueryClient();
  const rights = usePageRights("sa-lead-activities");
  const { currentUser, canDoAction } = useAuth();
  const { get, change, typed, setTyped } = useAddressFilters();
  const seesLeads = canDoAction("sa-leads", "view");
  const canLog = rights.canCreate || canDoAction("sa-inquiry", "create");
  const manager = currentUser?.role !== "sales_person";
  const people = manager && get("tab") === "people";
  const { data: users = [] } = useSalesUsers(manager && seesLeads);
  const team = currentUser?.role === "sales_team_lead" ? Number(currentUser.id) : null;
  const persons = users.filter((u) => !team || u.Id === team || u.TeamLeadId === team);

  const { from, to, dates, when } = periodOf(get, USUAL);
  const figure = FIGURE_BUTTONS.some((f) => f.key === get("figure")) || get("figure") === "Meetings" ? (get("figure") as FigureKey) : "";
  const page = Math.max(Number(get("page")) || 1, 1);
  const query = new URLSearchParams(Object.entries({ from, to, q: get("q"), type: get("type"), outcome: get("outcome"), person: manager ? get("person") : "", figure }).filter(([, v]) => v)).toString();
  const list = useQuery({
    queryKey: ["sa-lead-activities", query, page], queryFn: () => load<ActivityList>(`?${query}&page=${page}&pageSize=${PAGE}`), enabled: !people, staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const did = useQuery({ queryKey: ["sa-lead-activities", "people", from, to], queryFn: () => load<Person[]>(`/people?${dates.slice(1)}`), enabled: people, staleTime: 30_000, placeholderData: keepPreviousData });
  const { data, error, isLoading, isFetching, isPlaceholderData } = list;
  const shown = people ? did : list;
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;

  // The last activity of a page was deleted: go to the page before.
  useEffect(() => {
    if (!people && data && !isFetching && !isPlaceholderData && !rows.length && page > 1) change({ page: page > 2 ? String(page - 1) : "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, isFetching, isPlaceholderData, people]);

  const [dialog, setDialog] = useState<{ what: "log" | "correct" | "delete" | "call"; a?: Activity } | null>(null);
  const close = () => setDialog(null);
  const remove = async (a: Activity) => {
    close();
    try { await send(`${API}/${a.Id}`, "DELETE", undefined, "Couldn't delete the activity."); toast.success("Activity deleted"); await refreshSa(qc); }
    catch (e) { toast.error(translateError((e as Error).message)); }
  };
  // A phone dials straight away; a computer shows the number to dial or copy.
  const call = (a: Activity) => { if (window.matchMedia("(pointer: coarse)").matches) window.location.href = `tel:${a.Mobile}`; else setDialog({ what: "call", a }); };
  const actions = (a: Activity): (RowAction | false)[] => [
    !!a.Mobile && { label: "Call", icon: Phone, onClick: () => call(a) },
    !!a.Mobile && { label: "WhatsApp", icon: MessageCircle, onClick: () => { window.open(`https://wa.me/${toWhatsAppNumber(a.Mobile!)}`, "_blank", "noreferrer"); } },
    canLog && { label: "Log a call", icon: MessageSquarePlus, onClick: () => setDialog({ what: "log", a }) },
    rights.canEdit && !a.Sent && { label: "Correct the note", icon: Pencil, onClick: () => setDialog({ what: "correct", a }) },
    rights.canDelete && { label: "Delete", icon: Trash2, danger: true, onClick: () => setDialog({ what: "delete", a }) },
  ];
  const filtered = ["q", "type", "outcome", "figure"].some((k) => get(k)) || (manager && !!get("person"));
  const clear = () => { setTyped(""); change({ q: "", type: "", outcome: "", person: "", figure: "" }); };

  const days = [...new Set(rows.map((a) => a.Day))].map((d) => rows.filter((a) => a.Day === d));
  const row = (a: Activity) => {
    const name = a.CustomerName || a.LeadUid || "Lead";
    const Icon = ICONS[a.ActivityType] ?? MessageCircle;
    return (
      <li key={a.Id} className="flex items-start gap-3 px-4 py-3">
        <div className="min-w-0 flex-1 grid gap-x-4 gap-y-1 md:grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,2fr)_9rem]">
          <span className="text-xs leading-5 tabular-nums text-muted-foreground max-md:order-last">{clock(a.Time)}<span className="md:hidden"> · {by(a)}</span></span>
          <div className="min-w-0">
            {seesLeads ? <Link to={leadPath(a.LeadId)} className="text-sm font-medium text-foreground hover:text-primary hover:underline break-words">{name}</Link> : <span className="text-sm font-medium break-words">{name}</span>}
            {a.Mobile && <p className="text-xs tabular-nums text-muted-foreground">{a.Mobile}</p>}
          </div>
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-sm text-foreground"><Icon size={13} className="shrink-0 text-muted-foreground" aria-hidden />{headline(a)}</p>
            {said(a) && <p className="text-sm text-muted-foreground break-words line-clamp-3" title={a.Summary}>{a.Summary}</p>}
            {a.NextFollowupDate && <p className={`text-xs ${a.Late ? "font-medium text-red-600" : "text-muted-foreground"}`}>Next call {fmtDay(a.NextFollowupDate)}{a.Late && ", overdue"}</p>}
          </div>
          <span className="hidden md:block min-w-0 text-xs leading-5 text-muted-foreground break-words">{by(a)}</span>
        </div>
        <RowMenu name={`${name}, ${typeLabel(a.ActivityType)}`} actions={actions(a)} />
      </li>
    );
  };

  /** A person's count, opening the activities behind it. */
  const count = (p: Person, key: FigureKey, text: React.ReactNode = p[key]) => p[key]
    ? <button type="button" title="Open these activities" onClick={() => { setTyped(""); change({ tab: "", sort: "", q: "", type: "", outcome: "", person: String(p.Id), figure: key }, false); }} className="hover:text-primary hover:underline">{text}</button>
    : <span className="text-muted-foreground">0</span>;
  const col = (key: FigureKey, label: string, width: string, sub?: (p: Person) => React.ReactNode): GridCol<Person> => ({ key, label, num: true, width, sort: (p) => p[key], cell: (p) => (sub ? <Fig sub={sub(p)}>{count(p, key)}</Fig> : count(p, key)) });
  const cols: GridCol<Person>[] = [
    { key: "name", label: "Person", sort: (p) => p.Name, cell: (p) => <span className="block min-w-0"><span className="text-sm font-medium break-words">{p.Name}</span>{!p.Activities && <span className="block text-xs font-medium text-amber-600">Nothing logged</span>}</span> },
    col("Calls", "Calls", "5rem"), col("Spoken", "Spoken to", "6.5rem", (p) => (p.Calls && p.Spoken ? fmtPct((p.Spoken / p.Calls) * 100) : undefined)), col("Messages", "Messages", "6rem"),
    col("Meetings", "Meetings", "6rem"), col("Leads", "Leads", "5rem"),
    { key: "last", label: "Last activity", num: true, width: "8rem", sort: (p) => (p.LastDay ? Date.parse(`${p.LastDay}T${p.LastTime}`) : null), cell: lastOf },
  ];

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Engagement", "Activities"]} title="Activities" subtitle="Every call, message, meeting and note on your leads."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <RefreshButton dataUpdatedAt={shown.dataUpdatedAt} isFetching={shown.isFetching} onRefresh={shown.refetch} />
          {people ? <ExportMenu data={(did.data ?? []).map((p) => ({ ...p, Last: lastOf(p) }))} columns={peopleColumns} title="Activities by person" filename="activities-by-person" subtitle={when} disabled={!did.data?.length} />
            : <ExportMenu data={rows.map(toRecord)} fetchData={async () => (await load<{ rows: Activity[] }>(`?${query}&all=1`)).rows.map(toRecord)} columns={exportColumns} title="Activities" filename="activities" subtitle={when} disabled={!total} />}
          {canLog && seesLeads && <button type="button" onClick={() => setDialog({ what: "log" })} className="inline-flex items-center gap-1.5 min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white"><Plus size={14} /> Log activity</button>}
        </div>
      }>
      {!people && data && (
        <SummaryBand title={data.figures.Activities ? `${plural(data.figures.Calls, "call")}, ${data.figures.Spoken} spoken to` : "Nothing logged"} lines={[when]}>
          {FIGURE_BUTTONS.map((x) => <FigureButton key={x.key} value={data.figures[x.key]} label={x.label} tone={x.tone} on={figure === x.key} title={x.key === "Leads" ? "Each lead once, with its latest contact" : undefined} onClick={() => change({ figure: figure === x.key || x.key === "Activities" ? "" : x.key })} />)}
        </SummaryBand>
      )}
      {manager && <div className="border-b border-border"><SaTabs line tabs={[{ key: "", label: "Day by day" }, { key: "people", label: "By person" }]} active={people ? "people" : ""} onChange={(t) => change({ tab: t, sort: "" })} /></div>}

      <section className="overflow-hidden rounded-xl border border-border bg-card">
        {people ? <>
          <div className="border-b border-border px-4 py-2.5"><PeriodPicker get={get} change={change} usual={USUAL} daily /></div>
          {did.error && !did.data ? <p className="p-6 text-sm text-red-600">{(did.error as Error).message}</p> : !did.data ? <p className="p-6 text-sm text-muted-foreground">Loading activities…</p>
            : <RecordGrid rows={did.data} cols={cols} id={(p) => p.Id} sort={get("sort") || "-Calls"} onSort={(v) => change({ sort: v })} page={page} onPage={(n) => change({ page: n > 1 ? String(n) : "" })} empty="No salespeople yet." minWidth="46rem" />}
        </> : <>
          <GridBar search={typed} onSearch={setTyped} placeholder="Search lead, mobile or note">
            <PeriodPicker get={get} change={change} usual={USUAL} daily />
            <GridSelect label="Any type" value={get("type")} onChange={(v) => change({ type: v })} options={TYPES.map((t) => [t, typeLabel(t)] as const)} />
            <GridSelect label="Any outcome" value={get("outcome")} onChange={(v) => change({ outcome: v })} options={CALL_OUTCOMES.map((o) => [o, o] as const)} />
            {manager && <GridSelect label="Anyone" value={get("person")} onChange={(v) => change({ person: v })} options={persons.map((u) => [String(u.Id), u.Name] as const)} />}
            {filtered && <button type="button" onClick={clear} className="inline-flex h-9 items-center gap-1 px-2 text-xs text-primary hover:underline"><X size={13} /> Clear</button>}
          </GridBar>
          {error && !data ? <p className="p-6 text-sm text-red-600">{(error as Error).message}</p>
            : isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading activities…</p>
            : !rows.length ? <p className="p-6 text-center text-sm text-muted-foreground">{filtered ? "No activities match." : `Nothing logged: ${when.toLowerCase()}.`}</p>
            : days.map((list) => (
              <div key={list[0].Day}>
                <h2 className="border-b border-border bg-muted/40 px-4 py-2 text-sm font-semibold text-foreground">{dayName(list[0].Day)} <span className="font-normal text-muted-foreground">· {figure === "Leads" ? plural(list[0].DayTotal, "lead") : `${list[0].DayTotal} ${list[0].DayTotal === 1 ? "activity" : "activities"}, ${plural(list[0].DayCalls, "call")}`}</span></h2>
                <ul className="divide-y divide-border border-b border-border">{list.map(row)}</ul>
              </div>
            ))}
          <Pager page={page} size={PAGE} total={total} onPage={(p) => change({ page: p > 1 ? String(p) : "" })} />
        </>}
      </section>

      {dialog?.what === "log" && <LogDialog lead={dialog.a && { Id: dialog.a.LeadId, CustomerName: dialog.a.CustomerName, LeadUid: dialog.a.LeadUid, Mobile: dialog.a.Mobile, Classification: dialog.a.Classification }} onClose={close} />}
      {dialog?.what === "correct" && <CorrectDialog activity={dialog.a!} onClose={close} />}
      {dialog?.what === "call" && <CallDialog applicantName={dialog.a!.CustomerName || ""} mobile={dialog.a!.Mobile!} onClose={close} />}
      {dialog?.what === "delete" && <LeadConfirm title="Delete" lead={{ CustomerName: dialog.a!.CustomerName || dialog.a!.LeadUid, Mobile: `${headline(dialog.a!)}, ${fmtDay(dialog.a!.Day)}` }} onClose={close} onConfirm={() => void remove(dialog.a!)} />}
    </SalesAutoShell>
  );
};

export default SaLeadActivities;
