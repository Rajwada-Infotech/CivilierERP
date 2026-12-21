// Any CRM list (crmRegisters.ts) on the phone: a search box, the statuses present as quick filters, a Filter & sort
// sheet (project, period, order), and one card per row with the buyer's Call / WhatsApp keys and the list's own job
// (Log call). Tap a card for the booking, customer, ticket or document. The same rows the web page shows.
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { API_BASE_URL } from "@/utils/apiBase";
import { ActivityIndicator, Alert, Linking, Modal, Pressable, RefreshControl, ScrollView, SectionList, Switch, Text, TextInput, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Reanimated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, ListFilter, Plus, Search, Trash2, X } from "lucide-react-native";
import { colors, material } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { DataList, statusText } from "@/components/list/DataList";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { openDocument, shareCsv } from "@/utils/documents";
import { toast } from "@/components/Toast";
import { KeyboardAvoid, KeyboardScrollView } from "@/components/KeyboardAvoid";
import { DateField } from "@/components/form/DateField";
import { useAuth } from "@/auth/AuthContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { planItemsTotal, registerByKey, switchParent, type ActionDialog, type CardAction, type CrmOpen, type CrmRegister, type EditField, type EditForm, type PlanItem } from "./crmRegisters";
import { GenerateInvoiceDialog, VillaOffers } from "./CrmForms";
import { CommonHeader, HeaderKey, initialsOf } from "@/navigation/TopHeader";
import { useBrand } from "@/theme/ThemeContext";
import { TicketBarcode, TicketPassShell } from "@/components/TicketPass";
import { AccentAvatar, ActionKey, CRM, ContactKeys, ErrorText, Figure, FloatingKey, HeroSurface, MoneyHero, Pill, Ring, SearchField, TAB_BAR_CLEARANCE, Tabs, Tap, joinDot, statusTone, useCardStyle, useOnHero, webGlassStyle } from "./ui";

const ALL = "All";

/** The pages a card may open: a booking with Bookings or Payment Milestones rights, a customer with Customer 360, a
 * ticket with Service Tickets. */
export function useCrmCanOpen() {
  const { canAccessPage, canDoAction } = useAuth();
  return (o: CrmOpen | null | undefined): o is CrmOpen =>
    !!o && (o.to === "document" || (o.to === "application" ? canDoAction("crm-applications", "edit") :
      (o.to === "booking" ? canAccessPage("crm-bookings") || canAccessPage("crm-payments")
        : o.to === "payment-plan" ? canAccessPage("crm-payments") || canAccessPage("crm-bookings")
        : o.to === "ticket" ? canAccessPage("crm-service-tickets")
        : o.to === "construction-updates" ? canAccessPage("crm-construction-updates")
        : o.to === "oc-cc-project" ? canAccessPage("crm-oc-cc")
        : o.to === "cancellation" ? canAccessPage("crm-cancellations")
        : o.to === "refund" ? canAccessPage("crm-refunds")
        : o.to === "invoice" || o.to === "invoice-billing" ? canAccessPage("crm-invoices")
        : o.to === "resale" ? canAccessPage("crm-resales")
        : o.to === "money-receipt" ? canAccessPage("crm-money-receipts")
        : o.to === "brokerage" ? canAccessPage("crm-brokerage")
        : o.to === "transfer-deed" ? canAccessPage("crm-transfer-deeds")
        : o.to === "ownership-change" ? canAccessPage("crm-ownership-changes")
    : o.to === "agreement" ? canAccessPage("crm-agreements")
    : o.to === "sale-deed" ? canAccessPage("crm-sales-deed")
    : o.to === "noc" ? canAccessPage("crm-noc")
    : o.to === "mutation" ? canAccessPage("crm-mutation")
    : o.to === "bank-details" ? canAccessPage("crm-customer-bank-details")
    : o.to === "oc-cc-cert" ? canAccessPage("crm-oc-cc")
    : o.to === "broker" ? canAccessPage("broker-master") || canAccessPage("crm-broker-master")
    : o.to === "block" ? canAccessPage("followup-block-master")
    : o.to === "unit" ? canAccessPage("followup-unit-master")
    : o.to === "plot" ? canAccessPage("crm-auto-project-setup")
    : o.to === "plan" ? canAccessPage("crm-payment-plans")
    : o.to === "parking-rate" ? canAccessPage("followup-parking-master")
    : o.to === "parking-slot" ? canAccessPage("followup-parking-slot-master") || canAccessPage("followup-parking-master")
    : o.to === "afs-qp" ? canAccessPage("crm-afs-query-payment")
    : o.to === "possession" ? canAccessPage("crm-pre-possession") || canAccessPage("crm-possession-notice") || canAccessPage("crm-handover")
    : o.to === "parking-allotment" || o.to === "parking-application" ? canAccessPage("crm-parking-booking")
    : o.to === "welcome-call" ? canAccessPage("crm-welcome-calls")
    : o.to === "on-account" ? canAccessPage("crm-payments")
    : o.to === "credit-note" ? canAccessPage("crm-refunds")
    : o.to === "unit-change" ? canAccessPage("crm-bookings")
    : o.to === "legal-milestone" ? canAccessPage("crm-legal-milestones")
    : o.to === "loan-tracking" ? canAccessPage("crm-loan-details")
    : o.to === "booking-amendment" ? canAccessPage("crm-bookings")
    : o.to === "demand-detail" ? canAccessPage("crm-payments")
    : o.to === "payment" ? canAccessPage("crm-payments")
        : canAccessPage("crm-customer-360"))));
}

export function useCrmOpen() {
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const canOpen = useCrmCanOpen();
  return (o: CrmOpen | null | undefined) => {
    if (!canOpen(o)) return;
    if (o.to === "booking") nav.navigate("CrmBooking", { bookingId: o.bookingId, title: o.title });
    else if (o.to === "payment-plan") nav.navigate("CrmBooking", { bookingId: o.bookingId, title: o.title, focus: "money" });
    else if (o.to === "customer") nav.navigate("CrmCustomer", { customerId: o.customerId, title: o.title });
    else if (o.to === "ticket") nav.navigate("CrmTicket", { ticketId: o.ticketId });
    else if (o.to === "application") nav.navigate("CrmApplicationForm", { applicationId: o.applicationId });
    else if (o.to === "parking-application") nav.navigate("CrmParkingSale", { applicationId: o.applicationId });
    else if (o.to === "construction-updates") nav.navigate("CrmConstructionUpdates", { projectId: o.projectId, projectName: o.projectName });
    else if (o.to === "oc-cc-project") nav.navigate("CrmOcCcBoard", { projectId: o.projectId, title: o.title });
    else if (o.to === "cancellation") nav.navigate("CrmCancellation", { cancellationId: o.cancellationId, title: o.title });
    else if (o.to === "refund") nav.navigate("CrmRefund", { refundId: o.refundId, title: o.title });
    else if (o.to === "invoice") nav.navigate("CrmInvoice", { invoiceId: o.invoiceId, title: o.title });
    else if (o.to === "invoice-billing") nav.navigate("CrmInvoiceBilling", { bookingId: o.bookingId, title: o.title });
    else if (o.to === "resale") nav.navigate("CrmResale", { resaleId: o.resaleId, title: o.title });
    else if (o.to === "money-receipt") nav.navigate("CrmMoneyReceipt", { receiptId: o.receiptId, title: o.title });
    else if (o.to === "brokerage") nav.navigate("CrmBrokerage", { brokerageId: o.brokerageId, title: o.title });
    else if (o.to === "transfer-deed") nav.navigate("CrmTransferDeed", { deedId: o.deedId, title: o.title });
    else if (o.to === "ownership-change") nav.navigate("CrmOwnershipChange", { changeId: o.changeId, title: o.title });
    else if (o.to === "agreement") nav.navigate("CrmAgreement", { bookingId: o.bookingId, agreementId: o.agreementId, title: o.title });
    else if (o.to === "sale-deed") nav.navigate("CrmSaleDeed", { bookingId: o.bookingId, deedId: o.deedId, title: o.title });
    else if (o.to === "noc") nav.navigate("CrmNoc", { bookingId: o.bookingId, title: o.title });
    else if (o.to === "mutation") nav.navigate("CrmMutation", { bookingId: o.bookingId, title: o.title });
    else if (o.to === "bank-details") nav.navigate("CrmBankDetails", { bookingId: o.bookingId, row: o.row });
    else if (o.to === "oc-cc-cert") nav.navigate("CrmOcCcCert", { cert: o.cert });
    else if (o.to === "broker") nav.navigate("CrmBroker", { broker: o.broker });
    else if (o.to === "block") nav.navigate("CrmBlock", { block: o.block });
    else if (o.to === "unit") nav.navigate("CrmUnit", { unit: o.unit });
    else if (o.to === "plot") nav.navigate("CrmPlot", { plot: o.plot });
    else if (o.to === "plan") nav.navigate("CrmPaymentPlan", { plan: o.plan });
    else if (o.to === "parking-rate") nav.navigate("CrmParkingRate", { rate: o.rate });
    else if (o.to === "parking-slot") nav.navigate("CrmParkingSlot", { slot: o.slot });
    else if (o.to === "afs-qp") nav.navigate("CrmAfsQueryPayment", { id: o.id, title: o.title });
    else if (o.to === "possession") nav.navigate("CrmPossession", { bookingId: o.bookingId, title: o.title });
    else if (o.to === "parking-allotment") nav.navigate("CrmParkingAllotment", { allotment: o.allotment });
    else if (o.to === "welcome-call") nav.navigate("CrmWelcomeCall", { bookingId: o.bookingId, title: o.title });
    else if (o.to === "on-account") nav.navigate("CrmOnAccountAdjust", { deposit: o.deposit });
    else if (o.to === "credit-note") nav.navigate("CrmCreditNote", { creditNoteId: o.creditNoteId, title: o.title });
    else if (o.to === "unit-change") nav.navigate("CrmUnitChange", { changeId: o.changeId, title: o.title });
    else if (o.to === "legal-milestone") nav.navigate("CrmLegalMilestone", { bookingId: o.bookingId, title: o.title });
    else if (o.to === "loan-tracking") nav.navigate("CrmLoanTracking", { bookingId: o.bookingId, title: o.title });
    else if (o.to === "booking-amendment") nav.navigate("CrmBookingAmendment", { amendmentId: o.amendmentId, title: o.title, amendment: o.amendment });
    else if (o.to === "demand-detail") nav.navigate("CrmDemandDetail", { milestoneId: o.milestoneId, title: o.title, demand: o.demand });
    else if (o.to === "payment") nav.navigate("CrmPayment", { bookingId: o.bookingId, milestoneId: o.milestoneId, title: o.title });
    else openDocument(o.path, o.name).catch((e: Error) => Alert.alert("Couldn't open", e.message));
  };
}

