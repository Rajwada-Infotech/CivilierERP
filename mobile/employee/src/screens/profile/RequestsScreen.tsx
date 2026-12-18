// Requests & documents: my appointment letter (save / share as PDF), expense claims with a bill photo, profile change
// (phone / address / bank / nominee) and resignation. HR decides on the web; the answer comes as a notification.
import { useState } from "react";
import { Image, Pressable, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Print from "expo-print";
import * as Sharing from "expo-sharing";
import { Camera, FileText, LogOut, Receipt, UserRoundPen } from "lucide-react-native";
import { api, type ClaimsState, type ResignationState } from "@/api/employeeApi";
import { Screen } from "@/components/Screen";
import { Body, Field, Input, Key, Label, Panel } from "@/components/sheet/Sheet";
import { BottomSheet, dialog } from "@/components/ui/Kit";
import { Chip } from "@/components/Chip";
import { DateField } from "@/components/DateField";
import { CameraCapture } from "@/components/CameraCapture";
import { sheet as S } from "@/theme/colors";
import { fmtDate } from "@/utils/format";

const istDay = (n = 0) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const inr = (n?: number | null) => (n == null ? "—" : `₹${Number(n).toLocaleString("en-IN")}`);
const Row = ({ children }: { children: React.ReactNode }) => (
  <View style={{ borderTopWidth: 1, borderTopColor: S.ruleSoft, paddingTop: 8, gap: 2 }}>{children}</View>
);

function PhotoField({ label, value, onChange }: { label: string; value: string | null; onChange: (v: string) => void }) {
  const [cam, setCam] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Label>{label}</Label>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Key label={value ? "Retake photo" : "Take photo"} icon={<Camera size={15} color={S.ink} />} onPress={() => setCam(true)} />
        {value && <Image source={{ uri: value }} style={{ width: 56, height: 56, borderRadius: 8 }} />}
      </View>
      <CameraCapture open={cam} title={label} hint="Fit the whole page in the frame" facing="back" width={1200}
        onClose={() => setCam(false)} onPhoto={(d) => { setCam(false); onChange(d); }} />
    </View>
  );
}

function Documents() {
  const q = useQuery({ queryKey: ["documents"], queryFn: api.documents, retry: false });
  const open = useMutation({
    mutationFn: async () => {
      const l = await api.appointmentLetter();
      const { uri } = await Print.printToFileAsync({ html: l.html });
      await Sharing.shareAsync(uri, { mimeType: "application/pdf", dialogTitle: "Appointment letter" });
    },
    onError: (e: Error) => dialog.show("Couldn't open", e.message),
  });
  const docs = q.data?.documents ?? [];
  return (
    <Panel title="My documents" icon={<FileText size={14} color={S.ink} />}>
      {!docs.length ? <Body size={12.5} color={S.graphite}>Your appointment letter appears here once HR issues it. Payslips are under Salary.</Body>
        : docs.map((d) => (
          <Row key={d.key}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flex: 1 }}><Body weight="semibold">{d.title}</Body><Body size={11.5} color={S.graphite}>{d.number} · {fmtDate(d.date)}</Body></View>
              <Key label={open.isPending ? "Opening…" : "Save / share"} onPress={() => open.mutate()} disabled={open.isPending} />
            </View>
          </Row>
        ))}
    </Panel>
  );
}

