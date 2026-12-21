// One agreement, the web's record (src/pages/CRM/CrmAgreement.tsx and src/pages/CRM/agreement/config.tsx): where it
// stands and the one next action, its details, the legal work and approvals, the papers, the registration fees, the
// registry and the history, with the web's words, checks and keys. Opened without a booking, or for a booking that has
// none, it is the web's New Agreement dialog. The server decides every rule.
// GET /booking/:bookingId and GET /:id both answer { agreement, documents, financialSummary }.
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { FieldLabel, NumberField, RemarksField, TextField } from "@/components/form/Form";
import { DateField } from "@/components/form/DateField";
import { OptionPickerModal, PickerRow } from "@/components/OptionPicker";
import { toast } from "@/components/Toast";
import type { MainStackParamList } from "@/navigation/MainStack";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { ActionSheet } from "./CrmRegisterScreen";
import {
  Chips, DialogBox, DocumentCentre, KeyLine as Key, LegalExecutive, ProxyDialog, StepItem, StepLine, Timeline, pickAssets, sendFiles, useJump,
  useLegalExecutives, type StepState,
} from "./CrmForms";
import { AGREEMENT_STATUS, AGREEMENT_STEP_NAMES, AGREEMENT_STEPS, registerByKey, type ActionDialog } from "./crmRegisters";
import { ActionKey, Empty, Kv, LinkRow, Muted, Pill, Section, fmtDate, joinDot, money, words } from "./ui";

const API = "/api/crm/agreements";
const DOC_TYPES = ["SaleAgreement", "PossessionLetter", "RegistrationDoc", "NOC", "IdentityProof", "Other"] as const;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const AADHAAR_RE = /^\d{12}$/;
const day = (d: unknown) => (d ? String(d).slice(0, 10) : "");
type Detail = { agreement: Row; documents: Row[]; financialSummary?: Row | null };
type Dlg = null | "send" | "propose" | "register" | "addDoc" | "requestDoc" | "edit" | "cancel" | "proxyApprove" | "proxyRecheck" | "proxyDate" | "proxyPropose";

const badIds = (f: Row) => f.PanNo && !PAN_RE.test(String(f.PanNo).trim()) ? "Enter a valid PAN, e.g. ABCDE1234F"
  : f.AadhaarNo && !AADHAAR_RE.test(String(f.AadhaarNo).trim()) ? "Aadhaar must be exactly 12 digits" : null;

/** The legal fields New Agreement and Edit Details share. */
function LegalFields({ f, set }: { f: Row; set: (k: string, v: string) => void }) {
  const people = useLegalExecutives();
  const [open, setOpen] = useState(false);
  return (
    <>
      <PickerRow label="Legal executive" value={people.find((p) => p.key === f.LegalExecutiveId)?.label ?? ""} placeholder="Unassigned" onPress={() => setOpen(true)} />
      <View style={{ marginTop: -8, marginBottom: 12 }}><Muted>The person who prepares the paperwork.</Muted></View>
      <TextField label="Legal name" value={f.LegalName} onChangeText={(v) => set("LegalName", v)} />
      <TextField label="PAN" value={f.PanNo} autoCapitalize="characters" onChangeText={(v) => set("PanNo", v.toUpperCase())} />
      <TextField label="Aadhaar" value={f.AadhaarNo} keyboardType="numeric" onChangeText={(v) => set("AadhaarNo", v)} />
      <RemarksField label="Legal address" value={f.LegalAddress} onChangeText={(v) => set("LegalAddress", v)} />
      <OptionPickerModal visible={open} title="Legal executive" searchable clearable searchPlaceholder="Search people…" options={people} selectedKey={f.LegalExecutiveId || null}
        onSelect={(k) => { set("LegalExecutiveId", k || ""); setOpen(false); }} onClose={() => setOpen(false)} />
    </>
  );
}

