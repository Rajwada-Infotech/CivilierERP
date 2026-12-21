// One ownership change, the web's workspace (src/pages/CRM/CrmOwnershipChanges.tsx): a conveyed property sold on by its
// owner, recorded from the new owner's registered sale deed. What is needed, the deed and its copy, the new owner's
// application, the approval. Opened without an id it starts a record: the property and its new owner.
import { useEffect, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { DateField } from "@/components/form/DateField";
import { FormScaffold, FormSection, NumberField, RemarksField, TextField } from "@/components/form/Form";
import { OptionPickerModal, PickerRow } from "@/components/OptionPicker";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { openDocument } from "@/utils/documents";
import type { MainStackParamList } from "@/navigation/MainStack";
import { DialogBox, KeyLine as Key, Timeline, pickAssets, sendFiles, todayKey, useCanAct, useRun } from "./CrmForms";
import { OWNERSHIP_STATUS } from "./crmRegisters";
import { Kv, Muted, Pill, Section, fmtDate, joinDot, money } from "./ui";

const API = "/api/crm/ownership-changes";
const day = (v: unknown) => (v ? String(v).slice(0, 10) : "");
type Nav = NativeStackNavigationProp<MainStackParamList>;

/** Everyone who could be the new owner, searchable. */
function OwnerPicker({ value, exclude, onChange, required }: { value: string; exclude?: number; onChange: (v: string) => void; required?: boolean }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["crm-customers-dropdown"], staleTime: 60_000, queryFn: () => crmGet<Row[]>("/api/crm/customers").then((d) => (Array.isArray(d) ? d : [])) });
  const label = (c: Row) => joinDot(c.CustomerName, c.Mobile, c.CustomerNo);
  const list = (q.data ?? []).filter((c) => Number(c.Id) !== exclude), now = list.find((c) => String(c.Id) === value);
  return (
    <>
      <PickerRow label="New owner" required={required} value={now ? label(now) : ""} placeholder={q.isLoading ? "Loading…" : "Choose the new owner"} onPress={() => setOpen(true)} />
      <OptionPickerModal visible={open} title="New owner" searchable loading={q.isLoading} options={list.map((c) => ({ key: String(c.Id), label: label(c) }))} selectedKey={value}
        onSelect={(k) => { onChange(k); setOpen(false); }} onClose={() => setOpen(false)} />
    </>
  );
}

/** The web's Record a New Owner dialog: the conveyed property and its new owner. */
function NewRecord({ bookingId: from }: { bookingId?: number }) {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { canAccessPage } = useAuth();
  const [bookingId, setBookingId] = useState(from ? String(from) : ""), [toId, setToId] = useState(""), [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["crm-ownership-eligible"], queryFn: () => crmGet<Row[]>(`${API}/eligible-bookings`).then((d) => (Array.isArray(d) ? d : [])) });
  const { busy, run } = useRun(() => ["crm", "crm-ownership-eligible"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] })));
  const all = q.data ?? [], chosen = all.find((x) => String(x.BookingId) === bookingId);
  const label = (x: Row) => joinDot(x.Property, x.BookingNo, x.CustomerName, x.ProjectName);
  const create = () => {
    if (!bookingId) { toast.error("Choose the property"); return; }
    if (!toId) { toast.error("Choose the new owner"); return; }
    void run(() => crmSend(API, "POST", { BookingId: Number(bookingId), ToCustomerId: Number(toId) }), "Record created")
      .then((d) => { if (d?.Id) nav.replace("CrmOwnershipChange", { changeId: Number(d.Id), title: d.ChangeNo || "Ownership Change" }); });
  };
  return (
    <FormScaffold onSubmit={create} submitLabel="Create" submitting={busy} onCancel={() => nav.goBack()}>
      <FormSection title="Record a New Owner">
        <View style={{ marginBottom: 14 }}>
          <Muted>Record post-conveyance ownership transfer from the new owner's registered sale deed. Only properties whose sale deed is registered are listed. Before that, a change of owner is a resale — open a case in Resale Cases.</Muted>
        </View>
        <PickerRow label="Property" required value={chosen ? label(chosen) : ""} placeholder={q.isLoading ? "Loading…" : "Choose the property"} onPress={() => setOpen(true)} />
        {all.some((x) => x.OpenChangeNo) ? <View style={{ marginTop: -6, marginBottom: 12 }}><Muted>Properties with a record already open aren't listed.</Muted></View> : null}
        {chosen ? <View style={{ marginBottom: 12 }}><Kv label="Current owner" value={joinDot(chosen.CustomerName, chosen.Mobile)} /></View> : null}
        <OwnerPicker required value={toId} exclude={chosen ? Number(chosen.CustomerId) : undefined} onChange={setToId} />
        <View style={{ marginTop: -6, gap: 8 }}>
          <Muted>Not listed? Add them in Customers first.</Muted>
          {canAccessPage("crm-customers") ? <Key outline label="Add Customer" onPress={() => nav.navigate("CrmCustomerForm")} /> : null}
        </View>
      </FormSection>
      <OptionPickerModal visible={open} title="Property" searchable loading={q.isLoading} selectedKey={bookingId}
        options={all.filter((x) => !x.OpenChangeNo).map((x) => ({ key: String(x.BookingId), label: label(x) }))}
        onSelect={(k) => { setBookingId(k); setOpen(false); }} onClose={() => setOpen(false)} />
    </FormScaffold>
  );
}

