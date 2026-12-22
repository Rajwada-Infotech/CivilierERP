// Residence Showcase — Quiet-Luxury Homeowner Companion:
// Architectural Masthead with unit specs, Site Photo / Gradient Hero Cover with Dual Investment & Build Rings,
// Priority Alerts, Connected Path-to-Possession Track, Site Photography Reel, & Apple HIG Grouped Dossier.
import { useState } from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQueries, useQuery } from "@tanstack/react-query";
import { LinearGradient } from "expo-linear-gradient";
import {
  Building2, Camera, Check, CheckCircle2, ChevronRight, FileSignature, FileText,
  Radio, Receipt, ShieldAlert, UserCheck, type LucideIcon,
} from "lucide-react-native";
import { contrastInk, useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { isPastDue, moneyView, portal, type PortalApplication, type Timeline } from "@/api/customerPortalApi";
import { useCustomer } from "@/customer/CustomerContext";
import { useNeedsYou } from "@/customer/todo";
import {
  ActionBanner, AuthSiteImage, Bar, ErrorText, GlassSheen, HeroSurface, Loading, Muted,
  Page, Ring, Section, Tap, ago, displayName, fmtDate, money, smoothLayout, useCardStyle, useOnHero,
} from "@/customer/ui";
import type { CustomerStackParamList } from "@/navigation/CustomerStack";
import { openCustomerScreen } from "@/navigation/navigationRef";

type Nav = NativeStackNavigationProp<CustomerStackParamList>;
type RouteName = keyof CustomerStackParamList;

function greetingWord() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function cardList(homes: PortalApplication[], past: PortalApplication[]) {
  const order = (a: PortalApplication) => (a.Lifecycle === "Home" ? 0 : 1);
  return [...[...homes].sort((a, b) => order(a) - order(b)), ...past.filter((a) => a.BookingId)];
}

function SplitProgressBar({ paidPct, verifyingPct, duePct }: { paidPct: number; verifyingPct: number; duePct: number }) {
  const b = useBrand();
  const clampedPaid = Math.max(0, Math.min(100, paidPct));
  const clampedVer = Math.max(0, Math.min(100 - clampedPaid, verifyingPct));
  const clampedDue = Math.max(0, Math.min(100 - clampedPaid - clampedVer, duePct));
  const rest = Math.max(0, 100 - clampedPaid - clampedVer - clampedDue);
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: b.surfaceGlass, flexDirection: "row", overflow: "hidden", gap: 2 }}>
      {clampedPaid > 0 ? <View style={{ flex: clampedPaid, backgroundColor: b.success, borderRadius: 3 }} /> : null}
      {clampedVer > 0 ? <View style={{ flex: clampedVer, backgroundColor: b.warning, borderRadius: 3 }} /> : null}
      {clampedDue > 0 ? <View style={{ flex: clampedDue, backgroundColor: b.danger, borderRadius: 3 }} /> : null}
      {rest > 0 ? <View style={{ flex: rest }} /> : null}
    </View>
  );
}

