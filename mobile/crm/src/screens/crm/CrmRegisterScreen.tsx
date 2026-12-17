// Any CRM list (crmRegisters.ts) on the phone: a search box, the statuses present as quick filters, a Filter & sort
// sheet (project, period, order), and one card per row with the buyer's Call / WhatsApp keys and the list's own job
// (Log call). Tap a card for the booking, customer, ticket or document. The same rows the web page shows.
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, RefreshControl, ScrollView, SectionList, Switch, Text, TextInput, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Reanimated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Plus, Search, SlidersHorizontal, Trash2, X } from "lucide-react-native";
import { colors, material } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { DataList, statusText } from "@/components/list/DataList";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { openDocument } from "@/utils/documents";
import { toast } from "@/components/Toast";
import { DateField } from "@/components/form/DateField";
import { useAuth } from "@/auth/AuthContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { planItemsTotal, registerByKey, switchParent, type ActionDialog, type CardAction, type CrmOpen, type CrmRegister, type EditField, type EditForm, type PlanItem } from "./crmRegisters";
import { GenerateInvoiceDialog, VillaOffers } from "./CrmForms";
import { BellKey, initialsOf } from "@/navigation/TopHeader";
import { useBrand } from "@/theme/ThemeContext";
import { AccentAvatar, ActionKey, CRM, ContactKeys, ErrorText, Figure, FloatingKey, MoneyHero, PageTitle, Pill, Ring, RoundKey, SearchField, TAB_BAR_CLEARANCE, Tabs, Tap, joinDot, statusTone, useCardStyle, webGlassStyle } from "./ui";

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
        : o.to === "oc-cc-board" ? canAccessPage("crm-oc-cc")
        : o.to === "cancellation" ? canAccessPage("crm-cancellations")
        : o.to === "refund" ? canAccessPage("crm-refunds")
        : o.to === "invoice" ? canAccessPage("crm-invoices")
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
    : o.to === "afs-qp" ? canAccessPage("crm-afs-query-payment")
    : o.to === "possession" ? canAccessPage("crm-pre-possession") || canAccessPage("crm-possession-notice") || canAccessPage("crm-handover")
    : o.to === "parking-allotment" ? canAccessPage("crm-parking-booking")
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
    else if (o.to === "construction-updates") nav.navigate("CrmConstructionUpdates", { projectId: o.projectId, projectName: o.projectName });
    else if (o.to === "oc-cc-board") nav.navigate("CrmOcCcBoard", undefined);
    else if (o.to === "cancellation") nav.navigate("CrmCancellation", { cancellationId: o.cancellationId, title: o.title });
    else if (o.to === "refund") nav.navigate("CrmRefund", { refundId: o.refundId, title: o.title });
    else if (o.to === "invoice") nav.navigate("CrmInvoice", { invoiceId: o.invoiceId, title: o.title });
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
type Period = "all" | "month" | "lastMonth" | "year";
const PERIODS: { value: Period; label: string }[] = [
  { value: "all", label: "Any time" }, { value: "month", label: "This month" }, { value: "lastMonth", label: "Last month" }, { value: "year", label: "This year" },
];
type Sort = "default" | "newest" | "oldest" | "amountHigh" | "amountLow" | "name";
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

