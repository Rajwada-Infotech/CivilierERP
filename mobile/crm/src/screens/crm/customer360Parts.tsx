// Sub-views for Customer360Screen — customer identity hero, interactive booking ledger cards, aggregated receipts/invoices
// ledger, and unified chronological activity timeline, built with Apple iOS HIG grouped surfaces.
import { useMemo, useState } from "react";
import { Alert, Linking, Text, View } from "react-native";
import {
  Building2, CalendarClock, ChevronDown, ChevronRight, ChevronUp, FileText,
  Mail, MessageCircle, Pencil, Phone, Receipt, Users2, Wallet, Wrench, XCircle,
} from "lucide-react-native";
import type { Row } from "@/api/crmApi";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { formatCompactINR } from "@/utils/formatCurrency";
import {
  AccentAvatar, Bar, DOMAIN_TONE, Empty, HeroSurface, MONEY_TONE, Pill, Section, Tap,
  fmtDate, joinDot, money, statusTone, useCardStyle, useOnHero, words,
} from "./ui";

const dialDigits = (mobile: string) => {
  const d = String(mobile).replace(/\D/g, "");
  return d.length === 10 ? `91${d}` : d.replace(/^0+/, "");
};
const openUrl = (url: string) =>
  Linking.openURL(url).catch(() => Alert.alert("Can't open", "This device cannot open that action."));

export const initialsOf = (name: string) =>
  name.trim().split(/\s+/).filter(Boolean).map((p) => p[0]).join("").toUpperCase().slice(0, 2) || "?";

const isMilestoneOverdue = (m: Row) => {
  if (!m.DueDate || m.Status === "Paid" || m.Status === "Waived") return false;
  const due = new Date(String(m.DueDate)).getTime();
  return Number.isFinite(due) && due < Date.now() && Number(m.AmountDue || 0) > Number(m.AmountPaid || 0) + Number(m.HeldOnAccount || 0);
};

// ── Customer Identity Hero Card ──────────────────────────────────────────────
export function CustomerIdentityCard({
  customer,
  lead,
  liveCount,
  canEdit,
  onEdit,
}: {
  customer: Row;
  lead?: Row | null;
  liveCount: number;
  canEdit: boolean;
  onEdit: () => void;
}) {
  const b = useBrand();
  const onHero = useOnHero();
  const mobile = customer.Mobile ? String(customer.Mobile) : "";
  const email = customer.Email ? String(customer.Email).trim() : "";
  const hasPhone = mobile.replace(/\D/g, "").length >= 10;
  const location = [customer.City, customer.State].filter(Boolean).join(", ");
  const sub = joinDot(customer.CustomerNo, location);

  const actions = [
    hasPhone ? { key: "call", label: "Call", icon: Phone, tone: b.accent, onPress: () => openUrl(`tel:+${dialDigits(mobile)}`) } : null,
    hasPhone ? { key: "wa", label: "WhatsApp", icon: MessageCircle, tone: b.success, onPress: () => openUrl(`https://wa.me/${dialDigits(mobile)}`) } : null,
    email ? { key: "mail", label: "Email", icon: Mail, tone: DOMAIN_TONE.legal, onPress: () => openUrl(`mailto:${email}`) } : null,
    canEdit ? { key: "edit", label: "Edit", icon: Pencil, tone: b.textPrimary, neutral: true, onPress: onEdit } : null,
  ].filter(Boolean) as { key: string; label: string; icon: typeof Phone; tone: string; neutral?: boolean; onPress: () => void }[];

  return (
    <HeroSurface padding={18}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <AccentAvatar text={initialsOf(String(customer.CustomerName || "C"))} size={54} />
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text numberOfLines={2} style={{ flex: 1, fontSize: 19, lineHeight: 24, fontFamily: fonts.heading.semibold, letterSpacing: -0.35, color: onHero.primary }}>
              {customer.CustomerName || "Customer"}
            </Text>
            {liveCount > 0 ? (
              <Pill label={`${liveCount} Active`} tone={b.success} />
            ) : lead?.Classification ? (
              <Pill label={String(lead.Classification)} />
            ) : null}
          </View>
          {sub ? (
            <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.body.regular, color: onHero.secondary }}>
              {sub}
            </Text>
          ) : null}
          {mobile || email ? (
            <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: onHero.secondary, fontVariant: ["tabular-nums"] }}>
              {joinDot(mobile, email)}
            </Text>
          ) : null}
        </View>
      </View>

      {actions.length > 0 ? (
        <View style={{ flexDirection: "row", gap: 8, marginTop: 16, paddingTop: 14, borderTopWidth: 1, borderTopColor: b.border }}>
          {actions.map((a) => (
            <Tap
              key={a.key}
              onPress={a.onPress}
              accessibilityRole="button"
              accessibilityLabel={a.label}
              style={({ pressed }) => ({
                flex: 1,
                height: 38,
                borderRadius: 12,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                backgroundColor: a.neutral ? b.surfaceGlass : `${a.tone}1C`,
                borderWidth: 1,
                borderColor: a.neutral ? b.border : `${a.tone}32`,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <a.icon size={15} color={a.tone} />
              <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: a.tone }}>
                {a.label}
              </Text>
            </Tap>
          ))}
        </View>
      ) : null}
    </HeroSurface>
  );
}

