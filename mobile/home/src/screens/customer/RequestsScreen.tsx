// Help & Support — physical perforated tear-off TicketPass cards with search, barcode stub,
// status filters, SLA countdown badges, keyboard-safe BottomSheet composer, rating & reopen flow.
import { useMemo, useState } from "react";
import { Platform, ScrollView, Text, TextInput, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown, ChevronUp, LifeBuoy, Plus, Search, Sparkles, Star, X,
} from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { toast } from "@/components/Toast";
import { useKeyboardNudge } from "@/components/KeyboardAvoid";
import { TicketBarcode, TicketCard } from "@/components/TicketPass";
import { portal, TICKET_CATEGORIES, type Ticket } from "@/api/customerPortalApi";
import { useCustomer } from "@/customer/CustomerContext";
import {
  AccentAvatar, BottomSheet, Button, ErrorText, GlassSheen, Loading, Muted, Page, Panel, Pill, Row, StatRow, SuccessBurst, Tap, fmtDate, smoothLayout, useCardStyle,
} from "@/customer/ui";

const label = (c: string) => c === "New" ? "Open" : c.replace(/([A-Z])/g, " $1").trim();
const isDone = (t: Ticket) => t.Status === "Resolved" || t.Status === "Closed";
const FILTERS = ["All", "Open", "Resolved"] as const;

function slaText(t: Ticket): string {
  if (isDone(t)) return `Resolved ${fmtDate(t.ResolvedAt)}`;
  if (!t.SlaDueDate) return "With our team";
  const hrs = Math.round((new Date(t.SlaDueDate).getTime() - Date.now()) / 3600000);
  if (hrs < 0) return `SLA overdue by ${Math.abs(hrs)}h`;
  if (hrs < 24) return `Target reply in ${hrs}h`;
  return `Target reply by ${fmtDate(t.SlaDueDate)}`;
}

function ReopenRequest({ t, onDone }: { t: Ticket; onDone: () => void }) {
  const brand = useBrand();
  const nudge = useKeyboardNudge();
  const { appId } = useCustomer();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  const send = useMutation({
    mutationFn: () => portal.reopenTicket(appId as number, t.Id, why.trim()),
    onSuccess: () => { toast.success("Reopened. Our team will look at it again."); setOpen(false); setWhy(""); onDone(); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't reopen it"),
  });
  if (!open) return <Button label="Still not fixed? Reopen it" kind="line" onPress={() => setOpen(true)} />;
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>What is still wrong?</Text>
      <TextInput
        value={why}
        onChangeText={setWhy}
        onFocus={nudge}
        multiline
        placeholder="e.g. The leak started again yesterday"
        placeholderTextColor={brand.textFaint}
        style={[
          {
            borderWidth: 1, borderColor: brand.border, borderRadius: 14, padding: 12,
            minHeight: 74, textAlignVertical: "top", color: brand.textPrimary,
            backgroundColor: brand.surface, fontFamily: fonts.body.regular, fontSize: 13.5,
          },
          Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
        ]}
      />
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}><Button label="Cancel" kind="line" onPress={() => setOpen(false)} /></View>
        <View style={{ flex: 1 }}><Button label="Reopen" busy={send.isPending} onPress={() => (why.trim() ? send.mutate() : toast.error("Tell us what is still wrong"))} /></View>
      </View>
    </View>
  );
}

function RateRequest({ t, onDone }: { t: Ticket; onDone: () => void }) {
  const brand = useBrand();
  const nudge = useKeyboardNudge();
  const { appId } = useCustomer();
  const [stars, setStars] = useState(t.CustomerRating || 0);
  const [note, setNote] = useState(t.CustomerFeedback || "");
  const [editing, setEditing] = useState(!t.CustomerRating);
  const save = useMutation({
    mutationFn: () => portal.rateTicket(appId as number, t.Id, stars, note.trim()),
    onSuccess: () => { toast.success("Thank you for your feedback"); setEditing(false); onDone(); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't save it"),
  });
  const StarRow = ({ value, onPick }: { value: number; onPick?: (n: number) => void }) => (
    <View style={{ flexDirection: "row", gap: 8 }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Tap key={n} disabled={!onPick} onPress={() => onPick?.(n)} accessibilityLabel={`${n} star${n > 1 ? "s" : ""}`} hitSlop={6}>
          <Star size={26} color={brand.accent} fill={n <= value ? brand.accent : "transparent"} />
        </Tap>
      ))}
    </View>
  );
  if (!editing) {
    return (
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: brand.textSecondary }}>Your rating</Text>
        <StarRow value={t.CustomerRating || 0} />
        {t.CustomerFeedback ? <Muted>"{t.CustomerFeedback}"</Muted> : null}
        <Tap onPress={() => setEditing(true)} style={{ alignSelf: "flex-start", paddingVertical: 4 }}>
          <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: brand.accent }}>Change rating</Text>
        </Tap>
      </View>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>How did we do?</Text>
      <StarRow value={stars} onPick={setStars} />
      <TextInput
        value={note}
        onChangeText={setNote}
        onFocus={nudge}
        placeholder="Anything to add? (optional)"
        placeholderTextColor={brand.textFaint}
        multiline
        style={[
          {
            borderWidth: 1, borderColor: brand.border, borderRadius: 14, padding: 12,
            minHeight: 64, textAlignVertical: "top", color: brand.textPrimary,
            backgroundColor: brand.surface, fontFamily: fonts.body.regular, fontSize: 13.5,
          },
          Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
        ]}
      />
      <Button label="Send rating" busy={save.isPending} onPress={() => (stars ? save.mutate() : toast.error("Tap a star to rate"))} />
    </View>
  );
}

