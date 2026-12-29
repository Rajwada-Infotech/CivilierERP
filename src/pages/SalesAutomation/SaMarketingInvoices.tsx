import React, { useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MoreHorizontal, Plus, Search } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { formatINR } from "@/utils/formatCurrency";
import type { ExportColumn } from "@/lib/export";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { ExportMenu } from "@/components/ExportMenu";
import { StatusBadge } from "@/components/StatusBadge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { AskDialog, inputCls, Labelled, leadBtn, loadSa, send, useCampaignNames } from "@/components/sa/LeadActions";
import { dueIn, dueText, FigureButton, fmtDay, Pager, plural, rupees, SummaryBand } from "@/components/sa/saCells";

// Bills from agencies and ad platforms. Every invoice that isn't cancelled or rejected counts toward its campaign's
// spend; a paid one goes into the books.

const API = "/api/sa/marketing-invoices";
const PAGE = 25;
const OPEN_PAYMENT = ["Pending", "Partial"];
const PAYMENT = ["Pending", "Partial", "Paid", "Cancelled"];

interface Invoice {
  Id: number; InvoiceNumber: string; VendorName?: string; CampaignId?: number; CampaignName?: string; AdId?: number; AdName?: string; InvoiceDate?: string; Amount: number; GstAmount: number;
  TotalAmount: number; DueDate?: string; PaymentStatus: string; Notes?: string; ApprovalStatus: string; ApprovedAt?: string; ApprovalNotes?: string; ApproverName?: string; InBooks?: number | null;
}
interface Answer { rows: Invoice[]; total: number; figures: Record<string, number> & { OldestDue?: string }; vendors: string[] }
type Asking = { i: Invoice; what: "approve" | "reject" | "paid" | "delete" };

const VIEWS: [string, string][] = [["", "All"], ["Waiting", "Waiting for approval"], ["Unpaid", "Approved, unpaid"], ["Overdue", "Overdue"], ["Month", "Billed this month"], ["Paid", "Paid"], ["Rejected", "Rejected"]];
const card = "rounded-xl border border-border bg-card overflow-hidden";
const day = (d?: string) => (d ? String(d).slice(0, 10) : "");
const exportColumns: ExportColumn[] = [
  { header: "Invoice #", accessor: "InvoiceNumber" }, { header: "Vendor", accessor: "VendorName" }, { header: "Campaign", accessor: "CampaignName" }, { header: "Ad", accessor: "AdName" },
  { header: "Invoice Date", accessor: "InvoiceDate" }, { header: "Amount", accessor: "Amount" }, { header: "GST", accessor: "GstAmount" }, { header: "Total", accessor: "TotalAmount" },
  { header: "Due Date", accessor: "DueDate" }, { header: "Payment Status", accessor: "PaymentStatus" }, { header: "Approval", accessor: "ApprovalStatus" }, { header: "Notes", accessor: "Notes" },
];
const forExport = (rows: Invoice[]) => rows.map((i) => ({ ...i, InvoiceDate: day(i.InvoiceDate), DueDate: day(i.DueDate) }));

