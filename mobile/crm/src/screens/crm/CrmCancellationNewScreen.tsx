// The web's Request Cancellation dialog (src/pages/CRM/CrmCancellations.tsx), as a page: the booking, its policy and
// charge, and the reason. POST /api/crm/cancellations; the new request then opens.
import { useEffect, useState } from "react";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { FormScaffold, FormSection, RemarksField } from "@/components/form/Form";
import { OptionPickerModal, PickerRow } from "@/components/OptionPicker";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ChargeFields, useBookingPolicy } from "./CrmCancellationScreen";
import { useRun } from "./CrmForms";
import { money } from "./ui";

const API = "/api/crm/cancellations";
const label = (x: Row) => `${x.BookingNo} — ${x.ApplicantName}${x.UnitNo ? ` (${x.UnitNo})` : ""}`;

export default function CrmCancellationNewScreen() {
  const b = useBrand();
  const qc = useQueryClient();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmCancellationNew">>();
  const [bookingId, setBookingId] = useState(params?.bookingId ? String(params.bookingId) : "");
  const [reason, setReason] = useState(""), [pct, setPct] = useState(""), [open, setOpen] = useState(false);
  const bookingsQ = useQuery({ queryKey: ["crm-cancellation-bookings"], queryFn: () => crmGet<Row[]>(`${API}/bookings`).then((d) => (Array.isArray(d) ? d : [])) });
  const policyQ = useBookingPolicy(bookingId);
  // The policy's charge is filled in when a booking is picked; staff can still override it.
  useEffect(() => { setPct(policyQ.data?.DeductionPercent != null ? String(Number(policyQ.data.DeductionPercent)) : ""); }, [policyQ.data]);
  const { busy, run } = useRun(() => ["crm", "crm-cancellation-bookings", "crm-dashboard"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] })));
  const bk = (bookingsQ.data ?? []).find((x) => String(x.Id) === bookingId);
  const submit = () => {
    if (!bookingId) { toast.error("Booking is required"); return; }
    if (!reason.trim()) { toast.error("Give the reason for the cancellation"); return; }
    const n = pct !== "" ? parseFloat(pct) : undefined;
    if (n != null && (!(n >= 0) || n > 100)) { toast.error("The charge must be between 0 and 100%"); return; }
    void run(() => crmSend(API, "POST", { BookingId: parseInt(bookingId), Reason: reason.trim(), DeductionPercent: n }), (d) => `Cancellation requested — ${money(d.refundAmt)} will be held as credit (deduction only if refunded)`)
      .then((d) => { if (d?.id) nav.replace("CrmCancellation", { cancellationId: Number(d.id), title: d.CancellationNo || "Cancellation" }); else if (d) nav.goBack(); });
  };
  return (
    <FormScaffold onSubmit={submit} submitLabel="Submit Request" submitting={busy} onCancel={() => nav.goBack()} tone={b.danger}>
      <FormSection title="Request Cancellation">
        <PickerRow label="Booking" required value={bk ? label(bk) : ""} placeholder={bookingsQ.isLoading ? "Loading…" : "Select booking"} onPress={() => setOpen(true)} />
        {bookingId ? <ChargeFields value={pct} onChange={setPct} policy={policyQ.data} loading={policyQ.isLoading} /> : null}
        <RemarksField label="Reason" required value={reason} onChangeText={setReason} />
      </FormSection>
      <OptionPickerModal visible={open} title="Booking" searchable loading={bookingsQ.isLoading} options={(bookingsQ.data ?? []).map((x) => ({ key: String(x.Id), label: label(x) }))} selectedKey={bookingId}
        onSelect={(k) => { setBookingId(k); setOpen(false); }} onClose={() => setOpen(false)} />
    </FormScaffold>
  );
}