/** The web's New Agreement dialog, as a page. */
function NewAgreement({ bookingId, onCreated }: { bookingId?: number; onCreated: (id: number) => void }) {
  const elig = useQuery({ queryKey: ["crm-agreement-eligible-bookings"], queryFn: () => crmGet<Row[]>(`${API}/eligible-bookings`).then((d) => (Array.isArray(d) ? d : [])) });
  const list = elig.data ?? [];
  const [f, setF] = useState<Row>({ BookingId: "", LegalName: "", LegalAddress: "", PanNo: "", AadhaarNo: "", Notes: "", LegalExecutiveId: "" });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  // The legal details come from the booking.
  const choose = (id: string) => {
    const b = list.find((x) => String(x.Id) === id);
    setF((x) => ({ ...x, BookingId: id, LegalName: b?.LegalName || "", PanNo: b?.PanNo || "", AadhaarNo: b?.AadhaarNo || "", LegalAddress: b?.LegalAddress || "" }));
  };
  useEffect(() => { if (bookingId && !f.BookingId && list.some((x) => Number(x.Id) === bookingId)) choose(String(bookingId)); }, [elig.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const bk = list.find((x) => String(x.Id) === f.BookingId);
  const create = async () => {
    if (busy) return;
    const bad = badIds(f);
    if (bad) { toast.error(bad); return; }
    setBusy(true);
    try { const d = await crmSend<Row>(API, "POST", { ...f, BookingId: parseInt(f.BookingId) }); toast.success(`Agreement ${d.AgreementNo} created`); onCreated(Number(d.id)); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <Section title="New Agreement">
      <Muted>Manually create an Agreement for Sale for an eligible booking (most agreements auto-create as soon as all 3 prerequisites below land).</Muted>
      <View style={{ marginVertical: 12, gap: 4 }}>
        <FieldLabel label="When does a booking become eligible?" />
        <Muted>1. Approved Booking: Booking approved & active (with allotted unit for Flat/Unit sales).</Muted>
        <Muted>2. Welcomed Call: At least one Welcome Call logged with outcome Welcomed.</Muted>
        <Muted>3. Booking Amount: Milestone 1 paid or covered by approved on-account receipts.</Muted>
        <Muted>Bank details, PAN & Aadhaar are not prerequisites — legal details below are optional at creation and can be revised any time before execution.</Muted>
      </View>
      <PickerRow label="Booking" required value={bk ? joinDot(bk.BookingNo, bk.ApplicantName) : ""} placeholder={elig.isLoading ? "Loading…" : "Select booking"} onPress={() => setOpen(true)} />
      {elig.data && !list.length ? <View style={{ marginBottom: 12 }}><Muted>No eligible booking without an agreement right now — auto-creation triggers once Approved Booking + Welcomed Call + Milestone 1 cover complete.</Muted></View> : null}
      <LegalFields f={f} set={set} />
      <RemarksField label="Notes" value={f.Notes} onChangeText={(v) => set("Notes", v)} />
      <Key label={busy ? "Creating…" : "Create Agreement"} off={!f.BookingId} onPress={() => void create()} />
      <OptionPickerModal visible={open} title="Booking" searchable searchPlaceholder="Search booking or customer…" loading={elig.isLoading}
        options={list.map((x) => ({ key: String(x.Id), label: joinDot(x.BookingNo, x.ApplicantName), sublabel: x.UnitNo }))} selectedKey={f.BookingId}
        onSelect={(k) => { choose(k); setOpen(false); }} onClose={() => setOpen(false)} />
    </Section>
  );
}

/** The booking's AFS registration fees and registry: where each stands, and its own screen or keys. */
function AfsSections({ a, onChanged, at }: { a: Row; onChanged: () => void; at: (k: string) => object }) {
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canAccessPage, canDoAction } = useAuth();
  const seesPay = canAccessPage("crm-afs-query-payment"), seesReg = canAccessPage("crm-afs-registry");
  const [dialog, setDialog] = useState<ActionDialog | null>(null);
  const pay = useQuery({ queryKey: ["crm-afs-query-payment-booking", a.BookingId], enabled: seesPay, queryFn: () => crmGet<Row | null>(`/api/crm/afs-query-payment/booking/${a.BookingId}`).catch(() => null) });
  const reg = useQuery({ queryKey: ["crm-afs-registry-booking", a.BookingId], enabled: seesReg, queryFn: () => crmGet<Row | null>(`/api/crm/afs-registry/booking/${a.BookingId}`).catch(() => null) });
  useEffect(() => nav.addListener("focus", () => { if (seesPay) void pay.refetch(); if (seesReg) void reg.refetch(); }), [nav]); // eslint-disable-line react-hooks/exhaustive-deps
  const p = pay.data?.Id ? pay.data : null, r = reg.data?.Id ? reg.data : null;
  const regKeys = registerByKey("afs-registry")?.cardAction;
  const keys = (Array.isArray(regKeys) ? regKeys : regKeys ? [regKeys] : []).filter((k) => r && (!k.when || k.when(r)) && k.pages.some((pg) => canDoAction(pg, "edit")));
  // The web's Workflow timeline (agreement/Timeline.tsx): the agreement, its papers, the fees and the registry visit.
  const executed = a.Status === "Executed" || a.Status === "Registered", registered = a.Status === "Registered";
  const qpOk = p?.Status === "Confirmed", regDone = r?.Status === "Completed";
  const timeline = ([
    ["Agreement for Sale", registered ? "Registered at Sub-Registrar" : executed ? "Executed — awaiting AFS registration" : a.SentToCustomerAt ? "Sent to customer for approval"
      : a.SeniorApprovalStatus === "Approved" ? "Senior-approved — ready to send" : a.LegalExecutiveId != null ? "Drafting / legal review" : "Not started — assign a Legal Executive",
      executed ? "Done" : "Current", a.Status, true],
    ["Agreement Papers", "Supporting documents — request, upload and verify", executed ? "Done" : a.LegalExecutiveId != null ? "Current" : "Upcoming", null, true],
    ["AFS Query Payment", !executed ? "Unlocks once the Agreement is Executed" : qpOk ? "Government fees confirmed paid"
      : p ? `In progress — ${p.Status === "InfoSent" ? "info sent, awaiting payment" : "started"}` : "Not started", !executed ? "Blocked" : qpOk ? "Done" : "Current", p?.Status, seesPay],
    ["AFS Registry (Sub-Registrar Visit 1)", !qpOk ? "Unlocks once AFS Query Payment is Confirmed"
      : regDone ? (r?.AfsRegistrationNo ? "Completed & registration no. recorded" : "Visit complete — record the AFS Reg No on the Agreement tab")
      : r ? `In progress — ${r.Status}` : "Not started", !qpOk ? "Blocked" : regDone ? "Done" : "Current", r?.Status, seesReg],
  ] as [string, string, string, string | null | undefined, boolean][]).filter((x) => x[4]);
  return (
    <>
      <Section title="Workflow timeline">
        {timeline.map(([title, text, state, badge], i) => (
          <Kv key={title} label={`${i + 1}. ${title}`} note={text} value={joinDot(badge, state)} />
        ))}
      </Section>
      {seesPay ? (
        <View {...at("afsPayment")}>
          <Section title="Agreement Registration Fees" right={p ? <Pill label={p.Status === "InfoSent" ? "Info Sent" : p.Status} /> : undefined}>
            {p ? (
              <>
                <Kv label="Stamp duty" value={p.StampDuty != null ? money(p.StampDuty) : null} />
                <Kv label="Registration fee" value={p.RegistrationFee != null ? money(p.RegistrationFee) : null} />
                {p.ConfirmedAt ? <Kv label="Confirmed" value={joinDot(fmtDate(p.ConfirmedAt), p.ConfirmedAmount && money(p.ConfirmedAmount))} /> : null}
                <Key outline label={`Open ${p.AfsQPNo || "AFS Query Payment"}`} onPress={() => nav.navigate("CrmAfsQueryPayment", { id: Number(p.Id), title: p.AfsQPNo })} />
              </>
            ) : (
              <>
                <Muted>{a.Status === "Executed" ? "Not started yet." : "The agreement must be Executed first."}</Muted>
                {a.Status === "Executed" && canDoAction("crm-afs-query-payment", "create") ? <View style={{ marginTop: 8 }}><Key label="Start Registration Fee Tracker" onPress={() => nav.navigate("CrmAfsStart", { kind: "qp" })} /></View> : null}
              </>
            )}
          </Section>
        </View>
      ) : null}
      {seesReg ? (
        <View {...at("afsRegistry")}>
          <Section title="Agreement Registry (Sub-Registrar)" right={r ? <Pill label={r.Status} /> : undefined}>
            {r ? (
              <>
                <Kv label="Registry no." value={r.AfsRegNo} />
                <Kv label="Appointment" value={r.ScheduledDate ? fmtDate(r.ScheduledDate) : null} />
                {r.CompletedDate ? <Kv label="Completed" value={fmtDate(r.CompletedDate)} /> : null}
                {keys.map((k) => k.dialog ? <View key={k.label} style={{ marginTop: 8 }}><Key label={k.label} onPress={() => setDialog(k.dialog!(r))} /></View> : null)}
              </>
            ) : (
              <>
                <Muted>{p?.Status === "Confirmed" ? "Not started yet." : "Requires AFS Query Payment to be Confirmed for this booking first."}</Muted>
                {p?.Status === "Confirmed" && canDoAction("crm-afs-registry", "create") ? <View style={{ marginTop: 8 }}><Key label="Start AFS Registry" onPress={() => nav.navigate("CrmAfsStart", { kind: "registry" })} /></View> : null}
              </>
            )}
          </Section>
        </View>
      ) : null}
      <ActionSheet d={dialog} onClose={() => setDialog(null)} onDone={() => { void reg.refetch(); onChanged(); }} />
    </>
  );
}

function AgreementRecord({ detail, reload }: { detail: Detail; reload: () => void }) {
  const b = useBrand();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canDoAction } = useAuth();
  const jump = useJump();
  const a = detail.agreement, documents = detail.documents ?? [], id = Number(a.Id);
  const canWork = canDoAction("crm-agreements", "edit");
  const papersAdd = canDoAction("crm-documents", "create"), papersCheck = canDoAction("crm-documents", "edit");
  const dates = useQuery({ queryKey: ["crm-agreement-date-history", id, a.UpdatedAt], queryFn: () => crmGet<Row[]>(`${API}/${id}/date-history`).catch(() => [] as Row[]) }).data ?? [];
  const revisions = useQuery({ queryKey: ["crm-agreement-revisions", id, a.UpdatedAt], queryFn: () => crmGet<Row[]>(`${API}/${id}/revisions`).catch(() => [] as Row[]) }).data ?? [];
  const calls = useQuery({ queryKey: ["crm-welcome-calls-for-bkg", a.BookingId], queryFn: () => crmGet<Row[]>(`/api/crm/welcome-calls?bookingId=${a.BookingId}`).catch(() => [] as Row[]) }).data;
  const trail = useQuery({ queryKey: ["crm-agreement-trail", id, a.Status, a.SeniorApprovalStatus, a.UpdatedAt], queryFn: () => crmGet<{ steps?: Row[] } | null>(`/api/approval-workflows/trail?module=CrmAgreement&id=${id}`).catch(() => null) }).data;
  const preferred = day((Array.isArray(calls) ? calls : []).find((c) => c.PreferredAgreementDate)?.PreferredAgreementDate);

  const [dlg, setDlg] = useState<Dlg>(null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState<Row>({});
  const [theirDate, setTheirDate] = useState("");
  const [feesLocked, setFeesLocked] = useState(false);
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const open = (d: Dlg, form: Row = {}) => { setF(form); setDlg(d); };
  const close = () => setDlg(null);
  const run = async (work: () => Promise<any>, done: string | ((d: any) => string)) => {
    if (busy) return null;
    setBusy(true);
    try { const d = await work(); toast.success(typeof done === "function" ? done(d) : done); close(); reload(); return d ?? {}; }
    catch (e) { toast.error((e as Error).message); return null; }
    finally { setBusy(false); }
  };
  const put = (path: string, body?: object) => crmSend(`${API}/${id}${path}`, "PUT", body);
  const proxy = (path: string, done: string, extra: object = {}) => (m: string, r: string) => { void run(() => put(`/${path}`, { ProxyMethod: m, ProxyRemarks: r, ...extra }), done).then((d) => { if (d) setTheirDate(""); }); };

  // ── Where it stands (config.tsx) ──
  const mandatory = documents.filter((d) => d.IsMandatory);
  const uploaded = mandatory.filter((d) => d.FilePath).length;
  const pending = mandatory.filter((d) => d.Status !== "Verified");
  const gone = a.BookingIsActive === false || ["Cancelled", "Rejected"].includes(a.BookingStatus || "");
  const cancelled = a.Status === "Cancelled", registered = a.Status === "Registered", executed = a.Status === "Executed", draft = a.Status === "Draft";
  const closed = cancelled || registered, locked = gone || cancelled;
  const done = AGREEMENT_STEPS.map(([, k]) => a[`D_${k}`] === 1);
  const at = closed ? -1 : executed ? done.length - 1 : done.findIndex((d, i) => !d && (i === 0 || done[i - 1]));
  const seniorStatus = a.SeniorApprovalStatus, senior = seniorStatus === "Approved", sent = !!a.SentToCustomerAt;
  const custApproved = a.CustomerApprovalStatus === "Approved", recheck = a.CustomerApprovalStatus === "RecheckRequested", dated = !!a.AgreementDate;
  const signingPassed = draft && dated && new Date(day(a.AgreementDate)) < new Date(new Date().toDateString());
  const stopped = cancelled || (gone && !registered) || (draft && recheck) || signingPassed;
  const steps: StepState[] = done.map((d, i) => (d ? "done" : i === at ? (stopped ? "stopped" : "active") : "off"));
  const caption = registered ? "Registered" : cancelled ? "Cancelled" : executed ? `Step ${done.length} of ${done.length}: executed, to register`
    : at < 0 ? "Complete" : `Step ${at + 1} of ${done.length}: ${AGREEMENT_STEP_NAMES[at]}`;
  const collected = Number(detail.financialSummary?.cleared || 0);
  const grand = Number(a.GrandTotal || 0) > 0 ? Number(a.GrandTotal) : Number(a.TotalValue || 0) + Number(a.UnitGstAmount || 0) + Number(a.ParkingTotal || 0) + Number(a.ExtraChargesTotal || 0);
  const onAccount = Number(detail.financialSummary?.approvedOnAccount || 0) + Number(detail.financialSummary?.mrOnAccount || 0);
  const pendingNames = pending.map((d) => d.Label || d.DocumentType).join(", ");
  const execBlocked = gone ? "The booking is cancelled: it can't be marked executed"
    : !(senior && custApproved && dated) ? "Needs senior approval, customer approval and an agreed date"
    : a.LegalExecutiveId == null ? "Assign a legal executive first"
    : pending.length ? `Mandatory papers not verified yet: ${pendingNames}` : null;
  const paid = a.AfsQpConfirmedAmount != null || !!a.AfsRegistryStatus;
  const regBlocked = gone ? "The booking is cancelled: it can't be marked registered" : a.AfsRegistryStatus !== "Completed" ? "Complete the Agreement Registry at the Sub-Registrar first" : null;

  const openSend = () => open("send", { date: day(a.ProposedDate) });
  const openPropose = (d: string) => open("propose", { date: d });
  const acceptDate = () => void run(() => put("/date/accept"), "Date accepted: sent for approval of the date");
  const markExecuted = () => void run(() => put("/mark-executed"), (d) => `Agreement marked ${d.status || "Executed"}`).then((d) => { if (d) toast.info("Executed: the registration fees and Legal Milestones can go ahead.", { label: "Go to Legal Milestones", onPress: () => nav.navigate("CrmRegister", { register: "legal-milestones" }) }); });
  const openRegister = () => {
    // The fees come from the confirmed AFS payment when there is one, then its quote, then the agreement's own figures.
    const s = (v: unknown) => (v != null ? String(v) : "");
    let stamp = "", fee = "";
    if (a.AfsQpConfirmedAmount != null) {
      if (a.AfsQpStampDuty != null && a.AfsQpRegistrationFee != null) { stamp = s(a.AfsQpStampDuty); fee = s(a.AfsQpRegistrationFee); } else stamp = s(a.AfsQpConfirmedAmount);
    } else if (a.AfsQpStampDuty != null || a.AfsQpRegistrationFee != null) { stamp = s(a.AfsQpStampDuty); fee = s(a.AfsQpRegistrationFee); }
    else { stamp = s(a.AfsStampDuty); fee = s(a.AfsRegistrationFee); }
    setFeesLocked(stamp !== "" || fee !== "");
    open("register", { no: "", date: "", stamp, fee });
  };
  const openEdit = () => open("edit", {
    LegalName: a.LegalName || a.ApplicantName || "", LegalAddress: a.LegalAddress || "", PanNo: a.PanNo || a.CustomerPanNo || "",
    AadhaarNo: a.AadhaarNo || a.CustomerAadhaarNo || "", RevisionReason: "", LegalExecutiveId: a.LegalExecutiveId != null ? String(a.LegalExecutiveId) : "",
  });
  const inbox = () => nav.navigate("Approvals");
  const to = (key: string, label: string) => ({ label: `Go to ${label}`, run: () => jump.go(key) });

  // What the agreement waits on now, and the one action that moves it on.
  let next = ""; let action: { label: string; run: () => void } | null = null;
  if (cancelled) next = "Cancelled.";
  else if (gone) {
    next = `The booking is ${a.BookingStatus || "inactive"}: this agreement is locked. Cancel it to close it out.`;
    if (!registered && canWork) action = { label: "Cancel Agreement", run: () => open("cancel") };
  }
  else if (registered) next = `Registered at the Sub-Registrar${a.AfsRegistrationDate ? ` on ${fmtDate(a.AfsRegistrationDate)}` : ""}${a.AfsRegistrationNo ? ` (doc no. ${a.AfsRegistrationNo})` : ""}.`;
  else if (executed) {
    next = !regBlocked ? "Executed and Visit 1 registry is complete — record the Sub-Registrar registration number & date"
      : paid ? "Executed — complete the Sub-Registrar Visit 1 appointment in AFS Registry, then Mark Registered" : "Executed — confirm customer paid stamp duty & fees in AFS Payment, then complete AFS Registry";
    action = !regBlocked ? { label: "Mark Registered", run: openRegister } : paid ? to("afsRegistry", "Registry") : to("afsPayment", "Registration Fees");
  } else if (a.LegalExecutiveId == null) { next = "Assign the legal executive who prepares the paperwork (required before Senior Approval & Execution)"; action = to("legal", "Legal Work"); }
  else if (seniorStatus === "Pending") {
    const missing = !(mandatory.length > 0 && uploaded >= mandatory.length);
    next = missing ? "Mandatory agreement documents must be uploaded (100%) before Senior Approval can pass" : "Waiting for Admin Senior Approval in Approval Inbox › Agreements";
    action = missing ? to("documents", "Documents") : { label: "Open Approval Inbox", run: inbox };
  } else if (!senior) {
    next = seniorStatus === "Rejected" ? `Senior approval rejected${a.SeniorApprovalRemarks ? `: ${a.SeniorApprovalRemarks}` : ""} — revise details/documents and resubmit` : "Prepare the papers, then submit for senior approval";
    action = to("legal", "Legal Work");
  } else if (!sent) { next = "Senior-approved: share with the customer"; action = { label: "Send to Civilier Home", run: openSend }; }
  else if (recheck) { next = `The customer asked for a recheck${a.LastRecheckRemarks ? `: "${a.LastRecheckRemarks}"` : ""}`; action = { label: "Resend to Customer", run: openSend }; }
  else if (!custApproved) { next = `Sent to the customer on ${fmtDate(a.SentToCustomerAt)}: waiting for their review`; action = to("legal", "Legal Work"); }
  else if (!dated) {
    if (a.DateApprovalStatus === "Pending") { next = "Signing date matched by both sides — waiting for Admin Date Approval in Approval Inbox › Agreement Date"; action = { label: "Open Approval Inbox", run: inbox }; }
    else if (a.ProposedDateStatus === "PendingCustomerReview") { next = `We proposed ${fmtDate(a.ProposedDate)} — waiting for customer's response`; action = to("legal", "Legal Work"); }
    else if (a.ProposedDateStatus === "PendingCompanyReview") { next = `The customer proposed ${fmtDate(a.ProposedDate)} — accept it or propose another signing date`; action = { label: "Accept Date", run: acceptDate }; }
    else { next = "Customer approved the draft — propose the signing date (Welcome Call date pre-filled if captured)"; action = { label: "Propose Signing Date", run: () => openPropose(preferred) }; }
  } else if (pending.length) { next = `${pending.length} mandatory paper${pending.length > 1 ? "s" : ""} still to verify: ${pendingNames}`; action = to("documents", "Documents"); }
  else { next = "All 5 execution prerequisites passed — mark the agreement Executed"; action = { label: "Mark Executed", run: markExecuted }; }
  if (!canWork && action && !action.label.startsWith("Go to")) action = to("legal", "Legal Work");
  const guidance = registered ? "Agreement for Sale Registered (Visit 1 Complete)" : gone ? "Underlying Booking Cancelled / Inactive" : cancelled ? "Agreement Cancelled"
    : executed ? "Agreement Executed — Sub-Registrar Visit 1 Next" : seniorStatus === "Rejected" ? "Senior Approval Rejected — Revise & Resubmit"
    : recheck ? "Customer Requested a Recheck" : a.DateApprovalStatus === "Pending" ? "Signing Date Matched — Awaiting Admin Date Approval"
    : execBlocked == null && draft ? "Ready for Execution" : "Agreement Preparation in Progress";

  const sub = joinDot(a.ApplicantName, a.AgreementNo);
  const title = a.ApplicantName || a.BookingNo;
  const small = { fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary } as const;
  const bad = { ...small, color: b.danger };
  const check = (ok: boolean, label: string, note: string, go?: () => void) => (
    <View key={label} style={{ flexDirection: "row", gap: 8 }}>
      <Text style={{ ...small, flex: 1, color: ok ? b.success : b.warning }}>{ok ? "✓" : "○"} {label}: {note}</Text>
      {go ? <Text onPress={go} style={{ ...small, color: b.accent, fontFamily: fonts.heading.semibold }}>Open →</Text> : null}
    </View>
  );
  const typeChips = <Chips label="Document type" required options={DOC_TYPES} value={f.DocumentType ?? null} onChange={(v) => set("DocumentType", v)} labelOf={(v) => words(v)} />;
  const details: [string, ReactNode][] = [
    ["Booking", a.BookingNo], [a.IsParkingOnly ? "Project & parking" : "Project and unit", joinDot(a.ProjectName, a.UnitNo)], ["Legal name", a.LegalName || a.ApplicantName],
    ["PAN", a.PanNo || a.CustomerPanNo], ["Aadhaar", a.AadhaarNo || a.CustomerAadhaarNo], ["Signing date", dated ? fmtDate(a.AgreementDate) : null], ["Legal address", a.LegalAddress],
    [a.IsPlotSale ? "Total value (land, no GST)" : "Total value (incl. GST)", grand ? money(grand) : null],
  ];
  const parts: [string, unknown][] = [[a.IsPlotSale ? "Land" : "Unit", a.IsParkingOnly ? 0 : a.TotalValue], ["GST", a.IsParkingOnly ? 0 : a.UnitGstAmount], ["Parking", a.ParkingTotal], ["Extra", a.ExtraChargesTotal]];

  const events = [
    a.CreatedAt && { at: a.CreatedAt, title: "Agreement made", detail: a.CreatedByName ? `by ${a.CreatedByName}` : undefined },
    a.SeniorApprovedAt && { at: a.SeniorApprovedAt, title: `Senior approval: ${seniorStatus}`, detail: a.SeniorApprovalRemarks, tone: senior ? b.success : b.danger },
    sent && { at: a.SentToCustomerAt, title: "Sent to the customer on Civilier Home" },
    a.CustomerApprovedAt && { at: a.CustomerApprovedAt, title: "Customer approved", tone: b.success },
    recheck && { at: a.UpdatedAt, title: `Customer asked for a recheck${a.RecheckCount > 1 ? ` (${a.RecheckCount} times)` : ""}`, detail: a.LastRecheckRemarks, tone: b.danger },
    ...dates.map((h) => ({ at: h.CreatedAt, title: `${h.ProposedBy === "Customer" ? "Customer" : "We"} proposed ${fmtDate(h.ProposedDate)}`, detail: joinDot(h.Reason, h.CreatedByName && `by ${h.CreatedByName}`) })),
    ...revisions.map((r) => ({ at: r.CreatedAt, title: `Version ${r.VersionNo} superseded`, detail: joinDot(r.Reason, r.CreatedByName && `by ${r.CreatedByName}`) })),
    ...documents.filter((d) => d.UploadedAt).map((d) => ({ at: d.UploadedAt, title: `${d.Label || words(d.DocumentType)} uploaded`, detail: d.Status ? `now ${d.Status}` : undefined, tone: d.Status === "Verified" ? b.success : d.Status === "Rejected" ? b.danger : undefined })),
    a.AfsRegistrationDate && { at: a.AfsRegistrationDate, title: "Registered at the Sub-Registrar", detail: a.AfsRegistrationNo ? `Doc no. ${a.AfsRegistrationNo}` : undefined, tone: b.success },
  ].filter(Boolean) as { at: string; title: string; detail?: string; tone?: string }[];
  const trailSteps = (trail?.steps ?? []).filter((s) => s.actionAt || s.status !== "Pending");

  return (
    <ScrollView ref={jump.ref} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
      <Section title={`${a.AgreementNo ?? "Agreement"}${a.VersionNo > 1 ? ` v${a.VersionNo}` : ""}`}
        right={<Pill label={gone ? "Booking cancelled" : AGREEMENT_STATUS[a.Status] ?? a.Status} tone={gone || cancelled ? b.danger : registered ? b.success : b.warning} />}>
        <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{a.ApplicantName}</Text>
        <Text style={small}>{joinDot(a.BookingNo, a.ProjectName, a.UnitNo && (a.IsParkingOnly ? a.UnitNo : `Unit ${a.UnitNo}`), `Legal Exec: ${a.LegalExecutiveName || "Unassigned"}`)}</Text>
        <StepLine steps={steps} caption={caption} />
        <View style={{ marginTop: 10 }}>
          <Kv label={a.IsPlotSale ? "Land value" : "Agreement value"} value={`${grand ? money(grand) : "—"}\n${money(collected)} collected (${grand ? Math.round((collected / grand) * 100) : 0}%)`} />
          <Kv label="Mandatory papers" value={`${mandatory.length ? `${uploaded} / ${mandatory.length}` : "—"}\n${pending.length ? `${pending.length} awaiting verification` : mandatory.length ? "All mandatory verified" : "None requested"}`} />
          <Kv label="Signing date" value={`${dated ? fmtDate(a.AgreementDate) : a.ProposedDate ? fmtDate(a.ProposedDate) : "Not set"}\n${dated ? "Agreed & admin-approved" : a.ProposedDateStatus === "Matched" ? "Matched · awaiting Admin Approval" : a.ProposedDate ? "Proposed date (in negotiation)" : "Proposed after customer approval"}`} />
          <Kv label="Visit 1 Registration" value={`${a.AfsRegistrationNo || "—"}\n${a.AfsRegistrationNo ? `Registered ${fmtDate(a.AfsRegistrationDate)}` : `Registry: ${a.AfsRegistryStatus || "not started"}`}`} />
        </View>
      </Section>

      <Section title={guidance}>
        <Text style={{ ...small, fontSize: 13.5, lineHeight: 20, color: b.textPrimary, marginBottom: 8 }}>{next}</Text>
        {action ? <Key label={busy ? "Saving…" : action.label} onPress={action.run} /> : null}
      </Section>

      <View {...jump.at("details")}>
        <Section title="Agreement Details">
          {details.map(([l, v]) => <Kv key={l} label={l} value={v} />)}
          {grand ? <Text style={{ ...small, textAlign: "right" }}>{parts.filter(([, v]) => Number(v) > 0).map(([l, v]) => `${l} ${money(v)}`).join(" + ")}</Text> : null}
          <Kv label="Agreement registration no." value={a.AfsRegistrationNo} />
          <Kv label="Registered on" value={a.AfsRegistrationDate ? fmtDate(a.AfsRegistrationDate) : null} />
          <Kv label="Stamp duty paid" value={a.AfsStampDuty != null ? money(a.AfsStampDuty) : null} />
          <Kv label="Registration fee" value={a.AfsRegistrationFee != null ? money(a.AfsRegistrationFee) : null} />
          {detail.financialSummary && grand > 0 ? (
            <>
              <Kv label="Cleared" value={money(collected)} />
              <Kv label="On account" value={onAccount > 0 ? money(onAccount) : null} />
              <Kv label="Outstanding" value={grand - collected > 0 ? money(grand - collected) : "Fully collected"} strong />
            </>
          ) : null}
          <View style={{ gap: 8, marginTop: 8 }}>
            {canWork && draft && !gone ? <Key outline label="Edit Details" onPress={openEdit} /> : null}
            <Key outline label="Open Booking" onPress={() => nav.navigate("CrmBooking", { bookingId: Number(a.BookingId), title })} />
            {canWork && (draft || executed) ? <Key outline tone={b.danger} label="Cancel Agreement" onPress={() => open("cancel")} /> : null}
          </View>
          {revisions.length ? (
            <View style={{ marginTop: 12, gap: 6 }}>
              <Text style={{ ...small, fontFamily: fonts.heading.semibold }}>Earlier versions (before version {a.VersionNo})</Text>
              {revisions.map((r) => (
                <View key={r.Id}>
                  <Text style={{ ...small, color: b.textPrimary }}>{joinDot(`Version ${r.VersionNo}`, r.Reason || "No reason given", fmtDate(r.CreatedAt), r.CreatedByName)}</Text>
                  <Text style={small}>{joinDot(r.LegalName && `Name: ${r.LegalName}`, r.PanNo && `PAN: ${r.PanNo}`, r.AadhaarNo && `Aadhaar: ${r.AadhaarNo}`, r.AgreementDate && `Date: ${fmtDate(r.AgreementDate)}`)}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </Section>
      </View>

      <View {...jump.at("legal")}>
        <Section title="Legal Work and Approvals">
          <LegalExecutive id={a.LegalExecutiveId} name={a.LegalExecutiveName} canChange={canWork && !closed && !locked}
            text="Named legal executive responsible for drafting and execution (required before Senior Approval & Execution)."
            onAssign={async (k) => { await put("/assign-legal", { LegalExecutiveId: k }); reload(); }} />

          <StepItem n={1} title="Senior review" text="Requires a Legal Executive assigned + 100% of mandatory papers uploaded, then an Admin approves via Approval Inbox."
            mark={seniorStatus || "Not submitted"} done={senior} active={!senior && seniorStatus !== "Rejected"} stopped={seniorStatus === "Rejected"}>
            {!senior && !locked ? (
              <>
                {check(!!a.LegalExecutiveId, "Legal Exec", a.LegalExecutiveId ? "Assigned" : "Missing")}
                {check(mandatory.length > 0 && uploaded >= mandatory.length, "Mandatory papers", mandatory.length ? `${uploaded}/${mandatory.length} uploaded` : "None added yet",
                  mandatory.length > 0 && uploaded >= mandatory.length ? undefined : () => jump.go("documents"))}
              </>
            ) : null}
            {senior && a.SeniorApprovedAt ? <Text style={small}>{joinDot(`Approved ${fmtDate(a.SeniorApprovedAt)}`, a.SeniorApprovalRemarks)}</Text> : null}
            {seniorStatus === "Rejected" && a.SeniorApprovalRemarks ? <Text style={bad}>Rejection reason: {a.SeniorApprovalRemarks}</Text> : null}
            {!locked && seniorStatus === "Rejected" ? <Key label={busy ? "Submitting…" : "Submit"} onPress={() => void run(() => put("/submit"), "Submitted for approval")} /> : null}
            {!locked && seniorStatus === "Pending" ? <Key outline label="Open Approval Inbox" onPress={inbox} /> : null}
          </StepItem>

          <StepItem n={2} title="Shared with the customer" text="Share the senior-approved Agreement & documents to the customer on Civilier Home." mark={sent ? "Sent" : "Not sent"} done={sent && !recheck} active={senior && (!sent || recheck)}>
            {sent ? <Text style={small}>Sent {fmtDate(a.SentToCustomerAt)}</Text> : null}
            {recheck ? <Text style={bad}>Recheck requested{a.RecheckCount > 1 ? ` (${a.RecheckCount} times)` : ""}: {a.LastRecheckRemarks || "No remark given"}</Text> : null}
            {senior && (!sent || recheck) && !locked && canWork ? <Key label={recheck ? "Resend to Customer" : "Send to Civilier Home"} onPress={openSend} /> : null}
          </StepItem>

          <StepItem n={3} title="Customer review" text="Customer approves in Civilier Home (or staff records offline response via Proxy)." mark={recheck ? "Recheck requested" : a.CustomerApprovalStatus || "Pending"}
            done={custApproved} active={sent && !custApproved && !recheck} stopped={recheck}>
            {custApproved && a.CustomerApprovedAt ? <Text style={small}>Approved by the customer {fmtDate(a.CustomerApprovedAt)}</Text> : null}
            {sent && !custApproved && !recheck && !locked && canWork ? (
              <>
                <Key outline label="Record Approval (offline)" onPress={() => open("proxyApprove")} />
                <Key outline tone={b.danger} label="Record Recheck (offline)" onPress={() => open("proxyRecheck")} />
              </>
            ) : null}
          </StepItem>

          <StepItem n={4} title="Signing date & Admin Date Approval" text="Both sides match on a date, then Admin approves the final Agreement Date in Approval Inbox › Agreement Date."
            mark={dated ? fmtDate(a.AgreementDate) : a.ProposedDateStatus === "Matched" ? "Matched · Pending Admin" : a.ProposedDate ? `Proposed ${fmtDate(a.ProposedDate)}` : "Not set"} done={dated} active={custApproved && !dated}>
            {!dated && custApproved && !locked ? (
              a.DateApprovalStatus === "Pending" ? (
                <>
                  <Text style={small}>Date matched ({fmtDate(a.ProposedDate)}) — awaiting Admin Date Approval in Approval Inbox › Agreement Date</Text>
                  <Key outline label="Approval Inbox" onPress={inbox} />
                </>
              ) : a.ProposedDateStatus === "PendingCustomerReview" ? (
                <>
                  <Text style={small}>Waiting for the customer's answer on {fmtDate(a.ProposedDate)}</Text>
                  {canWork ? <Key outline label="Record Their Acceptance (offline)" onPress={() => open("proxyDate")} /> : null}
                </>
              ) : !canWork ? null : a.ProposedDateStatus === "PendingCompanyReview" ? (
                <>
                  <Key label={`Accept ${fmtDate(a.ProposedDate)}`} onPress={acceptDate} />
                  <Key outline label="Propose Another Date" onPress={() => openPropose(day(a.ProposedDate))} />
                </>
              ) : (
                <>
                  <Key label="Propose Signing Date" onPress={() => openPropose(preferred)} />
                  <DateField label="Customer gave a date another way?" value={theirDate} onChange={setTheirDate} />
                  <Key outline label="Record Their Date" off={!theirDate} onPress={() => open("proxyPropose")} />
                </>
              )
            ) : null}
            {dates.length ? (
              <View>
                <Text style={{ ...small, fontFamily: fonts.heading.semibold }}>Date history</Text>
                {dates.map((h) => <Text key={h.Id} style={small}>{h.ProposedBy === "Customer" ? "Customer" : "We"} proposed {fmtDate(h.ProposedDate)} · {fmtDate(h.CreatedAt)}{h.CreatedByName ? ` by ${h.CreatedByName}` : ""}</Text>)}
              </View>
            ) : null}
          </StepItem>

          <StepItem n={5} title="Execution & Sub-Registrar Visit 1" text="Verify all mandatory papers & mark Executed -> confirm AFS Fees -> complete Visit 1 AFS Registry -> mark Registered."
            mark={registered ? "Registered" : executed ? "Executed" : "Pending"} done={registered} active={dated && !registered}>
            {draft ? (
              <>
                {check(!!a.LegalExecutiveId, "Legal Executive", a.LegalExecutiveName || "Assign above")}
                {check(senior, "Senior Approval", seniorStatus || "Pending")}
                {check(custApproved, "Customer Approval", recheck ? "Recheck requested" : a.CustomerApprovalStatus || "Pending")}
                {check(mandatory.length > 0 && !pending.length, "Mandatory Verified", mandatory.length ? `${mandatory.length - pending.length}/${mandatory.length} verified` : "None", mandatory.length > 0 && !pending.length ? undefined : () => jump.go("documents"))}
                {check(dated, "Final Signing Date", dated ? fmtDate(a.AgreementDate) : a.DateApprovalStatus === "Pending" ? "Pending Admin" : "Not agreed")}
                {canWork ? <Key label="Mark Executed" off={!!execBlocked || busy} onPress={markExecuted} /> : null}
                {canWork && execBlocked ? <Text style={small}>{execBlocked}.</Text> : null}
              </>
            ) : null}
            {executed ? (
              <>
                {check(true, "1. Agreement Executed", `Signed on ${fmtDate(a.AgreementDate)}`)}
                {check(paid, "2. AFS Registration Fees", paid ? "Government fees confirmed" : "Confirm stamp duty & fees", paid ? undefined : () => jump.go("afsPayment"))}
                {check(a.AfsRegistryStatus === "Completed", "3. Sub-Registrar Visit 1", a.AfsRegistryStatus || "Not started", a.AfsRegistryStatus === "Completed" ? undefined : () => jump.go("afsRegistry"))}
                {canWork ? <Key label="Mark Registered" off={!!regBlocked} onPress={openRegister} /> : null}
                {canWork && regBlocked ? <Text style={small}>{regBlocked}.</Text> : null}
              </>
            ) : null}
            {registered && a.AfsRegistrationNo ? <Text style={small}>Registration no. {joinDot(a.AfsRegistrationNo, fmtDate(a.AfsRegistrationDate))}</Text> : null}
          </StepItem>
        </Section>
      </View>

      <View {...jump.at("documents")}>
        <Section title="Documents" right={<Text style={small}>{documents.length}</Text>}>
          <DocumentCentre documents={documents} hasFile={(d) => !!d.FilePath || !!d.HasFile} fileUrl={(d) => `${API}/documents/file/${d.Id}`} base={`${API}/${id}/documents`} onChanged={reload}
            attach={(d, file) => sendFiles(`${API}/${id}/documents/${d.Id}/attach`, "file", [file])}
            upload={{ withLabel: false, types: DOC_TYPES.map((t) => ({ value: t, label: words(t) })), run: (files, type) => sendFiles(`${API}/${id}/documents/upload`, "files", files, { DocumentType: type }) }}
            history={(d) => `${API}/documents/${d.Id}/audit`}
            canAttach={{ ok: (papersAdd || canWork) && !locked, reason: locked ? "The agreement is locked: papers can't change." : "Changing papers needs the documents right." }}
            canReview={{ ok: (papersCheck || canWork) && !locked, reason: locked ? "The agreement is locked: papers can't change." : "Reviewing papers needs the documents right." }}
            nextStep={(d) => d.Status !== "Requested" || d.FilePath || d.DocumentUrl ? undefined
              : d.UploadedByType === "Customer" ? `Waiting for the customer to upload it${d.RequestedAt ? ` (asked ${fmtDate(d.RequestedAt)})` : ""}.` : "Waiting for the legal executive to attach it."}
            tag={(d) => (d.UploadedByType === "Customer" ? "Customer" : undefined)}
            rowKeys={(d) => canWork && !locked && d.UploadedByType === "Customer" && d.Status === "Requested" && !d.FilePath ? <ForCustomer url={`${API}/${id}/documents/${d.Id}/proxy-attach`} onDone={reload} /> : null}
            header={(papersAdd || canWork) && !locked ? (
              <>
                <ActionKey half outline label="Request from Customer" onPress={() => open("requestDoc", { DocumentType: "IdentityProof", Label: "", IsMandatory: true })} />
                <ActionKey half outline label="Add with Details" onPress={() => open("addDoc", { DocumentType: "SaleAgreement", DocumentUrl: "", IssuedBy: "", Remarks: "" })} />
              </>
            ) : undefined}
            emptyRequired={<Muted>No mandatory paper asked for yet. Request one from the customer, or add it with its details.</Muted>} />
        </Section>
      </View>

      <AfsSections a={a} onChanged={reload} at={jump.at} />

      <Section title="History">
        <Timeline events={events} />
        <Text style={{ ...small, fontFamily: fonts.heading.semibold, marginTop: 12 }}>Approval trail</Text>
        {trailSteps.length ? trailSteps.map((s, i) => (
          <Kv key={i} label={String(s.label ?? "Approval")} value={[joinDot(s.status, s.approverName || s.approverEmail, s.actionAt && fmtDate(s.actionAt)), s.note].filter(Boolean).join("\n")} tone={s.status === "Rejected" ? b.danger : undefined} />
        )) : <Muted>No approval steps recorded yet.</Muted>}
      </Section>

      <Section title="Related">
        <LinkRow title="Payments" onPress={() => nav.navigate("CrmBooking", { bookingId: Number(a.BookingId), title, focus: "money" })} />
        <LinkRow title="NOC" onPress={() => nav.navigate("CrmNoc", { bookingId: Number(a.BookingId), title })} />
        <LinkRow title="Sale Deed" onPress={() => nav.navigate("CrmSaleDeed", { bookingId: Number(a.BookingId), title })} />
        <LinkRow title="Legal Milestones" onPress={() => nav.navigate("CrmLegalMilestone", { bookingId: Number(a.BookingId), title })} />
      </Section>

      {dlg === "cancel" ? <DialogBox title={`Cancel agreement ${a.AgreementNo}?`} danger closeLabel="Keep It" label="Cancel Agreement" busy={busy} busyLabel="Cancelling…" onClose={close} onOk={() => void run(() => put("/cancel"), "Agreement cancelled")} /> : null}
      {dlg === "edit" ? (
        <DialogBox title="Edit Agreement Details" note={sub} label="Save Details" busy={busy} onClose={close} onOk={() => {
          const wrong = badIds(f);
          if (wrong) { toast.error(wrong); return; }
          void run(() => put("", f), (d) => (d.versionBumped ? "Details updated: the earlier version is kept in the history" : "Details updated"));
        }}>
          <LegalFields f={f} set={set} />
          <TextField label="Reason for this change" value={f.RevisionReason} placeholder="e.g. Customer asked to correct the spelling" onChangeText={(v) => set("RevisionReason", v)} />
          <View style={{ marginBottom: 12 }}><Muted>Kept with the earlier version in the history.</Muted></View>
        </DialogBox>
      ) : null}
      {dlg === "send" || dlg === "propose" ? (
        <DialogBox title={dlg === "propose" ? "Propose Signing Date" : recheck ? "Resend to Customer" : "Send to Civilier Home"} busy={busy} label={dlg === "send" ? "Send" : "Propose Date"} disabled={dlg === "propose" && !f.date} onClose={close}
          note={`${sub}\n${dlg === "send" ? "The customer reviews the agreement and its papers in their portal, and approves it or asks for a recheck." : "This date goes to the customer to review. They can accept it, or propose another back."}`}
          onOk={() => void (dlg === "send" ? run(() => put("/send-to-customer", { proposedDate: f.date || null }), "Sent to the customer on Civilier Home")
            : run(() => put("/propose-date", { proposedDate: f.date }), "Proposed date sent to the customer"))}>
          <DateField label={dlg === "send" ? "Proposed signing date (optional)" : "Proposed signing date"} required={dlg === "propose"} value={f.date} onChange={(v) => set("date", v)} />
          {dlg === "send" || (preferred && f.date === preferred) ? <View style={{ marginBottom: 12 }}><Muted>{dlg === "send" ? "If the customer proposes the same date, it becomes the signing date." : "Filled from the welcome call."}</Muted></View> : null}
        </DialogBox>
      ) : null}
      {dlg === "register" ? (
        <DialogBox title="Mark Agreement Registered" note={`${sub} · the details from the Sub-Registrar's office`} busy={busy} label="Confirm Registration" onClose={close}
          onOk={() => !String(f.no).trim() ? toast.error("Agreement registration no. is required") : !f.date ? toast.error("Registration date is required") : void run(() => put("/mark-registered", { AfsRegistrationNo: String(f.no).trim(), AfsRegistrationDate: f.date, AfsStampDuty: f.stamp !== "" ? f.stamp : undefined, AfsRegistrationFee: f.fee !== "" ? f.fee : undefined }),
            "Agreement marked Registered").then((d) => { if (d) toast.info("Registered: the NOC can be requested now.", { label: "Go to NOC", onPress: () => nav.navigate("CrmRegister", { register: "noc" }) }); })}>
          <TextField label="Agreement registration no." required value={f.no} placeholder="e.g. SRO/WB/2026/001234" onChangeText={(v) => set("no", v)} />
          <View style={{ marginTop: -6, marginBottom: 8 }}><Muted>The document no. the Sub-Registrar issued.</Muted></View>
          <DateField label="Registration date" required value={f.date} onChange={(v) => set("date", v)} />
          <NumberField label="Stamp duty (₹)" value={f.stamp} disabled={feesLocked} onChangeText={(v) => set("stamp", v)} />
          <NumberField label="Registration fee (₹)" value={f.fee} disabled={feesLocked} onChangeText={(v) => set("fee", v)} />
          <Key outline label={feesLocked ? "Edit Amounts" : "Lock Amounts"} onPress={() => setFeesLocked((l) => !l)} />
          <View style={{ marginVertical: 10 }}><Muted>{feesLocked ? "Filled from the confirmed registration fees: check them against the Sub-Registrar's receipt." : "The stamp duty paid here is credited against the Sale Deed's stamp duty."}</Muted></View>
        </DialogBox>
      ) : null}
      {dlg === "addDoc" ? (
        <DialogBox title="Add Document" note={sub} closeLabel="Close" onClose={close}>
          {typeChips}
          <TextField label="Issued by" value={f.IssuedBy} placeholder="e.g. Legal team, bank, Registrar's office" onChangeText={(v) => set("IssuedBy", v)} />
          <RemarksField label="Remarks" value={f.Remarks} onChangeText={(v) => set("Remarks", v)} />
          <Key label={busy ? "Uploading…" : "Upload File(s)"} onPress={async () => {
            const files = await pickAssets(true);
            if (files.length) void run(() => sendFiles(`${API}/${id}/documents/upload`, "files", files, { DocumentType: f.DocumentType, IssuedBy: f.IssuedBy, Remarks: f.Remarks }), (d) => `${d.count ?? files.length} file(s) uploaded`);
          }} />
          <View style={{ marginVertical: 10 }}><Muted>PDF, images, Word or Excel: up to 10 files, 25 MB each.</Muted></View>
          <TextField label="Or a link" value={f.DocumentUrl} placeholder="https://…" autoCapitalize="none" onChangeText={(v) => set("DocumentUrl", v)} />
          <View style={{ marginBottom: 12 }}><Key outline label="Add Link" off={busy} onPress={() => !String(f.DocumentUrl ?? "").trim() ? toast.error("Enter a link, or upload a file instead.") : void run(() => crmSend(`${API}/${id}/documents`, "POST", f), "Document added")} /></View>
        </DialogBox>
      ) : null}
      {dlg === "requestDoc" ? (
        <DialogBox title="Request Document from Customer" note={sub} label="Request" busy={busy} busyLabel="Requesting…" onClose={close}
          onOk={() => void run(() => crmSend(`${API}/${id}/documents/request`, "POST", f), "Requested: the customer sees it in their portal")}>
          {typeChips}
          <TextField label="Label the customer sees" value={f.Label} placeholder="e.g. Latest bank statement" onChangeText={(v) => set("Label", v)} />
          <Chips label="Needed before the customer can approve the agreement" options={["yes", "no"] as const} value={f.IsMandatory ? "yes" : "no"} onChange={(v) => set("IsMandatory", v === "yes")} labelOf={(v) => (v === "yes" ? "Yes" : "No")} />
        </DialogBox>
      ) : null}
      {dlg === "proxyApprove" ? <ProxyDialog title="Record Customer Approval" description="The customer reviewed and approved the agreement without using the portal." confirmLabel="Record Approval" busy={busy} onClose={close} onConfirm={proxy("proxy-customer-approve", "Customer approval recorded")} /> : null}
      {dlg === "proxyRecheck" ? <ProxyDialog title="Record Customer Recheck" description="The customer flagged an issue or asked for changes without using the portal." confirmLabel="Record Recheck" busy={busy} onClose={close} onConfirm={proxy("proxy-customer-recheck", "Customer recheck recorded")} /> : null}
      {dlg === "proxyPropose" ? <ProxyDialog title="Record Customer's Proposed Date" description={`The customer proposed ${fmtDate(theirDate)} as the signing date without using the portal.`} confirmLabel="Record Date" busy={busy} onClose={close} onConfirm={proxy("proxy-propose-date", "Customer's proposed date recorded", { ProposedDate: theirDate })} /> : null}
      {dlg === "proxyDate" ? <ProxyDialog title="Record Customer's Date Acceptance" description="The customer agreed to the proposed signing date without using the portal." confirmLabel="Record Acceptance" busy={busy} onClose={close} onConfirm={proxy("proxy-date-accept", "Customer's acceptance recorded")} /> : null}
    </ScrollView>
  );
}

/** Uploads a requested paper for the customer when they sent it another way. */
function ForCustomer({ url, onDone }: { url: string; onDone: () => void }) {
  const [file, setFile] = useState<Awaited<ReturnType<typeof pickAssets>>[number] | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <ActionKey half outline label="For customer" onPress={async () => { const [x] = await pickAssets(false); if (x) setFile(x); }} />
      {file ? (
        <ProxyDialog title="Upload on the customer's behalf" description={`${file.name}: record how the customer sent this paper.`} confirmLabel="Submit Paper" busy={busy} onClose={() => setFile(null)}
          onConfirm={async (m, r) => {
            setBusy(true);
            try { await sendFiles(url, "file", [file], { ProxyMethod: m, ProxyRemarks: r }); toast.success("Paper submitted on the customer's behalf"); setFile(null); onDone(); }
            catch (e) { toast.error((e as Error).message); }
            finally { setBusy(false); }
          }} />
      ) : null}
    </>
  );
}

export default function CrmAgreementScreen() {
  const b = useBrand();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmAgreement">>();
  const { canAccessPage, canDoAction } = useAuth();
  const sees = canAccessPage("crm-agreements");
  const [id, setId] = useState<number | null>(params?.agreementId ?? null);
  const bookingId = params?.bookingId;
  const q = useQuery<Detail | null>({ queryKey: ["crm-agreement-detail", id ?? "booking", id ?? bookingId], enabled: sees && (id != null || bookingId != null),
    queryFn: () => crmGet<Detail | null>(id != null ? `${API}/${id}` : `${API}/booking/${bookingId}`) });
  const reload = () => { void q.refetch(); ["crm", "crm-agreements", "crm-agreement-eligible-bookings", "crm-booking", "crm-booking-life", "crm-legal-milestones", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); };
  const page = (children: ReactNode) => <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">{children}</ScrollView>;
  if (!sees) return page(<Empty text="You don't have a right on Agreements." />);
  if (q.isLoading) return page(<ActivityIndicator color={b.accent} />);
  if (q.error) return page(<Text style={{ color: b.danger, fontFamily: fonts.body.medium }}>{(q.error as Error).message}</Text>);
  if (q.data?.agreement) return <AgreementRecord key={q.data.agreement.Id} detail={q.data} reload={reload} />;
  if (!canDoAction("crm-agreements", "create")) return page(<Empty text="No agreement for this booking yet." />);
  return page(<NewAgreement bookingId={bookingId} onCreated={(n) => { setId(n); void qc.invalidateQueries({ queryKey: ["crm-agreement-eligible-bookings"] }); void qc.invalidateQueries({ queryKey: ["crm"] }); }} />);
}
