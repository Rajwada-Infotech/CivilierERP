// My Profile — Customer account hub with iOS HIG Liquid Glass hero, payment & booking snapshot,
// personal & KYC details with PAN/Aadhaar reveal toggle, Key Milestones, Recent Support, & Portfolio Switcher.
import { useState } from "react";
import { Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import {
  Building2, CalendarClock, CheckCircle2, Circle, Eye, EyeOff, History, LifeBuoy, LogOut, UserRound,
} from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { useAuth } from "@/auth/AuthContext";
import { portal, moneyView } from "@/api/customerPortalApi";
import { useCustomer } from "@/customer/CustomerContext";
import {
  AccentAvatar, Bar, Button, ConfirmSheet, Divider, ErrorText, HeroSurface, ListRow, Loading, MenuGroup, Muted, Page, Panel, Pill, Row, Section, StatRow, Tap, fmtDate, money, useOnHero,
} from "@/customer/ui";
import { openCustomerScreen } from "@/navigation/navigationRef";

function maskId(v: string | null | undefined, visibleEnd = 4) {
  const s = String(v || "").trim();
  if (!s) return null;
  if (s.length <= visibleEnd) return s;
  return `${"•".repeat(Math.max(4, s.length - visibleEnd))}${s.slice(-visibleEnd)}`;
}

export default function CustomerProfileScreen() {
  const brand = useBrand();
  const hero = useOnHero();
  const { logout } = useAuth();
  const { me, app, appId, setAppId, homes, past, timeline, money: statement } = useCustomer();
  const navigation = useNavigation();
  const tickets = useQuery({ queryKey: ["portal-tickets", appId], queryFn: () => portal.tickets(appId as number), enabled: appId != null });
  const agreementQ = useQuery({ queryKey: ["portal-agreement", appId], queryFn: () => portal.agreement(appId as number), enabled: appId != null });
  const [confirmOut, setConfirmOut] = useState(false);
  const [revealKyc, setRevealKyc] = useState(false);

  const m = me.data;
  const t = timeline.data;
  const ag = agreementQ.data;
  const st = statement.data;
  const { total: totalDue, paid: totalPaid, pct } = moneyView(st);
  const ticketList = tickets.data || [];
  const openTickets = ticketList.filter((x) => x.Status !== "Resolved" && x.Status !== "Closed").length;
  const keyDates = (t?.journey || []).map((s) => ({ label: s.label, value: s.at, done: s.done }));

  const initials = (name?: string) =>
    (name ?? "?").split(" ").filter(Boolean).map((n) => n[0]).join("").toUpperCase().slice(0, 2);

  return (
    <Page onRefresh={() => Promise.all([me.refetch(), timeline.refetch(), statement.refetch(), tickets.refetch(), agreementQ.refetch()])}>
      <HeroSurface>
        <View style={{ alignItems: "center", gap: 10 }}>
          <AccentAvatar text={initials(m?.Name)} size={78} />
          <View style={{ alignItems: "center", gap: 3 }}>
            <Text style={{ fontSize: 22, fontFamily: fonts.heading.semibold, color: hero.primary, letterSpacing: -0.3 }}>{m?.Name || "—"}</Text>
            {m?.CustomerNo ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: hero.secondary }}>Customer #{m.CustomerNo}</Text> : null}
          </View>
          {app?.UnitNo || app?.ProjectName ? (
            <View style={{ paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999, backgroundColor: hero.glass, borderWidth: 1, borderColor: brand.border }}>
              <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.medium, color: hero.primary }}>
                {[app.UnitNo || app.ApplicationNo, app.ProjectName || app.InterestedProject].filter(Boolean).join(" · ")}
              </Text>
            </View>
          ) : null}
        </View>
      </HeroSurface>

      {t?.booking ? (
        <StatRow items={[
          { label: "Paid", value: `${pct}%`, gold: true, sub: st?.booking?.Closed ? "Closed" : `${money(totalPaid)} paid`, onPress: () => openCustomerScreen("CustomerPayments", undefined, navigation.navigate as never) },
          { label: "Open requests", value: String(openTickets), sub: openTickets > 0 ? "Need attention" : "All clear", onPress: () => openCustomerScreen("CustomerRequests", undefined, navigation.navigate as never) },
        ]} />
      ) : null}

      {t?.booking && !st?.booking?.Closed ? (
        <Panel title="Payment Progress">
          <Bar pct={pct} />
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: brand.textSecondary }}>
            {money(totalPaid)} paid of {money(totalDue)} total
          </Text>
        </Panel>
      ) : null}

      <Panel
        title="My Details & KYC"
        icon={UserRound}
        right={ag?.PanNo || ag?.AadhaarNo ? (
          <Tap onPress={() => setRevealKyc((v) => !v)} hitSlop={8} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {revealKyc ? <EyeOff size={15} color={brand.accent} /> : <Eye size={15} color={brand.accent} />}
            <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: brand.accent }}>
              {revealKyc ? "Hide" : "Reveal"}
            </Text>
          </Tap>
        ) : undefined}
      >
        {me.isLoading ? <Loading /> : me.error ? <ErrorText error={me.error} /> : (
          <>
            <Row label="Name" value={m?.Name || "—"} />
            <Row label="Mobile" value={m?.Mobile || "—"} />
            <Row label="Email" value={m?.Email || "—"} />
            {app?.InterestedProject ? <Row label="Project" value={app.ProjectName || app.InterestedProject} /> : null}
            {m?.Address ? <Row label="Address" value={[m.Address, m.City, m.State].filter(Boolean).join(", ")} /> : null}
            {ag?.PanNo || ag?.AadhaarNo ? (
              <>
                <Divider />
                {ag.PanNo ? <Row label="PAN" value={revealKyc ? ag.PanNo : maskId(ag.PanNo, 4)} /> : null}
                {ag.AadhaarNo ? <Row label="Aadhaar" value={revealKyc ? ag.AadhaarNo : maskId(ag.AadhaarNo, 4)} /> : null}
              </>
            ) : null}
            <Muted>To update registered contact or KYC details, please reach out to our sales office.</Muted>
          </>
        )}
      </Panel>

      {t?.booking ? (
        <Panel title="Key Milestones" icon={CalendarClock}>
          {keyDates.map((d, i) => (
            <View key={d.label} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingTop: i ? 2 : 0 }}>
              {d.done ? <CheckCircle2 size={17} color={brand.success} /> : <Circle size={17} color={brand.textFaint} />}
              <Text style={{ flex: 1, fontSize: 14, fontFamily: fonts.body.regular, color: d.done ? brand.textPrimary : brand.textSecondary }}>{d.label}</Text>
              <Text style={{ fontSize: 13, fontFamily: d.done ? fonts.heading.semibold : fonts.body.regular, color: d.done ? brand.success : brand.textFaint }}>
                {d.value ? fmtDate(d.value) : d.done ? "Done" : "Pending"}
              </Text>
            </View>
          ))}
        </Panel>
      ) : null}

      {ticketList.length > 0 ? (
        <Panel
          title="Recent Support"
          icon={LifeBuoy}
          right={
            <Tap onPress={() => openCustomerScreen("CustomerRequests", undefined, navigation.navigate as never)} hitSlop={8}>
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: brand.accent }}>See all ›</Text>
            </Tap>
          }
        >
          {ticketList.slice(0, 3).map((x, i) => (
            <View key={x.Id}>
              {i ? <Divider /> : null}
              <ListRow
                title={x.Subject}
                pill={<Pill label={x.Status} />}
                sub={`${x.TicketNo} · ${fmtDate(x.CreatedAt)}`}
                onPress={() => openCustomerScreen("CustomerRequests", undefined, navigation.navigate as never)}
              />
            </View>
          ))}
        </Panel>
      ) : null}

      {homes.length > 1 || past.length ? (
        <Section title="My properties">
          <MenuGroup items={homes.map((a) => ({
            key: `h${a.ApplicationId}`, icon: Building2,
            label: a.UnitNo || a.ApplicationNo,
            sub: [a.ProjectName || a.InterestedProject, a.Lifecycle === "InProgress" ? a.StateLabel : a.ApplicationId === appId ? "Showing now" : null].filter(Boolean).join(" · "),
            onPress: () => { setAppId(a.ApplicationId); openCustomerScreen("CustomerHome", undefined, navigation.navigate as never); },
          }))} />
        </Section>
      ) : null}

      {past.length ? (
        <Section title="Past properties">
          <Muted>Cancelled, sold or moved. You can still open their payments, receipts and papers.</Muted>
          <MenuGroup items={past.map((a) => ({
            key: `p${a.ApplicationId}`, icon: History, tint: brand.textSecondary,
            label: a.UnitNo || a.ApplicationNo,
            sub: [a.StateLabel, a.ProjectName || a.InterestedProject].filter(Boolean).join(" · "),
            onPress: () => { setAppId(a.ApplicationId); openCustomerScreen("CustomerPayments", undefined, navigation.navigate as never); },
          }))} />
        </Section>
      ) : null}

      <Button label="Sign Out" kind="line" icon={LogOut} onPress={() => setConfirmOut(true)} />

      <ConfirmSheet
        open={confirmOut}
        title="Sign out"
        message="You'll need your registered mobile number and password to sign back in."
        confirmLabel="Sign Out"
        destructive
        onClose={() => setConfirmOut(false)}
        onConfirm={() => { setConfirmOut(false); void logout(); }}
      />
    </Page>
  );
}
