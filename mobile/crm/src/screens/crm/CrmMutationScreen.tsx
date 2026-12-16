// One property mutation, the web's record (src/pages/CRM/CrmMutation.tsx): the khata transfer once the sale deed is
// registered, with its application, documents, sale deed and history together and the one next action. Opened without a
// booking, or for a booking that has none, it is the web's Start Mutation dialog. The server decides every rule.
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { NumberField, RemarksField, TextField } from "@/components/form/Form";
import { DateField } from "@/components/form/DateField";
import { OptionPickerModal, PickerRow } from "@/components/OptionPicker";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { DialogBox, DocumentCentre, KeyLine as Key, StepLine, Timeline, pickAssets, sendFiles, todayKey, useCanAct, useRun, type StepState } from "./CrmForms";
import { MUTATION_STATUS, mutationNext } from "./crmRegisters";
import { Empty, Kv, Muted, Pill, Section, fmtDate, joinDot, money } from "./ui";

const API = "/api/crm/mutation";
const isSynced = (d: Row) => !!d.Remarks?.startsWith("Synced automatically");
/** Days the application has been with the authority (still open), or took (approved). */
const daysOpen = (m: Row): number | null => {
  if (!m.ApplicationDate) return null;
  const end = m.Status === "Approved" && m.ApprovedDate ? new Date(m.ApprovedDate) : new Date();
  return Math.max(0, Math.floor((end.getTime() - new Date(m.ApplicationDate).getTime()) / 86_400_000));
};