// ── Filter & sort ────────────────────────────────────────────────────────────
type Period = "all" | "month" | "lastMonth" | "year" | "fy";
const PERIODS: { value: Period; label: string }[] = [
  { value: "all", label: "Any time" }, { value: "month", label: "This month" }, { value: "lastMonth", label: "Last month" }, { value: "year", label: "This year" }, { value: "fy", label: "This financial year" },
];
/** `o1`, `o2`… are a list's own orders after its first (crmRegisters.ts `orders`); "default" is its first. */
type Sort = "default" | "newest" | "oldest" | "amountHigh" | "amountLow" | "name" | `o${number}`;
const sortsOf = (reg: CrmRegister): { value: Sort; label: string }[] => (reg.orders
  ? reg.orders.map((o, i) => ({ value: i ? (`o${i}` as Sort) : "default", label: o.label }))
  : SORTS.filter((s) => !s.needs || (s.needs === "date" ? !!reg.dateOf : !!reg.amountOf)));
const SORTS: { value: Sort; label: string; needs?: "date" | "amount" }[] = [
  { value: "default", label: "As listed" },
  { value: "newest", label: "Newest first", needs: "date" },
  { value: "oldest", label: "Oldest first", needs: "date" },
  { value: "amountHigh", label: "Amount: high to low", needs: "amount" },
  { value: "amountLow", label: "Amount: low to high", needs: "amount" },
  { value: "name", label: "Name: A to Z" },
];

function inPeriod(d: string | null | undefined, p: Period) {
  if (p === "all") return true;
  if (!d) return false;
  const t = new Date(d);
  const now = new Date();
  if (p === "year") return t.getFullYear() === now.getFullYear();
  // April to March, as the web's "fy" date preset.
  if (p === "fy") { const y = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1; return t >= new Date(y, 3, 1) && t < new Date(y + 1, 3, 1); }
  const ref = p === "month" ? now : new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return t.getFullYear() === ref.getFullYear() && t.getMonth() === ref.getMonth();
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  const b = useBrand();
  return (
    <Pressable onPress={onPress} style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1,
      borderColor: active ? b.accentBorder : b.border, backgroundColor: active ? b.accentSoft : b.surface }}>
      <Text style={{ fontSize: 12.5, fontFamily: active ? fonts.heading.semibold : fonts.body.medium, color: active ? b.accent : b.textSecondary }}>{label}</Text>
    </Pressable>
  );
}

function FilterSheet({ open, onClose, reg, projects, project, setProject, period, setPeriod, sort, setSort, onReset, people, picks, setPick }: {
  open: boolean; onClose: () => void; reg: CrmRegister; projects: string[];
  people: { param: string; title: string; options: { value: string; label: string }[] }[]; picks: Record<string, string>; setPick: (k: string, v: string) => void;
  project: string; setProject: (v: string) => void; period: Period; setPeriod: (v: Period) => void; sort: Sort; setSort: (v: Sort) => void; onReset: () => void;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const sorts = sortsOf(reg);
  const group = (title: string, children: React.ReactNode) => (
    <View style={{ marginBottom: 18 }}>
      <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.textSecondary, marginBottom: 10 }}>{title}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{children}</View>
    </View>
  );
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        style={{ flex: 1, justifyContent: "flex-end", alignItems: "center", ...material.scrim }}
        onPress={onClose}
      >
        <Pressable
          onPress={() => {}}
          style={{
            width: "100%", maxWidth: 680, ...material.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, borderBottomWidth: 0,
            maxHeight: "82%", paddingBottom: insets.bottom + 14,
          }}
        >
        <View style={{ alignSelf: "center", width: 38, height: 4, borderRadius: 2, backgroundColor: b.textFaint, marginTop: 10 }} />
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingTop: 14, paddingBottom: 12 }}>
          <Text style={{ fontSize: 18, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: b.textPrimary }}>Filter & sort</Text>
          <Pressable onPress={onClose} hitSlop={10}><X size={19} color={b.textSecondary} /></Pressable>
        </View>
        <KeyboardScrollView contentContainerStyle={{ paddingHorizontal: 20 }}>
          {projects.length > 1 ? group("Project", [ALL, ...projects].map((p) => <Chip key={p} label={p === ALL ? "All projects" : p} active={project === p} onPress={() => setProject(p)} />)) : null}
          {people.map((p) => <Fragment key={p.param}>{group(p.title, p.options.map((o) => <Chip key={o.value || "all"} label={o.label} active={(picks[p.param] ?? "") === o.value} onPress={() => setPick(p.param, o.value)} />))}</Fragment>)}
          {reg.dateOf ? group("Period", PERIODS.map((p) => <Chip key={p.value} label={p.label} active={period === p.value} onPress={() => setPeriod(p.value)} />)) : null}
          {group("Sort", sorts.map((s) => <Chip key={s.value} label={s.label} active={sort === s.value} onPress={() => setSort(s.value)} />))}
        </KeyboardScrollView>
        <View style={{ flexDirection: "row", gap: 10, paddingHorizontal: 20, paddingTop: 10 }}>
          <Pressable onPress={onReset} style={{ flex: 1, alignItems: "center", paddingVertical: 13, borderRadius: 14, backgroundColor: b.surfaceGlass }}>
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Reset</Text>
          </Pressable>
          <Pressable onPress={onClose} style={{ flex: 1, alignItems: "center", paddingVertical: 13, borderRadius: 14, backgroundColor: b.accent }}>
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: "#fff" }}>Show results</Text>
          </Pressable>
        </View>
      </Pressable>
    </Pressable>
    </Modal>
  );
}

/** A payment plan's milestones after Booking (the web's Schedule Milestones): each with its share, moved up or down or
 * removed, the total that must reach 100%, and the Milestone Master names not used yet to add. */
function PlanItemsField({ label, items, options, onChange }: { label: string; items: PlanItem[]; options: { value: string; label: string }[]; onChange: (v: PlanItem[]) => void }) {
  const total = planItemsTotal(items);
  const balanced = Math.round(total * 100) === 10000;
  const left = Math.round((100 - total) * 100) / 100;
  const unused = options.filter((o) => !items.some((i) => i.MilestoneMasterId === o.value));
  const move = (i: number, by: number) => { const next = [...items]; [next[i], next[i + by]] = [next[i + by], next[i]]; onChange(next); };
  const key = (Icon: typeof X, name: string, onPress: () => void, off = false) => (
    <Pressable onPress={onPress} disabled={off} accessibilityLabel={name} hitSlop={4} style={{ padding: 7, opacity: off ? 0.3 : 1 }}><Icon size={15} color={colors.mutedForeground} /></Pressable>
  );
  const balanceLast = () => {
    const last = Math.round(((parseFloat(items[items.length - 1].Percent) || 0) + left) * 100) / 100;
    if (last <= 0 || last > 100) { toast.error("Adjust earlier milestone percentages so the final row stays between 0.01% and 100%."); return; }
    onChange(items.map((x, i) => (i === items.length - 1 ? { ...x, Percent: String(last) } : x)));
  };
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{label}</Text>
        <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: balanced ? "#10b981" : colors.destructive, fontVariant: ["tabular-nums"] }}>{balanced ? "100% Balanced" : `${total}% / 100%`}</Text>
      </View>
      {items.map((it, i) => (
        <View key={`${i}-${it.MilestoneMasterId}`} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.body.medium, color: colors.foreground }}>{`${i + 2}. ${it.MilestoneName}`}</Text>
          <TextInput value={it.Percent} onChangeText={(t) => onChange(items.map((x, j) => (j === i ? { ...x, Percent: t } : x)))} keyboardType="decimal-pad" placeholder="0" accessibilityLabel={`Share % of ${it.MilestoneName}`}
            placeholderTextColor={`${colors.mutedForeground}99`}
            style={{ width: 68, textAlign: "right", borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground, backgroundColor: colors.card }} />
          <Text style={{ fontSize: 13, color: colors.mutedForeground }}>%</Text>
          {key(ArrowUp, "Move up", () => move(i, -1), i === 0)}
          {key(ArrowDown, "Move down", () => move(i, 1), i === items.length - 1)}
          {key(Trash2, "Remove milestone", () => onChange(items.filter((_, j) => j !== i)))}
        </View>
      ))}
      {!balanced && items.length ? <View style={{ flexDirection: "row" }}><Chip label={`Auto-balance last row (${left > 0 ? "+" : ""}${left}%)`} active={false} onPress={balanceLast} /></View> : null}
      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{unused.length ? "Add milestone" : "All active catalog milestones added."}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {unused.map((o) => <Chip key={o.value} label={o.label} active={false} onPress={() => onChange([...items, { MilestoneMasterId: o.value, MilestoneName: o.label, Percent: "" }])} />)}
      </View>
    </View>
  );
}

