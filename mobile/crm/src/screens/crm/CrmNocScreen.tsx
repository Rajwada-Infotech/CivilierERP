// A booking's NOC, the web's record (src/pages/CRM/CrmNoc.tsx NocRecord) and its Request NOC dialog. Who issues it
// follows how the booking is financed (Bank, or Developer when self-funded); the server decides and checks it.
// Endpoints: GET /noc/booking/:bookingId/context (the NOCs on file and the lender), GET /noc/:id (the whole record),
// POST /noc, PUT /noc/:id { Notes }, PUT /noc/:id/{submit,approve,reject,mark-issued}.
import { useEffect, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { TextField, RemarksField } from "@/components/form/Form";
import { OptionPickerModal, PickerRow } from "@/components/OptionPicker";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ActionSheet } from "./CrmRegisterScreen";
import { nocDays, nocNext, nocType, type ActionDialog } from "./crmRegisters";
import { ActionKey, Kv, Muted, Pill, Section, fmtDate, joinDot, money } from "./ui";

const API = "/api/crm/noc";
type Ctx = { booking: Row; agreement: Row | null; existingNocs: Row[]; loanDetail: Row | null };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** One NOC: where it stands and what moves it on, the request, the lender, its approval. */
function NocRecord({ id, onChanged }: { id: number; onChanged: () => void }) {
  const b = useBrand();
  const { canDoAction } = useAuth();
  const canEdit = canDoAction("crm-noc", "edit");
  const [dialog, setDialog] = useState<ActionDialog | null>(null);
  const [busy, setBusy] = useState(false);
  const q = useQuery<Row>({ queryKey: ["crm-noc-record", id], queryFn: () => crmGet(`${API}/${id}`) });
  const canActQ = useQuery({ queryKey: ["can-act", "crm-noc", id], staleTime: 60_000,
    queryFn: () => crmGet<{ canAct: boolean }>(`/api/approval-workflows/can-act?module=crm-noc&recordId=${id}`).then((d) => !!d.canAct).catch(() => false) });
  const trailQ = useQuery({ queryKey: ["crm-noc-trail", id, q.data?.Status, q.data?.UpdatedAt], enabled: !!q.data,
    queryFn: () => crmGet<{ steps?: Row[] } | null>(`/api/approval-workflows/trail?module=CrmNoc&id=${id}`).catch(() => null) });

  if (q.isLoading) return <ActivityIndicator color={b.accent} />;
  if (q.error || !q.data) return <Text style={{ color: b.danger, fontFamily: fonts.body.medium }}>{(q.error as Error | null)?.message || "NOC not found."}</Text>;

  const n = q.data;
  const bank = n.NocType === "Bank";
  const issued = n.Status === "Issued";
  const days = nocDays(n);
  const sub = joinDot(n.ApplicantName, n.NocNo);
  const changed = () => { void q.refetch(); void canActQ.refetch(); onChanged(); };
  const now = async (action: "approve" | "submit", done: string) => {
    if (busy) return;
    setBusy(true);
    try { const d = await crmSend<any>(`${API}/${id}/${action}`, "PUT"); toast.success(d?.message || done); changed(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  const steps = (trailQ.data?.steps ?? []).filter((s) => s.actionAt || s.status !== "Pending");

  return (
    <>
      <Section title={`${nocType(n)} NOC · ${n.NocNo}`} right={<Pill label={n.Status} tone={issued ? b.success : n.Status === "Rejected" ? b.danger : b.warning} />}>
        <Text style={{ fontSize: 14, lineHeight: 20, fontFamily: fonts.body.medium, color: n.Status === "Rejected" ? b.danger : b.textPrimary, marginBottom: 6 }}>{nocNext(n)}</Text>
        <Kv label={issued ? "Taken to issue" : "Since requested"} value={days != null ? `${days} day${days === 1 ? "" : "s"}` : "—"} />
        {/* The web band's figures, with their notes. */}
        <Kv label="Issued by" value={bank ? (n.BankName || "Bank") : "Developer"} note={bank ? "The lender releases its charge" : "No-dues confirmation"} />
        {bank ? <Kv label="Loan amount" value={n.LoanAmount ? money(n.LoanAmount) : "—"} note={n.LoanAccountNo ? `Account ${n.LoanAccountNo}` : "Account not recorded"} /> : null}
        <Kv label="Agreement" value={n.AgreementNo || "—"} note={n.AgreementStatus || "Not found"} />
        <Kv label={issued ? "Issued on" : "Approved on"} value={fmtDate(issued ? n.IssuedDate : n.ApprovalDate)}
          note={issued ? `Approved ${fmtDate(n.ApprovalDate)}` : n.Status === "Approved" ? "Not issued yet" : "Not approved yet"} />
        {canEdit && n.Status === "Approved" ? (
          <View style={{ flexDirection: "row", marginTop: 8 }}>
            <ActionKey label="Mark Issued" onPress={() => setDialog({
              title: "Mark Issued", note: sub, cancel: "Cancel", confirm: "Mark Issued", busy: "Saving…",
              body: `The certificate has been handed over${bank ? ` and ${n.BankName || "the lender"} releases its charge on the property` : ""}. It is recorded as issued today, and the handover can go ahead.`,
              path: `${API}/${id}/mark-issued`, method: "PUT", done: () => "NOC issued", next: "The handover can be scheduled once the possession notice is acknowledged.",
            })} />
          </View>
        ) : null}
      </Section>

      <Section title="Booking and Agreement">
        <Kv label="Buyer" value={n.ApplicantName} />
        <Kv label="Mobile" value={n.Mobile} />
        <Kv label="Booking" value={n.BookingNo} />
        <Kv label="Project and unit" value={joinDot(n.ProjectName, n.UnitNo)} />
        <Kv label="Agreement for Sale" value={n.AgreementNo ? `${n.AgreementNo} · ${n.AgreementStatus}` : null} />
      </Section>
      <Section title="Request">
        <Kv label="NOC no." value={n.NocNo} />
        <Kv label="Requested on" value={fmtDate(n.NocDate)} />
        <Kv label="Approved on" value={fmtDate(n.ApprovalDate)} />
        <Kv label="Issued on" value={fmtDate(n.IssuedDate)} />
        <Kv label="Reason" value={n.Reason} />
        <Kv label="Notes" value={n.Notes} />
        {canEdit && !issued ? (
          <View style={{ flexDirection: "row", marginTop: 8 }}>
            <ActionKey outline label="Edit Notes" onPress={() => setDialog({
              title: "Edit Notes", note: sub, cancel: "Cancel", confirm: "Save Notes", busy: "Saving…",
              notes: { label: "Notes", placeholder: "", key: "Notes", value: n.Notes || "", hint: "Only the notes change here. The lender's details come from Loan Tracking." },
              path: `${API}/${id}`, method: "PUT", done: () => "Notes saved",
            })} />
          </View>
        ) : null}
      </Section>

      {bank ? (
        <Section title="Lender">
          {n.BankName || n.LoanAccountNo || n.LoanAmount ? (
            <>
              <Kv label="Bank" value={n.BankName} />
              <Kv label="Loan account no." value={n.LoanAccountNo} />
              <Kv label="Loan amount" value={n.LoanAmount ? money(n.LoanAmount) : null} />
            </>
          ) : <Muted>No lender details were recorded with this request.</Muted>}
          <Muted>Taken from Loan Tracking when the NOC was requested. Loan Tracking keeps the sanction and the disbursement.</Muted>
        </Section>
      ) : null}

      <Section title="Approval" right={<Pill label={n.Status} tone={n.Status === "Rejected" ? b.danger : n.Status === "Pending" ? b.warning : b.success} />}>
        {n.Status === "Pending" ? (
          <>
            {canEdit && canActQ.data ? (
              <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}>
                <ActionKey label={busy ? "Approving…" : "Approve"} onPress={() => void now("approve", "Record approved")} />
                <ActionKey outline tone={b.danger} label="Reject" onPress={() => setDialog({
                  title: "Reject Record", note: sub, cancel: "Cancel", confirm: "Confirm Rejection", busy: "Rejecting…", danger: true,
                  notes: { label: "Reason", placeholder: "Reason for rejection (optional but recommended)", key: "note" },
                  path: `${API}/${id}/reject`, method: "PUT", done: () => "Record rejected",
                })} />
              </View>
            ) : null}
            <Muted>Who approves is set in Approval Setup (CRM NOC).</Muted>
          </>
        ) : null}
        {n.Status === "Rejected" ? (
          <>
            {canEdit ? (
              <View style={{ flexDirection: "row", marginBottom: 8 }}>
                <ActionKey label={busy ? "Submitting…" : "Submit"} onPress={() => void now("submit", "Submitted for approval")} />
              </View>
            ) : null}
            <Muted>The reason is in the history below. Correct it, then send it again.</Muted>
          </>
        ) : null}
        {steps.length ? steps.map((s, i) => (
          <Kv key={i} label={String(s.label ?? "Approval")} value={[joinDot(s.status, s.approverName || s.approverEmail, s.actionAt && fmtDate(s.actionAt)), s.note].filter(Boolean).join("\n")} tone={s.status === "Rejected" ? b.danger : undefined} />
        )) : trailQ.isLoading ? null : <Muted>{n.Status === "Pending" ? "Waiting for an approver. No level has acted yet." : "No approval steps recorded."}</Muted>}
      </Section>

      <ActionSheet d={dialog} onClose={() => setDialog(null)} onDone={changed} />
    </>
  );
}

/** The web's Request NOC: the issuer from the booking's financing, the lender from Loan Tracking (locked until asked). */
function RequestNoc({ bookingId, ctx, type, onCreated }: { bookingId: number; ctx: Ctx; type: string; onCreated: () => void }) {
  const b = useBrand();
  const bank = type === "Bank";
  const loan = bank ? ctx.loanDetail : null;
  const registered = ctx.agreement?.Status === "Registered";
  const [f, setF] = useState({ BankName: "", LoanAccountNo: "", LoanAmount: "", Reason: "" });
  const [locked, setLocked] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setF((c) => ({ ...c, BankName: loan?.BankName || "", LoanAccountNo: loan?.LoanAccountNo || "", LoanAmount: loan?.LoanAmount != null ? String(loan.LoanAmount) : "" }));
    setLocked(true);
  }, [bookingId, loan]);
  const set = (k: keyof typeof f) => (v: string) => setF((c) => ({ ...c, [k]: v }));
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const d = await crmSend<any>(API, "POST", { ...f, BookingId: bookingId, NocType: type, NocDate: today(), LoanAmount: f.LoanAmount || null });
      toast.success(`NOC ${d.NocNo} requested`);
      onCreated();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <Section title="Request NOC">
      <View style={{ gap: 12 }}>
        <Muted>One NOC per booking: from the bank when it is loan-financed, from the developer when self-funded. How the booking is financed decides it.</Muted>
        <View>
          <Kv label="Issued by" value={bank ? "Bank" : "Developer"} />
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: registered ? b.success : b.danger }}>
            {ctx.agreement ? `Agreement ${joinDot(ctx.agreement.AgreementNo, ctx.agreement.Status)}${registered ? "" : " (must be Registered)"}` : "No agreement on file"}
          </Text>
        </View>
        {registered ? (
          <>
            {bank ? (
              <>
                <TextField label="Bank" value={f.BankName} onChangeText={set("BankName")} disabled={locked} />
                <TextField label="Loan account no." value={f.LoanAccountNo} onChangeText={set("LoanAccountNo")} disabled={locked} />
                <TextField label="Loan amount" value={f.LoanAmount} onChangeText={set("LoanAmount")} keyboardType="numeric" disabled={locked} />
                <View style={{ flexDirection: "row" }}><ActionKey outline label={locked ? "Edit Lender" : "Lock Lender"} onPress={() => setLocked((l) => !l)} /></View>
                <Muted>Filled from Loan Tracking. Change them only when the lender's papers differ.</Muted>
              </>
            ) : null}
            <RemarksField label="Reason" placeholder="Purpose (optional)" value={f.Reason} onChangeText={set("Reason")} />
            <View style={{ flexDirection: "row" }}><ActionKey label={busy ? "Requesting…" : "Request NOC"} onPress={() => void submit()} /></View>
          </>
        ) : null}
      </View>
    </Section>
  );
}

