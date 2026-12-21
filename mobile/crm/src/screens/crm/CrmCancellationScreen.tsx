// One cancellation request, the web's record (src/pages/CRM/CrmCancellations.tsx): the money first, its four steps and
// the one next action, then its approval, money, refund and details. Before approval it can be corrected, or withdrawn
// with a reason. The server decides every rule.
import { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { NumberField, RemarksField } from "@/components/form/Form";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ApprovalKeys, ApprovalTrail, DialogBox, KeyLine as Key, StepLine, fmtDateTime, useJump, useRun, type StepState } from "./CrmForms";
import { cancelMoney, cancellationStatus } from "./crmRegisters";
import { Kv, Muted, Pill, Section, fmtDate, joinDot, money } from "./ui";

const API = "/api/crm/cancellations";
const approvedLike = (s: string) => ["Approved", "Cancelled", "FinancePending", "Refunded"].includes(s);

/** The policy slab for a booking, so any override of the charge is a deliberate choice. */
export function useBookingPolicy(bookingId: string) {
  return useQuery({ queryKey: ["crm-cancellation-policy", bookingId], enabled: !!bookingId, queryFn: () => crmGet<Row | null>(`${API}/policy?bookingId=${bookingId}`).catch(() => null) });
}
export function ChargeFields({ value, onChange, policy, loading }: { value: string; onChange: (v: string) => void; policy?: Row | null; loading: boolean }) {
  const b = useBrand();
  const small = { fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary } as const;
  const pct = Number(policy?.DeductionPercent), noCharge = policy?.source === "default" && pct === 0;
  return (
    <>
      <NumberField label="Cancellation charge (%)" value={value} placeholder={loading ? "Loading…" : "Leave blank to apply the policy"} onChangeText={onChange} />
      {policy && value !== "" && value !== String(pct) ? <Text style={{ ...small, color: b.danger, marginBottom: 10 }}>overriding the policy ({pct}%)</Text> : null}
      <View style={{ borderWidth: 1, borderColor: b.border, borderRadius: 14, padding: 12, marginBottom: 14, gap: 3 }}>
        <Text style={{ ...small, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
          {loading ? "Loading the cancellation policy…" : noCharge ? "No policy for this booking: no charge (0%)" : policy ? "Cancellation policy" : "No policy configured — the system default applies"}
        </Text>
        {!loading && policy && !noCharge ? (
          <>
            <Text style={small}>{policy.PolicyName || "Policy"} · {policy.daysSinceBooking} day{policy.daysSinceBooking !== 1 ? "s" : ""} since booking</Text>
            <Text style={small}>Slab {policy.DaysFromBookingMin ?? 0}–{policy.DaysFromBookingMax != null ? policy.DaysFromBookingMax : "∞"} days → {pct}% deduction</Text>
            {policy.Notes ? <Text style={small}>{policy.Notes}</Text> : null}
            {policy.source === "default" ? <Text style={small}>The global default (no policy for this project).</Text> : null}
          </>
        ) : null}
      </View>
    </>
  );
}

/** Correct a request before approval: the reason and the charge. After a rejection it is then sent again. */
function EditDialog({ c, thenSubmit, onClose, onDone }: { c: Row; thenSubmit: boolean; onClose: () => void; onDone: () => void }) {
  const b = useBrand();
  const [reason, setReason] = useState<string>(c.Reason || "");
  const [pct, setPct] = useState(c.DeductionPercent != null ? String(Number(c.DeductionPercent)) : "");
  const policyQ = useBookingPolicy(String(c.BookingId));
  const { busy, run } = useRun(() => { onDone(); onClose(); });
  const save = () => {
    if (!reason.trim()) { toast.error("Give the reason for the cancellation"); return; }
    const n = pct !== "" ? parseFloat(pct) : undefined;
    if (n != null && (!(n >= 0) || n > 100)) { toast.error("The charge must be between 0 and 100%"); return; }
    void run(async () => {
      await crmSend(`${API}/${c.Id}`, "PUT", { Reason: reason.trim(), ...(n != null ? { DeductionPercent: n } : {}) });
      if (thenSubmit) await crmSend(`${API}/${c.Id}/submit`, "PUT", {});
    }, thenSubmit ? "Submitted for approval" : "Saved").then((d) => { if (!d) onDone(); });
  };
  return (
    <DialogBox title="Edit Cancellation Request" note={joinDot(c.CancellationNo, c.ApplicantName, c.BookingNo)} label={thenSubmit ? "Save and Send Again" : "Save Details"} busy={busy} onClose={onClose} onOk={save}>
      {c.Status === "Rejected" && c.RejectionNote ? <Text style={{ fontSize: 13, color: b.danger, fontFamily: fonts.body.regular, marginBottom: 12 }}>Rejection reason: {c.RejectionNote}</Text> : null}
      <RemarksField label="Reason" required value={reason} onChangeText={setReason} />
      <ChargeFields value={pct} onChange={setPct} policy={policyQ.data} loading={policyQ.isLoading} />
    </DialogBox>
  );
}

export default function CrmCancellationScreen() {
  const b = useBrand();
  const qc = useQueryClient();
  const jump = useJump();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { cancellationId: id } = useRoute<RouteProp<MainStackParamList, "CrmCancellation">>().params;
  const canEdit = useAuth().canDoAction("crm-cancellations", "edit");
  const q = useQuery({ queryKey: ["crm-cancellation", id], queryFn: () => crmGet<Row>(`${API}/${id}`) });
  const reload = () => ["crm", "crm-cancellation", "crm-cancellation-bookings", "crm-booking", "crm-booking-life", "crm-dashboard"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  const [edit, setEdit] = useState<null | { thenSubmit: boolean }>(null);
  const [why, setWhy] = useState<string | null>(null);
  const { busy, run } = useRun(() => { setWhy(null); reload(); });
  const c = q.data;
  if (!c) return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
      {q.isLoading ? <ActivityIndicator color={b.accent} /> : <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>{(q.error as Error)?.message || "Couldn't load this cancellation."}</Text>}
    </View>
  );

  const { charge, net } = cancelMoney(c), pct = Number(c.DeductionPercent);
  const held = c.HeldOnAccountId != null, left = held ? Math.max(0, Math.round((Number(c.HeldAmount || 0) - Number(c.HeldApplied || 0)) * 100) / 100) : null;
  const approved = approvedLike(c.Status), pending = c.Status === "Pending", rejected = c.Status === "Rejected", withdrawn = c.Status === "Withdrawn";
  const dropped = rejected || withdrawn, settled = c.SettlementStatus === "Settled", editable = canEdit && (pending || rejected);
  const steps: StepState[] = ["done", approved ? "done" : dropped ? "stopped" : "active", held ? "done" : approved ? "active" : "off", settled ? "done" : held && !dropped ? "active" : "off"];
  const names = ["Requested", "Approval", "Held credit", "Refund or re-booking"], at = steps.findIndex((s) => s === "active" || s === "stopped");
  const openRefund = () => nav.navigate("CrmRefund", { refundId: Number(c.RefundId), title: c.RefundNo || "Refund" });

  // Where it stands, and the one action that moves it on.
  let next = ""; let action: { label: string; run: () => void } | null = null;
  if (pending) { next = "Waiting for approval (Approval Inbox). The booking stays active until it is approved."; action = { label: "Go to Approval", run: () => jump.go("approval") }; }
  else if (rejected) { next = `Rejected${c.RejectionNote ? `: ${c.RejectionNote}` : ""}. Correct it, then send it again.`; if (editable) action = { label: "Correct and Send Again", run: () => setEdit({ thenSubmit: true }) }; }
  else if (withdrawn) next = `Withdrawn${c.RejectionNote ? `: ${c.RejectionNote}` : ""}. The booking stays active; a new request can be raised.`;
  else if (approved && c.RefundId != null) { next = `Approved: refund ${c.RefundNo} is ${c.RefundStatus}.`; action = { label: "Open Refund", run: openRefund }; }
  else if (approved) { next = `Approved: ${money(left ?? c.AmountPaidTillDate)} is held as credit. Refund it or use it for a new booking in Refunds.`; action = { label: "Open Refunds", run: () => nav.navigate("CrmRegister", { register: "refunds" }) }; }

  return (
    <ScrollView ref={jump.ref} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
      <Section title={c.CancellationNo} right={<Pill label={cancellationStatus(c.Status)} tone={approved ? b.success : dropped ? b.danger : b.warning} />}>
        <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{c.ApplicantName}</Text>
        <Muted>{joinDot(c.BookingNo, c.ProjectName, c.UnitNo)}</Muted>
        <StepLine steps={steps} caption={at < 0 ? "Complete" : `Step ${at + 1} of 4: ${names[at]}`} />
        <View style={{ marginTop: 10 }}>
          <Kv label="Paid till date" value={money(c.AmountPaidTillDate)} strong />
          <Kv label={`Deduction (${pct}%)`} value={`${money(charge)}\nonly if refunded`} />
          <Kv label="Refund if taken" value={money(net)} />
          <Kv label="Held credit" value={held ? `${money(c.HeldAmount)}\n${money(left)} left` : "—\nNot parked yet"} />
          <Kv label="Refund" value={[c.RefundNo || "—", c.RefundId != null && (settled ? "Settled" : c.RefundStatus)].filter(Boolean).join("\n")} tone={c.IsRefundOverdue ? b.danger : undefined} />
        </View>
        <View style={{ gap: 8, marginTop: 8 }}>
          <Key outline label="Open Booking" onPress={() => nav.navigate("CrmBooking", { bookingId: Number(c.BookingId), title: c.BookingNo })} />
          {editable ? <Key outline label="Edit Details" onPress={() => setEdit({ thenSubmit: false })} /> : null}
          {editable ? <Key outline tone={b.danger} label="Withdraw" onPress={() => setWhy("")} /> : null}
        </View>
      </Section>

      <Section title={withdrawn || settled ? "Finished" : "Next"}>
        <Text style={{ fontSize: 13.5, lineHeight: 20, fontFamily: fonts.body.regular, color: b.textPrimary, marginBottom: 8 }}>{next}</Text>
        {action ? <Key label={action.label} onPress={action.run} /> : null}
      </Section>

      <View {...jump.at("approval")}>
        <Section title="Approval history">
          {pending || (rejected && canEdit) ? <View style={{ marginBottom: 10 }}><ApprovalKeys status={c.Status} base={`${API}/${id}`} module="crm-cancellations" recordId={id} submitOnly={rejected} onDone={reload} /></View> : null}
          <ApprovalTrail table="CrmCancellation" recordId={id} refreshKey={`${c.Status}|${c.UpdatedAt}`} empty={pending ? "Waiting in the Approval Inbox. No level has acted yet." : "No approval steps recorded."} />
        </Section>
      </View>

      <Section title="Money">
        <Kv label="Paid till date" value={money(c.AmountPaidTillDate)} strong />
        <Kv label="Booking value" value={money(c.TotalValue)} />
        <Kv label={`Deduction (${pct}%)`} value={`${money(charge)} · only if refunded`} />
        <Kv label="Refund if taken" value={money(net)} strong />
        <Kv label="Held credit" value={held ? money(c.HeldAmount) : "Not parked yet"} />
        <Kv label="Held credit left" value={held ? joinDot(money(left), Number(c.HeldApplied) > 0 && `${money(c.HeldApplied)} used`) : "—"} />
      </Section>

      <Section title="Refund">
        {c.RefundId == null ? <Muted>{approved ? "No refund made yet. The credit can still be used for a new booking." : "A refund is made once the cancellation is approved."}</Muted> : (
          <>
            <Kv label="Refund" value={c.RefundNo} />
            <Kv label="Status" value={settled ? "Settled" : c.RefundStatus} />
            <Kv label="Net amount" value={money(c.RefundNetAmount)} />
            <Kv label="Due" tone={c.IsRefundOverdue ? b.danger : undefined} value={c.RefundDueDate ? joinDot(fmtDate(c.RefundDueDate), c.RefundDaysRemaining != null && (c.IsRefundOverdue ? `${Math.abs(c.RefundDaysRemaining)} days overdue` : `${c.RefundDaysRemaining} days left`)) : "—"} />
            <View style={{ marginTop: 8 }}><Key outline label="Open Refund" onPress={openRefund} /></View>
          </>
        )}
      </Section>

      <Section title="Details">
        <Kv label="Reason" value={c.Reason || "—"} />
        {rejected && c.RejectionNote ? <Kv label="Rejection reason" value={c.RejectionNote} /> : null}
        {c.Notes ? <Kv label="Notes" value={c.Notes} /> : null}
        <Kv label="Customer" value={c.ApplicantName} />
        <Kv label="Mobile" value={c.Mobile} />
        <Kv label="Booking" value={c.BookingNo} />
        <Kv label="Requested by" value={c.RequestedByName} />
        <Kv label={approved ? "Approved by" : "Approver"} value={c.ApprovedByName ? joinDot(c.ApprovedByName, c.ApprovedAt && fmtDate(c.ApprovedAt)) : "—"} />
        <Kv label="Last updated" value={fmtDateTime(c.UpdatedAt)} />
      </Section>
      <Muted>On approval the whole paid amount is held as credit. The deduction is taken only if the customer takes a refund; a re-booking uses all of it.</Muted>

      {edit ? <EditDialog c={c} thenSubmit={edit.thenSubmit} onClose={() => setEdit(null)} onDone={reload} /> : null}
      {why != null ? (
        <DialogBox title="Withdraw Cancellation Request" danger closeLabel="Keep It" label="Withdraw Request" busy={busy} busyLabel="Withdrawing…" disabled={!why.trim()} onClose={() => setWhy(null)}
          note={`${joinDot(c.CancellationNo, c.ApplicantName, c.BookingNo)}\nThe request stays on record as Withdrawn and can't be sent or approved again. The booking stays active.`}
          onOk={() => void run(() => crmSend(`${API}/${id}/withdraw`, "PUT", { reason: why.trim() }), "Withdrawn")}>
          <RemarksField label="Why it is withdrawn" required value={why} onChangeText={setWhy} />
        </DialogBox>
      ) : null}
    </ScrollView>
  );
}
