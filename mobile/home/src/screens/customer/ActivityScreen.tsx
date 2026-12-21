// Updates & Approvals — unified Customer Approval Center (Agreement, Sale Deed, Possession Notice,
// Transfer Deed + pending actions) alongside the searchable, tappable Updates History feed.
import { useEffect, useMemo, useState } from "react";
import { Platform, ScrollView, Text, TextInput, View } from "react-native";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarCheck2, CheckCircle2, ChevronRight, CreditCard, Eye,
  FileCheck2, FileSignature, FileText, History, Landmark, LifeBuoy, Search, ShieldCheck,
  Square, SquareCheckBig, X, type LucideIcon,
} from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { toast } from "@/components/Toast";
import { useKeyboardNudge } from "@/components/KeyboardAvoid";
import { pdfPath, portal, type ActivityItem } from "@/api/customerPortalApi";
import { useCustomer } from "@/customer/CustomerContext";
import { useNeedsYou } from "@/customer/todo";
import {
  ActionBanner, BottomSheet, Button, ConfirmSheet, Divider, ErrorText, GlassSheen, ListRow, Loading,
  Muted, Page, Panel, Pill, Row, Section, SegmentedSlider, Tap, ago, fmtDate, money, smoothLayout,
} from "@/customer/ui";
import type { CustomerStackParamList } from "@/navigation/CustomerStack";
import { openCustomerScreen } from "@/navigation/navigationRef";
import { openDocument } from "@/utils/documents";

const TABS = [
  { key: "approvals", label: "Approvals" },
  { key: "history", label: "History" },
] as const;

const FILTERS: { key: string; label: string }[] = [
  { key: "", label: "All" },
  { key: "agreement", label: "Agreement" },
  { key: "legal", label: "Legal & Registry" },
  { key: "payment", label: "Payments" },
  { key: "document", label: "Documents" },
  { key: "ticket", label: "Support" },
];

const ICON_OF: Record<string, { icon: LucideIcon; label: string; route: string }> = {
  agreement: { icon: FileText, label: "Agreement", route: "CustomerDocuments" },
  legal: { icon: Landmark, label: "Legal", route: "CustomerDocuments" },
  payment: { icon: CreditCard, label: "Payment", route: "CustomerPayments" },
  document: { icon: FileCheck2, label: "Document", route: "CustomerDocuments" },
  ticket: { icon: LifeBuoy, label: "Support", route: "CustomerRequests" },
};

const isRecheck = (status: string | null | undefined) => status === "Recheck" || status === "RecheckRequested";
const docLabel = (d: { Label?: string | null; DocumentType: string }) =>
  d.Label || d.DocumentType.replace(/([A-Z])/g, " $1").trim();

const when = (d: string) =>
  new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

function dayGroup(iso: string): string {
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days <= 7) return "This week";
  return "Earlier";
}

function ReviewApprovalBlock({
  title,
  confirmTitle,
  summary,
  busy,
  onApprove,
  onOpenRecheck,
}: {
  title: string;
  confirmTitle: string;
  summary: { label: string; value: string }[];
  busy: boolean;
  onApprove: () => void;
  onOpenRecheck: () => void;
}) {
  const brand = useBrand();
  const [checked, setChecked] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <View style={{ gap: 10 }}>
      <View style={{
        borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, gap: 6,
        backgroundColor: brand.surfaceGlass, borderWidth: 1, borderColor: brand.border,
      }}>
        {summary.map((r) => <Row key={r.label} label={r.label} value={r.value || "—"} />)}
      </View>
      <Tap
        onPress={() => setChecked((v) => !v)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 2 }}
      >
        {checked
          ? <SquareCheckBig size={18} color={brand.accent} style={{ marginTop: 1 }} />
          : <Square size={18} color={brand.textSecondary} style={{ marginTop: 1 }} />}
        <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.medium, color: brand.textSecondary }}>
          I have reviewed {title.toLowerCase()} and confirm the details above are accurate.
        </Text>
      </Tap>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Button label="Approve" disabled={!checked} busy={busy} onPress={() => setConfirmOpen(true)} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Recheck" kind="line" disabled={busy} onPress={onOpenRecheck} />
        </View>
      </View>
      <ConfirmSheet
        open={confirmOpen}
        title={confirmTitle}
        message="This sends your formal approval to our legal team."
        confirmLabel="Confirm Approval"
        busy={busy}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => { setConfirmOpen(false); onApprove(); }}
      />
    </View>
  );
}

