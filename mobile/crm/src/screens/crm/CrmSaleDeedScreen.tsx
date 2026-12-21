// One sale deed, the web's record (src/pages/CRM/CrmSalesDeed.tsx and src/pages/CRM/salesDeed/*): the step it is on and
// the one next action, its details, the legal work and approvals, the papers, the registration fees (the stamp duty
// payment), the registry, Index II and the history, with the web's words, checks and keys. Opened without a booking, or
// for a booking that has no deed, it is the web's New Sale Deed dialog. The server decides every rule.
// GET /:id answers { deed, documents, approvalLog }; the fees and the registry are the booking's, under /query-payment
// and /registry.
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { FileText } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { NumberField, RemarksField, TextField } from "@/components/form/Form";
import { DateField } from "@/components/form/DateField";
import { OptionPickerModal, PickerRow } from "@/components/OptionPicker";
import { toast } from "@/components/Toast";
import type { MainStackParamList } from "@/navigation/MainStack";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { openDocument } from "@/utils/documents";
import {
  AFS_TOTAL_MAX, Chips, DialogBox, DocumentCentre, KeyLine as Key, LegalExecutive, ProxyDialog, StepItem, StepLine, Timeline, pickAssets, sendFiles,
  stageFiles, todayKey, useCanAct, useJump, useRun, type StagedFile, type StepState,
} from "./CrmForms";
import { DEED_STEPS } from "./crmRegisters";
import { Empty, Kv, LinkRow, Muted, Pill, Section, fmtDate, joinDot, money } from "./ui";

const API = "/api/crm/sales-deed";
type Detail = { deed: Row; documents: Row[]; approvalLog: Row[] };
type Nav = NativeStackNavigationProp<MainStackParamList>;
const day = (d: unknown) => (d ? String(d).slice(0, 10) : "");
const str = (v: unknown) => (v != null ? String(v) : "");
/** Which part of the page works each step (config.tsx DEED_STEP_VIEW, SECTION_OF). */
const STEP_SECTION = ["details", "legal", "documents", "legal", "legal", "legal", "stampDuty", "legal", "registry"];
const SECTION_TITLE: Record<string, string> = { details: "Deed Details", legal: "Legal Work", documents: "Documents", stampDuty: "Registration Fees", registry: "Registry" };
const LOG_LABEL: Record<string, string> = {
  SeniorApprove: "Senior approved", SeniorReject: "Senior rejected", Submitted: "Submitted for senior approval", LegalAssigned: "Legal executive assigned",
  SendToCustomer: "Sent to customer", CustomerApprove: "Customer approved", CustomerRecheck: "Recheck requested", DirectorApprove: "Director approved",
  DirectorReject: "Director rejected: back to legal", SentBackToLegal: "Sent back to legal after the customer's recheck", Executed: "Executed", Cancelled: "Cancelled",
};
const DEED_FIELDS: [string, string, "number" | "date"][] = [
  ["Deed value", "DeedValue", "number"], ["Stamp duty", "StampDuty", "number"], ["Registration fee", "RegistrationFee", "number"],
  ["Agreement stamp duty credit", "StampDutyCredit", "number"], ["Deed date", "DeedDate", "date"],
];
const useSmall = () => { const b = useBrand(); return { fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary } as const; };

/** The deed's amounts and dates, as New Sale Deed and Edit Details ask for them. */
function DeedFields({ f, set, deadline }: { f: Row; set: (k: string, v: string) => void; deadline: string }) {
  return (
    <>
      {([...DEED_FIELDS, [deadline, "RegistrationDeadline", "date"]] as typeof DEED_FIELDS).map(([label, key, type]) => type === "date"
        ? <DateField key={key} label={label} value={f[key]} onChange={(v) => set(key, v)} />
        : <NumberField key={key} label={label} value={f[key]} onChangeText={(v) => set(key, v)} />)}
      <TextField label="Sub-Registrar office" value={f.SubRegistrarOffice} onChangeText={(v) => set("SubRegistrarOffice", v)} />
    </>
  );
}

