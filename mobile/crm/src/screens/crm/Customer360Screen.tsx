// One customer, everything (the web's Customer 360, crmCustomer360.js GET /:id): their money in total, each booking
// (tap through to it), applications, calls, service tickets and cancellations — matching BookingDetailScreen's calm,
// flat private-banking layout.
import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Building2, ChevronLeft, ClipboardList, Pencil, Phone, Plus, Wrench, XCircle } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { getCustomer360 } from "@/api/crmApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { formatCompactINR } from "@/utils/formatCurrency";
import {
  ActionKey, ContactKeys, Empty, ErrorText, Figure, FlatSections,
  LinkRow, MONEY_TONE, MoneyHero, Pill, RoundKey, Section, Tabs, fmtDate, joinDot, money, panDisplay, statusTone, webGlassStyle, words,
} from "./ui";
import { useCrmOpen } from "./CrmRegisterScreen";

export default function Customer360Screen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmCustomer">>();
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const { canAccessPage, canDoAction } = useAuth();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const open = useCrmOpen();
  const allowed = canAccessPage("crm-customer-360");
  const [tab, setTab] = useState("overview");
  const [refreshing, setRefreshing] = useState(false);

  const q = useQuery({
    queryKey: ["crm-customer-360", params.customerId],
    queryFn: () => getCustomer360(params.customerId),
    enabled: allowed,
  });

  const opensBooking = canAccessPage("crm-bookings") || canAccessPage("crm-payments");
  const canEdit = canDoAction("crm-customers", "edit");
  const canNewApp = canDoAction("crm-applications", "create");

  const onRefresh = async () => {
    setRefreshing(true);
    await q.refetch();
    setRefreshing(false);
  };

  const d = q.data;
  const c = d?.customer;
  const s = d?.summary ?? {};
  const bookings = d?.bookings ?? [];
  const applications = d?.applications ?? [];
  const tickets = d?.serviceTickets ?? [];
  const calls = d?.calls ?? [];
  const cancellations = d?.cancellations ?? [];

  const name = c?.CustomerName || params.title || "Customer";
  const locationShort = [c?.City, c?.State].filter(Boolean).join(", ");
  const locationFull = c?.City && c?.State && c?.Pincode ? `${c.City}, ${c.State} – ${c.Pincode}` : joinDot(locationShort, c?.Pincode) || null;

  const activityCount = tickets.length + applications.length + calls.length + cancellations.length;
  const tabs = [
    { key: "overview", label: "Overview" },
    { key: "bookings", label: "Bookings", count: bookings.length || undefined },
    { key: "activity", label: "Activity", count: activityCount || undefined },
  ];

  const small = { fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary } as const;
  const header = (
    <View style={[{ paddingTop: insets.top + 8, borderBottomWidth: 1, borderBottomColor: b.border, backgroundColor: b.chrome }, webGlassStyle(24)]}>
      <View style={{ width: "100%", maxWidth: 680, alignSelf: "center" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingBottom: 2, minHeight: 50 }}>
          <RoundKey icon={ChevronLeft} label="Back" onPress={() => nav.goBack()} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} accessibilityRole="header" style={{ fontSize: 17, lineHeight: 23, fontFamily: fonts.heading.semibold, letterSpacing: -0.4, color: b.textPrimary }}>
              {name}
            </Text>
            <Text numberOfLines={1} style={small}>
              {joinDot(c?.CustomerNo, locationShort || c?.Mobile) || "Customer 360"}
            </Text>
          </View>
          <ContactKeys mobile={c?.Mobile} compact />
          {canEdit && c ? (
            <RoundKey icon={Pencil} label="Edit customer" onPress={() => nav.navigate("CrmCustomerForm", { customerId: params.customerId })} />
          ) : null}
        </View>
        <Tabs tabs={tabs} value={tab} onChange={setTab} />
      </View>
    </View>
  );

  if (!allowed) {
    return (
      <View style={{ flex: 1 }}>
        {header}
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center", padding: 18 }}><Empty text="You don't have access to Customer 360." /></View>
      </View>
    );
  }

  const paid = Number(s.totalPaid) || 0;
  const outstanding = Number(s.totalOutstanding) || 0;
  const onAcc = Number(s.totalOnAccountBalance) || 0;
  const invoiced = Number(s.totalInvoiced) || 0;
  const credited = Number(s.totalCredited) || 0;
  const fig = (v: number) => (invoiced >= 1e7 || paid >= 1e7 ? `₹${formatCompactINR(v, 2)}` : money(v));

  const line = { borderBottomWidth: 1, borderBottomColor: b.border } as const;
  const fact = (label: string, value: string, tone?: string) => (
    <View key={label} style={{ ...line, flexDirection: "row", justifyContent: "space-between", gap: 16, paddingVertical: 12 }}>
      <Text style={{ ...small, fontSize: 14 }}>{label}</Text>
      <Text style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, fontFamily: fonts.body.medium, color: tone || b.textPrimary, textAlign: "right", fontVariant: ["tabular-nums"] }}>{value || "—"}</Text>
    </View>
  );

  const overviewTab = c ? (
    <>
      {/* Received includes what is on account, and that part is still in Outstanding until it is adjusted (crmCustomer360.js). */}
      <MoneyHero
        label="Outstanding"
        value={money(outstanding)}
        note={bookings.length ? `${bookings.length} booking${bookings.length === 1 ? "" : "s"}` : undefined}
        parts={[
          { label: "Received", value: fig(paid), share: Math.max(0, paid - onAcc), tone: MONEY_TONE.received },
          { label: "On account", value: fig(onAcc), share: onAcc, tone: MONEY_TONE.held },
          { label: "Total invoiced", value: fig(invoiced), share: 0 },
        ]}
        left={Math.max(0, outstanding - onAcc)}
      />

      <View style={{ flexDirection: "row", gap: 10 }}>
        <Figure
          label="Bookings"
          value={String(bookings.length)}
          tone={b.accent}
          sub={bookings.length ? "View payment plans" : "None yet"}
          onPress={() => setTab("bookings")}
        />
        <Figure
          label="Activity"
          value={String(activityCount)}
          tone={tickets.length > 0 ? b.warning : b.textPrimary}
          sub={tickets.length ? `${tickets.length} ticket${tickets.length === 1 ? "" : "s"}` : applications.length ? `${applications.length} application${applications.length === 1 ? "" : "s"}` : "No open items"}
          onPress={() => setTab("activity")}
        />
      </View>

      <Section title="Details">
        {c.CustomerNo ? fact("Customer no.", c.CustomerNo) : null}
        {c.InvoiceMode ? fact("Billing", c.InvoiceMode === "NonInvoice" ? "Non-invoice customer" : "Invoice customer") : null}
        {c.Mobile ? fact("Mobile", c.Mobile) : null}
        {c.Email ? fact("Email", c.Email) : null}
        {c.PanNo ? fact("PAN", panDisplay(c.PanNo)) : null}
        {c.Address ? fact("Address", c.Address) : null}
        {locationFull ? fact("Location", locationFull) : null}
        {credited > 0 ? fact("Credit notes", money(credited), b.success) : null}
      </Section>
    </>
  ) : null;

  const bookingsTab = (
    <Section title={`Bookings (${bookings.length})`}>
      {bookings.length === 0 ? <Empty text="No bookings for this customer." /> : bookings.map((bk) => {
        const bkPaid = Number(bk.TotalPaid) || 0;
        const bkOnAcc = (Array.isArray(bk.onAccount) ? bk.onAccount : []).reduce((t: number, oa: { Amount?: unknown; AppliedAmount?: unknown }) => t + Number(oa.Amount || 0) - Number(oa.AppliedAmount || 0), 0);
        const bkTotal = Number(bk.GrandTotal ?? bk.TotalValue) || 0;
        const bkDue = Number(bk.TotalOutstanding) || 0;
        const onPress = opensBooking ? () => open({ to: "booking", bookingId: Number(bk.Id), title: bk.BookingNo }) : undefined;
        // Where its papers and handover stand.
        const tags = [
          bk.AgreementStatus && `Agreement: ${words(bk.AgreementStatus)}`,
          bk.PrePossessionStatus && `Checklist: ${words(bk.PrePossessionStatus)}`,
          bk.HandoverStatus && `Handover: ${words(bk.HandoverStatus)}`,
          Number(bk.NocTotalCount) > 0 && `NOC ${Number(bk.NocTotalCount) - Number(bk.NocPendingCount || 0)}/${bk.NocTotalCount}`,
          bk.HasCancellation && "Cancellation raised",
        ].filter(Boolean) as string[];
        const stTone = bk.Status ? statusTone(b, bk.Status).fg : b.textSecondary;
        return (
          <View key={bk.Id} style={line}>
            <LinkRow
              icon={Building2}
              tone={b.accent}
              title={bk.BookingNo || "Booking"}
              sub={joinDot(bk.ProjectName, bk.UnitNo)}
              right={
                <View style={{ alignItems: "flex-end", gap: 2 }}>
                  <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{money(bkTotal)}</Text>
                  {bk.Status ? <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: stTone }}>{words(bk.Status)}</Text> : null}
                </View>
              }
              onPress={onPress}
            />
            <View style={{ paddingLeft: 50, paddingBottom: 12, gap: 8 }}>
              <Text style={{ ...small, fontVariant: ["tabular-nums"] }}>
                {joinDot(`Received ${money(bkPaid)}`, bkOnAcc > 0 && `On account ${money(bkOnAcc)}`)}{bkDue > 0 ? <Text style={{ color: b.warning }}>{` · Outstanding ${money(bkDue)}`}</Text> : null}
              </Text>
              {tags.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{tags.map((t) => <Pill key={t} label={t} />)}</View> : null}
            </View>
          </View>
        );
      })}
    </Section>
  );

  const activityTab = (
    <>
      {activityCount === 0 ? <Empty text="No tickets, applications, calls or cancellations yet." /> : null}
      {tickets.length > 0 ? (
        <Section title={`Service tickets (${tickets.length})`}>
          {tickets.map((t) => (
            <View key={t.Id} style={line}>
              <LinkRow icon={Wrench} tone={b.warning} title={t.Subject || t.TicketNo || "Service ticket"}
                sub={joinDot(t.TicketNo, t.Category, fmtDate(t.CreatedAt), t.Status && words(t.Status))}
                onPress={canAccessPage("crm-service-tickets") ? () => open({ to: "ticket", ticketId: Number(t.Id) }) : undefined} />
            </View>
          ))}
        </Section>
      ) : null}
      {applications.length > 0 ? (
        <Section title={`Applications (${applications.length})`}>
          {applications.map((a) => (
            <View key={a.Id} style={line}>
              <LinkRow icon={ClipboardList} tone={b.accent} title={joinDot(a.ApplicationNo, a.InterestedProject) || "Application"}
                sub={joinDot(a.PropertyType, a.BhkPreference, fmtDate(a.CreatedAt), a.AssigneeName, a.Status && words(a.Status))} />
            </View>
          ))}
        </Section>
      ) : null}
      {calls.length > 0 ? (
        <Section title={`Calls (${calls.length})`}>
          {calls.map((k, i) => (
            <View key={k.Id ?? i} style={line}>
              <LinkRow icon={Phone} tone={b.success} title={joinDot(k.Outcome || k.CallType, fmtDate(k.CallDate || k.CreatedAt)) || "Call"}
                sub={k.Notes || undefined} />
            </View>
          ))}
        </Section>
      ) : null}
      {cancellations.length > 0 ? (
        <Section title={`Cancellations (${cancellations.length})`}>
          {cancellations.map((x, i) => (
            <View key={x.Id ?? i} style={line}>
              <LinkRow icon={XCircle} tone={b.danger} title={joinDot(x.CancellationNo, x.BookingNo) || "Cancellation"}
                sub={joinDot(fmtDate(x.CreatedAt), x.RefundAmount != null && `Refund ${money(x.RefundAmount)}`, x.Status && words(x.Status))}
                onPress={canAccessPage("crm-cancellations") && x.Id ? () => open({ to: "cancellation", cancellationId: Number(x.Id), title: x.CancellationNo || x.BookingNo || "Cancellation" }) : undefined} />
            </View>
          ))}
        </Section>
      ) : null}
    </>
  );

  const showNewApp = !!c && c.IsActive !== false && canNewApp;

  return (
    <View style={{ flex: 1 }}>
      {header}
      <ScrollView
        key={tab}
        style={{ flex: 1, backgroundColor: "transparent" }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingTop: 16, paddingBottom: showNewApp ? 24 : insets.bottom + 36, gap: 22 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        {q.isLoading ? (
          <>
            <MoneyHero label="Outstanding" />
            <ActivityIndicator color={b.accent} style={{ paddingVertical: 24 }} />
          </>
        ) : q.error && !d ? (
          <View style={{ gap: 12 }}>
            <ErrorText error={q.error} />
            <ActionKey label={q.isFetching ? "Retrying…" : "Retry"} onPress={() => { void q.refetch(); }} outline />
          </View>
        ) : !c ? (
          <Empty text="This customer record is unavailable." />
        ) : (
          <FlatSections.Provider value>
            {q.error ? (
              <View style={{ gap: 10 }}>
                <ErrorText error={q.error} />
                <ActionKey label={q.isFetching ? "Refreshing…" : "Retry"} onPress={() => { void q.refetch(); }} outline />
              </View>
            ) : null}
            {tab === "bookings" ? bookingsTab : tab === "activity" ? activityTab : overviewTab}
          </FlatSections.Provider>
        )}
      </ScrollView>

      {showNewApp ? (
        <View style={[{ borderTopWidth: 1, borderTopColor: b.border, backgroundColor: b.chrome }, webGlassStyle(24)]}>
          <View style={{ width: "100%", maxWidth: 680, alignSelf: "center", flexDirection: "row", paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 12 }}>
            <ActionKey icon={Plus} label="New application"
              onPress={() => nav.navigate("CrmApplicationForm", { customer: { Id: Number(c.Id), Name: c.CustomerName } })} />
          </View>
        </View>
      ) : null}
    </View>
  );
}
