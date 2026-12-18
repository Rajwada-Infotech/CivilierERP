// My team (reporting managers): requests waiting for me (approve / reject) and today's attendance of my team.
import { useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Users, X } from "lucide-react-native";
import { api, type TeamApproval } from "@/api/employeeApi";
import { Screen } from "@/components/Screen";
import { Body, Input, Key, Panel } from "@/components/sheet/Sheet";
import { MetricStrip, dialog } from "@/components/ui/Kit";
import { Chip } from "@/components/Chip";
import { sheet as S } from "@/theme/colors";
import { fmtTime } from "@/utils/format";

const KIND: Record<TeamApproval["kind"], string> = { leave: "Leave", correction: "Attendance correction", compoff: "Comp-off", punchout: "Missed punch-out" };
const COLOR: Record<string, string> = { Working: "#16a34a", "On snap": "#f59e0b", Done: S.graphite, "Not punched": S.red, "On leave": "#0284c7", "Week off": S.graphite, Holiday: "#b45309" };
const dur = (s?: number | null) => (s == null ? "" : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} m`);

function Approval({ a }: { a: TeamApproval }) {
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const m = useMutation({
    mutationFn: (approve: boolean) => api.decideTeam(a.kind, a.id, approve, note.trim()),
    onSuccess: (r) => { qc.setQueryData(["team-approvals"], r); qc.invalidateQueries({ queryKey: ["team-today"] }); },
    onError: (e: Error) => dialog.show("Couldn't save", e.message),
  });
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: S.ruleSoft, paddingTop: 10, gap: 6 }}>
      <Body weight="semibold">{a.employeeName} · {KIND[a.kind]}</Body>
      <Body size={12.5}>{a.title} · {a.detail}</Body>
      {!!a.reason && <Body size={12} color={S.graphite}>“{a.reason}”</Body>}
      {rejecting ? (
        <View style={{ gap: 8 }}>
          <Input value={note} onChangeText={setNote} placeholder="Why reject? (shown to the employee)" />
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Key label="Cancel" onPress={() => setRejecting(false)} style={{ flex: 1 }} />
            <Key tone="red" label="Reject" disabled={note.trim().length < 3 || m.isPending} onPress={() => m.mutate(false)} style={{ flex: 1 }} />
          </View>
        </View>
      ) : (
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Key tone="ink" label="Approve" icon={<Check size={15} color={S.onAccent} />} disabled={m.isPending} onPress={() => m.mutate(true)} style={{ flex: 1 }} />
          <Key label="Reject" icon={<X size={15} color={S.ink} />} disabled={m.isPending} onPress={() => setRejecting(true)} style={{ flex: 1 }} />
        </View>
      )}
    </View>
  );
}

export default function TeamScreen() {
  const today = useQuery({ queryKey: ["team-today"], queryFn: api.teamToday, refetchInterval: 120_000 });
  const ap = useQuery({ queryKey: ["team-approvals"], queryFn: api.teamApprovals, refetchInterval: 120_000 });
  const t = today.data;
  const items = ap.data?.items ?? [];
  return (
    <Screen refreshing={today.isRefetching || ap.isRefetching} onRefresh={() => { void today.refetch(); void ap.refetch(); }}>
      {!t ? <Body color={S.graphite}>Loading…</Body> : !t.isManager ? <Body color={S.graphite}>No one reports to you in Employee Master.</Body> : (
        <>
          <MetricStrip items={[
            { label: "Team", value: String(t.summary?.total ?? 0) },
            { label: "Working", value: String(t.summary?.working ?? 0) },
            { label: "Not punched", value: String(t.summary?.notPunched ?? 0), tone: t.summary?.notPunched ? "red" : "muted" },
            { label: "Late", value: String(t.summary?.late ?? 0), tone: t.summary?.late ? "red" : "muted" },
          ]} />
          <Panel title={`Waiting for you · ${items.length}`} icon={<Check size={14} color={S.ink} />}>
            {!items.length ? <Body size={12.5} color={S.graphite}>Nothing to decide.</Body> : items.map((a) => <Approval key={`${a.kind}:${a.id}`} a={a} />)}
          </Panel>
          <Panel title="Today" icon={<Users size={14} color={S.ink} />}>
            {t.members.map((m) => (
              <View key={m.employeeId} style={{ borderTopWidth: 1, borderTopColor: S.ruleSoft, paddingTop: 8, gap: 2 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <Body weight="semibold" style={{ flex: 1 }}>{m.name}</Body>
                  <Chip text={m.state} />
                </View>
                <Body size={12} color={COLOR[m.state] ?? S.graphite}>
                  {[m.inTime ? `In ${fmtTime(m.inTime)}` : null, m.outTime ? `Out ${fmtTime(m.outTime)}` : null, dur(m.netSeconds) || null, m.note].filter(Boolean).join(" · ") || m.designation || ""}
                </Body>
              </View>
            ))}
          </Panel>
        </>
      )}
    </Screen>
  );
}
