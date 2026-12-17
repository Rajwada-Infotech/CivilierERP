// CrmDemandDetailScreen — milestone demand detail and operations.
// Web counterpart: src/pages/CRM/CrmDemands.tsx
// Endpoints:
//   GET /api/crm/payments/demands?view=all (Raise and Undo: the demands list's own keys, crmRegisters.ts)
import React, { useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { useRoute, useNavigation, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, PhoneCall } from "lucide-react-native";
import { crmGet, type Row } from "@/api/crmApi";
import { useAuth } from "@/auth/AuthContext";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ActionSheet } from "./CrmRegisterScreen";
import { demandBalance, demandHeld, demandLocked, demandState, registerByKey, type ActionDialog, type CardAction } from "./crmRegisters";
import { ActionKey, Kv, Pill, Section, fmtDate, money } from "./ui";
import { BookingRemindersSection } from "./CrmForms";

export default function CrmDemandDetailScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmDemandDetail">>();
  const { milestoneId } = params;
  const b = useBrand();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canDoAction, canAccessPage } = useAuth();
  const qc = useQueryClient();

  const [dialog, setDialog] = useState<ActionDialog | null>(null);

  const canEdit = canDoAction("crm-payments", "edit");

  // Load demands
  const demandsQ = useQuery<{ demands: Row[] }>({
    queryKey: ["crm-demands"],
    queryFn: () => crmGet<{ demands: Row[] }>("/api/crm/payments/demands?view=all"),
    staleTime: 30_000,
  });

  const row = (demandsQ.data?.demands ?? []).find((r) => Number(r.Id) === milestoneId) || params.demand;

  const changed = () => {
    ["crm-demands", "crm-milestones", "crm-payments", "crm"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    void demandsQ.refetch();
  };

  if (demandsQ.isLoading && !row) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: b.surface }}>
        <ActivityIndicator color={b.accent} />
      </View>
    );
  }

  if (!row) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: b.surface, padding: 24 }}>
        <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>
          Milestone demand #{milestoneId} not found.
        </Text>
      </View>
    );
  }

  const isOverdue = !!row.IsOverdue;
  const state = demandState(row);
  const missing = Number(row.Missing ?? demandBalance(row));
  const held = demandHeld(row);
  // The list's own Raise and Undo keys, with the web's dialogs.
  const keys = (registerByKey("demands")!.cardAction as CardAction[]).filter((a) => a.pages.some((p) => canDoAction(p, a.right)) && (!a.when || a.when(row)));

  return (
    <>
      <ScrollView
        style={{ flex: 1, backgroundColor: b.surface }}
        contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 64 }}
      >
        {/* Milestone & Status */}
        <Section title="Milestone">
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 16, fontFamily: fonts.heading.bold, color: b.textPrimary }}>
                {row.MilestoneNo ? `${row.MilestoneNo}. ` : ""}{row.MilestoneName || "Milestone"}
              </Text>
              <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 3 }}>
                {row.DemandNo ? row.DemandNo : "No demand yet"}
              </Text>
            </View>
            <Pill label={state} tone={state === "Paid" ? b.success : state === "Overdue" ? b.danger : state === "Raised" ? b.accent : b.textSecondary} />
          </View>

          {isOverdue && row.DaysOverdue != null && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                backgroundColor: "rgba(239,68,68,0.1)",
                borderRadius: 10,
                padding: 10,
                marginTop: 8,
              }}
            >
              <AlertTriangle size={15} color={b.danger} />
              <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.danger }}>
                {row.DaysOverdue} days late (Due: {fmtDate(row.DueDate)})
              </Text>
            </View>
          )}
        </Section>

        {/* Operational Actions */}
        {canEdit && (keys.length > 0 || !demandLocked(row)) && (
          <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
            {keys.map((a) => (
              <ActionKey key={a.label} label={a.label} outline={a.outline} onPress={() => setDialog(a.dialog!(row))} />
            ))}
            {canAccessPage("crm-payments") && row.BookingId && !demandLocked(row) && (
              <ActionKey
                label="Record Payment"
                tone={b.accent}
                onPress={() =>
                  nav.navigate("CrmPayment", {
                    bookingId: Number(row.BookingId),
                    milestoneId: Number(row.Id),
                    title: row.MilestoneName as string,
                  })
                }
              />
            )}
          </View>
        )}

        {/* Financial Breakdown */}
        <Section title="Amount">
          <Kv label="Amount" value={money(row.AmountDue)} />
          <Kv label="Adjusted" value={money(row.AmountPaid)} />
          <View style={{ height: 1, backgroundColor: b.border, marginVertical: 4 }} />
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
              Balance
            </Text>
            <Text
              style={{
                fontSize: 15,
                fontFamily: fonts.heading.bold,
                color: missing > 0 ? (isOverdue ? b.danger : b.accent) : b.success,
              }}
            >
              {missing > 0 ? money(missing) : "Nil"}
            </Text>
          </View>
          {held > 0 && (
            <Kv label="On account" value={money(held)} />
          )}
          {row.Percent != null && (
            <Kv label="Share of value" value={`${row.Percent}%`} />
          )}
        </Section>

        {/* Customer & Booking Details */}
        <Section title="Customer">
          <Kv label="Customer" value={row.ApplicantName} />
          {row.Mobile ? (
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textFaint }}>Mobile</Text>
              <Pressable
                onPress={() => Linking.openURL(`tel:${row.Mobile}`)}
                style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
              >
                <PhoneCall size={13} color={b.accent} />
                <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.accent }}>
                  {row.Mobile}
                </Text>
              </Pressable>
            </View>
          ) : null}
          <Kv label="Booking" value={row.BookingNo} />
          <Kv label="Project" value={row.ProjectName || "—"} />
          <Kv label="Unit" value={row.UnitNo || "—"} />
          {row.AssignedToName && <Kv label="Owner" value={row.AssignedToName} />}

          {row.BookingId && (canAccessPage("crm-bookings") || canAccessPage("crm-payments")) && (
            <View style={{ flexDirection: "row", marginTop: 4 }}>
              <ActionKey
                outline
                label="Open Booking"
                onPress={() =>
                  nav.navigate("CrmBooking", {
                    bookingId: Number(row.BookingId),
                    title: row.BookingNo || "Booking",
                  })
                }
              />
            </View>
          )}
        </Section>

        {/* Demand Schedule & Timeline */}
        <Section title="Due date, payment and invoice">
          <Kv label="Due date" value={row.DueDate ? fmtDate(row.DueDate) : "No due date"} />
          {row.DemandRaisedOn && <Kv label="Raised" value={fmtDate(row.DemandRaisedOn)} />}
          <Kv label="Receipt" value={row.ReceiptNos || "—"} />
          <Kv label="Invoice" value={row.InvoiceNo || (row.DemandStatus === "Paid" ? (row.NonInvoice ? "Final invoice only" : "Not invoiced") : "—")} />
          {demandLocked(row) ? (
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
              {row.DemandStatus === "Paid" ? "Paid, so it can't be changed" : "The money for it is already in, so it can't be changed"}
            </Text>
          ) : null}
          {row.DemandNotes ? (
            <View style={{ marginTop: 6, backgroundColor: b.surfaceCard, borderRadius: 10, padding: 12 }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.textFaint }}>
                Notes
              </Text>
              <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textPrimary, marginTop: 4 }}>
                {row.DemandNotes}
              </Text>
            </View>
          ) : null}
        </Section>

        {/* Booking's active reminders — same section as Payment Milestones */}
        {row.BookingId && (canAccessPage("crm-reminder-setup") || canAccessPage("crm-payments")) ? (
          <BookingRemindersSection bookingId={Number(row.BookingId)} bookingNo={row.BookingNo as string | undefined}
            canEdit={canDoAction("crm-payments", "edit") || canDoAction("crm-reminder-setup", "edit")} />
        ) : null}
      </ScrollView>

      <ActionSheet d={dialog} onClose={() => setDialog(null)} onDone={changed} />
    </>
  );
}
