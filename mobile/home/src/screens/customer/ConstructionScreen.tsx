// Construction — Circular Ring + stage filters (All/Active/Done), Site Photo Lightbox with thumbnail strip,
// site engineer notes, readiness score, snags tracker, and BottomSheet possession notice dispute.
import { useEffect, useState } from "react";
import { Image, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, Camera, CheckCircle2, ChevronLeft, ChevronRight, Circle, ClipboardCheck,
  FileCheck2, FileText, HardHat, History, Home, Megaphone, Wrench, X,
} from "lucide-react-native";
import { toast } from "@/components/Toast";
import { portal, pdfPath, type Timeline } from "@/api/customerPortalApi";
import { apiUrl } from "@/utils/apiBase";
import { getToken } from "@/services/authStorage";
import { openDocument } from "@/utils/documents";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { useCustomer } from "@/customer/CustomerContext";
import { ActionBanner, Bar, BottomSheet, Button, Divider, ErrorText, ListRow, Loading, Muted, Page, Panel, Pill, Ring, Row, Tap, fmtDate, smoothLayout } from "@/customer/ui";

const READINESS: { key: "duesCleared" | "documentation" | "quality" | "utilities"; label: string }[] = [
  { key: "duesCleared", label: "Payments settled" },
  { key: "documentation", label: "Papers ready" },
  { key: "quality", label: "Quality inspection passed" },
  { key: "utilities", label: "Water, power and other utilities ready" },
];

type Photo = NonNullable<Timeline["sitePhotos"]>[number];
const WORK_FILTERS = ["All", "In Progress", "Completed"] as const;

