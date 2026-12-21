// Customer 360 — Apple iOS HIG grouped overview of one customer's portfolio, bookings & payment schedules,
// receipts/invoices ledger, contact & KYC profile, lead origin, and chronological activity timeline.
import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  ClipboardList, Compass, Pencil, Phone, UserCheck, Wrench, XCircle,
} from "lucide-react-native";
import { CommonHeader, HeaderKey } from "@/navigation/TopHeader";
import { useAuth } from "@/auth/AuthContext";
import { getCustomer360 } from "@/api/crmApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { formatCompactINR } from "@/utils/formatCurrency";
import {
  ActionBanner, ActionKey, Empty, ErrorText, Figure, LinkRow, MONEY_TONE,
  MoneyHero, Pill, Section, Tabs, Tap, fmtDate, joinDot, money, panDisplay, words,
} from "./ui";
import { useCrmOpen } from "./CrmRegisterScreen";
import {
  Booking360Card, CustomerIdentityCard, CustomerLedgerView, CustomerTimelineView,
} from "./customer360Parts";

const DEAD_BOOKING = new Set(["Cancelled", "UnitChanged", "Rejected"]);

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
  const leads = d?.leads ?? [];
  const lead = leads[0] ?? null;
  const bookings = d?.bookings ?? [];
  const applications = d?.applications ?? [];
  const tickets = d?.serviceTickets ?? [];
  const calls = d?.calls ?? [];
  const cancellations = d?.cancellations ?? [];

  const liveBookings = bookings.filter((bk) => !DEAD_BOOKING.has(String(bk.Status || "")));
  const totalDealValue = liveBookings.reduce((sum, bk) => sum + (Number(bk.GrandTotal ?? bk.TotalValue) || 0), 0);

  const ledgerCount = bookings.reduce(
    (sum, bk) =>
      sum +
      (Array.isArray(bk.receipts) ? bk.receipts.length : 0) +
      (Array.isArray(bk.invoices) ? bk.invoices.length : 0) +
      (Array.isArray(bk.onAccount) ? bk.onAccount.length : 0) +
      (Array.isArray(bk.creditNotes) ? bk.creditNotes.length : 0),
    0,
  );
  const activityCount = tickets.length + applications.length + calls.length + cancellations.length;

  const name = c?.CustomerName || params.title || "Customer";
  const locationShort = [c?.City, c?.State].filter(Boolean).join(", ");
  const locationFull = c?.City && c?.State && c?.Pincode
    ? `${c.City}, ${c.State} – ${c.Pincode}`
    : joinDot(locationShort, c?.Pincode) || null;

  const tabs = [
    { key: "overview", label: "Overview" },
    { key: "bookings", label: "Bookings", count: bookings.length || undefined },
    { key: "ledger", label: "Ledger", count: ledgerCount || undefined },
    { key: "activity", label: "Activity", count: activityCount || undefined },
  ];

  const header = (
    <CommonHeader
      title={name}
      subtitle={joinDot(c?.CustomerNo, locationShort) || "Customer 360"}
      onBack={() => nav.goBack()}
      rightActions={
        canEdit && c ? (
          <HeaderKey icon={Pencil} label="Edit customer" onPress={() => nav.navigate("CrmCustomerForm", { customerId: params.customerId })} />
        ) : undefined
      }
      tabsBar={<Tabs tabs={tabs} value={tab} onChange={setTab} />}
    />
  );

  if (!allowed) {
    return (
      <View style={{ flex: 1 }}>
        {header}
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center", padding: 18 }}>
          <Empty text="You don't have access to Customer 360." />
        </View>
      </View>
    );
  }

  const paid = Number(s.totalPaid) || 0;
  const outstanding = Number(s.totalOutstanding) || 0;
  const onAcc = Number(s.totalOnAccountBalance) || 0;
  const invoiced = Number(s.totalInvoiced) || 0;
  const credited = Number(s.totalCredited) || 0;
  const fig = (v: number) => (invoiced >= 1e7 || paid >= 1e7 || totalDealValue >= 1e7 ? `₹${formatCompactINR(v, 2)}` : money(v));

  const fact = (label: string, value: string, tone?: string, last?: boolean) => (
    <View
      key={label}
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "flex-start",
        gap: 16,
        paddingVertical: 11,
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: b.border,
      }}
    >
      <Text style={{ fontSize: 13.5, lineHeight: 19, fontFamily: fonts.body.regular, color: b.textSecondary }}>{label}</Text>
      <Text style={{ flex: 1, fontSize: 14, lineHeight: 20, fontFamily: fonts.body.medium, color: tone || b.textPrimary, textAlign: "right", fontVariant: ["tabular-nums"] }}>
        {value || "—"}
      </Text>
    </View>
  );

  const detailRows: { label: string; value: string; tone?: string }[] = c
    ? ([
        c.CustomerNo ? { label: "Customer no.", value: String(c.CustomerNo) } : null,
        c.InvoiceMode ? { label: "Billing", value: c.InvoiceMode === "NonInvoice" ? "Non-invoice customer" : "Invoice customer" } : null,
        c.Mobile ? { label: "Mobile", value: String(c.Mobile) } : null,
        c.AltMobile ? { label: "Alternate mobile", value: String(c.AltMobile) } : null,
        c.Email ? { label: "Email", value: String(c.Email) } : null,
        c.PanNo ? { label: "PAN", value: panDisplay(c.PanNo) } : null,
        c.Address ? { label: "Address", value: String(c.Address) } : null,
        locationFull ? { label: "Location", value: locationFull } : null,
        credited > 0 ? { label: "Credit notes", value: money(credited), tone: b.success } : null,
      ].filter(Boolean) as { label: string; value: string; tone?: string }[])
    : [];

  const openBooking = (bk: typeof bookings[number]) =>
    opensBooking ? () => open({ to: "booking", bookingId: Number(bk.Id), title: String(bk.BookingNo || "Booking") }) : undefined;

  const overviewTab = c ? (
    <>
      <CustomerIdentityCard
        customer={c}
        lead={lead}
        liveCount={liveBookings.length}
        canEdit={canEdit}
        onEdit={() => nav.navigate("CrmCustomerForm", { customerId: params.customerId })}
      />

      {bookings.length > 0 ? (
        <MoneyHero
          label="Portfolio outstanding"
          value={money(outstanding)}
          note={totalDealValue > 0 ? `${fig(totalDealValue)} portfolio` : `${bookings.length} booking${bookings.length === 1 ? "" : "s"}`}
          parts={[
            { label: "Received", value: fig(paid), share: Math.max(0, paid - onAcc), tone: MONEY_TONE.received },
            { label: "On account", value: fig(onAcc), share: onAcc, tone: MONEY_TONE.held },
            { label: "Total invoiced", value: fig(invoiced), share: 0 },
            { label: "Brokerage paid", value: fig(Number(s.totalBrokeragePaid) || 0), share: 0 },
            { label: "Brokerage due", value: fig(Number(s.totalBrokerageDue) || 0), share: 0 },
          ]}
          left={Math.max(0, outstanding - onAcc)}
        />
      ) : (
        <ActionBanner
          title="No bookings yet"
          sub={applications.length ? `${applications.length} application${applications.length === 1 ? "" : "s"} on file.` : "Start a booking application for this customer."}
          icon={ClipboardList}
          onPress={canNewApp ? () => nav.navigate("CrmApplicationForm", { customer: { Id: Number(c.Id), Name: c.CustomerName } }) : undefined}
          cta={canNewApp ? "New application ›" : undefined}
        />
      )}

      <View style={{ flexDirection: "row", gap: 10 }}>
        <Figure
          label="Bookings"
          value={String(bookings.length)}
          tone={b.accent}
          sub={liveBookings.length ? `${liveBookings.length} active · ${fig(totalDealValue)}` : "Tap to inspect"}
          onPress={() => setTab("bookings")}
        />
        <Figure
          label="Activity"
          value={String(activityCount)}
          tone={tickets.length > 0 ? b.warning : b.success}
          sub={tickets.length ? `${tickets.length} ticket${tickets.length === 1 ? "" : "s"}` : calls.length ? `${calls.length} call${calls.length === 1 ? "" : "s"} logged` : "Timeline & tickets"}
          onPress={() => setTab("activity")}
        />
      </View>

      {bookings.length > 0 ? (
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 4 }}>
            <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, letterSpacing: -0.2, color: b.textPrimary }}>
              {bookings.length === 1 ? "Unit & booking" : `Active bookings (${bookings.length})`}
            </Text>
            {bookings.length > 1 ? (
              <Tap onPress={() => setTab("bookings")} hitSlop={8} accessibilityRole="button">
                <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.accent }}>See all</Text>
              </Tap>
            ) : null}
          </View>
          <Booking360Card
            booking={liveBookings[0] ?? bookings[0]}
            onOpenBooking={openBooking(liveBookings[0] ?? bookings[0])}
          />
        </View>
      ) : null}

      <Section title="Profile & KYC" icon={UserCheck}>
        {detailRows.length === 0 ? (
          <Empty text="No profile details recorded." />
        ) : (
          detailRows.map((row, idx) => fact(row.label, row.value, row.tone, idx === detailRows.length - 1))
        )}
      </Section>

      {/* The web's Lead history: every lead this customer came from. */}
      <Section title={`Lead history (${leads.length})`} icon={Compass}>
        {!leads.length ? <Empty text="No lead history." /> : leads.map((l, i) => fact(
          String(l.LeadUid || `#${l.Id}`),
          [l.SourceType && words(String(l.SourceType)), l.Classification, l.Status && words(String(l.Status)), l.CreatedAt && fmtDate(String(l.CreatedAt))].filter(Boolean).join(" · "),
          undefined, i === leads.length - 1,
        ))}
      </Section>
    </>
  ) : null;

  const showNewApp = !!c && c.IsActive !== false && canNewApp;
  const goNewApp = () => {
    if (c) nav.navigate("CrmApplicationForm", { customer: { Id: Number(c.Id), Name: c.CustomerName } });
  };

  const bookingsTab = (
    <>
      {bookings.length === 0 ? (
        <Section
          title="Bookings (0)"
          right={showNewApp ? (
            <Tap onPress={goNewApp} hitSlop={8} accessibilityRole="button">
              <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.accent }}>+ New app</Text>
            </Tap>
          ) : undefined}
        >
          <Empty text="No bookings for this customer yet." />
        </Section>
      ) : (
        bookings.map((bk) => (
          <Booking360Card key={bk.Id} booking={bk} onOpenBooking={openBooking(bk)}
            onPayments={canAccessPage("crm-payments") ? () => open({ to: "payment-plan", bookingId: Number(bk.Id), title: `Payments — ${bk.BookingNo || "Booking"}` }) : undefined} />
        ))
      )}
    </>
  );

  const ledgerTab = <CustomerLedgerView bookings={bookings} summary={s} />;

  const activityTab = (
    <>
      <CustomerTimelineView
        calls={calls}
        tickets={tickets}
        bookings={bookings}
        cancellations={cancellations}
      />

      {activityCount === 0 && ledgerCount === 0 ? (
        <Section title="Activity">
          <Empty text="No tickets, applications, calls or cancellations yet." />
        </Section>
      ) : null}

      {tickets.length > 0 ? (
        <Section title={`Service tickets (${tickets.length})`} icon={Wrench}>
          {tickets.map((t, idx) => (
            <View
              key={t.Id ?? idx}
              style={{ borderBottomWidth: idx < tickets.length - 1 ? 1 : 0, borderBottomColor: b.border }}
            >
              <LinkRow
                icon={Wrench}
                tone={b.warning}
                title={String(t.Subject || t.TicketNo || "Service ticket")}
                sub={joinDot(t.TicketNo, t.Category, t.Priority, fmtDate(t.CreatedAt), t.Status && words(String(t.Status)))}
                onPress={canAccessPage("crm-service-tickets") ? () => open({ to: "ticket", ticketId: Number(t.Id) }) : undefined}
              />
            </View>
          ))}
        </Section>
      ) : null}

      {applications.length > 0 ? (
        <Section
          title={`Applications (${applications.length})`}
          icon={ClipboardList}
          right={showNewApp ? (
            <Tap onPress={goNewApp} hitSlop={8} accessibilityRole="button">
              <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.accent }}>+ New</Text>
            </Tap>
          ) : undefined}
        >
          {applications.map((a, idx) => (
            <View
              key={a.Id ?? idx}
              style={{ borderBottomWidth: idx < applications.length - 1 ? 1 : 0, borderBottomColor: b.border }}
            >
              <LinkRow
                icon={ClipboardList}
                tone={b.accent}
                title={joinDot(a.ApplicationNo, a.InterestedProject) || "Application"}
                sub={joinDot(a.PropertyType, a.BhkPreference, fmtDate(a.CreatedAt), a.AssigneeName)}
                right={a.Status ? <Pill label={String(a.Status)} /> : undefined}
              />
            </View>
          ))}
        </Section>
      ) : null}

      {calls.length > 0 ? (
        <Section title={`Call logs (${calls.length})`} icon={Phone}>
          {calls.map((k, idx) => (
            <View
              key={k.Id ?? idx}
              style={{ borderBottomWidth: idx < calls.length - 1 ? 1 : 0, borderBottomColor: b.border }}
            >
              <LinkRow
                icon={Phone}
                tone={b.success}
                title={joinDot(k.Outcome || "Call", k.Classification, fmtDate(k.CallTime || k.CreatedAt)) || "Call"}
                sub={k.Remarks ? String(k.Remarks) : undefined}
              />
            </View>
          ))}
        </Section>
      ) : null}

      {cancellations.length > 0 ? (
        <Section title={`Cancellations (${cancellations.length})`} icon={XCircle}>
          {cancellations.map((x, idx) => (
            <View
              key={x.Id ?? idx}
              style={{ borderBottomWidth: idx < cancellations.length - 1 ? 1 : 0, borderBottomColor: b.border }}
            >
              <LinkRow
                icon={XCircle}
                tone={b.danger}
                title={joinDot(x.CancellationNo || `Cancellation #${x.Id}`, x.BookingNo)}
                sub={joinDot(fmtDate(x.CreatedAt), x.RefundAmount != null && `Refund ${money(x.RefundAmount)}`)}
                right={x.Status ? <Pill label={String(x.Status)} /> : undefined}
                onPress={canAccessPage("crm-cancellations") && x.Id ? () => open({ to: "cancellation", cancellationId: Number(x.Id), title: x.CancellationNo || `Cancellation #${x.Id}` }) : undefined}
              />
            </View>
          ))}
        </Section>
      ) : null}
    </>
  );

  return (
    <View style={{ flex: 1 }}>
      {header}
      <ScrollView
        key={tab}
        style={{ flex: 1, backgroundColor: "transparent" }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          width: "100%",
          maxWidth: 680,
          alignSelf: "center",
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: insets.bottom + 36,
          gap: 14,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={b.accent}
            colors={[b.accent]}
            progressBackgroundColor={b.surfaceCard}
          />
        }
      >
        {q.isLoading ? (
          <>
            <MoneyHero label="Portfolio outstanding" />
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
          <>
            {q.error ? (
              <View style={{ gap: 10 }}>
                <ErrorText error={q.error} />
                <ActionKey label={q.isFetching ? "Refreshing…" : "Retry"} onPress={() => { void q.refetch(); }} outline />
              </View>
            ) : null}
            {tab === "bookings"
              ? bookingsTab
              : tab === "ledger"
                ? ledgerTab
                : tab === "activity"
                  ? activityTab
                  : overviewTab}
          </>
        )}
      </ScrollView>
    </View>
  );
}
