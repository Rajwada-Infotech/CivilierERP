// Construction Updates — project-level progress detail and buyer note posting.
// Endpoints:
//   GET /api/crm/construction-updates/progress/:projectId  → DPR progress, towers, site feed
//   GET /api/crm/construction-updates?projectId=N          → buyer notes list
//   POST /api/crm/construction-updates                     → post a buyer note
import { useState } from "react";
import { KeyboardScrollView } from "@/components/KeyboardAvoid";
import { ActivityIndicator, ScrollView, Text, TextInput, View } from "react-native";
import { useRoute, type RouteProp } from "@react-navigation/native";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { shareCsv, type CsvColumn } from "@/utils/documents";
import { Download } from "lucide-react-native";
import { pctText } from "./crmRegisters";
import { NumberField, RemarksField, TextField } from "@/components/form/Form";
import { DateField } from "@/components/form/DateField";
import { useAuth } from "@/auth/AuthContext";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { Chips, todayKey } from "./CrmForms";
import { ActionKey, Kv, Muted, Section, Tap, fmtDate } from "./ui";

type ProgressRow = {
  projectId: number; hasDpr: boolean; pct: number | null;
  steps: number; done: number; moving: number; late: number;
  works: { groupId: number; name: string; pct: number; done?: number; steps?: number; moving?: number }[];
  now: { name: string; pct: number }[];
  next: string | null; allDone: boolean;
  towers: { blockId: number; blockName: string; pct: number; steps: number; done: number; moving: number; late: number; now: { name: string; pct: number }[]; next: string | null }[];
  units: { unitId: number; unitName: string; pct: number; moving?: number; late?: number; now: { name: string; pct: number }[]; next: string | null }[];
  feed: { at: string; work: string; activity: string; tower: string | null; unit: string | null; room: string | null; from: number | null; to: number | null; completed: boolean }[];
};

const pctColor = (pct: number | null, danger: string, warning: string, success: string) =>
  pct == null ? "#aaa" : pct >= 90 ? success : pct >= 50 ? warning : danger;

