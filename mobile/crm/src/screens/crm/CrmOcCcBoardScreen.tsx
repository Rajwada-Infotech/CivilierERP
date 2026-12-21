// OC / CC: one project on its own page, as the web's ProjectRecord (src/pages/CRM/CrmOcCc.tsx): how many blocks are
// certified, what is still on hold, then its blocks, every certificate and the bookings on hold, nothing folded away.
// GET /api/crm/oc-cc/board → { projects, blocks, held }; GET /api/crm/oc-cc → every certificate.
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { crmGet, type Row } from "@/api/crmApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { useAuth } from "@/auth/AuthContext";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { CERT_STATUS_LABEL, CERT_TYPE_LABEL, occcCertification } from "./crmRegisters";
import { ActionKey, Kv, LinkRow, Muted, Pill, Section, fmtDate, joinDot, money } from "./ui";

const list = (v: unknown): Row[] => (Array.isArray(v) ? v : []);
const scopeText = (r: Row) => (r.BlockName ? `Block ${r.BlockName}` : "Entire project");

export default function CrmOcCcBoardScreen() {
  const b = useBrand();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { projectId } = useRoute<RouteProp<MainStackParamList, "CrmOcCcBoard">>().params;
  const { canDoAction, canAccessPage } = useAuth();
  const canCreate = canDoAction("crm-oc-cc", "create"), canEdit = canDoAction("crm-oc-cc", "edit");
  const boardQ = useQuery({ queryKey: ["crm-oc-cc-board"], queryFn: () => crmGet<Row>("/api/crm/oc-cc/board") });
  const certsQ = useQuery({ queryKey: ["crm", "oc-cc-certificates"], queryFn: () => crmGet<Row[]>("/api/crm/oc-cc") });

  if (boardQ.isLoading || certsQ.isLoading) return <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color={b.accent} /></View>;
  const failed = boardQ.error || certsQ.error;
  if (failed) return <View style={{ flex: 1, padding: 24 }}><Muted>{(failed as Error).message || "Could not load the certificates."}</Muted></View>;

  const p = list(boardQ.data?.projects).find((x) => Number(x.ProjectId) === Number(projectId));
  if (!p) return <View style={{ flex: 1, padding: 24 }}><Muted>Project not found.</Muted></View>;
  const blocks = list(boardQ.data?.blocks).filter((x) => x.ProjectId === p.ProjectId);
  const held = list(boardQ.data?.held).filter((x) => x.ProjectId === p.ProjectId);
  const certs = list(certsQ.data).filter((x) => x.ProjectId === p.ProjectId);
  const filed = certs.filter((r) => r.Status === "Applied");
  // A block's application: its own, or one filed for the entire project.
  const applicationFor = (bl: Row) => filed.find((r) => r.BlockId === bl.BlockId) ?? filed.find((r) => r.BlockId == null);
  const uncovered = Number(p.ActiveBlocks) - Number(p.CoveredBlocks);
  const value = held.reduce((t, r) => t + Number(r.RequiredAmount || 0), 0), balance = held.reduce((t, r) => t + Number(r.Balance || 0), 0);
  const fileFor = (blockId?: number) => nav.navigate("CrmOcCcCert", { status: "Applied", projectId: Number(p.ProjectId), blockId });
  const issue = (cert: Row) => nav.navigate("CrmOcCcCert", { cert, issue: true });

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 56 }}>
      <Section title={`${p.CoveredBlocks} of ${p.ActiveBlocks} blocks certified`} right={<Pill label={occcCertification(p)} tone={p.Received === 1 ? b.success : b.warning} />}>
        <Muted>{p.Received === 1 && p.ReceivedDate ? `Certified since ${fmtDate(p.ReceivedDate)}` : "Certified once every active block holds an issued certificate."}</Muted>
        <Kv label="Blocks certified" value={String(p.CoveredBlocks)} note={`of ${p.ActiveBlocks} active`} />
        <Kv label="Not certified" value={String(uncovered)} note={uncovered > 0 ? "Still need a certificate" : "None"} tone={uncovered > 0 ? b.danger : undefined} />
        <Kv label="Bookings on hold" value={String(p.WaitingBookings)} note={`of ${p.LiveBookings} active`} tone={p.WaitingBookings > 0 ? b.danger : undefined} />
        <Kv label="Balance due on hold" value={money(balance)} note={`of ${money(value)} booking value`} strong />
        {canCreate ? <View style={{ flexDirection: "row", marginTop: 8 }}><ActionKey label="Record Certificate" onPress={() => nav.navigate("CrmOcCcCert", { status: "Received", projectId: Number(p.ProjectId) })} /></View> : null}
      </Section>

      <Section title={`Blocks (${blocks.length})`}>
        {!blocks.length ? <Muted>No blocks: the certificate for the entire project applies.</Muted> : blocks.map((bl) => {
          const app = bl.Covered === 1 ? null : applicationFor(bl);
          return (
            <View key={bl.BlockId} style={{ paddingVertical: 10, borderTopWidth: 1, borderTopColor: b.border, gap: 2 }}>
              <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{bl.BlockName}</Text>
              <Kv label="Certified by" value={bl.Covered === 1 ? `${CERT_TYPE_LABEL[bl.CertType] ?? "Certificate"} (${bl.Source === "block" ? "this block" : "entire project"})` : "Not certified"}
                tone={bl.Covered === 1 ? b.success : b.danger} />
              {bl.Covered === 1 ? <Kv label="Certificate number" value={bl.CertificateNo || "—"} /> : null}
              {bl.Covered === 1 ? <Kv label="Date of issue" value={fmtDate(bl.CoveredDate) || "—"} /> : null}
              <Kv label="Active bookings" value={String(bl.LiveBookings ?? 0)} />
              {bl.Covered !== 1 && app && canEdit ? <View style={{ flexDirection: "row", marginTop: 6 }}><ActionKey outline label="Mark as Issued" onPress={() => issue(app)} /></View> : null}
              {bl.Covered !== 1 && !app && canCreate ? <View style={{ flexDirection: "row", marginTop: 6 }}><ActionKey outline label="File Application" onPress={() => fileFor(Number(bl.BlockId))} /></View> : null}
            </View>
          );
        })}
      </Section>

      <Section title={`Certificates (${certs.length})`}>
        {!certs.length ? <Muted>No certificate recorded for this project.</Muted> : certs.map((r) => (
          <LinkRow key={r.Id} title={joinDot(scopeText(r), CERT_TYPE_LABEL[r.CertType] ?? r.CertType)}
            sub={joinDot(r.CertificateNo, r.IssuedBy, r.ApplicationDate && `Applied ${fmtDate(r.ApplicationDate)}`, r.Status === "Received" && r.ReceivedDate && `Issued ${fmtDate(r.ReceivedDate)}`)}
            right={<Pill label={CERT_STATUS_LABEL[r.Status] ?? r.Status} tone={r.Status === "Received" ? b.success : b.warning} />}
            onPress={() => nav.navigate("CrmOcCcCert", { cert: r })} />
        ))}
      </Section>

      <Section title={`Bookings on hold (${held.length})`}>
        {!held.length ? <Muted>No booking is on hold for this project.</Muted> : held.map((h) => (
          <LinkRow key={h.BookingId} title={h.ApplicantName}
            sub={joinDot(h.BookingNo, [h.BlockName, h.UnitNo].filter(Boolean).join(" / "), `Agreement: ${h.AgreementStatus || "Not started"}`,
              `Booking value ${money(h.RequiredAmount)}`, `Collected ${money(h.Collected)}`, Number(h.Balance) > 0 && `Balance due ${money(h.Balance)}`)}
            onPress={canAccessPage("crm-bookings") ? () => nav.navigate("CrmBooking", { bookingId: Number(h.BookingId), title: h.BookingNo }) : undefined} />
        ))}
      </Section>
    </ScrollView>
  );
}