/** A setup list's add / edit form (crmRegisters.ts EditForm) as a bottom sheet: the fields, Save, and the server's
 * message when it refuses. Values go as typed; a blank number goes as null (the server's "not set"). */
export function EditSheet({ form, row, onClose, onSaved, onOpen, canDelete, cloneFrom }: { form: EditForm; row: Row | "new" | null; onClose: () => void; onSaved: () => void; onOpen?: { label: string; go: () => void } | null; canDelete?: boolean;
  /** A new record that starts as a copy of this one (the web's Clone), with the form's `cloneAs` changes. */
  cloneFrom?: Row | null }) {
  const insets = useSafeAreaInsets();
  const isNew = row === "new";
  const [vals, setVals] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const record = isNew || !row ? null : (row as Row);
  const from = record ?? (isNew && cloneFrom ? cloneFrom : null);
  // A record the list row does not hold whole (a payment plan's milestones) is read before it is changed.
  const loadQ = useQuery({ queryKey: ["crm-edit-load", form.path, from?.Id], enabled: !!from && !!form.load, gcTime: 0, queryFn: () => crmGet(form.load!.path(from!)) });
  const source = useMemo(() => {
    const s = from ? (form.load ? (loadQ.data ? { ...from, ...form.load.pick(loadQ.data) } : null) : from) : null;
    const t = s && form.prepare ? form.prepare(s) : s;
    return t && !record && form.cloneAs ? { ...t, ...form.cloneAs(t) } : t;
  }, [from, record, loadQ.data, form]);
  const fields = form.fields.filter((f) => isNew || !f.newOnly);
  const ctx = { ...(source ?? {}), ...vals };
  const pathOf = (f: EditField) => (typeof f.optionsFrom?.path === "function" ? f.optionsFrom.path(ctx) : f.optionsFrom?.path ?? null);
  const more = useQueries({ queries: fields.map((f) => { const p = pathOf(f); return { queryKey: ["crm-edit-options", p ?? ""], enabled: !!row && !!p, staleTime: 5 * 60_000, queryFn: () => crmGet(p!) }; }) });
  useEffect(() => {
    if (!row || ((!isNew || cloneFrom) && !source)) return;
    const v: Record<string, unknown> = {};
    for (const f of form.fields.filter((x) => isNew || !x.newOnly)) {
      const cur = source?.[f.key];
      v[f.key] = f.kind === "switch" ? (cur == null ? !f.off : !!cur)
        : f.kind === "multi" ? (Array.isArray(cur) ? cur : String(cur ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean)
        : f.kind === "planItems" ? cur ?? []
        : cur == null ? f.start ?? (f.kind === "choice" ? f.options?.[0]?.value ?? "" : "") : f.kind === "date" ? String(cur).slice(0, 10) : String(cur);
    }
    setVals(v); setErr(""); setBusy(false);
  }, [row, form, source, isNew]);
  const set = (f: EditField, value: unknown) => setVals((s) => ({ ...s, [f.key]: value, ...Object.fromEntries((f.clears ?? []).map((k) => [k, Array.isArray(s[k]) ? [] : ""])) }));
  const locked = record && form.locked ? form.locked(record) : null;
  const save = async () => {
    const body: Record<string, unknown> = {};
    for (const f of fields) {
      const v = vals[f.key];
      body[f.key] = f.kind === "number" ? (String(v ?? "").trim() === "" ? null : Number(v)) : f.kind === "date" ? (String(v ?? "").trim() || null)
        : f.kind === "text" ? String(v ?? "").trim() : f.kind === "multi" ? (v as string[]).map(Number)
        // The server keeps the booking amount as the plan's first row.
        : f.kind === "planItems" ? [{ MilestoneMasterId: "", MilestoneName: "Booking", Percent: "0" }, ...(v as PlanItem[])]
        : f.asId ? (v ? Number(v) : null) : v;
    }
    const problem = form.check?.(vals);
    if (problem) { setErr(problem); return; }
    setBusy(true); setErr("");
    try {
      const full = { ...(form.always ?? {}), ...(record && form.extra ? form.extra(record) : {}), ...body };
      const res = record ? await crmSend(form.savePath ? form.savePath(record) : `${form.path}/${record[form.idKey ?? "Id"]}`, "PUT", full) : await crmSend(form.path, "POST", full);
      toast.success(form.saved ? form.saved(res, isNew, vals) : "Saved");
      onSaved(); onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  // The web page's Delete: its confirm words, then DELETE path/:Id; locked (with the web's reason) while in use.
  const delLock = !isNew && row && form.del?.locked ? form.del.locked(row as Row) : null;
  const remove = () => {
    if (!form.del || isNew || !row) return;
    Alert.alert(form.del.label ?? "Delete", form.del.ask(row as Row), [
      { text: "Cancel", style: "cancel" },
      { text: form.del!.label ?? "Delete", style: "destructive", onPress: async () => {
        setBusy(true);
        try { const dres = await crmSend<{ message?: string }>(`${form.path}/${(row as Row)[form.idKey ?? "Id"]}`, "DELETE"); toast.success(dres?.message || (typeof form.del!.done === "function" ? form.del!.done(row as Row) : form.del!.done)); onSaved(); onClose(); }
        catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
      } },
    ]);
  };
  return (
    <Modal visible={!!row} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal enabled={!!row} extraOffset={12} style={{ flex: 1, justifyContent: "flex-end", ...material.scrim }}>
        <Pressable style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} onPress={onClose} />
        <View style={{ maxHeight: "88%", ...material.panel, borderBottomWidth: 0, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, paddingBottom: insets.bottom + 20, gap: 14 }}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={{ flex: 1, fontSize: 18, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{isNew ? form.addLabel ?? `New ${form.noun}` : form.editTitle && record ? form.editTitle(record) : `Edit ${form.noun}`}</Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close"><X size={18} color={colors.mutedForeground} /></Pressable>
        </View>
        {form.note ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: -8 }}>{form.note}</Text> : null}
        {onOpen ? (
          <View style={{ flexDirection: "row" }}>
            <ActionKey outline label={onOpen.label} onPress={() => { onClose(); onOpen.go(); }} />
          </View>
        ) : null}
        <KeyboardScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 14 }}>
        {record && form.load && !source ? (loadQ.error ? <Text style={{ fontSize: 13, color: colors.destructive }}>{loadQ.error.message}</Text> : <ActivityIndicator color={colors.mutedForeground} />) : fields.map((f, i) => {
          const options = [...(f.options ?? []), ...(f.optionsFrom && more[i].data ? f.optionsFrom.pick(more[i].data, ctx) : [])];
          const label = <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{f.label}</Text>;
          const hint = f.hint ? <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{f.hint}</Text> : null;
          if (f.kind === "planItems") return <PlanItemsField key={f.key} label={f.label} items={(vals[f.key] as PlanItem[]) ?? []} options={options} onChange={(v) => set(f, v)} />;
          if (f.kind === "choice" || f.kind === "multi") {
            const multi = f.kind === "multi";
            const picked = multi ? ((vals[f.key] as string[]) ?? []) : [String(vals[f.key] ?? "")];
            // A value saved before its choice was switched off stays visible.
            const missing = multi || !picked[0] || more[i].isLoading || options.some((o) => o.value === picked[0]) ? [] : [{ value: picked[0], label: picked[0] }];
            return (
              <View key={f.key} style={{ gap: 6 }}>
                {label}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {[...options, ...missing].map((o) => {
                    const on = picked.includes(o.value);
                    return <Chip key={o.value} label={o.label} active={on} onPress={() => set(f, multi ? (on ? picked.filter((x) => x !== o.value) : [...picked, o.value]) : o.value)} />;
                  })}
                </View>
                {f.none && more[i].data && !options.length ? <Text style={{ fontSize: 13.5, fontFamily: fonts.body.medium, color: colors.foreground }}>{f.none}</Text> : null}
                {more[i].error ? <Text style={{ fontSize: 12, color: colors.destructive }}>{more[i].error!.message}</Text> : null}
                {hint}
              </View>
            );
          }
          return f.kind === "switch" ? (
            <View key={f.key} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 4 }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 14.5, fontFamily: fonts.body.medium, color: colors.foreground }}>{f.label}</Text>
                {hint}
              </View>
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: vals[f.key] ? CRM : colors.mutedForeground }}>{(f.onOff ?? ["Yes", "No"])[vals[f.key] ? 0 : 1]}</Text>
              <Switch value={!!vals[f.key]} onValueChange={(on) => set(f, on)} trackColor={{ true: CRM, false: `${colors.mutedForeground}66` }} thumbColor="#ffffff" />
            </View>
          ) : (
            <View key={f.key} style={{ gap: 6 }}>
              {label}
              <TextInput value={String(vals[f.key] ?? "")} onChangeText={(t) => set(f, f.upper ? t.toUpperCase() : t)}
                autoCapitalize={f.upper ? "characters" : undefined} multiline={(f.lines ?? 1) > 1} numberOfLines={f.lines}
                textAlignVertical={(f.lines ?? 1) > 1 ? "top" : undefined}
                keyboardType={f.kind === "number" ? "decimal-pad" : "default"} placeholder={f.hint ?? (f.kind === "date" ? "YYYY-MM-DD" : undefined)} placeholderTextColor={`${colors.mutedForeground}99`}
                style={{ minHeight: (f.lines ?? 1) > 1 ? (f.lines ?? 1) * 22 + 24 : undefined, borderWidth: 1, borderColor: colors.border, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, fontFamily: fonts.body.regular, color: colors.foreground, backgroundColor: colors.card }} />
            </View>
          );
        })}
        {form.related && record ? <RelatedList spec={form.related} record={record} /> : null}
        </KeyboardScrollView>
        {form.live && Object.keys(vals).length ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{form.live(vals)}</Text> : null}
        {err ? <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: "#ef4444" }}>{err}</Text> : null}
        {locked ? null : (
        <Pressable onPress={save} disabled={busy || (!!record && !source)}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 14, borderRadius: 14, backgroundColor: CRM, opacity: busy ? 0.6 : pressed ? 0.85 : 1 })}>
          {busy ? <ActivityIndicator size="small" color="#fff" /> : null}
          <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: "#fff" }}>{isNew ? form.createLabel ?? (form.addLabel && !form.addLabel.startsWith("New ") ? form.addLabel : `Add ${form.noun}`) : form.saveLabel || "Save"}</Text>
        </Pressable>
        )}
        {canDelete && form.del && !isNew ? (
          delLock ? (
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, textAlign: "center" }}>{delLock}</Text>
          ) : (
            <Pressable onPress={remove} disabled={busy}
              style={({ pressed }) => ({ alignItems: "center", paddingVertical: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.destructive, opacity: busy ? 0.6 : pressed ? 0.8 : 1 })}>
              <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: colors.destructive }}>{form.del.label ?? "Delete"}</Text>
            </Pressable>
          )
        ) : null}
        </View>
      </KeyboardAvoid>
    </Modal>
  );
}

