import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MessageCircle, Pencil, Phone, Play, Plus, UserPlus, X, XCircle } from "lucide-react";
import type { ExportColumn } from "@/lib/export";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { isValidPhone, PHONE_HINT, toWhatsAppNumber } from "@/lib/phone";
import { translateError } from "@/lib/translateError";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { CallDialog } from "@/components/crm/ContactActionBar";
import { ExportMenu } from "@/components/ExportMenu";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { inputCls, Labelled, leadBtn, LeadConfirm, send } from "@/components/sa/LeadActions";
import { ago, Fig, FigureButton, fmtPct, GridBar, GridSelect, PeriodPicker, periodOf, plural, RecordGrid, RecordName, RowMenu, rupees, SummaryBand, type GridCol, type RowAction } from "@/components/sa/saCells";

// Brokers and referrers: what each one brings, who has gone quiet and what they are owed. Brokerage is read from CRM, where
// it is approved and paid.

const API = "/api/sa/channel-partners";
interface Partner {
  Id: number; PartnerCode: string; Name: string; Mobile?: string; Email?: string; FirmName?: string; Region?: string; CommissionRate?: number; BankDetails?: string; Notes?: string;
  IsActive: boolean; Quiet: boolean; BrokerId?: number; BrokerName?: string; LastLeadAt?: string; Leads: number; Visited: number; Booked: number;
  /** Not sent to those who may not see money. */
  BookingValue?: number; Earned?: number; Paid?: number; Due?: number;
}
interface Partners { rows: Partner[]; money: boolean; brokerage: boolean; opensLeads: boolean }

async function load(dates: string): Promise<Partners> {
  const res = await fetchWithAuth(`${API}/results?${dates}`);
  if (!res.ok) throw await failure(res, "Couldn't load the channel partners.");
  return res.json();
}
const USUAL = "month";
const stop = (e: React.MouseEvent) => e.stopPropagation();
const about = (p: Partner) => [p.FirmName, p.PartnerCode, p.Region].filter(Boolean).join(" · ");
const lastLead = (p: Partner) => (p.LastLeadAt ? ago(p.LastLeadAt) : "None yet");
const amount = (n?: number) => (Number(n) > 0 ? rupees(n) : "—");
const share = (p: { Leads: number; Booked: number }) => (p.Leads && p.Booked ? fmtPct((p.Booked / p.Leads) * 100) : undefined);
const sum = (rows: Partner[], k: "Leads" | "Visited" | "Booked" | "BookingValue") => rows.reduce((n, p) => n + Number(p[k] ?? 0), 0);
/** Partners who share a broker account are owed its brokerage once. */
const owed = (rows: Partner[]) => [...new Map(rows.filter((p) => p.BrokerId).map((p) => [p.BrokerId, Number(p.Due ?? 0)])).values()].reduce((n, x) => n + x, 0);

const exportColumns = (d: Partners): ExportColumn[] => [
  { header: "Partner Code", accessor: "PartnerCode" }, { header: "Partner Name", accessor: "Name" }, { header: "Firm", accessor: "FirmName" }, { header: "Region", accessor: "Region" },
  { header: "Mobile", accessor: "Mobile" }, { header: "Email", accessor: "Email" }, { header: "Default Commission (%)", accessor: "CommissionRate" },
  { header: "Leads", accessor: "Leads" }, { header: "Visited", accessor: "Visited" }, { header: "Booked", accessor: "Booked" },
  ...(d.money ? [{ header: "Booking Value", accessor: "BookingValue" }] : []),
  ...(d.brokerage ? [{ header: "Brokerage Earned", accessor: "Earned" }, { header: "Brokerage Paid", accessor: "Paid" }, { header: "Brokerage Due", accessor: "Due" }] : []),
  { header: "Last Lead", accessor: "Last" }, { header: "Status", accessor: "Status" },
];