function FilterSheet({ open, onClose, reg, projects, project, setProject, period, setPeriod, sort, setSort, onReset }: {
  open: boolean; onClose: () => void; reg: CrmRegister; projects: string[];
  project: string; setProject: (v: string) => void; period: Period; setPeriod: (v: Period) => void; sort: Sort; setSort: (v: Sort) => void; onReset: () => void;
}) {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const sorts = SORTS.filter((s) => !s.needs || (s.needs === "date" ? !!reg.dateOf : !!reg.amountOf));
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
        <ScrollView contentContainerStyle={{ paddingHorizontal: 20 }}>
          {projects.length > 1 ? group("Project", [ALL, ...projects].map((p) => <Chip key={p} label={p === ALL ? "All projects" : p} active={project === p} onPress={() => setProject(p)} />)) : null}
          {reg.dateOf ? group("Period", PERIODS.map((p) => <Chip key={p.value} label={p.label} active={period === p.value} onPress={() => setPeriod(p.value)} />)) : null}
          {group("Sort", sorts.map((s) => <Chip key={s.value} label={s.label} active={sort === s.value} onPress={() => setSort(s.value)} />))}
        </ScrollView>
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
function EditSheet({ form, row, onClose, onSaved, onOpen, canDelete }: { form: EditForm; row: Row | "new" | null; onClose: () => void; onSaved: () => void; onOpen?: { label: string; go: () => void } | null; canDelete?: boolean }) {
  const insets = useSafeAreaInsets();
  const isNew = row === "new";
  const [vals, setVals] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const record = isNew || !row ? null : (row as Row);
  // A record the list row does not hold whole (a payment plan's milestones) is read before it is changed.
  const loadQ = useQuery({ queryKey: ["crm-edit-load", form.path, record?.Id], enabled: !!record && !!form.load, gcTime: 0, queryFn: () => crmGet(form.load!.path(record!)) });
  const source = useMemo(() => (record ? (form.load ? (loadQ.data ? { ...record, ...form.load.pick(loadQ.data) } : null) : record) : null), [record, loadQ.data, form]);
  const fields = form.fields.filter((f) => isNew || !f.newOnly);
  const ctx = { ...(source ?? {}), ...vals };
  const pathOf = (f: EditField) => (typeof f.optionsFrom?.path === "function" ? f.optionsFrom.path(ctx) : f.optionsFrom?.path ?? null);
  const more = useQueries({ queries: fields.map((f) => { const p = pathOf(f); return { queryKey: ["crm-edit-options", p ?? ""], enabled: !!row && !!p, staleTime: 5 * 60_000, queryFn: () => crmGet(p!) }; }) });
  useEffect(() => {
    if (!row || (!isNew && !source)) return;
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
      const full = record && form.extra ? { ...form.extra(record), ...body } : body;
      const res = record ? await crmSend(form.savePath ? form.savePath(record) : `${form.path}/${record.Id}`, "PUT", full) : await crmSend(form.path, "POST", full);
      toast.success(form.saved ? form.saved(res, isNew) : "Saved");
      onSaved(); onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  // The web page's Delete: its confirm words, then DELETE path/:Id; locked (with the web's reason) while in use.
  const delLock = !isNew && row && form.del?.locked ? form.del.locked(row as Row) : null;
  const remove = () => {
    if (!form.del || isNew || !row) return;
    Alert.alert("Delete", form.del.ask(row as Row), [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: async () => {
        setBusy(true);
        try { const dres = await crmSend<{ message?: string }>(`${form.path}/${(row as Row).Id}`, "DELETE"); toast.success(dres?.message || form.del!.done); onSaved(); onClose(); }
        catch (e) { setErr(e instanceof Error ? e.message : String(e)); setBusy(false); }
      } },
    ]);
  };
  return (
    <Modal visible={!!row} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, ...material.scrim }} onPress={onClose} />
      <View style={{ ...material.panel, borderBottomWidth: 0, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, paddingBottom: insets.bottom + 20, gap: 14 }}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text style={{ flex: 1, fontSize: 18, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{isNew ? form.addLabel ?? `New ${form.noun}` : `Edit ${form.noun}`}</Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close"><X size={18} color={colors.mutedForeground} /></Pressable>
        </View>
        {onOpen ? (
          <View style={{ flexDirection: "row" }}>
            <ActionKey outline label={onOpen.label} onPress={() => { onClose(); onOpen.go(); }} />
          </View>
        ) : null}
        <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 14 }} keyboardShouldPersistTaps="handled">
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
              <Switch value={!!vals[f.key]} onValueChange={(on) => set(f, on)} trackColor={{ true: CRM }} />
            </View>
          ) : (
            <View key={f.key} style={{ gap: 6 }}>
              {label}
              <TextInput value={String(vals[f.key] ?? "")} onChangeText={(t) => set(f, t)}
                keyboardType={f.kind === "number" ? "decimal-pad" : "default"} placeholder={f.hint ?? (f.kind === "date" ? "YYYY-MM-DD" : undefined)} placeholderTextColor={`${colors.mutedForeground}99`}
                style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, fontFamily: fonts.body.regular, color: colors.foreground, backgroundColor: colors.card }} />
            </View>
          );
        })}
        </ScrollView>
        {err ? <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: "#ef4444" }}>{err}</Text> : null}
        {locked ? null : (
        <Pressable onPress={save} disabled={busy || (!!record && !source)}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 14, borderRadius: 14, backgroundColor: CRM, opacity: busy ? 0.6 : pressed ? 0.85 : 1 })}>
          {busy ? <ActivityIndicator size="small" color="#fff" /> : null}
          <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: "#fff" }}>{isNew ? (form.addLabel && !form.addLabel.startsWith("New ") ? form.addLabel : `Add ${form.noun}`) : "Save"}</Text>
        </Pressable>
        )}
        {canDelete && form.del && !isNew ? (
          delLock ? (
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, textAlign: "center" }}>{delLock}</Text>
          ) : (
            <Pressable onPress={remove} disabled={busy}
              style={({ pressed }) => ({ alignItems: "center", paddingVertical: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.destructive, opacity: busy ? 0.6 : pressed ? 0.8 : 1 })}>
              <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: colors.destructive }}>Delete</Text>
            </Pressable>
          )
        ) : null}
      </View>
    </Modal>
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
    setBusy(true);
    try {
      const body = d.notes || d.send || d.date ? { ...(d.send ?? {}), ...(d.notes ? { [d.notes.key]: notes.trim() || (d.notes.value !== undefined ? null : undefined) } : {}), ...(d.date ? { [d.date.key]: dateVal || undefined } : {}) } : undefined;
      const res = await crmSend(d.path, d.method, body);
      toast.success(d.done(res)); onDone(); onClose();
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  const tone = d.danger ? b.danger : b.accent;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        style={{ flex: 1, justifyContent: "flex-end", alignItems: "center", ...material.scrim }}
        onPress={onClose}
      >
        <Pressable
          onPress={() => {}}
          style={{
            width: "100%", maxWidth: 680, ...material.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, borderBottomWidth: 0,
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
          <Pressable onPress={go} disabled={busy || (!!d.notes?.required && !notes.trim()) || (!!d.date?.required && !dateVal)}
            style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 13, borderRadius: 14, backgroundColor: tone, opacity: busy || (!!d.notes?.required && !notes.trim()) ? 0.5 : pressed ? 0.85 : 1 })}>
            {busy ? <ActivityIndicator size="small" color="#fff" /> : null}
            <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: "#fff" }}>{busy ? d.busy : d.confirm}</Text>
          </Pressable>
        </View>
      </Pressable>
      </Pressable>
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
function LedgerPage({ reg, query, items, tabs, tab, onTab, search, onSearch, filters, filterNote, onFilter, emptyText, byMonth, create, extra, onOpen }: {
  reg: CrmRegister; query: UseQueryResult<Row[], Error>; items: Row[]; tabs: Tab[]; tab: string; onTab: (k: string) => void;
  search: string; onSearch: (v: string) => void; filters: number; filterNote: string; onFilter: () => void; emptyText: string; byMonth: boolean;
  create?: { label: string; go: () => void } | null; extra?: React.ReactNode; onOpen: (r: Row) => (() => void) | undefined;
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
      <View style={[{ paddingTop: insets.top + 8, backgroundColor: b.chrome, borderBottomWidth: 1, borderBottomColor: b.border }, webGlassStyle(24)]}>
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 16, height: 48 }}>
            {finding ? (
              <View style={{ flex: 1 }}><SearchField value={search} onChangeText={onSearch} placeholder={reg.searchHint} autoFocus onClear={() => { onSearch(""); setFinding(false); }} /></View>
            ) : (
              <>
                {inTab ? null : <RoundKey icon={ChevronLeft} label="Back" onPress={() => nav.goBack()} />}
                <PageTitle title={reg.label} small={small} />
                <RoundKey icon={Search} label="Search" onPress={() => setFinding(true)} />
              </>
            )}
            <RoundKey icon={SlidersHorizontal} label="Filter and sort" onPress={onFilter} count={filters} />
            {finding ? null : <BellKey />}
          </View>
          <Tabs tabs={tabs} value={tab} onChange={onTab} />
        </View>
      </View>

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
  const [period, setPeriod] = useState<Period>("all");
  const [sort, setSort] = useState<Sort>("default");
  const [sheet, setSheet] = useState(false);
  const [editing, setEditing] = useState<Row | "new" | null>(null);
  // A page of several lists (Welcome Calls' views) switches in place; filters start afresh on the other list.
  const parent = reg.switcher ? reg : switchParent(reg.key);
  const firstView = reg.views ? reg.defaultView ?? reg.views[0].key : ALL;
  useEffect(() => { setStatus(firstView); setProject(ALL); setPeriod("all"); setSort("default"); }, [reg.key, firstView]);
  const card = useCardStyle();

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const serverTerm = reg.serverSearch ? debounced : "";
  const query = useQuery({
    queryKey: ["crm", reg.key, serverTerm],
    queryFn: async () => {
      const page = (n: number) => crmGet(`${reg.path}${reg.serverSearch ? `${reg.path.includes("?") ? "&" : "?"}page=${n}&pageSize=200${serverTerm ? `&search=${encodeURIComponent(serverTerm)}` : ""}` : ""}`);
      const body = await page(1);
      // Kept whole for the figures band, which reads the same response.
      qc.setQueryData(["crm-body", reg.key, serverTerm], body);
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
    queryKey: reg.band?.path ? ["crm-band", reg.key] : ["crm-body", reg.key, serverTerm],
    queryFn: () => crmGet(reg.band!.path!),
    enabled: !!reg.band?.path,
  });
  useEffect(() => { if (reg.band?.path && query.dataUpdatedAt) void bandQ.refetch(); }, [query.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const countsQ = useQuery({ queryKey: ["crm-switch", parent?.key ?? ""], enabled: !!parent?.switcherCounts, queryFn: () => crmGet(parent!.switcherCounts!.path) });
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
    const out = scoped.filter((r) => (reg.views ? !view || view.test(r, bandQ.data) : status === ALL || reg.status?.(r) === status));
    const time = (r: Row) => { const d = reg.dateOf?.(r); return d ? new Date(d).getTime() : 0; };
    const amt = (r: Row) => Number(reg.amountOf?.(r)) || 0;
    // The ledger look groups by month, so as listed it runs by date (rows of one day keep the server's order).
    if (sort === "newest" || (sort === "default" && reg.ledger && reg.dateOf)) out.sort((a, b) => time(b) - time(a));
    else if (sort === "oldest") out.sort((a, b) => time(a) - time(b));
    else if (sort === "amountHigh") out.sort((a, b) => amt(b) - amt(a));
    else if (sort === "amountLow") out.sort((a, b) => amt(a) - amt(b));
    else if (sort === "name") out.sort((a, b) => String(reg.title(a) ?? "").localeCompare(String(reg.title(b) ?? "")));
    return out;
  }, [scoped, status, sort, reg, bandQ.data]);

  const activeFilters = (project !== ALL ? 1 : 0) + (period !== "all" ? 1 : 0) + (sort !== "default" ? 1 : 0);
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
  const bandReady = !!reg.band && !!query.data && (!reg.band.path || bandQ.isFetched);
  const figures = bandReady ? reg.band!.figures(bandQ.data, scoped) : [];
  const lead = bandReady && reg.band!.lead ? reg.band!.lead(bandQ.data, scoped, Object.values(approverQ.data ?? {}).some(Boolean)) : null;
  const leadBar = lead?.bar ?? [];
  const leadTotal = leadBar.reduce((s, x) => s + x.amount, 0);
  const actionsFor = (r: Row) => actions.filter((a) => (!a.when || a.when(r)) && (!a.open || canOpen(a.open(r)))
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
    if (action.invoice) { setInvoicing(Number(r.BookingId)); return; }
    if (action.dialog) { setDialog(action.dialog(r)); return; }
    if (action.call) {
      const c = action.call(r);
      crmSend(c.path, c.method, c.body).then((d) => { toast.success(c.done(d)); void query.refetch(); }).catch((e: Error) => toast.error(e.message));
      return;
    }
    if (action.to) { const to = action.to(r); (nav.navigate as (s: string, p?: object) => void)(to.screen, to.params); }
  };
  const form = reg.editForm;
  const canAdd = !!form && !form.noAdd && form.pages.some((p) => canDoAction(p, form.addRight ?? "create"));
  const canEdit = !!form && form.pages.some((p) => canDoAction(p, "edit"));

  const emptyText = debounced || status !== firstView || activeFilters ? "Nothing matches." : reg.empty;
  const goNew = () => create && (nav.navigate as (s: string, p?: object) => void)(create.screen, create.params);
  const goListAction = () => {
    if (!listAction) return;
    if (listAction.screen) { nav.navigate(listAction.screen as never); return; }
    if (listAction.dialog) { setDialog(listAction.dialog(project !== ALL ? project : null)); return; }
    const c = listAction.call;
    if (!c) return;
    setListBusy(true);
    void crmSend<Row>(c.path, c.method).then((d) => { toast.success(c.done(d)); void query.refetch(); })
      .catch((e) => toast.error(e instanceof Error ? e.message : String(e)))
      .finally(() => setListBusy(false));
  };

  return (
    <>
      {reg.ledger ? (
        <LedgerPage reg={reg} query={query} items={items} tabs={filters} tab={status} onTab={setStatus}
          search={search} onSearch={setSearch} filters={activeFilters} onFilter={() => setSheet(true)} emptyText={emptyText}
          filterNote={[project !== ALL && project, period !== "all" && PERIODS.find((p) => p.value === period)?.label, sort !== "default" && SORTS.find((s) => s.value === sort)?.label].filter(Boolean).join(" · ")}
          byMonth={sort === "default" || sort === "newest" || sort === "oldest"}
          create={create ? { label: create.label, go: goNew } : listAction ? { label: listAction.label, go: goListAction } : null}
          extra={reg.key === "bookings" ? <VillaOffers /> : create && listAction
            ? <View style={{ flexDirection: "row" }}><ActionKey outline label={listBusy && listAction.call ? listAction.call.busy : listAction.label} onPress={goListAction} /></View> : null}
          onOpen={(r) => { const t = reg.open?.(r); return canOpen(t) ? () => open(t) : undefined; }} />
      ) : (
      <DataList<Row>
        query={query}
        items={items}
        keyOf={reg.id}
        filters={filters}
        activeFilter={status}
        onFilter={setStatus}
        emptyText={emptyText}
        header={
          <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
            {parent?.switcher ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ marginBottom: 10 }} contentContainerStyle={{ flexGrow: 1, padding: 4, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
                {parent.switcher.map((s) => {
                  const on = reg.key === s.key;
                  const n = switchCounts?.[s.key];
                  return (
                    <Pressable key={s.key} onPress={() => !on && nav.setParams({ register: s.key } as never)} accessibilityRole="tab" accessibilityState={{ selected: on }}
                      style={{ flexGrow: 1, alignItems: "center", paddingVertical: 9, paddingHorizontal: 14, borderRadius: 12, backgroundColor: on ? CRM : "transparent" }}>
                      <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: on ? "#fff" : colors.mutedForeground }}>{s.label}{n != null ? ` ${n}` : ""}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
            <View style={{ flexDirection: "row", gap: 8 }}>
              <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
                <Search size={13} color={colors.mutedForeground} />
                <TextInput
                  value={search}
                  onChangeText={setSearch}
                  placeholder={reg.searchHint ?? (reg.group === "Setup" ? "Search…" : "Search name, mobile, booking, unit…")}
                  placeholderTextColor={`${colors.mutedForeground}99`}
                  style={{ flex: 1, color: colors.foreground, fontFamily: fonts.body.regular, fontSize: 14, paddingVertical: 12 }}
                />
              </View>
              <Pressable onPress={() => setSheet(true)} accessibilityLabel="Filter and sort"
                style={{ width: 48, alignItems: "center", justifyContent: "center", borderRadius: 16, borderWidth: 1, borderColor: activeFilters ? `${CRM}80` : colors.border, backgroundColor: activeFilters ? `${CRM}22` : colors.card }}>
                <SlidersHorizontal size={16} color={activeFilters ? CRM : colors.mutedForeground} />
                {activeFilters ? (
                  <View style={{ position: "absolute", top: -5, right: -5, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: CRM, alignItems: "center", justifyContent: "center" }}>
                    <Text style={{ color: "#fff", fontSize: 9, fontFamily: fonts.heading.bold }}>{activeFilters}</Text>
                  </View>
                ) : null}
              </Pressable>
            </View>
            {create ? (
              <View style={{ flexDirection: "row", marginTop: 10 }}>
                <ActionKey label={create.label} icon={Plus} onPress={goNew} />
              </View>
            ) : null}
            {lead ? (
              <View style={{ marginTop: 10, gap: 6 }}>
                <Text style={{ fontSize: 24, fontFamily: fonts.heading.bold, color: colors.foreground, fontVariant: ["tabular-nums"] }}>{lead.value}</Text>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{lead.note}</Text>
                {leadTotal > 0 ? (
                  <View style={{ flexDirection: "row", height: 10, borderRadius: 5, overflow: "hidden", backgroundColor: colors.border }}>
                    {leadBar.filter((x) => x.amount > 0).map((x, i) => (
                      <View key={i} style={{ width: `${(x.amount / leadTotal) * 100}%`, minWidth: 3,
                        backgroundColor: x.tone === "danger" ? colors.destructive : x.tone === "accent" ? CRM : colors.mutedForeground }} />
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}
            {figures.length ? (
              <View style={{ gap: 10, marginTop: 10 }}>
                {figures.map((_, i) => i).filter((i) => i % 2 === 0).map((i) => (
                  <View key={i} style={{ flexDirection: "row", gap: 10 }}>
                    {figures.slice(i, i + 2).map((f) => <Figure key={f.label} label={f.label} value={f.value} sub={f.note} tone={f.alert ? colors.destructive : undefined} />)}
                  </View>
                ))}
              </View>
            ) : null}
            {listAction ? (
              <View style={{ flexDirection: "row", marginTop: 10 }}>
                <ActionKey label={listBusy && listAction.call ? listAction.call.busy : listAction.label} onPress={() => {
                  if (listAction.screen) { nav.navigate(listAction.screen as never); return; }
                  if (listAction.dialog) { setDialog(listAction.dialog(project !== ALL ? project : null)); return; }
                  const c = listAction.call;
                  if (!c || listBusy) return;
                  setListBusy(true);
                  crmSend(c.path, c.method).then((d) => { toast.success(c.done(d)); void query.refetch(); })
                    .catch((e: Error) => toast.error(e.message || "That didn't go through")).finally(() => setListBusy(false));
                }} />
              </View>
            ) : null}
            {canAdd ? (
              <View style={{ flexDirection: "row", marginTop: 10 }}>
                <ActionKey label={form!.addLabel ?? `New ${form!.noun}`} icon={Plus} onPress={() => setEditing("new")} />
              </View>
            ) : null}
            {query.data ? (
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 10, paddingHorizontal: 4 }}>
                {items.length === rows.length ? `${rows.length} shown` : `${items.length} of ${rows.length} shown`}
                {project !== ALL ? ` · ${project}` : ""}
                {period !== "all" ? ` · ${PERIODS.find((p) => p.value === period)?.label}` : ""}
              </Text>
            ) : null}
          </View>
        }
        renderCard={(r) => {
          const t = reg.open?.(r);
          const target = canOpen(t) ? t : null;
          const st = reg.status?.(r);
          const amount = reg.amount?.(r);
          const mobile = reg.mobile ? reg.mobile(r) : r.Mobile;
          const lines = (reg.lines?.(r) ?? []).filter((l): l is string => typeof l === "string" && l.trim() !== "");
          const action = actionFor(r);
          const rowActions = actionsFor(r);
          const footer = !!(amount || mobile || action);
          const avatarText = reg.avatar?.(r);
          const initText = avatarText ? (avatarText).trim().split(/\s+/).filter(Boolean).slice(0, 2).map((p: string) => p[0]).join("").toUpperCase() || "?" : null;
          // If this row has a navigable target (booking, invoice, etc.), tap goes there;
          // the edit sheet opens only for pure setup registers that have no dedicated screen.
          const tapEdits = canEdit && !target;
          return (
            <Pressable
              disabled={!target && !canEdit}
              onPress={() => (tapEdits ? setEditing(r) : open(target))}
              style={({ pressed }) => ({
                ...card, padding: 16, marginBottom: 12, opacity: pressed ? 0.8 : 1,
              })}
            >
              {/* Who and where it stands, then the details, then the money and the keys. */}
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
                {initText ? <AccentAvatar text={initText} size={40} /> : null}
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{reg.title(r) || "—"}</Text>
                  {reg.sub(r) ? <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 3, fontVariant: ["tabular-nums"] }}>{reg.sub(r)}</Text> : null}
                </View>
                {st ? <Pill label={st} /> : null}
                {(target || tapEdits) && !footer ? <ChevronRight size={18} color={colors.mutedForeground} style={{ marginTop: 2 }} /> : null}
              </View>
              {lines.length ? (
                <View style={{ marginTop: 10, gap: 4 }}>
                  {lines.map((l, i) => (
                    <Text key={i} numberOfLines={2} style={{ fontSize: 13, fontFamily: fonts.body.regular, color: i === 0 ? colors.foreground : colors.mutedForeground }}>{l}</Text>
                  ))}
                </View>
              ) : null}
              {footer ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 10, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                  <View style={{ flexGrow: 1, flexShrink: 1 }}>
                    {amount ? (
                      <>
                        <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{amount.label}</Text>
                        <Text style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: colors.foreground, fontVariant: ["tabular-nums"] }}>{amount.value}</Text>
                      </>
                    ) : null}
                  </View>
                  {mobile ? <ContactKeys mobile={mobile} compact /> : null}
                  {action ? rowActions.map((a) => {
                    const c = a.danger ? colors.destructive : CRM;
                    return (
                      <Pressable key={a.label} onPress={() => runAction(r, a)}
                        style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: c, backgroundColor: a.outline ? "transparent" : c, opacity: pressed ? 0.75 : 1 })}>
                        <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: a.outline ? c : "#fff" }}>{a.label}</Text>
                      </Pressable>
                    );
                  }) : target || tapEdits ? <ChevronRight size={18} color={colors.mutedForeground} /> : null}
                </View>
              ) : null}
            </Pressable>
          );
        }}
      />
      )}
      <FilterSheet open={sheet} onClose={() => setSheet(false)} reg={reg} projects={projects}
        project={project} setProject={setProject} period={period} setPeriod={setPeriod} sort={sort} setSort={setSort}
        onReset={() => { setProject(ALL); setPeriod("all"); setSort("default"); }} />
      <ActionSheet d={dialog} onClose={() => setDialog(null)} onDone={() => { void query.refetch(); }} />
      {invoicing ? <GenerateInvoiceDialog bookingId={invoicing} onClose={() => setInvoicing(null)} /> : null}
      {form ? <EditSheet form={form} row={editing} canDelete={form.pages.some((p) => canDoAction(p, "delete"))} onClose={() => setEditing(null)} onSaved={() => { void query.refetch(); }}
        onOpen={(() => { const t = editing && editing !== "new" ? reg.open?.(editing) : null; return t && canOpen(t) ? { label: t.to === "booking" ? "Open booking" : "Open", go: () => open(t) } : null; })()} /> : null}
    </>
  );
}