const formOf = (o: Row) => ({ ToCustomerId: String(o.ToCustomerId || ""), DeedNo: o.DeedNo || "", DeedDate: day(o.DeedDate), RegOffice: o.RegOffice || "", ConsiderationValue: String(o.ConsiderationValue ?? ""), Notes: o.Notes || "" });

function Record({ id }: { id: number }) {
  const b = useBrand();
  const qc = useQueryClient();
  const nav = useNavigation<Nav>();
  const { canDoAction, canAccessPage } = useAuth();
  const canEdit = canDoAction("crm-ownership-changes", "edit");
  const q = useQuery({ queryKey: ["crm-ownership-change", id], queryFn: () => crmGet<Row>(`${API}/${id}`) });
  const logQ = useQuery({ queryKey: ["crm-ownership-change-log", id], queryFn: () => crmGet<Row[]>(`${API}/${id}/history`).then((d) => (Array.isArray(d) ? d : [])) });
  const o = q.data;
  const canApprove = useCanAct("crm-ownership-changes", o?.Status === "Pending" ? id : null);
  const [f, setF] = useState<ReturnType<typeof formOf> | null>(null);
  const [note, setNote] = useState(""), [asking, setAsking] = useState(false);
  useEffect(() => { if (o) setF(formOf(o)); }, [o]);
  const { busy, run } = useRun(() => { setNote(""); setAsking(false); ["crm", "crm-ownership-change", "crm-ownership-change-log", "crm-booking"].forEach((k) => void qc.invalidateQueries({ queryKey: [k] })); });
  if (!o || !f) return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
      {q.isLoading || o ? <ActivityIndicator color={b.accent} /> : <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>{(q.error as Error)?.message || "Ownership change record not found"}</Text>}
    </View>
  );

  const editable = canEdit && ["Draft", "Rejected"].includes(o.Status), pending = o.Status === "Pending";
  const base = `${API}/${id}`, dirty = JSON.stringify(f) !== JSON.stringify(formOf(o));
  const pan = String(o.ToPan || "").toUpperCase();
  const kyc = canAccessPage("crm-customers") && o.ToCustomerId ? () => nav.navigate("CrmCustomerForm", { customerId: Number(o.ToCustomerId) }) : undefined;
  const checks: [string, boolean, (() => void)?][] = [
    ["New owner chosen", !!o.ToCustomerId],
    ["New owner's PAN on file", !!o.ToPan, kyc],
    ...(!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan) || pan[3] === "P" ? [["New owner's Aadhaar on file", !!o.ToAadhaar, kyc] as [string, boolean, (() => void)?]] : []),
    ["New owner's address on file", !!o.ToAddress, kyc],
    ["New owner's application opened (co-owners go on it)", !!o.ToApplicationId],
    ["Sale deed's registration number", !!o.DeedNo],
    ["Sale deed's date", !!o.DeedDate],
    ["Registration office", !!o.RegOffice],
    ["Copy of the registered sale deed", !!o.FileName],
  ];
  const ready = checks.every(([, ok]) => ok);
  const banner = o.Status === "Approved" ? `${o.ToName} is now the owner — since ${fmtDate(o.ApprovedAt)}. Maintenance, service tickets and the portal follow them.`
    : pending ? "Waiting for approval — here or in the Approval Inbox."
      : o.Status === "Cancelled" ? `Cancelled — ${o.RejectionNote || "No remarks"}`
        : o.Status === "Rejected" ? `Sent back: ${o.RejectionNote || "—"}. Fix it and send it again.`
          : ready ? "Everything is in — send it for approval."
            : "Complete the checklist below — the new owner's KYC and application, the sale deed's details and its registered copy — then send it for approval.";
  const tone = o.Status === "Approved" ? b.success : ["Rejected", "Cancelled"].includes(o.Status) ? b.danger : b.warning;
  const text = { fontSize: 13, lineHeight: 19, fontFamily: fonts.body.regular, color: b.textPrimary } as const;
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const attach = async () => { const [a] = await pickAssets(false); if (a) void run(() => sendFiles(`${base}/deed`, "file", [a]), "Sale deed copy attached"); };
  const saveFirst = () => { if (dirty) toast.error("Save your changes first"); return dirty; };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
      <Section title={o.ChangeNo || "Ownership Change"} right={<Pill label={OWNERSHIP_STATUS[o.Status] ?? o.Status} tone={tone} />}>
        {/* The web record's tag above its title. */}
        <View style={{ flexDirection: "row", marginBottom: 6 }}><Pill label="Post-Conveyance Transfer" /></View>
        <Text style={{ fontSize: 16, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{joinDot(o.Property, o.ProjectName)}</Text>
        <Muted>{o.BookingNo}</Muted>
        <Text style={{ ...text, marginTop: 4 }}>{o.FromName} → {o.ToName || "—"}</Text>
        <Text style={{ ...text, marginTop: 8, marginBottom: 8, color: tone }}>{banner}</Text>
        {o.BookingId ? <Key outline label={`Booking ${o.BookingNo}`} onPress={() => nav.navigate("CrmBooking", { bookingId: Number(o.BookingId), title: o.BookingNo || "Booking" })} /> : null}
      </Section>

      <Section title="New Owner's Registered Sale Deed">
        {editable && !o.ToApplicationId ? <OwnerPicker value={f.ToCustomerId} exclude={Number(o.FromCustomerId)} onChange={set("ToCustomerId")} /> : <Kv label="New owner" value={joinDot(o.ToName, o.ToMobile) || "—"} />}
        {editable && o.ToApplicationId ? <Muted>Their application is open, so the new owner is fixed — cancel this record to name someone else.</Muted> : null}
        <View style={{ gap: 8, marginVertical: 10 }}>
          {o.ToApplicationId ? (
            <>
              <Text style={text}>Application {o.ToApplicationNo} · {o.CoOwnerCount ? `${o.CoOwnerCount} co-owner${o.CoOwnerCount > 1 ? "s" : ""}` : "no co-owners"}</Text>
              <Key outline label="Add co-owners / KYC" onPress={() => nav.navigate("CrmApplicationForm", { applicationId: Number(o.ToApplicationId) })} />
            </>
          ) : (
            <>
              <Muted>The new owner's application takes the property when approved. Open it to add any co-owners named on the sale deed.</Muted>
              {editable ? <Key label="Open application" off={busy} onPress={() => { if (!saveFirst()) void run(() => crmSend(`${base}/owner-application`, "PUT"), "Application opened"); }} /> : null}
            </>
          )}
        </View>
        {editable ? (
          <>
            <TextField label="Registration number" value={f.DeedNo} placeholder="e.g. I-1902-04567/2026" onChangeText={set("DeedNo")} />
            <DateField label="Date registered" value={f.DeedDate} max={todayKey()} onChange={set("DeedDate")} />
            <TextField label="Registration office" value={f.RegOffice} placeholder="Sub-Registrar's office" onChangeText={set("RegOffice")} />
            <NumberField label="Sale value (as on the deed, optional)" value={f.ConsiderationValue} onChangeText={set("ConsiderationValue")} />
            <RemarksField label="Notes" value={f.Notes} onChangeText={set("Notes")} />
          </>
        ) : (
          <>
            <Kv label="Registration number" value={o.DeedNo || "—"} />
            <Kv label="Date registered" value={o.DeedDate ? fmtDate(o.DeedDate) : "—"} />
            <Kv label="Registration office" value={o.RegOffice || "—"} />
            <Kv label="Sale value" value={o.ConsiderationValue != null ? money(o.ConsiderationValue) : "—"} />
            <Kv label="Notes" value={o.Notes || "—"} />
          </>
        )}
        <View style={{ gap: 8, marginTop: 8 }}>
          {o.FileName ? <Key outline label={o.FileName} onPress={() => openDocument(`${base}/deed`, o.FileName).catch(() => toast.error("Couldn't open the deed copy"))} /> : <Muted>No deed copy attached yet.</Muted>}
          {editable ? <Key outline off={busy} label={o.FileName ? "Replace copy" : "Attach registered copy"} onPress={() => void attach()} /> : null}
          {editable ? <Key off={!dirty || busy} label="Save changes" onPress={() => void run(() => crmSend(base, "PUT", { ...f, ToCustomerId: f.ToCustomerId ? Number(f.ToCustomerId) : null }), "Saved")} /> : null}
        </View>
      </Section>

      <Section title="Readiness Checklist">
        {checks.map(([label, ok, fix]) => (
          <View key={label} style={{ flexDirection: "row", gap: 10, paddingVertical: 4 }}>
            <Text style={{ ...text, color: ok ? b.success : b.textFaint }}>{ok ? "✓" : "○"}</Text>
            <Text style={{ ...text, flex: 1, color: ok ? b.textPrimary : b.textSecondary }}>{label}</Text>
            {!ok && fix ? <Text onPress={fix} accessibilityRole="link" style={{ ...text, color: b.accent }}>Fix</Text> : null}
          </View>
        ))}
        {editable ? <View style={{ marginTop: 10 }}><Key off={!ready || busy} label={o.Status === "Rejected" ? "Send again" : "Send for approval"} onPress={() => { if (!saveFirst()) void run(() => crmSend(`${base}/submit`, "PUT"), "Sent for approval"); }} /></View> : null}
      </Section>

      {canEdit && ["Draft", "Rejected", "Pending"].includes(o.Status) ? (
        <Section title={pending ? "Approve or Send Back" : "Cancel Record"}>
          <RemarksField label="Remarks" value={note} placeholder={pending ? "Remarks (required to send back or cancel)" : "Why it is being cancelled"} onChangeText={setNote} />
          <View style={{ gap: 8 }}>
            {pending && canApprove ? <Key label="Approve" off={busy} onPress={() => void run(() => crmSend(`${base}/approve`, "PUT", { note }), "Approved")} /> : null}
            {pending && canApprove ? <Key outline label="Send back" off={busy || !note.trim()} onPress={() => void run(() => crmSend(`${base}/reject`, "PUT", { note }), "Sent back")} /> : null}
            <Key outline tone={b.danger} label="Cancel this record" off={busy || !note.trim()} onPress={() => setAsking(true)} />
          </View>
        </Section>
      ) : null}

      <Section title="Details">
        <Kv label="Entered by" value={o.CreatedByName || "—"} />
        <Kv label="Created on" value={fmtDate(o.CreatedAt)} />
        {o.SubmittedAt ? <Kv label="Sent for approval" value={fmtDate(o.SubmittedAt)} /> : null}
        {o.ApprovedAt ? <Kv label="Approved by" value={o.ApprovedByName || "—"} /> : null}
      </Section>
      <Section title="History">
        <Timeline events={(logQ.data ?? []).map((l) => ({ at: l.CreatedAt, title: l.Action, detail: joinDot(l.Remarks, l.UserName) }))} />
      </Section>

      {asking ? <DialogBox title={`Cancel ${o.ChangeNo}?`} danger closeLabel="Keep it" label="Cancel record" busy={busy} busyLabel="Cancelling…" onClose={() => setAsking(false)} onOk={() => void run(() => crmSend(`${base}/cancel`, "PUT", { note }), "Cancelled")} /> : null}
    </ScrollView>
  );
}

export default function CrmOwnershipChangeScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmOwnershipChange">>();
  return params?.changeId ? <Record id={params.changeId} /> : <NewRecord bookingId={params?.bookingId} />;
}