/** Adds a partner, or changes one. */
const PartnerForm: React.FC<{ partner?: Partner; all: Partner[]; onClose: () => void; onOpen: (p: Partner) => void }> = ({ partner, all, onClose, onOpen }) => {
  const qc = useQueryClient();
  const [f, setF] = useState({
    Name: partner?.Name ?? "", FirmName: partner?.FirmName ?? "", PartnerCode: partner?.PartnerCode ?? "", Mobile: partner?.Mobile ?? "", Email: partner?.Email ?? "", Region: partner?.Region ?? "",
    CommissionRate: String(partner?.CommissionRate ?? ""), BankDetails: partner?.BankDetails ?? "", Notes: partner?.Notes ?? "",
  });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: k === "PartnerCode" ? e.target.value.toUpperCase() : e.target.value }));
  const mobile = f.Mobile.trim();
  const phoneOk = isValidPhone(mobile);
  const same = mobile && phoneOk ? all.find((p) => p.Id !== partner?.Id && p.Mobile && toWhatsAppNumber(p.Mobile) === toWhatsAppNumber(mobile)) : undefined;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!f.Name.trim() || !phoneOk || saving) return;
    setSaving(true);
    try {
      await send(partner ? `${API}/${partner.Id}` : API, partner ? "PUT" : "POST", f, partner ? "Couldn't save the partner." : "Couldn't add the partner.");
      toast.success("Channel partner saved");
      onClose();
      await refreshSa(qc);
    } catch (err) { toast.error(translateError((err as Error).message)); }
    finally { setSaving(false); }
  };
  const text = (k: keyof typeof f, label: string, placeholder = "", max = 200) => <Labelled text={label}><input value={f[k]} maxLength={max} onChange={set(k)} placeholder={placeholder} className={inputCls} /></Labelled>;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="font-heading text-base">{partner ? "Edit partner" : "New partner"}</DialogTitle></DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {text("Name", "Partner Name *", "Person you deal with")}
            {text("FirmName", "Firm", "Brokerage / agency name")}
            {text("PartnerCode", "Code", partner ? "" : "Leave blank to auto-assign", 20)}
            <div>
              {text("Mobile", "Mobile", "98765 43210, or +971 50 123 4567 from abroad", 20)}
              {!phoneOk && <p className="mt-1 text-xs text-red-600">Enter {PHONE_HINT}.</p>}
              {same && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">This mobile already belongs to {same.Name}. <button type="button" onClick={() => onOpen(same)} className="font-medium underline">Open {same.Name}</button></p>}
            </div>
            <Labelled text="Email"><input type="email" value={f.Email} maxLength={200} onChange={set("Email")} className={inputCls} /></Labelled>
            {text("Region", "Region", "Area they cover")}
            <Labelled text="Default Commission (%)"><input type="number" min={0} max={100} step="0.01" value={f.CommissionRate} onChange={set("CommissionRate")} placeholder="e.g. 2" className={inputCls} /></Labelled>
            <Labelled text="Bank Details" className="sm:col-span-2 lg:col-span-3"><textarea rows={2} value={f.BankDetails} onChange={set("BankDetails")} placeholder="Account name, number, IFSC, bank" className={`${inputCls} resize-none`} /></Labelled>
            <Labelled text="Notes" className="sm:col-span-2 lg:col-span-3"><textarea rows={2} value={f.Notes} onChange={set("Notes")} className={`${inputCls} resize-none`} /></Labelled>
          </div>
          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <button type="button" onClick={onClose} className={leadBtn}>Cancel</button>
            <button type="submit" disabled={saving || !f.Name.trim() || !phoneOk} className="min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">{saving ? "Saving…" : partner ? "Save" : "Add partner"}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};

const Part: React.FC<{ title: string; note?: React.ReactNode; children: React.ReactNode }> = ({ title, note, children }) => (
  <section className="min-w-0 rounded-lg border border-border p-4">
    <h3 className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2 text-sm font-semibold">{title}{note && <span className="text-xs font-normal text-muted-foreground">{note}</span>}</h3>
    {children}
  </section>
);
const Numbers: React.FC<{ rows: [label: string, value: React.ReactNode][] }> = ({ rows }) => (
  <dl className="grid grid-cols-3 gap-3">{rows.map(([k, v]) => <div key={k} className="min-w-0"><dd className="text-lg font-semibold tabular-nums text-foreground">{v}</dd><dt className="text-xs text-muted-foreground">{k}</dt></div>)}</dl>
);

