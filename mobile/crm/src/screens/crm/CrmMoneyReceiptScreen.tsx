// Money receipt detail. A receipt needs no CRM approval: it goes to Finance, whose approval is the only one. The web's
// keys (CrmMoneyReceipts.tsx, shared with the list through crmRegisters.ts): PDF, Bounce while it is not with Finance
// yet, Put back once the payment came good.
// Endpoints: GET /api/crm/money-receipts/:id, PUT /:id/bounce { reason }, PUT /:id/resubmit, GET /:id/pdf
import { useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { useRoute, useNavigation, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { useAuth } from "@/auth/AuthContext";
import { toast } from "@/components/Toast";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ActionSheet } from "./CrmRegisterScreen";
import { receiptState, registerByKey, type ActionDialog, type CardAction } from "./crmRegisters";
import { ActionKey, Kv, Pill, Section, fmtDate, joinDot, money, words } from "./ui";
import { openDocument } from "@/utils/documents";

export default function CrmMoneyReceiptScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmMoneyReceipt">>();
  const { receiptId } = params;
  const b = useBrand();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canAccessPage, canDoAction } = useAuth();
  const qc = useQueryClient();

  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<ActionDialog | null>(null);

  const q = useQuery<Row>({
    queryKey: ["crm-money-receipt", receiptId],
    queryFn: () => crmGet(`/api/crm/money-receipts/${receiptId}`),
  });

  const changed = () => { void q.refetch(); qc.invalidateQueries({ queryKey: ["crm"] }); };
  const act = async (a: CardAction, r: Row) => {
    if (a.dialog) { setDialog(a.dialog(r)); return; }
    const c = a.call?.(r);
    if (!c || busy) return;
    setBusy(true);
    try { const d = await crmSend(c.path, c.method); toast.success(c.done(d)); changed(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  if (q.isLoading) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: b.surface }}>
        <ActivityIndicator color={b.accent} />
      </View>
    );
  }
  if (q.error || !q.data) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: b.surface, padding: 24 }}>
        <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>
          {q.error ? (q.error as Error).message : "Not found"}
        </Text>
      </View>
    );
  }

  const r = q.data;
  const hasInstrument = r.ChequeNo || r.ChequeDate || r.TransactionRef;
  const hasTax = Number(r.GSTAmount) > 0;
  const state = receiptState(r);
  const keys = (registerByKey("money-receipts")!.cardAction as CardAction[]).filter((a) => a.pages.some((p) => canDoAction(p, a.right)) && (!a.when || a.when(r)));

  return (
    <>
      <ScrollView style={{ flex: 1, backgroundColor: b.surface }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 56 }}>

        {/* Identity */}
        <Section title="Receipt">
          <Kv label="Receipt no." value={r.ReceiptNo as string} />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 }}>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textFaint }}>Status</Text>
            <Pill label={state} tone={state === "Bounced" ? b.danger : state === "Approved by Finance" ? b.success : b.warning} />
          </View>
          <Kv label="Received" value={fmtDate(r.ReceivedDate)} />
          <Kv label="Booking" value={joinDot(r.BookingNo, r.UnitNo, r.ProjectName)} />
          {r.BookingId && (canAccessPage("crm-bookings") || canAccessPage("crm-payments")) ? (
            <View style={{ flexDirection: "row", marginBottom: 4 }}>
              <ActionKey outline label="Open booking" onPress={() => nav.navigate("CrmBooking", { bookingId: Number(r.BookingId), title: r.BookingNo as string || "Booking" })} />
            </View>
          ) : null}
          <Kv label="Applicant" value={r.ApplicantName as string} />
          {r.Status === "Approved" && r.ApprovedAt ? <Kv label="Approved" value={fmtDate(r.ApprovedAt)} /> : null}
          {r.Status === "Bounced" && r.BouncedReason ? (
            <View style={{ backgroundColor: b.dangerSoft, borderRadius: 8, padding: 10, marginTop: 4 }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.danger, marginBottom: 2 }}>Bounce reason</Text>
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textPrimary }}>{r.BouncedReason as string}</Text>
            </View>
          ) : null}
        </Section>

        {keys.length ? (
          <View style={{ flexDirection: "row", gap: 8 }}>
            {keys.map((a) => <ActionKey key={a.label} outline tone={a.danger ? b.danger : undefined} label={a.label} onPress={() => void act(a, r)} />)}
          </View>
        ) : null}

        {/* Amount */}
        <Section title="Amount">
          {hasTax ? (
            <>
              <Kv label="Base amount" value={money(r.BaseAmount)} />
              <Kv label="GST" value={money(r.GSTAmount)} />
              <View style={{ height: 1, backgroundColor: b.border, marginVertical: 4 }} />
            </>
          ) : null}
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Total received</Text>
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.bold, color: b.accent }}>{money(r.Amount)}</Text>
          </View>
          <Kv label="Mode" value={words(r.PaymentMode as string)} />
        </Section>

        {/* Instrument */}
        {hasInstrument ? (
          <Section title="Instrument">
            {r.ChequeNo ? <Kv label="Cheque no." value={r.ChequeNo as string} /> : null}
            {r.ChequeDate ? <Kv label="Cheque date" value={fmtDate(r.ChequeDate)} /> : null}
            {r.TransactionRef ? <Kv label="Transaction ref" value={r.TransactionRef as string} /> : null}
          </Section>
        ) : null}

        {r.RPDocNo ? (
          <Section title="Finance">
            <Kv label="Received Payment" value={r.RPDocNo as string} />
            {r.RPStatus ? <Kv label="Status" value={words(r.RPStatus as string)} /> : null}
            {r.RPRejectionNote ? <Kv label="Sent back" value={r.RPRejectionNote as string} /> : null}
          </Section>
        ) : null}

        {/* PDF */}
        <View style={{ flexDirection: "row" }}>
          <ActionKey label="Open PDF" onPress={() => openDocument(`/api/crm/money-receipts/${receiptId}/pdf`, `${r.ReceiptNo as string}.pdf`).catch((e: Error) => toast.error(e.message || "Could not load the receipt PDF."))} />
        </View>

      </ScrollView>

      <ActionSheet d={dialog} onClose={() => setDialog(null)} onDone={changed} />
    </>
  );
}