export default function CustomerActivityScreen() {
  const brand = useBrand();
  const nav = useNavigation();
  const route = useRoute<RouteProp<CustomerStackParamList, "CustomerActivity">>();
  const qc = useQueryClient();
  const nudge = useKeyboardNudge();
  const { appId, timeline, readOnly } = useCustomer();
  const enabled = appId != null;

  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>(route.params?.tab || "approvals");
  useEffect(() => {
    if (route.params?.tab) setTab(route.params.tab);
  }, [route.params?.tab]);

  const feed = useQuery({ queryKey: ["portal-activity", appId], queryFn: () => portal.activity(appId as number), enabled });
  const needs = useNeedsYou(appId);
  const agQ = useQuery({ queryKey: ["portal-agreement", appId], queryFn: () => portal.agreement(appId as number), enabled });
  const docsQ = useQuery({ queryKey: ["portal-agreement-documents", appId], queryFn: () => portal.agreementDocuments(appId as number), enabled });
  const t = timeline.data;
  const deedQ = useQuery({ queryKey: ["portal-sales-deed", appId], queryFn: () => portal.salesDeed(appId as number), enabled: enabled && !!t?.salesDeed?.SentToCustomerAt });
  const transferQ = useQuery({ queryKey: ["portal-transfer-deeds"], queryFn: portal.transferDeeds });

  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [recheckTarget, setRecheckTarget] = useState<"agreement" | "salesDeed" | null>(null);
  const [recheckText, setRecheckText] = useState("");
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [disputeText, setDisputeText] = useState("");
  const [confirmDeedId, setConfirmDeedId] = useState<number | null>(null);

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ["portal-activity", appId] });
    qc.invalidateQueries({ queryKey: ["portal-needs-you"] });
    qc.invalidateQueries({ queryKey: ["portal-timeline"] });
    qc.invalidateQueries({ queryKey: ["portal-agreement", appId] });
    qc.invalidateQueries({ queryKey: ["portal-agreement-documents", appId] });
    qc.invalidateQueries({ queryKey: ["portal-sales-deed", appId] });
    qc.invalidateQueries({ queryKey: ["portal-transfer-deeds"] });
    qc.invalidateQueries({ queryKey: ["portal-applications"] });
  };

  const agMut = useMutation({
    mutationFn: ({ decision, remarks }: { decision: "Approve" | "Recheck"; remarks: string }) =>
      portal.respondAgreement(appId as number, decision, remarks),
    onSuccess: (_r, { decision }) => {
      toast.success(decision === "Approve" ? "Agreement approved" : "Recheck requested");
      setRecheckTarget(null); setRecheckText("");
      refreshAll();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't submit response"),
  });

  const sdMut = useMutation({
    mutationFn: ({ decision, remarks }: { decision: "Approve" | "Recheck"; remarks: string }) =>
      portal.respondSalesDeed(appId as number, decision, remarks),
    onSuccess: (_r, { decision }) => {
      toast.success(decision === "Approve" ? "Sale deed approved" : "Recheck requested");
      setRecheckTarget(null); setRecheckText("");
      refreshAll();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't submit response"),
  });

  const acceptDateMut = useMutation({
    mutationFn: () => portal.acceptAgreementDate(appId as number),
    onSuccess: () => { toast.success("Date accepted — sent for final sign-off"); refreshAll(); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't accept date"),
  });

  const possessionMut = useMutation({
    mutationFn: (decision: "Acknowledge" | "Dispute") =>
      portal.respondPossession(appId as number, decision, decision === "Dispute" ? disputeText.trim() : undefined),
    onSuccess: (_r, decision) => {
      toast.success(decision === "Acknowledge" ? "Possession notice acknowledged" : "Dispute submitted — our team will follow up");
      setDisputeOpen(false); setDisputeText("");
      refreshAll();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't send response"),
  });

  const deedMut = useMutation({
    mutationFn: (deedId: number) => portal.deedAction(deedId, "respond", { decision: "Approved" }),
    onSuccess: () => {
      toast.success("Transfer deed draft approved");
      setConfirmDeedId(null);
      refreshAll();
    },
    onError: (e) => {
      setConfirmDeedId(null);
      toast.error(e instanceof Error ? e.message : "Couldn't approve draft");
    },
  });

  const ag = agQ.data;
  const docs = docsQ.data || [];
  const onFileCount = docs.filter((d) => d.FileName && d.Status !== "Rejected").length;
  const mandatoryMissing = docs.filter((d) => d.CanUpload && d.IsMandatory).length;
  const sd = t?.salesDeed;
  const deed = deedQ.data?.deed;
  const deedPapers = deedQ.data?.documents || [];
  const notice = t?.possessionNotice;
  const pendingTransferDeeds = (transferQ.data || []).filter((v) => v.todo > 0);

  const agPending = !readOnly && !!ag?.SentToCustomerAt && ag.CustomerApprovalStatus === "Pending";
  const agDatePending = !readOnly && ag?.CustomerApprovalStatus === "Approved" && !ag.AgreementDate && ag.ProposedDateStatus === "PendingCustomerReview";
  const sdPending = !readOnly && !!sd?.SentToCustomerAt && sd.CustomerApprovalStatus === "Pending";
  const noticePending = !readOnly && notice?.Status === "Sent";

  const otherNeeds = (needs.data || []).filter((x) => {
    if (x.kind === "agreementReview" && agPending) return false;
    if (x.kind === "agreementDate" && agDatePending) return false;
    if (x.kind === "salesDeedReview" && sdPending) return false;
    if (x.kind === "possessionNotice" && noticePending) return false;
    if (x.kind === "transferDeed" && pendingTransferDeeds.length > 0) return false;
    return true;
  });

  const pendingCount =
    (agPending ? 1 : 0) +
    (agDatePending ? 1 : 0) +
    (sdPending ? 1 : 0) +
    (noticePending ? 1 : 0) +
    pendingTransferDeeds.length +
    otherNeeds.length;

  const completedDecisions: { label: string; sub: string; state: "approved" | "recheck" }[] = [
    ag?.CustomerApprovalStatus === "Approved"
      ? { label: `Agreement ${ag.AgreementNo || ""} approved`, sub: ag.CustomerApprovedAt ? `Approved on ${fmtDate(ag.CustomerApprovedAt)}` : "Approved", state: "approved" }
      : isRecheck(ag?.CustomerApprovalStatus)
        ? { label: `Agreement ${ag?.AgreementNo || ""} recheck requested`, sub: ag?.LastRecheckRemarks || "Awaiting team revision", state: "recheck" }
        : null,
    sd?.CustomerApprovalStatus === "Approved"
      ? { label: `Sale deed ${sd.DeedNo || ""} approved`, sub: deed?.CustomerApprovedAt ? `Approved on ${fmtDate(deed.CustomerApprovedAt)}` : "Approved", state: "approved" }
      : isRecheck(sd?.CustomerApprovalStatus)
        ? { label: `Sale deed ${sd?.DeedNo || ""} recheck requested`, sub: deed?.CustomerRecheckRemarks || "Awaiting legal revision", state: "recheck" }
        : null,
    notice?.Status === "Acknowledged"
      ? { label: `Possession notice ${notice.NoticeNo} acknowledged`, sub: notice.AcknowledgedAt ? `On ${fmtDate(notice.AcknowledgedAt)}` : "Acknowledged", state: "approved" }
      : notice?.Status === "Disputed"
        ? { label: `Possession notice ${notice.NoticeNo} disputed`, sub: notice.DisputeReason || "Under review by handover team", state: "recheck" }
        : null,
    ...(transferQ.data || [])
      .filter((v) => v.deed.MyApproval === "Approved")
      .map((v) => ({ label: `Transfer deed ${v.deed.DeedNo} approved`, sub: `${v.deed.Property} (${v.role})`, state: "approved" as const })),
  ].filter(Boolean) as { label: string; sub: string; state: "approved" | "recheck" }[];

  const list = useMemo(() => {
    const base = filter ? (feed.data || []).filter((e) => e.type === filter) : feed.data || [];
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter((e) => e.title.toLowerCase().includes(q) || (e.detail || "").toLowerCase().includes(q));
  }, [feed.data, filter, query]);

  const groups = useMemo(() => {
    const order = ["Today", "Yesterday", "This week", "Earlier"];
    const map = new Map<string, ActivityItem[]>();
    for (const item of list) {
      const g = dayGroup(item.at);
      map.set(g, [...(map.get(g) || []), item]);
    }
    return order.filter((k) => map.has(k)).map((k) => ({ title: k, items: map.get(k)! }));
  }, [list]);

  const openFile = (path: string, name: string) =>
    openDocument(path, name).catch((e) => toast.error(e instanceof Error ? e.message : "Couldn't open document"));

  const inputStyle = [
    {
      borderWidth: 1, borderColor: brand.border, borderRadius: 14, padding: 12,
      minHeight: 88, textAlignVertical: "top", color: brand.textPrimary,
      backgroundColor: brand.surfaceGlass, fontFamily: fonts.body.regular, fontSize: 14,
    } as const,
    Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
  ];

  return (
    <Page onRefresh={() => Promise.all([feed.refetch(), timeline.refetch(), needs.refetch(), agQ.refetch(), docsQ.refetch(), deedQ.refetch(), transferQ.refetch()])}>
      <SegmentedSlider
        items={TABS.map((x) => ({
          key: x.key,
          label: x.label,
          badge: x.key === "approvals" ? pendingCount : 0,
        }))}
        value={tab}
        onChange={setTab}
      />

      {tab === "approvals" ? (
        <>
          {readOnly ? (
            <Muted>You're viewing this property read-only. Only the main applicant can submit approvals.</Muted>
          ) : null}

          {agPending && ag ? (
            <Panel title={`Agreement For Sale · ${ag.AgreementNo || ""}`} icon={FileText} right={<Pill label="Pending Review" />}>
              <Muted>Review your agreement details before giving your formal approval.</Muted>
              {mandatoryMissing > 0 ? (
                <ActionBanner
                  tone="gold"
                  title={`Upload ${mandatoryMissing} required document${mandatoryMissing > 1 ? "s" : ""} first`}
                  sub="Mandatory papers must be uploaded before approving the agreement."
                  cta="Open Papers"
                  onPress={() => openCustomerScreen("CustomerDocuments", undefined, nav.navigate as never)}
                />
              ) : (
                <ReviewApprovalBlock
                  title="the agreement"
                  confirmTitle="Approve Agreement?"
                  summary={[
                    { label: "Agreement No.", value: ag.AgreementNo || "—" },
                    { label: "Legal Name", value: ag.LegalName || "—" },
                    { label: "Unit", value: ag.UnitNo || "—" },
                    { label: "Total Value", value: money(ag.TotalValue) },
                    { label: "Documents on file", value: String(onFileCount) },
                  ]}
                  busy={agMut.isPending}
                  onApprove={() => agMut.mutate({ decision: "Approve", remarks: "" })}
                  onOpenRecheck={() => { setRecheckText(""); setRecheckTarget("agreement"); }}
                />
              )}
              <Button label="Open Full Agreement & Papers" kind="line" onPress={() => openCustomerScreen("CustomerDocuments", undefined, nav.navigate as never)} />
            </Panel>
          ) : null}

          {agDatePending && ag ? (
            <Panel title="Agreement Signing Date" icon={CalendarCheck2} right={<Pill label="Date Proposed" />}>
              <ActionBanner
                tone="gold"
                title={`Proposed date: ${fmtDate(ag.ProposedDate)}`}
                sub="Accept this signing date or propose another date that works for you."
              />
              <Button label="Accept This Date" busy={acceptDateMut.isPending} onPress={() => acceptDateMut.mutate()} />
              <Button label="Suggest a Different Date" kind="line" onPress={() => openCustomerScreen("CustomerDocuments", undefined, nav.navigate as never)} />
            </Panel>
          ) : null}

          {sdPending && sd ? (
            <Panel title={`Sale Deed · ${sd.DeedNo || ""}`} icon={Landmark} right={<Pill label="Pending Review" />}>
              <Muted>Read the attached deed papers carefully before approving.</Muted>
              {deedPapers.map((d) => (
                <ListRow
                  key={d.Id}
                  title={docLabel(d)}
                  sub={[d.FileName, d.UploadedAt ? fmtDate(d.UploadedAt) : null].filter(Boolean).join(" · ")}
                  onPress={() => openFile(pdfPath.salesDeedDoc(appId as number, d.Id), d.FileName || docLabel(d))}
                />
              ))}
              <ReviewApprovalBlock
                title="the sale deed"
                confirmTitle="Approve Sale Deed?"
                summary={[
                  { label: "Deed No.", value: sd.DeedNo || "—" },
                  { label: "Deed Value", value: sd.DeedValue != null ? money(sd.DeedValue) : "—" },
                  { label: "Sub-Registrar", value: sd.SubRegistrarOffice || "—" },
                  { label: "Deed Date", value: fmtDate(sd.DeedDate) },
                ]}
                busy={sdMut.isPending}
                onApprove={() => sdMut.mutate({ decision: "Approve", remarks: "" })}
                onOpenRecheck={() => { setRecheckText(""); setRecheckTarget("salesDeed"); }}
              />
            </Panel>
          ) : null}

          {noticePending && notice ? (
            <Panel title={`Possession Notice · ${notice.NoticeNo}`} icon={FileCheck2} right={<Pill label="Response Needed" />}>
              <ActionBanner
                tone="gold"
                title={notice.OfferedDate ? `Offered for ${fmtDate(notice.OfferedDate)}` : "Possession offered"}
                sub={notice.ResponseDeadline ? `Please respond by ${fmtDate(notice.ResponseDeadline)}` : "Review your possession letter and confirm."}
              />
              <Button
                label="View Possession Letter"
                kind="line"
                icon={Eye}
                onPress={() => openFile(pdfPath.possessionLetter(appId as number, notice.Id), notice.NoticeNo)}
              />
              <View style={{ flexDirection: "row", gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Button label="Accept Possession" busy={possessionMut.isPending} onPress={() => possessionMut.mutate("Acknowledge")} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button label="Raise Dispute" kind="line" onPress={() => { setDisputeText(""); setDisputeOpen(true); }} />
                </View>
              </View>
            </Panel>
          ) : null}

          {pendingTransferDeeds.map((v) => {
            const draft = v.documents.find((x) => x.DocumentType === "DeedDraft");
            const canApproveDraft = !readOnly && v.deed.Status === "WithParties" && v.deed.MyApproval === "Pending";
            return (
              <Panel key={v.deed.Id} title={`Transfer Deed · ${v.deed.Property}`} icon={FileSignature} right={<Pill label={v.role} />}>
                <Muted>{v.asks?.length ? v.asks.join(" · ") : `${v.deed.DeedNo} — ${v.deed.StatusLabel}`}</Muted>
                {canApproveDraft ? (
                  <View style={{ gap: 8 }}>
                    {draft?.HasFile ? (
                      <Button label="Read Deed Draft" kind="line" icon={Eye} onPress={() => openFile(pdfPath.deedDoc(v.deed.Id, draft.Id), `${v.deed.DeedNo} draft`)} />
                    ) : null}
                    <Button label="Approve Deed Draft" busy={deedMut.isPending && confirmDeedId === v.deed.Id} onPress={() => setConfirmDeedId(v.deed.Id)} />
                  </View>
                ) : null}
                <Button label="Open Transfer Deed" kind="line" onPress={() => openCustomerScreen("CustomerTransferDeed", undefined, nav.navigate as never)} />
              </Panel>
            );
          })}

          {otherNeeds.length > 0 ? (
            <Section title="Other actions waiting">
              <View style={{ gap: 10 }}>
                {otherNeeds.map((x, idx) => (
                  <ActionBanner
                    key={`${x.applicationId}-${x.kind}-${idx}`}
                    title={x.label}
                    sub={x.sub || undefined}
                    tone={x.urgent ? "red" : "gold"}
                    cta="Open"
                    onPress={() => openCustomerScreen(x.route, undefined, nav.navigate as never)}
                  />
                ))}
              </View>
            </Section>
          ) : null}

          {pendingCount === 0 ? (
            <Panel title="All approvals up to date" icon={ShieldCheck}>
              <Muted>Nothing is waiting for your approval right now. Agreements, deeds, and notices shared for your sign-off appear here.</Muted>
            </Panel>
          ) : null}

          {completedDecisions.length > 0 ? (
            <Panel title="Completed decisions" icon={CheckCircle2}>
              {completedDecisions.map((c, i) => (
                <View key={`${c.label}-${i}`}>
                  {i ? <Divider /> : null}
                  <ListRow
                    title={c.label}
                    sub={c.sub}
                    pill={<Pill label={c.state === "approved" ? "Approved" : "Recheck"} />}
                  />
                </View>
              ))}
            </Panel>
          ) : null}
        </>
      ) : (
        <>
          <View style={{
            flexDirection: "row", alignItems: "center", gap: 10, height: 44, paddingHorizontal: 14, borderRadius: 14, overflow: "hidden",
            backgroundColor: brand.surfaceCard, borderWidth: 1, borderColor: brand.border,
          }}>
            <GlassSheen />
            <Search size={16} color={brand.textFaint} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search updates…"
              placeholderTextColor={brand.textFaint}
              style={[
                { flex: 1, color: brand.textPrimary, fontFamily: fonts.body.regular, fontSize: 14 },
                Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
              ]}
            />
            {query ? <Tap onPress={() => setQuery("")} hitSlop={8}><X size={16} color={brand.textFaint} /></Tap> : null}
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {FILTERS.map((f) => {
              const on = f.key === filter;
              return (
                <Tap
                  key={f.key || "all"}
                  onPress={() => { smoothLayout(); setFilter(f.key); }}
                  style={{
                    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1,
                    backgroundColor: on ? brand.accentSoft : brand.surfaceGlass,
                    borderColor: on ? brand.accentBorder : brand.border,
                  }}
                >
                  <Text style={{ fontSize: 12.5, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: on ? brand.accent : brand.textSecondary }}>
                    {f.label}
                  </Text>
                </Tap>
              );
            })}
          </ScrollView>

          <Panel title="History" icon={History} right={list.length ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: brand.textSecondary }}>{list.length}</Text> : undefined}>
            {feed.isLoading ? <Loading /> : feed.error ? <ErrorText error={feed.error} /> : !groups.length ? (
              <View style={{ gap: 6, paddingVertical: 8 }}>
                <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>Nothing here yet</Text>
                <Muted>{query ? "No updates match your search." : "Updates will show up here the moment something happens on your application."}</Muted>
              </View>
            ) : groups.map((g, gi) => (
              <View key={g.title} style={{ gap: 8 }}>
                {gi > 0 ? <Divider /> : null}
                <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, letterSpacing: 0.9, textTransform: "uppercase", color: brand.textFaint, paddingTop: gi > 0 ? 4 : 0 }}>
                  {g.title}
                </Text>
                {g.items.map((e, i) => {
                  const meta = ICON_OF[e.type] || ICON_OF.agreement;
                  const Icon = meta.icon;
                  const tone = e.type === "payment" ? brand.success : e.type === "ticket" ? brand.warning : brand.accent;
                  const soft = e.type === "payment" ? brand.successSoft : e.type === "ticket" ? brand.warningSoft : brand.accentSoft;
                  return (
                    <View key={`${e.at}-${i}`}>
                      {i ? <Divider /> : null}
                      <Tap
                        onPress={() => openCustomerScreen(meta.route, undefined, nav.navigate as never)}
                        accessibilityRole="button"
                        accessibilityLabel={`${e.title}${e.detail ? ` · ${e.detail}` : ""}`}
                        style={({ pressed }) => ({
                          flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8,
                          borderRadius: 12, opacity: pressed ? 0.68 : 1,
                        })}
                      >
                        <View style={{ width: 34, height: 34, borderRadius: 11, backgroundColor: soft, alignItems: "center", justifyContent: "center" }}>
                          <Icon size={16} color={tone} />
                        </View>
                        <View style={{ flex: 1, gap: 2 }}>
                          <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>{e.title}</Text>
                          <Text style={{ fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: brand.textSecondary }}>
                            {[e.detail, `${ago(e.at)} · ${when(e.at)}`].filter(Boolean).join(" · ")}
                          </Text>
                        </View>
                        <ChevronRight size={16} color={brand.textFaint} />
                      </Tap>
                    </View>
                  );
                })}
              </View>
            ))}
          </Panel>
        </>
      )}

      <BottomSheet open={recheckTarget != null} onClose={() => setRecheckTarget(null)} title="Request a Recheck" scrollable={false}>
        <Muted>Tell us what needs to be corrected — this goes straight to our legal team.</Muted>
        <TextInput
          value={recheckText}
          onChangeText={setRecheckText}
          onFocus={nudge}
          multiline
          numberOfLines={4}
          placeholder="e.g. Name spelling, area, or amount needs correction…"
          placeholderTextColor={brand.textFaint}
          style={inputStyle}
        />
        <View style={{ flexDirection: "row", gap: 10 }}>
          <View style={{ flex: 1 }}><Button label="Cancel" kind="line" onPress={() => setRecheckTarget(null)} /></View>
          <View style={{ flex: 1 }}>
            <Button
              label="Submit Recheck"
              busy={agMut.isPending || sdMut.isPending}
              onPress={() => {
                if (!recheckText.trim()) { toast.error("Remarks are required"); return; }
                if (recheckTarget === "agreement") agMut.mutate({ decision: "Recheck", remarks: recheckText.trim() });
                else if (recheckTarget === "salesDeed") sdMut.mutate({ decision: "Recheck", remarks: recheckText.trim() });
              }}
            />
          </View>
        </View>
      </BottomSheet>

      <BottomSheet open={disputeOpen} onClose={() => setDisputeOpen(false)} title="Dispute Possession Notice" scrollable={false}>
        <Muted>Tell us what needs attention before possession. This goes directly to our handover team.</Muted>
        <TextInput
          value={disputeText}
          onChangeText={setDisputeText}
          onFocus={nudge}
          multiline
          numberOfLines={4}
          placeholder="Describe your concern…"
          placeholderTextColor={brand.textFaint}
          style={inputStyle}
        />
        <View style={{ flexDirection: "row", gap: 10 }}>
          <View style={{ flex: 1 }}><Button label="Cancel" kind="line" onPress={() => setDisputeOpen(false)} /></View>
          <View style={{ flex: 1 }}>
            <Button
              label="Submit Dispute"
              busy={possessionMut.isPending}
              onPress={() => (disputeText.trim() ? possessionMut.mutate("Dispute") : toast.error("A reason is required"))}
            />
          </View>
        </View>
      </BottomSheet>

      <ConfirmSheet
        open={confirmDeedId != null}
        title="Approve Transfer Deed Draft?"
        message="This records your approval of the transfer deed draft."
        confirmLabel="Confirm Approval"
        busy={deedMut.isPending}
        onClose={() => setConfirmDeedId(null)}
        onConfirm={() => { if (confirmDeedId != null) deedMut.mutate(confirmDeedId); }}
      />
    </Page>
  );
}
