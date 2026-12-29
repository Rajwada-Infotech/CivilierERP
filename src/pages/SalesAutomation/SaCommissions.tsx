import React, { useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, MoreHorizontal, Plus, Search } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { formatINR } from "@/utils/formatCurrency";
import type { ExportColumn } from "@/lib/export";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { ExportMenu } from "@/components/ExportMenu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { AskDialog, inputCls, Labelled, leadBtn, loadSa, send, useSalesUsers } from "@/components/sa/LeadActions";
import { FigureButton, fmtDay, leadPath, Pager, plural, rupees, SummaryBand } from "@/components/sa/saCells";

// What each person earns on a booking. Rates pass down from the company to a team to a person. An admin sees everyone,
// a team lead their own and their salespeople's, a salesperson only their own: the server sends nothing else.

const API = "/api/sa/commissions";
const PAGE = 25;
const MISSING = 5;

interface Share {
  Id: number; CommissionId: number; Level: "Salesperson" | "TeamLead"; UserId?: number; PersonName?: string; Rate?: number; Amount: number; Status: string;
  CreatedAt: string; ApprovedAt?: string; PaidAt?: string; ApprovedByName?: string; BookingId?: number; LeadId?: number; BookingValue?: number;
  FollowsBooking: boolean; CancelledAt?: string; Notes?: string; LeadUid?: string; CustomerName?: string; BookingNo?: string;
  ProjectName?: string; BlockName?: string; UnitNo?: string; BookingStatus?: string; PayablePct?: number; Payable: number; PaidPct?: number; InBooks?: number;
}
interface Answer { rows: Share[]; total: number; figures: Record<string, number>; admin: boolean; me: number }
interface Missing {
  BookingId: number; BookingNo: string; BookingDate?: string; ProjectName?: string; BlockName?: string; UnitNo?: string; CustomerName?: string; LeadId?: number; BookingValue: number;
  PersonId?: number; PersonName?: string; TeamLeadId?: number; TeamLeadName?: string; SpRate?: number; TlRate?: number;
}
interface Person { UserId?: number; PersonName?: string; Level: string; TeamId?: number; TeamName?: string; Bookings: number; Earned: number; Unpaid: number }
interface Rate { SpRate: number | null; TlRate: number | null }
interface Rates {
  company: Rate & { PayableAfterPct: number | null };
  teams: (Rate & { Id: number; Name: string; TeamLeadName?: string })[];
  people: (Rate & { TeamId: number; UserId: number; Name: string; IsLead: number })[];
}

const VIEWS: [string, string][] = [["", "All"], ["Pending", "Waiting"], ["Approved", "To pay"], ["Recover", "To recover"], ["Paid", "Paid"], ["Cancelled", "Cancelled"]];
const LEVEL = { Salesperson: "Salesperson", TeamLead: "Team lead" };
const card = "rounded-xl border border-border bg-card overflow-hidden";
const unitOf = (x: { BlockName?: string; UnitNo?: string; BookingNo?: string }) => [x.BlockName, x.UnitNo].filter(Boolean).join(", ") || x.BookingNo || "";
const pctText = (v?: number | null) => `${Number(v ?? 0).toFixed(2)}%`;
const unpaidText = (v: number) => (v > 0 ? `${formatINR(v)} unpaid` : v < 0 ? `${formatINR(-v)} to recover` : "All paid");
const standing = (s: Share) => {
  if (s.Status === "Pending") return { text: "Waiting for approval", tone: "text-amber-700 dark:text-amber-400", note: `Since ${fmtDay(s.CreatedAt)}` };
  if (s.Status === "Cancelled") return { text: "Cancelled", tone: "text-muted-foreground", note: "" };
  if (s.Status === "Paid") return { text: `${s.Amount < 0 ? "Recovered" : "Paid"} ${fmtDay(s.PaidAt)}`, tone: "text-emerald-700 dark:text-emerald-400", note: "" };
  if (s.Amount < 0) return { text: "To recover", tone: "text-red-600", note: s.CancelledAt || s.BookingStatus === "Cancelled" ? "Booking cancelled after payment" : "Price or rate fell after payment" };
  return s.Payable ? { text: "Ready to pay", tone: "text-blue-700 dark:text-blue-400", note: s.ApprovedByName ? `Approved by ${s.ApprovedByName}` : "Approved" }
    : { text: "Waiting for the customer", tone: "text-amber-700 dark:text-amber-400", note: `Paid ${Math.floor(Number(s.PaidPct ?? 0))}% of ${Number(s.PayablePct)}% needed` };
};
const exportColumns: ExportColumn[] = [
  { header: "Customer", accessor: "CustomerName" }, { header: "Booking", accessor: "BookingNo" }, { header: "Unit", accessor: "Unit" }, { header: "Value before GST", accessor: "BookingValue" },
  { header: "Person", accessor: "PersonName" }, { header: "Level", accessor: "Level" }, { header: "Rate %", accessor: "Rate" }, { header: "Commission", accessor: "Amount" }, { header: "Status", accessor: "Standing" },
];

