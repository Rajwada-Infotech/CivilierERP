// Create / Edit Maintenance Bill — direct port of the web app's
// BillFormDialog (src/pages/maintenance/MaintenanceBills.tsx): pick a
// confirmed customer (create only), add/remove Charge Head lines, set a
// due date + notes, save. Same LedgerSheet-shaped preview as BillViewScreen
// so what you build here is what prints on web.
import { useEffect, useMemo, useState } from "react";
import { View, Text, Pressable } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { Trash2, Plus } from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { toast } from "@/components/Toast";
import { FormScaffold, FormSection, RemarksField } from "@/components/form/Form";
import { DateField } from "@/components/form/DateField";
import { PickerRow, OptionPickerModal, type PickerOption } from "@/components/OptionPicker";
import { formatINR } from "@/utils/formatCurrency";
import { getMaintenanceDirectory, type MaintenanceDirectoryRow } from "@/api/maintenanceApi";
import { getActiveChargeHeads, type ChargeHeadRow } from "@/api/chargeHeadApi";
import {
  getMaintenanceBill,
  createMaintenanceBill,
  updateMaintenanceBill,
} from "@/api/maintenanceBillApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { Loading, Page } from "@/screens/crm/ui";

type Props = NativeStackScreenProps<MainStackParamList, "BillForm">;