function ProgressBar({ pct, color, height = 6 }: { pct: number | null; color: string; height?: number }) {
  const b = useBrand();
  return (
    <View style={{ height, borderRadius: height / 2, backgroundColor: b.border, overflow: "hidden" }}>
      <View style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%`, height, backgroundColor: color }} />
    </View>
  );
}

function FeedItem({ item }: { item: ProgressRow["feed"][0] }) {
  const b = useBrand();
  const loc = [item.tower, item.unit, item.room].filter(Boolean).join(" › ");
  const change = item.from != null && item.to != null
    ? `${Math.round(item.from)}% → ${Math.round(item.to)}%`
    : item.to != null ? `→ ${Math.round(item.to)}%` : "";
  return (
    <View style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: b.border }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" }}>
        <Text style={{ flex: 1, fontSize: 13, fontFamily: fonts.body.medium, color: b.textPrimary }}>{item.work}</Text>
        <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: item.completed ? b.success : b.accent, marginLeft: 8 }}>
          {item.completed ? "✓ Done" : change}
        </Text>
      </View>
      <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 2 }}>{item.activity}</Text>
      {loc ? <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textFaint, marginTop: 1 }}>{loc}</Text> : null}
      <Text style={{ fontSize: 11, fontFamily: fonts.body.regular, color: b.textFaint, marginTop: 2 }}>{fmtDate(item.at)}</Text>
    </View>
  );
}

export default function CrmConstructionUpdatesScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmConstructionUpdates">>();
  const { projectId, projectName } = params;
  const b = useBrand();
  const qc = useQueryClient();
  const canCreate = useAuth().canDoAction("crm-construction-updates", "create");

  // The web's scope: a block tapped narrows the page to it, a unit tapped to that unit (GET …/progress/:id?blockId=&unitId=).
  const [scope, setScope] = useState<{ blockId: number | null; unitId: number | null }>({ blockId: null, unitId: null });
  const progUrl = (blockId: number | null, unitId: number | null) => `/api/crm/construction-updates/progress/${projectId}${blockId != null ? `?blockId=${blockId}` : ""}${unitId != null ? `${blockId != null ? "&" : "?"}unitId=${unitId}` : ""}`;
  const progQ = useQuery<ProgressRow>({
    queryKey: ["crm-cu-progress", projectId, scope.blockId, scope.unitId],
    queryFn: () => crmGet(progUrl(scope.blockId, scope.unitId)),
    placeholderData: (prev) => prev,
  });
  // The unit list stays the whole block's while one of its units is chosen.
  const blockQ = useQuery<ProgressRow>({
    queryKey: ["crm-cu-progress", projectId, scope.blockId, null],
    queryFn: () => crmGet(progUrl(scope.blockId, null)),
    enabled: scope.unitId != null,
  });
  const notesQ = useQuery<Row[]>({
    queryKey: ["crm-cu-notes", projectId],
    queryFn: () => crmGet(`/api/crm/construction-updates?projectId=${projectId}`),
  });

  const [summary, setSummary] = useState("");
  const [updateDate, setUpdateDate] = useState(todayKey());
  const [percent, setPercent] = useState(""), [stage, setStage] = useState("");
  const [busy, setBusy] = useState(false);
  // The web's Unit breakdown: search a unit or its work, and All / In progress / Complete / Behind.
  const [unitSearch, setUnitSearch] = useState("");
  const [unitFilter, setUnitFilter] = useState<"all" | "active" | "done" | "late">("all");

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["crm-cu-notes", projectId] });
    qc.invalidateQueries({ queryKey: ["crm-cu-progress", projectId] });
    qc.invalidateQueries({ queryKey: ["crm-construction-updates"] });
  };

  const postUpdate = async () => {
    if (!summary.trim()) return toast.error("Write the update summary for buyers");
    setBusy(true);
    try {
      await crmSend("/api/crm/construction-updates", "POST", {
        ProjectId: projectId,
        Summary: summary.trim(),
        UpdateDate: updateDate || undefined,
        // A project with a live DPR has its percent and stage stamped by the server (the web's rule).
        PercentComplete: !progQ.data?.hasDpr && percent !== "" ? Number(percent) : undefined,
        Stage: !progQ.data?.hasDpr && stage.trim() ? stage.trim() : undefined,
      });
      toast.success("Buyer construction update published");
      setSummary("");
      setUpdateDate(todayKey());
      setPercent("");
      setStage("");
      invalidate();
    } catch (e) { toast.error((e as Error).message || "Couldn't publish buyer update"); }
    finally { setBusy(false); }
  };

  if (progQ.isLoading) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator color={b.accent} />
      </View>
    );
  }
  if (progQ.error) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <Text style={{ color: b.danger, fontFamily: fonts.body.medium, textAlign: "center" }}>
          {(progQ.error as Error).message}
        </Text>
      </View>
    );
  }

  const g = progQ.data;
  const overallPct = g?.pct != null ? Math.round(Number(g.pct)) : null;
  const color = pctColor(overallPct, b.danger, b.warning, b.success);
  const notes = notesQ.data ?? [];
  const latestFeedAt = g?.feed?.[0]?.at;
  const units = (scope.unitId != null ? blockQ.data?.units : g?.units) ?? [];
  const towers = (g?.towers ?? []).filter((t) => scope.blockId == null || t.blockId === scope.blockId);
  const unitName = scope.unitId != null ? units.find((u) => u.unitId === scope.unitId)?.unitName : null;
  const r100 = (v: unknown) => Math.round(Number(v) || 0);
  const q = unitSearch.trim().toLowerCase();
  const shownUnits = units.filter((u) => {
    if (unitFilter === "done" && r100(u.pct) < 100) return false;
    if (unitFilter === "active" && !(r100(u.pct) < 100 && (r100(u.pct) > 0 || Number(u.moving) > 0))) return false;
    if (unitFilter === "late" && !(Number(u.late || 0) > 0)) return false;
    return !q || String(u.unitName || "").toLowerCase().includes(q) || (u.now || []).map((w) => w.name).join(" ").toLowerCase().includes(q) || String(u.next || "").toLowerCase().includes(q);
  });
  const isNow = (name: string) => (g?.now ?? []).some((c) => c.name === name);

  return (
    <KeyboardScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 56 }}>
      {/* Overall progress header */}
      <Section title={unitName ? `${projectName ?? "Project"} · ${unitName}` : projectName ?? "Project"}>
        <View style={{ gap: 10 }}>
          {g?.hasDpr ? (
            <>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={{ fontSize: 28, fontFamily: fonts.heading.bold, color }}>
                  {overallPct != null ? `${overallPct}%` : "—"}
                </Text>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                    {g.done}/{g.steps} steps
                  </Text>
                  {g.moving > 0 ? (
                    <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.warning }}>{g.moving} in progress</Text>
                  ) : null}
                  {g.late > 0 ? (
                    <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.danger }}>{g.late} running late</Text>
                  ) : null}
                </View>
              </View>
              <ProgressBar pct={overallPct} color={color} height={8} />
              <Kv label="Current / Next work" value={g.now.length ? g.now.map((w) => `${w.name} (${Math.round(w.pct)}%)`).join(" · ") : g.allDone ? "All tasks completed" : g.next ? `Next: ${g.next}` : "No active work"} />
              {g.now.length && g.next ? <Kv label="Next" value={g.next} /> : null}
            </>
          ) : (
            <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary }}>
              No DPR data recorded yet for this project.
            </Text>
          )}
          <Muted>{latestFeedAt ? `Latest site log: ${fmtDate(latestFeedAt)} · Auto-synced from DPR every 2 min` : "Auto-synced from DPR every 2 min"}</Muted>
        </View>
      </Section>

      {/* DPR works breakdown */}
      {/* The web's Build stages (site sequence): each stage numbered, Complete / In progress / Upcoming, its tasks. */}
      {g?.hasDpr ? (
        <Section title={`Build stages (site sequence) · ${g.works.length} stages`}>
          <View style={{ gap: 10 }}>
            {!g.works.length ? <Muted>No DPR work stages recorded in this scope.</Muted> : null}
            {g.works.map((w, i) => (
              <View key={w.groupId} style={{ gap: 4 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textPrimary, flex: 1 }}>
                    {`${r100(w.pct) >= 100 ? "✓" : String(i + 1).padStart(2, "0")}  ${w.name}`}
                    <Text style={{ color: b.textSecondary, fontFamily: fonts.body.regular }}>
                      {`\n${r100(w.pct) >= 100 ? "Complete" : isNow(w.name) || Number(w.moving) > 0 ? "In progress" : "Upcoming"}${w.steps != null ? ` · ${w.done ?? 0} / ${w.steps} tasks` : ""}`}
                    </Text>
                  </Text>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: pctColor(w.pct, b.danger, b.warning, b.success), marginLeft: 8 }}>
                    {Math.round(w.pct)}%
                  </Text>
                </View>
                <ProgressBar pct={w.pct} color={pctColor(w.pct, b.danger, b.warning, b.success)} />
              </View>
            ))}
          </View>
        </Section>
      ) : null}

      {/* Tower breakdown */}
      {g?.hasDpr ? (
        <Section title={scope.unitId != null ? "Selected block" : "Blocks & towers"}
          right={scope.blockId != null ? <Tap onPress={() => setScope({ blockId: null, unitId: null })} hitSlop={8}><Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Show all blocks</Text></Tap> : undefined}>
          <View style={{ gap: 10 }}>
            {!towers.length ? <Muted>Block-level progression is not recorded in DPR.</Muted> : null}
            {towers.map((t) => (
              <Tap key={t.blockId ?? t.blockName} onPress={() => t.blockId != null && setScope({ blockId: scope.blockId === t.blockId ? null : t.blockId, unitId: null })}
                style={{ gap: 4, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: scope.blockId === t.blockId ? b.accent : b.border }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textPrimary, flex: 1 }}>
                    {t.blockName || "Unassigned block"}
                    {t.late > 0 ? <Text style={{ color: b.danger }}>{`  ${t.late} behind`}</Text> : null}
                  </Text>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: pctColor(t.pct, b.danger, b.warning, b.success), marginLeft: 8 }}>
                    {Math.round(t.pct ?? 0)}%
                  </Text>
                </View>
                <ProgressBar pct={t.pct} color={pctColor(t.pct, b.danger, b.warning, b.success)} />
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                  {`${t.done ?? 0} of ${t.steps ?? 0} tasks${t.now.length ? ` · ${t.now.map((w) => w.name).join(", ")}` : ""}`}
                </Text>
              </Tap>
            ))}
          </View>
        </Section>
      ) : null}

      {/* Recent site feed */}
      {/* The web's Unit breakdown. */}
      {g?.hasDpr ? (
        <Section title={`Unit breakdown (${units.length})`} right={shownUnits.length ? <ExportLink onPress={() => exportCsv(shownUnits, UNIT_CSV, `${slugOf(projectName)}-units`)} /> : undefined}>
          <TextInput value={unitSearch} onChangeText={setUnitSearch} placeholder="Search unit or active work…" placeholderTextColor={b.textFaint}
            style={{ borderWidth: 1, borderColor: b.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textPrimary }} />
          <View style={{ marginTop: 10 }}>
            <Chips label="Filter units" options={["all", "active", "done", "late"] as const} value={unitFilter} onChange={setUnitFilter}
              labelOf={(k) => (k === "all" ? `All ${units.length}` : k === "active" ? "In progress" : k === "done" ? "Complete" : "Behind")} />
          </View>
          {!shownUnits.length ? <Muted>{units.length ? "No units match these filters." : "Unit-level progression is not recorded in DPR."}</Muted> : shownUnits.slice(0, 100).map((u) => (
            <Tap key={u.unitId} onPress={() => setScope((s) => ({ ...s, unitId: s.unitId === u.unitId ? null : u.unitId }))}
              style={{ paddingVertical: 8, paddingHorizontal: 6, borderTopWidth: 1, borderTopColor: b.border, gap: 2, backgroundColor: scope.unitId === u.unitId ? b.accentSoft : "transparent" }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textPrimary }}>{u.unitName}</Text>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: pctColor(u.pct, b.danger, b.warning, b.success) }}>{r100(u.pct)}%</Text>
              </View>
              <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                {u.now?.length ? u.now.map((w) => `${w.name} (${r100(w.pct)}%)`).join(" · ") : u.next ? `Next: ${u.next}` : "No active work recorded"}
              </Text>
            </Tap>
          ))}
        </Section>
      ) : null}

      {g?.hasDpr ? (
        <Section title="Recent site activity">
          <View>
            {!(g.feed ?? []).length ? <Muted>No recent DPR progression updates in the last 14 days.</Muted> : null}
            {(g.feed ?? []).slice(0, 20).map((item, i) => (
              <FeedItem key={i} item={item} />
            ))}
          </View>
        </Section>
      ) : null}

      {/* Buyer notes */}
      {notesQ.data ? (
        <Section title="Posted updates" right={notes.length ? <ExportLink onPress={() => exportCsv(notes, NOTE_CSV, `${slugOf(projectName)}-buyer-updates`)} /> : undefined}>
          <View style={{ gap: 10 }}>
            {!notes.length ? <Muted>No buyer-facing updates published for this project yet.</Muted> : null}
            {notes.map((n) => (
              <View key={n.Id} style={{ backgroundColor: b.surfaceCard, borderRadius: 12, padding: 12, borderWidth: 1, borderColor: b.border, gap: 4 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" }}>
                  <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textFaint }}>{fmtDate(n.UpdateDate)}</Text>
                  {n.PercentComplete != null ? (
                    <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.accent }}>{Math.round(Number(n.PercentComplete))}%</Text>
                  ) : null}
                </View>
                {n.Stage ? <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textSecondary }}>{n.Stage}</Text> : null}
                <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textPrimary }}>{n.Summary as string}</Text>
                {n.CreatedByName ? <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textFaint }}>By {n.CreatedByName as string}</Text> : null}
              </View>
            ))}
          </View>
        </Section>
      ) : null}

      {/* Post update */}
      {canCreate ? (
        <Section title="Post buyer construction update">
          <Muted>Published notes appear alongside live construction progress in the customer portal.</Muted>
          <View style={{ marginTop: 12 }}>
            <DateField label="Update date" value={updateDate} onChange={setUpdateDate} />
            {g?.hasDpr ? (
              <View style={{ marginBottom: 14 }}><Muted>{`Live DPR completion (${overallPct ?? 0}%${g.now?.[0]?.name ? ` · ${g.now[0].name}` : ""}) will be stamped automatically when saved.`}</Muted></View>
            ) : (
              <>
                <NumberField label="Percent complete" value={percent} placeholder="0 – 100" onChangeText={setPercent} />
                <TextField label="Current stage" value={stage} placeholder="e.g. Superstructure Slab 4" onChangeText={setStage} />
              </>
            )}
            <RemarksField label="Summary for buyers" required value={summary} onChangeText={setSummary} placeholder="Share milestone highlights, site readiness, or completion forecasts for buyers…" />
            <ActionKey label={busy ? "Publishing…" : "Publish update"} onPress={postUpdate} />
          </View>
        </Section>
      ) : null}
    </KeyboardScrollView>
  );
}

// The web's project exports (CrmConstructionUpdates.tsx unitCols / noteCols, file named after the project).
const slugOf = (name?: string) => (name || "project").toLowerCase().replace(/\s+/g, "-");
const UNIT_CSV: CsvColumn<Row>[] = [
  ["Unit", (u) => u.unitName], ["Progress", (u) => pctText(u.pct)], ["Tasks", (u) => `${u.done ?? 0} of ${u.steps ?? 0}`],
  ["Schedule", (u) => (Number(u.late || 0) > 0 ? `${u.late} behind` : Number(u.pct) >= 100 ? "Complete" : "On track")],
  ["Current / Next work", (u) => (u.now?.length ? u.now.map((w: Row) => `${w.name} ${w.pct}%`).join(", ") : u.next ? `Next: ${u.next}` : "No active work")],
];
const NOTE_CSV: CsvColumn<Row>[] = [
  ["Date", (n) => fmtDate(n.UpdateDate)], ["Project", (n) => n.ProjectName || "—"], ["Completion", (n) => (n.PercentComplete != null ? pctText(n.PercentComplete) : "—")],
  ["Stage", (n) => n.Stage || "—"], ["Summary for buyers", (n) => n.Summary], ["Posted by", (n) => n.CreatedByName || "—"],
];
const exportCsv = (rows: Row[], cols: CsvColumn<Row>[], file: string) => { void shareCsv(rows, cols, file).catch((e: Error) => toast.error(e.message || "Couldn't export.")); };
function ExportLink({ onPress }: { onPress: () => void }) {
  const b = useBrand();
  return <Tap onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel="Export to Excel"><Download size={16} color={b.accent} /></Tap>;
}