/** A list read for the record in an edit sheet (crmRegisters.ts EditForm.related). */
function RelatedList({ spec, record }: { spec: NonNullable<EditForm["related"]>; record: Row }) {
  const path = spec.path(record);
  const q = useQuery({ queryKey: ["crm-edit-related", path], gcTime: 0, queryFn: () => crmGet(path) });
  const items = q.data ? spec.rows(q.data) : [];
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{spec.title}</Text>
      {q.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : q.error ? <Text style={{ fontSize: 13, color: colors.destructive }}>{q.error.message}</Text>
        : !items.length ? <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{spec.empty}</Text>
        : items.map((it, i) => (
          <View key={`${it.title}-${i}`} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: colors.foreground }}>{it.title}</Text>
              {it.sub ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{it.sub}</Text> : null}
            </View>
            {it.right ? <Text style={{ fontSize: 14, fontFamily: fonts.body.semibold, color: colors.foreground }}>{it.right}</Text> : null}
          </View>
        ))}
    </View>
  );
}

/** A web page's confirm dialog (crmRegisters.ts ActionDialog) as a bottom sheet: its title and line, the rows, the
 * warning, the notes box, its two keys; then its server call and its message. */
export function ActionSheet({ d, onClose, onDone }: { d: ActionDialog | null; onClose: () => void; onDone: () => void }) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const [notes, setNotes] = useState("");
  const [dateVal, setDateVal] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (d) { setNotes(d.notes?.value ?? ""); setDateVal(""); setBusy(false); } }, [d]);
  if (!d) return null;
  const go = async () => {
    if (d.date?.required && d.date.missing && !dateVal) { toast.error(d.date.missing); return; }
    if (d.notes?.required && d.notes.missing && !notes.trim()) { toast.error(d.notes.missing); return; }
    setBusy(true);
    try {
      const body = d.notes || d.send || d.date ? { ...(d.send ?? {}), ...(d.notes ? { [d.notes.key]: notes.trim() || (d.notes.value !== undefined ? null : undefined) } : {}), ...(d.date ? { [d.date.key]: dateVal || undefined } : {}) } : undefined;
      let res = await crmSend(d.path, d.method, body);
      if (d.after) res = await crmSend(d.after.path, d.after.method, d.after.body);
      toast.success(d.done(res, body)); if (d.next) toast.info(d.next);
      // The server's second note when the books couldn't be fully undone (e.g. Resale Cancel Case), as the web shows it.
      if ((res as Row)?.ledgerWarning) toast.warning(String((res as Row).ledgerWarning));
      onDone(); onClose();
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  const tone = d.danger ? b.danger : b.accent;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal style={{ flex: 1, justifyContent: "flex-end", alignItems: "center", ...material.scrim }}>
        <Pressable
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          onPress={onClose}
        />
        <View
          style={{
            width: "100%", maxWidth: 680, maxHeight: "88%", ...material.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, borderBottomWidth: 0,
            paddingHorizontal: 20, paddingTop: 10, paddingBottom: insets.bottom + 20, gap: 14,
          }}
        >
        <View style={{ alignSelf: "center", width: 38, height: 4, borderRadius: 2, backgroundColor: b.textFaint }} />
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: 18.5, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: b.textPrimary }}>{d.title}</Text>
          {d.note ? <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary }}>{d.note}</Text> : null}
        </View>
        {d.body ? <Text style={{ fontSize: 14, lineHeight: 20, fontFamily: fonts.body.regular, color: b.textSecondary }}>{d.body}</Text> : null}
        {d.rows?.length ? (
          <View style={{ borderWidth: 1, borderColor: b.border, borderRadius: 16, backgroundColor: b.surface }}>
            {d.rows.map(([label, value], i) => (
              <View key={label} style={{ flexDirection: "row", justifyContent: "space-between", gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: b.border }}>
                <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary }}>{label}</Text>
                <Text style={{ flexShrink: 1, textAlign: "right", fontSize: 13.5, fontFamily: fonts.body.medium, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{value || "—"}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {d.date ? <DateField label={d.date.label} value={dateVal} onChange={(v: string) => setDateVal(v)} /> : null}
        {d.info ? (
          <View style={{ borderRadius: 14, backgroundColor: b.surfaceGlass, paddingHorizontal: 14, paddingVertical: 10 }}>
            <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textPrimary }}>{d.info}</Text>
          </View>
        ) : null}
        {d.warn ? (
          <View style={{ borderRadius: 14, backgroundColor: b.dangerSoft, paddingHorizontal: 14, paddingVertical: 10 }}>
            <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.danger }}>{d.warn}</Text>
          </View>
        ) : null}
        {d.notes ? (
          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{d.notes.label}</Text>
            <TextInput value={notes} onChangeText={setNotes} multiline placeholder={d.notes.placeholder} placeholderTextColor={b.textFaint}
              style={{ minHeight: 68, textAlignVertical: "top", borderWidth: 1, borderColor: b.border, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, fontSize: 14.5, fontFamily: fonts.body.regular, color: b.textPrimary, backgroundColor: b.surface }} />
            {d.notes.hint ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{d.notes.hint}</Text> : null}
          </View>
        ) : null}
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Pressable onPress={onClose} style={{ flex: 1, alignItems: "center", paddingVertical: 13, borderRadius: 14, backgroundColor: b.surfaceGlass }}>
            <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{d.cancel}</Text>
          </Pressable>
          <Pressable onPress={go} disabled={busy || (!!d.notes?.required && !d.notes.missing && !notes.trim()) || (!!d.date?.required && !d.date.missing && !dateVal)}
            style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 13, borderRadius: 14, backgroundColor: tone, opacity: busy || (!!d.notes?.required && !d.notes.missing && !notes.trim()) ? 0.5 : pressed ? 0.85 : 1 })}>
            {busy ? <ActivityIndicator size="small" color="#fff" /> : null}
            <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: "#fff" }}>{busy ? d.busy : d.confirm}</Text>
          </Pressable>
        </View>
        </View>
      </KeyboardAvoid>
    </Modal>
  );
}

// ── The ledger look (a list with `ledger`, crmRegisters.ts): Bookings ────────
type Tab = { key: string; label: string; count?: number };
const monthOf = (d?: string | null) => (d ? new Date(d).toLocaleDateString("en-IN", { month: "long", year: "numeric" }) : "");

/** One row: the paid ring round the initials, who and how much, what and where, its status; a third line only when
 * something waits. Swipe left for Call and WhatsApp. */
/** A row's Call and WhatsApp keys: they come in with the swipe, so a row at rest never shows them through. */
function SwipeKeys({ mobile, progress }: { mobile: string; progress: SharedValue<number> }) {
  const shown = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, progress.value)) }));
  return <Reanimated.View style={[{ justifyContent: "center", paddingHorizontal: 18 }, shown]}><ContactKeys mobile={mobile} compact /></Reanimated.View>;
}

