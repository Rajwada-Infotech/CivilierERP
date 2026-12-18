// Bill View — direct port of the web app's LedgerSheet (src/pages/
// maintenance/MaintenanceBills.tsx's BillViewModal), the standard
// housing-society ledger format: company header, Bill No/Date/Flat/Due Date
// grid, Sr/Description/Amount table, Total Payable, Amount in Words, Notes,
// signature line. Print/export stay web-only (nothing to print to on-site);
// Edit/Cancel are here, same as web, gated by usePageRights.
import { useState } from "react";
import { View, Text } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackScreenProps, NativeStackNavigationProp } from "@react-navigation/native-stack";
import { Pencil, Ban } from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { toast } from "@/components/Toast";
import { ConfirmSheet } from "@/components/ConfirmSheet";
import { RemarksField } from "@/components/form/Form";
import { usePageRights } from "@/hooks/usePageRights";
import { formatINR } from "@/utils/formatCurrency";
import { numberToWordsIndian } from "@/utils/numberToWords";
import { getMaintenanceBill, cancelMaintenanceBill } from "@/api/maintenanceBillApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ActionKey, ErrorText, Loading, Page, useCardStyle } from "@/screens/crm/ui";

type Props = NativeStackScreenProps<MainStackParamList, "BillView">;

const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString("en-IN") : "—");

function Field({ label, value, last = false }: { label: string; value: string; last?: boolean }) {
  const b = useBrand();
  return (
    <View
      style={{
        flex: 1,
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderRightWidth: last ? 0 : 1,
        borderRightColor: b.border,
      }}
    >
      <Text style={{ color: b.textSecondary, fontSize: 11.5, fontFamily: fonts.heading.semibold }}>
        {label}
      </Text>
      <Text style={{ color: b.textPrimary, fontSize: 12.5, fontFamily: fonts.heading.semibold, marginTop: 2 }}>
        {value || "—"}
      </Text>
    </View>
  );
}