/** Company, teams and people with the rate each one gets, and where it comes from when it isn't their own. */
const RatesCard: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ["sa-commission-rates"], queryFn: () => loadSa<Rates>(`${API}/rates`, "Couldn't load the commission rates."), staleTime: 60_000 });
  const unset = !!data && data.company.SpRate === null && data.company.TlRate === null;
  const [shown, setShown] = useState<boolean | null>(null);
  const open = shown ?? unset;
  const [team, setTeam] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ name: string; TeamId?: number; UserId?: number; above?: string } | null>(null);
  const [form, setForm] = useState({ SpRate: "", TlRate: "", PayableAfterPct: "" });
  const [saving, setSaving] = useState(false);
  const edit = (who: NonNullable<typeof editing>, r: Rate & { PayableAfterPct?: number | null }) => {
    const text = (v?: number | null) => (v === null || v === undefined ? "" : String(v));
    setForm({ SpRate: text(r.SpRate), TlRate: text(r.TlRate), PayableAfterPct: text(r.PayableAfterPct) });
    setEditing(who);
  };
  const save = async () => {
    setSaving(true);
    try {
      await send(`${API}/rates`, "PUT", { TeamId: editing?.TeamId, UserId: editing?.UserId, ...form }, "Couldn't save the rates.");
      toast.success("Rates saved");
      setEditing(null);
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  const cell = (own: number | null, above: [number | null, string][]) => {
    if (own !== null) return <span className="font-medium text-foreground tabular-nums">{pctText(own)}</span>;
    const from = above.find(([v]) => v !== null);
    return <span className="text-xs text-muted-foreground tabular-nums">{from ? `${pctText(from[0])} from ${from[1]}` : "Not set"}</span>;
  };
  const row = "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_3.5rem] sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_3.5rem] [&>*:first-child]:col-span-3 sm:[&>*:first-child]:col-span-1 items-center gap-x-2 gap-y-1 px-4 py-2 border-t border-border text-sm";
  const editBtn = (name: string, onClick: () => void) => (canEdit ? <button type="button" aria-label={`Edit rates of ${name}`} onClick={onClick} className={leadBtn}>Edit</button> : <span />);
  if (error) return <p className={`${card} p-4 text-sm text-red-600`}>{(error as Error).message}</p>;
  if (!data) return null;
  const { company } = data;
  return (
    <section className={card}>
      <button type="button" aria-expanded={open} onClick={() => setShown(!open)} className="flex w-full flex-wrap items-center gap-x-2 px-4 py-3 text-left">
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        <span className="text-sm font-semibold text-foreground">Commission rates</span>
        <span className="text-xs text-muted-foreground">{unset ? "Not set yet. New bookings get no commission until you set them." : `Salesperson ${pctText(company.SpRate)} · Team lead ${pctText(company.TlRate)}${company.PayableAfterPct ? ` · Payable once the customer has paid ${Number(company.PayableAfterPct)}%` : ""}`}</span>
      </button>
      {open && (
        <div>
          <div className={`${row} text-xs text-muted-foreground`}><span className="hidden sm:block">Level</span><span>Salesperson gets</span><span>Team lead gets</span><span /></div>
          <div className={row}><span className="font-semibold">Company</span>{cell(company.SpRate, [])}{cell(company.TlRate, [])}{editBtn("the company", () => edit({ name: "Company" }, company))}</div>
          {data.teams.map((t) => {
            const people = data.people.filter((p) => p.TeamId === t.Id);
            return (
              <React.Fragment key={t.Id}>
                <div className={row}>
                  <button type="button" aria-expanded={team === t.Id} onClick={() => setTeam(team === t.Id ? null : t.Id)} className="flex min-w-0 items-center gap-1 pl-2 sm:pl-4 text-left font-medium">
                    {team === t.Id ? <ChevronDown size={14} className="shrink-0" /> : <ChevronRight size={14} className="shrink-0" />}<span className="min-w-0 break-words">{t.Name}</span>
                  </button>
                  {cell(t.SpRate, [[company.SpRate, "company"]])}{cell(t.TlRate, [[company.TlRate, "company"]])}
                  {editBtn(t.Name, () => edit({ name: t.Name, TeamId: t.Id, above: "the company's rate" }, t))}
                </div>
                {team === t.Id && people.map((p) => (
                  <div key={p.UserId} className={row}>
                    <span className="min-w-0 break-words pl-6 sm:pl-10">{p.Name}{p.IsLead ? <span className="block text-xs text-muted-foreground">Team lead</span> : null}</span>
                    {cell(p.SpRate, [[t.SpRate, t.Name], [company.SpRate, "company"]])}{cell(p.TlRate, [[t.TlRate, t.Name], [company.TlRate, "company"]])}
                    {editBtn(p.Name, () => edit({ name: p.Name, UserId: p.UserId, above: "the team's rate" }, p))}
                  </div>
                ))}
              </React.Fragment>
            );
          })}
        </div>
      )}
      {editing && (
        <AskDialog title={`Commission rates: ${editing.name}`} action="Save rates" saving={saving} onSave={save} onClose={() => setEditing(null)}>
          <div className="grid grid-cols-2 gap-3">
            <Labelled text="Salesperson gets (%)"><input type="number" min={0} max={100} step="0.01" value={form.SpRate} onChange={(e) => setForm({ ...form, SpRate: e.target.value })} className={inputCls} /></Labelled>
            <Labelled text="Team lead gets (%)"><input type="number" min={0} max={100} step="0.01" value={form.TlRate} onChange={(e) => setForm({ ...form, TlRate: e.target.value })} className={inputCls} /></Labelled>
          </div>
          {editing.above ? <p className="text-xs text-muted-foreground">Leave a rate empty to take {editing.above}.</p>
            : <Labelled text="Payable once the customer has paid (% of the price)"><input type="number" min={0} max={100} step="0.01" value={form.PayableAfterPct} onChange={(e) => setForm({ ...form, PayableAfterPct: e.target.value })} className={inputCls} /></Labelled>}
          <p className="text-xs text-muted-foreground">{editing.UserId ? `Paid on sales by ${editing.name}. ` : ""}Used for new commissions. Those already made keep their rates.</p>
        </AskDialog>
      )}
    </section>
  );
};

/** Adds a commission to a booking, or changes who earns and the rates of one. */
const CommissionForm: React.FC<{ booking?: Missing; share?: Share; admin: boolean; onClose: () => void }> = ({ booking, share, admin, onClose }) => {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<Missing | undefined>(booking);
  const [find, setFind] = useState("");
  const { data: found, isFetching } = useQuery({
    queryKey: ["sa-commission-find", find.trim()], enabled: !share && !picked && find.trim().length > 1, staleTime: 30_000,
    queryFn: () => loadSa<{ rows: Missing[] }>(`${API}/missing?q=${encodeURIComponent(find.trim())}`, "Couldn't search the bookings."),
  });
  // Changing one: both levels of the same commission are read, since the row clicked is only one person's.
  const { data: both } = useQuery({
    queryKey: ["sa-commissions", "one", share?.CommissionId], enabled: !!share,
    queryFn: () => loadSa<{ people: Record<string, number | string | null> }>(`${API}/${share!.CommissionId}`, "Couldn't load the commission."),
  });
  const { data: users = [] } = useSalesUsers(admin);
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const from: Record<string, unknown> = share ? { ...both?.people } : picked ? { SalespersonId: picked.PersonId, TeamLeadId: picked.TeamLeadId, SpRate: picked.SpRate, TlRate: picked.TlRate } : {};
  const val = (k: string) => form[k] ?? (from[k] === null || from[k] === undefined ? "" : String(from[k]));
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  const value = Number(share?.BookingValue ?? picked?.BookingValue ?? 0);
  const earns = (rate: string) => formatINR(Math.round(value * Number(rate || 0)) / 100);
  const save = async () => {
    setSaving(true);
    try {
      const body = admin ? { SalespersonId: val("SalespersonId"), TeamLeadId: val("TeamLeadId"), SpRate: val("SpRate"), TlRate: val("TlRate"), Notes: val("Notes") } : { Notes: val("Notes") };
      if (share) await send(`${API}/${share.CommissionId}`, "PUT", body, "Couldn't save the commission.");
      else await send(API, "POST", { ...body, BookingId: picked!.BookingId }, "Couldn't add the commission.");
      toast.success(share ? "Commission saved" : "Commission added");
      onClose();
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  const people = (k: string, rate: string, label: string, role: string) => (
    <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
      <Labelled text={label}>
        {admin ? (
          <select value={val(k)} onChange={set(k)} className={inputCls}>
            <option value="">Nobody</option>
            {users.filter((u) => k === "SalespersonId" || u.role === role || String(u.Id) === val(k)).map((u) => <option key={u.Id} value={u.Id}>{u.Name}</option>)}
          </select>
        ) : <p className="py-1.5 text-sm">{(k === "SalespersonId" ? picked?.PersonName : picked?.TeamLeadName) || "Nobody"}</p>}
      </Labelled>
      <Labelled text="Rate (%)">{admin ? <input type="number" min={0} max={100} step="0.01" value={val(rate)} onChange={set(rate)} className={inputCls} /> : <p className="py-1.5 text-sm">{pctText(Number(val(rate)))}</p>}</Labelled>
      {val(k) && <p className="col-span-2 -mt-2 text-xs text-muted-foreground tabular-nums">Earns {earns(val(rate))}</p>}
    </div>
  );
  const head = share ?? picked;
  return (
    <AskDialog title={share ? "Change commission" : "Add commission"} action={share ? "Save" : "Add commission"} saving={saving} disabled={!head || (!!share && !both)} onSave={save} onClose={onClose}>
      {!head ? (
        <>
          <Labelled text="Find the booking"><input autoFocus type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Customer, booking number or unit" className={inputCls} /></Labelled>
          <ul className="divide-y divide-border rounded-lg border border-border empty:hidden">
            {found?.rows.map((b) => <li key={b.BookingId}><button type="button" onClick={() => setPicked(b)} className="w-full px-3 py-2 text-left text-sm hover:bg-muted"><span className="font-medium">{b.CustomerName}</span><span className="block text-xs text-muted-foreground">{unitOf(b)} · {b.BookingNo} · {rupees(b.BookingValue)}</span></button></li>)}
          </ul>
          {found && !found.rows.length && !isFetching && <p className="text-sm text-muted-foreground">No live booking without a commission matches.</p>}
        </>
      ) : (
        <>
          <div className="rounded-lg border border-border px-3 py-2 text-sm"><p className="font-medium">{head.CustomerName}</p><p className="text-xs text-muted-foreground tabular-nums">{unitOf(head)} · {formatINR(value)} before GST</p></div>
          {people("SalespersonId", "SpRate", "Salesperson", "sales_person")}
          {people("TeamLeadId", "TlRate", "Team lead", "sales_team_lead")}
          <Labelled text="Note (optional)"><textarea rows={2} value={val("Notes")} onChange={set("Notes")} className={`${inputCls} resize-none`} /></Labelled>
          {share && <p className="text-xs text-muted-foreground">What is unpaid needs approval again. If someone was already paid, only the difference is added or recovered.</p>}
        </>
      )}
    </AskDialog>
  );
};

const SaCommissions: React.FC = () => {
  usePageRights("sa-commissions");
  const qc = useQueryClient();
  const { canDoAction } = useAuth();
  const { get, change, typed, setTyped } = useAddressFilters();
  const view = get("view") === "PaidMonth" || VIEWS.some(([k]) => k === get("view")) ? get("view") : "";
  const person = get("person");
  const page = Math.max(Number(get("page")) || 1, 1);
  const filters = `view=${view}&person=${person}&q=${encodeURIComponent(get("q"))}`;
  const { data, error, isLoading, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-commissions", filters, page], queryFn: () => loadSa<Answer>(`${API}?${filters}&page=${page}&pageSize=${PAGE}`, "Couldn't load the commissions."), staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const { data: everyone = [] } = useQuery({ queryKey: ["sa-commissions", "people"], queryFn: () => loadSa<Person[]>(`${API}/people`, "Couldn't load who earned what."), staleTime: 60_000 });
  const people = everyone.filter((p) => Number(p.Earned) || Number(p.Unpaid));
  const admin = !!data?.admin;
  const canEdit = admin && canDoAction("sa-commissions", "edit");
  const canCreate = canDoAction("sa-commissions", "create");
  const [missingPage, setMissingPage] = useState(1);
  const { data: missing } = useQuery({
    queryKey: ["sa-commissions", "missing", missingPage], enabled: canCreate, queryFn: () => loadSa<{ rows: Missing[]; total: number }>(`${API}/missing?page=${missingPage}`, "Couldn't load the bookings without a commission."), staleTime: 60_000, placeholderData: keepPreviousData,
  });
  const [ticked, setTicked] = useState<Map<number, number>>(new Map());
  const [form, setForm] = useState<{ booking?: Missing; share?: Share } | null>(null);
  const [asking, setAsking] = useState<{ share: Share; what: "early" | "cancel" } | null>(null);
  const [saving, setSaving] = useState(false);
  const show = (patch: Record<string, string>) => { setTicked(new Map()); change(patch); };

  const run = async (work: () => Promise<string>) => {
    setSaving(true);
    try { toast.success(await work()); setAsking(null); setTicked(new Map()); await refreshSa(qc); }
    catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  const move = (ids: number[], to: "Approved" | "Paid", early = false) => run(async () => {
    const r = await send(`${API}/shares/status`, "POST", { ids, to, early }, "Couldn't save that.");
    if (r.unbooked) toast.warning(`${plural(r.unbooked, "payment")} not in the books. Use "Try again" on the line.`);
    if (r.left) toast.info(`${r.left} left out. ${r.why}`);
    return `${plural(r.done, "commission")} ${to === "Approved" ? "approved" : view === "Recover" ? "recovered" : "marked paid"}`;
  });

  const f = data?.figures ?? {};
  const rows = data?.rows ?? [];
  // Ticking is for one kind of step at a time, so only in a view where every line takes the same one.
  const step = canEdit && !!data?.total ? ({ Pending: ["Approved", "Approve"], Approved: ["Paid", "Mark paid"], Recover: ["Paid", "Mark recovered"] } as Record<string, ["Approved" | "Paid", string]>)[view] : undefined;
  const total = [...ticked.values()].reduce((a, b) => a + b, 0);
  const tickAll = async () => {
    if (ticked.size) return setTicked(new Map());
    try { const r = await loadSa<{ shares: { Id: number; Amount: number; Payable: number; UserId?: number }[] }>(`${API}?${filters}&ids=1`, "Couldn't tick them."); setTicked(new Map(r.shares.filter((s) => (view === "Pending" ? s.UserId !== data?.me : s.Payable)).map((s) => [s.Id, s.Amount]))); }
    catch (e) { toast.error((e as Error).message); }
  };
  const due = Number(admin ? f.Pending + f.Approved : f.MyDue) || 0;
  const teamDue = (Number(f.Pending) || 0) + (Number(f.Approved) || 0) + (Number(f.Recover) || 0) - due;
  const missingTotal = missing?.total ?? 0;
  const teams = [...new Map(people.map((p) => [p.TeamId ?? 0, p.TeamName])).entries()];
  const names = [...new Map(everyone.filter((p) => p.UserId).map((p) => [p.UserId!, p.PersonName])).entries()];
  const figure = (key: string, label: string, tone?: string) => (
    <FigureButton key={key} value={Number(f[`${key}Count`]) || 0} text={formatINR(Math.abs(Number(f[key]) || 0))} label={`${label} · ${Number(f[`${key}Count`]) || 0}`} tone={tone} on={view === key} onClick={() => show({ view: view === key ? "" : key })} />
  );

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Finance", "Commissions"]} title="Commissions"
      action={<div className="flex items-center gap-2"><RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />
        {canCreate && admin && <button type="button" onClick={() => setForm({})} className={leadBtn}><Plus size={14} /> Add commission</button>}</div>}>
      {data && (
        <SummaryBand title={due ? `${formatINR(Math.abs(due))} ${admin ? "to pay out" : due > 0 ? "coming to you" : "to be recovered from you"}` : admin ? "Nothing to pay out" : "Nothing waiting for you"}
          lines={[!admin && teamDue !== 0 && `Your team's salespeople: ${formatINR(teamDue)}`, `${formatINR(Number(admin ? f.PaidYear : f.MyPaidYear) || 0)} paid${admin ? "" : " to you"} this financial year`]}>
          {figure("Pending", "Waiting for approval", "text-amber-300")}
          {figure("Approved", "Approved, not paid")}
          {figure("PaidMonth", "Paid this month")}
          {(Number(f.RecoverCount) > 0 || admin) && figure("Recover", "To recover", "text-red-300")}
        </SummaryBand>
      )}

      {admin && <RatesCard canEdit={canEdit} />}

      {missingTotal > 0 && (
        <section className={card}>
          <h2 className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-sm font-semibold text-foreground">Bookings with no commission yet <span className="text-xs font-normal text-muted-foreground">{plural(missingTotal, "booking")}</span></h2>
          <ul className="divide-y divide-border border-t border-border">
            {missing!.rows.map((b) => (
              <li key={b.BookingId} className="grid gap-x-4 gap-y-1 px-4 py-2.5 text-sm sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_9rem] sm:items-center">
                <div className="min-w-0"><p className="font-medium text-foreground">{b.CustomerName}</p><p className="text-xs text-muted-foreground">{unitOf(b)}{b.BookingDate ? ` · Booked ${fmtDay(b.BookingDate)}` : ""}</p></div>
                <div className="min-w-0 text-xs text-muted-foreground"><p className="text-foreground">{b.PersonName || "No salesperson"}</p>{b.TeamLeadName && <p>Team lead: {b.TeamLeadName}</p>}</div>
                <p className="tabular-nums">{formatINR(b.BookingValue)}<span className="text-xs text-muted-foreground"> before GST</span></p>
                <button type="button" onClick={() => setForm({ booking: b })} className={`${leadBtn} justify-center`}>Add commission</button>
              </li>
            ))}
          </ul>
          <Pager page={missingPage} size={MISSING} total={missingTotal} onPage={setMissingPage} />
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <div className="relative w-full sm:w-64">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Customer, lead or booking" aria-label="Search commissions" className="w-full min-h-9 rounded-lg border border-border bg-background pl-8 pr-2 text-sm" />
        </div>
        {names.length > 1 && (
          <select value={person} onChange={(e) => show({ person: e.target.value })} aria-label="Person" className="min-h-9 flex-1 sm:flex-none rounded-lg border border-border bg-background px-2 text-sm">
            <option value="">Everyone</option>
            {names.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
        <select value={view === "PaidMonth" ? "Paid" : view} onChange={(e) => show({ view: e.target.value })} aria-label="Status" className="min-h-9 flex-1 sm:flex-none rounded-lg border border-border bg-background px-2 text-sm">
          {VIEWS.map(([k, label]) => <option key={k} value={k}>{label === "All" ? "Any status" : label}</option>)}
        </select>
        <div className="sm:ml-auto"><ExportMenu data={rows.map((s) => ({ ...s, Unit: unitOf(s), Standing: standing(s).text }))} fetchData={async () => (await loadSa<Answer>(`${API}?${filters}&all=1`, "Couldn't export.")).rows.map((s) => ({ ...s, Unit: unitOf(s), Standing: standing(s).text }))} columns={exportColumns} title="Commissions" filename="commissions" disabled={!data?.total} /></div>
      </div>

      {error && !data ? <p className={`${card} p-6 text-sm text-red-600`}>{(error as Error).message}</p> : isLoading ? <p className={`${card} p-6 text-sm text-muted-foreground`}>Loading…</p> : (
        <section className={card}>
          {step && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2">
              <label className="flex items-center gap-2 text-xs text-foreground"><input type="checkbox" checked={ticked.size > 0} onChange={tickAll} /> {ticked.size ? <span className="tabular-nums">{ticked.size} ticked · {formatINR(Math.abs(total))}</span> : "Tick all"}</label>
              <button type="button" disabled={!ticked.size || saving} onClick={() => move([...ticked.keys()], step[0])} className="min-h-9 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40">{step[1]}{ticked.size ? ` ${ticked.size}` : ""}</button>
            </div>
          )}
          {!rows.length && <p className="p-6 text-center text-sm text-muted-foreground">No commissions here.</p>}
          <ul className="divide-y divide-border">
            {rows.map((s) => {
              const at = standing(s);
              const own = s.UserId === data?.me;
              return (
                <li key={s.Id} className="flex gap-3 px-4 py-3 text-sm">
                  {step && <input type="checkbox" aria-label={`Tick ${s.PersonName ?? ""}, ${s.CustomerName ?? ""}`} className="mt-1" checked={ticked.has(s.Id)} onChange={() => setTicked((t) => { const n = new Map(t); if (!n.delete(s.Id)) n.set(s.Id, s.Amount); return n; })} />}
                  <div className={`grid min-w-0 flex-1 gap-x-4 gap-y-1 ${canEdit ? "sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.1fr)_12rem]" : "sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.1fr)]"} sm:items-center`}>
                    <div className="min-w-0">
                      <p className="font-medium text-foreground break-words">{s.LeadId && canDoAction("sa-leads", "view") ? <Link to={leadPath(s.LeadId)} className="hover:text-primary hover:underline">{s.CustomerName || s.LeadUid}</Link> : s.CustomerName || "No customer"}</p>
                      <p className="text-xs text-muted-foreground tabular-nums">{[unitOf(s), Number(s.BookingValue) > 0 && rupees(s.BookingValue)].filter(Boolean).join(" · ")}</p>
                    </div>
                    <div className="min-w-0"><p className="text-foreground">{own ? "You" : s.PersonName || "Not named"}</p><p className="text-xs text-muted-foreground">{LEVEL[s.Level]}</p></div>
                    <p className={`tabular-nums font-semibold ${s.Status === "Cancelled" ? "text-muted-foreground line-through" : s.Amount < 0 ? "text-red-600" : "text-foreground"}`}>{s.Amount < 0 ? "−" : ""}{formatINR(Math.abs(s.Amount))} {s.Rate ? <span className="text-xs font-normal text-muted-foreground">{pctText(s.Rate)}</span> : null}</p>
                    <div><p className={`text-xs font-medium ${at.tone}`}>{at.text}</p>
                      {s.InBooks === 0 && admin ? <p className="text-xs text-red-600">Not in the books</p> : at.note && <p className="text-xs text-muted-foreground">{at.note}</p>}</div>
                    {canEdit && (
                      <div className="flex items-center gap-1.5 sm:justify-end">
                        {s.Status === "Pending" && (own ? <span className="text-xs text-muted-foreground">Someone else approves yours</span> : <button type="button" disabled={saving} onClick={() => move([s.Id], "Approved")} className={leadBtn}>Approve</button>)}
                        {s.Status === "Approved" && <button type="button" disabled={saving} onClick={() => (s.Payable ? move([s.Id], "Paid") : setAsking({ share: s, what: "early" }))} className={leadBtn}>{s.Amount < 0 ? "Mark recovered" : s.Payable ? "Mark paid" : "Pay early"}</button>}
                        {s.InBooks === 0 && <button type="button" disabled={saving} onClick={() => run(async () => { await send(`${API}/shares/${s.Id}/book`, "POST", {}, "Couldn't put it in the books."); return "In the books"; })} className={leadBtn}>Try again</button>}
                        {s.FollowsBooking && !s.CancelledAt && (
                          <DropdownMenu modal={false}>
                            <DropdownMenuTrigger aria-label={`More for ${s.CustomerName ?? "this commission"}`} className={leadBtn}><MoreHorizontal size={15} /></DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => setForm({ share: s })}>Change people or rates</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => setAsking({ share: s, what: "cancel" })}>Cancel commission</DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <Pager page={page} size={PAGE} total={data?.total ?? 0} onPage={(p) => change({ page: p > 1 ? String(p) : "" })} />
        </section>
      )}

      {people.length > 0 && (admin || names.length > 1) && (
        <section className={card}>
          <h2 className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-sm font-semibold text-foreground">Who earned what <span className="text-xs font-normal text-muted-foreground">This financial year</span></h2>
          {teams.map(([id, name]) => {
            const members = people.filter((p) => (p.TeamId ?? 0) === id);
            const sum = (k: "Earned" | "Unpaid") => members.reduce((a, p) => a + Number(p[k]), 0);
            const line = "grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 border-t border-border px-4 py-2 text-sm";
            return (
              <div key={id}>
                <div className={`${line} bg-muted/40 font-semibold`}><span>{name || "No team"}</span><span className="tabular-nums">{formatINR(sum("Earned"))}</span><span className="text-xs font-normal text-muted-foreground tabular-nums">{unpaidText(sum("Unpaid"))}</span></div>
                {members.map((p) => (
                  <div key={`${p.UserId}-${p.Level}`} className={line}>
                    <span className="min-w-0 pl-3"><button type="button" onClick={() => show({ person: String(p.UserId ?? "") })} className="text-left hover:text-primary hover:underline">{p.PersonName || "Not named"}</button><span className="block text-xs text-muted-foreground">{LEVEL[p.Level as Share["Level"]]} · {plural(p.Bookings, "booking")}</span></span>
                    <span className="tabular-nums">{formatINR(p.Earned)}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{unpaidText(Number(p.Unpaid))}</span>
                  </div>
                ))}
              </div>
            );
          })}
        </section>
      )}

      {form && <CommissionForm booking={form.booking} share={form.share} admin={admin} onClose={() => setForm(null)} />}
      {asking && (
        <AskDialog title={asking.what === "early" ? "Pay before the customer has paid?" : "Cancel this commission?"} action={asking.what === "early" ? "Pay early" : "Cancel commission"} danger={asking.what === "cancel"} saving={saving} onClose={() => setAsking(null)}
          onSave={() => (asking.what === "early" ? move([asking.share.Id], "Paid", true) : run(async () => { await send(`${API}/${asking.share.CommissionId}/cancel`, "POST", {}, "Couldn't cancel the commission."); return "Commission cancelled"; }))}>
          <p className="text-sm text-foreground">{asking.what === "early"
            ? `${asking.share.CustomerName} has paid ${Math.floor(Number(asking.share.PaidPct ?? 0))}% of the price. Commission is normally paid at ${Number(asking.share.PayablePct)}%. ${asking.share.PersonName} gets ${formatINR(asking.share.Amount)}.`
            : `Everyone's share on ${asking.share.CustomerName}'s booking is cancelled. What was already paid is shown as "To recover". You can add a new commission to the booking later.`}</p>
        </AskDialog>
      )}
    </SalesAutoShell>
  );
};

export default SaCommissions;
