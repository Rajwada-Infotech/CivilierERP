// Agreement & Legal — clean segmented tabs (Agreement / Papers / Deed & Registry),
// 6-step Agreement Stepper, pending-action top banner, binding approval safeguard, and document uploader.
import { useState } from "react";
import { Platform, Text, TextInput, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, BookMarked, CalendarCheck2, Check, FileText, Landmark, Paperclip, ReceiptIndianRupee, ShieldCheck, Square, SquareCheckBig, UploadCloud,
} from "lucide-react-native";
import { contrastInk, useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { toast } from "@/components/Toast";
import { DateField } from "@/components/form/DateField";
import { useKeyboardNudge } from "@/components/KeyboardAvoid";
import { portal, pdfPath, type Agreement, type AgreementDoc } from "@/api/customerPortalApi";
import { useCustomer } from "@/customer/CustomerContext";
import {
  ActionBanner, Button, ConfirmSheet, Divider, ErrorText, ListRow, Loading, Muted, Page, Panel, Row, SegmentedSlider, Tap,
  fmtDate, money, Pill, smoothLayout, useAddPapers,
} from "@/customer/ui";
import { openDocument, type PickedFile } from "@/utils/documents";

const DOC_TABS = [
  { key: "agreement", label: "Agreement" },
  { key: "papers", label: "Papers" },
  { key: "legal", label: "Deed & Legal" },
] as const;

const docLabel = (d: { Label?: string | null; DocumentType: string }) =>
  d.Label || d.DocumentType.replace(/([A-Z])/g, " $1").trim();
const fmtBytes = (n: number | null) =>
  n == null ? "" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : "Couldn't open this document. Please try again.");

const spaceCamel = (s: string | null | undefined) => (s ? s.replace(/([a-z])([A-Z])/g, "$1 $2") : "");
const isRecheck = (status: string | null | undefined) => status === "Recheck" || status === "RecheckRequested";

function agreementSteps(ag: Agreement): { label: string; state: "done" | "current" | "upcoming" | "blocked" }[] {
  const registered = ag.Status === "Registered";
  const signed = registered || ag.Status === "Executed";
  const senior = ag.SeniorApprovalStatus === "Approved" || !!ag.SeniorApprovedAt || !!ag.SentToCustomerAt;
  const approved = ag.CustomerApprovalStatus === "Approved";
  const recheck = isRecheck(ag.CustomerApprovalStatus);
  const sent = !!ag.SentToCustomerAt;
  const dated = !!ag.AgreementDate;
  return [
    { label: "Prepared", state: "done" },
    { label: "Approved", state: senior ? "done" : "current" },
    { label: "Shared", state: sent ? "done" : senior ? "current" : "upcoming" },
    { label: "Review", state: approved || signed ? "done" : !sent ? "upcoming" : recheck ? "blocked" : "current" },
    { label: "Dated", state: dated || signed ? "done" : approved ? "current" : "upcoming" },
    { label: "Signed", state: signed ? "done" : dated && approved ? "current" : "upcoming" },
    { label: "Registered", state: registered ? "done" : signed ? "current" : "upcoming" },
  ];
}