const QUICK_TOPICS: { label: string; category: string; subject: string }[] = [
  { label: "Book a site visit", category: "ServiceRequest", subject: "Requesting a site visit / home walkthrough" },
  { label: "Fix a finishing snag", category: "Warranty", subject: "Something needs repair or finishing in my home" },
  { label: "Payment / receipt help", category: "Other", subject: "Question about a payment, bill or receipt" },
  { label: "Copy of agreement", category: "Legal", subject: "Need a copy or clarification of agreement papers" },
];

export default function CustomerRequestsScreen() {
  const brand = useBrand();
  const card = useCardStyle();
  const qc = useQueryClient();
  const { appId, app, readOnly, timeline } = useCustomer();
  const lookedAfterBy = timeline.data?.booking?.LookedAfterBy;
  const rmInitials = lookedAfterBy
    ? lookedAfterBy.split(" ").filter(Boolean).map((n) => n[0]).join("").toUpperCase().slice(0, 2)
    : "CH";
  const openQuickTopic = (cat: string, subj: string) => {
    setCategory(cat);
    setSubject(subj);
    setComposerOpen(true);
  };
  const list = useQuery({ queryKey: ["portal-tickets", appId], queryFn: () => portal.tickets(appId as number), enabled: appId != null });

  const [composerOpen, setComposerOpen] = useState(false);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(TICKET_CATEGORIES[0]);
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [burst, setBurst] = useState(false);

  const canRaise = !!app?.BookingId && !readOnly;
  const refreshTickets = () => {
    qc.invalidateQueries({ queryKey: ["portal-tickets", appId] });
    qc.invalidateQueries({ queryKey: ["portal-activity", appId] });
    qc.invalidateQueries({ queryKey: ["portal-timeline"] });
  };
  const raise = useMutation({
    mutationFn: () => portal.raiseTicket(appId as number, { category, subject: subject.trim(), description: description.trim() || undefined }),
    onSuccess: (r) => {
      setComposerOpen(false);
      setSubject("");
      setDescription("");
      refreshTickets();
      toast.success(`Request raised · #${r.TicketNo}`);
      setBurst(true);
      setTimeout(() => setBurst(false), 1600);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't raise it"),
  });

  const rows = list.data || [];
  const openCount = useMemo(() => rows.filter((t) => !isDone(t)).length, [rows]);
  const resolvedCount = rows.length - openCount;
  const filtered = useMemo(() => {
    const byStatus = filter === "Open" ? rows.filter((t) => !isDone(t)) : filter === "Resolved" ? rows.filter((t) => isDone(t)) : rows;
    const q = query.trim().toLowerCase();
    if (!q) return byStatus;
    return byStatus.filter((t) =>
      t.Subject.toLowerCase().includes(q) ||
      t.TicketNo.toLowerCase().includes(q) ||
      label(t.Category).toLowerCase().includes(q));
  }, [rows, filter, query]);

  const inputStyle = [
    {
      borderWidth: 1,
      borderColor: brand.border,
      borderRadius: 14,
      paddingHorizontal: 14,
      paddingVertical: 12,
      color: brand.textPrimary,
      fontFamily: fonts.body.regular,
      fontSize: 14.5,
      backgroundColor: brand.surfaceGlass,
    } as const,
    Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
  ];

  return (
    <Page onRefresh={() => list.refetch()}>
      <SuccessBurst label="Request Sent!" visible={burst} />

      {/* Dedicated Point of Contact Card */}
      <View style={[card, { padding: 16, gap: 14, overflow: "hidden" }]}>
        <GlassSheen />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <AccentAvatar text={rmInitials} size={46} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, letterSpacing: 1, textTransform: "uppercase", color: brand.accent }}>
              Your point of contact
            </Text>
            <Text numberOfLines={1} style={{ fontSize: 16.5, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>
              {lookedAfterBy || "Civilier Support Team"}
            </Text>
            <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: brand.textSecondary }}>
              {app?.UnitNo ? `Looks after ${app.UnitNo} and receives your requests` : "Our team responds directly to requests raised here"}
            </Text>
          </View>
        </View>

        {canRaise ? (
          <>
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Sparkles size={12} color={brand.accent} />
                <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: brand.textSecondary }}>Common topics</Text>
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {QUICK_TOPICS.map((qt) => (
                  <Tap
                    key={qt.label}
                    onPress={() => openQuickTopic(qt.category, qt.subject)}
                    style={({ pressed }) => ({
                      paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999,
                      backgroundColor: brand.surfaceGlass, borderWidth: 1, borderColor: brand.border,
                      opacity: pressed ? 0.72 : 1,
                    })}
                  >
                    <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: brand.textPrimary }}>{qt.label}</Text>
                  </Tap>
                ))}
              </View>
            </View>
            <Button label="Ask for help or report a problem" icon={Plus} onPress={() => setComposerOpen(true)} />
          </>
        ) : !app?.BookingId ? (
          <Muted>Support requests become available here once your unit booking is confirmed.</Muted>
        ) : null}
      </View>

      {rows.length > 0 ? (
        <StatRow items={[
          { label: "Total requests", value: String(rows.length), sub: `${resolvedCount} resolved` },
          { label: "Open", value: String(openCount), sub: openCount > 0 ? "With our team" : "All clear", gold: openCount > 0 },
        ]} />
      ) : null}

      {rows.length > 0 ? (
        <>
          <View style={{
            flexDirection: "row", alignItems: "center", gap: 10, height: 44, paddingHorizontal: 14, borderRadius: 14, overflow: "hidden",
            backgroundColor: brand.surfaceCard, borderWidth: 1, borderColor: brand.border,
          }}>
            <GlassSheen />
            <Search size={16} color={brand.textFaint} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search ticket no. or issue…"
              placeholderTextColor={brand.textFaint}
              style={[
                { flex: 1, color: brand.textPrimary, fontFamily: fonts.body.regular, fontSize: 14 },
                Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
              ]}
            />
            {query ? <Tap onPress={() => setQuery("")} hitSlop={8}><X size={16} color={brand.textFaint} /></Tap> : null}
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {FILTERS.map((f) => {
              const on = f === filter;
              const count = f === "All" ? rows.length : f === "Open" ? openCount : resolvedCount;
              return (
                <Tap key={f} onPress={() => { smoothLayout(); setFilter(f); }}
                  style={{
                    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1,
                    backgroundColor: on ? brand.accentSoft : brand.surfaceGlass,
                    borderColor: on ? brand.accentBorder : brand.border,
                  }}>
                  <Text style={{ fontSize: 12.5, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: on ? brand.accent : brand.textSecondary }}>
                    {f} ({count})
                  </Text>
                </Tap>
              );
            })}
          </ScrollView>
        </>
      ) : null}

      {list.isLoading ? <Loading /> : list.error ? <ErrorText error={list.error} /> : !filtered.length ? (
        <Panel title="Your requests" icon={LifeBuoy}>
          <Muted>
            {rows.length
              ? query ? "No tickets match your search." : `No ${filter.toLowerCase()} requests right now.`
              : "You have not asked for help yet. If something needs attention, tap the button above."}
          </Muted>
        </Panel>
      ) : (
        <View style={{ gap: 14 }}>
          {filtered.map((t) => {
            const shown = openId === t.Id;
            const done = isDone(t);
            const stripeColor = done ? brand.success : t.Status === "Reopened" ? brand.danger : brand.warning;
            return (
              <TicketCard
                key={t.Id}
                stripeColor={stripeColor}
                onPress={() => { smoothLayout(); setOpenId(shown ? null : t.Id); }}
                accessibilityLabel={`${t.TicketNo} ${t.Subject}`}
                header={
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Pill label={label(t.Category)} />
                    <Pill label={label(t.Status)} />
                  </View>
                }
                stub={
                  <View style={{ gap: 6 }}>
                    <TicketBarcode serial={t.TicketNo} label={fmtDate(t.CreatedAt)} />
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                      <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: brand.textSecondary }}>
                        {slaText(t)}
                      </Text>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: brand.accent }}>
                          {shown ? "Hide details" : "View details"}
                        </Text>
                        {shown ? <ChevronUp size={15} color={brand.accent} /> : <ChevronDown size={15} color={brand.accent} />}
                      </View>
                    </View>
                  </View>
                }
                expandedContent={shown ? (
                  <>
                    {t.Description ? <Muted>{t.Description}</Muted> : null}
                    <Row label="Asked on" value={fmtDate(t.CreatedAt)} />
                    {!done && t.SlaDueDate ? <Row label="Target reply by" value={fmtDate(t.SlaDueDate)} /> : null}
                    {t.ResolvedAt ? <Row label="Resolved on" value={fmtDate(t.ResolvedAt)} tone={brand.success} /> : null}
                    {t.ResolutionNotes ? (
                      <View style={{
                        padding: 12, borderRadius: 12,
                        backgroundColor: t.Status === "Reopened" ? brand.dangerSoft : brand.successSoft,
                        borderWidth: 1, borderColor: t.Status === "Reopened" ? `${brand.danger}38` : `${brand.success}38`, gap: 3,
                      }}>
                        <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: t.Status === "Reopened" ? brand.danger : brand.success }}>
                          {t.Status === "Reopened" ? "WHY IT WAS REOPENED" : "WHAT WE DID"}
                        </Text>
                        <Text style={{ fontSize: 13.5, lineHeight: 19, fontFamily: fonts.body.regular, color: brand.textPrimary }}>{t.ResolutionNotes}</Text>
                      </View>
                    ) : !done ? <Muted>Our team is working on this. You'll receive a notification once updated.</Muted> : null}
                    {done && !readOnly ? <RateRequest t={t} onDone={refreshTickets} /> : null}
                    {done && !readOnly ? <ReopenRequest t={t} onDone={refreshTickets} /> : null}
                  </>
                ) : undefined}
              >
                <Text style={{ fontSize: 16.5, lineHeight: 22, fontFamily: fonts.heading.semibold, color: brand.textPrimary }}>
                  {t.Subject}
                </Text>
                {!shown && t.Description ? (
                  <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: brand.textSecondary }}>
                    {t.Description}
                  </Text>
                ) : null}
              </TicketCard>
            );
          })}
        </View>
      )}

      <BottomSheet open={composerOpen} onClose={() => setComposerOpen(false)} title="Ask for Help">
        <Muted>Tell us what you need. Our team will respond here and notify you on updates.</Muted>

        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, letterSpacing: 0.4, color: brand.textSecondary }}>CATEGORY</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {TICKET_CATEGORIES.map((c) => {
              const on = c === category;
              return (
                <Tap key={c} onPress={() => setCategory(c)}
                  style={{
                    paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999, borderWidth: 1,
                    backgroundColor: on ? brand.accentSoft : brand.surfaceGlass,
                    borderColor: on ? brand.accentBorder : brand.border,
                  }}>
                  <Text style={{ fontSize: 12.5, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: on ? brand.accent : brand.textSecondary }}>
                    {label(c)}
                  </Text>
                </Tap>
              );
            })}
          </View>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, letterSpacing: 0.4, color: brand.textSecondary }}>SUMMARY</Text>
          <TextInput
            value={subject}
            onChangeText={setSubject}
            style={inputStyle}
            placeholderTextColor={brand.textFaint}
            placeholder="e.g. Water leak in the kitchen"
            maxLength={300}
          />
        </View>

        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, letterSpacing: 0.4, color: brand.textSecondary }}>DETAILS (OPTIONAL)</Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder="Share any room details, dates, or context that helps our team"
            placeholderTextColor={brand.textFaint}
            multiline
            numberOfLines={4}
            style={[...inputStyle, { minHeight: 100, textAlignVertical: "top" }]}
          />
        </View>

        <View style={{ flexDirection: "row", gap: 10, paddingTop: 4 }}>
          <View style={{ flex: 1 }}><Button label="Cancel" kind="line" onPress={() => setComposerOpen(false)} /></View>
          <View style={{ flex: 1 }}>
            <Button
              label="Submit Request"
              busy={raise.isPending}
              onPress={() => (subject.trim() ? raise.mutate() : toast.error("Please summarize what it is about"))}
            />
          </View>
        </View>
      </BottomSheet>
    </Page>
  );
}
