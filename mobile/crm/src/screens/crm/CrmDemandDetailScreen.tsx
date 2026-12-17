// CrmDemandDetailScreen — milestone demand detail and operations.
// Web counterpart: src/pages/CRM/CrmDemands.tsx
// Endpoints:
//   GET /api/crm/payments/demands?view=all (Raise and Undo: the demands list's own keys, crmRegisters.ts)
import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useRoute, useNavigation, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AlertTriangle, ChevronLeft, ChevronRight, FileText, Lock, Wallet } from "lucide-react-native";
import { crmGet, type Row } from "@/api/crmApi";
import { useAuth } from "@/auth/AuthContext";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ActionSheet } from "./CrmRegisterScreen";
import { demandBalance, demandHeld, demandLocked, demandState, registerByKey, type ActionDialog, type CardAction } from "./crmRegisters";
import { AccentAvatar, ActionBanner, ActionKey, ContactKeys, FlatSections, LinkRow, MONEY_TONE, MoneyHero, RoundKey, Section, Tap, fmtDate, joinDot, money, webGlassStyle } from "./ui";
import { BookingRemindersSection } from "./CrmForms";

export default function CrmDemandDetailScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmDemandDetail">>();
  const { milestoneId } = params;
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canDoAction, canAccessPage } = useAuth();
  const qc = useQueryClient();

  const [dialog, setDialog] = useState<ActionDialog | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const canEdit = canDoAction("crm-payments", "edit");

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

  const onRefresh = async () => {
    setRefreshing(true);
    await demandsQ.refetch();
    setRefreshing(false);
  };

  const header = (
    <View style={[{ paddingTop: insets.top + 8, borderBottomWidth: 1, borderBottomColor: b.border, backgroundColor: b.chrome }, webGlassStyle(24)]}>
      <View style={{ width: "100%", maxWidth: 680, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingBottom: 12, minHeight: 52 }}>
        <RoundKey icon={ChevronLeft} label="Back" onPress={() => nav.goBack()} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} accessibilityRole="header" style={{ fontSize: 17, lineHeight: 23, fontFamily: fonts.heading.semibold, letterSpacing: -0.4, color: b.textPrimary }}>
            {row ? `${row.MilestoneNo ? `${row.MilestoneNo}. ` : ""}${row.MilestoneName || "Milestone"}` : params.title || "Demand"}
          </Text>
          <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary }}>
            {row ? joinDot(row.DemandNo || "Not raised", row.UnitNo, row.ProjectName) : "Milestone Demand"}
          </Text>
        </View>
        <ContactKeys mobile={row?.Mobile} compact />
      </View>
    </View>
  );

  if (demandsQ.isLoading && !row) {
    return (
      <View style={{ flex: 1 }}>
        {header}
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center", padding: 16, gap: 16 }}>
          <MoneyHero label="Milestone amount" />
          <ActivityIndicator color={b.accent} style={{ paddingVertical: 20 }} />
        </View>
      </View>
    );
  }

  if (!row) {
    return (
      <View style={{ flex: 1 }}>
        {header}
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
          <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>
            Milestone demand #{milestoneId} not found.
          </Text>
        </View>
      </View>
    );
  }

  const isOverdue = !!row.IsOverdue;
  const state = demandState(row);
  const due = Number(row.AmountDue) || 0;
  const paid = Number(row.AmountPaid) || 0;
  const missing = Number(row.Missing ?? demandBalance(row));
  const held = demandHeld(row);
  const locked = demandLocked(row);
  const keys = (registerByKey("demands")!.cardAction as CardAction[]).filter((a) => a.pages.some((p) => canDoAction(p, a.right)) && (!a.when || a.when(row)));
  const canRecordPay = canEdit && canAccessPage("crm-payments") && row.BookingId && !locked;
  const hasBar = canEdit && (keys.length > 0 || canRecordPay);

  const buyerName = String(row.ApplicantName || row.BookingNo || "Buyer");
  const initials = buyerName.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || "").join("") || "B";
  const canOpenBooking = !!(row.BookingId && (canAccessPage("crm-bookings") || canAccessPage("crm-payments")));

  const line = { borderBottomWidth: 1, borderBottomColor: b.border } as const;
  const fact = (label: string, value: string, tone?: string) => (
    <View key={label} style={{ ...line, flexDirection: "row", justifyContent: "space-between", gap: 16, paddingVertical: 12 }}>
      <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textSecondary }}>{label}</Text>
      <Text style={{ flexShrink: 1, fontSize: 14, fontFamily: fonts.body.medium, color: tone || b.textPrimary, textAlign: "right", fontVariant: ["tabular-nums"] }}>{value || "—"}</Text>
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      {header}
      <ScrollView
        style={{ flex: 1, backgroundColor: "transparent" }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingTop: 16, paddingBottom: hasBar ? 24 : insets.bottom + 36, gap: 22 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        <MoneyHero
          label="Milestone amount"
          value={money(due)}
          note={state}
          parts={[
            { label: "Adjusted", value: money(paid), share: paid, tone: MONEY_TONE.received },
            ...(held > 0 ? [{ label: "On account", value: money(held), share: held, tone: MONEY_TONE.held }] : []),
            { label: "Balance", value: missing > 0 ? money(missing) : "Nil", share: Math.max(0, missing), tone: MONEY_TONE.left },
          ]}
        />

        {isOverdue && row.DaysOverdue != null ? (
          <ActionBanner
            tone="red"
            icon={AlertTriangle}
            title={`${row.DaysOverdue} days overdue`}
            sub={`Due ${fmtDate(row.DueDate)} · ${money(missing)} remaining`}
          />
        ) : null}

        {locked ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 16, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border, padding: 14 }}>
            <Lock size={15} color={b.textSecondary} />
            <Text style={{ flex: 1, fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary }}>
              {row.DemandStatus === "Paid" ? "Paid, so this demand is locked." : "The money for this demand is already in, so it is locked."}
            </Text>
          </View>
        ) : null}

        <FlatSections.Provider value>
          <Section title="Buyer & booking">
            <Tap
              disabled={!canOpenBooking}
              onPress={() => nav.navigate("CrmBooking", { bookingId: Number(row.BookingId), title: row.BookingNo || "Booking" })}
              style={({ pressed }) => ({ ...line, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, opacity: pressed ? 0.65 : 1 })}
            >
              <AccentAvatar text={initials} size={42} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{buyerName}</Text>
                <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                  {joinDot(row.BookingNo, row.UnitNo, row.ProjectName)}
                </Text>
              </View>
              {canOpenBooking ? <ChevronRight size={18} color={b.textFaint} /> : null}
            </Tap>
            {row.Percent != null ? fact("Share of value", `${row.Percent}%`) : null}
            {row.AssignedToName ? fact("Handled by", String(row.AssignedToName)) : null}
          </Section>

          <Section title="Demand, payment & invoice">
            {fact("Due date", row.DueDate ? fmtDate(row.DueDate) : "No due date", isOverdue ? b.danger : undefined)}
            {row.DemandRaisedOn ? fact("Raised on", fmtDate(row.DemandRaisedOn)) : null}
            {row.ReceiptNos ? (
              <View style={line}>
                <LinkRow
                  icon={Wallet}
                  tone={b.success}
                  title="Receipts"
                  sub={String(row.ReceiptNos)}
                  onPress={canOpenBooking ? () => nav.navigate("CrmBooking", { bookingId: Number(row.BookingId), title: row.BookingNo || "Booking", focus: "money" }) : undefined}
                />
              </View>
            ) : fact("Receipt", "—")}
            {row.InvoiceNo ? (
              <View style={line}>
                <LinkRow
                  icon={FileText}
                  tone={b.accent}
                  title={String(row.InvoiceNo)}
                  sub={joinDot(row.InvoiceType, fmtDate(row.InvoiceDate))}
                  onPress={row.InvoiceId && canAccessPage("crm-invoices") ? () => nav.navigate("CrmInvoice", { invoiceId: Number(row.InvoiceId), title: String(row.InvoiceNo) }) : undefined}
                />
              </View>
            ) : fact("Invoice", row.DemandStatus === "Paid" ? (row.NonInvoice ? "Final invoice only" : "Not invoiced") : "—")}
            {row.DemandNotes ? (
              <View style={{ marginTop: 10, padding: 14, borderRadius: 16, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border, gap: 4 }}>
                <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>Notes</Text>
                <Text style={{ fontSize: 13.5, lineHeight: 19, fontFamily: fonts.body.regular, color: b.textPrimary }}>{row.DemandNotes}</Text>
              </View>
            ) : null}
          </Section>

          {row.BookingId && (canAccessPage("crm-reminder-setup") || canAccessPage("crm-payments")) ? (
            <BookingRemindersSection
              bookingId={Number(row.BookingId)}
              bookingNo={row.BookingNo as string | undefined}
              canEdit={canDoAction("crm-payments", "edit") || canDoAction("crm-reminder-setup", "edit")}
            />
          ) : null}
        </FlatSections.Provider>
      </ScrollView>

      {hasBar ? (
        <View style={[{ borderTopWidth: 1, borderTopColor: b.border, backgroundColor: b.chrome }, webGlassStyle(24)]}>
          <View style={{ width: "100%", maxWidth: 680, alignSelf: "center", flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 12 }}>
            {keys.map((a) => (
              <ActionKey key={a.label} label={a.label} outline={a.outline} onPress={() => setDialog(a.dialog!(row))} />
            ))}
            {canRecordPay ? (
              <ActionKey
                label="Record Payment"
                onPress={() =>
                  nav.navigate("CrmPayment", {
                    bookingId: Number(row.BookingId),
                    milestoneId: Number(row.Id),
                    title: row.MilestoneName as string,
                  })
                }
              />
            ) : null}
          </View>
        </View>
      ) : null}

      <ActionSheet d={dialog} onClose={() => setDialog(null)} onDone={changed} />
    </View>
  );
}
