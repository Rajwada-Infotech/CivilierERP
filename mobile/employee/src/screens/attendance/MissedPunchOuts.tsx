// Days punched In but never Out: "Incomplete", not counted until HR approves a punch-out request sent from here.
import { useState } from "react";
import { View } from "react-native";
import { dialog } from "@/components/ui/Kit";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type MissedPunchOutDay } from "@/api/employeeApi";
import { Body, Field, Input, Key, Panel } from "@/components/sheet/Sheet";
import { Chip } from "@/components/Chip";
import { sheet as S } from "@/theme/colors";
import { fmtDate } from "@/utils/format";

const ORANGE = "#c2410c";

export function MissedPunchOuts() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["missed-out"], queryFn: api.missedPunchOuts, retry: false });
  const [open, setOpen] = useState<MissedPunchOutDay | null>(null);
  const [time, setTime] = useState("18:00");
  const [reason, setReason] = useState("");
  const send = useMutation({
    mutationFn: () => api.requestPunchOut(open!.attendanceId, time.trim(), reason.trim()),
    onSuccess: () => {
      dialog.show("Sent", "Your punch-out request is with HR.");
      setOpen(null); setReason("");
      qc.invalidateQueries({ queryKey: ["missed-out"] });
      qc.invalidateQueries({ queryKey: ["month"] });
    },
    onError: (e: Error) => dialog.show("Couldn't send", e.message),
  });

  const days = q.data?.enabled ? q.data.days : [];
  if (!days.length) return null;
  const okTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(time.trim());

  return (
    <Panel title="Punch out missing" style={{ borderColor: ORANGE }}>
      <Body size={12.5} color={S.ink2}>These days have no punch out, so they are not counted. Send HR the time you left; the day counts once approved.</Body>
      {days.map((d) => (
        <View key={d.attendanceId} style={{ borderTopWidth: 1, borderTopColor: S.ruleSoft, paddingTop: 10, gap: 6 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Body weight="semibold">{fmtDate(d.date)} <Body size={12} color={S.graphite}>· In {d.inTimeIst}</Body></Body>
            {d.request && <Chip text={d.request.status} />}
          </View>
          {d.request && <Body size={12} color={S.graphite}>Out {d.request.requestedOut}{d.request.status === "Rejected" && d.request.decisionNote ? ` — ${d.request.decisionNote}` : ""}</Body>}
          {(!d.request || d.request.status === "Rejected") && open?.attendanceId !== d.attendanceId && (
            <Key label={d.request ? "Request again" : "Request punch out"} onPress={() => { setOpen(d); setTime("18:00"); setReason(""); }} />
          )}
          {open?.attendanceId === d.attendanceId && (
            <View style={{ gap: 10 }}>
              <Field label="Out time (HH:mm, 24-hour)" required>
                <Input value={time} onChangeText={setTime} placeholder="18:00" keyboardType="numbers-and-punctuation" maxLength={5} />
              </Field>
              <Field label="Reason" required>
                <Input value={reason} onChangeText={setReason} placeholder="e.g. Phone battery died, left at 6 pm" maxLength={500} multiline style={{ minHeight: 60, textAlignVertical: "top" }} />
              </Field>
              <View style={{ flexDirection: "row", gap: 10 }}>
                <Key label="Cancel" onPress={() => setOpen(null)} style={{ flex: 1 }} />
                <Key tone="ink" label={send.isPending ? "Sending…" : "Send to HR"} disabled={send.isPending || !okTime || reason.trim().length < 5} onPress={() => send.mutate()} style={{ flex: 1 }} />
              </View>
            </View>
          )}
        </View>
      ))}
    </Panel>
  );
}