/** The web's Start Mutation dialog, as a page. */
function StartMutation({ bookingId, onStarted }: { bookingId?: number; onStarted: (bookingId: number) => void }) {
  const elig = useQuery({ queryKey: ["crm-mutation-eligible-bookings"], queryFn: () => crmGet<Row[]>(`${API}/eligible-bookings`).then((d) => (Array.isArray(d) ? d : [])) });
  const list = elig.data ?? [];
  const [f, setF] = useState<Row>({ BookingId: "", ApplicationNo: "", ApplicationDate: todayKey(), Authority: "", OldKhataNo: "", MutationFee: "" });
  const [open, setOpen] = useState(false);
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  useEffect(() => { if (bookingId && !f.BookingId && list.some((x) => Number(x.Id) === bookingId)) set("BookingId", String(bookingId)); }, [elig.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, run } = useRun(() => onStarted(Number(f.BookingId)));
  const name = (x: Row) => joinDot(x.BookingNo, x.ApplicantName);
  const bk = list.find((x) => String(x.Id) === f.BookingId);
  return (
    <Section title="Start Mutation">
      <Muted>Record the application filed with the municipal authority for the khata transfer.</Muted>
      <View style={{ height: 12 }} />
      <PickerRow label="Booking" required value={bk ? name(bk) : ""} placeholder={elig.isLoading ? "Loading…" : "Select booking"} onPress={() => setOpen(true)} />
      <View style={{ marginBottom: 12 }}><Muted>{list.length || elig.isLoading ? "Only bookings whose sale deed registry is complete, and with no mutation yet, are listed." : "No booking is eligible yet: the sale deed registry must be completed first."}</Muted></View>
      <TextField label="Application no." value={f.ApplicationNo} placeholder="As given by the authority" onChangeText={(v) => set("ApplicationNo", v)} />
      <DateField label="Application date" value={f.ApplicationDate} max={todayKey()} onChange={(v) => set("ApplicationDate", v)} />
      <TextField label="Authority" value={f.Authority} placeholder="e.g. Municipal Corporation" onChangeText={(v) => set("Authority", v)} />
      <TextField label="Old khata no." value={f.OldKhataNo} onChangeText={(v) => set("OldKhataNo", v)} />
      <NumberField label="Mutation fee" value={f.MutationFee} onChangeText={(v) => set("MutationFee", v)} />
      <Key label={busy ? "Starting…" : "Start Mutation"} off={!f.BookingId} onPress={() => void run(() => crmSend(API, "POST", { ...f, BookingId: parseInt(f.BookingId) }), (d) => `${d.MutationNo} started`)} />
      <OptionPickerModal visible={open} title="Booking" searchable searchPlaceholder="Search booking or customer…" loading={elig.isLoading} options={list.map((x) => ({ key: String(x.Id), label: name(x) }))}
        selectedKey={f.BookingId} onSelect={(k) => { set("BookingId", k); setOpen(false); }} onClose={() => setOpen(false)} />
    </Section>
  );
}

function MutationRecord({ data, reload }: { data: { mutation: Row; documents?: Row[]; history?: Row[] }; reload: () => void }) {
  const b = useBrand();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { canDoAction } = useAuth();
  const canEdit = canDoAction("crm-mutation", "edit");
  const canApprove = useCanAct("crm-mutation-approve") && canEdit;
  const m = data.mutation, documents = data.documents ?? [], history = data.history ?? [], url = `${API}/${m.Id}`;
  const [dlg, setDlg] = useState<null | "query" | "approve">(null);
  const [f, setF] = useState<Row>({});
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  const open = (d: "query" | "approve", form: Row) => { setF(form); setDlg(d); };
  const close = () => setDlg(null);
  const { busy, run } = useRun(() => { close(); reload(); });

  const required = documents.filter((d) => d.IsMandatory), verified = required.filter((d) => d.Status === "Verified").length;
  const ready = required.length > 0 && verified === required.length, locked = m.Status === "Approved", query = m.Status === "QueryRaised";
  const canDocs = canEdit && !locked, days = daysOpen(m);
  const steps: StepState[] = ["done", "done", query ? "stopped" : ready || locked ? "done" : "active", locked ? "done" : ready && !query ? "active" : "off"];
  const caption = locked ? "New khata issued" : query ? "Query raised" : ready ? "New khata issued: waiting" : "Step 3 of 4: Documents verified";
  const requestForm = () => void run(() => crmSend(`${url}/documents/request`, "POST", { DocumentType: "MutationApplicationForm", Label: "Mutation Application Form", IsMandatory: true }), "Application form requested");
  const upload = (files: Awaited<ReturnType<typeof pickAssets>>, type: string, label?: string) => sendFiles(`${url}/documents/upload`, "files", files, { DocumentType: type, Label: label });

  // The one action that moves it on, when there is one this user may take.
  const action = locked ? null
    : !required.length ? (canDocs ? { label: "Request Application Form", run: requestForm } : null)
    : query ? (ready && canEdit ? { label: "Resubmit to Authority", run: () => void run(() => crmSend(`${url}/resubmit`, "PUT"), "Resubmitted to the authority") } : null)
    : ready && canApprove ? { label: "Approve Mutation", run: () => open("approve", { NewKhataNo: "", ApprovedNo: "", ApprovedDate: todayKey() }) } : null;
  const waitingOnApprover = m.Status === "Applied" && ready && !canApprove && canEdit;
  const papers = { ok: canDocs, reason: "" };
  const sub = joinDot(m.ApplicantName, m.MutationNo);

  return (
    <>
      <Section title={m.MutationNo} right={<Pill label={MUTATION_STATUS[m.Status] ?? m.Status} tone={locked ? b.success : query ? b.danger : b.warning} />}>
        <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{m.ApplicantName}</Text>
        <Muted>{joinDot(m.ProjectName, m.UnitNo && `Unit ${m.UnitNo}`, m.BookingNo, m.Mobile)}</Muted>
        <StepLine steps={steps} caption={caption} />
        <View style={{ marginTop: 10 }}>
          <Kv label={locked ? "Taken by the authority" : `With ${m.Authority || "the authority"}${m.ApplicationDate ? ` since ${fmtDate(m.ApplicationDate)}` : ""}`} value={days != null ? `${days} day${days === 1 ? "" : "s"}` : "—"} strong />
          <Kv label="Documents" value={`${verified} of ${required.length}\nMandatory verified`} />
          <Kv label="Khata" value={`${m.NewKhataNo || m.OldKhataNo || "—"}\n${m.NewKhataNo ? `New, was ${m.OldKhataNo || "not recorded"}` : "Old khata, new pending"}`} />
          <Kv label="Mutation fee" value={`${m.MutationFee ? money(m.MutationFee) : "—"}\nPaid to the authority`} />
          <Kv label="Applied on" value={`${fmtDate(m.ApplicationDate)}\n${m.ApplicationNo ? `Application ${m.ApplicationNo}` : "Application no. not recorded"}`} />
        </View>
        <View style={{ marginTop: 8 }}><Key outline label="Open Booking" onPress={() => nav.navigate("CrmBooking", { bookingId: Number(m.BookingId), title: m.ApplicantName || m.BookingNo })} /></View>
      </Section>

      <Section title={locked ? "Finished" : "Next"}>
        <Text style={{ fontSize: 13.5, lineHeight: 20, fontFamily: fonts.body.regular, color: b.textPrimary, marginBottom: 8 }}>
          {waitingOnApprover ? "Documents verified: waiting for the Legal head or an admin to approve" : mutationNext({ ...m, DocsRequired: required.length, DocsVerified: verified })}
        </Text>
        {action ? <Key label={busy ? "Saving…" : action.label} onPress={action.run} /> : null}
      </Section>

      <Section title="Application">
        {([["Application no.", m.ApplicationNo], ["Applied on", m.ApplicationDate && fmtDate(m.ApplicationDate)], ["Authority", m.Authority], ["Mutation fee", m.MutationFee && money(m.MutationFee)], ["Old khata no.", m.OldKhataNo],
          ["New khata no.", m.NewKhataNo], ["Authority's mutation no.", m.ApprovedNo], ["Approved on", m.ApprovedDate && fmtDate(m.ApprovedDate)]] as [string, unknown][]).map(([l, v]) => <Kv key={l} label={l} value={v ? String(v) : null} />)}
        <Kv label="Last query from the authority" value={m.QueryRemarks} tone={query ? b.danger : undefined} />
        {m.Status === "Applied" && canEdit ? <View style={{ marginTop: 8 }}><Key outline tone={b.danger} label="Raise Query" onPress={() => open("query", { remarks: "" })} /></View> : null}
      </Section>

      <Section title="Documents" right={<Muted>{`${verified} of ${required.length} mandatory verified`}</Muted>}>
        <DocumentCentre documents={documents} hasFile={(d) => !!d.HasFile} fileUrl={(d) => `${API}/documents/file/${d.Id}`} base={`${url}/documents`} onChanged={reload}
          attach={(d, file) => upload([file], d.DocumentType, d.Label)} upload={{ types: [{ value: "IdentityProof", label: "Identity proof" }, { value: "Other", label: "Other" }], run: upload }}
          canAttach={{ ...papers, reason: locked ? "Approved: the papers are closed." : "Changing papers needs the edit right." }}
          canReview={{ ...papers, reason: locked ? "Approved: the papers are closed." : "Reviewing papers needs the edit right." }}
          nextStep={(d) => (isSynced(d) ? "Pulled from the Registry's own verified copy, nothing to do here." : undefined)} tag={(d) => (isSynced(d) ? "Synced from registry" : undefined)}
          emptyRequired={<Muted>No mandatory document requested yet. Approval waits until one is requested and verified.</Muted>} />
      </Section>

      <Section title="Property and Sale Deed">
        {([["Buyer", m.ApplicantName], ["Mobile", m.Mobile], ["Booking", m.BookingNo], ["Project and unit", joinDot(m.ProjectName, m.UnitNo)], ["Sale deed no.", m.DeedNo], ["Registration no.", m.RegistrationNo || m.RegNo],
          ["Sub-registrar office", m.SubRegistrarOffice]] as [string, string | null][]).map(([l, v]) => <Kv key={l} label={l} value={v} />)}
      </Section>

      <Section title="History">
        {history.length ? <Timeline events={history.map((l) => ({ at: l.CreatedAt, title: l.Action, detail: [`By ${joinDot(l.ActorName || "System", l.ActorType)}`, l.Remarks].filter(Boolean).join("\n") }))} /> : <Muted>No history recorded yet.</Muted>}
      </Section>

      {dlg === "query" ? (
        <DialogBox title="Raise Query" note={sub} danger label="Record Query" busy={busy} disabled={!String(f.remarks).trim()} onClose={close}
          onOk={() => void run(() => crmSend(`${url}/query`, "PUT", { Remarks: String(f.remarks).trim() }), "Query recorded: the documents are reset for correction")}>
          <RemarksField label="What did the authority flag?" required value={f.remarks} onChangeText={(v) => set("remarks", v)} />
          <View style={{ marginBottom: 12 }}><Muted>The mandatory documents are reset, so staff correct and reattach them before resubmitting.</Muted></View>
        </DialogBox>
      ) : null}
      {dlg === "approve" ? (
        <DialogBox title="Approve Mutation" note={`${sub} · the authority has issued the new khata`} label="Approve Mutation" busy={busy} disabled={!String(f.NewKhataNo).trim()} onClose={close}
          onOk={() => void run(() => crmSend(`${url}/approve`, "PUT", f), "Mutation approved: municipal records updated")}>
          <TextField label="New khata no." required value={f.NewKhataNo} placeholder="As issued by the authority" onChangeText={(v) => set("NewKhataNo", v)} />
          <TextField label="Authority's mutation no." value={f.ApprovedNo} onChangeText={(v) => set("ApprovedNo", v)} />
          <DateField label="Approved on" value={f.ApprovedDate} max={todayKey()} onChange={(v) => set("ApprovedDate", v)} />
        </DialogBox>
      ) : null}
    </>
  );
}

export default function CrmMutationScreen() {
  const b = useBrand();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmMutation">>();
  const { canDoAction } = useAuth();
  const [bookingId, setBookingId] = useState<number | undefined>(params?.bookingId);
  const q = useQuery({ queryKey: ["crm-mutation-detail", bookingId], enabled: bookingId != null, queryFn: async () => {
    const row = await crmGet<Row | null>(`${API}/booking/${bookingId}`);
    return row?.Id ? crmGet<{ mutation: Row; documents?: Row[]; history?: Row[] }>(`${API}/${row.Id}`) : null;
  } });
  const reload = () => ["crm", "crm-mutation-detail", "crm-mutation-eligible-bookings", "crm-booking", "crm-booking-life", "crm-legal-milestones"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  let body: ReactNode;
  if (q.isLoading) body = <ActivityIndicator color={b.accent} />;
  else if (q.error) body = <Text style={{ color: b.danger, fontFamily: fonts.body.medium }}>{(q.error as Error).message}</Text>;
  else if (q.data?.mutation) body = <MutationRecord key={q.data.mutation.Id} data={q.data} reload={reload} />;
  else if (canDoAction("crm-mutation", "create")) body = <StartMutation bookingId={bookingId} onStarted={(id) => { setBookingId(id); reload(); }} />;
  else body = <Empty text="No mutation for this booking yet." />;
  return <ScrollView style={{ flex: 1, backgroundColor: b.surface }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">{body}</ScrollView>;
}