export default function BillViewScreen({ route }: Props) {
  const b = useBrand();
  const card = useCardStyle();
  const { billId } = route.params;
  const navigation = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const rights = usePageRights("maintenance-bills");
  const qc = useQueryClient();

  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelling, setCancelling] = useState(false);

  const { data: bill, isLoading, error, refetch } = useQuery({
    queryKey: ["maint-bill", billId],
    queryFn: () => getMaintenanceBill(billId),
  });

  const handleCancel = async () => {
    setCancelling(true);
    try {
      await cancelMaintenanceBill(billId, cancelReason || undefined);
      toast.success("Bill cancelled.");
      qc.invalidateQueries({ queryKey: ["maint-bill", billId] });
      qc.invalidateQueries({ queryKey: ["maint-bills-all"] });
      setCancelOpen(false);
      setCancelReason("");
    } catch (err) {
      toast.error((err as Error).message || "Couldn't cancel the bill.");
    } finally {
      setCancelling(false);
    }
  };

  if (isLoading) return <Page><Loading /></Page>;
  if (error || !bill) return <Page><ErrorText error={error || "Bill not found."} /></Page>;

  const companyAddress = [bill.CompanyAddress, bill.CompanyAddressLine2, bill.CompanyCity, bill.CompanyState, bill.CompanyPincode]
    .filter(Boolean)
    .join(", ");
  const unitLabel = [bill.BlockName, bill.UnitNo].filter(Boolean).join(" / ") || "—";

  const showActions = bill.Status === "Active" && (rights.canEdit || rights.canDelete);
  const subtleBand = b.isDark ? "rgba(255,255,255,0.04)" : "#F8FAFC";

  return (
    <Page onRefresh={async () => { await refetch(); }}>
      {showActions && (
        <View style={{ flexDirection: "row", gap: 10, marginBottom: 14 }}>
          {rights.canEdit && (
            <ActionKey label="Edit" icon={Pencil} outline onPress={() => navigation.navigate("BillForm", { billId })} />
          )}
          {rights.canDelete && (
            <ActionKey label="Cancel Bill" icon={Ban} outline tone={b.danger} onPress={() => setCancelOpen(true)} />
          )}
        </View>
      )}

      <View style={[card, { overflow: "hidden" }]}>
        <View style={{ paddingVertical: 18, paddingHorizontal: 16, alignItems: "center", borderBottomWidth: 1, borderBottomColor: b.border }}>
          <Text style={{ color: b.textPrimary, fontSize: 16, fontFamily: fonts.heading.semibold, textAlign: "center" }}>
            {bill.CompanyName || "Maintenance Bill"}
          </Text>
          {!!companyAddress && (
            <Text style={{ color: b.textSecondary, fontSize: 11.5, fontFamily: fonts.body.regular, marginTop: 4, textAlign: "center" }}>
              {companyAddress}
            </Text>
          )}
          {!!bill.CompanyGstNo && (
            <Text style={{ color: b.textSecondary, fontSize: 11.5, fontFamily: fonts.body.regular, marginTop: 2, textAlign: "center" }}>
              GSTIN: {bill.CompanyGstNo}
            </Text>
          )}
        </View>

        <View style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: b.border }}>
          <Field label="Bill No." value={bill.BillNo} />
          <Field label="Bill Date" value={fmtDate(bill.BillDate)} last />
        </View>
        <View style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: b.border }}>
          <Field label="Flat No." value={unitLabel} />
          <Field label="Due Date" value={fmtDate(bill.DueDate)} last />
        </View>

        <View style={{ paddingVertical: 11, paddingHorizontal: 14, borderBottomWidth: 1, borderBottomColor: b.border }}>
          <Text style={{ color: b.textSecondary, fontSize: 12, fontFamily: fonts.heading.semibold }}>
            Name
          </Text>
          <Text style={{ color: b.textPrimary, fontSize: 14.5, fontFamily: fonts.heading.semibold, marginTop: 2 }}>
            {bill.CustomerName || "—"}
          </Text>
        </View>

        <View style={{ flexDirection: "row", backgroundColor: subtleBand, paddingVertical: 9, paddingHorizontal: 14 }}>
          <Text style={{ width: 28, color: b.textSecondary, fontSize: 12, fontFamily: fonts.heading.semibold }}>Sr.</Text>
          <Text style={{ flex: 1, color: b.textSecondary, fontSize: 12, fontFamily: fonts.heading.semibold }}>Description</Text>
          <Text style={{ color: b.textSecondary, fontSize: 12, fontFamily: fonts.heading.semibold }}>Amount</Text>
        </View>
        {bill.items.length === 0 ? (
          <Text style={{ color: b.textSecondary, fontSize: 13, fontFamily: fonts.body.regular, textAlign: "center", paddingVertical: 20 }}>
            No charge heads on this bill.
          </Text>
        ) : (
          bill.items.map((it, i) => (
            <View
              key={it.Id}
              style={{
                flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingHorizontal: 14,
                borderBottomWidth: 1, borderBottomColor: b.border,
              }}
            >
              <Text style={{ width: 28, color: b.textSecondary, fontSize: 12.5, fontFamily: fonts.body.regular }}>{i + 1}</Text>
              <Text style={{ flex: 1, color: b.textPrimary, fontSize: 13.5, fontFamily: fonts.body.medium, paddingRight: 8 }}>
                {it.ChargeHeadName}
              </Text>
              <Text style={{ color: b.textPrimary, fontSize: 13.5, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"] }}>
                {formatINR(it.TotalAmount)}
              </Text>
            </View>
          ))
        )}

        <View
          style={{
            flexDirection: "row", justifyContent: "flex-end", alignItems: "baseline", gap: 14,
            paddingVertical: 13, paddingHorizontal: 14, backgroundColor: subtleBand,
            borderTopWidth: 1, borderTopColor: b.border,
          }}
        >
          <Text style={{ color: b.textPrimary, fontSize: 13.5, fontFamily: fonts.heading.semibold }}>Total Payable</Text>
          <Text style={{ color: b.textPrimary, fontSize: 16, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"] }}>{formatINR(bill.GrandTotal)}</Text>
        </View>

        <View style={{ paddingVertical: 11, paddingHorizontal: 14, borderTopWidth: 1, borderTopColor: b.border }}>
          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular }}>
            <Text style={{ color: b.textSecondary }}>Amount In Words: </Text>
            <Text style={{ color: b.textPrimary, fontFamily: fonts.body.medium }}>{numberToWordsIndian(bill.GrandTotal)}</Text>
          </Text>
        </View>

        {bill.Status === "Cancelled" && (
          <View style={{ paddingVertical: 11, paddingHorizontal: 14, borderTopWidth: 1, borderTopColor: b.border, backgroundColor: b.dangerSoft }}>
            <Text style={{ color: b.danger, fontSize: 12.5, fontFamily: fonts.body.medium }}>
              Cancelled{bill.CancelReason ? ` — ${bill.CancelReason}` : ""}
            </Text>
          </View>
        )}

        <View style={{ paddingVertical: 12, paddingHorizontal: 14, borderTopWidth: 1, borderTopColor: b.border }}>
          <Text style={{ color: b.textSecondary, fontSize: 12, fontFamily: fonts.heading.semibold, marginBottom: 4 }}>
            Notes
          </Text>
          <Text style={{ color: bill.Notes ? b.textPrimary : b.textSecondary, fontSize: 12.5, fontFamily: fonts.body.regular, fontStyle: bill.Notes ? "normal" : "italic" }}>
            {bill.Notes || "—"}
          </Text>
        </View>

        <View style={{ paddingVertical: 18, paddingHorizontal: 14, alignItems: "flex-end", borderTopWidth: 1, borderTopColor: b.border }}>
          <Text style={{ color: b.textPrimary, fontSize: 13.5, fontFamily: fonts.heading.semibold }}>
            For {bill.CompanyName || "Maintenance Bill"}
          </Text>
          <Text style={{ color: b.textSecondary, fontSize: 10.5, fontFamily: fonts.body.regular, marginTop: 20 }}>
            Secretary / Chairman / Treasurer
          </Text>
        </View>
      </View>

      <ConfirmSheet
        visible={cancelOpen}
        title="Cancel Bill"
        message={`Cancel bill ${bill.BillNo}? This keeps the record for history but marks it Cancelled.`}
        confirmLabel={cancelling ? "Cancelling…" : "Cancel Bill"}
        tone="danger"
        loading={cancelling}
        onConfirm={handleCancel}
        onClose={() => setCancelOpen(false)}
      >
        <RemarksField
          label="Reason (optional)"
          value={cancelReason}
          onChangeText={setCancelReason}
          placeholder="Why is this bill being cancelled?"
        />
      </ConfirmSheet>
    </Page>
  );
}
