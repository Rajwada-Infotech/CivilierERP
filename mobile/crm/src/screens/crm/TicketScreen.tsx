// Service Ticket Detail — Apple iOS HIG redesign & full backend workflow parity.
// Supports Assign / Reassign (Open, Assigned, InProgress, Reopened), Priority updates, Start Work,
// Resolve (with notes), Close (with optional 1-5 Customer Rating & Feedback), and Reopen (with audit reason).
import { useState } from "react";
import { Modal, Pressable, Text, TextInput, View } from "react-native";
import { KeyboardAvoid, KeyboardScrollView } from "@/components/KeyboardAvoid";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRoute, type RouteProp } from "@react-navigation/native";
import { AlertCircle, Check, CheckCircle2, Clock, Flag, Play, RotateCcw, Star, UserPlus, X, XCircle } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import {
  TICKET_PRIORITIES,
  closeServiceTicket,
  getAssignableStaff,
  getServiceTicket,
  markTicketInProgress,
  reopenServiceTicket,
  resolveServiceTicket,
  updateServiceTicket,
  type TicketPriority,
} from "@/api/serviceTicketApi";
import { OptionPickerModal } from "@/components/OptionPicker";
import { toast } from "@/components/Toast";
import type { MainStackParamList } from "@/navigation/MainStack";
import { material } from "@/theme/colors";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { NotePrompt } from "./CrmForms";
import { useCrmOpen } from "./CrmRegisterScreen";
import { ActionKey, ContactKeys, DOMAIN_TONE, Empty, ErrorText, Kv, LinkRow, Loading, Page, Pill, Section, fmtDate, joinDot, words, useCardStyle } from "./ui";
import { TicketBarcode, TicketPassShell } from "@/components/TicketPass";

const PRIORITY_DARK: Record<string, string> = { Urgent: "#FF453A", High: "#FF9F0A", Normal: "#0A84FF", Low: "#8E8E93" };
const PRIORITY_LIGHT: Record<string, string> = { Urgent: "#D70015", High: "#B25000", Normal: "#0066CC", Low: "#636366" };

const STAGES = [
  { key: "Open", label: "Open" },
  { key: "Assigned", label: "Assigned" },
  { key: "InProgress", label: "In Progress" },
  { key: "Resolved", label: "Resolved" },
  { key: "Closed", label: "Closed" },
] as const;

function slaCountdown(dueIso: string | null | undefined, closed: boolean): { text: string; overdue: boolean } | null {
  if (!dueIso) return null;
  if (closed) return { text: fmtDate(dueIso), overdue: false };
  const diffMs = new Date(dueIso).getTime() - Date.now();
  const hrs = Math.round(Math.abs(diffMs) / 3_600_000);
  if (diffMs < 0) {
    const label = hrs >= 24 ? `${Math.round(hrs / 24)}d overdue` : `${Math.max(1, hrs)}h overdue`;
    return { text: `${fmtDate(dueIso)} · ${label}`, overdue: true };
  }
  const rem = hrs >= 48 ? `${Math.round(hrs / 24)}d left` : `${Math.max(1, hrs)}h left`;
  return { text: `${fmtDate(dueIso)} · ${rem}`, overdue: false };
}