// ── Booking Card with Inline Expandable Milestones & Ledger ──────────────────
export function Booking360Card({
  booking: bk,
  onOpenBooking,
  onPayments,
}: {
  booking: Row;
  onOpenBooking?: () => void;
  /** The web's "Payments" key: the booking's payment milestones page. */
  onPayments?: () => void;
}) {
  const b = useBrand();
  const card = useCardStyle();
  const [expanded, setExpanded] = useState(false);

  const milestones: Row[] = Array.isArray(bk.milestones) ? bk.milestones : [];
  const receipts: Row[] = Array.isArray(bk.receipts) ? bk.receipts : [];
  const invoices: Row[] = Array.isArray(bk.invoices) ? bk.invoices : [];
  const onAccount: Row[] = Array.isArray(bk.onAccount) ? bk.onAccount : [];
  const creditNotes: Row[] = Array.isArray(bk.creditNotes) ? bk.creditNotes : [];
  const brokerage: Row[] = Array.isArray(bk.brokerage) ? bk.brokerage : [];

  const bkTotal = Number(bk.GrandTotal ?? bk.TotalValue) || 0;
  const bkPaid = Number(bk.TotalPaid) || 0;
  const bkDue = Number(bk.TotalOutstanding) || 0;
  const bkOnAcc = onAccount.reduce((sum, oa) => sum + Math.max(0, Number(oa.Amount || 0) - Number(oa.AppliedAmount || 0)), 0);
  const pct = bkTotal > 0 ? Math.min(100, Math.round((bkPaid / bkTotal) * 100)) : 0;

  const overdueCount = milestones.filter(isMilestoneOverdue).length;
  const paidMsCount = milestones.filter((m) => m.Status === "Paid").length;
  const ledgerCount = milestones.length + receipts.length + invoices.length + onAccount.length + creditNotes.length + brokerage.length;

  const stages = [
    bk.AgreementStatus ? { label: "Agreement", value: words(String(bk.AgreementStatus)) } : null,
    bk.LegalMilestoneStatus ? { label: "Legal", value: String(bk.LegalMilestoneStatus) } : null,
    bk.PrePossessionStatus ? { label: "Checklist", value: words(String(bk.PrePossessionStatus)) } : null,
    bk.HandoverStatus ? { label: "Handover", value: words(String(bk.HandoverStatus)) } : null,
    Number(bk.NocTotalCount) > 0 ? { label: "NOC", value: `${Number(bk.NocTotalCount) - Number(bk.NocPendingCount || 0)}/${bk.NocTotalCount} issued` } : null,
  ].filter(Boolean) as { label: string; value: string }[];

  const stTone = bk.Status ? statusTone(b, String(bk.Status)) : { bg: b.surfaceGlass, fg: b.textSecondary };

  return (
    <View style={[card, { overflow: "hidden" }]}>
      <View style={{ padding: 16, gap: 14 }}>
        {/* Header */}
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
          <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: b.accentSoft, alignItems: "center", justifyContent: "center" }}>
            <Building2 size={19} color={b.accent} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.2 }}>
              {joinDot(bk.ProjectName, bk.UnitNo) || bk.BookingNo || "Booking"}
            </Text>
            <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>
              {joinDot(bk.BookingNo, bk.BookingDate ? fmtDate(String(bk.BookingDate)) : null, bk.ApplicationNo)}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end", gap: 4 }}>
            {bk.Status ? (
              <View style={{ borderRadius: 100, backgroundColor: stTone.bg, paddingHorizontal: 10, paddingVertical: 3.5 }}>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: stTone.fg }}>{words(String(bk.Status))}</Text>
              </View>
            ) : null}
          </View>
        </View>

        {bk.HasCancellation ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: b.dangerSoft, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 }}>
            <XCircle size={14} color={b.danger} />
            <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.danger }}>Cancellation pending</Text>
          </View>
        ) : null}

        {/* Collection progress + 3 financial figures */}
        <View style={{ backgroundColor: b.surfaceGlass, borderRadius: 16, padding: 12, gap: 10 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textSecondary }}>
              {milestones.length ? `${paidMsCount}/${milestones.length} milestones paid` : "Payment progress"}
              {overdueCount > 0 ? <Text style={{ color: b.danger, fontFamily: fonts.heading.semibold }}>{` · ${overdueCount} overdue`}</Text> : null}
            </Text>
            <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
              {pct}%
            </Text>
          </View>
          <Bar pct={pct} color={overdueCount > 0 ? b.warning : b.success} />
          <View style={{ flexDirection: "row", gap: 10, paddingTop: 2 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>Total value</Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
                {bkTotal >= 1e7 ? `₹${formatCompactINR(bkTotal, 2)}` : money(bkTotal)}
              </Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>Received</Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.success, fontVariant: ["tabular-nums"] }}>
                {bkPaid >= 1e7 ? `₹${formatCompactINR(bkPaid, 2)}` : money(bkPaid)}
              </Text>
            </View>
            <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end" }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>Outstanding</Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: bkDue > 0 ? b.warning : b.textSecondary, fontVariant: ["tabular-nums"] }}>
                {bkDue >= 1e7 ? `₹${formatCompactINR(bkDue, 2)}` : money(bkDue)}
              </Text>
            </View>
          </View>
          {bkOnAcc > 0 ? (
            <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.accent, fontVariant: ["tabular-nums"] }}>
              Includes {money(bkOnAcc)} held on account
            </Text>
          ) : null}
        </View>

        {/* Post-booking journey tiles */}
        {stages.length > 0 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {stages.map((st) => {
              const tone = statusTone(b, st.value);
              return (
                <View key={st.label} style={{ flexGrow: 1, minWidth: "45%", borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: b.surfaceGlass, gap: 2 }}>
                  <Text style={{ fontSize: 11, fontFamily: fonts.body.medium, color: b.textSecondary }}>{st.label}</Text>
                  <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: tone.fg }}>{st.value}</Text>
                </View>
              );
            })}
          </View>
        ) : null}

        {!expanded ? (
          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
            {ledgerCount > 0 ? `${ledgerCount} ledger record${ledgerCount === 1 ? "" : "s"}. Open to view.` : "No ledger records yet"}
          </Text>
        ) : null}

        {/* Actions */}
        <View style={{ flexDirection: "row", gap: 8 }}>
          {onPayments ? (
            <Tap
              onPress={onPayments}
              accessibilityRole="button"
              style={({ pressed }) => ({
                flex: 1, height: 38, borderRadius: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4,
                backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border, opacity: pressed ? 0.7 : 1,
              })}
            >
              <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Payments</Text>
              <ChevronRight size={15} color={b.textSecondary} />
            </Tap>
          ) : null}
          {ledgerCount > 0 ? (
            <Tap
              onPress={() => setExpanded((v) => !v)}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              style={({ pressed }) => ({
                flex: 1, height: 38, borderRadius: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
                backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border, opacity: pressed ? 0.7 : 1,
              })}
            >
              <CalendarClock size={14} color={b.textPrimary} />
              <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                {expanded ? "Hide plan" : `Plan & ledger (${milestones.length})`}
              </Text>
              {expanded ? <ChevronUp size={14} color={b.textSecondary} /> : <ChevronDown size={14} color={b.textSecondary} />}
            </Tap>
          ) : null}
          {onOpenBooking ? (
            <Tap
              onPress={onOpenBooking}
              accessibilityRole="button"
              style={({ pressed }) => ({
                flex: 1, height: 38, borderRadius: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4,
                backgroundColor: b.accentSoft, borderWidth: 1, borderColor: b.accentBorder, opacity: pressed ? 0.75 : 1,
              })}
            >
              <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Open booking</Text>
              <ChevronRight size={15} color={b.accent} />
            </Tap>
          ) : null}
        </View>
      </View>

      {/* Expanded inline milestones & ledger */}
      {expanded ? (
        <View style={{ borderTopWidth: 1, borderTopColor: b.border, paddingHorizontal: 16, paddingVertical: 14, gap: 14 }}>
          {milestones.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textSecondary, letterSpacing: 0.4, textTransform: "uppercase" }}>
                Payment Schedule ({milestones.length})
              </Text>
              {milestones.map((m, idx) => {
                const overdue = isMilestoneOverdue(m);
                const held = Number(m.HeldOnAccount || 0);
                const bal = Math.max(0, Number(m.AmountDue || 0) - Number(m.AmountPaid || 0) - held);
                const badgeLabel = m.MoneyStage ? words(String(m.MoneyStage)) : overdue ? "Overdue" : words(String(m.Status || "Pending"));
                const tone = overdue ? { bg: b.dangerSoft, fg: b.danger } : statusTone(b, badgeLabel);
                return (
                  <View
                    key={m.Id ?? idx}
                    style={{
                      flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 9,
                      borderBottomWidth: idx < milestones.length - 1 ? 1 : 0, borderBottomColor: b.border,
                    }}
                  >
                    <View style={{ width: 26, height: 26, borderRadius: 8, backgroundColor: tone.bg, alignItems: "center", justifyContent: "center" }}>
                      <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: tone.fg, fontVariant: ["tabular-nums"] }}>
                        {m.MilestoneNo ?? idx + 1}
                      </Text>
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text numberOfLines={1} style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                        {m.MilestoneName || `Milestone ${idx + 1}`}
                      </Text>
                      <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>
                        {joinDot(m.DueDate ? fmtDate(String(m.DueDate)) : null, m.Percent != null ? `${m.Percent}%` : null, held > 0 ? `+${money(held)} held` : null)}
                      </Text>
                    </View>
                    <View style={{ alignItems: "flex-end", gap: 2 }}>
                      <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
                        {money(bal > 0 ? bal : m.AmountDue)}
                      </Text>
                      <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: tone.fg }}>{badgeLabel}</Text>
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}

          {(
            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.textSecondary, letterSpacing: 0.4, textTransform: "uppercase" }}>
                Broker settlement ({brokerage.length})
              </Text>
              {!brokerage.length ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>No broker recorded for this booking</Text> : null}
              {brokerage.map((br, i) => (
                <View key={br.Id ?? i} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10, paddingVertical: 6 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontSize: 13.5, fontFamily: fonts.body.medium, color: b.textPrimary }}>
                      {joinDot(br.BrokerName, br.BrokerFirm)}
                    </Text>
                    <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                      {joinDot(br.RateType === "Percentage" ? `${br.RateValue}%` : money(br.RateValue), br.Status && words(String(br.Status)))}
                    </Text>
                  </View>
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
                      {money(br.ComputedAmount)}
                    </Text>
                    <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>
                      Paid {money(br.TotalPaid)}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

// ── Aggregated Ledger View (Receipts, Invoices, On-Account, Credit Notes) ────
type LedgerFilter = "all" | "receipts" | "invoices" | "onAccount" | "credits";

interface LedgerEntry {
  key: string;
  kind: Exclude<LedgerFilter, "all">;
  title: string;
  sub: string;
  date: string | null;
  sortTime: number;
  amount: number;
  tone: string;
  icon: typeof Receipt;
  status?: string;
}

export function CustomerLedgerView({ bookings, summary }: { bookings: Row[]; summary: Row }) {
  const b = useBrand();
  const [filter, setFilter] = useState<LedgerFilter>("all");

  const entries = useMemo(() => {
    const out: LedgerEntry[] = [];
    for (const bk of bookings) {
      const ref = String(bk.BookingNo || bk.UnitNo || "");
      for (const r of (Array.isArray(bk.receipts) ? bk.receipts : []) as Row[]) {
        out.push({
          key: `rc-${r.Id}`, kind: "receipts", icon: Receipt, tone: b.success,
          title: String(r.ReceiptNo || `Receipt #${r.Id}`),
          sub: joinDot(ref, r.MilestoneName || "On account", r.PaymentMode, r.DepositBankName),
          date: r.ReceivedDate ? String(r.ReceivedDate) : null,
          sortTime: r.ReceivedDate ? new Date(String(r.ReceivedDate)).getTime() : 0,
          amount: Number(r.Amount) || 0,
        });
      }
      for (const inv of (Array.isArray(bk.invoices) ? bk.invoices : []) as Row[]) {
        out.push({
          key: `inv-${inv.Id}`, kind: "invoices", icon: FileText, tone: b.accent,
          title: String(inv.InvoiceNo || `Invoice #${inv.Id}`),
          sub: joinDot(ref, inv.InvoiceType, inv.CreatedByName),
          date: inv.InvoiceDate ? String(inv.InvoiceDate) : null,
          sortTime: inv.InvoiceDate ? new Date(String(inv.InvoiceDate)).getTime() : 0,
          amount: Number(inv.Amount) || 0,
          status: inv.Status ? String(inv.Status) : undefined,
        });
      }
      for (const oa of (Array.isArray(bk.onAccount) ? bk.onAccount : []) as Row[]) {
        const bal = Math.max(0, Number(oa.Amount || 0) - Number(oa.AppliedAmount || 0));
        out.push({
          key: `oa-${oa.Id}`, kind: "onAccount", icon: Wallet, tone: MONEY_TONE.held,
          title: String(oa.ReceiptNo || `Deposit #${oa.Id}`),
          sub: joinDot(ref, `Applied ${money(oa.AppliedAmount)}`, oa.PaymentMode, oa.DepositBankName),
          date: oa.ReceivedDate ? String(oa.ReceivedDate) : null,
          sortTime: oa.ReceivedDate ? new Date(String(oa.ReceivedDate)).getTime() : 0,
          amount: Number(oa.Amount) || 0,
          status: bal > 0 ? `${money(bal)} left` : "Applied",
        });
      }
      for (const cn of (Array.isArray(bk.creditNotes) ? bk.creditNotes : []) as Row[]) {
        out.push({
          key: `cn-${cn.Id}`, kind: "credits", icon: FileText, tone: DOMAIN_TONE.legal,
          title: String(cn.DocNo || `Credit Note #${cn.Id}`),
          sub: joinDot(ref, cn.Source === "Adjustment" ? "Invoice reduced" : cn.DocType, cn.ReasonType, cn.AgainstRef),
          date: cn.DocDate ? String(cn.DocDate) : null,
          sortTime: cn.DocDate ? new Date(String(cn.DocDate)).getTime() : 0,
          amount: Number(cn.TotalAmount) || 0,
          status: cn.Status ? String(cn.Status) : undefined,
        });
      }
    }
    return out.sort((a, z) => z.sortTime - a.sortTime);
  }, [bookings, b.accent, b.success]);

  const counts = {
    all: entries.length,
    receipts: entries.filter((e) => e.kind === "receipts").length,
    invoices: entries.filter((e) => e.kind === "invoices").length,
    onAccount: entries.filter((e) => e.kind === "onAccount").length,
    credits: entries.filter((e) => e.kind === "credits").length,
  };
  const visible = filter === "all" ? entries : entries.filter((e) => e.kind === filter);
  const filters: { key: LedgerFilter; label: string; count: number }[] = [
    { key: "all", label: "All", count: counts.all },
    { key: "receipts", label: "Payment receipts", count: counts.receipts },
    { key: "invoices", label: "Invoices", count: counts.invoices },
    { key: "onAccount", label: "On-account deposits", count: counts.onAccount },
    { key: "credits", label: "Credit Notes", count: counts.credits },
  ];

  const stats = [
    { label: "Invoiced", value: money(summary.totalInvoiced), tone: b.textPrimary },
    { label: "Received", value: money(summary.totalPaid), tone: b.success },
    { label: "On Account", value: money(summary.totalOnAccountBalance), tone: b.accent },
    { label: "Credited", value: money(summary.totalCredited), tone: DOMAIN_TONE.legal },
  ];

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {stats.map((st) => (
          <View key={st.label} style={{ flexGrow: 1, minWidth: "45%", borderRadius: 18, padding: 14, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border, gap: 3 }}>
            <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textSecondary }}>{st.label}</Text>
            <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: st.tone, fontVariant: ["tabular-nums"] }}>
              {st.value}
            </Text>
          </View>
        ))}
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {filters.map((f) => {
          const on = filter === f.key;
          return (
            <Tap
              key={f.key}
              onPress={() => setFilter(f.key)}
              accessibilityRole="button"
              style={({ pressed }) => ({
                flexDirection: "row", alignItems: "center", gap: 5,
                paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999,
                backgroundColor: on ? b.accent : b.surfaceCard,
                borderWidth: 1, borderColor: on ? b.accent : b.border,
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: on ? "#fff" : b.textPrimary }}>
                {f.label}
              </Text>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: on ? "rgba(255,255,255,0.8)" : b.textSecondary, fontVariant: ["tabular-nums"] }}>
                {f.count}
              </Text>
            </Tap>
          );
        })}
      </View>

      <Section title="Transactions" icon={Receipt}>
        {visible.length === 0 ? (
          <Empty text={({ receipts: "No payments received yet", invoices: "No invoices generated yet", onAccount: "No on-account deposits", credits: "No credit notes" } as Record<string, string>)[filter] ?? "No ledger transactions match this filter."} />
        ) : (
          visible.map((item, idx) => (
            <View
              key={item.key}
              style={{
                flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11,
                borderBottomWidth: idx < visible.length - 1 ? 1 : 0, borderBottomColor: b.border,
              }}
            >
              <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: `${item.tone}20`, alignItems: "center", justifyContent: "center" }}>
                <item.icon size={16} color={item.tone} />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                  {item.title}
                </Text>
                <Text numberOfLines={2} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                  {joinDot(item.sub, item.date ? fmtDate(item.date) : null)}
                </Text>
              </View>
              <View style={{ alignItems: "flex-end", gap: 2 }}>
                <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
                  {money(item.amount)}
                </Text>
                {item.status ? (
                  <Text style={{ fontSize: 11, fontFamily: fonts.body.medium, color: statusTone(b, item.status).fg }}>
                    {words(item.status)}
                  </Text>
                ) : null}
              </View>
            </View>
          ))
        )}
      </Section>
    </View>
  );
}