const SaChannelPartners: React.FC = () => {
  const rights = usePageRights("sa-channel-partners");
  const { canDoAction } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { get, change, typed, setTyped } = useAddressFilters();
  const { from, to, dates, when } = periodOf(get, USUAL);
  const { data, error, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-channel-partners", from, to], queryFn: () => load(dates.slice(1)), staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const [form, setForm] = useState<{ partner?: Partner } | null>(null);
  const [calling, setCalling] = useState<Partner | null>(null);
  const [stopping, setStopping] = useState<Partner | null>(null);

  const all = data?.rows ?? [];
  const status = get("status");
  const needle = get("q").toLowerCase();
  const base = all.filter((p) => (status === "all" || p.IsActive === (status !== "stopped")) && (!get("region") || p.Region === get("region"))
    && (!needle || [p.Name, p.FirmName, p.PartnerCode, p.Mobile].some((v) => String(v ?? "").toLowerCase().includes(needle))));
  const sent = base.filter((p) => p.Leads > 0);
  const quiet = base.filter((p) => p.Quiet);
  const list = get("figure") === "sent" ? sent : get("figure") === "quiet" ? quiet : base;
  const open = all.find((p) => String(p.Id) === get("open"));
  const filtered = ["q", "region", "status", "figure"].some((k) => get(k));
  const clear = () => { setTyped(""); change({ q: "", region: "", status: "", figure: "" }); };
  const openIt = (p: Partner) => change({ open: String(p.Id), page: get("page") }, false);

  /** The leads behind a count: of one partner, or of several together. */
  const leadsPath = (rows: Partner[], result = "") => `/sales-automation/leads?partner=${rows.map((p) => p.Id).join(",")}${result && `&result=${result}`}${dates}`;
  const count = (p: Partner, k: "Leads" | "Visited" | "Booked") =>
    p[k] && data?.opensLeads ? <Link to={leadsPath([p], k === "Leads" ? "" : k)} title="Open these leads" onClick={stop} className="hover:text-primary hover:underline">{p[k]}</Link> : <span className={p[k] ? "" : "text-muted-foreground"}>{p[k]}</span>;
  const setActive = async (p: Partner, on: boolean) => {
    try {
      await send(on ? `${API}/${p.Id}/restart` : `${API}/${p.Id}`, on ? "PUT" : "DELETE", undefined, "Couldn't update the partner.");
      toast.success(on ? `Working with ${p.Name} again` : `Stopped working with ${p.Name}`);
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
  };
  // A phone dials straight away; a computer shows the number to dial or copy.
  const call = (p: Partner) => { if (window.matchMedia("(pointer: coarse)").matches) window.location.href = `tel:${p.Mobile}`; else setCalling(p); };
  const actions = (p: Partner): (RowAction | false)[] => [
    !!p.Mobile && { label: "Call", icon: Phone, onClick: () => call(p) },
    !!p.Mobile && { label: "WhatsApp", icon: MessageCircle, onClick: () => { window.open(`https://wa.me/${toWhatsAppNumber(p.Mobile!)}`, "_blank", "noreferrer"); } },
    p.IsActive && canDoAction("sa-leads", "create") && { label: "Add a lead", icon: UserPlus, onClick: () => navigate(`/sales-automation/leads?addFor=${p.Id}`) },
    rights.canEdit && { label: "Edit partner", icon: Pencil, onClick: () => setForm({ partner: p }) },
    rights.canDelete && (p.IsActive ? { label: "Stop working with", icon: XCircle, danger: true, onClick: () => setStopping(p) } : { label: "Work with again", icon: Play, onClick: () => void setActive(p, true) }),
  ];

  const cols: GridCol<Partner>[] = [
    { key: "name", label: "Partner", sort: (p) => p.Name, total: plural(list.length, "partner"), cell: (p) => <RecordName name={p.Name} sub={[about(p), !p.IsActive && "Stopped"].filter(Boolean).join(" · ")} onOpen={() => openIt(p)} /> },
    { key: "leads", label: "Leads", num: true, width: "5rem", sort: (p) => p.Leads, total: sum(list, "Leads"), cell: (p) => <b>{count(p, "Leads")}</b> },
    { key: "visited", label: "Visited", num: true, width: "5rem", sort: (p) => p.Visited, total: sum(list, "Visited"), cell: (p) => count(p, "Visited") },
    { key: "booked", label: "Booked", num: true, width: "5.5rem", sort: (p) => p.Booked, total: sum(list, "Booked"), cell: (p) => <Fig sub={share(p)}><b>{count(p, "Booked")}</b></Fig> },
    ...(data?.money ? [{ key: "value", label: "Booking value", num: true, width: "7rem", sort: (p: Partner) => Number(p.BookingValue), total: amount(sum(list, "BookingValue")), cell: (p: Partner) => amount(p.BookingValue) }] : []),
    ...(data?.brokerage ? [{ key: "due", label: "Brokerage due", num: true, width: "7.5rem", sort: (p: Partner) => Number(p.Due), total: amount(owed(list)), cell: (p: Partner) => <span title="After TDS, all time">{amount(p.Due)}</span> }] : []),
    { key: "last", label: "Last lead", num: true, width: "7.5rem", sort: (p) => (p.LastLeadAt ? Date.parse(p.LastLeadAt) : null), cell: (p) => <Fig sub={p.Quiet && <span className="font-medium text-amber-600">Gone quiet</span>}>{lastLead(p)}</Fig> },
  ];

  const openPartner = open && data && (
    <Dialog open onOpenChange={(o) => { if (!o) change({ open: "", page: get("page") }); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="font-heading text-lg">{open.Name}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground break-words">{[about(open), open.Mobile, open.Email, open.CommissionRate !== null && open.CommissionRate !== undefined && `${Number(open.CommissionRate)}% default commission`].filter(Boolean).join(" · ")}</p>
        {(open.Quiet || !open.IsActive) && <p className="text-sm font-medium text-amber-600">{open.IsActive ? `Gone quiet. Last lead: ${lastLead(open)}` : "You have stopped working with this partner."}</p>}
        <div className="flex flex-wrap gap-1.5">
          {actions(open).map((a) => a && <button key={a.label} type="button" onClick={a.onClick} className={`${leadBtn} ${a.danger ? "text-red-600" : ""}`}><a.icon size={13} /> {a.label}</button>)}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Part title="Leads" note={when}>
            <Numbers rows={[["Leads", count(open, "Leads")], ["Visited", count(open, "Visited")], ["Booked", count(open, "Booked")]]} />
            {data.money && <p className="mt-2 text-xs text-muted-foreground">Booking value {amount(open.BookingValue)}</p>}
          </Part>
          {data.brokerage && (
            <Part title="Brokerage" note="After TDS, all time">
              <Numbers rows={[["Earned", amount(open.Earned)], ["Paid", amount(open.Paid)], ["Due", amount(open.Due)]]} />
              {open.BrokerName && <Link to={`/crm/brokerage?search=${encodeURIComponent(open.BrokerName)}`} className="mt-2 inline-block text-xs text-primary hover:underline">Open in CRM Brokerage</Link>}
            </Part>
          )}
          <Part title="Broker account">
            <p className="text-sm">{open.BrokerName ? <>Linked: {canDoAction("broker-master", "view") ? <Link to="/masters/brokers" className="font-medium text-primary hover:underline">{open.BrokerName}</Link> : <span className="font-medium">{open.BrokerName}</span>}</> : "Not linked"}</p>
            <p className="mt-1 text-xs text-muted-foreground">PAN and GSTIN are kept in Broker Master.</p>
          </Part>
          {open.BankDetails && <Part title="Bank Details"><p className="text-sm whitespace-pre-wrap break-words">{open.BankDetails}</p></Part>}
          {open.Notes && <Part title="Notes"><p className="text-sm whitespace-pre-wrap break-words">{open.Notes}</p></Part>}
        </div>
      </DialogContent>
    </Dialog>
  );
  const figure = (key: string, value: number, label: string, tone?: string) => <FigureButton value={value} label={label} tone={tone} on={get("figure") === key} onClick={() => change({ figure: get("figure") === key ? "" : key })} />;
  const leadFigure = (rows: Partner[], value: number, label: string, result: string, tone?: string) =>
    <FigureButton value={value} label={label} tone={tone} on={false} title={value && data?.opensLeads ? "Open these leads" : undefined} onClick={() => { if (value && data?.opensLeads) navigate(leadsPath(rows, result)); }} />;

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Setup", "Channel Partners"]} title="Channel Partners" subtitle="Brokers and referrers who bring you leads."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />
          {data && <ExportMenu data={list.map((p) => ({ ...p, Last: lastLead(p), Status: p.IsActive ? (p.Quiet ? "Gone quiet" : "Active") : "Stopped" }))} columns={exportColumns(data)} title="Channel Partners" filename="channel-partners" subtitle={when} disabled={!list.length} />}
          {rights.canCreate && <button type="button" onClick={() => setForm({})} className="inline-flex items-center gap-1.5 min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white"><Plus size={14} /> New partner</button>}
        </div>
      }>
      {error && !data ? <p className="text-sm text-red-600">{(error as Error).message}</p> : !data ? <p className="text-sm text-muted-foreground">Loading channel partners…</p> : <>
        <SummaryBand title={quiet.length ? `${plural(quiet.length, "partner")} gone quiet` : "No partner has gone quiet"} lines={[when]}>
          {figure("", base.length, "Partners")}
          {figure("sent", sent.length, "Sent a lead in this period", "text-emerald-300")}
          {figure("quiet", quiet.length, "Gone quiet", "text-amber-300")}
          {leadFigure(sent, sum(base, "Leads"), "Leads", "")}
          {leadFigure(base.filter((p) => p.Booked), sum(base, "Booked"), "Booked", "Booked", "text-emerald-300")}
        </SummaryBand>
        <section className="overflow-hidden rounded-xl border border-border bg-card">
          <GridBar search={typed} onSearch={setTyped} placeholder="Search name, firm, code or mobile">
            <PeriodPicker get={get} change={change} usual={USUAL} />
            <GridSelect label="Region: All" value={get("region")} onChange={(v) => change({ region: v })} options={[...new Set(all.map((p) => p.Region).filter((r): r is string => !!r))].sort().map((r) => [r, r] as const)} />
            <GridSelect label="Active partners" value={status} onChange={(v) => change({ status: v })} options={[["stopped", "Stopped"], ["all", "All partners"]]} />
            {filtered && <button type="button" onClick={clear} className="inline-flex h-9 items-center gap-1 px-2 text-xs text-primary hover:underline"><X size={13} /> Clear</button>}
          </GridBar>
          <RecordGrid rows={list} cols={cols} id={(p) => p.Id} sort={get("sort") || "-leads"} onSort={(v) => change({ sort: v })} page={Number(get("page")) || 1} onPage={(n) => change({ page: n > 1 ? String(n) : "" })}
            onOpen={openIt} menu={(p) => <RowMenu name={p.Name} actions={actions(p)} />} empty={filtered ? "No partners match." : "No channel partners yet."} minWidth="52rem" />
        </section>
      </>}
      {openPartner}
      {form && <PartnerForm key={form.partner?.Id ?? "new"} partner={form.partner} all={all} onClose={() => setForm(null)} onOpen={(p) => { setForm(null); openIt(p); }} />}
      {calling && <CallDialog applicantName={calling.Name} mobile={calling.Mobile!} onClose={() => setCalling(null)} />}
      {stopping && <LeadConfirm title="Stop working with" lead={{ CustomerName: stopping.Name, Mobile: stopping.FirmName }} onClose={() => setStopping(null)} onConfirm={() => { const p = stopping; setStopping(null); void setActive(p, false); }} />}
    </SalesAutoShell>
  );
};

export default SaChannelPartners;
