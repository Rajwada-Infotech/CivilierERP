// One booking amendment, the web's review dialog (src/pages/CRM/CrmBookingAmendments.tsx): the proposed change, the
// reason and the decision; Approve & apply or Reject for its approvers, Withdraw for editors and whoever asked.
// PUT /api/crm/booking-amendments/:id/approve | reject | withdraw { Notes }.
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
import { DialogBox, KeyLine as Key, fmtDateTime, useCanAct, useRun } from "./CrmForms";
import { amendChange, amendProposed } from "./crmRegisters";
import { Kv, Muted, Pill, Section, joinDot } from "./ui";

const API = "/api/crm/booking-amendments";
type Act = "approve" | "reject" | "withdraw";
const WORDS: Record<Act, { title: string; label: string; done: string }> = {
  approve: { title: "Approve Amendment", label: "Approve and apply", done: "Amendment approved and applied" },
  reject: { title: "Reject Amendment", label: "Reject", done: "Amendment rejected" },
  withdraw: { title: "Withdraw Amendment", label: "Withdraw request", done: "Amendment request withdrawn" },
};

export default function CrmBookingAmendmentScreen() {
  const b = useBrand();
  const qc = useQueryClient();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { amendmentId: id, amendment } = useRoute<RouteProp<MainStackParamList, "CrmBookingAmendment">>().params;
  const { canDoAction, currentUser } = useAuth();
  const q = useQuery<Row>({ queryKey: ["crm-booking-amendment", id], queryFn: () => crmGet<Row>(`${API}/${id}`) });
  const isApprover = useCanAct("crm-booking-amendment");
  const [act, setAct] = useState<Act | null>(null);
  const [notes, setNotes] = useState("");
  const { busy, run } = useRun(() => { setAct(null); ["crm", "crm-booking-amendment", "crm-booking"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] })); });
  const r = q.data ?? amendment;
  if (!r) return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
      {q.isLoading ? <ActivityIndicator color={b.accent} /> : <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>{(q.error as Error)?.message || "Couldn't load amendment"}</Text>}
    </View>
  );
  const pending = r.Status === "Pending";
  const canWithdraw = pending && (canDoAction("crm-bookings", "edit") || (r.RequestedBy != null && Number(r.RequestedBy) === Number(currentUser?.id)));
  const open = (a: Act) => { setNotes(""); setAct(a); };
  const entries = amendProposed(r), w = act ? WORDS[act] : null;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
      <Section title="Amendment Request" right={<Pill label={r.Status} tone={pending ? b.warning : r.Status === "Approved" ? b.success : b.danger} />}>
        <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary, marginBottom: 8 }}>{joinDot(r.BookingNo, amendChange(r))}</Text>
        <Kv label="Customer" value={r.ApplicantName} />
        <Kv label="Project / Unit" value={joinDot(r.ProjectName, r.UnitNo) || "—"} />
        <Kv label="Requested" value={`${r.RequestedByName || "—"}\n${fmtDateTime(r.RequestedAt)}`} />
        <View style={{ gap: 8, marginTop: 8 }}>
          {pending && isApprover ? <><Key label="Approve & apply" onPress={() => open("approve")} /><Key outline tone={b.danger} label="Reject" onPress={() => open("reject")} /></> : null}
          {canWithdraw ? <Key outline tone={b.danger} label="Withdraw" onPress={() => open("withdraw")} /> : null}
          <Key outline label="Open Booking" onPress={() => nav.navigate("CrmBooking", { bookingId: Number(r.BookingId), title: r.BookingNo })} />
        </View>
      </Section>
      <Section title="Proposed Change">
        {entries.length ? entries.map(([l, v]) => <Kv key={l} label={l} value={v} />) : <Muted>No extra field details recorded.</Muted>}
        {r.Reason ? <Kv label="Reason" value={r.Reason} /> : null}
      </Section>
      {!pending && (r.ReviewedByName || r.ReviewNotes) ? (
        <Section title="Decision">
          {r.ReviewedByName ? <Kv label="Reviewed by" value={`${r.ReviewedByName}\n${fmtDateTime(r.ReviewedAt)}`} /> : null}
          {r.ReviewNotes ? <Muted>{`"${r.ReviewNotes}"`}</Muted> : null}
        </Section>
      ) : null}
      {act && w ? (
        <DialogBox title={w.title} closeLabel="Close" label={w.label} danger={act !== "approve"} busy={busy} busyLabel="Working…" disabled={act === "reject" && !notes.trim()} onClose={() => setAct(null)}
          note={`${joinDot(r.BookingNo, amendChange(r))}${act === "approve" ? "\nApproving applies the change immediately and recalculates open booking payment milestones." : ""}`}
          onOk={() => void run(() => crmSend(`${API}/${id}/${act}`, "PUT", { Notes: notes.trim() || null }), w.done)}>
          <RemarksField label={act === "withdraw" ? "Withdrawal reason (optional)" : `Review notes ${act === "reject" ? "(required)" : "(optional)"}`} value={notes}
            placeholder={act === "withdraw" ? "Why is this request being withdrawn?" : "Notes for this decision"} onChangeText={setNotes} />
        </DialogBox>
      ) : null}
    </ScrollView>
  );
}