function ResidenceCoverCard({
  a,
  t,
  onOpenPayments,
  onOpenConstruction,
  onOpenBooking,
}: {
  a: PortalApplication;
  t?: Timeline;
  onOpenPayments: () => void;
  onOpenConstruction: () => void;
  onOpenBooking: () => void;
}) {
  const brand = useBrand();
  const hero = useOnHero();
  const id = a.ApplicationId;
  const statement = useQuery({ queryKey: ["portal-money", id], queryFn: () => portal.money(id), enabled: !!a.BookingId });
  const localTimeline = useQuery({ queryKey: ["portal-timeline", id], queryFn: () => portal.timeline(id), enabled: !t && !!id });
  const tl = t || localTimeline.data;

  const v = moneyView(statement.data);
  const past = a.Lifecycle === "Past";
  const project = displayName(a.ProjectName || a.InterestedProject) || (a.BookingId ? "Your Residence" : "Your Application");
  const kind = statement.data?.booking?.IsPlotSale ? "Plot" : "Unit";
  const line = a.BookingNo
    ? [a.UnitNo ? `${kind} ${a.UnitNo}` : null, `Booking ${a.BookingNo}`].filter(Boolean).join(" · ")
    : `Application ${a.ApplicationNo}`;
  const tag = a.IsCoApplicant ? "Joint applicant" : a.StateLabel;
  const verPct = v.total > 0 ? Math.round((v.verifying / v.total) * 100) : 0;
  const overPct = v.overdue && v.total > 0 ? Math.round((v.nextAmount / v.total) * 100) : 0;

  const photos = tl?.sitePhotos || [];
  const leadPhoto = photos[0];
  const buildUnit = tl?.constructionProgress?.unit;
  const buildPct = buildUnit?.pct ?? null;
  const activeWork = buildUnit?.allDone
    ? "Complete"
    : buildUnit?.now?.[0]?.name || tl?.siteNotes?.[0]?.Stage || "On schedule";

  return (
    <HeroSurface padding={0}>
      {/* Visual Cover Strip — Authenticated Photo when available, clean Editorial Header Band otherwise */}
      {leadPhoto && a.BookingId ? (
        <Tap onPress={onOpenConstruction} style={({ pressed }) => ({ opacity: pressed ? 0.92 : 1 })}>
          <View style={{ height: 158, position: "relative", overflow: "hidden" }}>
            <AuthSiteImage appId={id} photoId={leadPhoto.id} />
            <LinearGradient
              colors={["rgba(10,11,14,0.12)", "rgba(10,11,14,0.48)", "rgba(10,11,14,0.92)"]}
              style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
            />
            <View style={{ position: "absolute", top: 12, left: 14, right: 14, flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <View style={{
                flexDirection: "row", alignItems: "center", gap: 6,
                paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999,
                backgroundColor: "rgba(12,13,18,0.68)", borderWidth: 1, borderColor: "rgba(255,255,255,0.18)",
              }}>
                <Camera size={12} color={brand.accent} />
                <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: "#FFFFFF" }}>
                  {fmtDate(leadPhoto.day || leadPhoto.at)}
                </Text>
              </View>
              {photos.length > 1 ? (
                <View style={{
                  flexDirection: "row", alignItems: "center", gap: 3,
                  paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999,
                  backgroundColor: "rgba(12,13,18,0.68)", borderWidth: 1, borderColor: "rgba(255,255,255,0.18)",
                }}>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: brand.accent }}>{photos.length} photos</Text>
                  <ChevronRight size={12} color={brand.accent} />
                </View>
              ) : null}
            </View>
            <View style={{ position: "absolute", bottom: 12, left: 16, right: 16, flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={{ fontSize: 19, fontFamily: fonts.heading.bold, color: "#FFFFFF", letterSpacing: -0.4 }}>
                  {project}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: "rgba(255,255,255,0.82)" }}>
                  {line}
                </Text>
              </View>
              {tag ? (
                <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.16)", borderWidth: 1, borderColor: "rgba(255,255,255,0.25)" }}>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: "#FFFFFF" }}>{tag}</Text>
                </View>
              ) : null}
            </View>
          </View>
        </Tap>
      ) : (
        <Tap onPress={onOpenBooking} style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}>
          <LinearGradient
            colors={
              brand.isDark
                ? [`${brand.accent}22`, "rgba(20,21,26,0.0)"]
                : [`${brand.accent}18`, "rgba(255,255,255,0.0)"]
            }
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={{
              paddingHorizontal: 18,
              paddingTop: 18,
              paddingBottom: 14,
              borderBottomWidth: 1,
              borderBottomColor: brand.border,
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
            }}
          >
            <View style={{
              width: 44, height: 44, borderRadius: 14,
              backgroundColor: brand.accentSoft, borderWidth: 1, borderColor: brand.accentBorder,
              alignItems: "center", justifyContent: "center",
            }}>
              <Building2 size={21} color={brand.accent} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text numberOfLines={1} style={{ fontSize: 18.5, fontFamily: fonts.heading.bold, color: hero.primary, letterSpacing: -0.4 }}>
                {project}
              </Text>
              <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.body.regular, color: hero.secondary }}>
                {line}
              </Text>
            </View>
            {tag ? (
              <View style={{ borderRadius: 999, paddingHorizontal: 11, paddingVertical: 5, backgroundColor: hero.glass, borderWidth: 1, borderColor: brand.border }}>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: hero.primary }}>{tag}</Text>
              </View>
            ) : (
              <ChevronRight size={17} color={hero.secondary} />
            )}
          </LinearGradient>
        </Tap>
      )}

      {/* Telemetry & Action Footer */}
      <View style={{ padding: 18, gap: 16 }}>
        {a.BookingId ? (
          statement.isLoading ? (
            <View style={{ height: 94 }} />
          ) : !statement.data ? (
            <ErrorText error={statement.error} />
          ) : (
            <View style={{ gap: 14 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
                {/* Equity / Payment Ring & Value */}
                <Tap onPress={onOpenPayments} style={({ pressed }) => ({ flex: 1.15, flexDirection: "row", alignItems: "center", gap: 12, opacity: pressed ? 0.78 : 1 })}>
                  {!v.closed ? (
                    <Ring pct={v.pct} size={74} stroke={7} track={hero.glass}>
                      <Text style={{ fontSize: 16.5, fontFamily: fonts.heading.bold, color: hero.primary, letterSpacing: -0.4 }}>{v.pct}%</Text>
                      <Text style={{ fontSize: 9.5, fontFamily: fonts.body.medium, color: hero.secondary }}>paid</Text>
                    </Ring>
                  ) : null}
                  <View style={{ flex: 1, gap: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, letterSpacing: 0.6, textTransform: "uppercase", color: hero.secondary }}>
                      {v.closed ? "Total paid" : "Paid so far"}
                    </Text>
                    <Text adjustsFontSizeToFit numberOfLines={1} style={{ fontSize: 23, fontFamily: fonts.heading.bold, letterSpacing: -0.6, color: hero.primary, fontVariant: ["tabular-nums"] }}>
                      {money(v.paid)}
                    </Text>
                    <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: hero.secondary }}>
                      {v.closed
                        ? "Nothing of yours is left on it"
                        : v.balance > 0 ? `${money(v.balance)} to go` : "Paid in full"}
                    </Text>
                  </View>
                </Tap>

                {/* Construction Ring (when build telemetry exists) */}
                {buildPct != null && !past ? (
                  <Tap
                    onPress={onOpenConstruction}
                    style={({ pressed }) => ({
                      alignItems: "center", justifyContent: "center", gap: 4,
                      paddingLeft: 12, borderLeftWidth: 1, borderLeftColor: brand.border,
                      minWidth: 94, opacity: pressed ? 0.78 : 1,
                    })}
                  >
                    <Ring pct={buildPct} size={62} stroke={6} color={brand.success} track={hero.glass}>
                      <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.bold, color: brand.success }}>{buildPct}%</Text>
                    </Ring>
                    <Text numberOfLines={1} style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: hero.primary, maxWidth: 90 }}>
                      Built
                    </Text>
                    <Text numberOfLines={1} style={{ fontSize: 10.5, fontFamily: fonts.body.regular, color: hero.secondary, maxWidth: 90 }}>
                      {activeWork}
                    </Text>
                  </Tap>
                ) : null}
              </View>

              {v.verifying > 0 && !v.closed ? (
                <Text style={{ fontSize: 12, fontFamily: fonts.heading.medium, color: brand.warning }}>
                  + {money(v.verifying)} being verified
                </Text>
              ) : null}

              {!v.closed ? <SplitProgressBar paidPct={v.pct} verifyingPct={verPct} duePct={overPct} /> : null}
            </View>
          )
        ) : (
          <View style={{ gap: 10 }}>
            <Text style={{ fontSize: 14, lineHeight: 20, fontFamily: fonts.body.regular, color: hero.secondary }}>
              Your booking details and payment plan will appear here once your unit is confirmed.
            </Text>
            {(tl?.holds || []).map((h) => (
              <View key={h.Id} style={{ borderRadius: 14, padding: 12, backgroundColor: hero.glass, borderWidth: 1, borderColor: brand.border, gap: 2 }}>
                <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: hero.primary }}>
                  {h.EntityType === "Parking" ? `Parking slot ${h.SlotNo || ""}`.trim() : `Unit ${h.UnitName || ""}`.trim()} is held for you
                </Text>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: hero.secondary }}>
                  Until {fmtDate(h.HoldUntil)} · complete booking before expiry
                </Text>
              </View>
            ))}
          </View>
        )}

        {a.BookingId && statement.data ? (
          <Tap
            onPress={onOpenPayments}
            style={({ pressed }) => ({
              flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 16, padding: 13,
              backgroundColor: hero.glass, borderWidth: 1,
              borderColor: v.overdue ? `${brand.danger}55` : brand.border, opacity: pressed ? 0.78 : 1,
            })}
          >
            {past || v.closed ? (
              <Text style={{ flex: 1, fontSize: 14, fontFamily: fonts.heading.semibold, color: hero.primary }}>See all payments & receipts</Text>
            ) : v.next ? (
              <View style={{ flex: 1, gap: 1 }}>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: hero.secondary }}>
                  Next instalment{v.next.dueDate ? ` · due ${fmtDate(v.next.dueDate)}` : ""}
                  {v.overdue ? <Text style={{ fontFamily: fonts.heading.semibold, color: brand.danger }}> · Overdue</Text> : null}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: hero.primary, fontVariant: ["tabular-nums"] }}>
                  {money(v.nextAmount)}{" "}
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: hero.secondary }}>· {v.next.name}</Text>
                </Text>
              </View>
            ) : (
              <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                <CheckCircle2 size={17} color={brand.success} />
                <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: hero.primary }}>No payment due right now</Text>
              </View>
            )}
            <ChevronRight size={17} color={hero.secondary} />
          </Tap>
        ) : null}
      </View>
    </HeroSurface>
  );
}