function Claims() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["claims"], queryFn: api.claims, retry: false });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ date: istDay(), category: "", amount: "", description: "" });
  const [receipt, setReceipt] = useState<string | null>(null);
  const done = (r: ClaimsState) => qc.setQueryData(["claims"], r);
  const send = useMutation({
    mutationFn: () => api.sendClaim({ date: f.date, category: f.category, amount: Number(f.amount), description: f.description.trim(), receipt: receipt! }),
    onSuccess: (r) => { done(r); setOpen(false); setF({ date: istDay(), category: "", amount: "", description: "" }); setReceipt(null); dialog.show("Sent", "Your claim is with HR."); },
    onError: (e: Error) => dialog.show("Couldn't send", e.message),
  });
  const withdraw = useMutation({ mutationFn: api.withdrawClaim, onSuccess: done, onError: (e: Error) => dialog.show("Couldn't withdraw", e.message) });
  if (q.data && !q.data.enabled) return null;
  const ok = !!f.category && Number(f.amount) > 0 && f.description.trim().length >= 5 && !!receipt && f.date <= istDay();
  return (
    <Panel title="Expense claims" icon={<Receipt size={14} color={S.ink} />}>
      <Body size={12.5} color={S.ink2}>Claim money you spent for work, with a photo of the bill.</Body>
      <Key label="New claim" onPress={() => setOpen(true)} />
      {(q.data?.claims ?? []).slice(0, 10).map((c) => (
        <Row key={c.claimId}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Body weight="semibold">{c.category} · {inr(c.approvedAmount ?? c.amount)}</Body><Chip text={c.status} />
          </View>
          <Body size={11.5} color={S.graphite}>{c.claimNo} · {fmtDate(c.expenseDate)} · {c.description}</Body>
          {!!c.decisionNote && <Body size={11.5} color={S.graphite}>HR: {c.decisionNote}</Body>}
          {!!c.paidRef && <Body size={11.5} color={S.graphite}>Paid · {c.paidRef}</Body>}
          {c.status === "Pending" && <Pressable onPress={() => withdraw.mutate(c.claimId)}><Body size={12} color={S.red}>Withdraw</Body></Pressable>}
        </Row>
      ))}
      <BottomSheet open={open} onClose={() => setOpen(false)}>
        <Body size={16} weight="semibold">New expense claim</Body>
        <DateField label="Date of expense" value={f.date} onChange={(v) => setF({ ...f, date: v })} />
        <Label>Category</Label>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {(q.data?.categories ?? []).map((c) => (
            <Pressable key={c} onPress={() => setF({ ...f, category: c })} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, backgroundColor: f.category === c ? S.accent : S.surface }}>
              <Body size={12.5} weight="medium" color={f.category === c ? S.onAccent : S.ink}>{c}</Body>
            </Pressable>
          ))}
        </View>
        <Field label="Amount (₹)" required><Input value={f.amount} onChangeText={(v) => setF({ ...f, amount: v.replace(/[^0-9.]/g, "") })} keyboardType="decimal-pad" placeholder="0" /></Field>
        <Field label="What for" required><Input value={f.description} onChangeText={(v) => setF({ ...f, description: v })} placeholder="e.g. Auto fare to the site and back" multiline maxLength={500} /></Field>
        <PhotoField label="Bill photo" value={receipt} onChange={setReceipt} />
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Key label="Cancel" onPress={() => setOpen(false)} style={{ flex: 1 }} />
          <Key tone="ink" label={send.isPending ? "Sending…" : "Send to HR"} disabled={!ok || send.isPending} onPress={() => send.mutate()} style={{ flex: 2 }} />
        </View>
      </BottomSheet>
    </Panel>
  );
}

function ProfileChange() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["profile-change"], queryFn: api.profileChange, retry: false });
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [proof, setProof] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => api.sendProfileChange({ changes: Object.fromEntries(Object.entries(vals).filter(([, v]) => v.trim())), reason: "", proof }),
    onSuccess: (r) => { qc.setQueryData(["profile-change"], r); setOpen(false); setVals({}); setProof(null); dialog.show("Sent", "HR will update your details once approved."); },
    onError: (e: Error) => dialog.show("Couldn't send", e.message),
  });
  const d = q.data;
  if (!d?.enabled) return null;
  const waiting = d.requests.some((r) => r.status === "Pending");
  const bank = ["BankName", "BankAccountNumber", "BankIFSC"].some((k) => vals[k]?.trim());
  return (
    <Panel title="Change my details" icon={<UserRoundPen size={14} color={S.ink} />}>
      <Body size={12.5} color={S.ink2}>Phone, address, emergency contact, bank or nominee changed? HR updates your record once approved.</Body>
      {waiting ? <Body size={12.5}>A change is waiting for HR.</Body> : <Key label="Request a change" onPress={() => setOpen(true)} />}
      {d.requests.slice(0, 3).map((r) => (
        <Row key={r.requestId}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Body style={{ flex: 1 }}>{r.changes.map((c) => c.label).join(", ")}</Body><Chip text={r.status} />
          </View>
          {!!r.decisionNote && <Body size={11.5} color={S.graphite}>HR: {r.decisionNote}</Body>}
        </Row>
      ))}
      <BottomSheet open={open} onClose={() => setOpen(false)}>
        <Body size={16} weight="semibold">Change my details</Body>
        <Body size={12} color={S.graphite}>Fill only what changes.</Body>
        {d.fields.map((x) => (
          <Field key={x.field} label={x.label}>
            <Input value={vals[x.field] ?? ""} onChangeText={(v) => setVals({ ...vals, [x.field]: v })} placeholder={d.current[x.field] ? `Now: ${d.current[x.field]}` : "Not set"}
              keyboardType={/Mobile|Phone|Contact|AccountNumber/.test(x.field) ? "phone-pad" : "default"} autoCapitalize={x.field === "BankIFSC" ? "characters" : "sentences"} />
          </Field>
        ))}
        {bank && <PhotoField label="Cancelled cheque / passbook photo" value={proof} onChange={setProof} />}
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Key label="Cancel" onPress={() => setOpen(false)} style={{ flex: 1 }} />
          <Key tone="ink" label={send.isPending ? "Sending…" : "Send to HR"} disabled={send.isPending || !Object.values(vals).some((v) => v.trim()) || (bank && !proof)}
            onPress={() => send.mutate()} style={{ flex: 2 }} />
        </View>
      </BottomSheet>
    </Panel>
  );
}

