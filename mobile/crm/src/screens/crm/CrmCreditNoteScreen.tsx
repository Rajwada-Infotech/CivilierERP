// One credit note, the web's record (src/pages/CRM/creditNotes/DetailDialog.tsx): its PDF, amounts and tax split, where
// it comes from and its history; while raised, editing and approval; once issued, cancelling (through its own approval)
// and re-issuing. Opened without one, it is the web's New credit note dialog (NewCreditNoteDialog.tsx) and, below it, the
// web's "To issue" tab: paid refunds that carried GST and have no live credit note. The server decides every rule.
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { NumberField, RemarksField, TextField } from "@/components/form/Form";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { openDocument } from "@/utils/documents";
import { Chips, DialogBox, KeyLine as Key, useRun } from "./CrmForms";
import { CREDIT_NOTE_REQUEST, creditNoteKind, creditNoteStatus } from "./crmRegisters";
import { ActionKey, Kv, LinkRow, Muted, Pill, Section, fmtDate, joinDot, money } from "./ui";

const API = "/api/crm/refunds";
type Nav = NativeStackNavigationProp<MainStackParamList>;
const REASON_LABEL: Record<string, string> = { Discount: "Discount", AreaChange: "Area change", PriceCorrection: "Price correction", Other: "Other" };
const KIND_LABEL: Record<string, string> = {
  "On invoice": "Credit note — on invoice", "On advance": "Credit note — on advance (refund voucher)", "Past deadline": "Past deadline — GST paid certificate",
  Cancelled: "Cancelled", "Awaiting approval": "Credit note — invoice reduced (pending)",
};
const formatSac = (hsn: unknown) => { if (!hsn) return "9954"; const s = String(hsn).trim(); return s.match(/^(\d{4,6})/)?.[1] ?? s; };
const useReload = () => { const qc = useQueryClient(); return () => ["crm", "crm-credit-note", "crm-credit-notes-pending", "crm-creditable-invoices"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] })); };
const useSmall = () => { const b = useBrand(); return { fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary } as const; };
const Reasons = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <Chips label={label} options={Object.keys(REASON_LABEL)} value={value} onChange={onChange} labelOf={(v) => REASON_LABEL[v]} />
);

/** A raised credit note before it is issued: edit, send for approval, approve / send back. */
function RequestPanel({ n, canEdit, refresh }: { n: Row; canEdit: boolean; refresh: () => void }) {
  const b = useBrand(), small = useSmall();
  const [amount, setAmount] = useState(String(n.TotalAmount ?? ""));
  const [reasonType, setReasonType] = useState<string>(n.ReasonType || "Discount");
  const [remarks, setRemarks] = useState<string>(n.Remarks || "");
  const [note, setNote] = useState("");
  const { busy, run } = useRun(() => { setNote(""); refresh(); });
  const editable = canEdit && ["Draft", "Rejected"].includes(n.Status);
  const dirty = Number(amount) !== Number(n.TotalAmount) || reasonType !== n.ReasonType || remarks !== (n.Remarks || "");
  const put = (path: string, body: object, done: string) => void run(() => crmSend(`${API}/gst-notes/${n.Id}${path}`, "PUT", body), done);
  return (
    <Section title={CREDIT_NOTE_REQUEST[n.Status]}>
      <Text style={{ ...small, marginBottom: 10 }}>Raised {fmtDate(n.RequestedAt || n.CreatedAt)}{n.CreatedBy ? ` by ${n.CreatedBy}` : ""}</Text>
      {n.Status === "Rejected" && n.RejectionNote ? <Text style={{ ...small, color: b.danger, marginBottom: 10 }}>Sent back: {n.RejectionNote}</Text> : null}
      {editable ? (
        <>
          <NumberField label="Amount (incl. GST)" value={amount} onChangeText={setAmount} />
          <Reasons label="Why" value={reasonType} onChange={setReasonType} />
        </>
      ) : <><Kv label="Amount (incl. GST)" value={money(n.TotalAmount)} /><Kv label="Why" value={REASON_LABEL[reasonType]} /></>}
      <Kv label="Declare by" value={fmtDate(n.DeadlineDate)} />
      {editable ? (
        <>
          <RemarksField label="What changed" value={remarks} onChangeText={setRemarks} />
          <View style={{ gap: 8 }}>
            <Key outline label="Save" off={!dirty || busy} onPress={() => put("", { Amount: Number(amount), ReasonType: reasonType, Remarks: remarks }, "Saved")} />
            <Key label={n.Status === "Rejected" ? "Send again" : "Send for approval"} off={dirty || busy} onPress={() => put("/submit", {}, "Sent for approval")} />
            {dirty ? <Text style={small}>Save your changes first</Text> : null}
          </View>
        </>
      ) : <Kv label="What changed" value={remarks} />}
      {canEdit && n.Status === "Pending" ? (
        <View style={{ marginTop: 10, gap: 8 }}>
          <Text style={small}>Approvers: approve here or in the Approval Inbox.</Text>
          <RemarksField label="Remarks" value={note} placeholder="Remarks (needed to send back)" onChangeText={setNote} />
          <Key label="Approve" off={busy} onPress={() => put("/approve", { note }, "Approved — credit note issued")} />
          <Key outline label="Send back" off={busy || !note.trim()} onPress={() => put("/reject", { note }, "Sent back")} />
        </View>
      ) : null}
    </Section>
  );
}