// ── Unified Chronological Timeline ───────────────────────────────────────────
interface TimelineEvent {
  id: string;
  dateMs: number;
  dateLabel: string;
  kind: string;
  title: string;
  desc?: string;
  tone: string;
  icon: typeof Phone;
}

export function CustomerTimelineView({
  calls,
  tickets,
  bookings,
  cancellations,
}: {
  calls: Row[];
  tickets: Row[];
  bookings: Row[];
  cancellations: Row[];
}) {
  const b = useBrand();
  const [showAll, setShowAll] = useState(false);

  const events = useMemo(() => {
    const out: TimelineEvent[] = [];
    const push = (ev: Omit<TimelineEvent, "dateMs" | "dateLabel">, rawDate?: unknown) => {
      const s = rawDate ? String(rawDate) : "";
      const ms = s ? new Date(s).getTime() : 0;
      if (!Number.isFinite(ms) || ms <= 0) return;
      out.push({ ...ev, dateMs: ms, dateLabel: fmtDate(s) });
    };

    calls.forEach((k, i) => {
      push({
        id: `call-${k.Id ?? i}`, kind: "Call", icon: Phone, tone: b.success,
        title: joinDot(k.Outcome || "Call", k.Classification) || "Call",
        desc: k.Remarks ? String(k.Remarks) : undefined,
      }, k.CallTime || k.CreatedAt);
    });
    tickets.forEach((t, i) => {
      push({
        id: `ticket-${t.Id ?? i}`, kind: "Service Ticket", icon: Wrench, tone: b.warning,
        title: joinDot(t.TicketNo, t.Subject || t.Category) || "Service ticket",
        desc: joinDot(t.Priority, t.Status && words(String(t.Status))),
      }, t.CreatedAt);
    });
    bookings.forEach((bk, i) => {
      push({
        id: `bk-${bk.Id ?? i}`, kind: "Booking", icon: Building2, tone: b.accent,
        title: `Booking ${bk.BookingNo || `#${bk.Id}`}`,
        desc: joinDot(bk.ProjectName, bk.UnitNo, bk.Status && words(String(bk.Status))),
      }, bk.BookingDate || bk.CreatedAt);
      (Array.isArray(bk.receipts) ? bk.receipts : []).forEach((r: Row, j: number) => {
        push({
          id: `rc-${r.Id ?? `${i}-${j}`}`, kind: "Receipt", icon: Receipt, tone: b.success,
          title: `Receipt ${r.ReceiptNo || `#${r.Id}`}`,
          desc: joinDot(money(r.Amount), r.PaymentMode, r.MilestoneName),
        }, r.ReceivedDate);
      });
      (Array.isArray(bk.invoices) ? bk.invoices : []).forEach((inv: Row, j: number) => {
        push({
          id: `inv-${inv.Id ?? `${i}-${j}`}`, kind: "Invoice", icon: FileText, tone: DOMAIN_TONE.units,
          title: `Invoice ${inv.InvoiceNo || `#${inv.Id}`}`,
          desc: joinDot(money(inv.Amount), inv.InvoiceType),
        }, inv.InvoiceDate);
      });
    });
    cancellations.forEach((cx, i) => {
      push({
        id: `cx-${cx.Id ?? i}`, kind: "Cancellation", icon: XCircle, tone: b.danger,
        title: `Cancellation #${cx.Id}`,
        desc: joinDot(cx.Status && words(String(cx.Status)), cx.RefundAmount != null ? `Refund ${money(cx.RefundAmount)}` : null),
      }, cx.CreatedAt);
    });

    return out.sort((a, z) => z.dateMs - a.dateMs);
  }, [calls, tickets, bookings, cancellations, b.accent, b.danger, b.success, b.warning]);

  if (events.length === 0) return <Section title="Timeline (0)" icon={Users2}><Empty text="No activity yet." /></Section>;

  const LIMIT = 10;
  const shown = showAll ? events : events.slice(0, LIMIT);

  return (
    <Section title={`Timeline (${events.length})`} icon={Users2}>
      <View style={{ paddingTop: 4 }}>
        {shown.map((ev, idx) => {
          const last = idx === shown.length - 1;
          return (
            <View key={ev.id} style={{ flexDirection: "row", gap: 12 }}>
              <View style={{ alignItems: "center", width: 26 }}>
                <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: `${ev.tone}22`, alignItems: "center", justifyContent: "center" }}>
                  <ev.icon size={13} color={ev.tone} />
                </View>
                {!last ? <View style={{ width: 1.5, flex: 1, minHeight: 16, backgroundColor: b.border, marginVertical: 3 }} /> : null}
              </View>
              <View style={{ flex: 1, minWidth: 0, paddingBottom: last ? 4 : 14, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                    {ev.title}
                  </Text>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>
                    {ev.dateLabel}
                  </Text>
                </View>
                <Text numberOfLines={2} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                  {joinDot(ev.kind, ev.desc)}
                </Text>
              </View>
            </View>
          );
        })}
      </View>
      {events.length > LIMIT ? (
        <Tap onPress={() => setShowAll((v) => !v)} hitSlop={8} accessibilityRole="button" style={{ paddingTop: 6 }}>
          <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.accent }}>
            {showAll ? "Show less" : `Show all ${events.length} events`}
          </Text>
        </Tap>
      ) : null}
    </Section>
  );
}