export default function CrmNocScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmNoc">>();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const [bookingId, setBookingId] = useState<number | null>(params?.bookingId ?? null);
  const [picking, setPicking] = useState(false);
  const { canDoAction, canAccessPage } = useAuth();
  const b = useBrand();
  const qc = useQueryClient();
  const canCreate = canDoAction("crm-noc", "create");

  // The bookings that may request one, with the issuer the server resolved from their financing.
  const eligibleQ = useQuery<Row[]>({ queryKey: ["crm-noc-eligible-bookings"], enabled: canCreate,
    queryFn: () => crmGet<Row[]>(`${API}/eligible-bookings`).then((d) => (Array.isArray(d) ? d : [])) });
  const ctxQ = useQuery<Ctx>({ queryKey: ["crm-noc-ctx", bookingId], queryFn: () => crmGet<Ctx>(`${API}/booking/${bookingId!}/context`), enabled: bookingId != null });
  const eligible = eligibleQ.data ?? [];
  const changed = () => {
    for (const k of ["crm-noc-ctx", "crm-noc-eligible-bookings", "crm-booking-legal-mil", "crm-legal-milestone-booking", "crm"]) qc.invalidateQueries({ queryKey: [k] });
  };

  if (bookingId == null) {
    return (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16 }}>
        <Section title="Request NOC">
          <View style={{ gap: 12 }}>
            <Muted>One NOC per booking: from the bank when it is loan-financed, from the developer when self-funded. How the booking is financed decides it.</Muted>
            {!eligibleQ.isLoading && !eligible.length ? (
              <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.warning }}>No booking can request one yet: it needs the Agreement for Sale registered and no NOC already on file.</Text>
            ) : (
              <>
                <PickerRow label="Booking" required value="" placeholder={eligibleQ.isLoading ? "Loading the bookings that may request one…" : "Select booking"} onPress={() => setPicking(true)} />
                <Muted>Only bookings with the Agreement for Sale registered and no NOC on file are listed.</Muted>
              </>
            )}
          </View>
        </Section>
        <OptionPickerModal visible={picking} title="Select booking" searchable
          options={eligible.map((e) => ({ key: String(e.Id), label: joinDot(e.BookingNo, e.ApplicantName), sublabel: joinDot(e.UnitNo, e.HasLoan ? "home loan" : null) }))}
          onSelect={(k) => { setBookingId(Number(k)); setPicking(false); }} onClose={() => setPicking(false)} />
      </ScrollView>
    );
  }
  if (ctxQ.isLoading) return <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color={b.accent} /></View>;
  if (ctxQ.error || !ctxQ.data) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>{(ctxQ.error as Error | null)?.message || "Couldn't load the NOC."}</Text>
      </View>
    );
  }
  const ctx = ctxQ.data;
  const nocs = ctx.existingNocs ?? [];
  const row = eligible.find((e) => Number(e.Id) === bookingId);

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 4, paddingBottom: 48 }}>
      <Section title={String(ctx.booking.ApplicantName || "Booking")}>
        <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary }}>{joinDot(ctx.booking.ProjectName, ctx.booking.UnitNo, ctx.booking.BookingNo)}</Text>
        {canAccessPage("crm-bookings") ? (
          <View style={{ flexDirection: "row", marginTop: 10 }}>
            <ActionKey outline label="Open Booking" onPress={() => nav.navigate("CrmBooking", { bookingId, title: ctx.booking.BookingNo || "Booking" })} />
          </View>
        ) : null}
      </Section>
      {nocs.map((n) => <NocRecord key={n.Id} id={Number(n.Id)} onChanged={changed} />)}
      {!nocs.length && canCreate ? <RequestNoc bookingId={bookingId} ctx={ctx} type={row?.NocType || (row?.HasLoan || ctx.loanDetail ? "Bank" : "Organisation")} onCreated={changed} /> : null}
      {!nocs.length && !canCreate ? <Muted>No NOC yet. Request one once a booking's Agreement for Sale is registered.</Muted> : null}
    </ScrollView>
  );
}
