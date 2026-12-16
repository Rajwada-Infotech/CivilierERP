// Keeps on-duty movement tracking in step with the punch state, and asks for the reason after a trip outside the
// employee's own work location (one that was not a break and not a visit to another office).
import { useEffect, useRef, useState } from "react";
import { AppState, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { BottomSheet, dialog } from "@/components/ui/Kit";
import * as Location from "expo-location";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, MapPin, MapPinOff } from "lucide-react-native";
import { api } from "@/api/employeeApi";
import { Body, Input, Key, Label, TitleText } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";
import * as Notifications from "expo-notifications";
import { endTracking, isTracking, locationAccess, startMovementTracking } from "@/services/movementTracker";
import { needsTrackingSetup, TrackingSetup, type SetupNeeds } from "@/components/TrackingSetup";


const OFF_PRESETS = ["Phone battery saver", "GPS turned off by mistake", "Phone restarted", "Network / GPS problem"];
// Work reasons (first four) are duty, not break — the server matches them (services/attendanceMovement.js WORK_REASONS).
const PRESETS = ["Site visit", "Client / vendor meeting", "Bank / government office work", "Material purchase", "Personal work", "Lunch / tea outside"];
const WORK = new Set(PRESETS.slice(0, 4));
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
const mins = (a: string, b: string) => Math.max(1, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000));