function NoteRecord({ n, refresh }: { n: Row; refresh: () => void }) {
  const b = useBrand(), small = useSmall();
  const nav = useNavigation<Nav>();
  const canEdit = useAuth().canDoAction("crm-refunds", "edit");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const { busy, run } = useRun(() => { setCancelOpen(false); setReason(""); refresh(); });
  const url = `${API}/gst-notes/${n.Id}`;
  const k = creditNoteKind(n), cancelled = k === "Cancelled", request = k === "Awaiting approval";
  const half = Math.round((Number(n.GstAmount) / 2) * 100) / 100;
  const siblings: Row[] = n.siblings || [];
  const allCancelled = cancelled && !siblings.some((s) => s.Status !== "Cancelled");
  const banner = k === "On invoice" ? `Reduces invoice ${n.AgainstRef}. Declare it in GSTR-1 by ${fmtDate(n.DeadlineDate)} (or the annual return); the GST below comes off what we owe.`
    : k === "On advance" ? "The money came in as an advance with GST and was never invoiced, so it is given back on a refund voucher. Its GST comes off the advances we paid tax on."
    : k === "Past deadline" ? `Invoice ${n.AgainstRef} is past its declare-by date (${fmtDate(n.DeadlineDate)}), so no credit note can be issued. Give the buyer this GST-paid certificate — they claim the GST from the department (Circular 188/20/2022).`
    : request ? `A credit note on invoice ${n.AgainstRef} for ${REASON_LABEL[n.ReasonType] || "a reduction"}: ${n.Remarks}`
    : `Cancelled ${fmtDate(n.CancelledAt)}${n.CancelledBy ? ` by ${n.CancelledBy}` : ""} — ${n.CancelReason}. Its number stays in the series.${n.ReplacedByNo ? ` Replaced by ${n.ReplacedByNo}.` : ""}`;
  const decideCancel = (ok: boolean) => void run(() => crmSend(`${API}/gst-notes/cancel-requests/${n.Id}/${ok ? "approve" : "reject"}`, "PUT", { note: reason }), ok ? "Cancellation approved" : "Cancellation turned down");
  const line = (text: string, bad = false) => <Text key={text} style={{ ...small, color: bad ? b.danger : b.textPrimary, marginBottom: 4 }}>{text}</Text>;
  return (
    <>
      <Section title={n.DocNo || (request ? "Not issued yet" : "Certificate")} right={<Pill label={creditNoteStatus(n)} tone={n.Status === "Issued" ? b.success : ["Cancelled", "Rejected"].includes(n.Status) ? b.danger : b.warning} />}>
        <Text style={{ ...small, fontFamily: fonts.heading.semibold }}>{KIND_LABEL[k]}</Text>
        <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary, marginTop: 6 }}>{n.CustomerName}</Text>
        {n.CustomerGst ? <Text style={small}>GSTIN {n.CustomerGst}</Text> : null}
        <Text style={small}>{joinDot(n.Property, n.ProjectName, `Booking ${n.BookingNo}`)}</Text>
        <Text style={{ fontSize: 24, fontFamily: fonts.heading.bold, color: b.textPrimary, marginTop: 10 }}>{money(n.TotalAmount)}</Text>
        <Text style={small}>GST {money(n.GstAmount)}{n.GstRate != null ? ` @ ${Number(n.GstRate)}%` : ""} · {fmtDate(n.DocDate)}</Text>
        <Text style={{ ...small, color: cancelled ? b.danger : b.textPrimary, marginVertical: 10 }}>{banner}</Text>
        <View style={{ gap: 8 }}>
          <Key outline label="Open PDF" onPress={() => openDocument(`${url}/pdf`, `${n.DocNo || "credit-note"}.pdf`).catch(() => toast.error("Couldn't load the PDF — refresh and try again."))} />
          {canEdit && allCancelled && !n.ReplacedByNo ? <Key label="Re-issue" off={busy} onPress={() => void run(() => crmSend(`${API}/${n.RefundId}/gst-notes/reissue`, "POST"), "Re-issued")} /> : null}
          {canEdit && !cancelled && !request && n.CancelApprovalStatus !== "Pending" ? <Key outline tone={b.danger} label="Cancel…" onPress={() => setCancelOpen(true)} /> : null}
        </View>
      </Section>

      {n.CancelApprovalStatus === "Pending" ? (
        <Section title="Cancellation requested">
          {line(`${fmtDate(n.CancelRequestedAt)} — ${n.CancelRequestReason}. Waiting for approval.`)}
          {canEdit ? (
            <View style={{ gap: 8 }}>
              <RemarksField label="Remarks" value={reason} placeholder="Remarks (needed to keep it)" onChangeText={setReason} />
              <Key tone={b.danger} label="Approve cancellation" off={busy} onPress={() => decideCancel(true)} />
              <Key outline label="Keep it" off={busy || !reason.trim()} onPress={() => decideCancel(false)} />
            </View>
          ) : null}
        </Section>
      ) : null}

      {request ? <RequestPanel key={`${n.Status}-${n.TotalAmount}-${n.Remarks}`} n={n} canEdit={canEdit} refresh={refresh} /> : null}

      <Section title="Amounts">
        <Kv label="Taxable value" value={money(n.TaxableValue)} />
        {n.IntraState !== false ? <><Kv label="CGST" value={money(half)} /><Kv label="SGST" value={money(Number(n.GstAmount) - half)} /></> : <Kv label="IGST" value={money(n.GstAmount)} />}
        <Kv label="Total" value={money(n.TotalAmount)} strong />
        <Text style={small}>Place of supply: {n.PlaceOfSupply ? `${n.PlaceOfSupply}${n.PlaceOfSupplyCode ? ` (${n.PlaceOfSupplyCode})` : ""}` : "where the property is"} · HSN/SAC {formatSac(n.HsnCode)}</Text>
      </Section>

      <Section title="Where it comes from">
        <Kv label="Against" value={joinDot(n.AgainstRef || "—", n.AgainstDate && fmtDate(n.AgainstDate))} />
        {n.RefundNo ? <><Kv label="Refund" value={`${n.RefundNo} · paid ${fmtDate(n.RefundPaidAt)}`} /><Kv label="Refund paid" value={money(n.RefundNet)} /></>
          : <><Kv label="Why" value={REASON_LABEL[n.ReasonType] || "—"} />{Number(n.MovedToAccount) > 0 ? <Kv label="Moved to account" value={money(n.MovedToAccount)} /> : null}</>}
        {Number(n.RefundKept) > 0 ? <Kv label="Kept as charges" value={`${money(n.RefundKept)} (no credit note)`} /> : null}
        {n.RefundReason ? <Text style={{ ...small, fontStyle: "italic" }}>“{n.RefundReason}”</Text> : null}
      </Section>

      {siblings.length ? (
        <Section title="Same refund's documents">
          {siblings.map((x) => <LinkRow key={x.Id} title={joinDot(creditNoteKind(x), x.DocNo)} right={<Text style={small}>{money(x.TotalAmount)}</Text>} onPress={() => nav.push("CrmCreditNote", { creditNoteId: Number(x.Id), title: x.DocNo })} />)}
        </Section>
      ) : null}

      <Section title="History">
        {line(`${n.Source === "Adjustment" ? "Raised" : "Issued"} ${fmtDate(n.CreatedAt)}${n.CreatedBy ? ` by ${n.CreatedBy}` : ""}${n.ReplacesNo ? ` — replaces ${n.ReplacesNo}` : ""}`)}
        {n.ApprovedAt ? line(`Approved and issued ${fmtDate(n.ApprovedAt)}`) : null}
        {n.CancelRequestedAt ? line(`Cancellation requested ${fmtDate(n.CancelRequestedAt)} — ${n.CancelRequestReason}`) : null}
        {n.CancelledAt ? line(`Cancelled ${fmtDate(n.CancelledAt)}${n.CancelledBy ? ` by ${n.CancelledBy}` : ""} — ${n.CancelReason}`, true) : null}
        {n.ReplacedByNo ? line(`Replaced by ${n.ReplacedByNo}`) : null}
      </Section>

      <Section title="Related">
        {n.RefundNo && n.RefundId ? <LinkRow title={`Refund ${n.RefundNo}`} onPress={() => nav.navigate("CrmRefund", { refundId: Number(n.RefundId), title: n.RefundNo })} /> : null}
        <LinkRow title={`Booking ${n.BookingNo}`} onPress={() => nav.navigate("CrmBooking", { bookingId: Number(n.BookingId), title: n.CustomerName || n.BookingNo })} />
        {n.InvoiceId ? <LinkRow title={`Invoice ${n.AgainstRef}`} onPress={() => nav.navigate("CrmInvoice", { invoiceId: Number(n.InvoiceId), title: n.AgainstRef })} /> : null}
      </Section>

      {cancelOpen ? (
        <DialogBox title={`Ask to cancel ${n.DocNo || "this certificate"}`} danger closeLabel="Keep it" label="Ask to cancel" busy={busy} busyLabel="Sending…" disabled={!reason.trim()} onClose={() => setCancelOpen(false)}
          note={`${n.RefundNo ? `Every credit note of refund ${n.RefundNo} is cancelled together; you can re-issue afterwards.` : "The booking value, milestone, and customer's account go back as they were."} The cancellation goes for approval.`}
          onOk={() => void run(() => crmSend(`${url}/cancel`, "PUT", { reason }), "Cancellation sent for approval")}>
          <RemarksField label="Reason" value={reason} placeholder="Why is it being cancelled?" onChangeText={setReason} />
        </DialogBox>
      ) : null}
    </>
  );
}