function LedgerRow({ reg, r, onOpen }: { reg: CrmRegister; r: Row; onOpen?: () => void }) {
  const b = useBrand();
  const L = reg.ledger!;
  const name = String(reg.title(r) || "—");
  const mobile = reg.mobile ? reg.mobile(r) : r.Mobile;
  const st = reg.status?.(r);
  const note = L.note?.(r);
  const tone = st ? statusTone(b, st).fg : b.textPrimary;
  // A closed row (cancelled, transferred) steps back, its amount in grey.
  const closed = tone === b.textSecondary;
  // Letting go of a swipe is not a tap.
  const swiped = useRef(0);
  const onSwipe = () => { swiped.current = Date.now(); };
  const row = (
    <Tap onPress={() => { if (Date.now() - swiped.current > 600) onOpen?.(); }} disabled={!onOpen} accessibilityRole="button" accessibilityLabel={joinDot(name, L.amount(r), L.where(r), st && statusText(st), note)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 13, paddingHorizontal: 18, paddingVertical: 11, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
      <Ring size={50} stroke={3} pct={0} segments={L.ring(r)}>
        <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: b.surfaceCard, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{initialsOf(name)}</Text>
        </View>
      </Ring>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
          <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, lineHeight: 21, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: b.textPrimary }}>{name}</Text>
          <Text style={{ fontSize: 15, lineHeight: 21, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: closed ? b.textSecondary : b.textPrimary, fontVariant: ["tabular-nums"] }}>{L.amount(r)}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
          <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary }}>{L.where(r)}</Text>
          {st ? <Text style={{ fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.medium, color: tone }}>{statusText(st)}</Text> : null}
        </View>
        {note ? <Text numberOfLines={2} style={{ fontSize: 12.5, lineHeight: 17, fontFamily: fonts.body.regular, color: L.late && !L.late(r) ? b.textSecondary : b.warning }}>{note}</Text> : null}
      </View>
    </Tap>
  );
  if (!mobile || String(mobile).replace(/\D/g, "").length < 10) return row;
  return (
    <ReanimatedSwipeable friction={1.6} rightThreshold={36} overshootRight={false}
      onSwipeableOpenStartDrag={onSwipe} onSwipeableCloseStartDrag={onSwipe} onSwipeableWillOpen={onSwipe} onSwipeableWillClose={onSwipe}
      renderRightActions={(progress) => <SwipeKeys mobile={String(mobile)} progress={progress} />}>
      {row}
    </ReanimatedSwipeable>
  );
}

/** The page: a title bar with search, filter and the bell; the tabs, always in reach; the totals; the rows by month;
 * the new key by the thumb. */
function LedgerPage({ reg, query, items, tabs, tab, onTab, search, onSearch, filters, filterNote, onFilter, emptyText, byMonth, create, extra, onOpen, onExport }: {
  reg: CrmRegister; query: UseQueryResult<Row[], Error>; items: Row[]; tabs: Tab[]; tab: string; onTab: (k: string) => void;
  search: string; onSearch: (v: string) => void; filters: number; filterNote: string; onFilter: () => void; emptyText: string; byMonth: boolean;
  create?: { label: string; go: () => void } | null; extra?: React.ReactNode; onOpen: (r: Row) => (() => void) | undefined; onExport?: () => void;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const nav = useNavigation();
  const route = useRoute();
  const inTab = route.name !== "CrmRegister";
  const [finding, setFinding] = useState(!!search);
  const [busy, setBusy] = useState(false);
  const [small, setSmall] = useState(false);

  const loading = query.isLoading;
  const sections = useMemo(() => {
    const out: { title: string; data: Row[] }[] = [];
    for (const r of items) {
      const title = byMonth ? monthOf(reg.dateOf?.(r)) : "";
      if (!out.length || out[out.length - 1].title !== title) out.push({ title, data: [] });
      out[out.length - 1].data.push(r);
    }
    return out;
  }, [items, byMonth, reg]);
  const total = reg.ledger!.total(items);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <CommonHeader
        title={reg.label}
        showBack={!inTab}
        onBack={inTab ? undefined : () => nav.goBack()}
        rightActions={
          <>
            <HeaderKey icon={Search} label="Search" count={finding || !!search ? 1 : 0} onPress={() => { if (finding) onSearch(""); setFinding((v) => !v); }} />
            <HeaderKey icon={ListFilter} label="Filter and sort" count={filters} onPress={onFilter} />
            {onExport ? <HeaderKey icon={Download} label="Export to Excel" onPress={onExport} disabled={!items.length} /> : null}
          </>
        }
        searchBar={finding ? (
          <SearchField value={search} onChangeText={onSearch} placeholder={reg.searchHint} autoFocus onClear={() => { onSearch(""); setFinding(false); }} />
        ) : undefined}
        tabsBar={<Tabs tabs={tabs} value={tab} onChange={onTab} />}
      />

      <SectionList
        style={{ flex: 1 }}
        sections={loading || query.error ? [] : sections}
        keyExtractor={reg.id}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={(e) => { const y = e.nativeEvent.contentOffset.y; setSmall((s) => (s ? y > 8 : y > 48)); }}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingBottom: (inTab ? TAB_BAR_CLEARANCE : insets.bottom + 24) + (create ? 64 : 0) }}
        refreshControl={<RefreshControl refreshing={busy} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard}
          onRefresh={async () => { setBusy(true); try { await query.refetch(); } finally { setBusy(false); } }} />}
        ListHeaderComponent={
          <View style={{ paddingHorizontal: 16, paddingTop: 14, gap: 10 }}>
            {loading ? <MoneyHero label={reg.ledger!.valueLabel} /> : total ? <MoneyHero {...total} label={reg.ledger!.valueLabel} /> : null}
            {extra}
            {filterNote ? <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary, paddingHorizontal: 4, paddingTop: 4 }}>{filterNote}</Text> : null}
          </View>
        }
        renderSectionHeader={({ section }) => section.title
          ? <Text style={{ fontSize: 13, fontFamily: fonts.body.semibold, color: b.textSecondary, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 6 }}>{section.title}</Text>
          : <View style={{ height: 12 }} />}
        renderItem={({ item }) => <LedgerRow reg={reg} r={item} onOpen={onOpen(item)} />}
        ListEmptyComponent={loading ? (
          <View accessibilityLabel="Loading" style={{ paddingTop: 20 }}>
            {[0, 1, 2, 3, 4].map((i) => (
              <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 13, paddingHorizontal: 18, paddingVertical: 11 }}>
                <View style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: b.surfaceCard }} />
                <View style={{ flex: 1, gap: 9 }}>
                  <View style={{ height: 13, width: "62%", borderRadius: 6, backgroundColor: b.surfaceCard }} />
                  <View style={{ height: 11, width: "42%", borderRadius: 6, backgroundColor: b.surfaceCard }} />
                </View>
              </View>
            ))}
          </View>
        ) : query.error ? <View style={{ padding: 16 }}><ErrorText error={query.error} /></View> : (
          <View style={{ alignItems: "center", gap: 14, paddingTop: 56, paddingHorizontal: 32 }}>
            <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: b.surfaceCard, alignItems: "center", justifyContent: "center" }}><reg.icon size={26} color={b.textSecondary} /></View>
            <Text style={{ fontSize: 15, fontFamily: fonts.body.medium, color: b.textSecondary, textAlign: "center" }}>{emptyText}</Text>
          </View>
        )}
      />

      {create ? <FloatingKey label={create.label} small={small} onPress={create.go} bottom={inTab ? Math.max(insets.bottom, 10) + 6 + 68 + 14 : insets.bottom + 18} /> : null}
    </GestureHandlerRootView>
  );
}