export default function MovementWatcher() {
  const qc = useQueryClient();
  const today = useQuery({ queryKey: ["today"], queryFn: api.today, staleTime: 30_000 });
  const pending = useQuery({ queryKey: ["movement-pending"], queryFn: api.movementPending, staleTime: 30_000, refetchInterval: 120_000, retry: false });
  const [denied, setDenied] = useState(false);
  // Android: after tracking starts, the one-time phone setup (battery, Autostart, Recents lock) — TrackingSetup.tsx.
  const [setup, setSetup] = useState<SetupNeeds | null>(null);
  // Before the system location prompt: why location is needed (shown only while access is missing).
  const [explain, setExplain] = useState(false);
  const [reason, setReason] = useState("");
  const [site, setSite] = useState<{ id: number; name: string } | null>(null);
  const [sitePick, setSitePick] = useState(false);
  const [siteQ, setSiteQ] = useState("");
  const isSiteVisit = reason.trim().toLowerCase() === "site visit";
  const sites = useQuery({ queryKey: ["sites"], queryFn: api.sites, staleTime: 10 * 60_000, enabled: isSiteVisit });
  const asked = useRef(false);

  // Punched in → track; punched out / not started → stop.
  const state = today.data?.state;
  const begin = async () => {
    setExplain(false);
    await Notifications.requestPermissionsAsync().catch(() => null); // for the "duty ended" notice (Android 13+)
    const ok = await startMovementTracking();
    setDenied(!ok);
    if (ok) setSetup(await needsTrackingSetup());
  };
  useEffect(() => {
    if (!state) return;
    if (state === "WORKING" || state === "ON_BREAK") {
      if (asked.current) return;
      asked.current = true;
      (async () => {
        if (await isTracking()) { setSetup(await needsTrackingSetup()); return; }
        if ((await locationAccess()) !== "all") setExplain(true); // explain first, then the system prompt
        else void begin();
      })();
    } else {
      asked.current = false;
      // Closed without the app's own Punch Out (web, HR, automatic punch-out): stop and tell the employee.
      void endTracking("closed");
    }
  }, [state]);

  // Location switched off while on duty: checked every 20 s and whenever the app comes to the front; each change is
  // sent once (off → opens a "location off" spell the employee must explain; on → closes it).
  const lastSent = useRef<boolean | null>(null);
  const onDuty = state === "WORKING" || state === "ON_BREAK";
  useEffect(() => {
    if (!onDuty) { lastSent.current = null; return; }
    let alive = true;
    const check = async () => {
      let on = false;
      try {
        const [svc, perm] = await Promise.all([Location.hasServicesEnabledAsync(), Location.getForegroundPermissionsAsync()]);
        on = svc && perm.status === "granted";
      } catch { on = false; }
      if (!alive || on === lastSent.current) return;
      try {
        const r = await api.locationStatus(on);
        lastSent.current = on;
        qc.setQueryData(["movement-pending"], { pending: r.pending });
      } catch { /* offline — try on the next check */ }
    };
    check();
    const t = setInterval(check, 20_000);
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") check(); });
    return () => { alive = false; clearInterval(t); sub.remove(); };
  }, [onDuty, qc]);

  // Back in the app → check for a trip that needs its reason.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => { if (s === "active") qc.invalidateQueries({ queryKey: ["movement-pending"] }); });
    return () => sub.remove();
  }, [qc]);

  const send = useMutation({
    mutationFn: (v: { id: number; reason: string; siteId?: number }) => api.movementReason(v.id, v.reason, v.siteId),
    onSuccess: (r) => { qc.setQueryData(["movement-pending"], r); setReason(""); setSite(null); qc.invalidateQueries({ queryKey: ["today"] }); },
  });
  const skip = useMutation({
    mutationFn: (id: number) => api.movementSkip(id),
    onSuccess: (r) => { qc.setQueryData(["movement-pending"], r); setReason(""); },
  });
  const askSkip = (id: number) => dialog.show(
    "Skip the reason?",
    "Without a reason this record is marked and highlighted for HR and Super Admin. It may be treated as unexplained absence from work.",
    [{ text: "Give reason", style: "cancel" }, { text: "Skip anyway", style: "destructive", onPress: () => skip.mutate(id) }],
  );

  const trip = pending.data?.pending?.[0];
  // Reasons and their category (Work / Snap) come from HR's list (Setup > Snap Types); the built-in list is the fallback.
  const reasonsQ = useQuery({ queryKey: ["movement-reasons"], queryFn: api.movementReasons, staleTime: 10 * 60_000, enabled: !!trip, retry: false });
  const reasons = reasonsQ.data?.reasons?.length ? reasonsQ.data.reasons : PRESETS.map((r) => ({ reason: r, category: WORK.has(r) ? "Work" : "Snap" }));
  const workSet = new Set(reasons.filter((r) => r.category === "Work").map((r) => r.reason));
  if (trip) {
    const lostApp = trip.kind === "TrackingLost";
    const off = trip.kind === "LocationOff" || lostApp;
    const stillOff = off && !trip.returnedAt && !lostApp;
    return (
      <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => {}}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, backgroundColor: "#000000aa", justifyContent: "center", padding: 20 }}>
          <View style={{ backgroundColor: S.paper, borderWidth: 1, borderColor: S.ink, borderTopWidth: 5, borderTopColor: S.red, maxHeight: "85%" }}>
            <View style={{ padding: 18, gap: 8, borderBottomWidth: 1, borderBottomColor: S.ruleSoft }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {off ? <MapPinOff size={16} color={S.red} /> : <MapPin size={16} color={S.red} />}
                <Label color={S.red}>{lostApp ? "Tracking stopped" : off ? "Location turned off" : "You were outside your office"}</Label>
              </View>
              <TitleText size={20}>{lostApp ? "Where were you during this time?" : off ? "Why is your location off?" : "Why did you go out?"}</TitleText>
              <Body size={12.5} color={S.graphite}>
                {lostApp
                  ? `No location was recorded from ${time(trip.leftAt)}${trip.returnedAt ? ` to ${time(trip.returnedAt)} (${mins(trip.leftAt, trip.returnedAt)} min)` : ""} while you were on duty. A work reason counts as working time; any other reason, or none, counts as snap. Keep Civilier open in the background (don't swipe it away).`
                  : off
                  ? stillOff
                    ? `Your location is off since ${time(trip.leftAt)} while you are on duty. Turn it back on and give the reason. HR sees this.`
                    : `Location was off from ${time(trip.leftAt)} to ${time(trip.returnedAt!)} (${mins(trip.leftAt, trip.returnedAt!)} min) while on duty. HR sees this reason.`
                  : `Left at ${time(trip.leftAt)}, back at ${time(trip.returnedAt!)} (${mins(trip.leftAt, trip.returnedAt!)} min) without taking a snap. HR sees this reason.`}
              </Body>
              {stillOff && <Key label="Turn on location" onPress={() => Location.enableNetworkProviderAsync().catch(() => {})} />}
            </View>
            <ScrollView contentContainerStyle={{ padding: 18, gap: 12 }} keyboardShouldPersistTaps="handled">
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {(off && !lostApp ? OFF_PRESETS : reasons.map((r) => r.reason)).map((p) => (
                  <Pressable key={p} onPress={() => { setReason(p); if (p !== "Site visit") setSite(null); }} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, backgroundColor: reason === p ? S.accent : S.surface }}>
                    <Body size={12.5} weight="medium" color={reason === p ? S.onAccent : S.ink}>{p}</Body>
                  </Pressable>
                ))}
              </View>
              {isSiteVisit ? (
                <View style={{ gap: 6 }}>
                  <Label>Which site?</Label>
                  <Pressable onPress={() => setSitePick(true)} accessibilityRole="button"
                    style={{ minHeight: 48, borderRadius: 14, backgroundColor: S.surface, paddingHorizontal: 14, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Body size={14} color={site ? S.ink : S.faint}>{site ? site.name : "Select the site"}</Body>
                    <ChevronDown size={16} color={S.graphite} />
                  </Pressable>
                </View>
              ) : (
                <Input value={reason} onChangeText={(t) => { setReason(t); setSite(null); }} placeholder="Or write the reason" maxLength={500} multiline />
              )}
              {(!off || lostApp) && (
                <Body size={12} color={S.graphite}>
                  {[...workSet].some((w) => reason.trim() === w) ? "Work — counted as working time." : reason.trim() ? "Counted as snap (not on the work list)." : `Work reasons: ${[...workSet].join(", ")}. Anything else counts as snap.`}
                </Body>
              )}
              {send.isError && <Body size={12} color={S.red}>{(send.error as Error).message}</Body>}
            </ScrollView>
            <View style={{ flexDirection: "row", gap: 10, padding: 14, borderTopWidth: 1, borderTopColor: S.ruleSoft }}>
              <Key label="Skip" onPress={() => askSkip(trip.movementId)} disabled={skip.isPending} style={{ flex: 1 }} />
              <Key tone="ink" label={send.isPending ? "Saving…" : "Submit reason"} disabled={reason.trim().length < 3 || send.isPending || (isSiteVisit && !site)}
                onPress={() => send.mutate({ id: trip.movementId, reason: reason.trim(), siteId: isSiteVisit ? site?.id : undefined })} style={{ flex: 2 }} />
            </View>
          </View>
        </KeyboardAvoidingView>
        <BottomSheet open={sitePick} onClose={() => setSitePick(false)}>
              <TitleText size={18}>Which site did you visit?</TitleText>
              <Input value={siteQ} onChangeText={setSiteQ} placeholder="Search sites" autoCorrect={false} />
              <View>
                {sites.isLoading ? <Body color={S.graphite}>Loading sites…</Body> : sites.isError ? <Body color={S.red}>{(sites.error as Error).message}</Body> : (
                  (sites.data ?? []).filter((x) => x.name.toLowerCase().includes(siteQ.trim().toLowerCase())).map((x) => (
                    <Pressable key={x.id} onPress={() => { setSite(x); setSitePick(false); setSiteQ(""); }}
                      style={{ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: S.ruleSoft, flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Body size={14} weight={site?.id === x.id ? "semibold" : "regular"}>{x.name}</Body>
                      {site?.id === x.id && <Check size={16} color={S.accent} />}
                    </Pressable>
                  ))
                )}
                {!sites.isLoading && !(sites.data ?? []).some((x) => x.name.toLowerCase().includes(siteQ.trim().toLowerCase())) && (
                  <Body color={S.graphite}>No site matches "{siteQ}".</Body>
                )}
              </View>
        </BottomSheet>
      </Modal>
    );
  }

  if (explain) {
    return (
      <Modal visible transparent animationType="fade" onRequestClose={() => setExplain(false)}>
        <View style={{ flex: 1, backgroundColor: "#000000aa", justifyContent: "center", padding: 20 }}>
          <View style={{ backgroundColor: S.paper, borderRadius: 22, padding: 18, gap: 12 }}>
            <Label>Location while you are on duty</Label>
            <Body size={13}>{"Civilier records your location only between Punch In and Punch Out, to log office visits, trips outside the office and time away (counted as break).\n\nOn the next screens choose \"While using the app\", then \"Allow all the time\" — so it keeps working with the screen locked or the app in the background. A notification shows whenever tracking is on, and it stops at Punch Out."}</Body>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Key label="Not now" onPress={() => { setExplain(false); setDenied(true); }} style={{ flex: 1 }} />
              <Key tone="ink" label="Continue" onPress={() => void begin()} style={{ flex: 2 }} />
            </View>
          </View>
        </View>
      </Modal>
    );
  }

  if (setup) return <TrackingSetup needs={setup} onClose={() => setSetup(null)} />;

  if (denied) {
    return (
      <Modal visible transparent animationType="fade" onRequestClose={() => setDenied(false)}>
        <View style={{ flex: 1, backgroundColor: "#000000aa", justifyContent: "center", padding: 20 }}>
          <View style={{ backgroundColor: S.paper, borderWidth: 1, borderColor: S.ink, padding: 18, gap: 12 }}>
            <Label color={S.red}>Location access needed</Label>
            <Body size={13}>Without location "All the time", your trips and office visits while on duty are not recorded, and HR sees "Tracking stopped". Allow it in phone Settings → Apps → Civilier → Permissions → Location.</Body>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Key label="Later" onPress={() => setDenied(false)} style={{ flex: 1 }} />
              <Key label="Open Settings" onPress={() => Linking.openSettings()} style={{ flex: 1 }} />
              <Key tone="ink" label="Try again" onPress={() => void begin()} style={{ flex: 1 }} />
            </View>
          </View>
        </View>
      </Modal>
    );
  }
  return null;
}
