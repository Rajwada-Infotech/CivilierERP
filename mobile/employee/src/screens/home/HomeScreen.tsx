// Home: today's punch card. In / Out need a live photo and the device location (the backend refuses them otherwise);
// every time is the server's clock. Break start asks for a reason from the break rules HR set.
import { useEffect, useState } from "react";
import { ActivityIndicator, AppState, Image, Linking, Modal, Pressable, Text, View, StyleSheet } from "react-native";
import { dialog, ListRow, MetricStrip } from "@/components/ui/Kit";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "@react-navigation/native";
import { Bell, Coffee, LogIn, LogOut, Play } from "lucide-react-native";
import { api, type BreakType, type MissedPunchOut, type TodayState } from "@/api/employeeApi";
import { endTracking } from "@/services/movementTracker";
import { checkPreciseLocation, currentPosition, EvidenceError, type LocationCheck } from "@/services/evidence";
import { CameraCapture } from "@/components/CameraCapture";
import { Screen } from "@/components/Screen";
import { Body, Field, Input, Key, Label, Notice, Panel, Skel } from "@/components/sheet/Sheet";
import { colors, sheet as S } from "@/theme/colors";
import HomeDashboard from "./HomeDashboard";
import { useNotices } from "./NoticesPanel";
import { fonts } from "@/theme/fonts";
import { clock, fmtDate, fmtDur, fmtTime } from "@/utils/format";

const STATE_LABEL = { NOT_STARTED: "Not punched in", WORKING: "Working", ON_BREAK: "On break", COMPLETED: "Day complete" } as const;

/** Seconds since the server's reading, ticking every second. */
function useTicker(base: number | null | undefined, serverNow: string | undefined, running: boolean) {
  const [, setT] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setT((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [running]);
  if (base == null || !serverNow) return null;
  return running ? base + (Date.now() - new Date(serverNow).getTime()) / 1000 : base;
}

function BreakPicker({ open, types, onClose, onPick }: { open: boolean; types: BreakType[]; onClose: () => void; onPick: (t: string, note: string) => void }) {
  const [type, setType] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const rule = types.find((t) => t.type === type);
  useEffect(() => { if (open) { setType(types[0]?.type ?? null); setNote(""); } }, [open, types]);
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: "#00000088", justifyContent: "flex-end" }}>
        <Pressable onPress={() => {}} style={{ backgroundColor: S.paper, padding: 16, gap: 14, borderTopWidth: 1, borderColor: S.ink }}>
          <Label color={S.ink}>Start a break</Label>
          {types.map((t) => (
            <Pressable key={t.type} onPress={() => setType(t.type)}
              style={{ borderWidth: 1, borderColor: type === t.type ? S.ink : S.rule, backgroundColor: type === t.type ? S.blueWash : "transparent", padding: 12, gap: 2 }}>
              <Body weight="semibold">{t.type}</Body>
              <Body size={11.5} color={S.graphite}>
                {t.allowedMinutes != null ? `${t.allowedMinutes} min allowed` : "No time limit"} · {t.deduct ? "taken off working time" : "counts as work"}
              </Body>
            </Pressable>
          ))}
          {rule?.requiresNote && (
            <Field label="Reason" required>
              <Input value={note} onChangeText={setNote} placeholder="Why are you taking this break?" maxLength={300} />
            </Field>
          )}
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Key label="Cancel" onPress={onClose} style={{ flex: 1 }} />
            <Key tone="ink" label="Start break" disabled={!type || (!!rule?.requiresNote && note.trim().length < 3)} onPress={() => type && onPick(type, note.trim())} style={{ flex: 1 }} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** Not punched out on an earlier day: the server set Out to the last time GPS saw them at work; ask why before Punch In. */
function MissedOutSheet({ missed, onClose, onSaved }: { missed: MissedPunchOut | null; onClose: () => void; onSaved: (s: TodayState) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (missed) { setReason(""); setErr(null); } }, [missed?.attendanceId]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (!missed) return;
    setBusy(true);
    setErr(null);
    try { onSaved(await api.missedOutReason(missed.attendanceId, reason.trim())); }
    catch (e) { setErr(e instanceof Error ? e.message : "Couldn't save the reason."); }
    finally { setBusy(false); }
  };
  return (
    <Modal visible={!!missed} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: "#00000088", justifyContent: "flex-end" }}>
        <Pressable onPress={() => {}} style={{ backgroundColor: S.paper, padding: 16, gap: 14, borderTopWidth: 1, borderColor: S.ink }}>
          <Label color={S.ink}>You didn't punch out on {missed ? fmtDate(missed.date) : ""}</Label>
          <Body size={13}>
            In {fmtTime(missed?.inTime)} · Out was recorded automatically as {fmtTime(missed?.outTime)}, the last time your location showed you at work. HR can see this day and correct it.
          </Body>
          <Field label="Why didn't you punch out?" required>
            <Input value={reason} onChangeText={setReason} placeholder="e.g. Forgot to punch out, left at 7 pm" maxLength={500} multiline />
          </Field>
          {err && <Notice>{err}</Notice>}
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Key label="Cancel" onPress={onClose} style={{ flex: 1 }} />
            <Key tone="ink" label={busy ? "Saving…" : "Save & punch in"} disabled={busy || reason.trim().length < 5} onPress={save} style={{ flex: 1 }} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const wd = (d: string) => WD[new Date(`${d}T00:00:00Z`).getUTCDay()];