function Resignation() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["resignation"], queryFn: api.resignation, retry: false });
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [lastDay, setLastDay] = useState(istDay(30));
  const done = (r: ResignationState) => qc.setQueryData(["resignation"], r);
  const send = useMutation({ mutationFn: () => api.sendResignation({ reason: reason.trim(), lastDay }), onSuccess: (r) => { done(r); setOpen(false); }, onError: (e: Error) => dialog.show("Couldn't send", e.message) });
  const withdraw = useMutation({ mutationFn: api.withdrawResignation, onSuccess: done, onError: (e: Error) => dialog.show("Couldn't withdraw", e.message) });
  if (!q.data?.enabled) return null;
  const cur = q.data.current;
  const notice = q.data.noticeDays ?? 30;
  return (
    <Panel title="Resignation" icon={<LogOut size={14} color={S.ink} />}>
      {cur ? (
        <View style={{ gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Chip text={cur.status} /><Body size={12.5}>Sent {fmtDate(cur.submittedAt)}</Body></View>
          <Body size={12.5}>Last day asked: {fmtDate(cur.requestedLastDay)}</Body>
          {cur.status === "Accepted" && <Body weight="semibold">Your last working day: {fmtDate(cur.acceptedLastDay)}</Body>}
          {!!cur.decisionNote && <Body size={12} color={S.graphite}>HR: {cur.decisionNote}</Body>}
          {cur.status === "Pending" && <Key label="Withdraw resignation" onPress={() => dialog.show("Withdraw?", "Your resignation will be cancelled.",
            [{ text: "Keep it", style: "cancel" }, { text: "Withdraw", style: "destructive", onPress: () => withdraw.mutate() }])} />}
        </View>
      ) : (
        <>
          <Body size={12.5} color={S.ink2}>Leaving the company? Send your resignation to HR here.</Body>
          <Key label="Resign" onPress={() => { setLastDay(istDay(notice)); setOpen(true); }} />
        </>
      )}
      <BottomSheet open={open} onClose={() => setOpen(false)}>
        <Body size={16} weight="semibold">Resignation</Body>
        <Body size={12} color={S.graphite}>Notice period: {notice} days{q.data.onProbation && q.data.probationUntil ? ` (on probation till ${fmtDate(q.data.probationUntil)})` : ""} — last working day {fmtDate(istDay(notice))} or later.</Body>
        <DateField label="Last working day you ask for" value={lastDay} min={istDay(notice)} onChange={setLastDay} />
        <Field label="Reason" required><Input value={reason} onChangeText={setReason} multiline maxLength={1000} placeholder="Why are you leaving?" /></Field>
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Key label="Cancel" onPress={() => setOpen(false)} style={{ flex: 1 }} />
          <Key tone="red" label={send.isPending ? "Sending…" : "Send resignation"} disabled={reason.trim().length < 10 || send.isPending}
            onPress={() => dialog.show("Send resignation?", "HR will be told today.", [{ text: "Cancel", style: "cancel" }, { text: "Send", style: "destructive", onPress: () => send.mutate() }])}
            style={{ flex: 2 }} />
        </View>
      </BottomSheet>
    </Panel>
  );
}

export default function RequestsScreen() {
  return (
    <Screen>
      <Documents />
      <Claims />
      <ProfileChange />
      <Resignation />
    </Screen>
  );
}