/** The web's New credit note dialog: the invoice, why, the amount and what changed, with what approval does. */
function NewCreditNote({ onCreated }: { onCreated: (id: number) => void }) {
  const b = useBrand(), small = useSmall();
  const [search, setSearch] = useState(""), [q, setQ] = useState("");
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 250); return () => clearTimeout(t); }, [search]);
  const invQ = useQuery({ queryKey: ["crm-creditable-invoices", q], queryFn: () => crmGet<Row[]>(`${API}/gst-notes/creditable-invoices?search=${encodeURIComponent(q)}`) });
  const invoices = invQ.data ?? [];
  const [inv, setInv] = useState<Row | null>(null);
  const [amount, setAmount] = useState(""), [reasonType, setReasonType] = useState("Discount"), [remarks, setRemarks] = useState("");
  const { busy, run } = useRun(() => {});
  const round = (v: number) => Math.round(v * 100) / 100;
  const amt = round(Number(amount || 0)), open = Number(inv?.Open || 0), tooMuch = !!inv && amt > open + 0.005;
  // Same split the server uses: the booking's GST share of its total.
  const gst = round(amt * (inv && Number(inv.BookingTotal) > 0 ? Number(inv.BookingGst) / Number(inv.BookingTotal) : 0));
  const newDue = inv?.MilestoneDue != null ? Math.max(0, Number(inv.MilestoneDue) - amt) : null;
  // A Final invoice is only issued once everything is paid, so the whole reduction comes back to the account.
  const toAccount = inv?.InvoiceType === "Final" ? amt : newDue != null ? Math.max(0, Number(inv?.MilestonePaid || 0) - newDue) : 0;
  const daysLeft = inv ? Math.ceil((new Date(inv.Deadline).getTime() - Date.now()) / 864e5) : 0;
  const ready = !!inv && amt > 0 && !tooMuch && !!remarks.trim();
  return (
    <>
      <Section title="New credit note — invoice reduced">
        <Muted>A discount, area change or price correction where the money stays with us. Money paid back is a refund — its credit note comes with the refund.</Muted>
        <View style={{ height: 12 }} />
        {!inv ? (
          <>
            <TextField label="1 · Invoice" value={search} placeholder="Invoice no., booking, unit or customer…" onChangeText={setSearch} />
            {invQ.error ? <Text style={{ ...small, color: b.danger }}>{(invQ.error as Error).message}</Text> : invQ.isLoading ? <Muted>Loading…</Muted>
              : !invoices.length ? <Muted>{q ? `Nothing matches "${q}".` : "No invoice can take a credit note — they need value left and to be before their declare-by date, on a live booking."}</Muted>
              : invoices.map((x) => <LinkRow key={x.Id} title={joinDot(x.InvoiceNo, x.InvoiceType)} sub={`${joinDot(x.CustomerName, x.Property, x.ProjectName, fmtDate(x.InvoiceDate))}\nInvoice ${money(x.Amount)} · ${money(x.Open)} left`} onPress={() => { setInv(x); setAmount(""); }} />)}
          </>
        ) : (
          <>
            <Kv label={inv.InvoiceNo} value={`declare by ${fmtDate(inv.Deadline)} · ${daysLeft} day${daysLeft === 1 ? "" : "s"}`} strong />
            <Text style={small}>{joinDot(inv.CustomerName, inv.Property, inv.BookingNo)}</Text>
            {inv.MilestoneName ? <Text style={small}>{inv.MilestoneName}: due {money(inv.MilestoneDue)} · paid {money(inv.MilestonePaid)}</Text> : null}
            <View style={{ marginVertical: 10 }}><Key outline label="Change" onPress={() => setInv(null)} /></View>
            <Reasons label="2 · Why" value={reasonType} onChange={setReasonType} />
            <NumberField label="3 · Amount to credit (incl. GST)" value={amount} onChangeText={setAmount} />
            <View style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
              {[5, 10].map((p) => <ActionKey key={p} outline label={`${p}%`} onPress={() => setAmount(String(Math.round(open * p) / 100))} />)}
              <ActionKey outline label="All left" onPress={() => setAmount(String(open))} />
            </View>
            <Text style={{ ...small, color: tooMuch ? b.danger : b.textSecondary, marginBottom: 12 }}>{tooMuch ? `More than can be credited — at most ${money(open)}` : `Up to ${money(open)} can be credited on this invoice`}</Text>
            <RemarksField label="4 · What changed (printed on the credit note)" value={remarks} placeholder="e.g. Festive discount agreed on 12 Oct · super built-up area revised from 1,250 to 1,232 sq ft" onChangeText={(v) => setRemarks(v.slice(0, 500))} />
            <Text style={{ ...small, fontFamily: fonts.heading.semibold }}>On approval</Text>
            <Kv label="Taxable value" value={money(amt - gst)} />
            <Kv label={`GST${inv.GstRate ? ` @ ${Number(inv.GstRate)}%` : ""}`} value={money(gst)} />
            <Kv label="Credit note total" value={money(amt)} strong />
            <Kv label={open < Number(inv.Amount) ? "Invoice value (after earlier credit notes)" : "Invoice value"} value={`${money(open)} → ${money(Math.max(0, open - amt))}`} />
            <Kv label="Booking value" value={`${money(inv.BookingTotal)} → ${money(Number(inv.BookingTotal) - amt)}`} />
            {newDue != null ? <Kv label="Milestone due" value={`${money(inv.MilestoneDue)} → ${money(newDue)}`} /> : null}
            <Kv label="Moves to the customer's account" value={money(toAccount)} strong />
            <Text style={{ ...small, marginVertical: 8 }}>GST on money we keep stays paid as an advance; it is given back only if that money is refunded.</Text>
            <Text style={{ ...small, marginBottom: 8 }}>{!amt ? "Enter the amount" : tooMuch ? "The amount is too high" : !remarks.trim() ? "Describe what changed" : `Ready: ${money(amt)} on ${inv.InvoiceNo} — it goes for approval next`}</Text>
            <Key label={busy ? "Saving…" : "Prepare credit note"} off={busy || !ready} onPress={() => void run(() => crmSend(`${API}/gst-notes`, "POST", { InvoiceId: inv.Id, Amount: amt, ReasonType: reasonType, Remarks: remarks }),
              "Credit note prepared — check it, then send it for approval").then((r) => { if (r?.Id) onCreated(Number(r.Id)); })} />
          </>
        )}
      </Section>
    </>
  );
}