function PortfolioHero({ live, onOpenPayments }: { live: PortalApplication[]; onOpenPayments: (id: number) => void }) {
  const brand = useBrand();
  const hero = useOnHero();
  const results = useQueries({ queries: live.map((a) => ({ queryKey: ["portal-money", a.ApplicationId], queryFn: () => portal.money(a.ApplicationId) })) });
  const ready = results.every((r) => r.data);
  // One home that couldn't load would make the totals wrong, so no totals are shown then.
  const failed = results.find((r) => r.error && !r.data);
  const views = results.map((r, i) => ({ a: live[i], v: moneyView(r.data) }));
  const paid = views.reduce((n, x) => n + x.v.paid, 0);
  const total = views.reduce((n, x) => n + x.v.total, 0);
  const toGo = views.reduce((n, x) => n + x.v.balance, 0);
  const verifying = views.reduce((n, x) => n + x.v.verifying, 0);
  const pct = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0;
  const verPct = total > 0 ? Math.round((verifying / total) * 100) : 0;
  const soonest = views.filter((x) => x.v.next)
    .sort((x, y) => new Date(x.v.next?.dueDate || "9999-12-31").getTime() - new Date(y.v.next?.dueDate || "9999-12-31").getTime())[0];

  return (
    <HeroSurface>
      <View style={{ gap: 16 }}>
        <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, letterSpacing: 1.4, textTransform: "uppercase", color: brand.accent }}>
          {live.length ? `Your homes · ${live.length}` : "Your homes"}
        </Text>
        {failed ? <ErrorText error={failed.error} /> : !ready ? <View style={{ height: 94 }} /> : (
          <View style={{ gap: 14 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 18 }}>
              <Ring pct={pct} size={86} stroke={8} track={hero.glass}>
                <Text style={{ fontSize: 20, fontFamily: fonts.heading.bold, color: hero.primary, letterSpacing: -0.5 }}>{pct}%</Text>
                <Text style={{ fontSize: 10.5, fontFamily: fonts.body.medium, color: hero.secondary }}>paid</Text>
              </Ring>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: hero.secondary }}>Paid across your homes</Text>
                <Text adjustsFontSizeToFit numberOfLines={1} style={{ fontSize: 25, fontFamily: fonts.heading.bold, letterSpacing: -0.6, color: hero.primary, fontVariant: ["tabular-nums"] }}>
                  {money(paid)}
                </Text>
                <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: hero.secondary }}>
                  {toGo > 0 ? `${money(toGo)} still to pay` : "Nothing left to pay"}
                </Text>
                {verifying > 0 ? <Text style={{ fontSize: 12, fontFamily: fonts.heading.medium, color: brand.warning }}>+ {money(verifying)} being verified</Text> : null}
              </View>
            </View>
            <SplitProgressBar paidPct={pct} verifyingPct={verPct} duePct={soonest?.v.overdue ? 6 : 0} />
          </View>
        )}
        {ready && live.length ? (
          <Tap
            onPress={() => onOpenPayments((soonest?.a || live[0]).ApplicationId)}
            style={({ pressed }) => ({
              flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 16, padding: 13,
              backgroundColor: hero.glass, borderWidth: 1, borderColor: brand.border, opacity: pressed ? 0.78 : 1,
            })}
          >
            {soonest?.v.next ? (
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: hero.secondary }}>
                  Next payment · {soonest.a.UnitNo || soonest.a.ApplicationNo}{soonest.v.next.dueDate ? ` · due ${fmtDate(soonest.v.next.dueDate)}` : ""}
                  {soonest.v.overdue ? <Text style={{ fontFamily: fonts.heading.semibold, color: brand.danger }}> · Overdue</Text> : null}
                </Text>
                <Text style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: hero.primary, fontVariant: ["tabular-nums"] }}>
                  {money(soonest.v.nextAmount)}{" "}
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: hero.secondary }}>· {soonest.v.next.name}</Text>
                </Text>
              </View>
            ) : (
              <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
                <CheckCircle2 size={18} color={brand.success} />
                <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: hero.primary }}>All residences up to date</Text>
              </View>
            )}
            <ChevronRight size={17} color={hero.secondary} />
          </Tap>
        ) : null}
      </View>
    </HeroSurface>
  );
}