const InvoiceForm: React.FC<{ invoice?: Invoice; readOnly: boolean; onClose: () => void }> = ({ invoice, readOnly, onClose }) => {
  const qc = useQueryClient();
  const { data: campaigns = [] } = useCampaignNames();
  const { data: ads = [] } = useQuery({ queryKey: ["sa-ad-names"], queryFn: () => loadSa<{ Id: number; Name: string; CampaignCode?: string }[]>("/api/sa/ads/dropdown", "Couldn't load the ads."), staleTime: 5 * 60_000, retry: false });
  const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  const [form, setForm] = useState({
    InvoiceNumber: text(invoice?.InvoiceNumber), VendorName: text(invoice?.VendorName), InvoiceDate: day(invoice?.InvoiceDate), DueDate: day(invoice?.DueDate), CampaignId: text(invoice?.CampaignId), AdId: text(invoice?.AdId),
    Amount: text(invoice?.Amount), GstAmount: text(invoice?.GstAmount), PaymentStatus: invoice?.PaymentStatus ?? "Pending", Notes: text(invoice?.Notes),
  });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  const save = async () => {
    if (readOnly) return onClose();
    if (!form.InvoiceNumber.trim()) return toast.warning("Give the invoice number");
    setSaving(true);
    try {
      await send(invoice ? `${API}/${invoice.Id}` : API, invoice ? "PUT" : "POST", {
        InvoiceNumber: form.InvoiceNumber.trim(), VendorName: form.VendorName.trim() || null, CampaignId: Number(form.CampaignId) || null, AdId: Number(form.AdId) || null, InvoiceDate: form.InvoiceDate || null, DueDate: form.DueDate || null,
        Amount: Number(form.Amount) || 0, GstAmount: Number(form.GstAmount) || 0, PaymentStatus: form.PaymentStatus, Notes: form.Notes.trim() || null,
      }, "Couldn't save the invoice.");
      toast.success(invoice ? "Invoice saved" : "Invoice added");
      onClose();
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  return (
    <AskDialog title={invoice ? `Invoice ${invoice.InvoiceNumber}` : "Add invoice"} action={readOnly ? "Close" : invoice ? "Save" : "Add invoice"} saving={saving} onSave={save} onClose={onClose}>
      <fieldset disabled={readOnly} className="grid grid-cols-2 gap-3">
        <Labelled text="Invoice number *"><input value={form.InvoiceNumber} onChange={set("InvoiceNumber")} maxLength={50} placeholder="As printed on the bill" className={inputCls} /></Labelled>
        <Labelled text="Vendor"><input value={form.VendorName} onChange={set("VendorName")} maxLength={200} className={inputCls} /></Labelled>
        <Labelled text="Invoice date"><input type="date" value={form.InvoiceDate} onChange={set("InvoiceDate")} className={inputCls} /></Labelled>
        <Labelled text="Due date"><input type="date" value={form.DueDate} onChange={set("DueDate")} className={inputCls} /></Labelled>
        <Labelled text="Campaign"><select value={form.CampaignId} onChange={set("CampaignId")} className={inputCls}><option value="">None</option>{campaigns.map((c) => <option key={c.Id} value={c.Id}>{c.Name}</option>)}</select></Labelled>
        <Labelled text="Ad"><select value={form.AdId} onChange={set("AdId")} className={inputCls}><option value="">None</option>{ads.map((a) => <option key={a.Id} value={a.Id}>{[a.CampaignCode, a.Name].filter(Boolean).join(" - ")}</option>)}</select></Labelled>
        <Labelled text="Amount before GST (₹)"><input type="number" min={0} step="0.01" value={form.Amount} onChange={set("Amount")} className={inputCls} /></Labelled>
        <Labelled text="GST (₹)"><input type="number" min={0} step="0.01" value={form.GstAmount} onChange={set("GstAmount")} className={inputCls} /></Labelled>
        <Labelled text="Payment status"><select value={form.PaymentStatus} onChange={set("PaymentStatus")} className={inputCls}>{PAYMENT.map((p) => <option key={p}>{p}</option>)}</select></Labelled>
        <p className="self-end pb-1.5 text-sm tabular-nums"><span className="block text-xs text-muted-foreground">Total</span><span className="font-semibold">{formatINR((Number(form.Amount) || 0) + (Number(form.GstAmount) || 0))}</span></p>
        <Labelled text="Notes" className="col-span-2"><textarea rows={2} value={form.Notes} onChange={set("Notes")} className={`${inputCls} resize-none`} /></Labelled>
      </fieldset>
      {invoice?.ApproverName && <p className="text-xs text-muted-foreground">{invoice.ApprovalStatus} by {invoice.ApproverName} on {fmtDay(invoice.ApprovedAt)}{invoice.ApprovalNotes ? `: ${invoice.ApprovalNotes}` : ""}</p>}
    </AskDialog>
  );
};

const SaMarketingInvoices: React.FC = () => {
  usePageRights("sa-marketing-invoices");
  const qc = useQueryClient();
  const { canDoAction } = useAuth();
  const canEdit = canDoAction("sa-marketing-invoices", "edit");
  const { get, change, typed, setTyped } = useAddressFilters();
  const view = VIEWS.some(([k]) => k === get("view")) ? get("view") : "";
  const page = Math.max(Number(get("page")) || 1, 1);
  const filters = `view=${view}&vendor=${encodeURIComponent(get("vendor"))}&campaign=${get("campaign")}&q=${encodeURIComponent(get("q"))}`;
  const { data, error, isLoading, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-marketing-invoices", filters, page], queryFn: () => loadSa<Answer>(`${API}?${filters}&page=${page}&pageSize=${PAGE}`, "Couldn't load the invoices."), staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const { data: budgets = [] } = useQuery({ queryKey: ["sa-marketing-invoices", "budgets"], queryFn: () => loadSa<{ Id: number; Name: string; Budget?: number; CostSpent: number }[]>(`${API}/budgets`, "Couldn't load the budgets."), staleTime: 60_000 });
  const { data: campaigns = [] } = useCampaignNames();
  const [form, setForm] = useState<{ invoice?: Invoice } | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [allBudgets, setAllBudgets] = useState(false);

  const act = async (i: Invoice, what: Asking["what"]) => {
    setSaving(true);
    try {
      if (what === "paid") {
        const r = await send(`${API}/${i.Id}/paid`, "POST", {}, "Couldn't mark the invoice paid.");
        if (r.inBooks) toast.success(i.PaymentStatus === "Paid" ? "In the books" : "Invoice paid");
        else toast.warning("Paid, but it couldn't be put in the books. Ask Finance to check the accounts.");
      } else if (what === "delete") {
        await send(`${API}/${i.Id}`, "DELETE", undefined, "Couldn't delete the invoice.");
        toast.success("Invoice deleted");
      } else {
        await send(`${API}/${i.Id}/${what}`, "POST", { ApprovalNotes: note.trim() || null }, "Couldn't save the decision.");
        toast.success(what === "approve" ? "Invoice approved" : "Invoice rejected");
      }
      setAsking(null);
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  const ask = (i: Invoice, what: Asking["what"]) => { setNote(""); setAsking({ i, what }); };

  const f = data?.figures;
  const rows = data?.rows ?? [];
  const late = f?.OldestDue ? -(dueIn(f.OldestDue) ?? 0) : 0;
  const figure = (key: string, label: string, tone?: string) => (
    <FigureButton value={Number(f?.[`${key}Count`]) || 0} text={formatINR(f?.[key])} label={`${label} · ${Number(f?.[`${key}Count`]) || 0}`} tone={tone} on={view === key} onClick={() => change({ view: view === key ? "" : key })} />
  );
  const field = "min-h-9 min-w-0 flex-[1_1_45%] sm:flex-none sm:max-w-48 rounded-lg border border-border bg-background px-2 text-sm";

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Finance", "Invoices"]} title="Marketing Invoices"
      action={<div className="flex items-center gap-2"><RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />
        {canDoAction("sa-marketing-invoices", "create") && <button type="button" onClick={() => setForm({})} className={leadBtn}><Plus size={14} /> Add invoice</button>}</div>}>
      {f && (
        <SummaryBand title={Number(f.ToPay) ? `${formatINR(f.ToPay)} to pay vendors` : "Nothing to pay"}
          lines={[late > 0 && `Oldest is ${plural(late, "day")} past its due date`, f.NotBookedCount > 0 && `${plural(f.NotBookedCount, "paid invoice")} not in the books`]}>
          {figure("Waiting", "Waiting for approval", "text-amber-300")}
          {figure("Unpaid", "Approved, unpaid")}
          {figure("Overdue", "Overdue", "text-red-300")}
          {figure("Month", "Billed this month")}
        </SummaryBand>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <div className="relative w-full sm:w-56">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Invoice, vendor or campaign" aria-label="Search invoices" className="w-full min-h-9 rounded-lg border border-border bg-background pl-8 pr-2 text-sm" />
        </div>
        <select value={view} onChange={(e) => change({ view: e.target.value })} aria-label="Status" className={field}>{VIEWS.map(([k, label]) => <option key={k} value={k}>{k ? label : "Any status"}</option>)}</select>
        <select value={get("vendor")} onChange={(e) => change({ vendor: e.target.value })} aria-label="Vendor" className={field}><option value="">Any vendor</option>{data?.vendors.map((v) => <option key={v}>{v}</option>)}</select>
        {campaigns.length > 0 && <select value={get("campaign")} onChange={(e) => change({ campaign: e.target.value })} aria-label="Campaign" className={field}><option value="">Any campaign</option>{campaigns.map((c) => <option key={c.Id} value={c.Id}>{c.Name}</option>)}</select>}
        <div className="sm:ml-auto"><ExportMenu data={forExport(rows)} fetchData={async () => forExport((await loadSa<Answer>(`${API}?${filters}&all=1`, "Couldn't export.")).rows)} columns={exportColumns} title="Marketing Invoices" filename="marketing-invoices" disabled={!data?.total} /></div>
      </div>

      {error && !data ? <p className={`${card} p-6 text-sm text-red-600`}>{(error as Error).message}</p> : isLoading ? <p className={`${card} p-6 text-sm text-muted-foreground`}>Loading…</p> : (
        <section className={card}>
          {!rows.length && <p className="p-6 text-center text-sm text-muted-foreground">No invoices here.</p>}
          <ul className="divide-y divide-border">
            {rows.map((i) => {
              const open = OPEN_PAYMENT.includes(i.PaymentStatus) && i.ApprovalStatus !== "Rejected";
              const overdue = open && (dueIn(i.DueDate) ?? 0) < 0;
              return (
                <li key={i.Id} className="grid gap-x-4 gap-y-1.5 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_10rem] sm:items-center">
                  <div className="min-w-0">
                    <button type="button" onClick={() => setForm({ invoice: i })} className="text-left font-medium text-foreground break-words hover:text-primary hover:underline">{i.VendorName || "No vendor"}</button>
                    <p className="text-xs text-muted-foreground break-words">{[i.InvoiceNumber, i.CampaignName || "No campaign", i.AdName].filter(Boolean).join(" · ")}</p>
                  </div>
                  <div><p className="font-semibold tabular-nums">{formatINR(i.TotalAmount)}</p>{Number(i.GstAmount) > 0 && <p className="text-xs text-muted-foreground tabular-nums">{formatINR(i.Amount)} + {formatINR(i.GstAmount)} GST</p>}</div>
                  <div className="text-xs">
                    {open ? <p className={overdue ? "font-medium text-red-600" : "text-foreground"}>{i.DueDate ? dueText(day(i.DueDate)) : "No due date"}</p> : i.ApprovalStatus !== "Rejected" && <StatusBadge status={i.PaymentStatus} />}
                    {i.ApprovalStatus === "Rejected" && <StatusBadge status="Rejected" />}
                    {i.PaymentStatus === "Paid" ? <p className={i.InBooks ? "text-muted-foreground" : "font-medium text-red-600"}>{i.InBooks ? "In the books" : "Not in the books"}</p>
                      : open && <p className="text-muted-foreground">{i.ApprovalStatus === "Pending" ? "Waiting for approval" : "Approved"}{i.PaymentStatus === "Partial" ? " · Partly paid" : ""}</p>}
                  </div>
                  {canEdit || canDoAction("sa-marketing-invoices", "delete") ? (
                    <div className="flex items-center gap-1.5 sm:justify-end">
                      {canEdit && open && i.ApprovalStatus === "Pending" && <button type="button" onClick={() => ask(i, "approve")} className={leadBtn}>Approve</button>}
                      {canEdit && open && i.ApprovalStatus === "Approved" && <button type="button" onClick={() => ask(i, "paid")} className={leadBtn}>Mark paid</button>}
                      {canEdit && i.PaymentStatus === "Paid" && !i.InBooks && Number(i.TotalAmount) > 0 && <button type="button" disabled={saving} onClick={() => act(i, "paid")} className={leadBtn}>Try again</button>}
                      <DropdownMenu modal={false}>
                        <DropdownMenuTrigger aria-label={`More for invoice ${i.InvoiceNumber}`} className={leadBtn}><MoreHorizontal size={15} /></DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setForm({ invoice: i })}>{canEdit ? "Edit" : "Open"}</DropdownMenuItem>
                          {canEdit && i.ApprovalStatus === "Rejected" && <DropdownMenuItem onSelect={() => ask(i, "approve")}>Approve</DropdownMenuItem>}
                          {canEdit && i.ApprovalStatus === "Pending" && <DropdownMenuItem onSelect={() => ask(i, "reject")}>Reject</DropdownMenuItem>}
                          {canEdit && i.ApprovalStatus !== "Approved" && OPEN_PAYMENT.includes(i.PaymentStatus) && <DropdownMenuItem onSelect={() => ask(i, "paid")}>Mark paid</DropdownMenuItem>}
                          {canDoAction("sa-marketing-invoices", "delete") && <DropdownMenuItem onSelect={() => ask(i, "delete")}>Delete</DropdownMenuItem>}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  ) : <span />}
                </li>
              );
            })}
          </ul>
          <Pager page={page} size={PAGE} total={data?.total ?? 0} onPage={(p) => change({ page: p > 1 ? String(p) : "" })} />
        </section>
      )}

      {budgets.length > 0 && (
        <section className={card}>
          <h2 className="px-4 py-3 text-sm font-semibold text-foreground">Budget used by campaign</h2>
          <ul>
            {(allBudgets ? budgets : budgets.slice(0, 6)).map((b) => {
              const used = Number(b.Budget) > 0 ? (Number(b.CostSpent) / Number(b.Budget)) * 100 : null;
              return (
                <li key={b.Id} className="grid gap-x-4 gap-y-1 border-t border-border px-4 py-2.5 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,0.9fr)] sm:items-center">
                  <button type="button" onClick={() => change({ campaign: String(b.Id) })} className="min-w-0 text-left font-medium break-words hover:text-primary hover:underline">{b.Name}</button>
                  <span className="block h-2 rounded-full bg-muted" aria-hidden="true">{used !== null && <span className={`block h-2 rounded-full ${used > 100 ? "bg-red-500" : "bg-slate-500"}`} style={{ width: `${Math.min(used, 100)}%` }} />}</span>
                  <span className={`text-xs tabular-nums ${used !== null && used > 100 ? "font-medium text-red-600" : "text-muted-foreground"}`}>{used === null ? `${rupees(b.CostSpent)}, no budget set` : `${rupees(b.CostSpent)} of ${rupees(b.Budget)} · ${Math.round(used)}%`}</span>
                </li>
              );
            })}
          </ul>
          {budgets.length > 6 && <button type="button" onClick={() => setAllBudgets(!allBudgets)} className="w-full border-t border-border px-4 py-2 text-left text-xs text-primary hover:underline">{allBudgets ? "Show fewer" : `Show all ${budgets.length}`}</button>}
        </section>
      )}

      {form && <InvoiceForm invoice={form.invoice} readOnly={!!form.invoice && !canEdit} onClose={() => setForm(null)} />}
      {asking && (
        <AskDialog title={{ approve: "Approve invoice", reject: "Reject invoice", paid: "Mark invoice paid", delete: "Delete invoice" }[asking.what]} action={{ approve: "Approve", reject: "Reject", paid: "Mark paid", delete: "Delete" }[asking.what]}
          danger={asking.what === "reject" || asking.what === "delete"} saving={saving} onSave={() => act(asking.i, asking.what)} onClose={() => setAsking(null)}>
          <p className="text-sm text-foreground"><span className="font-medium">{asking.i.VendorName || "No vendor"}</span>, invoice {asking.i.InvoiceNumber}, {formatINR(asking.i.TotalAmount)}.
            {asking.what === "paid" && " It goes into the books as paid in full."}
            {asking.what === "paid" && asking.i.ApprovalStatus === "Pending" && " It has not been approved yet."}
            {asking.what === "delete" && " This can't be undone."}
            {asking.what === "delete" && asking.i.InBooks === 1 && " Its entry in the books stays."}</p>
          {(asking.what === "approve" || asking.what === "reject") && <Labelled text="Note (optional)"><textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className={`${inputCls} resize-none`} /></Labelled>}
        </AskDialog>
      )}
    </SalesAutoShell>
  );
};

export default SaMarketingInvoices;