/** Paid refunds that carried GST but have no live credit note: issue (or re-issue) one. */
function ToIssue({ onIssued }: { onIssued: (id?: number) => void }) {
  const b = useBrand(), small = useSmall();
  const canEdit = useAuth().canDoAction("crm-refunds", "edit");
  const q = useQuery({ queryKey: ["crm-credit-notes-pending"], queryFn: () => crmGet<Row[]>(`${API}/gst-notes/pending`) });
  const { busy, run } = useRun(() => {});
  return (
    <Section title="To issue" right={q.data ? <Text style={small}>{q.data.length}</Text> : undefined}>
      <Muted>Paid refunds on bookings charged GST, with no live credit note: paid before credit notes existed, or their credit note was cancelled.</Muted>
      {q.error ? <Text style={{ ...small, color: b.danger }}>{(q.error as Error).message}</Text> : q.isLoading ? <Muted>Loading paid refunds…</Muted>
        : !q.data?.length ? <View style={{ marginTop: 8 }}><Muted>Every paid refund that carried GST has its credit note.</Muted></View>
        : q.data.map((r) => (
          <View key={r.RefundId} style={{ paddingVertical: 12, borderTopWidth: 1, borderTopColor: b.border, marginTop: 10, gap: 4 }}>
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{r.CustomerName}</Text>
            <Text style={small}>{joinDot(r.Property, r.ProjectName)}</Text>
            <Text style={small}>{r.RefundNo} · Paid {fmtDate(r.PaidAt)}{r.CancelledCount ? " · earlier credit note cancelled" : ""}</Text>
            <Kv label="Amount paid" value={money(r.NetAmount)} strong />
            {canEdit ? <Key label={busy ? "Issuing…" : r.CancelledCount ? "Re-issue" : "Issue credit note"} onPress={() => void run(() => crmSend(`${API}/${r.RefundId}/gst-notes${r.CancelledCount ? "/reissue" : ""}`, "POST"), "Credit note issued")
              .then((out) => { if (out) onIssued(Array.isArray(out) ? out.find((x: Row) => x.Status !== "Cancelled")?.Id : undefined); })} /> : null}
          </View>
        ))}
    </Section>
  );
}

export default function CrmCreditNoteScreen() {
  const b = useBrand();
  const reload = useReload();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmCreditNote">>();
  const canCreate = useAuth().canDoAction("crm-refunds", "create");
  const [id, setId] = useState<number | null>(params?.creditNoteId ?? null);
  const q = useQuery({ queryKey: ["crm-credit-note", id], enabled: id != null, queryFn: () => crmGet<Row>(`${API}/gst-notes/${id}`) });
  const open = (n?: number) => { reload(); if (n) setId(Number(n)); };
  let body: ReactNode;
  if (id == null) body = <>{canCreate ? <NewCreditNote onCreated={open} /> : null}<ToIssue onIssued={open} /></>;
  else if (q.isLoading) body = <ActivityIndicator color={b.accent} />;
  else if (q.error || !q.data) body = <Text style={{ color: b.danger, fontFamily: fonts.body.medium }}>{(q.error as Error)?.message || "Credit note not found"}</Text>;
  else body = <NoteRecord key={id} n={q.data} refresh={reload} />;
  return <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">{body}</ScrollView>;
}