function AgreementStepper({ ag }: { ag: Agreement }) {
  const b = useBrand();
  const steps = agreementSteps(ag);
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
        {steps.map((s) => (
          <View key={s.label} style={{
            flex: 1, height: 5, borderRadius: 3,
            backgroundColor: s.state === "done" ? b.success : s.state === "blocked" ? b.danger : s.state === "current" ? b.accent : b.surfaceGlass,
          }} />
        ))}
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 2 }}>
        {steps.map((s) => (
          <View key={s.label} style={{ flex: 1, alignItems: "center", gap: 3 }}>
            <View style={{
              width: 17, height: 17, borderRadius: 8.5, alignItems: "center", justifyContent: "center",
              backgroundColor: s.state === "done" ? b.success : s.state === "blocked" ? b.dangerSoft : s.state === "current" ? b.accentSoft : b.surfaceGlass,
              borderWidth: s.state === "current" || s.state === "blocked" ? 1.5 : 0,
              borderColor: s.state === "blocked" ? b.danger : b.accent,
            }}>
              {s.state === "done" ? <Check size={10} color={contrastInk(b.success)} strokeWidth={3} />
                : s.state === "blocked" ? <AlertTriangle size={9} color={b.danger} strokeWidth={2.5} /> : null}
            </View>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={{
              fontSize: 9, textAlign: "center",
              fontFamily: s.state === "current" || s.state === "blocked" ? fonts.heading.semibold : fonts.body.regular,
              color: s.state === "done" ? b.success : s.state === "blocked" ? b.danger : s.state === "current" ? b.accent : b.textFaint,
            }}>
              {s.label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function Respond({
  which,
  summary,
  onDone,
}: {
  which: "agreement" | "salesDeed";
  summary: { label: string; value: string }[];
  onDone: () => void;
}) {
  const brand = useBrand();
  const nudge = useKeyboardNudge();
  const { appId } = useCustomer();
  const [mode, setMode] = useState<"choose" | "recheck">("choose");
  const [confirmed, setConfirmed] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [remarks, setRemarks] = useState("");
  const send = useMutation({
    mutationFn: (decision: "Approve" | "Recheck") =>
      (which === "agreement" ? portal.respondAgreement : portal.respondSalesDeed)(appId as number, decision, decision === "Recheck" ? remarks.trim() : ""),
    onSuccess: (_r, decision) => {
      setConfirmApprove(false);
      toast.success(decision === "Approve" ? "Approved. Thank you." : "Recheck requested");
      onDone();
    },
    onError: (e) => {
      setConfirmApprove(false);
      fail(e);
    },
  });

  if (mode === "recheck") {
    return (
      <View style={{ gap: 10 }}>
        <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>Request a Recheck</Text>
        <Muted>Tell us exactly what needs to be corrected — this goes straight to your assigned team.</Muted>
        <TextInput
          value={remarks}
          onChangeText={setRemarks}
          onFocus={nudge}
          multiline
          numberOfLines={3}
          placeholder="e.g. My name is spelled incorrectly, the unit area is wrong…"
          placeholderTextColor={brand.textFaint}
          style={[
            {
              borderWidth: 1, borderColor: brand.border, borderRadius: 14, padding: 12,
              minHeight: 88, textAlignVertical: "top", color: brand.textPrimary,
              backgroundColor: brand.surfaceGlass, fontFamily: fonts.body.regular, fontSize: 14,
            },
            Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
          ]}
        />
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}><Button label="Back" kind="line" onPress={() => { smoothLayout(); setMode("choose"); }} /></View>
          <View style={{ flex: 1 }}>
            <Button label="Submit Recheck" busy={send.isPending}
              onPress={() => (remarks.trim() ? send.mutate("Recheck") : toast.error("Remarks are required"))} />
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={{ gap: 10 }}>
      <Muted>Review the summary carefully — approving sends your formal confirmation to our legal team.</Muted>
      {summary.length ? (
        <View style={{
          borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, gap: 6,
          backgroundColor: brand.surfaceGlass, borderWidth: 1, borderColor: brand.border,
        }}>
          {summary.map((r) => <Row key={r.label} label={r.label} value={r.value || "—"} />)}
        </View>
      ) : null}
      <Tap
        onPress={() => setConfirmed((v) => !v)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: confirmed }}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 4 }}
      >
        {confirmed
          ? <SquareCheckBig size={18} color={brand.accent} style={{ marginTop: 1 }} />
          : <Square size={18} color={brand.textSecondary} style={{ marginTop: 1 }} />}
        <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.medium, color: brand.textSecondary }}>
          I have reviewed all attached documents and confirm the details above are correct.
        </Text>
      </Tap>
      <Button label="Approve — Everything looks correct" disabled={!confirmed} busy={send.isPending} onPress={() => setConfirmApprove(true)} />
      <Button label="Something needs to be corrected" kind="line" onPress={() => { smoothLayout(); setMode("recheck"); }} />
      <ConfirmSheet
        open={confirmApprove}
        title={which === "agreement" ? "Approve Agreement?" : "Approve Sale Deed?"}
        message="This records your formal approval with our legal team. You can review all document details above before confirming."
        confirmLabel="Confirm Approval"
        busy={send.isPending}
        onClose={() => setConfirmApprove(false)}
        onConfirm={() => send.mutate("Approve")}
      />
    </View>
  );
}

