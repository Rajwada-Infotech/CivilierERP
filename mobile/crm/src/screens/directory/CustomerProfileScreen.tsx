// Customer Maintenance Profile — direct port of the web app's
// src/pages/maintenance/CustomerMaintenanceProfile.tsx: contact/unit/
// project info + payment history (empty state until maintenance payment
// collection is wired up, same as web). In the app's accent and hero colours, as DirectoryScreen.tsx, which this
// opens from.
import { View, Text } from "react-native";
import { useQuery } from "@tanstack/react-query";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { Phone, Mail, Home, Building2, Receipt, Ticket } from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { getMaintenanceCustomer, getMaintenanceCharges } from "@/api/maintenanceApi";
import { getMaintenanceBills } from "@/api/maintenanceBillApi";
import { getTicketsForBooking } from "@/api/serviceTicketApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { AccentAvatar, ContactKeys, DOMAIN_TONE, Empty, ErrorText, Figure, HeroSurface, Kv, Loading, Page, Pill, Section, fmtDate, joinDot, useOnHero } from "@/screens/crm/ui";

type Props = NativeStackScreenProps<MainStackParamList, "CustomerProfile">;

export default function CustomerProfileScreen({ route }: Props) {
  const b = useBrand();
  const onHero = useOnHero();
  const { bookingId, customerName } = route.params;

  const { data: customer, isLoading, error } = useQuery({
    queryKey: ["maint-customer", bookingId],
    queryFn: () => getMaintenanceCustomer(bookingId),
  });

  const { data: charges } = useQuery({
    queryKey: ["maint-charges", bookingId],
    queryFn: () => getMaintenanceCharges(bookingId),
  });
  const { data: bills } = useQuery({
    queryKey: ["maint-bills-customer", bookingId],
    queryFn: () => getMaintenanceBills({ bookingId }),
  });
  const { data: tickets } = useQuery({
    queryKey: ["maint-tickets-booking", bookingId],
    queryFn: () => getTicketsForBooking(bookingId),
  });

  const chargeRows = Array.isArray(charges) ? charges : [];
  const billRows   = Array.isArray(bills)   ? bills   : [];
  const ticketRows = Array.isArray(tickets) ? tickets : [];
  const activeBills = billRows.filter((bl) => bl.Status === "Active");
  const totalBilled = activeBills.reduce((s, bl) => s + (Number(bl.GrandTotal) || 0), 0);
  const openTickets = ticketRows.filter((t) => !["Closed", "Resolved"].includes(t.Status));

  const INR = (n: number | null | undefined) =>
    `\u20B9${(Number(n) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  if (isLoading) return <Page><Loading /></Page>;
  if (error || !customer) return <Page><ErrorText error={error || "Confirmed booking not found."} /></Page>;

  const unit = [customer.BlockName, customer.UnitNo].filter(Boolean).join(" / ") || "—";
  const displayName = customerName ?? customer.CustomerName ?? "Customer";
  const initial = displayName.trim().split(/\s+/).map((p) => p[0]).join("").toUpperCase().slice(0, 2) || "?";

  return (
    <Page gap={12}>
      <HeroSurface padding={18}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
          <AccentAvatar text={initial} size={52} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: onHero.primary, fontSize: 18, fontFamily: fonts.heading.semibold, letterSpacing: -0.3 }}>
              {displayName}
            </Text>
            <Text numberOfLines={1} style={{ color: onHero.secondary, fontSize: 12.5, fontFamily: fonts.body.regular }}>
              {joinDot(customer.BookingNo, unit)}
            </Text>
          </View>
        </View>
      </HeroSurface>

      <View style={{ flexDirection: "row", gap: 10 }}>
        <Figure label="Charges" value={String(chargeRows.length)} tone={DOMAIN_TONE.sales} />
        <Figure label="Billed" value={INR(totalBilled)} tone={DOMAIN_TONE.urgent} />
        <Figure label="Open tickets" value={String(openTickets.length)} tone={DOMAIN_TONE.afterSales} />
      </View>

      <Section title="Details" icon={Home}>
        <Kv label="Contact" value={customer.ContactNumber || "—"} />
        <Kv label="Email" value={customer.Email || "—"} />
        <Kv label="Unit" value={unit} />
        <Kv label="Project" value={customer.ProjectName || "—"} />
        {customer.ContactNumber ? (
          <View style={{ paddingTop: 6 }}><ContactKeys mobile={customer.ContactNumber} /></View>
        ) : null}
      </Section>

      <Section title="Bills" icon={Receipt}>
        {billRows.length === 0 ? (
          <Empty text="No bills raised yet." />
        ) : (
          billRows.map((bl, i) => (
            <View key={bl.Id} style={{
              flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 11,
              borderTopWidth: i === 0 ? 0 : 1, borderTopColor: b.border,
            }}>
              <View style={{ gap: 2 }}>
                <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{bl.BillNo}</Text>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{bl.BillDate ? fmtDate(bl.BillDate) : "—"}</Text>
              </View>
              <View style={{ alignItems: "flex-end", gap: 4 }}>
                <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{INR(bl.GrandTotal)}</Text>
                <Pill label={bl.Status} />
              </View>
            </View>
          ))
        )}
      </Section>

      <Section title="Service Tickets" icon={Ticket}>
        {ticketRows.length === 0 ? (
          <Empty text="No service tickets yet." />
        ) : (
          ticketRows.map((t, i) => (
            <View key={t.Id} style={{ paddingVertical: 11, gap: 4, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: b.border }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textSecondary }}>{t.TicketNo}</Text>
                <Pill label={t.Status} />
                {t.Category ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{t.Category}</Text> : null}
              </View>
              <Text numberOfLines={1} style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{t.Subject}</Text>
            </View>
          ))
        )}
      </Section>
    </Page>
  );
}

