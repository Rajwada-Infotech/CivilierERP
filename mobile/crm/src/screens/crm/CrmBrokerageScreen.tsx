// One brokerage record, the web's dialog (src/pages/CRM/CrmBrokerage.tsx): broker, tranche and rate, gross less TDS, and
// where its Finance payment stands; customise it before approval, approve it, or retry a failed hand-off. Opened without
// an id it is the web's Add Broker to Booking.
import { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { FormScaffold, FormSection, NumberField, RemarksField, TextField } from "@/components/form/Form";
import { OptionPickerModal, PickerRow } from "@/components/OptionPicker";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { Chips, KeyLine as Key, useCanAct, useRun } from "./CrmForms";
import { brokerageHandoffFailed, brokerageState, trancheText } from "./crmRegisters";
import { Kv, Muted, Pill, Section, fmtDate, joinDot, money, panDisplay } from "./ui";

const API = "/api/crm/brokerage";
const rateText = (r: Row) => (r.RateType === "Percentage" ? `${r.RateValue}%` : money(r.RateValue));
const rowsOf = (d: unknown) => (Array.isArray(d) ? (d as Row[]) : []);
type Nav = NativeStackNavigationProp<MainStackParamList>;

/** Add a broker to a booking, or customise a pending record. */
function BrokerageForm({ editing, approver, onClose, onDone }: { editing?: Row; approver?: boolean; onClose: () => void; onDone: (d: Row) => void }) {
  const [f, setF] = useState({
    BookingId: String(editing?.BookingId || ""), BrokerId: String(editing?.BrokerId || ""), BrokerFirm: String(editing?.BrokerFirm || ""), RateType: String(editing?.RateType || "Percentage"),
    RateValue: String(editing?.RateValue ?? ""), ComputedAmount: String(editing?.ComputedAmount ?? ""), TDSId: String(editing?.TDSId ?? ""), Notes: String(editing?.Notes || ""),
  });
  const [pick, setPick] = useState<null | "booking" | "broker" | "tds">(null);
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const bookingsQ = useQuery({ queryKey: ["crm-brokerage-bookings"], enabled: !editing, staleTime: 5 * 60_000, queryFn: () => crmGet("/api/crm/bookings").then(rowsOf).catch(() => [] as Row[]) });
  const brokersQ = useQuery({ queryKey: ["broker-master"], staleTime: 5 * 60_000, queryFn: () => crmGet("/api/account-head?type=BR").then(rowsOf).catch(() => [] as Row[]) });
  const tdsQ = useQuery({ queryKey: ["tds"], staleTime: 5 * 60_000, queryFn: () => crmGet("/api/tds-master").then(rowsOf).catch(() => [] as Row[]) });
  const booking = (bookingsQ.data ?? []).find((x) => String(x.Id) === f.BookingId);
  const broker = (brokersQ.data ?? []).find((x) => String(x.LHeadId) === f.BrokerId);
  const tds = (tdsQ.data ?? []).find((x) => String(x.TDSId) === f.TDSId);
  const tdsAllowed = broker?.IsTdsApplicable !== false;
  const { busy, run } = useRun(() => {});
  const bookingLabel = (x: Row) => `${x.BookingNo} — ${x.ApplicantName} (${money(x.TotalValue)})`;
  const brokerLabel = (x: Row) => `${x.LHeadName}${x.LHeadPhone ? ` — ${x.LHeadPhone}` : ""}`;
  const tdsLabel = (x: Row) => `${x.Name} (${x.Percentage ?? 0}%)`;

  const save = () => {
    if (!editing && (!f.BookingId || !f.BrokerId || !f.RateValue)) { toast.error("Booking, broker and rate are required"); return; }
    if (editing && (!f.RateValue || !f.ComputedAmount)) { toast.error("Rate and approved amount are required"); return; }
    if (!(Number(f.RateValue) > 0)) { toast.error("Enter a rate above zero"); return; }
    const body = {
      ...f, BookingId: f.BookingId ? Number(f.BookingId) : undefined, BrokerId: f.BrokerId ? Number(f.BrokerId) : undefined, RateValue: Number(f.RateValue),
      ComputedAmount: f.ComputedAmount ? Number(f.ComputedAmount) : undefined, TDSId: f.TDSId ? Number(f.TDSId) : null,
    };
    void run(() => crmSend(editing ? `${API}/${editing.Id}` : API, editing ? "PUT" : "POST", body), editing ? "Brokerage updated" : "Brokerage recorded").then((d) => { if (d) onDone(d); });
  };
  const deal = Number(editing?.TotalValue ?? booking?.TotalValue ?? 0), rate = Number(f.RateValue || 0);
  const gross = editing ? Number(f.ComputedAmount || 0) : f.RateType === "Percentage" ? Math.round((deal * rate) / 100) : rate;
  const pct = tdsAllowed && tds ? Number(tds.Percentage || 0) : 0, tdsAmt = Math.round((gross * pct) / 100);
  const lists = {
    booking: { title: "Booking", loading: bookingsQ.isLoading, now: f.BookingId, options: (bookingsQ.data ?? []).map((x) => ({ key: String(x.Id), label: bookingLabel(x) })), choose: set("BookingId") },
    broker: { title: "Broker", loading: brokersQ.isLoading, now: f.BrokerId, options: (brokersQ.data ?? []).map((x) => ({ key: String(x.LHeadId), label: brokerLabel(x) })),
      choose: (k: string) => setF((x) => ({ ...x, BrokerId: k, TDSId: (brokersQ.data ?? []).find((y) => String(y.LHeadId) === k)?.IsTdsApplicable ? x.TDSId : "" })) },
    tds: { title: "TDS (s.194H)", loading: tdsQ.isLoading, now: f.TDSId, options: [{ key: "", label: "None / nil certificate" }, ...(tdsQ.data ?? []).filter((x) => x.Status).map((x) => ({ key: String(x.TDSId), label: tdsLabel(x) }))], choose: set("TDSId") },
  };
  const list = pick ? lists[pick] : null;
  return (
    <FormScaffold onSubmit={save} submitLabel={editing ? "Save changes" : "Add"} submitting={busy} onCancel={onClose}>
      <FormSection title={editing ? "Customise Brokerage" : "Add Broker to Booking"}>
        {editing ? <View style={{ marginBottom: 14 }}><Muted>{joinDot(editing.BookingNo, editing.BrokerName, trancheText(editing))}</Muted></View> : (
          <>
            <PickerRow label="Booking" required value={booking ? bookingLabel(booking) : ""} placeholder={bookingsQ.isLoading ? "Loading…" : "Select booking"} onPress={() => setPick("booking")} />
            <PickerRow label="Broker (from Broker Master)" required value={broker ? brokerLabel(broker) : ""} placeholder={brokersQ.isLoading ? "Loading…" : "Select broker"} onPress={() => setPick("broker")} />
            {!brokersQ.isLoading && !brokersQ.data?.length ? <View style={{ marginBottom: 14 }}><Muted>No brokers yet — add one in Broker Master first.</Muted></View> : null}
          </>
        )}
        {broker ? (
          <View style={{ marginBottom: 14 }}>
            {broker.LHeadPhone ? <Kv label="Phone" value={broker.LHeadPhone} /> : null}
            {broker.LHeadPan ? <Kv label="PAN" value={panDisplay(broker.LHeadPan)} /> : null}
            {broker.LHeadRera ? <Kv label="RERA" value={broker.LHeadRera} /> : null}
            {broker.LHeadPaymentTerms ? <Kv label="Terms" value={broker.LHeadPaymentTerms} /> : null}
            <Kv label="TDS" value={tdsAllowed ? "Applicable (s.194H)" : "Not applicable"} />
          </View>
        ) : null}
        <TextField label="Firm (this deal)" value={f.BrokerFirm} onChangeText={set("BrokerFirm")} />
        <Chips label="Rate type" options={["Percentage", "Amount"]} value={f.RateType} onChange={set("RateType")} labelOf={(v) => (v === "Amount" ? "Fixed amount" : "Percentage")} />
        <NumberField label={`Rate (${f.RateType === "Percentage" ? "%" : "₹"})`} required value={f.RateValue} onChangeText={set("RateValue")} />
        <PickerRow label="TDS (s.194H)" disabled={!tdsAllowed} value={tds ? tdsLabel(tds) : "None / nil certificate"} onPress={() => setPick("tds")} />
        {editing ? <NumberField label="Approved amount" required value={f.ComputedAmount} onChangeText={set("ComputedAmount")} /> : null}
        <RemarksField label="Notes" value={f.Notes} onChangeText={set("Notes")} />
        {gross > 0 ? (
          <>
            <Kv label="Gross brokerage" value={money(gross)} />
            <Kv label={`TDS${pct > 0 ? ` (${pct}%)` : ""}`} value={tdsAmt > 0 ? `− ${money(tdsAmt)}` : "Nil"} />
            <Kv label="Net payable" value={money(Math.max(0, gross - tdsAmt))} strong />
          </>
        ) : null}
        {editing && approver ? (
          <View style={{ marginTop: 12 }}>
            <Key label="Approve & send to Finance" off={busy} onPress={() => void run(() => crmSend(`${API}/${editing.Id}/approve`, "PUT"), (d) => d.financeHandoffError || "Brokerage approved and sent to Finance").then((d) => { if (d) onDone(d); })} />
          </View>
        ) : null}
      </FormSection>
      {list ? <OptionPickerModal visible title={list.title} searchable loading={list.loading} options={list.options} selectedKey={list.now} onSelect={(k) => { list.choose(k); setPick(null); }} onClose={() => setPick(null)} /> : null}
    </FormScaffold>
  );
}

function Record({ id }: { id: number }) {
  const b = useBrand();
  const qc = useQueryClient();
  const nav = useNavigation<Nav>();
  const canEdit = useAuth().canDoAction("crm-brokerage", "edit");
  const isApprover = useCanAct("crm-brokerage");
  const q = useQuery({ queryKey: ["crm-brokerage", id], queryFn: () => crmGet<{ brokerage: Row; payments: Row[] }>(`${API}/${id}`) });
  const [editing, setEditing] = useState(false);
  const reload = () => ["crm", "crm-brokerage"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  const { busy, run } = useRun(reload);
  const r = q.data?.brokerage;
  if (!r) return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
      {q.isLoading ? <ActivityIndicator color={b.accent} /> : <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>{(q.error as Error)?.message || "Brokerage record not found"}</Text>}
    </View>
  );
  const open = !r.IsLocked && r.Status === "Pending", failed = brokerageHandoffFailed(r);
  if (editing) return <BrokerageForm editing={r} approver={open && isApprover} onClose={() => setEditing(false)} onDone={() => { setEditing(false); reload(); }} />;
  const gross = Number(r.ComputedAmount || 0), tds = Number(r.TDSAmount || 0);
  const state = brokerageState(r), payments = q.data?.payments ?? [];
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
      <Section title={r.BookingNo} right={<Pill label={state} tone={r.IsLocked ? b.textFaint : r.Status === "Paid" ? b.success : r.Status === "Rejected" ? b.danger : b.warning} />}>
        <Muted>{joinDot(r.ProjectName, r.UnitNo, r.ApplicantName)}</Muted>
        <View style={{ marginTop: 8 }}>
          <Kv label="Broker" value={[r.BrokerName, r.BrokerFirm, r.BrokerMasterPhone].filter(Boolean).join("\n")} />
          <Kv label="Rate · Tranche" value={`${rateText(r)}${r.TotalValue ? ` on ${money(r.TotalValue)}` : ""}\n${trancheText(r)}`} />
          <Kv label="Gross brokerage" value={money(gross)} />
          <Kv label={`TDS (s.194H)${r.TDSPercentage ? ` · ${r.TDSPercentage}%` : ""}`} value={tds > 0 ? `− ${money(tds)}` : "Nil"} />
          <Kv label="Net Payable" value={money(r.NetPayable ?? gross)} strong />
          {r.Notes ? <Kv label="Notes" value={r.Notes} /> : null}
        </View>
        <View style={{ gap: 8, marginTop: 10 }}>
          {open && isApprover ? <Key label="Approve & send to Finance" off={busy} onPress={() => void run(() => crmSend(`${API}/${id}/approve`, "PUT"), (d) => d.financeHandoffError || "Brokerage approved and sent to Finance")} /> : null}
          {open && canEdit ? <Key outline label="Customise amount" onPress={() => setEditing(true)} /> : null}
          <Key outline label="Open Booking" onPress={() => nav.navigate("CrmBooking", { bookingId: Number(r.BookingId), title: r.BookingNo || "Booking" })} />
        </View>
      </Section>
      <Section title="Finance Handoff & Payout">
        <Text style={{ fontSize: 13.5, lineHeight: 20, fontFamily: fonts.body.regular, color: failed ? b.danger : b.textPrimary }}>
          {r.IsLocked ? "Locked until agreement is executed" : r.Status === "Pending" ? "Awaiting approval on this page" : failed ? "Approved, but Finance payment creation failed"
            : r.Status === "Paid" ? `Paid${Number(r.TotalPaid) > 0 ? ` (${money(r.TotalPaid)})` : ""}` : "Sent to Finance for payment"}
        </Text>
        {r.FinancePaymentId != null ? <Kv label="Finance payment" value={joinDot(r.FinancePaymentDocNo || `#${r.FinancePaymentId}`, r.FinancePaymentStatus)} /> : null}
        {payments.map((p, i) => <Kv key={i} label={fmtDate(p.PaidDate)} value={joinDot(money(p.Amount), p.Notes)} />)}
        {failed && canEdit ? <View style={{ marginTop: 8 }}><Key outline tone={b.danger} label="Retry" off={busy} onPress={() => void run(() => crmSend(`${API}/${id}/retry-finance-handoff`, "PUT"), (d) => `Sent to Finance${d.financePayment?.DocNo ? ` — ${d.financePayment.DocNo}` : ""}`)} /></View> : null}
      </Section>
    </ScrollView>
  );
}

export default function CrmBrokerageScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmBrokerage">>();
  if (params?.brokerageId) return <Record id={params.brokerageId} />;
  return <BrokerageForm onClose={() => nav.goBack()} onDone={() => { void qc.invalidateQueries({ queryKey: ["crm"] }); nav.goBack(); }} />;
}