function BookingRow({ a, first, onOpen }: { a: PortalApplication; first: boolean; onOpen: () => void }) {
  const brand = useBrand();
  const id = a.ApplicationId;
  const statement = useQuery({ queryKey: ["portal-money", id], queryFn: () => portal.money(id), enabled: !!a.BookingId });
  const v = moneyView(statement.data);
  const s = statement.data;
  const past = a.Lifecycle === "Past";
  const kind = s?.booking?.IsPlotSale ? "Plot" : "Unit";
  const project = displayName(a.ProjectName || a.InterestedProject) || (a.BookingId ? "Your residence" : `Application ${a.ApplicationNo}`);
  const code = a.BookingNo ? [a.UnitNo ? `${kind} ${a.UnitNo}` : null, a.BookingNo].filter(Boolean).join(" · ") : `Application ${a.ApplicationNo}`;
  const right = past ? a.StateLabel || "Ended" : !a.BookingId ? "Preparing" : !s ? "" : `${v.pct}%`;
  const sub = past
    ? (s ? [`${money(v.paid)} paid`, s.totals.refunded > 0 ? `${money(s.totals.refunded)} refunded` : null].filter(Boolean).join(" · ") : null)
    : !a.BookingId ? "Becomes a booking once confirmed"
    : statement.error && !s ? "Couldn't load"
    : s ? [v.balance > 0 ? `${money(v.balance)} remaining` : "Settled", v.next ? `next ${money(v.nextAmount)}` : null].filter(Boolean).join(" · ") : null;

  return (
    <Tap
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={`${project}, ${code}, ${right}`}
      style={({ pressed }) => ({ paddingVertical: 14, gap: 8, borderTopWidth: first ? 0 : 1, borderTopColor: brand.border, opacity: pressed ? 0.65 : 1 })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={{ fontSize: 16, fontFamily: fonts.heading.semibold, letterSpacing: -0.2, color: past ? brand.textSecondary : brand.textPrimary }}>
            {project}
          </Text>
          <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: brand.textFaint }}>{code}</Text>
        </View>
        <Text style={{
          fontSize: past || !a.BookingId ? 13 : 17, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"],
          color: past ? brand.textFaint : !a.BookingId ? brand.textSecondary : v.pct >= 100 ? brand.success : brand.accent,
        }}>
          {right}
        </Text>
        <ChevronRight size={17} color={brand.textFaint} />
      </View>
      {a.BookingId && !past && s ? <Bar pct={v.pct} color={v.pct >= 100 ? brand.success : undefined} /> : null}
      {sub ? <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.body.regular, color: brand.textSecondary }}>{sub}</Text> : null}
    </Tap>
  );
}