export default function TicketScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmTicket">>();
  const id = params.ticketId;
  const qc = useQueryClient();
  const { canAccessPage, canDoAction } = useAuth();
  const open = useCrmOpen();
  const canEdit = canDoAction("crm-service-tickets", "edit");

  const q = useQuery({
    queryKey: ["crm-ticket", id],
    queryFn: () => getServiceTicket(id),
    enabled: canAccessPage("crm-service-tickets"),
  });
  const staffQ = useQuery({
    queryKey: ["sa-users"],
    queryFn: getAssignableStaff,
    staleTime: 5 * 60_000,
    enabled: canEdit,
  });

  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<null | "assign" | "priority">(null);
  const [prompt, setPrompt] = useState<"resolve" | "reopen" | null>(null);
  const [closeModal, setCloseModal] = useState(false);
  const [rating, setRating] = useState<number>(0);
  const [feedback, setFeedback] = useState("");

  const run = async (fn: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      ["crm-ticket", "crm", "crm-booking-tickets", "maint-service-requests", "crm-dashboard"].forEach((k) =>
        qc.invalidateQueries({ queryKey: [k] }),
      );
      setPrompt(null);
      setPicker(null);
      setCloseModal(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!canAccessPage("crm-service-tickets")) {
    return (
      <Page>
        <Empty text="You don't have a right on Service Tickets." />
      </Page>
    );
  }

  const t = q.data;
  const st = t?.Status;
  const isClosedOrResolved = st === "Resolved" || st === "Closed";
  const sla = slaCountdown(t?.SlaDueDate, isClosedOrResolved);
  const pTone = (b.isDark ? PRIORITY_DARK : PRIORITY_LIGHT)[t?.Priority || "Normal"] || b.textSecondary;

  const stageIdx =
    st === "Reopened" ? 1 : Math.max(0, STAGES.findIndex((s) => s.key === st));

  return (
    <Page onRefresh={() => q.refetch()}>
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorText error={q.error} />
      ) : !t ? (
        <Empty text="This ticket was not found." />
      ) : (
        <>
          {/* Actual Physical Perforated Tear-Ticket Pass */}
          <View style={{ marginBottom: 14 }}>
            <TicketPassShell
              accentColor={pTone}
              torn={isClosedOrResolved}
              tiltDetached
              notchSize={24}
              headerContent={
                <View style={{ padding: 18, gap: 11 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <Text style={{ fontSize: 11, fontFamily: fonts.heading.bold, color: b.textSecondary, letterSpacing: 1.1, textTransform: "uppercase" }}>
                        SERVICE PASS
                      </Text>
                      <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.bold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>
                        {t.TicketNo}
                      </Text>
                      {t.RaisedByCustomer ? <Pill label="Customer portal" tone={DOMAIN_TONE.sales} /> : null}
                    </View>
                    <Pill label={words(t.Status)} />
                  </View>

                  <Text style={{ fontSize: 19, fontFamily: fonts.heading.bold, color: b.textPrimary, letterSpacing: -0.3, lineHeight: 25 }}>
                    {t.Subject}
                  </Text>

                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 7 }}>
                    <Pill label={`${t.Priority} priority`} tone={pTone} />
                    <Pill label={words(t.Category)} tone={DOMAIN_TONE.legal} />
                    {sla?.overdue ? <Pill label="Past SLA" tone={b.danger} /> : null}
                  </View>

                  {/* Workflow Stepper */}
                  <View style={{ flexDirection: "row", alignItems: "center", paddingTop: 10, borderTopWidth: 1, borderTopColor: b.border }}>
                    {STAGES.map((stage, i) => {
                      const done = i < stageIdx || (st === "Closed" && i === STAGES.length - 1);
                      const active = i === stageIdx && st !== "Closed";
                      const dotColor = done ? b.success : active ? b.accent : b.border;
                      return (
                        <View key={stage.key} style={{ flex: 1, alignItems: "center", gap: 4 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", width: "100%" }}>
                            <View style={{ flex: 1, height: 2, backgroundColor: i === 0 ? "transparent" : i <= stageIdx ? b.accent : b.border }} />
                            <View
                              style={{
                                width: 20,
                                height: 20,
                                borderRadius: 10,
                                alignItems: "center",
                                justifyContent: "center",
                                backgroundColor: done || active ? dotColor : "transparent",
                                borderWidth: done || active ? 0 : 1.5,
                                borderColor: b.border,
                              }}
                            >
                              {done ? <Check size={11} color="#FFFFFF" strokeWidth={2.5} /> : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: active ? "#FFFFFF" : b.textFaint }} />}
                            </View>
                            <View style={{ flex: 1, height: 2, backgroundColor: i === STAGES.length - 1 ? "transparent" : i < stageIdx ? b.accent : b.border }} />
                          </View>
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 10,
                              fontFamily: active || done ? fonts.heading.semibold : fonts.body.regular,
                              color: active ? b.accent : done ? b.textPrimary : b.textFaint,
                            }}
                          >
                            {st === "Reopened" && stage.key === "Assigned" ? "Reopened" : stage.label}
                          </Text>
                        </View>
                      );
                    })}
                  </View>

                  {t.Description ? (
                    <View style={{ paddingTop: 10, borderTopWidth: 1, borderTopColor: b.border }}>
                      <Text style={{ fontSize: 10.5, fontFamily: fonts.heading.semibold, color: b.textSecondary, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 4 }}>
                        Issue Description
                      </Text>
                      <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textPrimary, lineHeight: 20 }}>
                        {t.Description}
                      </Text>
                    </View>
                  ) : null}
                </View>
              }
              stubContent={
                <View style={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: 14, gap: 12 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text style={{ fontSize: 10, fontFamily: fonts.heading.bold, letterSpacing: 1.1, color: b.textFaint, textTransform: "uppercase" }}>
                      {isClosedOrResolved ? "DETACHED TEAR STUB" : "CLAIM / WORK STUB"}
                    </Text>
                    {isClosedOrResolved ? (
                      <View style={{ borderWidth: 1, borderColor: `${b.success}66`, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 }}>
                        <Text style={{ fontSize: 9.5, fontFamily: fonts.heading.bold, color: b.success, letterSpacing: 0.8, textTransform: "uppercase" }}>
                          {t.Status === "Closed" ? "TORN · CLOSED" : "TORN · RESOLVED"}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  {/* 2x2 Pass Stub Grid */}
                  <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 10 }}>
                    {[
                      { label: "RESIDENT", value: t.ApplicantName || "—" },
                      { label: "UNIT · PROJECT", value: joinDot(t.UnitNo, t.ProjectName) || t.BookingNo || "—" },
                      { label: "ASSIGNED TO", value: t.AssigneeName || "Unassigned" },
                      { label: "SLA DEADLINE", value: sla?.text || "—", tone: sla?.overdue ? b.danger : undefined },
                    ].map((cell) => (
                      <View key={cell.label} style={{ width: "50%", paddingRight: 8 }}>
                        <Text style={{ fontSize: 9.5, fontFamily: fonts.heading.semibold, color: b.textSecondary, letterSpacing: 0.6 }}>
                          {cell.label}
                        </Text>
                        <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: cell.tone || b.textPrimary, marginTop: 2 }}>
                          {cell.value}
                        </Text>
                      </View>
                    ))}
                  </View>

                  <View style={{ paddingTop: 10, borderTopWidth: 1, borderTopColor: b.border }}>
                    <TicketBarcode serial={t.TicketNo} label={t.BookingNo || fmtDate(t.CreatedAt)} />
                  </View>
                </View>
              }
            />
          </View>

          {/* Workflow Action Dock */}
          {canEdit && st !== "Closed" ? (
            <View style={{ gap: 10, marginBottom: 14 }}>
              <View style={{ flexDirection: "row", gap: 10 }}>
                {st === "Open" || st === "Assigned" || st === "InProgress" || st === "Reopened" ? (
                  <ActionKey
                    label={t.AssignedTo ? "Reassign" : "Assign"}
                    icon={UserPlus}
                    outline={st !== "Open"}
                    onPress={() => setPicker("assign")}
                  />
                ) : null}
                <ActionKey label="Priority" icon={Flag} outline onPress={() => setPicker("priority")} />
              </View>

              {(st === "Assigned" || st === "InProgress" || st === "Reopened" || st === "Resolved") ? (
                <View style={{ flexDirection: "row", gap: 10 }}>
                  {(st === "Assigned" || st === "Reopened") && !!t.AssignedTo ? (
                    <ActionKey
                      label={st === "Reopened" ? "Start work" : "Start"}
                      icon={Play}
                      outline
                      onPress={() => run(() => markTicketInProgress(id), "Ticket InProgress")}
                    />
                  ) : null}
                  {st === "Assigned" || st === "InProgress" || st === "Reopened" ? (
                    <ActionKey label="Resolve" icon={CheckCircle2} tone={b.success} onPress={() => setPrompt("resolve")} />
                  ) : null}
                  {st === "Resolved" ? (
                    <ActionKey
                      label="Close"
                      icon={XCircle}
                      onPress={() => {
                        setRating(t.CustomerRating || 0);
                        setFeedback(t.CustomerFeedback || "");
                        setCloseModal(true);
                      }}
                    />
                  ) : null}
                  {st === "Resolved" ? (
                    <ActionKey label="Reopen" icon={RotateCcw} tone={b.danger} outline onPress={() => setPrompt("reopen")} />
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}

          {canEdit && st === "Closed" ? (
            <View style={{ flexDirection: "row", marginBottom: 14 }}>
              <ActionKey label="Reopen ticket" icon={RotateCcw} tone={b.danger} outline onPress={() => setPrompt("reopen")} />
            </View>
          ) : null}

          {busy ? <Loading /> : null}

          {/* Buyer & Booking Section */}
          <Section title="Resident / Buyer">
            <LinkRow
              title={t.ApplicantName || "—"}
              sub={joinDot(t.BookingNo, t.ProjectName, t.UnitNo)}
              onPress={
                canAccessPage("crm-bookings") || canAccessPage("crm-payments")
                  ? () => open({ to: "booking", bookingId: t.BookingId, title: t.BookingNo })
                  : undefined
              }
            />
            <View style={{ paddingBottom: 4 }}>
              <ContactKeys mobile={t.Mobile} />
            </View>
          </Section>

          {/* SLA & Ownership Section */}
          <Section title="Ticket & SLA">
            <Kv label="Assigned to" value={t.AssigneeName || "Unassigned"} />
            <Kv label="Priority" value={t.Priority} tone={pTone} />
            <Kv label="Category" value={words(t.Category)} />
            <Kv label="Raised" value={fmtDate(t.CreatedAt)} />
            {t.CreatedByName ? <Kv label="Raised by" value={t.CreatedByName} /> : null}
            <Kv label="SLA due" value={sla?.text || "—"} tone={sla?.overdue ? b.danger : undefined} />
            {t.ResolvedAt ? <Kv label="Resolved" value={fmtDate(t.ResolvedAt)} /> : null}
          </Section>

          {/* Resolution & Feedback Section */}
          {t.ResolutionNotes || t.CustomerRating || t.CustomerFeedback ? (
            <Section title={st === "Reopened" ? "Reopen / Resolution History" : "Resolution & Feedback"}>
              {t.ResolutionNotes ? (
                <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textPrimary, paddingVertical: 8, lineHeight: 20 }}>
                  {t.ResolutionNotes}
                </Text>
              ) : null}
              {t.CustomerRating ? (
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 8, borderTopWidth: t.ResolutionNotes ? 1 : 0, borderTopColor: b.border }}>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>Customer Rating</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Star
                        key={n}
                        size={15}
                        color={n <= (t.CustomerRating || 0) ? b.warning : b.textFaint}
                        fill={n <= (t.CustomerRating || 0) ? b.warning : "transparent"}
                      />
                    ))}
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.textPrimary, marginLeft: 4 }}>
                      {t.CustomerRating}/5
                    </Text>
                  </View>
                </View>
              ) : null}
              {t.CustomerFeedback ? (
                <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary, paddingVertical: 6, lineHeight: 19 }}>
                  &ldquo;{t.CustomerFeedback}&rdquo;
                </Text>
              ) : null}
            </Section>
          ) : null}
        </>
      )}

      {/* Assign / Reassign / Priority Picker */}
      <OptionPickerModal
        visible={!!picker}
        title={picker === "assign" ? (t?.AssignedTo ? "Reassign ticket to" : "Assign ticket to") : "Update priority"}
        searchable={picker === "assign"}
        loading={picker === "assign" && staffQ.isLoading}
        options={
          picker === "assign"
            ? (staffQ.data ?? []).map((u) => ({ key: String(u.Id), label: u.Name }))
            : TICKET_PRIORITIES.map((p) => ({ key: p, label: p }))
        }
        selectedKey={picker === "assign" ? (t?.AssignedTo ? String(t.AssignedTo) : null) : t?.Priority ?? null}
        onSelect={(k) => {
          if (picker === "assign") {
            const u = (staffQ.data ?? []).find((x) => String(x.Id) === k);
            if (u) void run(() => updateServiceTicket(id, { AssignedTo: u.Id }), "Ticket assigned");
          } else if (k) {
            void run(() => updateServiceTicket(id, { Priority: k as TicketPriority }), `Priority set to ${k}`);
          }
        }}
        onClose={() => setPicker(null)}
      />

      {/* Resolve Note Prompt */}
      <NotePrompt
        open={prompt === "resolve"}
        title={`Resolve ${t?.TicketNo ?? ""}`}
        hint="Describe what was done to resolve the issue. It stays on the ticket."
        placeholder="Resolution notes…"
        submitLabel="Mark resolved"
        busy={busy}
        missing="Resolution notes are required"
        onSubmit={(text) => run(() => resolveServiceTicket(id, text), "Ticket Resolved")}
        onClose={() => setPrompt(null)}
      />

      {/* Reopen Note Prompt */}
      <NotePrompt
        open={prompt === "reopen"}
        title={`Reopen ${t?.TicketNo ?? ""}`}
        hint="Explain why it needs reopening. It's kept for the audit trail."
        placeholder="Reason for reopening…"
        submitLabel="Reopen"
        danger
        busy={busy}
        missing="Reason for reopening is required"
        onSubmit={(text) => run(() => reopenServiceTicket(id, text), "Ticket Reopened")}
        onClose={() => setPrompt(null)}
      />

      {/* Close Ticket Sheet (with optional Customer Rating & Feedback) */}
      <Modal visible={closeModal} transparent animationType="fade" onRequestClose={() => setCloseModal(false)} statusBarTranslucent>
        <KeyboardAvoid modal enabled={closeModal} extraOffset={12} style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 20 }}>
          <View style={[card, { maxHeight: "90%", padding: 18 }]}>
            <KeyboardScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 14 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ fontSize: 16.5, fontFamily: fonts.heading.bold, color: b.textPrimary }}>Close {t?.TicketNo}</Text>
              <Pressable onPress={() => setCloseModal(false)} style={{ padding: 6 }}>
                <X size={18} color={b.textSecondary} />
              </Pressable>
            </View>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary, lineHeight: 18 }}>
              Optionally record the resident&apos;s satisfaction rating and feedback before closing.
            </Text>

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textSecondary }}>Customer Rating (optional)</Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <Pressable
                    key={n}
                    onPress={() => setRating((prev) => (prev === n ? 0 : n))}
                    style={{
                      flex: 1,
                      height: 40,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: n <= rating ? b.warning : b.border,
                      backgroundColor: n <= rating ? `${b.warning}1A` : "transparent",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Star size={18} color={n <= rating ? b.warning : b.textFaint} fill={n <= rating ? b.warning : "transparent"} />
                  </Pressable>
                ))}
              </View>
            </View>

            <TextInput
              value={feedback}
              onChangeText={setFeedback}
              placeholder="Customer feedback (optional)…"
              placeholderTextColor={b.textFaint}
              multiline
              style={{
                minHeight: 74,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: b.border,
                padding: 12,
                color: b.textPrimary,
                fontSize: 14,
                fontFamily: fonts.body.regular,
                textAlignVertical: "top",
              }}
            />

            <View style={{ flexDirection: "row", gap: 10, paddingTop: 4 }}>
              <ActionKey label="Cancel" outline tone={b.textSecondary} onPress={() => setCloseModal(false)} />
              <ActionKey
                label={busy ? "Closing…" : "Close Ticket"}
                onPress={() =>
                  void run(
                    () =>
                      closeServiceTicket(id, {
                        ...(rating > 0 ? { CustomerRating: rating } : {}),
                        ...(feedback.trim() ? { CustomerFeedback: feedback.trim() } : {}),
                      }),
                    "Ticket Closed",
                  )
                }
              />
            </View>
            </KeyboardScrollView>
          </View>
        </KeyboardAvoid>
      </Modal>
    </Page>
  );
}