export default function CrmRegisterScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmRegister">>();
  const reg = registerByKey(params.register)!;
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canDoAction, currentUser } = useAuth();
  const open = useCrmOpen();
  const canOpen = useCrmCanOpen();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const qc = useQueryClient();
  const [status, setStatus] = useState(reg.views ? reg.defaultView ?? reg.views[0].key : ALL);
  const [project, setProject] = useState(ALL);
  const [period, setPeriod] = useState<Period>(reg.startPeriod ?? "all");
  const [sort, setSort] = useState<Sort>("default");
  const [sheet, setSheet] = useState(false);
  const [editing, setEditing] = useState<Row | "new" | null>(null);
  const b = useBrand();
  const onHero = useOnHero();
  const insets = useSafeAreaInsets();
  const route = useRoute();
  const inTab = route.name !== "CrmRegister";
  const [finding, setFinding] = useState(false);
  const [small, setSmall] = useState(false);
  // A page of several lists (Welcome Calls' views) switches in place; filters start afresh on the other list.
  const parent = reg.switcher ? reg : switchParent(reg.key);
  const firstView = reg.views ? reg.defaultView ?? reg.views[0].key : ALL;
  useEffect(() => { setStatus(firstView); setProject(ALL); setPeriod(reg.startPeriod ?? "all"); setSort("default"); setSmall(false); }, [reg.key, firstView]);
  const card = useCardStyle();
  // The list's people filters (reg.people): kept across the page's switcher, the way the web keeps its owner filter.
  const [picks, setPicks] = useState<Record<string, string>>({});
  useEffect(() => { setPicks({}); }, [parent?.key ?? reg.key]);
  const people = reg.people ?? [];
  // The page's own row filters (reg.picks) on the view they belong to.
  const rowPicks = (reg.picks ?? []).filter((p) => (!p.views || p.views.includes(status)) && !p.notViews?.includes(status));
  const pickQs = people.filter((p) => picks[p.param]).map((p) => `${p.param}=${encodeURIComponent(picks[p.param])}`).join("&");
  const withPicks = (path: string) => (pickQs ? `${path}${path.includes("?") ? "&" : "?"}${pickQs}` : path);
  const usersQ = useQuery({ queryKey: ["sa-users"], enabled: people.length > 0, staleTime: 5 * 60_000,
    queryFn: () => crmGet<Row[]>("/api/sa/leads/users").then((d) => (Array.isArray(d) ? d : []).map((u) => ({ value: String(u.Id), label: String(u.Name) }))).catch(() => []) });
  const peopleChoices = people.map((p) => ({ ...p, options: [
    { value: "", label: p.all },
    ...(currentUser?.id != null ? [{ value: String(currentUser.id), label: `${p.mine} (${currentUser?.name || "Me"})` }] : []),
    ...(p.extra ?? []),
    ...(usersQ.data ?? []).filter((u) => u.value !== String(currentUser?.id ?? "")),
  ] }));

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const serverTerm = reg.serverSearch ? debounced : "";
  const query = useQuery({
    queryKey: ["crm", reg.key, serverTerm, pickQs],
    queryFn: async () => {
      const page = (n: number) => crmGet(withPicks(`${reg.path}${reg.serverSearch ? `${reg.path.includes("?") ? "&" : "?"}page=${n}&pageSize=200${serverTerm ? `&search=${encodeURIComponent(serverTerm)}` : ""}` : ""}`), reg.loadError);
      const body = await page(1);
      // Kept whole for the figures band, which reads the same response.
      qc.setQueryData(["crm-body", reg.key, serverTerm, pickQs], body);
      const all = reg.rows(body);
      // A paged list is read to its end, so its tabs and counts hold every row (a row moved meanwhile is kept once).
      const total = reg.serverSearch ? Number(body?.total) || 0 : 0;
      const seen = new Set(all.map(reg.id));
      for (let n = 2; all.length < total; n++) {
        const next = reg.rows(await page(n));
        if (!next.length) break;
        for (const r of next) if (!seen.has(reg.id(r))) { seen.add(reg.id(r)); all.push(r); }
      }
      return all;
    },
  });
  // The web page's figures band: from a summary route, or from the list's own response (read from the cache, no fetch).
  const bandQ = useQuery({
    queryKey: reg.band?.path || reg.band?.paths ? ["crm-band", reg.key] : ["crm-body", reg.key, serverTerm, pickQs],
    queryFn: () => (reg.band!.paths ? Promise.all(reg.band!.paths.map((p) => crmGet(p))) : crmGet(reg.band!.path!)),
    enabled: !!(reg.band?.path || reg.band?.paths),
  });
  useEffect(() => { if ((reg.band?.path || reg.band?.paths) && query.dataUpdatedAt) void bandQ.refetch(); }, [query.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const countsQ = useQuery({ queryKey: ["crm-switch", parent?.key ?? "", pickQs], enabled: !!parent?.switcherCounts, queryFn: () => crmGet(withPicks(parent!.switcherCounts!.path)) });
  const switchCounts = parent?.switcherCounts && countsQ.data ? parent.switcherCounts.pick(countsQ.data) : null;

  const rows = query.data ?? [];
  const projectOf = (r: Row) => (reg.projectOf ? reg.projectOf(r) : r.ProjectName) || null;
  const statuses = useMemo(() => {
    const s = new Set<string>();
    rows.forEach((r) => { const v = reg.status?.(r); if (v) s.add(v); });
    return s.size > 1 ? [ALL, ...s] : [];
  }, [rows, reg]);
  const projects = useMemo(() => [...new Set(rows.map(projectOf).filter((p): p is string => !!p))].sort(), [rows, reg]);

  // The rows the search and the Filter sheet leave: the tabs count them and the figures add them up.
  const scoped = useMemo(() => {
    const term = reg.serverSearch ? "" : debounced.toLowerCase();
    return rows.filter((r) =>
      (project === ALL || projectOf(r) === project) &&
      (!reg.dateOf || inPeriod(reg.dateOf(r), period)) &&
      (!term || (reg.searchIn?.(r) ?? []).some((v) => v != null && String(v).toLowerCase().includes(term))));
  }, [rows, project, period, debounced, reg]);
  const filters = reg.views ? reg.views.map((v) => ({ key: v.key, label: v.label, count: query.data ? scoped.filter((r) => v.test(r, bandQ.data)).length : undefined }))
    : statuses.map((s) => ({ key: s, label: statusText(s), count: s === ALL ? scoped.length : scoped.filter((r) => reg.status?.(r) === s).length }));

  const items = useMemo(() => {
    const view = reg.views?.find((v) => v.key === status);
    const mine = rowPicks.flatMap((p) => { const o = p.options.find((x) => x.value === picks[`pick:${p.key}`]); return o ? [o.test] : []; });
    const out = scoped.filter((r) => (reg.views ? !view || view.test(r, bandQ.data) : status === ALL || reg.status?.(r) === status) && mine.every((t) => t(r)));
    const time = (r: Row) => { const d = reg.dateOf?.(r); return d ? new Date(d).getTime() : 0; };
    const amt = (r: Row) => Number(reg.amountOf?.(r)) || 0;
    // The ledger look groups by month, so as listed it runs by date (rows of one day keep the server's order).
    const own = reg.orders?.[sort === "default" ? 0 : Number(String(sort).slice(1))];
    if (reg.orders) { if (own) out.sort(own.compare); }
    else if (sort === "newest" || (sort === "default" && reg.ledger && reg.dateOf)) out.sort((a, b) => time(b) - time(a));
    else if (sort === "oldest") out.sort((a, b) => time(a) - time(b));
    else if (sort === "amountHigh") out.sort((a, b) => amt(b) - amt(a));
    else if (sort === "amountLow") out.sort((a, b) => amt(a) - amt(b));
    else if (sort === "name") out.sort((a, b) => String(reg.title(a) ?? "").localeCompare(String(reg.title(b) ?? "")));
    return out;
  }, [scoped, status, sort, reg, bandQ.data, rowPicks, picks]);
  const pickChoices = rowPicks.map((p) => ({ param: `pick:${p.key}`, title: p.title, options: [{ value: "", label: p.all }, ...p.options.map((o) => ({ value: o.value, label: `${o.label} ${scoped.filter(o.test).length}` }))] }));

  const activeFilters = (project !== ALL ? 1 : 0) + (period !== "all" ? 1 : 0) + (sort !== "default" ? 1 : 0) + people.filter((p) => picks[p.param]).length + rowPicks.filter((p) => picks[`pick:${p.key}`]).length;
  const create = reg.createAction && reg.createAction.pages.some((p) => canDoAction(p, "create")) ? reg.createAction : null;
  // The card's key: the first of the list's keys this person may use whose `when` holds for the row.
  const actionsAll = reg.cardAction ? (Array.isArray(reg.cardAction) ? reg.cardAction : [reg.cardAction]) : [];
  // Keys only for approvers ask the server once (approval-workflows can-act, the web's useCanApprove).
  const approverModules = [...new Set(actionsAll.map((a) => a.approver).filter((m): m is string => !!m))];
  const approverQ = useQuery({ queryKey: ["can-act", ...approverModules], enabled: approverModules.length > 0, staleTime: 5 * 60_000,
    queryFn: async () => Object.fromEntries(await Promise.all(approverModules.map(async (m) =>
      [m, await crmGet<{ canAct: boolean }>(`/api/approval-workflows/can-act?module=${encodeURIComponent(m)}`).then((d) => !!d.canAct).catch(() => false)] as const))) });
  const actions = actionsAll.filter((a) => (a.open || a.owner || a.pages.some((p) => canDoAction(p, a.right))) && (!a.approver || !!approverQ.data?.[a.approver]));
  // A summary route this person may not read leaves its own figures blank; the rest still show.
  const bandReady = !!reg.band && !!query.data && (!(reg.band.path || reg.band.paths) || bandQ.isFetched);
  const figures = bandReady ? reg.band!.figures(bandQ.data, scoped) : [];
  const lead = bandReady && reg.band!.lead ? reg.band!.lead(bandQ.data, scoped, Object.values(approverQ.data ?? {}).some(Boolean)) : null;
  const leadBar = lead?.bar ?? [];
  const leadTotal = leadBar.reduce((s, x) => s + x.amount, 0);
  const actionsFor = (r: Row) => actions.filter((a) => (!a.when || a.when(r, bandQ.data)) && (!a.open || canOpen(a.open(r)))
    && (!a.owner || a.pages.some((p) => canDoAction(p, a.right)) || String(a.owner(r)) === String(currentUser?.id)));
  const actionFor = (r: Row) => actionsFor(r)[0] ?? null;
  const [dialog, setDialog] = useState<ActionDialog | null>(null);
  const listAction = reg.listAction && reg.listAction.pages.some((p) => canDoAction(p, reg.listAction!.right)) ? reg.listAction : null;
  const [invoicing, setInvoicing] = useState<number | null>(null);
  const [listBusy, setListBusy] = useState(false);
  const runAction = (r: Row, chosen?: CardAction) => {
    const action = chosen ?? actionFor(r);
    if (!action) return;
    if (action.open) { open(action.open(r)); return; }
    if (action.web) { void Linking.openURL(`${API_BASE_URL}${action.web(r)}`); return; }
    if (action.invoice) { setInvoicing(Number(r.BookingId)); return; }
    if (action.dialog) { setDialog(action.dialog(r)); return; }
    if (action.call) {
      const c = action.call(r);
      crmSend(c.path, c.method, c.body).then((d) => { toast.success(c.done(d)); void query.refetch(); }).catch((e: Error) => toast.error(e.message));
      return;
    }
    if (action.to) { const to = action.to(r, bandQ.data); (nav.navigate as (s: string, p?: object) => void)(to.screen, to.params); }
  };
  const form = reg.editForm;
  const canAdd = !!form && !form.noAdd && form.pages.some((p) => canDoAction(p, form.addRight ?? "create"));
  const canEdit = !!form && form.pages.some((p) => canDoAction(p, "edit"));

  const viewEmpty = reg.views?.find((v) => v.key === status)?.empty;
  const emptyText = viewEmpty && !debounced && !activeFilters ? viewEmpty : debounced || status !== firstView || activeFilters ? (reg.noMatch ?? "Nothing matches.") : (reg.emptyOf && bandQ.data ? reg.emptyOf(bandQ.data) : reg.empty);
  const goNew = () => create && (nav.navigate as (s: string, p?: object) => void)(create.screen, create.params);
  // The web's Export to Excel: the rows on the list now, in the page's columns; nothing to export → the key does nothing.
  const exportList = reg.exportCsv ? () => {
    if (!items.length) return;
    void shareCsv(items, reg.exportCsv!.cols(bandQ.data), reg.exportCsv!.file(status)).catch((e: Error) => toast.error(e.message || "Couldn't export."));
  } : undefined;
  const goListAction = () => {
    if (!listAction) return;
    if (listAction.screen) { nav.navigate(listAction.screen as never); return; }
    if (listAction.dialog) {
      // `shown`: the rows on the list now (its tab, search and project), for a key that works on them (Invoices: invoice all due).
      const d = listAction.dialog(project !== ALL ? project : null, project !== ALL ? scoped.filter((r) => r.ProjectName === project) : scoped, items);
      if (d) setDialog(d); else if (listAction.empty) toast.error(listAction.empty);
      return;
    }
    const c = listAction.call;
    if (!c) return;
    setListBusy(true);
    void crmSend<Row>(c.path, c.method).then((d) => { toast.success(c.done(d)); void query.refetch(); })
      .catch((e) => toast.error(e instanceof Error ? e.message : String(e)))
      .finally(() => setListBusy(false));
  };

  const hasBottomFab = !!(create || canAdd);
  const headerSub = query.data
    ? `${items.length.toLocaleString("en-IN")}${items.length !== rows.length ? ` of ${rows.length.toLocaleString("en-IN")}` : ""} ${items.length === 1 ? "record" : "records"}`
    : reg.about;
  const activeFilterSummary = [
    project !== ALL && project,
    period !== (reg.startPeriod ?? "all") && PERIODS.find((p) => p.value === period)?.label,
    sort !== "default" && sortsOf(reg).find((s) => s.value === sort)?.label,
    ...peopleChoices.map((p) => picks[p.param] && p.options.find((o) => o.value === picks[p.param])?.label),
    ...rowPicks.map((p) => picks[`pick:${p.key}`] && p.options.find((o) => o.value === picks[`pick:${p.key}`])?.label),
  ].filter(Boolean) as string[];
  const viewHint = reg.views?.find((v) => v.key === status)?.hint;

  return (
    <>
      {reg.ledger ? (
        <LedgerPage reg={reg} query={query} items={items} tabs={filters} tab={status} onTab={setStatus} onExport={exportList}
          search={search} onSearch={setSearch} filters={activeFilters} onFilter={() => setSheet(true)} emptyText={emptyText}
          filterNote={[project !== ALL && project, period !== "all" && PERIODS.find((p) => p.value === period)?.label, sort !== "default" && sortsOf(reg).find((s) => s.value === sort)?.label].filter(Boolean).join(" · ")}
          byMonth={sort === "default" || sort === "newest" || sort === "oldest"}
          create={create ? { label: create.label, go: goNew } : listAction ? { label: listAction.label, go: goListAction } : null}
          extra={reg.key === "bookings" ? <VillaOffers /> : create && listAction
            ? <View style={{ flexDirection: "row" }}><ActionKey outline label={listBusy && listAction.call ? listAction.call.busy : listAction.label} onPress={goListAction} /></View> : null}
          onOpen={(r) => { const t = reg.open?.(r); return canOpen(t) ? () => open(t) : undefined; }} />
      ) : (
      <View style={{ flex: 1 }}>
        <CommonHeader
          title={parent?.label ?? reg.label}
          subtitle={headerSub}
          showBack={!inTab}
          onBack={inTab ? undefined : () => nav.goBack()}
          rightActions={
            <>
              <HeaderKey icon={Search} label="Search" count={finding || !!search ? 1 : 0} onPress={() => { if (finding) setSearch(""); setFinding((v) => !v); }} />
              <HeaderKey icon={ListFilter} label="Filter and sort" count={activeFilters} onPress={() => setSheet(true)} />
              {exportList ? <HeaderKey icon={Download} label="Export to Excel" onPress={exportList} disabled={!items.length} /> : null}
            </>
          }
          searchBar={finding ? (
            <SearchField value={search} onChangeText={setSearch} placeholder={reg.searchHint ?? (reg.group === "Setup" ? "Search…" : "Search name, mobile, booking, unit…")}
              autoFocus onClear={() => { setSearch(""); setFinding(false); }} />
          ) : undefined}
          tabsBar={filters.length > 0 ? <Tabs tabs={filters} value={status} onChange={setStatus} /> : undefined}
        />

        <DataList<Row>
          query={query}
          items={items}
          keyOf={reg.id}
          emptyText={emptyText}
          emptyIcon={reg.icon}
          bottomInset={(inTab ? TAB_BAR_CLEARANCE : insets.bottom + 24) + (hasBottomFab ? 72 : 0)}
          onScroll={(e) => { const y = e.nativeEvent.contentOffset.y; setSmall((s) => (s ? y > 8 : y > 48)); }}
          header={
            <View style={{ paddingHorizontal: 16, paddingTop: 14, gap: 12 }}>
              {parent?.switcher ? (
                <KeyboardScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
                  contentContainerStyle={{ flexGrow: 1, padding: 3, borderRadius: 14, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border }}>
                  {parent.switcher.map((s) => {
                    const on = reg.key === s.key;
                    const n = switchCounts?.[s.key];
                    return (
                      <Tap key={s.key} onPress={() => !on && nav.setParams({ register: s.key } as never)} accessibilityRole="tab" accessibilityState={{ selected: on }}
                        style={{ flexGrow: 1, alignItems: "center", paddingVertical: 8, paddingHorizontal: 14, borderRadius: 11, backgroundColor: on ? b.accent : "transparent" }}>
                        <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: on ? "#fff" : b.textSecondary }}>
                          {s.label}{n != null ? ` ${n}` : ""}
                        </Text>
                      </Tap>
                    );
                  })}
                </KeyboardScrollView>
              ) : null}
              {lead ? (
                <HeroSurface padding={16}>
                  <Text style={{ fontSize: 24, lineHeight: 30, fontFamily: fonts.heading.semibold, letterSpacing: -0.6, color: onHero.primary, fontVariant: ["tabular-nums"] }}>
                    {lead.value}
                  </Text>
                  <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: onHero.secondary, marginTop: 2 }}>
                    {lead.note}
                  </Text>
                  {leadTotal > 0 ? (
                    <View style={{ flexDirection: "row", height: 7, borderRadius: 4, overflow: "hidden", backgroundColor: onHero.glass, marginTop: 12, gap: 2 }}>
                      {leadBar.filter((x) => x.amount > 0).map((x, i) => (
                        <View key={i} style={{ width: `${(x.amount / leadTotal) * 100}%`, minWidth: 4, borderRadius: 4,
                          backgroundColor: x.tone === "danger" ? b.danger : x.tone === "accent" ? b.accent : b.textFaint }} />
                      ))}
                    </View>
                  ) : null}
                </HeroSurface>
              ) : null}
              {figures.length ? (
                <View style={{ gap: 10 }}>
                  {figures.map((_, i) => i).filter((i) => i % 2 === 0).map((i) => (
                    <View key={i} style={{ flexDirection: "row", gap: 10 }}>
                      {figures.slice(i, i + 2).map((f, idx) => (
                        <Figure
                          key={f.label}
                          label={f.label}
                          value={f.value}
                          sub={f.note}
                          tone={f.alert ? b.danger : i + idx === 2 ? b.success : i + idx === 3 ? b.warning : b.accent}
                        />
                      ))}
                    </View>
                  ))}
                </View>
              ) : null}
              {bandReady && reg.band!.footer && reg.band!.footer(bandQ.data, scoped) ? (
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>{reg.band!.footer(bandQ.data, scoped)}</Text>
              ) : null}
              {viewHint && status !== firstView ? (
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{viewHint}</Text>
              ) : null}
              {listAction ? (
                <View style={{ flexDirection: "row" }}>
                  <ActionKey outline={hasBottomFab} label={listBusy && listAction.call ? listAction.call.busy : listAction.label} onPress={goListAction} />
                </View>
              ) : null}
              {activeFilterSummary.length > 0 ? (
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border }}>
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>
                    {activeFilterSummary.join(" · ")}
                  </Text>
                  <Tap onPress={() => { setProject(ALL); setPeriod(reg.startPeriod ?? "all"); setSort("default"); setPicks({}); }} hitSlop={8} accessibilityRole="button">
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Reset</Text>
                  </Tap>
                </View>
              ) : null}
            </View>
          }
          renderCard={(r) => {
            const t = reg.open?.(r);
            const target = canOpen(t) ? t : null;
            const st = reg.status?.(r);
            const amount = reg.amount?.(r);
            const mobile = reg.mobile ? reg.mobile(r) : r.Mobile;
            const hasPhone = !!mobile && String(mobile).replace(/\D/g, "").length >= 10;
            const lines = (reg.lines?.(r, bandQ.data) ?? []).filter((l): l is string => typeof l === "string" && l.trim() !== "");
            const action = actionFor(r);
            const rowActions = actionsFor(r);
            const hasControls = hasPhone || !!action;
            const showFooter = !!(hasControls || (amount && st));
            const showTopAmount = !!amount && !st && !hasControls;
            const avatarText = reg.avatar?.(r);
            const initText = avatarText ? (avatarText).trim().split(/\s+/).filter(Boolean).slice(0, 2).map((p: string) => p[0]).join("").toUpperCase() || "?" : null;
            const tapEdits = canEdit && !target;
            const canTap = !!(target || tapEdits);
            if (reg.key === "service-tickets") {
              const pTone = ({ Urgent: b.danger, High: b.warning, Normal: b.accent, Low: b.textSecondary } as Record<string, string>)[String(r.Priority || "")] || b.textSecondary;
              const torn = r.Status === "Resolved" || r.Status === "Closed";
              const overdue = !!r.SlaDueDate && !torn && new Date(r.SlaDueDate) < new Date();
              return (
                <View style={{ marginBottom: 14 }}>
                  <TicketPassShell
                    accentColor={pTone}
                    torn={torn}
                    notchSize={20}
                    onPress={canTap ? () => (tapEdits ? setEditing(r) : open(target)) : undefined}
                    headerContent={
                      <View style={{ paddingHorizontal: 15, paddingTop: 12, paddingBottom: 10, gap: 7 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
                            <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.bold, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>{r.TicketNo}</Text>
                            {st ? <Pill label={st} /> : null}
                            {r.Priority ? <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: pTone }}>{r.Priority}</Text> : null}
                          </View>
                          {overdue ? <Pill label="Past SLA" /> : null}
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <Text numberOfLines={2} style={{ flex: 1, fontSize: 15.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, lineHeight: 21 }}>
                            {reg.title(r) || "—"}
                          </Text>
                          {canTap ? <ChevronRight size={17} color={b.textFaint} /> : null}
                        </View>
                        <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                          {joinDot(r.ApplicantName, r.UnitNo, r.ProjectName)}
                        </Text>
                      </View>
                    }
                    stubContent={
                      <View style={{ paddingHorizontal: 15, paddingVertical: 10, gap: 8 }}>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <Text numberOfLines={1} style={{ flex: 1, fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>
                            {joinDot(r.Category, r.AssigneeName ? `Assigned: ${r.AssigneeName}` : "Unassigned")}
                          </Text>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            {hasPhone ? <ContactKeys mobile={mobile} compact /> : null}
                            {rowActions.map((a) => {
                              const c = a.danger ? b.danger : b.accent;
                              return (
                                <Tap
                                  key={a.label}
                                  onPress={() => runAction(r, a)}
                                  accessibilityRole="button"
                                  style={({ pressed }) => ({
                                    paddingHorizontal: 11,
                                    paddingVertical: 5,
                                    borderRadius: 10,
                                    borderWidth: 1,
                                    borderColor: `${c}35`,
                                    backgroundColor: a.outline ? `${c}16` : c,
                                    opacity: pressed ? 0.75 : 1,
                                  })}
                                >
                                  <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: a.outline ? c : "#fff" }}>{a.label}</Text>
                                </Tap>
                              );
                            })}
                          </View>
                        </View>
                        <TicketBarcode serial={r.BookingNo} label={r.SlaDueDate ? `SLA ${String(r.SlaDueDate).slice(0, 10)}` : undefined} />
                      </View>
                    }
                  />
                </View>
              );
            }
            const amtTone = amount
              ? /outstanding|due|overdue|charge/i.test(amount.label) && !/^₹0(\.00)?$/.test(amount.value)
                ? b.warning
                : /paid|received|settled|credited|refund/i.test(amount.label)
                  ? b.success
                  : b.textPrimary
              : b.textPrimary;

            return (
              <Tap
                disabled={!canTap}
                onPress={() => (tapEdits ? setEditing(r) : open(target))}
                accessibilityRole={canTap ? "button" : undefined}
                style={({ pressed }) => ({
                  ...card,
                  borderRadius: 20,
                  padding: 16,
                  marginBottom: 12,
                  opacity: pressed && canTap ? 0.84 : 1,
                  transform: [{ scale: pressed && canTap ? 0.992 : 1 }],
                })}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                  {initText ? <AccentAvatar text={initText} size={44} /> : null}
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, letterSpacing: -0.2, color: b.textPrimary }}>
                      {reg.title(r) || "—"}
                    </Text>
                    {reg.sub(r) ? (
                      <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>
                        {reg.sub(r)}
                      </Text>
                    ) : null}
                  </View>
                  {st ? (
                    <Pill label={st} />
                  ) : showTopAmount ? (
                    <View style={{ alignItems: "flex-end", gap: 1 }}>
                      <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: amtTone, fontVariant: ["tabular-nums"] }}>
                        {amount.value}
                      </Text>
                      <Text style={{ fontSize: 11, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                        {amount.label}
                      </Text>
                    </View>
                  ) : canTap && !showFooter ? (
                    <ChevronRight size={18} color={b.textFaint} />
                  ) : null}
                </View>

                {lines.length ? (
                  <View style={{ marginTop: 10, gap: 4 }}>
                    {lines.map((l, i) => (
                      <Text
                        key={i}
                        numberOfLines={2}
                        style={{
                          fontSize: i === 0 ? 13.5 : 12.5,
                          lineHeight: i === 0 ? 19 : 17,
                          fontFamily: i === 0 ? fonts.body.medium : fonts.body.regular,
                          color: i === 0 ? b.textPrimary : b.textSecondary,
                        }}
                      >
                        {l}
                      </Text>
                    ))}
                  </View>
                ) : null}

                {showFooter ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: b.border }}>
                    <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 90 }}>
                      {amount ? (
                        <View style={{ gap: 1 }}>
                          <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{amount.label}</Text>
                          <Text style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: amtTone, fontVariant: ["tabular-nums"] }}>{amount.value}</Text>
                        </View>
                      ) : null}
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      {hasPhone ? <ContactKeys mobile={mobile} compact /> : null}
                      {action ? rowActions.map((a) => {
                        const c = a.danger ? b.danger : b.accent;
                        return (
                          <Tap
                            key={a.label}
                            onPress={() => runAction(r, a)}
                            accessibilityRole="button"
                            style={({ pressed }) => ({
                              paddingHorizontal: 13,
                              paddingVertical: 7,
                              borderRadius: 12,
                              borderWidth: 1,
                              borderColor: `${c}35`,
                              backgroundColor: a.outline ? `${c}16` : c,
                              opacity: pressed ? 0.75 : 1,
                            })}
                          >
                            <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: a.outline ? c : "#fff" }}>{a.label}</Text>
                          </Tap>
                        );
                      }) : canTap ? (
                        <ChevronRight size={18} color={b.textFaint} />
                      ) : null}
                    </View>
                  </View>
                ) : null}
              </Tap>
            );
          }}
        />

        {create ? (
          <FloatingKey label={create.label} small={small} onPress={goNew} bottom={inTab ? Math.max(insets.bottom, 10) + 6 + 68 + 14 : insets.bottom + 18} />
        ) : canAdd ? (
          <FloatingKey label={form!.addKey ?? form!.addLabel ?? `New ${form!.noun}`} small={small} onPress={() => setEditing("new")} bottom={inTab ? Math.max(insets.bottom, 10) + 6 + 68 + 14 : insets.bottom + 18} />
        ) : null}
      </View>
      )}
      <FilterSheet open={sheet} onClose={() => setSheet(false)} reg={reg} projects={projects}
        project={project} setProject={setProject} period={period} setPeriod={setPeriod} sort={sort} setSort={setSort}
        people={[...peopleChoices, ...pickChoices]} picks={picks} setPick={(k, v) => setPicks((p) => ({ ...p, [k]: v }))}
        onReset={() => { setProject(ALL); setPeriod(reg.startPeriod ?? "all"); setSort("default"); setPicks({}); }} />
      <ActionSheet d={dialog} onClose={() => setDialog(null)} onDone={() => { void query.refetch(); }} />
      {invoicing ? <GenerateInvoiceDialog bookingId={invoicing} onClose={() => setInvoicing(null)} /> : null}
      {form ? <EditSheet form={form} row={editing} canDelete={form.pages.some((p) => canDoAction(p, "delete"))} onClose={() => setEditing(null)} onSaved={() => { void query.refetch(); }}
        onOpen={(() => { const t = editing && editing !== "new" ? reg.open?.(editing) : null; return t && canOpen(t) ? { label: t.to === "booking" ? "Open booking" : "Open", go: () => open(t) } : null; })()} /> : null}
    </>
  );
}