/** Today is the chosen week off: move it to a later day this week, or give it up for the week, before punching in. */
function WeekOffTodaySheet({ weekOff, onClose, onChanged }: { weekOff: { date: string; weekStart: string } | null; onClose: () => void; onChanged: (s: TodayState) => void }) {
  const qc = useQueryClient();
  const wo = useQuery({ queryKey: ["week-off"], queryFn: api.weekOff, enabled: !!weekOff });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const week = wo.data?.weeks.find((w) => w.weekStart === weekOff?.weekStart);
  const later = (week?.days ?? []).filter((d) => weekOff && d > weekOff.date && !wo.data?.blocked?.[d]);
  const run = async (key: string, change: () => Promise<unknown>) => {
    setBusy(key);
    setErr(null);
    try {
      await change();
      qc.invalidateQueries({ queryKey: ["week-off"] });
      qc.invalidateQueries({ queryKey: ["month"] });
      onChanged(await api.today());
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't change your week off.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal visible={!!weekOff} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: "#00000088", justifyContent: "flex-end" }}>
        <Pressable onPress={() => {}} style={{ backgroundColor: S.paper, padding: 16, gap: 14, borderTopWidth: 1, borderColor: S.ink }}>
          <Label color={S.ink}>Today ({weekOff ? `${wd(weekOff.date)}, ${fmtDate(weekOff.date)}` : ""}) is your week off</Label>
          <Body size={13}>A day can't be both your week off and a working day. To punch in today, move this week's week off to another day, or give it up for this week.</Body>
          {wo.isLoading ? <Skel h={40} /> : (
            <View style={{ gap: 8 }}>
              <Label>Move my week off to</Label>
              {later.length ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {later.map((d) => (
                    <Key key={d} label={busy === d ? "Saving…" : `${wd(d)}, ${fmtDate(d)}`} disabled={!!busy} onPress={() => run(d, () => api.setWeekOff(d))} />
                  ))}
                </View>
              ) : <Body size={12.5} color={S.graphite}>No other day is free this week.</Body>}
            </View>
          )}
          {err && <Notice>{err}</Notice>}
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Key label="Cancel" onPress={onClose} style={{ flex: 1 }} />
            <Key tone="ink" label={busy === "none" ? "Saving…" : "No week off this week"} disabled={!!busy || wo.isLoading}
              onPress={() => weekOff && run("none", () => api.clearWeekOff(weekOff.weekStart))} style={{ flex: 1 }} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** What Punch In has to ask first: week off today → missed punch-out reason → the camera. */
const punchInStep = (s?: TodayState | null): "weekoff" | "missed" | "in" => (s?.weekOffToday ? "weekoff" : s?.missedPunchOut ? "missed" : "in");

export default function HomeScreen() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, staleTime: 10 * 60_000 });
  const today = useQuery({ queryKey: ["today"], queryFn: api.today, refetchInterval: 60_000 });
  const types = useQuery({ queryKey: ["break-types"], queryFn: api.breakTypes, staleTime: 10 * 60_000 });
  const face = useQuery({ queryKey: ["face"], queryFn: api.face, staleTime: 60_000 });
  const nav = useNavigation<{ navigate: (name: string) => void }>();
  const notices = useNotices();
  const unread = (notices.data ?? []).filter((n) => !n.IsRead).length;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [ask, setAsk] = useState<"weekoff" | "missed" | null>(null);

  const done = (s: TodayState) => { qc.setQueryData(["today"], s); qc.invalidateQueries({ queryKey: ["month"] }); setError(null); };
  const fail = (e: unknown) => {
    setError(e instanceof Error ? e.message : "Couldn't update today's attendance.");
    if (e instanceof EvidenceError && e.settings) {
      dialog.show("Location needed", e.message, [{ text: "Not now", style: "cancel" }, { text: "Open Settings", onPress: () => Linking.openSettings() }]);
    }
  };

  // Precise location is required to punch: checked on open and whenever the app comes back from Settings.
  const [loc, setLoc] = useState<LocationCheck>({ ok: true });
  useEffect(() => {
    const check = () => { checkPreciseLocation().then(setLoc).catch(() => setLoc({ ok: true })); };
    check();
    const sub = AppState.addEventListener("change", (st) => { if (st === "active") check(); });
    return () => sub.remove();
  }, []);

  // Punch: location first (a GPS problem shows before the camera), then the in-app camera, then send.
  const [camFor, setCamFor] = useState<"in" | "out" | null>(null);
  const [pos, setPos] = useState<Awaited<ReturnType<typeof currentPosition>> | null>(null);
  const punch = async (kind: "in" | "out") => {
    setError(null);
    setBusy("Getting your location…");
    try {
      setPos(await currentPosition());
      setCamFor(kind);
    } catch (e) {
      fail(e instanceof EvidenceError ? e : e);
    } finally {
      setBusy(null);
    }
  };
  const sendPunch = async (photo: string) => {
    const kind = camFor;
    setCamFor(null);
    if (!kind || !pos) return;
    setBusy(kind === "in" ? "Verifying face and location…" : "Verifying face and location…");
    try {
      const ev = { photo, ...pos };
      if (kind === "in") done(await api.punchIn(ev));
      else { const r = await api.punchOut(ev); await endTracking("punchOut"); done(r); } // stop the service at once
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };
  // Punch In first clears what the server would refuse it for: today being the week off, then a missed punch-out reason.
  const next = (s?: TodayState | null) => { const st = punchInStep(s); if (st === "in") punch("in"); else setAsk(st); };
  const startIn = () => next(today.data);
  const stepDone = (s: TodayState) => {
    done(s);
    setAsk(null);
    setTimeout(() => next(s), 300); // let one sheet close before the next opens
  };
  const breakStart = useMutation({ mutationFn: (v: { t: string; n: string }) => api.breakStart(v.t, v.n), onSuccess: done, onError: fail });
  const breakStop = useMutation({ mutationFn: api.breakStop, onSuccess: done, onError: fail });

  const d = today.data;
  const cur = d?.current ?? null;
  const running = d?.state === "WORKING" || d?.state === "ON_BREAK";
  const net = useTicker(cur?.live?.netSeconds ?? cur?.netSeconds, d?.serverNow, d?.state === "WORKING");
  const openBreak = cur?.breaks.find((b) => b.open);
  const breakNow = useTicker(openBreak ? (new Date(d!.serverNow).getTime() - new Date(openBreak.start).getTime()) / 1000 : null, d?.serverNow, d?.state === "ON_BREAK");

  const confirmOut = () =>
    dialog.show("Punch out?", "Your day ends now. Out can be recorded only once.", [
      { text: "Cancel", style: "cancel" },
      { text: "Punch out", style: "destructive", onPress: () => punch("out") },
    ]);

  return (
    <Screen refreshing={today.isRefetching} onRefresh={() => { qc.invalidateQueries(); }}>
      {/* Greeting: photo, name, and the notice bell. */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingTop: 4, minHeight: 52 }}>
        <Pressable onPress={() => nav.navigate("Profile")} accessibilityRole="button" accessibilityLabel="Open profile and settings"
          style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12 }}>
        {me.data?.Photo ? (
          <Image source={{ uri: me.data.Photo.startsWith("data:") ? me.data.Photo : `data:image/jpeg;base64,${me.data.Photo}` }} style={{ width: 48, height: 48, borderRadius: 24 }} />
        ) : (
          <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: S.accent, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: S.onAccent, fontFamily: fonts.heading.semibold, fontSize: 18 }}>{(me.data?.EmployeeName ?? "?").slice(0, 1)}</Text>
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Body size={12.5} color={S.graphite}>Welcome back,</Body>
          <Text numberOfLines={1} style={{ fontFamily: fonts.heading.semibold, fontSize: 19, color: S.ink }}>{me.data?.EmployeeName ?? d?.employee.name ?? "…"}</Text>
        </View>
        </Pressable>
        <Pressable onPress={() => nav.navigate("Notices")} accessibilityRole="button" accessibilityLabel={unread ? `Notices, ${unread} new` : "Notices"} hitSlop={8}
          style={{ width: 48, height: 48, flexShrink: 0, borderRadius: 24, backgroundColor: S.paper, borderWidth: StyleSheet.hairlineWidth, borderColor: S.line15,
            alignItems: "center", justifyContent: "center" }}>
          <Bell size={21} color={S.ink} />
          {unread > 0 && (
            <View style={{ position: "absolute", top: -3, right: -3, minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, borderWidth: 2, borderColor: colors.background, backgroundColor: S.red, alignItems: "center", justifyContent: "center" }}>
              <Text allowFontScaling={false} style={{ color: "#ffffff", fontFamily: fonts.body.bold, fontSize: 10, lineHeight: 12 }}>{unread > 99 ? "99+" : unread}</Text>
            </View>
          )}
        </Pressable>
      </View>

      {/* Duty card: today, status, the running clock and In / Out / Breaks — on the accent. */}
      <View style={{ borderRadius: 28, backgroundColor: S.accent, padding: 20, gap: 16 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Body size={12} color={S.onAccent} style={{ opacity: 0.75 }}>{d ? fmtDate(d.today) : "Today"}</Body>
            <Text numberOfLines={1} style={{ fontFamily: fonts.heading.semibold, fontSize: 16, color: S.onAccent, marginTop: 2 }}>
              {[me.data?.Designation, me.data?.Department].filter(Boolean).join(" · ") || me.data?.EmployeeCode || "Have a good day"}
            </Text>
          </View>
          {d && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: `${S.onAccent}1f` }}>
              <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: d.state === "WORKING" ? "#2f9e62" : d.state === "ON_BREAK" ? "#c08a2b" : S.onAccent, opacity: d.state === "NOT_STARTED" || d.state === "COMPLETED" ? 0.5 : 1 }} />
              <Text style={{ fontFamily: fonts.body.semibold, fontSize: 11.5, color: S.onAccent }}>{STATE_LABEL[d.state]}</Text>
            </View>
          )}
        </View>
        {today.isLoading ? <Skel h={46} w="60%" /> : d ? (
          <View>
            <Text style={{ fontFamily: fonts.body.medium, fontSize: 12, color: S.onAccent, opacity: 0.75 }}>{d.state === "ON_BREAK" ? `On ${openBreak?.type ?? "break"}` : "Net working time"}</Text>
            <Text style={{ color: S.onAccent, fontFamily: fonts.heading.semibold, fontSize: 44, letterSpacing: -1, fontVariant: ["tabular-nums"] }}>
              {d.state === "ON_BREAK" ? clock(breakNow ?? 0) : net != null ? clock(net) : "00:00:00"}
            </Text>
            {d.state === "ON_BREAK" && openBreak?.type && (
              <Body size={12} color={S.onAccent} style={{ opacity: 0.8 }}>
                {openBreak.allowedSeconds != null ? `${fmtDur(openBreak.allowedSeconds)} allowed · ` : "No limit · "}work paused at {fmtDur(cur?.live?.netSeconds)}
              </Body>
            )}
          </View>
        ) : null}
        {d && (
          <View style={{ marginHorizontal: -12 }}>
            <MetricStrip onAccent items={[
              { label: "In", value: fmtTime(cur?.inTime) },
              { label: "Out", value: fmtTime(cur?.outTime) },
              { label: "Breaks", value: fmtDur(cur?.live?.breakSeconds ?? cur?.breakSeconds ?? 0) },
            ]} />
          </View>
        )}
      </View>

      {face.data && face.data.required && !face.data.exempt && face.data.state !== "Active" && (
        <Pressable onPress={() => nav.navigate("FaceRegistration")}>
          <Notice tone={face.data.state === "Pending" ? "ink" : "red"}>
            {face.data.state === "Pending" ? "Your face registration is waiting for HR approval. Punches need it approved." : "Register your face to punch In / Out — tap here."}
          </Notice>
        </Pressable>
      )}

      {today.isError && <Notice>{(today.error as Error).message}</Notice>}
      {d && (
        <View style={{ gap: 12 }}>
          {d.state === "ON_BREAK" && openBreak?.allowedSeconds != null && (breakNow ?? 0) > openBreak.allowedSeconds && (
            <Notice>Break over the allowed time by {fmtDur((breakNow ?? 0) - openBreak.allowedSeconds)}</Notice>
          )}
          {d.weekOffToday && <Notice tone="ink">Today is your week off. To work today, Punch In will ask you to move your week off to another day.</Notice>}
          {d.missedPunchOut && (
            <Notice>You didn't punch out on {fmtDate(d.missedPunchOut.date)} — Out was recorded as {fmtTime(d.missedPunchOut.outTime)}. You'll be asked why when you punch in.</Notice>
          )}
          {!loc.ok && (d.allowed.in || d.allowed.out) && (
            <View style={{ borderRadius: 18, backgroundColor: S.redWash, padding: 14, gap: 8 }}>
              <Body size={13.5} weight="semibold" color={S.red}>Precise location is off</Body>
              <Body size={12.5} color={S.ink2}>{loc.message} Punch In / Out needs it.</Body>
              {loc.settings && <Key label="Open Settings" onPress={() => Linking.openSettings()} style={{ alignSelf: "flex-start" }} />}
            </View>
          )}
          {error && <Notice>{error}</Notice>}
          {busy ? (
            <View style={{ flexDirection: "row", gap: 10, alignItems: "center", justifyContent: "center", minHeight: 50, borderRadius: 999, backgroundColor: S.paper }}>
              <ActivityIndicator color={S.ink} /><Body>{busy}</Body>
            </View>
          ) : (
            <>
              {d.allowed.in && <Key tone="ink" label="Punch In" icon={<LogIn size={17} color={S.onAccent} />} onPress={startIn} disabled={!loc.ok} />}
              {(d.allowed.breakStart || d.allowed.out) && (
                <View style={{ flexDirection: "row", gap: 10 }}>
                  {d.allowed.breakStart && <Key label="Break" icon={<Coffee size={16} color={S.ink} />} onPress={() => setPicker(true)} disabled={breakStart.isPending} style={{ flex: 1 }} />}
                  {d.allowed.out && <Key tone="red" label="Punch Out" icon={<LogOut size={16} color="#ffffff" />} onPress={confirmOut} disabled={!loc.ok} style={{ flex: 1 }} />}
                </View>
              )}
              {d.allowed.breakStop && <Key tone="ink" label="End break" icon={<Play size={16} color={S.onAccent} />} onPress={() => breakStop.mutate()} disabled={breakStop.isPending} />}
            </>
          )}
          {cur && (d.state !== "NOT_STARTED") && (
            <Body size={12} color={S.graphite} style={{ textAlign: "center" }}>
              Official out {fmtDur(cur.officialSeconds)} · Extra <Body size={12} color={cur.extraSeconds > 0 ? S.red : S.graphite}>{fmtDur(cur.extraSeconds)}</Body>
              {cur.inLocation ? ` · In location saved${cur.inLocation.accuracyM != null ? ` (±${Math.round(cur.inLocation.accuracyM)} m)` : ""}` : ""}
            </Body>
          )}
          {d.state === "ON_BREAK" && <Body size={12} color={S.graphite} style={{ textAlign: "center" }}>End the break before punching out.</Body>}
          {d.state === "COMPLETED" && <Body size={12.5} color={S.graphite} style={{ textAlign: "center" }}>Today's attendance is complete · worked {fmtDur(cur?.netSeconds)}</Body>}
          {!running && d.state === "NOT_STARTED" && <Body size={12} color={S.graphite} style={{ textAlign: "center" }}>Punch In takes a live photo and your current location.</Body>}
        </View>
      )}

      {!!cur?.breaks.length && (
        <Panel title={`Breaks today · ${cur.breaks.length}`} icon={<Coffee size={14} color={S.ink} />}>
          {cur.breaks.map((b, i) => (
            <ListRow key={b.breakId} last={i === cur.breaks.length - 1}
              title={`${b.type}${b.note ? ` · ${b.note}` : ""}`}
              sub={`${fmtTime(b.start)} – ${b.open ? "running" : fmtTime(b.end)}`}
              trail={<View style={{ alignItems: "flex-end" }}>
                <Body weight="semibold">{b.open ? "…" : fmtDur(b.seconds)}</Body>
                {b.overSeconds > 0 && <Body size={11.5} color={S.red}>+{fmtDur(b.overSeconds)}</Body>}
              </View>} />
          ))}
        </Panel>
      )}

      <HomeDashboard />

      <CameraCapture open={!!camFor} title={camFor === "in" ? "Punch In" : "Punch Out"} hint="Look straight at the camera — your face is checked against your registered face."
        onClose={() => setCamFor(null)} onPhoto={sendPunch} />

      <WeekOffTodaySheet weekOff={ask === "weekoff" ? d?.weekOffToday ?? null : null} onClose={() => setAsk(null)} onChanged={stepDone} />
      <MissedOutSheet missed={ask === "missed" ? d?.missedPunchOut ?? null : null} onClose={() => setAsk(null)} onSaved={stepDone} />

      <BreakPicker open={picker} types={types.data ?? []} onClose={() => setPicker(false)}
        onPick={(t, n) => { setPicker(false); breakStart.mutate({ t, n }); }} />
    </Screen>
  );
}