function SitePhotos({ photos, appId }: { photos: Photo[]; appId: number }) {
  const brand = useBrand();
  const [token, setToken] = useState<string | null>(null);
  const [shownIdx, setShownIdx] = useState<number | null>(null);
  useEffect(() => { getToken().then((t) => setToken(t || null)).catch(() => setToken(null)); }, []);
  if (!token) return null;
  const src = (p: Photo) => ({ uri: apiUrl(pdfPath.sitePhoto(appId, p.id)), headers: { Authorization: `Bearer ${token}` } });
  const caption = (p: Photo) => [p.activity, p.room, fmtDate(p.day || p.at)].filter(Boolean).join(" · ");
  const shown = shownIdx != null ? photos[shownIdx] ?? null : null;

  return (
    <Panel title="Photos from site" icon={Camera} right={<Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: brand.textSecondary }}>{photos.length}</Text>}>
      <Muted>Taken by our site engineers as work is done — your unit and shared work on your tower.</Muted>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {photos.map((p, idx) => (
          <Pressable key={p.id} onPress={() => setShownIdx(idx)} accessibilityRole="imagebutton" accessibilityLabel={caption(p)}
            style={{ width: "31.5%", aspectRatio: 1, borderRadius: 14, overflow: "hidden", backgroundColor: brand.surfaceGlass, borderWidth: 1, borderColor: brand.border }}>
            <Image source={src(p)} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
          </Pressable>
        ))}
      </View>

      <Modal visible={shownIdx != null} transparent animationType="fade" onRequestClose={() => setShownIdx(null)} statusBarTranslucent>
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.95)", justifyContent: "space-between", paddingTop: 48, paddingBottom: 28, paddingHorizontal: 18 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <View style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.16)" }}>
              <Text style={{ color: "#fff", fontSize: 12.5, fontFamily: fonts.heading.semibold }}>
                {shownIdx != null ? `${shownIdx + 1} / ${photos.length}` : ""}
              </Text>
            </View>
            <Pressable onPress={() => setShownIdx(null)} accessibilityLabel="Close" hitSlop={12}
              style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.16)", alignItems: "center", justifyContent: "center" }}>
              <X size={20} color="#fff" />
            </Pressable>
          </View>

          {shown ? (
            <View style={{ flex: 1, justifyContent: "center", gap: 14 }}>
              <Image source={src(shown)} style={{ width: "100%", aspectRatio: 3 / 4, borderRadius: 16 }} resizeMode="contain" />
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <Tap
                  onPress={() => setShownIdx((i) => (i == null ? null : (i - 1 + photos.length) % photos.length))}
                  disabled={photos.length <= 1}
                  accessibilityLabel="Previous photo"
                  style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center", opacity: photos.length <= 1 ? 0.35 : 1 }}
                >
                  <ChevronLeft size={20} color="#fff" />
                </Tap>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={{ color: "#fff", fontSize: 16, fontFamily: fonts.heading.semibold }}>{shown.activity}</Text>
                  <Text style={{ color: "rgba(255,255,255,0.75)", fontSize: 13, fontFamily: fonts.body.regular }}>
                    {[shown.work, shown.room, shown.ownUnit ? "Your unit" : "Shared work", fmtDate(shown.day || shown.at)].filter(Boolean).join(" · ")}
                  </Text>
                  {shown.note ? <Text style={{ color: "rgba(255,255,255,0.88)", fontSize: 13, fontFamily: fonts.body.regular }}>{shown.note}</Text> : null}
                </View>
                <Tap
                  onPress={() => setShownIdx((i) => (i == null ? null : (i + 1) % photos.length))}
                  disabled={photos.length <= 1}
                  accessibilityLabel="Next photo"
                  style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center", opacity: photos.length <= 1 ? 0.35 : 1 }}
                >
                  <ChevronRight size={20} color="#fff" />
                </Tap>
              </View>
            </View>
          ) : null}

          {photos.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingTop: 10 }}>
              {photos.map((p, idx) => (
                <Pressable key={p.id} onPress={() => setShownIdx(idx)}
                  style={{
                    width: 52, height: 52, borderRadius: 10, overflow: "hidden",
                    borderWidth: idx === shownIdx ? 2 : 1,
                    borderColor: idx === shownIdx ? brand.accent : "rgba(255,255,255,0.22)",
                    opacity: idx === shownIdx ? 1 : 0.55,
                  }}>
                  <Image source={src(p)} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
        </View>
      </Modal>
    </Panel>
  );
}

export default function CustomerConstructionScreen() {
  const brand = useBrand();
  const { timeline, appId, readOnly } = useCustomer();
  const qc = useQueryClient();
  const [workFilter, setWorkFilter] = useState<(typeof WORK_FILTERS)[number]>("All");
  const [disputing, setDisputing] = useState(false);
  const [reason, setReason] = useState("");

  const respond = useMutation({
    mutationFn: (decision: "Acknowledge" | "Dispute") =>
      portal.respondPossession(appId as number, decision, decision === "Dispute" ? reason.trim() : undefined),
    onSuccess: (_r, decision) => {
      toast.success(decision === "Acknowledge" ? "Possession notice acknowledged" : "Dispute submitted — our team will follow up");
      setDisputing(false); setReason("");
      qc.invalidateQueries({ queryKey: ["portal-timeline"] });
      qc.invalidateQueries({ queryKey: ["portal-needs-you"] });
      qc.invalidateQueries({ queryKey: ["portal-activity"] });
      qc.invalidateQueries({ queryKey: ["portal-applications"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't send it"),
  });

  const t = timeline.data;
  if (timeline.isLoading) return <Page><Loading /></Page>;
  if (timeline.error) return <Page><ErrorText error={timeline.error} /></Page>;

  const mine = t?.constructionProgress;
  const live = mine?.unit || null;
  const unit = t?.booking?.UnitNo || "Your booked unit";
  const scopeNote = mine?.scope === "tower"
    ? `Your unit's own progress isn't recorded yet, so this is ${mine.towerName ? `tower ${mine.towerName}` : "your tower"} as a whole.`
    : mine?.scope === "project" ? "Your unit's own progress isn't recorded yet, so this is the whole project." : null;
  const notes = t?.siteNotes || [];
  const pre = t?.prePossession;
  const preReadyCount = pre ? READINESS.filter((c) => pre.checks[c.key]).length : 0;
  const snags = t?.snags || [];
  const snagsOpen = snags.filter((x) => x.IsOpen).length;
  const notice = t?.possessionNotice;
  const handover = t?.handover;

  const filteredWorks = live
    ? live.works.filter((w) =>
        workFilter === "Completed" ? w.pct >= 100
        : workFilter === "In Progress" ? w.pct > 0 && w.pct < 100
        : true)
    : [];

  return (
    <Page onRefresh={() => timeline.refetch()}>
      <Muted>Updates for your booked unit: {unit}.</Muted>

      {handover?.ActualHandoverDate ? (
        <ActionBanner
          tone="green"
          title="Your home has been handed over"
          sub={`Handed over on ${fmtDate(handover.ActualHandoverDate)}. Welcome home!`}
        />
      ) : null}

      {notice?.Status === "Sent" ? (
        <Panel title={`Possession Notice — ${notice.NoticeNo}`} icon={FileCheck2} right={<Pill label={notice.Status} />}>
          <ActionBanner
            title="Possession Notice Requires Your Response"
            sub={[notice.OfferedDate ? `Offered for ${fmtDate(notice.OfferedDate)}` : "", notice.ResponseDeadline ? `Respond by ${fmtDate(notice.ResponseDeadline)}` : ""].filter(Boolean).join(" · ")}
            tone="gold"
          />
          <Button
            label="View Letter" kind="line" icon={FileText}
            onPress={() => openDocument(pdfPath.possessionLetter(appId as number, notice.Id), notice.NoticeNo).catch((e) => toast.error(e.message))}
          />
          {!readOnly ? (
            <View style={{ flexDirection: "row", gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Button label="Accept Possession" icon={CheckCircle2} busy={respond.isPending} onPress={() => respond.mutate("Acknowledge")} />
              </View>
              <View style={{ flex: 1 }}>
                <Button label="Raise Dispute" kind="line" icon={AlertTriangle} onPress={() => setDisputing(true)} />
              </View>
            </View>
          ) : null}
        </Panel>
      ) : null}

      {live ? (
        <Panel title={mine?.scope === "unit" ? "Your home's progress" : mine?.scope === "tower" ? "Tower progress" : "Project progress"} icon={HardHat}>
          {scopeNote ? <Muted>{scopeNote}</Muted> : null}
          <View style={{ alignItems: "center", paddingVertical: 8, gap: 10 }}>
            <Ring pct={live.pct} size={116} stroke={11} color={live.pct >= 100 ? brand.success : brand.accent}>
              <Text style={{ fontSize: 28, fontFamily: fonts.heading.semibold, color: live.pct >= 100 ? brand.success : brand.textPrimary, letterSpacing: -0.5 }}>
                {live.pct}%
              </Text>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: brand.textSecondary }}>complete</Text>
            </Ring>
            <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: brand.textSecondary, textAlign: "center" }}>
              {live.allDone
                ? "Construction complete ✓"
                : live.now.length
                ? `Underway: ${live.now.slice(0, 2).map((w) => `${w.name} ${w.pct}%`).join(" · ")}`
                : "Construction not started yet"}
              {!live.allDone && live.next ? ` · Coming next: ${live.next}` : ""}
            </Text>
          </View>
          <Bar pct={live.pct} color={live.pct >= 100 ? brand.success : brand.accent} />

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {WORK_FILTERS.map((f) => {
              const on = workFilter === f;
              return (
                <Tap key={f} onPress={() => { smoothLayout(); setWorkFilter(f); }}
                  style={{
                    paddingHorizontal: 13, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                    backgroundColor: on ? brand.accentSoft : brand.surfaceGlass,
                    borderColor: on ? brand.accentBorder : brand.border,
                  }}>
                  <Text style={{ fontSize: 12, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: on ? brand.accent : brand.textSecondary }}>{f}</Text>
                </Tap>
              );
            })}
          </ScrollView>

          {!filteredWorks.length ? <Muted>No stages match this filter.</Muted> : filteredWorks.map((w) => (
            <View key={w.name} style={{ gap: 5 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={{
                  fontSize: 13,
                  fontFamily: w.pct > 0 && w.pct < 100 ? fonts.body.semibold : fonts.body.regular,
                  color: w.pct > 0 ? brand.textPrimary : brand.textFaint,
                }}>
                  {w.pct >= 100 ? "✓ " : ""}{w.name}
                </Text>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: w.pct >= 100 ? brand.success : brand.textSecondary }}>
                  {w.pct}%
                </Text>
              </View>
              <Bar pct={w.pct} color={w.pct >= 100 ? brand.success : brand.accent} />
            </View>
          ))}
        </Panel>
      ) : (
        <Panel title="Construction Progress" icon={HardHat}>
          <Muted>Progress isn't recorded for your project yet. It will appear here as soon as the site team starts recording work.</Muted>
        </Panel>
      )}

      {t?.sitePhotos?.length && appId != null ? <SitePhotos photos={t.sitePhotos} appId={appId} /> : null}

      {notes.length ? (
        <Panel title="From the site team" icon={Megaphone}>
          {notes.map((n, i) => (
            <View key={n.Id} style={{ gap: 4 }}>
              {i ? <Divider /> : null}
              <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: brand.accent }}>
                {[fmtDate(n.UpdateDate), n.Stage, n.PercentComplete != null ? `${Number(n.PercentComplete)}% complete` : null].filter(Boolean).join(" · ")}
              </Text>
              <Text style={{ fontSize: 14, lineHeight: 20, fontFamily: fonts.body.regular, color: brand.textPrimary }}>{n.Summary}</Text>
            </View>
          ))}
        </Panel>
      ) : null}

      {mine?.feed?.length ? (
        <Panel title="Recent Updates" icon={History}>
          {mine.feed.map((f, i) => (
            <View key={`${f.at}-${i}`}>
              {i ? <Divider /> : null}
              <ListRow
                title={f.activity}
                sub={[f.work, f.room, fmtDate(f.at)].filter(Boolean).join(" · ")}
                right={f.completed ? "Completed" : f.from != null && f.to != null ? `${f.from}% → ${f.to}%` : f.to != null ? `${f.to}%` : undefined}
              />
            </View>
          ))}
        </Panel>
      ) : null}

      {notice && notice.Status !== "Sent" ? (
        <Panel title={`Possession Notice — ${notice.NoticeNo}`} icon={FileCheck2} right={<Pill label={notice.Status} />}>
          <Muted>
            {notice.OfferedDate ? `Offered for ${fmtDate(notice.OfferedDate)}` : "Offer details pending"}
            {notice.ResponseDeadline ? ` · respond by ${fmtDate(notice.ResponseDeadline)}` : ""}
          </Muted>
          <Button
            label="View Letter" kind="line" icon={FileText}
            onPress={() => openDocument(pdfPath.possessionLetter(appId as number, notice.Id), notice.NoticeNo).catch((e) => toast.error(e.message))}
          />
          {notice.Status === "Acknowledged" ? <Muted>You acknowledged this notice on {fmtDate(notice.AcknowledgedAt)}</Muted> : null}
          {notice.Status === "Disputed" ? <Muted>You disputed this notice on {fmtDate(notice.DisputedAt)}{notice.DisputeReason ? ` — ${notice.DisputeReason}` : ""}</Muted> : null}
        </Panel>
      ) : null}

      <BottomSheet open={disputing} onClose={() => setDisputing(false)} title="Dispute Possession Notice" scrollable={false}>
        <Muted>Tell us what needs attention before possession. This goes directly to our handover team.</Muted>
        <TextInput
          value={reason}
          onChangeText={setReason}
          multiline
          numberOfLines={4}
          placeholder="Describe your concern…"
          placeholderTextColor={brand.textFaint}
          style={[
            {
              borderWidth: 1, borderColor: brand.danger, borderRadius: 14, padding: 12,
              minHeight: 100, textAlignVertical: "top", color: brand.textPrimary,
              fontFamily: fonts.body.regular, fontSize: 14, backgroundColor: brand.surfaceGlass,
            },
            Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
          ]}
        />
        <View style={{ flexDirection: "row", gap: 10 }}>
          <View style={{ flex: 1 }}><Button label="Cancel" kind="line" onPress={() => setDisputing(false)} /></View>
          <View style={{ flex: 1 }}>
            <Button label="Submit Dispute" busy={respond.isPending}
              onPress={() => reason.trim() ? respond.mutate("Dispute") : toast.error("A reason is required to dispute")} />
          </View>
        </View>
      </BottomSheet>

      {pre ? (
        <Panel title="Getting ready for handover" icon={ClipboardCheck} right={<Pill label={`${preReadyCount}/${READINESS.length} ready`} />}>
          {READINESS.map((c) => (
            <View key={c.key} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              {pre.checks[c.key] ? <CheckCircle2 size={18} color={brand.success} /> : <Circle size={18} color={brand.textFaint} />}
              <Text style={{ flex: 1, fontSize: 14, fontFamily: fonts.body.regular, color: pre.checks[c.key] ? brand.textPrimary : brand.textSecondary }}>{c.label}</Text>
              <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: pre.checks[c.key] ? brand.success : brand.textFaint }}>{pre.checks[c.key] ? "Done" : "Pending"}</Text>
            </View>
          ))}
          <Divider />
          {pre.completedDate ? <Row label="Inspection done" value={fmtDate(pre.completedDate)} tone={brand.success} />
            : pre.scheduledDate ? <Row label="Inspection visit" value={fmtDate(pre.scheduledDate)} />
            : <Muted>We'll tell you the date of your inspection visit once the checks above are done.</Muted>}
        </Panel>
      ) : null}

      {snags.length ? (
        <Panel title={`Snags (${snagsOpen ? `${snagsOpen} being fixed` : "all fixed"})`} icon={Wrench}>
          <Muted>Small faults noted at the inspection. We fix each one before you move in.</Muted>
          {snags.map((x, i) => (
            <View key={x.Id}>
              {i ? <Divider /> : null}
              <ListRow title={x.Description} pill={<Pill label={x.Status.replace(/([a-z])([A-Z])/g, "$1 $2")} />}
                sub={[x.Category, `noted ${fmtDate(x.CreatedAt)}`, x.ResolvedAt ? `fixed ${fmtDate(x.ResolvedAt)}` : null].filter(Boolean).join(" · ")} />
            </View>
          ))}
        </Panel>
      ) : null}

      {handover ? (
        <Panel title={handover.ActualHandoverDate ? "Handed Over" : "Handover Scheduled"} icon={Home}>
          <Row
            label={handover.ActualHandoverDate ? "Handed over" : "Planned for"}
            value={handover.ActualHandoverDate ? fmtDate(handover.ActualHandoverDate) : handover.ScheduledDate ? fmtDate(handover.ScheduledDate) : handover.Status}
            tone={handover.ActualHandoverDate ? brand.success : undefined}
          />
        </Panel>
      ) : null}
    </Page>
  );
}
