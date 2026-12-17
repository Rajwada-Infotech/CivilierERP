// One service ticket: what it is, the buyer (Call / WhatsApp, their booking), its dates and resolution, and the steps
// the web's Service Tickets page offers at each status (CrmServiceTickets.tsx) — Assign, Start, Resolve (with
// notes), Close, Reopen (with a reason) — for staff with the edit right, through the same routes.
import { useState } from "react";
import { Text, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRoute, type RouteProp } from "@react-navigation/native";
import { CheckCircle2, Play, RotateCcw, UserPlus, XCircle } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import {
  assignServiceTicket, closeServiceTicket, getAssignableStaff, getServiceTicket, markTicketInProgress, reopenServiceTicket, resolveServiceTicket,
} from "@/api/serviceTicketApi";
import { OptionPickerModal } from "@/components/OptionPicker";
import { toast } from "@/components/Toast";
import type { MainStackParamList } from "@/navigation/MainStack";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { NotePrompt } from "./CrmForms";
import { useCrmOpen } from "./CrmRegisterScreen";
import { ActionKey, ContactKeys, DOMAIN_TONE, Empty, ErrorText, Kv, LinkRow, Loading, Page, Pill, Section, fmtDate, joinDot, words, useCardStyle } from "./ui";

const PRIORITY_TONE: Record<string, string> = { Urgent: "#EF4444", High: "#F59E0B", Normal: "#0EA5E9", Low: "#64748B" };

