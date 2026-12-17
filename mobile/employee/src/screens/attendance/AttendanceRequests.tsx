// Ask HR to add a day I forgot to punch / correct a wrong In or Out time, and ask for comp-off for a week off or
// holiday I worked. HR decides on the web; the answer arrives as a notification.
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type CompOffDay } from "@/api/employeeApi";
import { Body, Field, Input, Key, Panel } from "@/components/sheet/Sheet";
import { BottomSheet, dialog } from "@/components/ui/Kit";
import { Chip } from "@/components/Chip";
import { DateField } from "@/components/DateField";
import { sheet as S } from "@/theme/colors";
import { fmtDate } from "@/utils/format";

const istDay = (back: number) => new Date(Date.now() + 330 * 60_000 - back * 86_400_000).toISOString().slice(0, 10);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function CorrectionPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["corrections"], queryFn: api.corrections, retry: false });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ date: istDay(1), inTime: "10:00", outTime: "19:00", reason: "" });
  const send = useMutation({
    mutationFn: () => api.sendCorrection({ ...f, inTime: f.inTime.trim(), outTime: f.outTime.trim(), reason: f.reason.trim() }),
    onSuccess: (r) => { qc.setQueryData(["corrections"], r); setOpen(false); setF((x) => ({ ...x, reason: "" })); dialog.show("Sent", "Your correction request is with HR."); },
    onError: (e: Error) => dialog.show("Couldn't send", e.message),
  });
  if (q.data && !q.data.enabled) return null;
  const rows = q.data?.requests ?? [];
  const ok = HHMM.test(f.inTime.trim()) && HHMM.test(f.outTime.trim()) && f.reason.trim().length >= 5 && f.date < istDay(0);
  return (
    <Panel title="Correct my attendance">
      <Body size={12.5} color={S.ink2}>Forgot to punch on a day you worked, or the In / Out time is wrong? Ask HR (last 60 days).</Body>
      <Key label="Request a correction" onPress={() => setOpen(true)} />
      {rows.slice(0, 5).map((r) => (
        <View key={r.requestId} style={{ borderTopWidth: 1, borderTopColor: S.ruleSoft, paddingTop: 8, gap: 2 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <Body weight="semibold">{fmtDate(r.date)} · {r.requestedIn} – {r.requestedOut ?? "—"}</Body>
            <Chip text={r.status} />
          </View>
          <Body size={11.5} color={S.graphite}>{r.kind === "MissedDay" ? "Forgot to punch" : `Was ${r.currentIn ?? "—"} – ${r.currentOut ?? "—"}`}{r.status === "Rejected" && r.decisionNote ? ` · HR: ${r.decisionNote}` : ""}</Body>
        </View>
      ))}
      <BottomSheet open={open} onClose={() => setOpen(false)}>
        <Body size={16} weight="semibold">Request a correction</Body>
        <DateField label="Date" value={f.date} min={istDay(60)} onChange={(v) => setF({ ...f, date: v })} />
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Field label="In (HH:mm)" style={{ flex: 1 }}><Input value={f.inTime} onChangeText={(v) => setF({ ...f, inTime: v })} placeholder="10:00" keyboardType="numbers-and-punctuation" maxLength={5} /></Field>
          <Field label="Out (HH:mm)" style={{ flex: 1 }}><Input value={f.outTime} onChangeText={(v) => setF({ ...f, outTime: v })} placeholder="19:00" keyboardType="numbers-and-punctuation" maxLength={5} /></Field>
        </View>
        <Field label="Reason" required><Input value={f.reason} onChangeText={(v) => setF({ ...f, reason: v })} placeholder="e.g. Phone battery died, I was at the office" multiline maxLength={500} /></Field>
        {f.date >= istDay(0) && <Body size={12} color={S.red}>Pick a past day — today, punch normally.</Body>}
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Key label="Cancel" onPress={() => setOpen(false)} style={{ flex: 1 }} />
          <Key tone="ink" label={send.isPending ? "Sending…" : "Send to HR"} disabled={!ok || send.isPending} onPress={() => send.mutate()} style={{ flex: 2 }} />
        </View>
      </BottomSheet>
    </Panel>
  );
}

export function CompOffPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["comp-off"], queryFn: api.compOff, retry: false });
  const [open, setOpen] = useState<CompOffDay | null>(null);
  const [days, setDays] = useState(1);
  const [reason, setReason] = useState("");
  const send = useMutation({
    mutationFn: () => api.sendCompOff({ date: open!.date, days, reason: reason.trim() }),
    onSuccess: (r) => { qc.setQueryData(["comp-off"], r); setOpen(null); setReason(""); dialog.show("Sent", "Your comp-off request is with HR."); },
    onError: (e: Error) => dialog.show("Couldn't send", e.message),
  });
  const d = q.data;
  if (!d?.enabled || (!d.eligible.length && !d.requests.length)) return null;
  return (
    <Panel title="Comp-off">
      <Body size={12.5} color={S.ink2}>You worked on these week offs / holidays. Once HR approves, the comp-off is added to your leave as Comp Off.</Body>
      {d.eligible.map((x) => (
        <View key={x.date} style={{ borderTopWidth: 1, borderTopColor: S.ruleSoft, paddingTop: 8, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Body weight="semibold">{fmtDate(x.date)}</Body>
            <Body size={11.5} color={S.graphite}>{x.kind} · {x.inTime} – {x.outTime} ({x.hours} h)</Body>
          </View>
          <Key label="Ask" onPress={() => { setOpen(x); setDays(x.hours >= 4 ? 1 : 0.5); setReason(""); }} />
        </View>
      ))}
      {d.requests.slice(0, 5).map((r) => (
        <View key={r.requestId} style={{ borderTopWidth: 1, borderTopColor: S.ruleSoft, paddingTop: 8, flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <Body>{fmtDate(r.workDate)} · {r.days === 1 ? "Full day" : "Half day"}</Body>
          <Chip text={r.status} />
        </View>
      ))}
      <BottomSheet open={!!open} onClose={() => setOpen(null)}>
        {open && <>
          <Body size={16} weight="semibold">Comp-off for {fmtDate(open.date)}</Body>
          <Body size={12.5} color={S.graphite}>{open.kind} · {open.hours} h worked</Body>
          <View style={{ flexDirection: "row", gap: 10 }}>
            {[1, 0.5].map((n) => (
              <Pressable key={n} onPress={() => setDays(n)} style={{ flex: 1, padding: 12, borderWidth: 1, borderColor: days === n ? S.ink : S.rule, backgroundColor: days === n ? S.blueWash : "transparent" }}>
                <Body weight="semibold" style={{ textAlign: "center" }}>{n === 1 ? "Full day" : "Half day"}</Body>
              </Pressable>
            ))}
          </View>
          <Field label="Work done" required><Input value={reason} onChangeText={setReason} placeholder="What work did you do that day?" multiline maxLength={500} /></Field>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Key label="Cancel" onPress={() => setOpen(null)} style={{ flex: 1 }} />
            <Key tone="ink" label={send.isPending ? "Sending…" : "Send to HR"} disabled={reason.trim().length < 5 || send.isPending} onPress={() => send.mutate()} style={{ flex: 2 }} />
          </View>
        </>}
      </BottomSheet>
    </Panel>
  );
}
