// One booking's home loan, the web's Home Loan Details (src/pages/CRM/CrmLoanTracking.tsx): its steps, what was
// sanctioned against the receipts that came as home loan, the bank and its RM. PUT /api/crm/bookings/:id/loan.
import { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { DateField } from "@/components/form/DateField";
import { FormScaffold, FormSection, NumberField, RemarksField, TextField } from "@/components/form/Form";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { Chips, KeyLine as Key, StepLine, useRun, type StepState } from "./CrmForms";
import { loanStatus } from "./crmRegisters";
import { Kv, Muted, Pill, Section, fmtDate, joinDot, money } from "./ui";

const STATUSES = ["NotApplied", "Applied", "Sanctioned", "Disbursed", "Rejected"];
const FIELDS = ["BankName", "BranchName", "LoanAmount", "SanctionDate", "LoanAccountNo", "RmName", "RmContact", "Notes"] as const;
type Form = Record<(typeof FIELDS)[number] | "SanctionStatus", string>;
const formOf = (r: Row) => ({
  SanctionStatus: r.SanctionStatus || "NotApplied",
  ...Object.fromEntries(FIELDS.map((k) => [k, k === "SanctionDate" ? (r[k] ? String(r[k]).slice(0, 10) : "") : String(r[k] ?? "")])),
}) as Form;
const ORDER = STATUSES.slice(0, 4);
const loanSteps = (s: string): StepState[] => {
  if (s === "Rejected") return ["done", "done", "stopped", "off"];
  const at = ORDER.indexOf(s);
  return ORDER.map((step, i) => (at > i || (step === "Disbursed" && at === i) ? "done" : at === i ? "active" : "off"));
};

function LoanForm({ r, onClose, onSaved }: { r: Row; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Form>(() => formOf(r));
  const { busy, run } = useRun(onSaved);
  const prefQ = useQuery({ queryKey: ["crm-bank-preferences", r.BookingId], queryFn: () => crmGet<Row[]>(`/api/crm/welcome-calls/${r.BookingId}/bank-preferences`).then((d) => (Array.isArray(d) ? d : [])).catch(() => [] as Row[]) });
  const set = (k: keyof Form) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const setStatus = (v: string) => {
    if (v === "NotApplied" && (Number(r.DisbursedAmount) > 0 || r.SanctionStatus === "Disbursed")) { toast.error("A disbursed loan can't go back to Not Applied"); return; }
    set("SanctionStatus")(v);
  };
  const save = () => {
    if (["Sanctioned", "Disbursed"].includes(f.SanctionStatus) && !(Number(f.LoanAmount) > 0)) { toast.error("Enter the sanctioned amount"); return; }
    if (["Applied", "Sanctioned", "Disbursed"].includes(f.SanctionStatus) && !f.BankName.trim()) { toast.error("Enter the bank"); return; }
    void run(() => crmSend(`/api/crm/bookings/${r.BookingId}/loan`, "PUT", f), "Loan details saved");
  };
  return (
    <FormScaffold onSubmit={save} submitLabel={r.LoanId != null ? "Update" : "Save"} submitting={busy} onCancel={onClose}>
      <FormSection title="Home Loan Details">
        <View style={{ marginBottom: 14 }}><Muted>{joinDot(r.BookingNo, r.ProjectName, r.UnitNo)}</Muted></View>
        {prefQ.data?.length ? (
          <View style={{ marginBottom: 14, gap: 8 }}>
            <Muted>Bank preferences from welcome call</Muted>
            {prefQ.data.map((p) => <Key key={p.Id} outline label={joinDot(p.BankName, p.Remarks)} onPress={() => set("BankName")(p.BankName)} />)}
          </View>
        ) : null}
        <Chips label="Sanction status" options={STATUSES} value={f.SanctionStatus} onChange={setStatus} labelOf={loanStatus} />
        <TextField label="Bank" value={f.BankName} onChangeText={set("BankName")} />
        <TextField label="Branch" value={f.BranchName} onChangeText={set("BranchName")} />
        <NumberField label="Sanctioned amount (₹)" value={f.LoanAmount} onChangeText={set("LoanAmount")} />
        <DateField label="Sanction date" value={f.SanctionDate} onChange={set("SanctionDate")} />
        <TextField label="Loan account no." value={f.LoanAccountNo} onChangeText={set("LoanAccountNo")} />
        <TextField label="Bank RM" value={f.RmName} onChangeText={set("RmName")} />
        <TextField label="RM contact" value={f.RmContact} onChangeText={set("RmContact")} />
        <RemarksField label="Notes" value={f.Notes} onChangeText={set("Notes")} />
      </FormSection>
    </FormScaffold>
  );
}

export default function CrmLoanTrackingScreen() {
  const b = useBrand();
  const qc = useQueryClient();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { bookingId } = useRoute<RouteProp<MainStackParamList, "CrmLoanTracking">>().params;
  const canEdit = useAuth().canDoAction("crm-loan-details", "edit");
  const q = useQuery({ queryKey: ["crm-booking-loan", bookingId], queryFn: () => crmGet<Row[]>("/api/crm/loan-summary").then((d) => (Array.isArray(d) ? d : []).find((x) => Number(x.BookingId) === Number(bookingId)) ?? null) });
  const [editing, setEditing] = useState(false);
  const r = q.data;
  if (!r) return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
      {q.isLoading ? <ActivityIndicator color={b.accent} /> : <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>{(q.error as Error)?.message || "No home loan record for this booking."}</Text>}
    </View>
  );
  if (editing) return <LoanForm r={r} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); ["crm", "crm-booking-loan", "crm-booking"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] })); }} />;
  const s: string = r.SanctionStatus || "NotApplied", at = ORDER.indexOf(s);
  const mismatch = r.LoanId != null && s === "Disbursed" && Number(r.LoanAmount) > 0 && Math.abs(Number(r.DisbursedAmount || 0) - Number(r.LoanAmount)) > 1;
  const amt = (v: unknown) => (Number(v) ? money(v) : "—");
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
      <Section title="Home Loan Details" right={<Pill label={loanStatus(s)} tone={s === "Disbursed" ? b.success : s === "Rejected" ? b.danger : b.warning} />}>
        <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{r.ApplicantName}</Text>
        <Muted>{joinDot(r.BookingNo, r.ProjectName, r.UnitNo, r.Mobile)}</Muted>
        <StepLine steps={loanSteps(s)} caption={at < 0 ? loanStatus(s) : `Step ${at + 1} of 4: ${loanStatus(s)}`} />
        <View style={{ marginTop: 10 }}>
          <Kv label="Booking value" value={amt(r.TotalValue)} />
          <Kv label="Sanctioned" value={amt(r.LoanAmount)} strong />
          <Kv label="Disbursed (receipts)" value={amt(r.DisbursedAmount)} tone={mismatch ? b.danger : undefined} />
        </View>
        {mismatch ? <Text style={{ fontSize: 13, color: b.danger, fontFamily: fonts.body.medium, marginTop: 6 }}>Sanctioned and disbursed amounts don't match — check with Accounts.</Text> : null}
        <View style={{ gap: 8, marginTop: 10 }}>
          {canEdit ? <Key label={r.LoanId != null ? "Edit Loan" : "Record Loan"} onPress={() => setEditing(true)} /> : <Muted>Viewing only.</Muted>}
          <Key outline label="Booking" onPress={() => nav.navigate("CrmBooking", { bookingId: Number(r.BookingId), title: r.BookingNo || "Booking" })} />
        </View>
      </Section>
      <Section title="Bank & Sanction">
        <Kv label="Bank" value={r.BankName || "—"} />
        <Kv label="Branch" value={r.BranchName || "—"} />
        <Kv label="Sanction date" value={r.SanctionDate ? fmtDate(r.SanctionDate) : "—"} />
        <Kv label="Loan account no." value={r.LoanAccountNo || "—"} />
      </Section>
      <Section title="Bank RM & Notes">
        <Kv label="Bank RM" value={r.RmName || "—"} />
        <Kv label="RM contact" value={r.RmContact || "—"} />
        <Kv label="Notes" value={r.Notes || "—"} />
      </Section>
      {r.LoanCreatedAt ? <Muted>{joinDot(`Added ${fmtDate(r.LoanCreatedAt)}`, r.LoanUpdatedAt && `Updated ${fmtDate(r.LoanUpdatedAt)}`)}</Muted> : null}
    </ScrollView>
  );
}