export default function TicketScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmTicket">>();
  const id = params.ticketId;
  const qc = useQueryClient();
  const { canAccessPage, canDoAction } = useAuth();
  const open = useCrmOpen();
  const canEdit = canDoAction("crm-service-tickets", "edit");
  const q = useQuery({ queryKey: ["crm-ticket", id], queryFn: () => getServiceTicket(id), enabled: canAccessPage("crm-service-tickets") });
  const staffQ = useQuery({ queryKey: ["sa-users"], queryFn: getAssignableStaff, staleTime: 5 * 60_000, enabled: canEdit });
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  const [prompt, setPrompt] = useState<"resolve" | "reopen" | null>(null);

  const run = async (fn: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
      ["crm-ticket", "crm", "crm-booking-tickets", "maint-service-requests", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      setPrompt(null);
      setPicker(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!canAccessPage("crm-service-tickets")) {
    return <Page><Empty text="You don't have a right on Service Tickets." /></Page>;
  }

  const t = q.data;
  const st = t?.Status;
  const overdue = !!t?.SlaDueDate && !["Resolved", "Closed"].includes(st ?? "") && new Date(t.SlaDueDate).getTime() < Date.now();

  return (
    <Page onRefresh={() => q.refetch()}>
      {q.isLoading ? <Loading />
        : q.error ? <ErrorText error={q.error} />
        : !t ? <Empty text="This ticket was not found." />
        : (
          <>
            <View style={[card, { padding: 18, marginBottom: 12 }]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ flex: 1, fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>{t.TicketNo}</Text>
                <Pill label={t.Status} />
              </View>
              <Text style={{ fontSize: 18, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.3, marginTop: 8 }}>{t.Subject}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                <Pill label={`${t.Priority} priority`} tone={PRIORITY_TONE[t.Priority]} />
                <Pill label={words(t.Category)} tone={DOMAIN_TONE.legal} />
                {t.RaisedByCustomer ? <Pill label="Raised by customer" tone={DOMAIN_TONE.sales} /> : null}
                {overdue ? <Pill label="Past SLA" tone={b.danger} /> : null}
              </View>
              {t.Description ? <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textPrimary, marginTop: 12, lineHeight: 20 }}>{t.Description}</Text> : null}
            </View>

            {canEdit && st !== "Closed" ? (
              <View style={{ gap: 10, marginBottom: 12 }}>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  {st === "Open" || st === "Assigned" || st === "InProgress" ? (
                    <ActionKey label={st === "Open" ? "Assign" : "Reassign"} icon={UserPlus} outline onPress={() => setPicker(true)} />
                  ) : null}
                  {st === "Assigned" || st === "Reopened" ? (
                    <ActionKey label={st === "Reopened" ? "Start work" : "Start"} icon={Play} outline onPress={() => run(() => markTicketInProgress(id), "Work started")} />
                  ) : null}
                </View>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  {st === "Assigned" || st === "InProgress" || st === "Reopened" ? (
                    <ActionKey label="Resolve" icon={CheckCircle2} tone={DOMAIN_TONE.finance} onPress={() => setPrompt("resolve")} />
                  ) : null}
                  {st === "Resolved" ? <ActionKey label="Close" icon={XCircle} onPress={() => run(() => closeServiceTicket(id), "Ticket closed")} /> : null}
                  {st === "Resolved" ? <ActionKey label="Reopen" icon={RotateCcw} tone={b.danger} outline onPress={() => setPrompt("reopen")} /> : null}
                </View>
              </View>
            ) : null}
            {canEdit && st === "Closed" ? (
              <View style={{ flexDirection: "row", marginBottom: 12 }}>
                <ActionKey label="Reopen" icon={RotateCcw} tone={b.danger} outline onPress={() => setPrompt("reopen")} />
              </View>
            ) : null}
            {busy ? <Loading /> : null}

            <Section title="Buyer">
              <LinkRow title={t.ApplicantName || "—"} sub={joinDot(t.BookingNo, t.ProjectName, t.UnitNo)}
                onPress={canAccessPage("crm-bookings") || canAccessPage("crm-payments") ? () => open({ to: "booking", bookingId: t.BookingId, title: t.BookingNo }) : undefined} />
              <View style={{ paddingBottom: 4 }}><ContactKeys mobile={t.Mobile} /></View>
            </Section>

            <Section title="Ticket">
              <Kv label="Assigned to" value={t.AssigneeName || "Not assigned"} />
              <Kv label="Raised" value={fmtDate(t.CreatedAt)} />
              <Kv label="SLA due" value={fmtDate(t.SlaDueDate)} tone={overdue ? b.danger : undefined} />
              {t.ResolvedAt ? <Kv label="Resolved" value={fmtDate(t.ResolvedAt)} /> : null}
              {t.CustomerRating ? <Kv label="Customer rating" value={`${t.CustomerRating} / 5`} /> : null}
            </Section>

            {t.ResolutionNotes ? (
              <Section title="Resolution">
                <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textPrimary, paddingVertical: 8, lineHeight: 20 }}>{t.ResolutionNotes}</Text>
              </Section>
            ) : null}
          </>
        )}

      <OptionPickerModal visible={picker} title={st === "Open" ? "Assign to" : "Reassign to"} searchable loading={staffQ.isLoading}
        options={(staffQ.data ?? []).map((u) => ({ key: String(u.Id), label: u.Name }))}
        selectedKey={t?.AssignedTo ? String(t.AssignedTo) : null}
        onSelect={(k) => { const u = (staffQ.data ?? []).find((x) => String(x.Id) === k); if (u) run(() => assignServiceTicket(id, u.Id), `Assigned to ${u.Name}`); }}
        onClose={() => setPicker(false)} />
      <NotePrompt open={prompt === "resolve"} title={`Resolve ${t?.TicketNo ?? ""}`} hint="Describe what was done to resolve the issue. It stays on the ticket."
        placeholder="Resolution notes…" submitLabel="Mark resolved" busy={busy}
        onSubmit={(text) => run(() => resolveServiceTicket(id, text), "Ticket resolved")} onClose={() => setPrompt(null)} />
      <NotePrompt open={prompt === "reopen"} title={`Reopen ${t?.TicketNo ?? ""}`} hint="Explain why it needs reopening. It's kept for the audit trail."
        placeholder="Reason for reopening…" submitLabel="Reopen" danger busy={busy}
        onSubmit={(text) => run(() => reopenServiceTicket(id, text), "Ticket reopened")} onClose={() => setPrompt(null)} />
    </Page>
  );
}