function ProposeDate({ ourDate, onDone, onCancel }: { ourDate: string | null; onDone: () => void; onCancel?: () => void }) {
  const { appId } = useCustomer();
  const [date, setDate] = useState("");
  const send = useMutation({
    mutationFn: () => portal.proposeAgreementDate(appId as number, date),
    onSuccess: () => { toast.success("Your proposed date was sent to our team"); onDone(); },
    onError: fail,
  });
  return (
    <View style={{ gap: 10 }}>
      <Muted>
        {ourDate
          ? `We proposed ${fmtDate(ourDate)}. Suggest a different date below for our team to review.`
          : "Suggest a signing date that works for you — we'll confirm or propose an alternative."}
      </Muted>
      <DateField label="Preferred signing date" value={date} onChange={setDate} />
      <View style={{ flexDirection: "row", gap: 8 }}>
        {onCancel ? <View style={{ flex: 1 }}><Button label="Cancel" kind="line" onPress={onCancel} /></View> : null}
        <View style={{ flex: 1 }}><Button label="Submit Date" busy={send.isPending} onPress={() => (date ? send.mutate() : toast.error("Pick a date"))} /></View>
      </View>
    </View>
  );
}

export default function CustomerDocumentsScreen() {
  const brand = useBrand();
  const qc = useQueryClient();
  const { appId, timeline, readOnly } = useCustomer();
  const enabled = appId != null;
  const agreementQ = useQuery({ queryKey: ["portal-agreement", appId], queryFn: () => portal.agreement(appId as number), enabled });
  const docsQ = useQuery({ queryKey: ["portal-agreement-documents", appId], queryFn: () => portal.agreementDocuments(appId as number), enabled });
  const t = timeline.data;
  const qpQ = useQuery({ queryKey: ["portal-qp-attachments", appId], queryFn: () => portal.queryPaymentAttachments(appId as number), enabled: enabled && !!t?.queryPayment });
  const deedQ = useQuery({ queryKey: ["portal-sales-deed", appId], queryFn: () => portal.salesDeed(appId as number), enabled: enabled && !!t?.salesDeed?.SentToCustomerAt });

  const [tab, setTab] = useState<(typeof DOC_TABS)[number]["key"]>("agreement");
  const [proposing, setProposing] = useState(false);
  const [busyDoc, setBusyDoc] = useState<number | null>(null);
  const [qpBusy, setQpBusy] = useState(false);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["portal-timeline"] });
    qc.invalidateQueries({ queryKey: ["portal-agreement", appId] });
    qc.invalidateQueries({ queryKey: ["portal-agreement-documents", appId] });
    qc.invalidateQueries({ queryKey: ["portal-qp-attachments", appId] });
    qc.invalidateQueries({ queryKey: ["portal-sales-deed", appId] });
    qc.invalidateQueries({ queryKey: ["portal-needs-you"] });
    qc.invalidateQueries({ queryKey: ["portal-activity", appId] });
    qc.invalidateQueries({ queryKey: ["portal-applications"] });
  };
  const acceptDate = useMutation({
    mutationFn: () => portal.acceptAgreementDate(appId as number),
    onSuccess: () => { toast.success("Date accepted — sent to our team for final sign-off"); refresh(); },
    onError: fail,
  });
  const sendDoc = async (docId: number, f: PickedFile) => {
    try {
      setBusyDoc(docId);
      await portal.uploadAgreementDoc(appId as number, docId, f);
      toast.success("Document submitted for review");
      refresh();
    } catch (e) { fail(e); } finally { setBusyDoc(null); }
  };
  const sendProof = async (f: PickedFile) => {
    try {
      setQpBusy(true);
      await portal.uploadQueryPaymentProof(appId as number, f);
      toast.success("Proof uploaded — our team will confirm shortly");
      refresh();
    } catch (e) { fail(e); } finally { setQpBusy(false); }
  };
  const papers = useAddPapers({
    owns: (k) => k === "qpProof" || k.startsWith("agreementDoc:"),
    onRecovered: (k, f) => { void (k === "qpProof" ? sendProof(f) : sendDoc(Number(k.split(":")[1]), f)); },
  });
  const upload = async (d: AgreementDoc) => {
    try {
      const f = await papers.pick(`agreementDoc:${d.Id}`);
      if (f) await sendDoc(d.Id, f);
    } catch (e) { fail(e); }
  };
  const uploadProof = async () => {
    try {
      const f = await papers.pick("qpProof");
      if (f) await sendProof(f);
    } catch (e) { fail(e); }
  };
  const open = (path: string, name: string) => openDocument(path, name).catch(fail);

  if (timeline.isLoading || agreementQ.isLoading || docsQ.isLoading) return <Page><Loading /></Page>;
  if (timeline.error || agreementQ.error) return <Page><ErrorText error={timeline.error || agreementQ.error} /></Page>;
  const ag = agreementQ.data;
  const documents = docsQ.data || [];
  const needsAction = documents.filter((d) => d.CanUpload);
  const onFile = documents.filter((d) => d.FileName && d.Status !== "Rejected");
  const mandatoryOutstanding = needsAction.filter((d) => d.IsMandatory);
  const sd = t?.salesDeed;
  const deed = deedQ.data?.deed;
  const deedPapers = deedQ.data?.documents || [];
  const qp = t?.queryPayment;
  const qpInfo = (qpQ.data || []).filter((a) => a.DocType === "Info");
  const qpProof = (qpQ.data || []).filter((a) => a.DocType === "Proof");
  const hasLegal = !!(sd?.SentToCustomerAt || qp || t?.registry || t?.nocStatus?.total || t?.legalDocumentation);

  if (!ag && !hasLegal && !documents.length) {
    return (
      <Page onRefresh={() => Promise.all([timeline.refetch(), agreementQ.refetch(), docsQ.refetch()])}>
        <Panel title="Your agreement isn't ready yet" icon={FileText}>
          <Muted>We'll notify you the instant it clears in-house approval and is shared here for your review.</Muted>
        </Panel>
      </Page>
    );
  }

  return (
    <Page onRefresh={() => Promise.all([timeline.refetch(), agreementQ.refetch(), docsQ.refetch(), qpQ.refetch(), deedQ.refetch()])}>
      {papers.sheet}

      {needsAction.length > 0 && tab !== "papers" ? (
        <ActionBanner
          tone="gold"
          title={`${needsAction.length} document${needsAction.length > 1 ? "s" : ""} requested from you`}
          sub="Tap to open Papers and upload or replace files."
          cta="Upload"
          onPress={() => { smoothLayout(); setTab("papers"); }}
        />
      ) : null}

      {/* Sliding Segmented Tabs */}
      <SegmentedSlider
        items={DOC_TABS.map((sec) => ({
          key: sec.key,
          label: sec.label,
          badge: sec.key === "papers" ? needsAction.length : 0,
        }))}
        value={tab}
        onChange={setTab}
      />

      {tab === "agreement" ? (
        ag ? (
          <Panel title={`Agreement For Sale · ${ag.AgreementNo || ""}`} icon={FileText}
            right={<Pill label={ag.Status === "Registered" ? "Registered" : ag.Status === "Executed" ? "Signed" : spaceCamel(ag.CustomerApprovalStatus || ag.Status)} />}>
            <AgreementStepper ag={ag} />
            <Divider />
            <Row label="Legal Name" value={ag.LegalName || "—"} />
            <Row label="Project" value={ag.ProjectName || "—"} />
            <Row label="Unit" value={ag.UnitNo || "—"} />
            <Row label="Total Value" value={money(ag.TotalValue)} />
            <Row label="PAN" value={ag.PanNo || "—"} />
            <Row label="Aadhaar" value={ag.AadhaarNo || "—"} />
            <Row label={ag.Status === "Executed" || ag.Status === "Registered" ? "Signed on" : "Agreement Date"} value={ag.AgreementDate ? fmtDate(ag.AgreementDate) : "Not yet finalized"} />
            {!ag.AgreementDate && ag.ProposedDate ? (
              <Row
                label={
                  ag.DateApprovalStatus === "Pending" ? "Date matched"
                  : ag.ProposedDateStatus === "PendingCustomerReview" ? "Company proposed"
                  : ag.ProposedDateStatus === "PendingCompanyReview" ? "You proposed"
                  : "Proposed date"
                }
                value={fmtDate(ag.ProposedDate)}
                tone={ag.ProposedDateStatus === "PendingCustomerReview" ? brand.accent : undefined}
              />
            ) : null}
            {ag.Status === "Registered" ? (
              <>
                <Divider />
                <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: brand.textSecondary, letterSpacing: 0.6 }}>REGISTRATION</Text>
                <Row label="Registered on" value={fmtDate(ag.AfsRegistrationDate)} tone={brand.success} />
                {ag.AfsRegistrationNo ? <Row label="Registration no." value={ag.AfsRegistrationNo} /> : null}
                {ag.AfsStampDuty != null ? <Row label="Stamp duty" value={money(ag.AfsStampDuty)} /> : null}
                {ag.AfsRegistrationFee != null ? <Row label="Registration fee" value={money(ag.AfsRegistrationFee)} /> : null}
              </>
            ) : null}
            {ag.LegalAddress ? <Row label="Registered Address" value={ag.LegalAddress} /> : null}
            <Row label="Documents" value={needsAction.length > 0 ? `${onFile.length} on file, ${needsAction.length} needed` : String(onFile.length)} />
            {ag.LastRecheckRemarks ? (
              <ActionBanner tone="red" title="Your last recheck note"
                sub={`${ag.LastRecheckRemarks}${ag.RecheckCount ? ` (requested ${ag.RecheckCount}×)` : ""}`} />
            ) : null}
            <Divider />
            {ag.CustomerApprovalStatus === "Pending" && ag.SentToCustomerAt ? (
              mandatoryOutstanding.length ? (
                <ActionBanner tone="gold" title="Upload mandatory papers first"
                  sub={`Upload ${mandatoryOutstanding.length} required document${mandatoryOutstanding.length > 1 ? "s" : ""} before responding.`}
                  cta="Go to Papers" onPress={() => { smoothLayout(); setTab("papers"); }} />
              ) : readOnly ? null : (
                <Respond
                  which="agreement"
                  summary={[
                    { label: "Agreement No.", value: ag.AgreementNo || "—" },
                    { label: "Legal Name", value: ag.LegalName || "—" },
                    { label: "Unit", value: ag.UnitNo || "—" },
                    { label: "Total Value", value: money(ag.TotalValue) },
                    { label: "Documents attached", value: String(onFile.length) },
                  ]}
                  onDone={refresh}
                />
              )
            ) : ag.CustomerApprovalStatus === "Approved" ? (
              <View style={{ gap: 10 }}>
                <Muted>
                  You approved this agreement on {fmtDate(ag.CustomerApprovedAt)}.
                  {ag.Status === "Registered" ? (needsAction.length
                    ? ` It is signed and registered. We still need ${needsAction.length} document${needsAction.length > 1 ? "s" : ""} from you.`
                    : " It is signed and registered — nothing more is needed from you on it.")
                    : ag.Status === "Executed" ? " It is signed; registration with the government comes next." : ""}
                </Muted>
                {!ag.AgreementDate && (
                  ag.DateApprovalStatus === "Pending" ? (
                    <ActionBanner tone="green" title="Signing date agreed" sub="Awaiting our team's final sign-off." />
                  ) : ag.ProposedDateStatus === "PendingCustomerReview" ? (
                    proposing ? <ProposeDate ourDate={ag.ProposedDate} onDone={() => { setProposing(false); refresh(); }} onCancel={() => setProposing(false)} /> : readOnly ? null : (
                      <View style={{ gap: 8 }}>
                        <ActionBanner tone="gold" title={`Proposed date: ${fmtDate(ag.ProposedDate)}`} sub="Accept this date or suggest another date that suits you." />
                        <Button label="Accept This Date" busy={acceptDate.isPending} onPress={() => acceptDate.mutate()} />
                        <Button label="Propose a Different Date" kind="line" icon={CalendarCheck2} onPress={() => setProposing(true)} />
                      </View>
                    )
                  ) : ag.ProposedDateStatus === "PendingCompanyReview" ? (
                    <ActionBanner tone="gold" title={`You proposed ${fmtDate(ag.ProposedDate)}`} sub="Awaiting our team's confirmation." />
                  ) : readOnly ? null : proposing ? (
                    <ProposeDate ourDate={null} onDone={() => { setProposing(false); refresh(); }} onCancel={() => setProposing(false)} />
                  ) : (
                    <Button label="Propose Agreement Date" icon={CalendarCheck2} onPress={() => setProposing(true)} />
                  )
                )}
              </View>
            ) : isRecheck(ag.CustomerApprovalStatus) ? (
              <ActionBanner tone="red" title="Recheck requested" sub="Awaiting our team's revision — we'll re-share once updated." />
            ) : null}
          </Panel>
        ) : (
          <Panel title="Agreement For Sale" icon={FileText}>
            <Muted>Your Agreement For Sale isn't shared yet. Check Papers or Deed & Legal tabs for uploaded documents.</Muted>
          </Panel>
        )
      ) : null}

      {tab === "papers" ? (
        <>
          {needsAction.length > 0 ? (
            <Panel title={`Documents Needed From You (${needsAction.length})`} icon={UploadCloud}>
              {needsAction.map((d, i) => (
                <View key={d.Id} style={{ gap: 8 }}>
                  {i ? <Divider /> : null}
                  <ListRow title={`${docLabel(d)}${d.IsMandatory ? " *" : ""}`}
                    pill={d.Status === "Rejected" ? <Pill label="Returned" /> : d.IsMandatory ? <Pill label="Required" /> : undefined}
                    sub={d.Status === "Rejected" ? `Returned — please re-upload${d.Remarks ? ` · Reason: ${d.Remarks}` : ""}` : "Requested — upload when ready"} />
                  {readOnly ? null : (
                    <Button label={d.Status === "Rejected" ? "Re-submit Document" : "Upload Document"} kind="line" icon={UploadCloud}
                      busy={busyDoc === d.Id} disabled={busyDoc != null} onPress={() => upload(d)} />
                  )}
                </View>
              ))}
            </Panel>
          ) : null}

          <Panel title={`Attached Documents (${onFile.length})`} icon={FileText}>
            {!onFile.length ? <Muted>No documents on file yet.</Muted> : onFile.map((d, i) => (
              <View key={d.Id}>
                {i ? <Divider /> : null}
                <ListRow title={`${docLabel(d)}${d.VersionNo && d.VersionNo > 1 ? ` (v${d.VersionNo})` : ""}`}
                  pill={d.UploadedByType === "Customer" ? <Pill label={d.Status} /> : undefined}
                  sub={[d.FileName, fmtBytes(d.FileSize)].filter(Boolean).join(" · ")}
                  onPress={() => open(pdfPath.agreementDoc(appId as number, d.Id), d.FileName || docLabel(d))} />
              </View>
            ))}
          </Panel>
        </>
      ) : null}

      {tab === "legal" ? (
        !hasLegal ? (
          <Panel title="Sale Deed, Stamp Duty & Registry" icon={Landmark}>
            <Muted>Sale deed, government stamp duty paperwork, and registration status will appear here once initiated.</Muted>
          </Panel>
        ) : (
          <>
            {sd?.SentToCustomerAt ? (
              <Panel title="Sales Deed" icon={Landmark} right={<Pill label={spaceCamel(sd.CustomerApprovalStatus || sd.Status)} />}>
                <Row label="Deed No." value={sd.DeedNo || "—"} />
                <Row label="Status" value={sd.Status} />
                <Row label="Deed Value" value={sd.DeedValue != null ? money(sd.DeedValue) : "—"} />
                <Row label="Deed Date" value={fmtDate(sd.DeedDate)} />
                <Row label="Sub-Registrar Office" value={sd.SubRegistrarOffice || "—"} />
                <Row label="Registration No." value={sd.RegistrationNo || "—"} />
                {deed?.StampDuty != null ? <Row label="Stamp duty" value={money(deed.StampDuty)} /> : null}
                {deed?.RegistrationFee != null ? <Row label="Registration fee" value={money(deed.RegistrationFee)} /> : null}
                {Number(deed?.StampDutyCredit) > 0 ? <Row label="Stamp duty credit" value={money(deed?.StampDutyCredit)} /> : null}
                {deedPapers.length ? (
                  <>
                    <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: brand.textSecondary, letterSpacing: 0.5 }}>THE DEED AND ITS PAPERS — TAP TO READ</Text>
                    {deedPapers.map((d) => (
                      <ListRow key={d.Id} title={`${docLabel(d)}${d.VersionNo && d.VersionNo > 1 ? ` (v${d.VersionNo})` : ""}`}
                        sub={[d.FileName, fmtBytes(d.FileSize), d.UploadedAt ? fmtDate(d.UploadedAt) : null].filter(Boolean).join(" · ")}
                        onPress={() => open(pdfPath.salesDeedDoc(appId as number, d.Id), d.FileName || docLabel(d))} />
                    ))}
                  </>
                ) : deedQ.isLoading ? <Loading /> : <Muted>The deed papers will appear here as soon as our legal team attaches them.</Muted>}
                {isRecheck(sd.CustomerApprovalStatus) ? (
                  <ActionBanner
                    tone="red"
                    title="Recheck requested"
                    sub={`Our legal team is revising the deed and will share it again.${deed?.CustomerRecheckRemarks ? ` Note: "${deed.CustomerRecheckRemarks}"` : ""}`}
                  />
                ) : null}
                {sd.CustomerApprovalStatus === "Pending" && !readOnly ? (
                  <Respond
                    which="salesDeed"
                    summary={[
                      { label: "Deed No.", value: sd.DeedNo || "—" },
                      { label: "Deed Value", value: sd.DeedValue != null ? money(sd.DeedValue) : "—" },
                      { label: "Sub-Registrar Office", value: sd.SubRegistrarOffice || "—" },
                      { label: "Deed Date", value: fmtDate(sd.DeedDate) },
                    ]}
                    onDone={refresh}
                  />
                ) : sd.CustomerApprovalStatus === "Approved" ? <Muted>You approved this sale deed{deed?.CustomerApprovedAt ? ` on ${fmtDate(deed.CustomerApprovedAt)}` : ""}.</Muted> : null}
              </Panel>
            ) : null}

            {qp ? (
              <Panel title="Government Payment (Stamp Duty & Registration)" icon={ReceiptIndianRupee} right={<Pill label={qp.Status} />}>
                <Muted>Paid by you directly to the government at registration — never paid to us.</Muted>
                <Row label="Stamp Duty" value={money(qp.StampDuty)} />
                <Row label="Registration Fee" value={money(qp.RegistrationFee)} />
                <Row label="Total Required" value={money(qp.RequiredAmount)} strong />
                {qpInfo.length ? <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: brand.textSecondary }}>PAPERWORK FROM US</Text> : null}
                {qpInfo.map((a) => <ListRow key={a.AttachmentId} title={a.FileName} sub={fmtBytes(a.FileSize)} onPress={() => open(pdfPath.qpAttachment(appId as number, a.AttachmentId), a.FileName)} />)}
                {qpProof.length ? <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: brand.textSecondary }}>YOUR PROOF OF PAYMENT</Text> : null}
                {qpProof.map((a) => <ListRow key={a.AttachmentId} title={a.FileName} sub={fmtBytes(a.FileSize)} onPress={() => open(pdfPath.qpAttachment(appId as number, a.AttachmentId), a.FileName)} />)}
                {qp.Status === "Confirmed" ? <Muted>Payment confirmed{qp.ConfirmedAt ? ` on ${fmtDate(qp.ConfirmedAt)}` : ""}</Muted>
                  : readOnly ? null : <Button label={qpBusy ? "Uploading…" : "Upload Proof of Payment"} icon={Paperclip} busy={qpBusy} onPress={uploadProof} />}
              </Panel>
            ) : null}

            {t?.registry ? (
              <Panel title="Registry" icon={BookMarked} right={<Pill label={t.registry.Status} />}>
                <Row label="Registry No." value={t.registry.RegNo || "—"} />
                <Row label="Scheduled Date" value={fmtDate(t.registry.ScheduledDate)} />
                <Row label="Completed Date" value={fmtDate(t.registry.CompletedDate)} />
              </Panel>
            ) : null}

            {(t?.nocStatus?.total || t?.legalDocumentation) ? (
              <Panel title="NOCs & Legal Status" icon={ShieldCheck}>
                {t?.legalDocumentation ? <Row label="Legal Documentation" value={t.legalDocumentation.status} /> : null}
                {(t?.nocStatus?.items || []).map((n, i) => <Row key={`${n.type}-${i}`} label={`${n.type} NOC${n.nocNo ? ` · ${n.nocNo}` : ""}`} value={n.status} />)}
              </Panel>
            ) : null}
          </>
        )
      ) : null}
    </Page>
  );
}
