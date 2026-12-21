// One unit change, the web's record (src/pages/CRM/CrmUnitChanges.tsx): the money first, its four steps and the one next
// action, then its approval, money, parking and charges, the old booking's invoices and its details. The server decides
// every rule.
import { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { RemarksField } from "@/components/form/Form";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ApprovalKeys, ApprovalTrail, DialogBox, KeyLine as Key, StepLine, useJump, useRun, type StepState } from "./CrmForms";
import { UNIT_CHANGE_STATUS } from "./crmRegisters";
import { Kv, Muted, Pill, Section, fmtDate, joinDot, money } from "./ui";

const API = "/api/crm/bookings/unit-changes";
const addOnsOf = (r: Row): Row[] => { try { return JSON.parse(r.AddOnsJson || "[]"); } catch { return []; } };
const withNote = (v: string, note: string) => `${v} · ${note}`;

export default function CrmUnitChangeScreen() {
  const b = useBrand();
  const qc = useQueryClient();
  const jump = useJump();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { changeId: id } = useRoute<RouteProp<MainStackParamList, "CrmUnitChange">>().params;
  const canEdit = useAuth().canDoAction("crm-bookings", "edit");
  const q = useQuery({ queryKey: ["crm-unit-change", id], queryFn: () => crmGet<Row>(`${API}/${id}`) });
  const [why, setWhy] = useState<string | null>(null);
  const reload = () => ["crm", "crm-unit-change", "crm-booking"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  const { busy, run } = useRun(() => { setWhy(null); reload(); });
  const r = q.data;
  if (!r) return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
      {q.isLoading ? <ActivityIndicator color={b.accent} /> : <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>{(q.error as Error)?.message || "Couldn't load this unit change."}</Text>}
    </View>
  );

  const s: string = r.Status, dropped = s === "Rejected" || s === "Withdrawn", draft = s === "Draft", failed = s === "Failed";
  const approved = ["Approved", "MovingMoney", "Failed", "Completed"].includes(s), opened = !!r.TargetBookingId;
  const names = ["Application", "Approval", "New booking", "Money moved"];
  const steps: StepState[] = [draft ? "active" : "done", approved ? "done" : dropped ? "stopped" : draft ? "off" : "active", opened ? "done" : failed ? "stopped" : approved ? "active" : "off",
    s === "Completed" ? "done" : failed && opened ? "stopped" : opened ? "active" : "off"];
  const at = steps.findIndex((x) => x === "active" || x === "stopped");
  const booking = (bid: unknown, no: unknown) => nav.navigate("CrmBooking", { bookingId: Number(bid), title: String(no || "Booking") });
  const application = () => nav.navigate("CrmApplicationForm", { applicationId: Number(r.TargetApplicationId) });
  const retry = () => void run(() => crmSend(`${API}/${id}/retry`, "PUT", {}), "Unit change resumed — the money transfer is running again").then((d) => { if (!d) reload(); });
  const label = UNIT_CHANGE_STATUS[s] ?? s, addOns = addOnsOf(r);

  // Where it stands, and the one action that moves it on.
  const toNew = opened ? { label: "Open New Booking", run: () => booking(r.TargetBookingId, r.TargetBookingNo) } : null;
  const again = r.canApprove ? { label: "Retry", run: retry } : null;
  let next = ""; let action: { label: string; run: () => void } | null = null;
  if (draft) { next = `Started: the buyer's application ${r.TargetApplicationNo || ""} for ${r.TargetUnitName} is being filled in. Agree the rate and set the payment plan, parking and extra charges there, then submit it for approval. The rate starts at the unit's current rate and can be changed.`; action = r.TargetApplicationId ? { label: "Continue in Application", run: application } : null; }
  else if (s === "Pending") { next = `Waiting for approval (Approval Inbox). ${r.TargetUnitName} is held for it; the booking carries on as it is until then.`; action = { label: "Go to Approval", run: () => jump.go("approval") }; }
  else if (s === "MovingMoney") {
    next = r.FundTransferDocNo ? `New booking ${r.TargetBookingNo} is open. ${money(r.MoneyStillToMove)} moves to it once Finance approves Fund Transfer ${r.FundTransferDocNo}.`
      : `New booking ${r.TargetBookingNo} is open, and ${money(r.MoneyStillToMove)} is still held without an active Fund Transfer${r.Note ? ` (${r.Note})` : ""}. Retry to raise a new transfer.`;
    action = !r.FundTransferDocNo && again ? again : toNew;
  }
  else if (failed) { next = `Approved, but it stopped part-way: ${r.Note || "see the details"}. Fix the cause, then Retry${opened ? "" : ", or Withdraw it (nothing has changed yet)"}.`; action = again; }
  else if (s === "Completed") { next = `Done: booking ${r.SourceBookingNo} is closed and the sale carries on in ${r.TargetBookingNo}, with ${money(r.CreditCarriedAmount)} moved to it.`; action = toNew; }
  else if (dropped) next = `${label}${r.Note ? `: ${r.Note}` : ""}. The booking carries on as it was; a new request can be raised.`;

  return (
    <ScrollView ref={jump.ref} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
      <Section title={`Unit change · ${r.RequestNo}`} right={<Pill label={label} tone={s === "Completed" ? b.success : dropped || failed ? b.danger : b.warning} />}>
        <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{r.CustomerName}</Text>
        <Muted>{joinDot(r.SourceProjectName, r.SourceUnitName)} → {joinDot(r.TargetProjectName, r.TargetUnitName)}</Muted>
        <StepLine steps={steps} caption={at < 0 ? "Complete" : `Step ${at + 1} of 4: ${names[at]}`} />
        <View style={{ marginTop: 10 }}>
          <Kv label="Received (moves in full)" value={r.ClearedAtRequest == null ? "—" : money(Number(r.ClearedAtRequest || 0) + Number(r.AvailableCreditAtRequest || 0))} strong />
          <Kv label="Old price" value={`${money(r.SourceGrandTotalAtRequest)}\nincl. GST`} />
          <Kv label="New price" value={`${money(r.TargetEstimateAtRequest)}\n₹${Number(r.RatePerSqFt || 0).toLocaleString("en-IN")}/sq ft · incl. GST`} />
          <Kv label="Moved" value={`${money(r.CreditCarriedAmount)}${Number(r.MoneyStillToMove) > 0.009 ? `\n${money(r.MoneyStillToMove)} to move` : ""}`} />
          <Kv label="With Finance" value={`${money(r.PendingFinanceAtRequest)}\nfollows when verified`} />
        </View>
        <View style={{ gap: 8, marginTop: 8 }}>
          {r.SourceBookingId ? <Key outline label="Old Booking" onPress={() => booking(r.SourceBookingId, r.SourceBookingNo)} /> : null}
          {opened ? <Key outline label="New Booking" onPress={() => booking(r.TargetBookingId, r.TargetBookingNo)} /> : null}
          {r.TargetApplicationId ? <Key outline label="Application" onPress={application} /> : null}
          {r.canApprove && (failed || s === "MovingMoney") ? <Key outline label="Retry" off={busy} onPress={retry} /> : null}
          {canEdit && (draft || s === "Pending" || (failed && !opened)) ? <Key outline tone={b.danger} label="Withdraw" onPress={() => setWhy("")} /> : null}
        </View>
      </Section>

      <Section title={s === "Completed" || dropped ? "Finished" : "Next"}>
        <Text style={{ fontSize: 13.5, lineHeight: 20, fontFamily: fonts.body.regular, color: b.textPrimary, marginBottom: 8 }}>{next || label}</Text>
        {action ? <Key label={action.label} off={busy} onPress={action.run} /> : null}
      </Section>

      <View {...jump.at("approval")}>
        <Section title="Approval history">
          {s === "Pending" ? <View style={{ marginBottom: 10 }}><ApprovalKeys status={s} base={`${API}/${id}`} module="crm-unit-change" recordId={id} onDone={reload} /></View> : null}
          <ApprovalTrail table="CrmPropertyChangeRequest" recordId={id} refreshKey={`${s}|${r.UpdatedAt}`} empty={s === "Pending" ? "Waiting in the Approval Inbox. No level has acted yet." : "No approval steps recorded."} />
        </Section>
      </View>

      <Section title="Money">
        <Kv label="Settled on milestones" value={money(r.ClearedAtRequest)} />
        <Kv label="On account" value={money(r.AvailableCreditAtRequest)} />
        <Kv label="With Finance" value={withNote(money(r.PendingFinanceAtRequest), "moves when Finance verifies it")} />
        <Kv label="Receipts not sent to Finance" value={withNote(money(r.PendingCrmReceiptAtRequest), "move to the new booking")} />
        <Kv label="Moved to the new booking" value={money(r.CreditCarriedAmount)} strong />
        <Kv label="Still to move" value={joinDot(money(r.MoneyStillToMove), r.FundTransferDocNo && `Fund Transfer ${r.FundTransferDocNo}`)} />
      </Section>

      <Section title="Parking and extra charges">
        {addOns.length ? addOns.map((a, i) => (
          <Kv key={i} label={`${a.kind === "Parking" ? "Parking" : "Extra charge"} · ${a.label}`}
            value={withNote(`${money(a.amount)} before GST`, a.change === "kept" ? "kept from the old booking" : a.change === "added" ? "added on the application" : "dropped: stays with the old booking")} />
        )) : <Muted>No parking or extra charges.</Muted>}
      </Section>

      <Section title="Invoices of the old booking">
        {r.creditNotes?.length ? (r.creditNotes as Row[]).map((n, i) => (
          <Kv key={i} label={`Invoice ${n.AgainstRef}`} value={withNote(money(n.TotalAmount), n.Status === "TimeBarred" ? `past the credit note deadline (${fmtDate(n.DeadlineDate)})` : `credit note ${n.DocNo}`)} />
        )) : r.pendingInvoices?.length ? (r.pendingInvoices as Row[]).map((n, i) => (
          <Kv key={i} label={`Invoice ${n.invoiceNo}`} value={withNote(money(n.amount), n.timeBarred ? `past the credit note deadline (${n.deadline})` : "credit note on approval")} />
        )) : <Muted>No invoices issued on the old booking.</Muted>}
      </Section>

      <Section title="Details">
        <Kv label="Reason" value={r.Reason || "—"} />
        {r.Note ? <Kv label={failed ? "Stopped at" : "Note"} value={r.Note} /> : null}
        <Kv label="Old booking" value={r.SourceBookingNo || "—"} />
        <Kv label="New booking" value={r.TargetBookingNo || "Opens on approval"} />
        <Kv label="New unit" value={joinDot(r.TargetProjectName, r.TargetUnitName) || "—"} />
        <Kv label="Payment plan" value={r.PaymentPlanName || "—"} />
        <Kv label="Raised by" value={joinDot(r.CreatedByName, fmtDate(r.CreatedAt))} />
        <Kv label="Approved by" value={r.ApprovedByName ? joinDot(r.ApprovedByName, fmtDate(r.ApprovedAt)) : "—"} />
      </Section>
      <Muted>No charge is taken on a unit change: every rupee received moves to the new booking. If the new unit costs less, the extra stays on account there as the buyer's credit.</Muted>

      {why != null ? (
        <DialogBox title="Withdraw Unit Change" danger closeLabel="Keep It" label="Withdraw Request" busy={busy} busyLabel="Withdrawing…" disabled={!why.trim()} onClose={() => setWhy(null)}
          note={`${joinDot(r.RequestNo, r.CustomerName)}\nThe request stays on record as Withdrawn. The new unit's hold is released and the booking carries on as it was.`}
          onOk={() => void run(() => crmSend(`${API}/${id}/withdraw`, "PUT", { reason: why.trim() }), "Withdrawn")}>
          <RemarksField label="Why it is withdrawn" required value={why} onChangeText={setWhy} />
        </DialogBox>
      ) : null}
    </ScrollView>
  );
}