/** The web's New Sale Deed dialog, as a page. */
function NewSaleDeed({ bookingId, onCreated }: { bookingId?: number; onCreated: (id: number | null, bookingId: number) => void }) {
  const b = useBrand(), small = useSmall();
  const nav = useNavigation<Nav>();
  const elig = useQuery({ queryKey: ["crm-sales-deed-eligible"], queryFn: () => crmGet<Row[]>(`${API}/eligible-bookings`).then((d) => (Array.isArray(d) ? d : [])) });
  const list = elig.data ?? [];
  const [f, setF] = useState<Row>({ BookingId: "", DeedValue: "", StampDuty: "", RegistrationFee: "", StampDutyCredit: "", SubRegistrarOffice: "", DeedDate: "", RegistrationDeadline: "" });
  const [open, setOpen] = useState(false);
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  useEffect(() => { if (bookingId && !f.BookingId && list.some((x) => Number(x.Id) === bookingId)) set("BookingId", String(bookingId)); }, [elig.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const ctxQ = useQuery({ queryKey: ["crm-sales-deed-context", f.BookingId], enabled: !!f.BookingId, queryFn: () => crmGet<Row>(`${API}/booking/${f.BookingId}/context`).catch(() => null) });
  const c = ctxQ.data;
  useEffect(() => { const credit = Number(c?.agreement?.AfsStampDuty ?? 0) || 0; if (credit > 0) setF((x) => ({ ...x, StampDutyCredit: x.StampDutyCredit === "" ? String(credit) : x.StampDutyCredit })); }, [c?.agreement?.AfsStampDuty]);
  const agreementOk = c?.agreement?.Status === "Registered", loanOk = !c?.loanBlockReason;
  const handoverOk = !c?.requiresHandoverBeforeDeed || c?.handoverStatus === "Completed";
  const can = !!f.BookingId && !!c && agreementOk && loanOk && handoverOk && !ctxQ.isFetching;
  const { busy, run } = useRun(() => {});
  const bk = list.find((x) => String(x.Id) === f.BookingId);
  const line = (ok: boolean, text: string) => <Text style={{ ...small, color: ok ? b.success : b.danger }}>{ok ? "✓" : "✕"} {text}</Text>;
  const go = { bookingId: Number(f.BookingId), title: bk?.ApplicantName };
  return (
    <Section title="New Sale Deed">
      <Muted>Needs the agreement registered and, for a loan, the loan cleared.</Muted>
      <View style={{ height: 12 }} />
      <PickerRow label="Booking" required value={bk ? joinDot(bk.BookingNo, bk.ApplicantName, bk.UnitNo) : ""} placeholder={elig.isLoading ? "Loading…" : "Select booking"} onPress={() => setOpen(true)} />
      {elig.data && !list.length ? <View style={{ marginBottom: 12 }}><Muted>No eligible bookings: the agreement must be registered first.</Muted></View> : null}
      {f.BookingId ? (
        <View style={{ gap: 4, marginBottom: 14, borderWidth: 1, borderColor: b.border, borderRadius: 14, padding: 12 }}>
          {ctxQ.isLoading ? <Muted>Checking eligibility…</Muted> : !c ? <Muted>Couldn't load booking details.</Muted> : (
            <>
              <Text style={{ ...small, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{c.booking?.ApplicantName}</Text>
              <Text style={small}>{joinDot(c.booking?.BookingNo, c.booking?.UnitNo, money(c.booking?.GrandTotal))}</Text>
              {line(agreementOk, `Agreement ${c.agreement ? `${c.agreement.AgreementNo}: ${c.agreement.Status}` : "not created yet"}`)}
              {c.requiresHandoverBeforeDeed ? line(handoverOk, `Handover (under-construction project): ${c.handoverStatus || "not started"}`) : null}
              {c.requiresHandoverBeforeDeed && !handoverOk ? <Key outline label="Go to Possession & Handover" onPress={() => nav.navigate("CrmPossession", go)} /> : null}
              {c.booking?.FinancingType === "LoanFinanced" ? line(loanOk, `Loan processing: ${loanOk ? "cleared" : c.loanBlockReason}`) : null}
              {c.booking?.FinancingType === "LoanFinanced" && !loanOk ? <Key outline label="Go to loan tracking" onPress={() => nav.navigate("CrmLoanTracking", go)} /> : null}
            </>
          )}
        </View>
      ) : null}
      <DeedFields f={f} set={set} deadline="Registration deadline (RERA)" />
      {c?.agreement?.AfsStampDuty != null ? <View style={{ marginBottom: 12 }}><Muted>{`Agreement stamp duty ${money(c.agreement.AfsStampDuty)} is pre-filled as credit: check it against the Sub-Registrar receipt before saving.`}</Muted></View> : null}
      <Key label={busy ? "Creating…" : "Create Sale Deed"} off={!can} onPress={() => void run(() => crmSend(API, "POST", { ...f, BookingId: parseInt(f.BookingId) }), (d) => `Sale deed ${d.DeedNo} created`)
        .then((d) => { if (d) onCreated(Number(d.Id ?? d.id) || null, Number(f.BookingId)); })} />
      <OptionPickerModal visible={open} title="Booking" searchable searchPlaceholder="Search booking, customer or unit…" loading={elig.isLoading}
        options={list.map((x) => ({ key: String(x.Id), label: joinDot(x.BookingNo, x.ApplicantName, x.UnitNo) }))} selectedKey={f.BookingId}
        onSelect={(k) => { setF((x) => ({ ...x, BookingId: k, DeedValue: "" })); setOpen(false); }} onClose={() => setOpen(false)} />
    </Section>
  );
}

/** Files picked and waiting to be sent, each with Remove. */
function Staged({ files, onRemove }: { files: { name: string }[]; onRemove: (i: number) => void }) {
  const b = useBrand(), small = useSmall();
  return <>{files.map((x, i) => (
    <View key={`${x.name}-${i}`} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 }}>
      <FileText size={14} color={b.textSecondary} /><Text numberOfLines={1} style={{ ...small, flex: 1, color: b.textPrimary }}>{x.name}</Text>
      <Text onPress={() => onRemove(i)} style={{ ...small, color: b.danger }}>Remove</Text>
    </View>
  ))}</>;
}

/** The stamp duty and registration fee: the details sent to the customer, then confirmed paid (QueryPaymentTab.tsx). */
function RegistrationFees({ d, canCreate, canEdit, canConfirm, onChanged }: { d: Row; canCreate: boolean; canEdit: boolean; canConfirm: boolean; onChanged: () => void }) {
  const small = useSmall();
  const url = `${API}/query-payment`;
  const q = useQuery({ queryKey: ["crm-sales-deed-qp-by-booking", d.BookingId], queryFn: async () => {
    const row = await crmGet<Row | null>(`${url}/booking/${d.BookingId}`).catch(() => null);
    return row?.Id ? crmGet<Row>(`${url}/${row.Id}`).catch(() => row) : null;
  } });
  const elig = useQuery({ queryKey: ["crm-sales-deed-qp-eligible"], queryFn: () => crmGet<Row[]>(`${url}/eligible-bookings`).catch(() => [] as Row[]) });
  const canStart = (elig.data ?? []).some((x) => String(x.Id) === String(d.BookingId));
  const { busy, run } = useRun(() => { void q.refetch(); void elig.refetch(); onChanged(); });
  const qp = q.data;
  const [step, setStep] = useState("1");
  const [files, setFiles] = useState<StagedFile[]>([]);
  const [ask, setAsk] = useState<null | "send" | "proxy" | "remarks">(null);
  const [proof, setProof] = useState<StagedFile | null>(null);
  const [theirs, setTheirs] = useState<Awaited<ReturnType<typeof pickAssets>>[number] | null>(null);
  const [amt, setAmt] = useState(""), [rem, setRem] = useState(""), [note, setNote] = useState("");
  useEffect(() => { if (qp) setStep(qp.Status === "Pending" ? "1" : "2"); }, [qp?.Id, qp?.Status]);
  const attachments: Row[] = qp?.attachments || [];
  const rows = (type: string) => attachments.filter((x) => x.DocType === type).map((x) => (
    <LinkRow key={x.AttachmentId} icon={FileText} title={x.FileName} onPress={() => openDocument(`${url}/attachment/${x.AttachmentId}`, x.FileName).catch(() => toast.error("Couldn't open attachment"))} />
  ));
  const add = async () => {
    const more = await stageFiles(true);
    if ([...files, ...more].reduce((s, x) => s + x.size, 0) > AFS_TOTAL_MAX) { toast.error("Total files can't exceed 6 MB"); return; }
    setFiles((p) => [...p, ...more]);
  };
  const b64 = (x: StagedFile) => ({ fileName: x.name, mimeType: x.type, base64: x.base64 });
  const stamp = Number(qp?.StampDuty || 0), reg = Number(qp?.RegistrationFee || 0), credit = Number(qp?.StampDutyCredit || 0);
  const confirmed = qp?.Status === "Confirmed";
  return (
    <Section title="Deed Registration Fees" right={qp?.Status ? <Pill label={qp.Status === "InfoSent" ? "Info Sent" : qp.Status} /> : undefined}>
      <Text style={small}>Communicate the government fee to the customer, then confirm once it's paid at the Sub-Registrar.</Text>
      <StepItem n={1} title="Stamp duty payment" done={confirmed} active={!confirmed}>
        {q.isLoading ? <ActivityIndicator /> : !qp ? (
          d.DirectorApprovalStatus !== "Approved" ? <Text style={small}>Unlocks once the director approves the deed (Legal Work and Approvals, above).</Text>
          : canCreate ? <Key label={busy ? "Starting…" : "Start query payment"} off={busy || !canStart} onPress={() => void run(() => crmSend(url, "POST", { BookingId: d.BookingId }), (x) => `${x.QPNo} started`)} />
          : <Text style={small}>Not started yet.</Text>
        ) : (
          <>
            {stamp || reg ? (
              <View>
                <Kv label="Stamp duty" value={money(stamp)} />
                <Kv label="Reg. fee" value={money(reg)} />
                {credit > 0 ? <Kv label="Agreement stamp duty credit" value={`− ${money(credit)}`} /> : null}
                <Kv label="Net payable" value={money(qp.RequiredAmount || 0)} strong />
              </View>
            ) : null}
            {qp.Remarks ? <Text style={{ ...small, fontStyle: "italic" }}>"{qp.Remarks}"</Text> : null}
            {canEdit && qp.Status === "Pending" ? <Key outline label={qp.Remarks ? "Edit remarks" : "Add remarks"} onPress={() => { setNote(qp.Remarks || ""); setAsk("remarks"); }} /> : null}
            {confirmed ? (
              <>
                <Text style={{ ...small, fontFamily: fonts.heading.semibold }}>Government payment confirmed</Text>
                <Text style={small}>{joinDot(fmtDate(qp.ConfirmedAt), qp.ConfirmedAmount && `${money(qp.ConfirmedAmount)} paid`)}</Text>
                {attachments.some((x) => x.DocType === "Proof") ? <><Text style={small}>Payment proof</Text>{rows("Proof")}</> : null}
                {attachments.some((x) => x.DocType === "Info") ? <><Text style={small}>Sent to customer</Text>{rows("Info")}</> : null}
              </>
            ) : (
              <>
                <Chips label="Step" options={["1", "2"]} value={step} onChange={(v) => setStep(v === "2" && qp.Status === "Pending" ? "1" : v)} labelOf={(v) => (v === "1" ? "1 · Send fee details to customer" : "2 · Confirm customer paid")} />
                {step === "1" ? (
                  <>
                    {rows("Info")}
                    <Staged files={files} onRemove={(i) => setFiles((p) => p.filter((_, j) => j !== i))} />
                    {canEdit ? <Key outline label="Attach files" onPress={() => void add()} /> : null}
                    {canEdit && files.length ? <Key label={`Send (${files.length})`} onPress={() => setAsk("send")} /> : null}
                  </>
                ) : (
                  <>
                    <NumberField label="Amount paid" value={amt} placeholder={qp.RequiredAmount ? String(qp.RequiredAmount) : "Amount paid"} onChangeText={setAmt} />
                    <TextField label="Remarks (optional)" value={rem} onChangeText={setRem} />
                    {proof ? <Staged files={[proof]} onRemove={() => setProof(null)} /> : <Key outline label="Attach receipt / challan" onPress={async () => { const [x] = await stageFiles(false); if (x) setProof(x); }} />}
                    {canEdit && qp.Status === "InfoSent" ? (
                      <>
                        <Text style={small}>Customer not on the portal?</Text>
                        {theirs ? <Staged files={[theirs]} onRemove={() => setTheirs(null)} /> : <Key outline label="Select their proof…" onPress={async () => { const [x] = await pickAssets(false); if (x) setTheirs(x); }} />}
                        <Key outline label="Upload on their behalf" off={!theirs} onPress={() => setAsk("proxy")} />
                      </>
                    ) : null}
                    {canConfirm ? <Key label={busy ? "Confirming…" : "Confirm — government fees paid"} onPress={() => void run(() => crmSend(`${url}/${qp.Id}/confirm`, "POST", {
                      ConfirmedAmount: amt || undefined, Remarks: rem || undefined, proof: proof ? b64(proof) : undefined }), "Government payment confirmed").then((x) => { if (x) { setAmt(""); setRem(""); setProof(null); } })} />
                      : <Text style={small}>Confirmation needs the Legal head or a CRM administrator.</Text>}
                  </>
                )}
              </>
            )}
          </>
        )}
      </StepItem>
      {ask === "send" ? <DialogBox title={`Send ${files.length} file${files.length === 1 ? "" : "s"} to the customer?`} label="Confirm send" busy={busy} busyLabel="Sending…" onClose={() => setAsk(null)}
        onOk={() => void run(() => crmSend(`${url}/${qp!.Id}/info`, "POST", { files: files.map(b64) }), "Payment details sent to customer").then((x) => { if (x) { setFiles([]); setAsk(null); } })} /> : null}
      {ask === "remarks" ? (
        <DialogBox title={qp?.Remarks ? "Edit remarks" : "Add remarks"} label="Save" busy={busy} onClose={() => setAsk(null)} onOk={() => void run(() => crmSend(`${url}/${qp!.Id}`, "PUT", { Remarks: note }), "Remarks saved").then((x) => { if (x) setAsk(null); })}>
          <TextField label="Remarks" value={note} placeholder="Optional note…" onChangeText={setNote} />
        </DialogBox>
      ) : null}
      {ask === "proxy" && theirs ? <ProxyDialog title="Upload Proof on Customer's Behalf — Deed Registration Fees" description="Staff uploading the government payment receipt the customer provided." confirmLabel="Submit Proof" busy={busy} onClose={() => setAsk(null)}
        onConfirm={(m, r) => void run(() => sendFiles(`${url}/${qp!.Id}/proxy-proof`, "file", [theirs], { ProxyMethod: m, ProxyRemarks: r }), "Proof uploaded on customer's behalf").then((x) => { if (x) { setTheirs(null); setAsk(null); } })} /> : null}
    </Section>
  );
}

/** The Sub-Registrar appointment and its papers, the deed's registration, then Index II (RegistryTab.tsx). */
function Registry({ d, reg, qpConfirmed, canCreate, canEdit, canComplete, canCancel, canEditDeed, onChanged }: {
  d: Row; reg: { registry: Row | null; documents: Row[]; loading: boolean; refetch: () => void }; qpConfirmed: boolean;
  canCreate: boolean; canEdit: boolean; canComplete: boolean; canCancel: boolean; canEditDeed: boolean; onChanged: () => void;
}) {
  const b = useBrand(), small = useSmall();
  const url = `${API}/registry`, r = reg.registry, id = r?.Id, status = r?.Status as string | undefined;
  const elig = useQuery({ queryKey: ["crm-sales-deed-registry-eligible"], queryFn: () => crmGet<Row[]>(`${url}/eligible-bookings`).catch(() => [] as Row[]) });
  const { busy, run } = useRun(() => { reg.refetch(); void elig.refetch(); onChanged(); });
  const [dlg, setDlg] = useState<null | "schedule" | "reschedule" | "complete" | "cancel" | "index2">(null);
  const [f, setF] = useState<Row>({});
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const open = (x: NonNullable<typeof dlg>, form: Row) => { setF(form); setDlg(x); };
  const close = () => setDlg(null);
  const then = (x: unknown) => { if (x) close(); };
  const required = reg.documents.filter((x) => x.IsMandatory), verified = required.filter((x) => x.Status === "Verified").length;
  const locked = status === "Completed" || status === "Cancelled", canAct = canEdit && !locked;
  const notReady = required.length > 0 && verified < required.length;
  const upload = (files: Awaited<ReturnType<typeof pickAssets>>, type: string, label?: string) => sendFiles(`${url}/${id}/documents/upload`, "files", files, { DocumentType: type, Label: label });
  const synced = (x: Row) => !!x.Remarks?.startsWith("Synced automatically");
  const schedule = () => {
    const re = dlg === "reschedule";
    if (!f.date) { toast.error("Date is required"); return; }
    if (f.date < todayKey()) { toast.error("The appointment can't be in the past"); return; }
    if (!re && !String(f.office).trim()) { toast.error("Sub-Registrar Office is required"); return; }
    if (re && !String(f.reason).trim()) { toast.error("A reason is required to reschedule"); return; }
    void run(() => crmSend(`${url}/${id}/${re ? "reschedule" : "schedule"}`, "PUT", { ScheduledDate: f.date, AppointmentTime: f.time, AppointmentOffice: String(f.office).trim(), ...(re ? { Reason: String(f.reason).trim() } : {}) }),
      re ? "Appointment rescheduled" : "Appointment scheduled").then(then);
  };
  return (
    <Section title="Deed Registry" right={status ? <Pill label={status} /> : undefined}>
      <Text style={small}>Both parties appear at the Sub-Registrar Office to register the Sale Deed — this legally transfers ownership to the buyer.</Text>
      <StepItem n={1} title="Sub-Registrar appointment" done={status === "Completed"} active={status !== "Completed"}>
        {reg.loading ? <ActivityIndicator /> : !r ? (
          !qpConfirmed ? <Text style={small}>Unlocks once the Deed Registration Fees (above) are confirmed.</Text>
          : canCreate ? <Key label={busy ? "Starting…" : "Start registry"} off={busy || !(elig.data ?? []).some((x) => String(x.Id) === String(d.BookingId))} onPress={() => void run(() => crmSend(url, "POST", { BookingId: d.BookingId }), (x) => `${x.RegNo} started`)} />
          : <Text style={small}>Not started yet.</Text>
        ) : (
          <>
            {status === "Pending" ? (
              <>
                <Text style={small}>No appointment scheduled yet.</Text>
                {canEdit ? <Key label="Schedule" onPress={() => open("schedule", { date: "", time: "", office: "", reason: "" })} /> : null}
              </>
            ) : null}
            {status === "Scheduled" ? (
              <>
                <Text style={{ ...small, color: b.textPrimary }}>Appointment: {joinDot(fmtDate(r.ScheduledDate), r.AppointmentTime)}</Text>
                {r.AppointmentOffice ? <Text style={small}>{r.AppointmentOffice}</Text> : null}
                <Text style={small}>{required.length ? `${verified}/${required.length} mandatory documents verified.` : "No mandatory document requested yet."}</Text>
                {canEdit ? <Key outline label="Reschedule" onPress={() => open("reschedule", { date: day(r.ScheduledDate), time: r.AppointmentTime || "", office: r.AppointmentOffice || "", reason: "" })} /> : null}
                {canComplete ? (
                  <>
                    <Key label="Mark completed" off={notReady} onPress={() => open("complete", { RegistrationNo: "", BookNo: "", PartNo: "", SubRegistrarOffice: r.AppointmentOffice || r.SubRegistrarOffice || "", RegistrationDate: todayKey(), WitnessNames: "", BuyerAttended: false, SellerAttended: false })} />
                    {notReady ? <Text style={small}>Verify every mandatory document first</Text> : null}
                  </>
                ) : <Text style={small}>Completing needs the Legal head / an admin</Text>}
              </>
            ) : null}
            {status === "Completed" ? (
              <>
                <Text style={{ ...small, color: b.textPrimary, fontFamily: fonts.heading.semibold }}>Registered {fmtDate(r.RegistrationDate)}</Text>
                <Text style={small}>Reg No. {r.RegistrationNo} · Book {r.BookNo || "—"} / Part {r.PartNo || "—"} · {r.SubRegistrarOffice || "—"}</Text>
                {r.WitnessNames ? <Text style={small}>Witnesses: {r.WitnessNames}</Text> : null}
                <Text style={small}>Attendance: buyer {r.BuyerAttended ? "present" : "absent"} · seller / builder rep {r.SellerAttended ? "present" : "absent"}</Text>
              </>
            ) : null}
            {status === "Cancelled" ? <Text style={{ ...small, color: b.danger }}>Registry cancelled{r.CancelledReason ? `\n${r.CancelledReason}` : ""}</Text> : null}
            {!locked && canCancel ? <Key outline tone={b.danger} label="Cancel Registry" onPress={() => open("cancel", { reason: "" })} /> : null}
            {r.DeedStampDuty || r.DeedRegistrationFee || r.QPConfirmedAmount ? (
              <View>
                <Kv label="Stamp duty" value={r.DeedStampDuty != null ? money(r.DeedStampDuty) : null} />
                <Kv label="Registration fee" value={r.DeedRegistrationFee != null ? money(r.DeedRegistrationFee) : null} />
                <Kv label="Query payment" value={`${r.QPConfirmedAmount != null ? money(r.QPConfirmedAmount) : "—"}${r.QPStatus ? ` (${r.QPStatus})` : ""}`} />
              </View>
            ) : null}
            <DocumentCentre documents={reg.documents} hasFile={(x) => !!x.HasFile} fileUrl={(x) => `${url}/documents/file/${x.Id}`} base={`${url}/${id}/documents`} requiredTitle="Registry papers" onChanged={reg.refetch}
              attach={(x, file) => upload([file], x.DocumentType, x.Label)}
              upload={{ types: [{ value: "StampedDeedCopy", label: "Stamped deed copy" }, { value: "Other", label: "Other" }], run: upload }}
              canAttach={{ ok: canAct, reason: "Working the registry's papers needs the registry right." }} canReview={{ ok: canAct, reason: "Reviewing the registry's papers needs the registry right." }}
              nextStep={(x) => (synced(x) ? "Pulled from the sale deed's own verified copy — nothing to do here." : undefined)} tag={(x) => (synced(x) ? "Synced from sale deed" : undefined)}
              emptyRequired={(
                <View style={{ gap: 8 }}>
                  <Muted>No mandatory paper asked for yet.</Muted>
                  {canAct ? <Key outline label={busy ? "Requesting…" : "Request receipt"} onPress={() => void run(() => crmSend(`${url}/${id}/documents/request`, "POST", { DocumentType: "RegistrationReceipt", Label: "Registration Receipt / Challan", IsMandatory: true }), "Document requested")} /> : null}
                </View>
              )} />
          </>
        )}
      </StepItem>
      <StepItem n={2} title="Deed registration" done={!!d.RegistrationNo} mark={d.RegistrationNo || undefined}>
        <Text style={small}>{d.RegistrationNo ? `Registered ${fmtDate(d.RegistrationDate)} · Book ${d.BookNo || "—"} / Part ${d.PartNo || "—"}` : "Marked complete when the registry above is completed with its registration no."}</Text>
      </StepItem>
      <StepItem n={3} title="Index II received" done={!!d.Index2ReceivedDate} active={!d.Index2ReceivedDate}>
        <Text style={small}>{d.Index2ReceivedDate ? fmtDate(d.Index2ReceivedDate) : "Certified copy of Index II from the Sub-Registrar"}</Text>
        {canEditDeed ? <Key outline label={d.Index2ReceivedDate ? "Edit" : "Enter date"} onPress={() => open("index2", { date: day(d.Index2ReceivedDate) })} /> : null}
      </StepItem>

      {dlg === "schedule" || dlg === "reschedule" ? (
        <DialogBox title={dlg === "reschedule" ? "Reschedule appointment" : "Schedule registration"} label="Save" busy={busy} onClose={close} onOk={schedule}>
          <DateField label={dlg === "reschedule" ? "New date" : "Appointment date"} required value={f.date} onChange={(v) => set("date", v)} />
          <TextField label="Time" value={f.time} placeholder="e.g. 11:30 AM" onChangeText={(v) => set("time", v)} />
          <TextField label="Sub-Registrar office" required={dlg === "schedule"} value={f.office} placeholder="e.g. Sonarpur SRO" onChangeText={(v) => set("office", v)} />
          {dlg === "reschedule" ? <RemarksField label="Reason" required value={f.reason} placeholder="Why is this being rescheduled?" onChangeText={(v) => set("reason", v)} /> : null}
        </DialogBox>
      ) : null}
      {dlg === "complete" ? (
        <DialogBox title="Mark Registry Completed" label="Confirm completed" busy={busy} onClose={close}
          disabled={!String(f.RegistrationNo).trim() || !String(f.WitnessNames).trim() || !f.BuyerAttended || !f.SellerAttended}
          onOk={() => { if (f.RegistrationDate > todayKey()) { toast.error("The registration date can't be in the future"); return; } void run(() => crmSend(`${url}/${id}/complete`, "PUT", f), "Registry completed: the Sale Deed is Registered").then(then); }}>
          <TextField label="Registration no." required value={f.RegistrationNo} placeholder="e.g. 1234/2026" onChangeText={(v) => set("RegistrationNo", v)} />
          <TextField label="Book no." value={f.BookNo} onChangeText={(v) => set("BookNo", v)} />
          <TextField label="Part no." value={f.PartNo} onChangeText={(v) => set("PartNo", v)} />
          <TextField label="Sub-Registrar office" value={f.SubRegistrarOffice} onChangeText={(v) => set("SubRegistrarOffice", v)} />
          <DateField label="Registration date" value={f.RegistrationDate} onChange={(v) => set("RegistrationDate", v)} />
          <TextField label="Witness names" required value={f.WitnessNames} placeholder="e.g. Ramesh Das, Sunita Roy" onChangeText={(v) => set("WitnessNames", v)} />
          <View style={{ marginBottom: 12 }}><Muted>The Registration Act requires two identifying witnesses at the office.</Muted></View>
          <Text style={{ ...small, fontFamily: fonts.heading.semibold, marginBottom: 8 }}>Attendance confirmation *</Text>
          {([["BuyerAttended", "Buyer (or authorised POA holder) was present"], ["SellerAttended", "Seller / builder representative was present"]] as const).map(([k, label]) => (
            <Chips key={k} label={label} options={["yes", "no"] as const} value={f[k] ? "yes" : "no"} onChange={(v) => set(k, v === "yes")} labelOf={(v) => (v === "yes" ? "Yes" : "No")} />
          ))}
        </DialogBox>
      ) : null}
      {dlg === "cancel" ? (
        <DialogBox title="Cancel Registry" danger closeLabel="Back" label="Cancel Registry" busy={busy} busyLabel="Cancelling…" disabled={!String(f.reason).trim()} onClose={close}
          onOk={() => void run(() => crmSend(`${url}/${id}/cancel`, "PUT", { Reason: String(f.reason).trim() }), "Registry cancelled").then(then)}>
          <RemarksField label="Reason" required value={f.reason} onChangeText={(v) => set("reason", v)} />
        </DialogBox>
      ) : null}
      {dlg === "index2" ? (
        <DialogBox title="Index II received" note="Certified copy of Index II from the Sub-Registrar" label="Save" busy={busy} disabled={!f.date} onClose={close}
          onOk={() => void run(() => crmSend(`${API}/${d.Id}`, "PUT", { Index2ReceivedDate: f.date || null }), "Index II received date saved").then(then)}>
          <DateField label="Index II received" value={f.date} onChange={(v) => set("date", v)} />
        </DialogBox>
      ) : null}
    </Section>
  );
}

/** The booking's current registry, its papers and history. */
function useRegistry(bookingId: number | null) {
  const by = useQuery({ queryKey: ["crm-sales-deed-registry-by-booking", bookingId], enabled: bookingId != null, queryFn: () => crmGet<Row | null>(`${API}/registry/booking/${bookingId}`).catch(() => null) });
  const id = by.data?.Id ?? null;
  const one = useQuery({ queryKey: ["crm-sales-deed-registry-detail", id], enabled: id != null, queryFn: () => crmGet<Row | null>(`${API}/registry/${id}`).catch(() => null) });
  return {
    registry: (one.data?.registry ?? by.data ?? null) as Row | null, documents: (one.data?.documents ?? []) as Row[], history: (one.data?.history ?? []) as Row[],
    loading: by.isLoading, refetch: () => { void by.refetch(); if (id != null) void one.refetch(); },
  };
}

function DeedRecord({ detail, reload, openDeed }: { detail: Detail; reload: () => void; openDeed: (id: number) => void }) {
  const b = useBrand(), small = useSmall();
  const nav = useNavigation<Nav>();
  const jump = useJump();
  const { canDoAction, currentUser } = useAuth();
  const d = detail.deed, documents = detail.documents ?? [], id = Number(d.Id);
  const cancelled = d.Status === "Cancelled", registered = d.Status === "Registered";
  const gone = d.BookingStatus === "Cancelled", closed = gone || cancelled, locked = registered || cancelled;
  const can = (page: string, r: "create" | "edit") => canDoAction("crm-sales-deed", r) || canDoAction(page, r);
  const canEdit = canDoAction("crm-sales-deed", "edit"), canWork = canEdit && !closed;
  const ctx = useQuery({ queryKey: ["crm-sales-deed-context", String(d.BookingId)], queryFn: () => crmGet<Row>(`${API}/booking/${d.BookingId}/context`).catch(() => null) });
  // Stamp duty and registry belong to the booking: a cancelled deed shows them only as the current deed's.
  const reg = useRegistry(cancelled ? null : Number(d.BookingId));
  const current = useQuery({ queryKey: ["crm-sales-deed-current", d.BookingId], enabled: cancelled, queryFn: () => crmGet<Row | null>(`${API}/booking/${d.BookingId}/deed`).catch(() => null) }).data;
  const docsApprover = useCanAct("crm-sales-deed-docs"), canConfirm = useCanAct("crm-query-payment-confirm");
  const canComplete = useCanAct("crm-registry-complete"), canCancelReg = useCanAct("crm-registry-cancel");
  const seniorAct = useCanAct("crm-sales-deed-senior", d.SeniorApprovalStatus === "Pending" ? id : null);
  const directorAct = useCanAct("crm-sales-deed-director", d.DirectorApprovalStatus === "Pending" ? id : null);
  const asLegal = !!d.LegalExecutiveId && (docsApprover || String(d.LegalExecutiveId) === String(currentUser?.id ?? ""));
  const legalReason = !d.LegalExecutiveId ? "Assign a Legal Executive to this deed first" : "Locked to the assigned Legal Executive (or someone named for sale deed papers in Approval Setup)";

  const [dlg, setDlg] = useState<null | "edit" | "cancel" | "rework" | "exec" | "proxyApprove" | "proxyRecheck" | "rejectSenior" | "rejectDirector">(null);
  const [f, setF] = useState<Row>({});
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const open = (x: NonNullable<typeof dlg>, form: Row = {}) => { setF(form); setDlg(x); };
  const close = () => setDlg(null);
  const { busy, run } = useRun(() => { close(); reload(); void ctx.refetch(); });
  const put = (path: string, body?: object) => crmSend(`${API}/${id}${path}`, "PUT", body);
  const submit = () => void run(() => put("/submit"), "Submitted for senior approval");
  const sendOut = () => void run(() => put("/send-to-customer"), "Sent to customer for approval");
  const rework = () => open("rework", { reason: d.CustomerApprovalStatus === "RecheckRequested" ? d.CustomerRecheckRemarks || "" : "" });
  const startExec = () => open("exec", { ExecutedBy: d.ExecutedBy || "", RegistrationNo: d.RegistrationNo || "", BookNo: d.BookNo || "", PartNo: d.PartNo || "", RegistrationDate: day(d.RegistrationDate), PossessionDate: day(d.PossessionDate) });
  const approved = (x: Row) => x?.newStatus && x.newStatus !== "Approved" ? x.message || `Level ${x.level} of ${x.totalLevels} approved — awaiting further approval` : "Record approved";

  // ── Where it stands ──
  const mandatory = documents.filter((x) => x.IsMandatory), uploaded = mandatory.filter((x) => x.HasFile).length, pending = mandatory.filter((x) => x.Status !== "Verified");
  const at = Math.min(Number(d.StepIndex ?? 0), DEED_STEPS.length), done = at >= DEED_STEPS.length;
  const stopped = closed || d.A_overdue === 1 || d.A_recheck === 1;
  const steps: StepState[] = DEED_STEPS.map((_, i) => (i < at ? "done" : i === at ? (stopped ? "stopped" : "active") : "off"));
  const caption = registered ? "Registered" : cancelled ? "Cancelled" : done ? "Complete" : `Step ${at + 1} of ${DEED_STEPS.length}: ${DEED_STEPS[at]}`;
  const focus = locked ? null : STEP_SECTION[at] ?? "details";
  const payable = Math.max(0, Number(d.StampDuty || 0) + Number(d.RegistrationFee || 0) - Number(d.StampDutyCredit || 0));
  const qpStatus = ctx.data?.queryPaymentStatus, stampPaid = qpStatus === "Confirmed";
  const senior = d.SeniorApprovalStatus, customer = d.CustomerApprovalStatus, director = d.DirectorApprovalStatus === "NotRequired" ? null : d.DirectorApprovalStatus;
  const executed = !!d.ExecutedBy, recheck = customer === "RecheckRequested";
  const ready = senior === "Approved" && customer === "Approved" && director === "Approved" && stampPaid;
  const canSendBack = canWork && senior === "Approved" && !executed && !d.RegistrationNo && !stampPaid;

  // What the deed waits on now, and the one action that moves it on.
  let next = ""; let action: { label: string; run: () => void } | null = null;
  if (cancelled) next = "Cancelled.";
  else if (gone) next = `The booking is ${d.BookingStatus || "inactive"}: this deed is locked. Cancel the deed to close it out.`;
  else if (registered) next = "Registered at the Sub-Registrar.";
  else if (d.Status === "Executed") next = "Executed: complete the registry to record the registration number.";
  else if (!d.LegalExecutiveId) next = "Assign the legal executive who prepares the paperwork";
  else if (senior == null) {
    const ok = mandatory.length > 0 && !pending.length;
    // Sent back (director's rejection, or the customer's recheck): say why, from the latest history entry.
    const last = (detail.approvalLog ?? []).reduce<Row | null>((m, l) => (!m || new Date(l.CreatedAt) > new Date(m.CreatedAt) ? l : m), null);
    const back = last && ["DirectorReject", "SentBackToLegal"].includes(last.Action) ? `${LOG_LABEL[last.Action]}${last.Remarks ? `: ${last.Remarks}` : ""}. ` : "";
    next = back + (ok ? "Papers verified: submit for senior approval" : mandatory.length ? `Rework and verify the mandatory papers (${mandatory.length - pending.length} of ${mandatory.length})` : "Request the deed draft");
    if (ok && asLegal) action = { label: "Submit for Senior Approval", run: submit };
  } else if (senior === "Rejected") { next = `Senior approval rejected${d.SeniorApprovalRemarks ? `: ${d.SeniorApprovalRemarks}` : ""}`; action = { label: "Resubmit for Approval", run: submit }; }
  else if (senior !== "Approved") next = "Waiting for senior approval";
  else if (!d.SentToCustomerAt) { next = "Senior-approved: share with the customer"; action = { label: "Send to Civilier Home", run: sendOut }; }
  else if (recheck) { next = `The customer asked for a recheck${d.CustomerRecheckRemarks ? `: "${d.CustomerRecheckRemarks}"` : ""}. Resend it as it is, or send it back to legal to correct it (Legal Work and Approvals).`; action = { label: "Resend to Customer", run: sendOut }; }
  else if (customer !== "Approved") next = `Sent to the customer on ${fmtDate(d.SentToCustomerAt)}: waiting for their review`;
  else if (director !== "Approved") next = "The customer approved: waiting for the director's sign-off";
  else if (!stampPaid && payable <= 0 && !Number(d.StampDuty) && !Number(d.RegistrationFee)) { next = "The deed has no stamp duty or registration fee, so the payment can't start: send it back to legal to enter them"; action = { label: "Send Back to Legal", run: rework }; }
  else if (!stampPaid) next = "Confirm the customer's stamp duty payment";
  else if (pending.length) next = `${pending.length} mandatory document${pending.length > 1 ? "s" : ""} still to verify: ${pending.map((x) => x.Label || x.DocumentType).join(", ")}`;
  else { next = "Every check has passed: record the execution"; action = { label: "Record Execution", run: startExec }; }
  if (!canWork) action = null;
  if (!action && focus && SECTION_TITLE[focus]) action = { label: `Go to ${SECTION_TITLE[focus]}`, run: () => jump.go(focus) };

  const sub = joinDot(d.DeedNo, d.ApplicantName), title = d.ApplicantName || d.BookingNo;
  const to = { bookingId: Number(d.BookingId), title };
  const bad = { ...small, color: b.danger };
  const approveKeys = (path: string, reject: "rejectSenior" | "rejectDirector") => (
    <>
      <Key label={busy ? "Approving…" : "Approve"} onPress={() => void run(() => put(`${path}/approve`), approved)} />
      <Key outline tone={b.danger} label="Reject" onPress={() => open(reject, { reason: "" })} />
    </>
  );
  const canDetails = canWork && !locked, docsLocked = !!d.SentToCustomerAt;
  const canDocs = canWork && !locked;
  const bookingGoneText = gone ? "Booking cancelled" : d.Status;
  const events = [
    ...(detail.approvalLog ?? []).map((l) => ({ at: l.CreatedAt, title: LOG_LABEL[l.Action] || l.Action, detail: [l.ActorName && `By ${l.ActorName}${l.ActorType ? ` (${l.ActorType})` : ""}`, l.Remarks].filter(Boolean).join("\n"), tone: /Reject|Recheck|Cancel|SentBack/.test(l.Action) ? b.danger : undefined })),
    ...(cancelled ? [] : reg.history).map((l) => ({ at: l.CreatedAt, title: `Registry: ${l.Action}`, detail: [l.ActorName && `By ${l.ActorName}${l.ActorType ? ` (${l.ActorType})` : ""}`, l.Remarks].filter(Boolean).join("\n") })),
    ...(d.CreatedAt ? [{ at: d.CreatedAt, title: "Deed made" }] : []),
  ];

  return (
    <ScrollView ref={jump.ref} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
      <Section title={`${d.DeedNo ?? "Sale Deed"}${d.VersionNo > 1 ? ` · version ${d.VersionNo}` : ""}`} right={<Pill label={bookingGoneText} tone={closed || d.Status === "Overdue" ? b.danger : registered ? b.success : b.warning} />}>
        <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{d.ApplicantName}</Text>
        <Text style={small}>{joinDot(d.ProjectName, d.UnitNo && `Unit ${d.UnitNo}`, d.BookingNo)}</Text>
        <StepLine steps={steps} caption={caption} />
        <View style={{ marginTop: 10 }}>
          <Kv label="Deed value" value={d.DeedValue ? money(d.DeedValue) : null} strong />
          <Kv label="Stamp duty" value={`${d.StampDuty ? money(d.StampDuty) : "—"}\n${d.RegistrationFee ? `Fee ${money(d.RegistrationFee)}` : "Fee not set"}`} />
          <Kv label="Register by" value={`${d.RegistrationDeadline ? fmtDate(d.RegistrationDeadline) : "—"}\n${d.Status === "Overdue" ? "Overdue" : "RERA deadline"}`} tone={d.Status === "Overdue" ? b.danger : undefined} />
          <Kv label="Papers" value={`${uploaded} of ${mandatory.length}\nMandatory uploaded`} />
          <Kv label="Payable to government" value={`${payable > 0 ? money(payable) : "—"}\nLess agreement stamp duty`} />
        </View>
        <View style={{ gap: 8, marginTop: 8 }}>
          <Key outline label="Open Booking" onPress={() => nav.navigate("CrmBooking", to)} />
          {canEdit && !locked ? <Key outline tone={b.danger} label="Cancel Deed" onPress={() => open("cancel")} /> : null}
        </View>
      </Section>

      <Section title={registered || cancelled ? "Finished" : "Next"}>
        <Text style={{ ...small, fontSize: 13.5, lineHeight: 20, color: b.textPrimary, marginBottom: 8 }}>{next}</Text>
        {action ? <Key label={busy ? "Saving…" : action.label} onPress={action.run} /> : null}
      </Section>

      <View {...jump.at("details")}>
        <Section title="Deed Details">
          {docsLocked ? <Text style={{ ...small, marginBottom: 6 }}>Locked — sent to the customer for approval on {fmtDate(d.SentToCustomerAt)}.</Text> : null}
          {([["Deed value", d.DeedValue && money(d.DeedValue)], ["Stamp duty", d.StampDuty && money(d.StampDuty)], ["Registration fee", d.RegistrationFee && money(d.RegistrationFee)],
            ["Agreement stamp duty credit", d.StampDutyCredit != null && `− ${money(d.StampDutyCredit)}`], ["Deed date", d.DeedDate && fmtDate(d.DeedDate)], ["Registration deadline", d.RegistrationDeadline && fmtDate(d.RegistrationDeadline)],
            ["Sub-Registrar office", d.SubRegistrarOffice], ["Witness names", d.WitnessNames]] as [string, unknown][]).map(([l, v]) => <Kv key={l} label={l} value={v ? String(v) : "Not set"} />)}
          {d.Notes ? <Text style={small}>Notes: {d.Notes}</Text> : null}
          {canDetails && !docsLocked ? <View style={{ marginTop: 8 }}><Key outline label="Edit" onPress={() => open("edit", {
            DeedValue: str(d.DeedValue), StampDuty: str(d.StampDuty), RegistrationFee: str(d.RegistrationFee), StampDutyCredit: str(d.StampDutyCredit), SubRegistrarOffice: d.SubRegistrarOffice || "",
            DeedDate: day(d.DeedDate), RegistrationDeadline: day(d.RegistrationDeadline), WitnessNames: d.WitnessNames || "", Notes: d.Notes || "" })} /></View> : null}
        </Section>
      </View>

      <View {...jump.at("legal")}>
        <Section title="Legal Work and Approvals">
          <LegalExecutive id={d.LegalExecutiveId} name={d.LegalExecutiveName} canChange={canWork && !locked} text="The person responsible for preparing this deed's paperwork. Required before execution."
            onAssign={async (k) => { await put("/assign-legal", { LegalExecutiveId: k }); reload(); }} />

          <StepItem n={1} title="Senior review" text="An admin or super-admin approves this deed before it's shared with the customer." mark={senior || "Not submitted"} done={senior === "Approved"} active={senior === "Pending"} stopped={senior === "Rejected"}>
            {senior === "Approved" && d.SeniorApprovedAt ? <Text style={small}>{joinDot(`Approved ${fmtDate(d.SeniorApprovedAt)}`, d.SeniorApprovalRemarks)}</Text> : null}
            {senior === "Rejected" && d.SeniorApprovalRemarks ? <Text style={bad}>Rejection reason: {d.SeniorApprovalRemarks}</Text> : null}
            {senior == null && canWork ? (
              <>
                <Key label={busy ? "Submitting…" : "Submit for Senior Approval"} off={!mandatory.length || pending.length > 0 || !asLegal} onPress={submit} />
                {!asLegal ? <Text style={small}>{legalReason}</Text> : null}
                {!mandatory.length ? <Text style={small}>Request a mandatory document in Documents first.</Text> : pending.length ? <Text style={small}>{mandatory.length - pending.length}/{mandatory.length} mandatory documents verified.</Text> : null}
              </>
            ) : null}
            {senior === "Pending" && !closed && seniorAct ? approveKeys("", "rejectSenior") : null}
            {senior === "Rejected" && canWork ? <Key label="Resubmit for Approval" onPress={submit} /> : null}
          </StepItem>

          <StepItem n={2} title="Shared with customer" text="The customer can view this deed in their portal and approve it or request a recheck." mark={d.SentToCustomerAt ? "Sent" : "Not sent"} done={!!d.SentToCustomerAt} active={senior === "Approved"}>
            {d.SentToCustomerAt ? <Text style={small}>Sent {fmtDate(d.SentToCustomerAt)}</Text> : null}
            {senior === "Approved" && canWork && customer !== "Approved" ? <Key outline={!!d.SentToCustomerAt && !recheck} label={busy ? "Sending…" : d.SentToCustomerAt ? "Resend to Customer" : "Send to Civilier Home"} onPress={sendOut} /> : null}
          </StepItem>

          <StepItem n={3} title="Customer review" text="The customer's response from the portal: approve, or request changes." mark={recheck ? "Recheck requested" : customer || "Pending"} done={customer === "Approved"} active={!!d.SentToCustomerAt} stopped={recheck || customer === "Rejected"}>
            {customer === "Approved" && d.CustomerApprovedAt ? <Text style={small}>Approved {fmtDate(d.CustomerApprovedAt)}</Text> : null}
            {recheck && d.CustomerRecheckRemarks ? <Text style={bad}>Recheck reason: {d.CustomerRecheckRemarks}</Text> : null}
            {recheck && canWork ? (
              <>
                <Key outline label="Send Back to Legal" onPress={rework} />
                <Text style={small}>When the deed itself must change: new version, papers reworked, then senior, customer and director again.</Text>
              </>
            ) : null}
            {d.SentToCustomerAt && customer !== "Approved" && canWork ? (
              <>
                <Key outline label="Record Approval (offline)" onPress={() => open("proxyApprove")} />
                <Key outline tone={b.danger} label="Record Recheck (offline)" onPress={() => open("proxyRecheck")} />
              </>
            ) : null}
          </StepItem>

          <StepItem n={4} title="Director review" text="Final internal sign-off by the director before execution." mark={director || "Not requested"} done={director === "Approved"} active={customer === "Approved"} stopped={director === "Rejected"}>
            {director === "Approved" && d.DirectorApprovedAt ? <Text style={small}>Approved {fmtDate(d.DirectorApprovedAt)}</Text> : null}
            {director === "Rejected" && d.DirectorApprovalRemarks ? <Text style={bad}>Rejection reason: {d.DirectorApprovalRemarks}</Text> : null}
            {director === "Pending" && !closed && directorAct ? approveKeys("/director", "rejectDirector") : null}
          </StepItem>

          {canSendBack && !recheck ? (
            <View style={{ gap: 8, paddingVertical: 12, borderTopWidth: 1, borderTopColor: b.border }}>
              <Text style={small}>Found a mistake after approval (figures, names, the draft)? Send it back to legal: a new version, then senior, customer and director again.</Text>
              <Key outline label="Send Back to Legal" onPress={rework} />
            </View>
          ) : null}

          <StepItem n={5} title="Deed execution" mark={executed ? "Executed" : "Not executed"} done={executed} active={ready}>
            {locked ? (executed ? (
              <>
                <Text style={small}>By {d.ExecutedBy}</Text>
                {d.RegistrationNo ? <Text style={small}>Reg no. {joinDot(d.RegistrationNo, fmtDate(d.RegistrationDate))}</Text> : null}
                {d.BookNo ? <Text style={small}>Book / part: {d.BookNo} / {d.PartNo}</Text> : null}
              </>
            ) : <Text style={small}>Not executed.</Text>)
              : executed ? <><Text style={small}>Executed by {d.ExecutedBy}</Text>{canWork ? <Key outline label="Edit" onPress={startExec} /> : null}</>
              : !ready ? <Text style={small}>Needs senior, customer and director approval and the stamp duty payment confirmed first. Now senior: {senior || "not requested"}, customer: {customer || "not sent"}, director: {director || "not requested"}, stamp duty: {stampPaid ? "confirmed" : qpStatus || "not started"}.</Text>
              : canWork ? <Key label="Record Execution" onPress={startExec} /> : <Text style={small}>Not executed yet.</Text>}
          </StepItem>
        </Section>
      </View>

      <View {...jump.at("documents")}>
        <Section title="Documents" right={<Text style={small}>{documents.length}</Text>}>
          <DocumentCentre documents={documents} hasFile={(x) => !!x.HasFile} fileUrl={(x) => `${API}/documents/file/${x.Id}`} base={`${API}/${id}/documents`} requiredTitle="Required for senior approval" onChanged={reload}
            attach={(x, file) => sendFiles(`${API}/${id}/documents/${x.Id}/attach`, "file", [file])} history={(x) => `${API}/documents/${x.Id}/audit`}
            upload={{ types: [{ value: "ExecutedDeed", label: "Executed deed copy" }, { value: "Other", label: "Other" }], run: (files, type, label) => sendFiles(`${API}/${id}/documents/upload`, "files", files, { DocumentType: type, Label: label }) }}
            canAttach={{ ok: canDocs && asLegal, reason: !canDocs ? (locked ? "The deed is closed: papers can't change." : "Changing papers needs the edit right.") : legalReason }}
            canReview={{ ok: canDocs, reason: locked ? "The deed is closed: papers can't change." : "Reviewing papers needs the edit right." }}
            emptyRequired={(
              <View style={{ gap: 8 }}>
                <Muted>No mandatory paper asked for yet. Senior approval waits until one is requested and verified.</Muted>
                {canDocs ? <Key label={busy ? "Requesting…" : "Request Deed Draft"} onPress={() => void run(() => crmSend(`${API}/${id}/documents/request`, "POST", { DocumentType: "DeedDraft", Label: "Sale Deed Draft (Physical Legal Document)", IsMandatory: true }), "Mandatory document requested")} /> : null}
              </View>
            )} />
        </Section>
      </View>

      {cancelled ? (
        <Section title="Stamp duty and registry">
          <Muted>{`Stamp duty and registry belong to the booking, not to this cancelled deed${current?.Id && current.Id !== d.Id ? "; they are worked on the booking's current deed." : "."}`}</Muted>
          {current?.Id && current.Id !== d.Id ? <View style={{ marginTop: 8 }}><Key outline label="Open Current Deed" onPress={() => openDeed(Number(current.Id))} /></View> : null}
        </Section>
      ) : (
        <>
          <View {...jump.at("stampDuty")}>
            <RegistrationFees d={d} canCreate={can("crm-query-payment", "create") && !closed} canEdit={can("crm-query-payment", "edit") && !closed} canConfirm={can("crm-query-payment", "edit") && !closed && canConfirm} onChanged={() => { reload(); void ctx.refetch(); }} />
          </View>
          <View {...jump.at("registry")}>
            <Registry d={d} reg={reg} qpConfirmed={stampPaid} canCreate={can("crm-registry", "create") && !closed} canEdit={can("crm-registry", "edit") && !closed} canComplete={can("crm-registry", "edit") && !closed && canComplete}
              canCancel={can("crm-registry", "edit") && !closed && canCancelReg} canEditDeed={canWork} onChanged={reload} />
          </View>
        </>
      )}

      <Section title="History">
        <Timeline events={events} />
      </Section>
      <Section title="Related">
        <LinkRow title="Agreement" onPress={() => nav.navigate("CrmAgreement", to)} />
        <LinkRow title="Payments" onPress={() => nav.navigate("CrmBooking", { ...to, focus: "money" })} />
        <LinkRow title="Possession & Handover" onPress={() => nav.navigate("CrmPossession", to)} />
        <LinkRow title="Property Mutation" onPress={() => nav.navigate("CrmMutation", to)} />
        <LinkRow title="Legal Milestones" onPress={() => nav.navigate("CrmLegalMilestone", to)} />
      </Section>

      {dlg === "cancel" ? <DialogBox title="Cancel Sale Deed" note={sub} danger closeLabel="Keep It" label="Cancel Deed" busy={busy} busyLabel="Cancelling…" onClose={close} onOk={() => void run(() => put("/cancel"), "Sale deed cancelled")}>
        <View style={{ marginBottom: 12 }}><Muted>Cancel this sale deed? A new one can then be made for the booking.</Muted></View></DialogBox> : null}
      {dlg === "edit" ? (
        <DialogBox title="Deed Details" note={sub} label="Save" busy={busy} onClose={close} onOk={() => void run(() => put("", f), "Deed details updated")}>
          <DeedFields f={f} set={set} deadline="Registration deadline" />
          <TextField label="Witness names" value={f.WitnessNames} onChangeText={(v) => set("WitnessNames", v)} />
          <RemarksField label="Notes" value={f.Notes} onChangeText={(v) => set("Notes", v)} />
        </DialogBox>
      ) : null}
      {dlg === "rework" ? (
        <DialogBox title="Send Back to Legal" closeLabel="Keep It" label="Send Back" busy={busy} busyLabel="Sending…" disabled={!String(f.reason).trim()} onClose={close}
          note={`${sub}\nThe deed goes back to the legal executive to correct: a new version (the current figures are kept as a revision), the mandatory papers reworked, then senior, customer and director approval again. A stamp duty payment not yet confirmed starts again.`}
          onOk={() => void run(() => put("/rework", { Remarks: String(f.reason).trim() }), "Sent back to legal to correct")}>
          <RemarksField label="What must be corrected" required value={f.reason} placeholder="e.g. Stamp duty and registration fee missing" onChangeText={(v) => set("reason", v)} />
        </DialogBox>
      ) : null}
      {dlg === "exec" ? (
        <DialogBox title="Deed execution" label="Save Execution" busy={busy} onClose={close}
          note="Status follows what's recorded: executed by → Executed; registration no. → Registered. Every mandatory document must be verified (the server checks)."
          onOk={() => { if (!String(f.ExecutedBy).trim()) { toast.error("Enter who executed the deed"); return; } void run(() => put("", f), (x) => `Deed status: ${x?.status || "updated"}`); }}>
          <TextField label="Executed by" required value={f.ExecutedBy} placeholder="Authorised signatory name" onChangeText={(v) => set("ExecutedBy", v)} />
          <TextField label="Registration no." value={f.RegistrationNo} onChangeText={(v) => set("RegistrationNo", v)} />
          <DateField label="Registration date" value={f.RegistrationDate} onChange={(v) => set("RegistrationDate", v)} />
          <DateField label="Possession date" value={f.PossessionDate} onChange={(v) => set("PossessionDate", v)} />
          <TextField label="Book no." value={f.BookNo} onChangeText={(v) => set("BookNo", v)} />
          <TextField label="Part no." value={f.PartNo} onChangeText={(v) => set("PartNo", v)} />
        </DialogBox>
      ) : null}
      {dlg === "rejectSenior" || dlg === "rejectDirector" ? (
        <DialogBox title="Reject Record" danger label="Confirm Rejection" busy={busy} busyLabel="Rejecting…" onClose={close}
          onOk={() => void run(() => put(`${dlg === "rejectDirector" ? "/director" : ""}/reject`, { note: f.reason, Remarks: f.reason }), "Record rejected")}>
          <RemarksField label="Reason" value={f.reason} placeholder="Reason for rejection (optional but recommended)" onChangeText={(v) => set("reason", v)} />
        </DialogBox>
      ) : null}
      {dlg === "proxyApprove" ? <ProxyDialog title="Record Customer Approval" description="The customer reviewed and approved the sale deed without using the portal." confirmLabel="Record Approval" busy={busy} onClose={close}
        onConfirm={(m, r) => void run(() => put("/proxy-customer-approve", { ProxyMethod: m, ProxyRemarks: r }), "Customer approval recorded")} /> : null}
      {dlg === "proxyRecheck" ? <ProxyDialog title="Record Customer Recheck Request" description="The customer flagged an issue or asked for changes to the sale deed without using the portal." confirmLabel="Record Recheck Request" busy={busy} onClose={close}
        onConfirm={(m, r) => void run(() => put("/proxy-customer-recheck", { ProxyMethod: m, ProxyRemarks: r }), "Customer recheck request recorded")} /> : null}
    </ScrollView>
  );
}

export default function CrmSaleDeedScreen() {
  const b = useBrand();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmSaleDeed">>();
  const { canAccessPage, canDoAction } = useAuth();
  const sees = canAccessPage("crm-sales-deed");
  const [id, setId] = useState<number | null>(params?.deedId ?? null);
  const [bookingId, setBookingId] = useState<number | undefined>(params?.bookingId);
  // The booking's deed is found on the server (its live one before a cancelled one), then read by its id.
  const q = useQuery<Detail | null>({ queryKey: ["crm-sale-deed-detail", id ?? "booking", id ?? bookingId], enabled: sees && (id != null || bookingId != null),
    queryFn: async () => {
      const deedId = id ?? (await crmGet<Row | null>(`${API}/booking/${bookingId}/deed`))?.Id;
      return deedId ? crmGet<Detail>(`${API}/${deedId}`) : null;
    } });
  const others = () => ["crm", "crm-sales-deed-eligible", "crm-sales-deed-context", "crm-booking", "crm-booking-life", "crm-legal-milestones", "crm-dashboard"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  const page = (children: ReactNode) => <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>;
  if (!sees) return page(<Empty text="You don't have a right on Sale Deeds." />);
  if (q.isLoading) return page(<ActivityIndicator color={b.accent} />);
  if (q.error) return page(<Text style={{ color: b.danger, fontFamily: fonts.body.medium }}>{(q.error as Error).message}</Text>);
  if (q.data?.deed) return <DeedRecord key={q.data.deed.Id} detail={q.data} reload={() => { void q.refetch(); others(); }} openDeed={setId} />;
  if (!canDoAction("crm-sales-deed", "create")) return page(<Empty text="No sale deed for this booking yet." />);
  return page(<NewSaleDeed bookingId={bookingId} onCreated={(n, bk) => { setId(n); setBookingId(bk); others(); if (bk === bookingId) void q.refetch(); }} />);
}
