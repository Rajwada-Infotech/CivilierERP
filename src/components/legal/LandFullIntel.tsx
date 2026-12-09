import React from "react";
import { useQuery } from "@tanstack/react-query";
import { getSearchSummary } from "@/api/legalEnquirySearchApi";
import { getFamily, getLandEvents, getLandPreReg, getReconciliation } from "@/api/legalIntelApi";
import { getApprovalContext } from "@/api/legalFlowApi";
import { getLegalRows } from "@/api/legalMastersApi";

/**
 * The rest of the land's story for the Full report & PDF (director / admin view): Land Records Search of its enquiry,
 * parcels and area reconciliation, ownership events with parties, family and inheritance cases, disputes, possession
 * and alternative history, pre-registration classification & conversion, and the land approval decisions.
 * Read-only and print-friendly; every block shows "None recorded." when empty.
 */
type Row = Record<string, unknown>;
const v = (x: unknown) => (x === null || x === undefined || x === "" ? "—" : typeof x === "boolean" ? (x ? "Yes" : "No")
  : typeof x === "string" && /^\d{4}-\d{2}-\d{2}T/.test(x) ? new Date(x).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : String(x));

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="break-inside-avoid border-t border-border pt-4 print:pt-3">
      <h3 className="mb-2 text-xs font-heading font-semibold uppercase tracking-[0.16em] text-primary">{title}</h3>
      {children}
    </section>
  );
}
function Grid({ rows, cols }: { rows: Row[]; cols: [string, string][] }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">None recorded.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="border-b border-border text-left text-[0.6875rem] uppercase tracking-wider text-muted-foreground">{cols.map(([, l]) => <th key={l} className="py-1.5 pr-3 font-medium">{l}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-b border-border/60 align-top">{cols.map(([k]) => <td key={k} className="py-1.5 pr-3">{v(r[k])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** part "search": the enquiry and its Land Records Search (shown at the top of the report); "rest": everything else. */
export function LandFullIntel({ landId, enquiryId, part = "all" }: { landId: number; enquiryId?: number | null; part?: "search" | "rest" | "all" }) {
  const search = useQuery({ queryKey: ["legal-enq-summary", enquiryId], queryFn: () => getSearchSummary(Number(enquiryId)), enabled: !!enquiryId, retry: false });
  const rec = useQuery({ queryKey: ["legal-reconciliation", { landId }], queryFn: () => getReconciliation({ landId }), retry: false });
  const ev = useQuery({ queryKey: ["legal-land-events", landId], queryFn: () => getLandEvents(landId), retry: false });
  const fam = useQuery({ queryKey: ["legal-family", landId], queryFn: () => getFamily(landId), retry: false });
  const cases = useQuery({ queryKey: ["legal-master", "inheritance", landId], queryFn: () => getLegalRows("inheritance", landId), retry: false });
  const disputes = useQuery({ queryKey: ["legal-master", "ownership-dispute", landId], queryFn: () => getLegalRows("ownership-dispute", landId), retry: false });
  const poss = useQuery({ queryKey: ["legal-master", "land-possession", landId], queryFn: () => getLegalRows("land-possession", landId), retry: false });
  const alt = useQuery({ queryKey: ["legal-master", "land-alt-history", landId], queryFn: () => getLegalRows("land-alt-history", landId), retry: false });
  const pre = useQuery({ queryKey: ["legal-land-prereg", landId], queryFn: () => getLandPreReg(landId), retry: false });
  const appr = useQuery({ queryKey: ["legal-approval-context", landId], queryFn: () => getApprovalContext(landId), retry: false });
  const s = search.data;

  const e = s?.enquiry;
  const searchPart = (
    <>
      <Block title="Enquiry">
        {!enquiryId ? <p className="text-sm text-muted-foreground">Entered directly — no enquiry.</p> : !e ? <p className="text-sm text-muted-foreground">{search.isLoading ? "Loading…" : "Not available."}</p> : (
          <dl className="grid gap-3 sm:grid-cols-3">
            {([["Enquiry no.", e.EnquiryNo], ["Project", e.ProjectName], ["Status", e.EnquiryStatus], ["Location", e.LandLocation], ["Mouza / District", [e.MouzaName, e.DistrictName].filter(Boolean).join(", ")],
              ["J.L. no.", e.JLNo], ["RS Dag / Khatian", [e.RsDagNo, e.RsKhatianNo].filter(Boolean).join(" / ")], ["LR Dag / Khatian", [e.LrDagNo, e.LrKhatianNo].filter(Boolean).join(" / ")],
              ["Area offered", e.ApproxArea != null ? `${e.ApproxArea} ${e.AreaUnit ?? ""}` : null]] as [string, unknown][]).map(([k, x]) => (
              <div key={k}><dt className="text-[0.6875rem] uppercase tracking-wider text-muted-foreground">{k}</dt><dd className="text-sm">{v(x)}</dd></div>
            ))}
          </dl>
        )}
      </Block>
      <Block title="Land records search (from the enquiry)">
        {!enquiryId ? <p className="text-sm text-muted-foreground">Entered directly — no enquiry search.</p> : !s ? <p className="text-sm text-muted-foreground">{search.isLoading ? "Loading…" : "Not available."}</p> : (
          <div className="space-y-3">
            <p className="text-sm"><b>Overall status:</b> {s.overall} · {s.figures.completed}/{s.figures.totalSources} sources complete · {s.figures.found} records found · {s.figures.openDiscrepancies} open discrepancies{s.figures.exceptions ? ` · ${s.figures.exceptions} exception(s)` : ""}</p>
            {s.observations.length > 0 && <ul className="list-disc pl-5 text-sm">{s.observations.map((o) => <li key={o}>{o}</li>)}</ul>}
            <Grid rows={s.sources} cols={[["OfficeType", "Source"], ["SourceKind", "Type"], ["Status", "Status"], ["FromYear", "From"], ["Years", "Years searched"], ["Found", "Found"], ["ExceptionNote", "Exception"]]} />
            <Grid rows={s.found} cols={[["OfficeType", "Source"], ["CalendarYear", "Year"], ["DeedNo", "Record / deed"], ["Parties", "Parties"], ["Details", "Details"]]} />
            <Grid rows={(["CS", "RS", "LR"] as const).flatMap((t) => s.records[t].map((r) => ({ Survey: t, ...r })))} cols={[["Survey", "Survey"], ["Khatian", "Khatian"], ["Dag", "Dag"], ["RecordedHolder", "Holder"], ["Area", "Area"], ["Unit", "Unit"], ["LandClass", "Class"], ["RecordStatus", "Status"]]} />
            <Grid rows={s.discrepancies} cols={[["DiscrepancyType", "Discrepancy"], ["RelatedRecord", "Record"], ["PreviousInfo", "Previous"], ["CurrentInfo", "Current"], ["Severity", "Severity"], ["InvestigationStatus", "Status"]]} />
            {s.review && <p className="text-sm"><b>Legal review:</b> {v(s.review.Recommendation)} · risk {v(s.review.RiskLevel)} · {v(s.review.Reviewer)} {v(s.review.ReviewDate)} — {v(s.review.Remarks)}</p>}
          </div>
        )}
      </Block>
    </>
  );
  if (part === "search") return searchPart;
  return (
    <>
      {part === "all" && searchPart}
      <Block title="Parcels & area reconciliation">
        <Grid rows={(rec.data?.parcels ?? []).map((p) => ({ ParcelCode: p.ParcelCode, Dag: [p.RsDagNo && `RS ${p.RsDagNo}`, p.LrDagNo && `LR ${p.LrDagNo}`].filter(Boolean).join(" · "), Unit: p.UnitName,
          ...Object.fromEntries(Object.entries(p.areas)), Check: p.flags.join("; ") || "Consistent" }))}
          cols={[["ParcelCode", "Parcel"], ["Dag", "Dag"], ["Unit", "Unit"], ["Record (parcel)", "Record"], ["CS record", "CS"], ["RS record", "RS"], ["LR record", "LR"], ["Offered", "Offered"], ["Deed", "Deed"], ["Surveyed", "Surveyed"], ["Current ownership", "Ownership"], ["Check", "Check"]]} />
      </Block>
      <Block title="Ownership events">
        <Grid rows={(ev.data?.events ?? []).map((e) => ({ ...e,
          From: e.parties.filter((p) => p.PartyRole === "Transferor").map((p) => `${p.PersonName}${p.ShareFraction ? ` ${p.ShareFraction}` : ""}`).join(", ") || e.PreviousOwnerName,
          To: e.parties.filter((p) => p.PartyRole === "Transferee").map((p) => `${p.PersonName}${p.ShareFraction ? ` ${p.ShareFraction}` : ""}`).join(", ") || e.NewOwnerName }))}
          cols={[["EventDate", "Date"], ["EventType", "Event"], ["From", "From"], ["To", "To"], ["DeedNo", "Deed"], ["ApprovalStatus", "Status"], ["ApprovedByName", "Decided by"]]} />
      </Block>
      <Block title="Family relationships">
        <Grid rows={(fam.data?.members ?? []) as unknown as Row[]} cols={[["FullName", "Name"], ["RelationToDeceased", "Relation to deceased"], ["RelationToRelated", "Link"], ["IsAlive", "Alive"], ["DateOfDeath", "Died"], ["IsMinor", "Minor"], ["RelationshipStatus", "Evidence"]]} />
      </Block>
      <Block title="Inheritance cases">
        <Grid rows={cases.data ?? []} cols={[["DeceasedName", "Deceased"], ["DateOfDeath", "Died"], ["ApplicableFramework", "Framework"], ["PropertyType", "Property"], ["SuccessionType", "Succession"], ["AvailableShareFraction", "Available share"], ["ReviewStatus", "Status"]]} />
      </Block>
      <Block title="Ownership disputes">
        <Grid rows={disputes.data ?? []} cols={[["Claimant", "Claimant"], ["OpposingParty", "Opposing"], ["DisputeType", "Type"], ["DisputedSharePct", "Share %"], ["CourtCaseNo", "Case"], ["NextHearingDate", "Next hearing"], ["DisputeStatus", "Status"]]} />
      </Block>
      <Block title="Possession">
        <Grid rows={poss.data ?? []} cols={[["OccupantName", "Occupant"], ["PossessionType", "Type"], ["StartDate", "From"], ["EndDate", "To"], ["AreaOccupied", "Area"], ["VerificationStatus", "Status"]]} />
      </Block>
      <Block title="Alternative land history">
        <Grid rows={alt.data ?? []} cols={[["Category", "Category"], ["SubcategoryId__label", "Subcategory"], ["ReferenceNo", "Reference"], ["HolderClaimant", "Holder / claimant"], ["RelevantDate", "Date"], ["VerificationStatus", "Status"]]} />
      </Block>
      <Block title="Pre-registration classification & conversion">
        {pre.data && <p className="mb-2 text-sm"><b>{pre.data.ok ? "Clear to register" : "Registration blocked"}</b>{pre.data.blockers.length ? ` — ${pre.data.blockers.join("; ")}` : ""}</p>}
        <Grid rows={(pre.data?.parcels ?? []) as unknown as Row[]} cols={[["ParcelCode", "Parcel"], ["CurrentClass", "Current class"], ["ProposedClass", "Proposed"], ["ConversionRequired", "Conversion"], ["ConversionStage", "When"], ["AssessmentStatus", "Assessment"], ["ConversionStatus", "Conversion status"], ["gate", "Gate"]]} />
      </Block>
      <Block title="Land approval decisions">
        <Grid rows={(appr.data?.history ?? []) as unknown as Row[]} cols={[["Decision", "Decision"], ["OfferedPrice", "Offered ₹"], ["NegotiatedPrice", "Negotiated ₹"], ["ApprovedPrice", "Approved ₹"], ["Conditions", "Conditions"], ["RiskAcceptance", "Risk acceptance"], ["DecidedByName", "By"], ["DecidedAt", "Date"]]} />
        {(appr.data?.risks.length ?? 0) > 0 && <p className="mt-2 text-sm"><b>Outstanding risks:</b> {appr.data!.risks.map((r) => `${r.level}: ${r.text}`).join(" · ")}</p>}
      </Block>
    </>
  );
}