export default function BillFormScreen({ route, navigation }: Props) {
  const b = useBrand();
  const billId = route.params?.billId ?? null;
  const isEdit = billId !== null;
  const qc = useQueryClient();

  const [bookingId, setBookingId] = useState<number | null>(null);
  const [bookingLabel, setBookingLabel] = useState("");
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [chargeHeadIds, setChargeHeadIds] = useState<number[]>([]);
  const [chargeHeadPickerOpen, setChargeHeadPickerOpen] = useState(false);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  const { data: directory = [] } = useQuery({
    queryKey: ["maint-directory-all"],
    queryFn: () => getMaintenanceDirectory(""),
    enabled: !isEdit,
  });

  const { data: chargeHeads = [] } = useQuery({
    queryKey: ["charge-heads-active"],
    queryFn: getActiveChargeHeads,
  });

  const { data: existingBill, isLoading: loadingExisting } = useQuery({
    queryKey: ["maint-bill", billId],
    queryFn: () => getMaintenanceBill(billId as number),
    enabled: isEdit,
  });

  useEffect(() => {
    if (!existingBill) return;
    setBookingId(existingBill.BookingId);
    setBookingLabel(existingBill.CustomerName ?? "");
    setChargeHeadIds(existingBill.items.map((i) => i.ChargeHeadId).filter((id): id is number => id != null));
    setDueDate(existingBill.DueDate ? existingBill.DueDate.slice(0, 10) : null);
    setNotes(existingBill.Notes || "");
  }, [existingBill]);

  const selectedCharges = useMemo(
    () => chargeHeadIds.map((id) => chargeHeads.find((c) => c.Id === id)).filter((c): c is ChargeHeadRow => !!c),
    [chargeHeadIds, chargeHeads],
  );
  const availableCharges = useMemo(
    () => chargeHeads.filter((c) => !chargeHeadIds.includes(c.Id)),
    [chargeHeads, chargeHeadIds],
  );
  const lineAmount = (c: ChargeHeadRow) => (Number(c.Rate) || 0) + ((Number(c.Rate) || 0) * (Number(c.TaxPct) || 0)) / 100;
  const grandTotal = selectedCharges.reduce((s, c) => s + lineAmount(c), 0);

  const customerOptions: PickerOption[] = directory.map((c: MaintenanceDirectoryRow) => ({
    key: String(c.Id),
    label: c.CustomerName || "Unnamed Customer",
    sublabel: [c.BlockName, c.UnitNo].filter(Boolean).join(" / ") || c.BookingNo,
  }));
  const chargeOptions: PickerOption[] = availableCharges.map((c) => ({
    key: String(c.Id),
    label: c.Name,
    sublabel: `${formatINR(c.Rate)} · ${c.TaxPct || 0}% tax`,
  }));

  const handleSave = async () => {
    if (!isEdit && !bookingId) {
      toast.error("Select a customer.");
      return;
    }
    if (chargeHeadIds.length === 0) {
      toast.error("Add at least one Charge Head.");
      return;
    }
    setSaving(true);
    const extras = { dueDate, notes: notes || null };
    try {
      if (isEdit) {
        await updateMaintenanceBill(billId as number, chargeHeadIds, extras);
        toast.success("Bill updated.");
      } else {
        await createMaintenanceBill(bookingId as number, chargeHeadIds, extras);
        toast.success("Bill created.");
      }
      qc.invalidateQueries({ queryKey: ["maint-bills-all"] });
      if (isEdit) qc.invalidateQueries({ queryKey: ["maint-bill", billId] });
      navigation.goBack();
    } catch (err) {
      toast.error((err as Error).message || "Couldn't save the bill.");
    } finally {
      setSaving(false);
    }
  };

  if (isEdit && loadingExisting) return <Page><Loading /></Page>;

  return (
    <>
      <FormScaffold
        onSubmit={handleSave}
        onCancel={() => navigation.goBack()}
        submitLabel={isEdit ? "Save Changes" : "Create Bill"}
        submitting={saving}
      >
        {!isEdit && (
          <FormSection title="Customer">
            <PickerRow
              label="Customer / Flat"
              value={bookingLabel}
              placeholder="Select customer…"
              required
              onPress={() => setCustomerPickerOpen(true)}
            />
          </FormSection>
        )}

        <FormSection title="Charge Heads">
          {selectedCharges.length === 0 ? (
            <View
              style={{
                borderWidth: 1, borderStyle: "dashed", borderColor: b.border,
                borderRadius: 15, paddingVertical: 22, alignItems: "center", marginBottom: 12,
              }}
            >
              <Text style={{ color: b.textSecondary, fontSize: 13, fontFamily: fonts.body.regular }}>
                No charge heads added yet.
              </Text>
            </View>
          ) : (
            <View style={{ borderWidth: 1, borderColor: b.border, borderRadius: 16, overflow: "hidden", marginBottom: 12, backgroundColor: b.surfaceCard }}>
              {selectedCharges.map((c, i) => (
                <View
                  key={c.Id}
                  style={{
                    flexDirection: "row", alignItems: "center", paddingVertical: 11, paddingHorizontal: 14,
                    borderBottomWidth: i === selectedCharges.length - 1 ? 0 : 1, borderBottomColor: b.border,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ color: b.textPrimary, fontSize: 13.5, fontFamily: fonts.body.medium }}>
                      {c.Name}
                    </Text>
                    <Text style={{ color: b.textSecondary, fontSize: 11.5, fontFamily: fonts.body.regular, marginTop: 2 }}>
                      {formatINR(c.Rate)} + {c.TaxPct || 0}% tax
                    </Text>
                  </View>
                  <Text style={{ color: b.textPrimary, fontSize: 13.5, fontFamily: fonts.heading.semibold, marginRight: 12, fontVariant: ["tabular-nums"] }}>
                    {formatINR(lineAmount(c))}
                  </Text>
                  <Pressable onPress={() => setChargeHeadIds((prev) => prev.filter((id) => id !== c.Id))} hitSlop={8}>
                    <Trash2 size={15} color={b.textSecondary} />
                  </Pressable>
                </View>
              ))}
            </View>
          )}

          <Pressable
            onPress={() => setChargeHeadPickerOpen(true)}
            style={{
              flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
              paddingVertical: 12, borderRadius: 15, borderWidth: 1, borderStyle: "dashed",
              borderColor: b.accentBorder, backgroundColor: b.accentSoft,
            }}
          >
            <Plus size={14} color={b.accent} />
            <Text style={{ color: b.accent, fontSize: 13.5, fontFamily: fonts.heading.semibold }}>Add Charge Head</Text>
          </Pressable>

          {selectedCharges.length > 0 && (
            <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: b.border }}>
              <Text style={{ color: b.textPrimary, fontSize: 14, fontFamily: fonts.heading.semibold }}>Total Payable</Text>
              <Text style={{ color: b.textPrimary, fontSize: 15, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"] }}>{formatINR(grandTotal)}</Text>
            </View>
          )}
        </FormSection>

        <FormSection title="Details">
          <DateField label="Due Date" value={dueDate} onChange={setDueDate} />
          <RemarksField
            label="Notes"
            value={notes}
            onChangeText={setNotes}
            placeholder="e.g. Cheque should be drawn in favour of the society only."
          />
        </FormSection>
      </FormScaffold>

      <OptionPickerModal
        visible={customerPickerOpen}
        title="Select Customer"
        options={customerOptions}
        selectedKey={bookingId ? String(bookingId) : null}
        searchable
        onSelect={(key) => {
          const c = directory.find((d: MaintenanceDirectoryRow) => String(d.Id) === key);
          if (c) {
            setBookingId(c.Id);
            setBookingLabel(c.CustomerName || "Unnamed Customer");
          }
          setCustomerPickerOpen(false);
        }}
        onClose={() => setCustomerPickerOpen(false)}
      />

      <OptionPickerModal
        visible={chargeHeadPickerOpen}
        title="Add Charge Head"
        options={chargeOptions}
        searchable
        onSelect={(key) => {
          setChargeHeadIds((prev) => [...prev, Number(key)]);
          setChargeHeadPickerOpen(false);
        }}
        onClose={() => setChargeHeadPickerOpen(false)}
      />
    </>
  );
}