function BookingList({ list, onOpen }: { list: PortalApplication[]; onOpen: (id: number) => void }) {
  const groups: { title: string; rows: PortalApplication[] }[] = [
    { title: "Current", rows: list.filter((a) => a.Lifecycle === "Home") },
    { title: "Being prepared", rows: list.filter((a) => a.Lifecycle === "InProgress") },
    { title: "Past", rows: list.filter((a) => a.Lifecycle === "Past") },
  ];
  const brand = useBrand();
  const card = useCardStyle();
  return (
    <View style={[card, { padding: 18, gap: 14, overflow: "hidden" }]}>
      <GlassSheen />
      {groups.filter((g) => g.rows.length).map((g) => (
        <View key={g.title} style={{ gap: 2 }}>
          <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, letterSpacing: 1.2, textTransform: "uppercase", color: brand.accent, marginBottom: 4 }}>
            {g.title} · {g.rows.length}
          </Text>
          {g.rows.map((a, i) => <BookingRow key={a.ApplicationId} a={a} first={i === 0} onOpen={() => onOpen(a.ApplicationId)} />)}
        </View>
      ))}
    </View>
  );
}

function DossierRow({
  icon: Icon,
  label,
  sub,
  badge,
  urgent,
  last,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  sub: string;
  badge?: number;
  urgent?: boolean;
  last?: boolean;
  onPress: () => void;
}) {
  const b = useBrand();
  return (
    <Tap
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${sub}`}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 13,
        paddingHorizontal: 16,
        minHeight: 62,
        backgroundColor: pressed ? b.surfaceGlass : "transparent",
      })}
    >
      <View style={{
        width: 36, height: 36, borderRadius: 11,
        backgroundColor: urgent ? b.dangerSoft : b.accentSoft,
        borderWidth: 1, borderColor: urgent ? `${b.danger}38` : b.accentBorder,
        alignItems: "center", justifyContent: "center",
      }}>
        <Icon size={17} color={urgent ? b.danger : b.accent} />
      </View>
      <View style={{
        flex: 1, minWidth: 0, gap: 2, paddingVertical: 12,
        borderBottomWidth: last ? 0 : 1, borderBottomColor: b.border,
      }}>
        <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
          {label}
        </Text>
        <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: urgent ? b.danger : b.textSecondary }}>
          {sub}
        </Text>
      </View>
      {badge && badge > 0 ? (
        <View style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: b.danger, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: contrastInk(b.danger), fontSize: 11, fontFamily: fonts.heading.semibold }}>{badge}</Text>
        </View>
      ) : null}
      <ChevronRight size={16} color={b.textFaint} />
    </Tap>
  );
}

export default function CustomerHomeScreen() {
  const brand = useBrand();
  const card = useCardStyle();
  const nav = useNavigation<Nav>();
  const { me, apps, homes, past, app, appId, setAppId, timeline, money: statement } = useCustomer();
  const { width } = useWindowDimensions();
  const [showAllSteps, setShowAllSteps] = useState(false);
  const enabled = appId != null;

  const deeds = useQuery({ queryKey: ["portal-transfer-deeds"], queryFn: portal.transferDeeds });
  const feed = useQuery({ queryKey: ["portal-activity", appId], queryFn: () => portal.activity(appId as number), enabled });
  const maint = useQuery({ queryKey: ["portal-maint-bills", appId], queryFn: () => portal.maintenanceBills(appId as number), enabled });
  const tickets = useQuery({ queryKey: ["portal-tickets", appId], queryFn: () => portal.tickets(appId as number), enabled });
  const needs = useNeedsYou();

  const t = timeline.data;
  const latest = [...(feed.data || [])].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())[0];

  if (apps.isLoading) return <Page><Loading /></Page>;
  if (apps.error) return <Page><ErrorText error={apps.error} /></Page>;
  if (!apps.data?.length) {
    return <Page><Muted>No application is linked to this account yet. Please contact our sales office.</Muted></Page>;
  }

  const isPast = app?.Lifecycle === "Past";
  const cards = cardList(homes, past);
  const liveBooked = homes.filter((a) => a.Lifecycle === "Home" && a.BookingId);
  const multi = cards.length > 1;
  const steps = t?.booking ? t.journey || [] : [];
  const doneCount = steps.filter((s) => s.state === "done").length;
  const current = steps.find((s) => s.state === "current");

  const deedTodo = (deeds.data || []).reduce((n, v) => n + v.todo, 0);
  const activeBills = (maint.data || []).filter((x) => x.Status === "Active");
  const overdueBills = activeBills.filter((x) => isPastDue(x.DueDate)).length;
  const openTickets = (tickets.data || []).filter((x) => x.Status !== "Resolved" && x.Status !== "Closed").length;
  const needsItems = needs.data || [];
  const docBadge = (needs.data || []).filter((x) => x.route === "CustomerDocuments").length;

  const firstName = displayName(me.data?.Name || app?.ApplicantName).split(" ")[0];
  const loading = timeline.isLoading || statement.isLoading;
  const go = (r: RouteName, params?: object) => openCustomerScreen(r, params, nav.navigate as never);

  const bSpecs = t?.booking;
  const specSummary = [
    bSpecs?.UnitType,
    bSpecs?.AreaSqFt ? `${bSpecs.AreaSqFt} sq.ft` : null,
    bSpecs?.FloorNo != null ? `Floor ${bSpecs.FloorNo}` : null,
    bSpecs?.Facing ? `${bSpecs.Facing} facing` : null,
  ].filter(Boolean).join(" · ");

  const photos = t?.sitePhotos || [];
  const photoCardW = Math.min(214, Math.round((width - 60) * 0.56));

  return (
    <Page onRefresh={() => Promise.all([apps.refetch(), timeline.refetch(), statement.refetch(), me.refetch(), deeds.refetch(), feed.refetch(), needs.refetch(), maint.refetch(), tickets.refetch()])}>
      {/* Editorial Residence Masthead — airy typographic focal anchor directly on canvas */}
      <View style={{ gap: 6, paddingHorizontal: 2, paddingTop: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, letterSpacing: 1.5, textTransform: "uppercase", color: brand.accent }}>
            {greetingWord()} · {new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
          </Text>
          {openTickets > 0 ? (
            <Tap onPress={() => go("CustomerRequests")}
              style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: brand.accentSoft, borderWidth: 1, borderColor: brand.accentBorder }}>
              <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: brand.accent }}>
                {openTickets} open ticket{openTickets > 1 ? "s" : ""}
              </Text>
            </Tap>
          ) : null}
        </View>

        <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 32, lineHeight: 37, fontFamily: fonts.heading.bold, letterSpacing: -0.9, color: brand.textPrimary }}>
          {firstName || "Welcome"}
        </Text>

        <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.body.regular, color: brand.textSecondary }}>
          {multi
            ? "All your homes, in one place"
            : specSummary || (isPast
              ? `${app?.StateLabel || "Past booking"} · kept for your records`
              : current
                ? `Next step · ${current.label}`
                : steps.length ? "Every step is done. Welcome home" : "Your home portal")}
        </Text>
      </View>

      {/* Primary Hero Cover */}
      {multi ? (
        <>
          {liveBooked.length ? (
            <PortfolioHero
              live={liveBooked}
              onOpenPayments={(id) => { if (id !== appId) setAppId(id); go("CustomerPayments"); }}
            />
          ) : null}
          <BookingList list={cards} onOpen={(id) => { if (id !== appId) setAppId(id); go("CustomerBooking"); }} />
        </>
      ) : app ? (
        <ResidenceCoverCard
          a={app}
          t={t}
          onOpenPayments={() => go("CustomerPayments")}
          onOpenConstruction={() => go("CustomerConstruction")}
          onOpenBooking={() => go("CustomerBooking")}
        />
      ) : null}

      {app?.IsCoApplicant && !multi ? (
        <Muted>You are a joint applicant. The main applicant completes actions; you can view everything.</Muted>
      ) : null}

      {/* Needs Your Action */}
      {needsItems.length > 0 ? (
        <Section
          title="Needs your action"
          right={
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <ShieldAlert size={14} color={brand.accent} />
              <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: brand.accent }}>{needsItems.length} item{needsItems.length > 1 ? "s" : ""}</Text>
            </View>
          }
        >
          <View style={{ gap: 10 }}>
            {needsItems.map((x, idx) => (
              <ActionBanner
                key={`${x.applicationId}-${x.kind}-${idx}`}
                title={x.label}
                sub={x.sub || undefined}
                tone={x.urgent ? "red" : "gold"}
                cta="Review"
                onPress={() => {
                  if (x.applicationId && x.applicationId !== appId) setAppId(x.applicationId);
                  go(x.route);
                }}
              />
            ))}
          </View>
        </Section>
      ) : null}

      {/* Connected Journey Track */}
      {!loading && steps.length > 0 && !isPast ? (
        <Section
          title={multi && app?.UnitNo ? `Your journey · ${app.UnitNo}` : "Your journey"}
          right={
            <Tap onPress={() => { smoothLayout(); setShowAllSteps((v) => !v); }} hitSlop={8}>
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: brand.accent }}>
                {showAllSteps ? "Compact" : `${doneCount} of ${steps.length} done`}
              </Text>
            </Tap>
          }
        >
          {showAllSteps ? (
            <View style={[card, { padding: 18, overflow: "hidden" }]}>
              <GlassSheen />
              {steps.map((s, i) => {
                const done = s.state === "done";
                const curr = s.state === "current";
                return (
                  <View key={s.label} style={{ flexDirection: "row", gap: 14 }}>
                    <View style={{ alignItems: "center" }}>
                      <View style={{
                        width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center",
                        backgroundColor: done ? brand.accent : curr ? brand.accentSoft : brand.surfaceGlass,
                        borderWidth: curr ? 1.5 : 0, borderColor: brand.accent,
                      }}>
                        {done ? <Check size={12} color={brand.accentInk} strokeWidth={3} /> : curr ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: brand.accent }} /> : null}
                      </View>
                      {i < steps.length - 1 ? <View style={{ width: 2, flex: 1, minHeight: 16, backgroundColor: done ? brand.accent : brand.surfaceGlass }} /> : null}
                    </View>
                    <View style={{ flex: 1, paddingBottom: 14, paddingTop: 1, gap: 2 }}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                        <Text style={{ flex: 1, fontSize: 14.5, fontFamily: curr ? fonts.heading.semibold : fonts.body.medium, color: done || curr ? brand.textPrimary : brand.textFaint }}>
                          {s.label}
                        </Text>
                        {done && s.at ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: brand.textSecondary }}>{fmtDate(s.at)}</Text> : null}
                      </View>
                      {curr && s.hint ? <Text style={{ fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: brand.textSecondary }}>{s.hint}</Text> : null}
                    </View>
                  </View>
                );
              })}
            </View>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingVertical: 2, paddingRight: 8 }}>
              {steps.map((s, idx) => {
                const done = s.state === "done";
                const curr = s.state === "current";
                const isLast = idx === steps.length - 1;
                return (
                  <View key={s.label} style={{ width: 132, gap: 8 }}>
                    <View style={{ flexDirection: "row", alignItems: "center" }}>
                      <View style={{
                        width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center",
                        backgroundColor: done ? brand.success : curr ? brand.accent : brand.surfaceGlass,
                        borderWidth: curr ? 2 : 1, borderColor: curr ? brand.accentBorder : brand.border,
                      }}>
                        {done ? <Check size={12} color={contrastInk(brand.success)} strokeWidth={3} /> : curr ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: brand.accentInk }} /> : <Text style={{ fontSize: 10, fontFamily: fonts.heading.semibold, color: brand.textFaint }}>{idx + 1}</Text>}
                      </View>
                      {!isLast ? (
                        <View style={{ flex: 1, height: 2, backgroundColor: done ? brand.success : brand.border }} />
                      ) : null}
                    </View>
                    <View style={{ paddingRight: 12, gap: 2 }}>
                      <Text numberOfLines={2} style={{
                        fontSize: 13, lineHeight: 17,
                        fontFamily: curr ? fonts.heading.semibold : fonts.body.medium,
                        color: done || curr ? brand.textPrimary : brand.textFaint,
                      }}>
                        {s.label}
                      </Text>
                      <Text numberOfLines={1} style={{ fontSize: 11, fontFamily: fonts.body.regular, color: curr ? brand.accent : brand.textFaint }}>
                        {done && s.at ? fmtDate(s.at) : curr ? "Now" : "Later"}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          )}
        </Section>
      ) : null}

      {/* Latest Site Photography Reel */}
      {photos.length > 0 && appId != null ? (
        <Section
          title="Photos from site"
          right={
            <Tap onPress={() => go("CustomerConstruction")} hitSlop={8}>
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: brand.accent }}>See all ({photos.length})</Text>
            </Tap>
          }
        >
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingRight: 4 }}>
            {photos.slice(0, 6).map((p) => (
              <Tap
                key={p.id}
                onPress={() => go("CustomerConstruction")}
                style={({ pressed }) => ({
                  ...card,
                  width: photoCardW,
                  borderRadius: 20,
                  overflow: "hidden",
                  opacity: pressed ? 0.85 : 1,
                })}
              >
                <View style={{ height: 118, backgroundColor: brand.surfaceGlass }}>
                  <AuthSiteImage appId={appId} photoId={p.id} />
                </View>
                <View style={{ padding: 11, gap: 2, overflow: "hidden" }}>
                  <GlassSheen />
                  <Text numberOfLines={1} style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>
                    {p.activity}
                  </Text>
                  <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: brand.textSecondary }}>
                    {[p.room || p.work, fmtDate(p.day || p.at)].filter(Boolean).join(" · ")}
                  </Text>
                </View>
              </Tap>
            ))}
          </ScrollView>
        </Section>
      ) : null}

      {/* Apple Grouped Papers & Services Panel */}
      <Section title="Your papers & services">
        <View style={[card, { overflow: "hidden" }]}>
          <GlassSheen />
          <DossierRow
            icon={Receipt}
            label="Bills & electricity"
            sub={maint.error && !maint.data ? "Couldn't load" : overdueBills > 0 ? `${overdueBills} bill${overdueBills > 1 ? "s" : ""} overdue` : activeBills.length > 0 ? `${activeBills.length} active bills` : "No unpaid bills"}
            badge={overdueBills}
            urgent={overdueBills > 0}
            onPress={() => go("CustomerBills")}
          />
          <DossierRow
            icon={FileText}
            label="Agreement & papers"
            sub={docBadge > 0 ? `${docBadge} paper${docBadge > 1 ? "s" : ""} need your attention` : app?.AgreementStatus ? `Status · ${app.AgreementStatus}` : "Your agreement and uploaded papers"}
            badge={docBadge}
            urgent={docBadge > 0}
            onPress={() => go("CustomerDocuments")}
          />
          <DossierRow
            icon={Building2}
            label="My bookings & home"
            sub={[app?.UnitNo || app?.ApplicationNo, specSummary || "Size, price & welcome steps"].filter(Boolean).join(" · ")}
            onPress={() => go("CustomerBooking")}
          />
          <DossierRow
            icon={FileSignature}
            label="Transfer deed"
            sub={deedTodo > 0 ? `${deedTodo} step${deedTodo > 1 ? "s" : ""} waiting for you` : deeds.data?.length ? `${deeds.data.length} transfer record${deeds.data.length > 1 ? "s" : ""}` : "Ownership transfer & registration"}
            badge={deedTodo}
            onPress={() => go("CustomerTransferDeed")}
          />
          {bSpecs?.LookedAfterBy ? (
            <DossierRow
              icon={UserCheck}
              label={`Looked after by ${bSpecs.LookedAfterBy}`}
              sub="Ask a question or report a problem"
              onPress={() => go("CustomerRequests")}
            />
          ) : null}
          <DossierRow
            icon={Radio}
            label="Latest update"
            sub={latest ? `${latest.title} · ${ago(latest.at)}` : "All updates log here"}
            last
            onPress={() => go("CustomerActivity", { tab: "history" })}
          />
        </View>
      </Section>
    </Page>
  );
}
