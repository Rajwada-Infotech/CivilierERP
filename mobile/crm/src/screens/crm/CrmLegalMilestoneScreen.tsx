// Legal Milestones: one booking's legal journey, the web's record (src/pages/CRM/CrmLegalMilestones.tsx JourneyRecord).
// What is done or locked comes from the server (D_<step> / L_<step>); buildWorkflowModel names each step, says what
// blocks it and where it is worked, and is the web page's own, kept word for word: change both together.
import { useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { useRoute, useNavigation, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, CircleDot, Lock } from "lucide-react-native";
import { crmGet, type Row } from "@/api/crmApi";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import type { MainStackParamList } from "@/navigation/MainStack";
import { AGREEMENT_STEP_NAMES, CERT_STATUS_LABEL } from "./crmRegisters";
import { ActionKey, Bar, Kv, Page, Pill, Section, Tap, joinDot, useCardStyle } from "./ui";

const API = "/api/crm/legal-milestones";
const CERTIFICATE_TERMS = { ONE: "Occupancy or Completion Certificate" };

const AGREEMENT_STEPS: { key: string; hint: string; tab: string }[] = [
  { key: "agrInit", hint: "Agreement shell is created once booking is approved & initial booking amount clears", tab: "overview" },
  { key: "agrLegal", hint: "Assign a legal executive to prepare and track the paperwork", tab: "legal" },
  { key: "agrPapers", hint: "Collect and upload every mandatory Agreement document", tab: "documents" },
  { key: "agrSenior", hint: "Senior Legal Approval under Approval Setup: CRM Agreement", tab: "legal" },
  { key: "agrSent", hint: "Share draft agreement to customer portal", tab: "legal" },
  { key: "agrCustomer", hint: "Customer reviews and approves the agreement", tab: "legal" },
  { key: "agrDate", hint: "Mutual signing date agreed & approved", tab: "legal" },
  { key: "agrExecuted", hint: "All mandatory documents Verified and agreement marked Executed", tab: "legal" },
];

interface StageBlocker {
  label: string;
  linkLabel?: string;
  linkPath?: string;
}

interface Stage {
  key: string;
  label: string;
  sublabel: string;
  no: string | null;
  status: string | null;
  isDone: boolean;
  isLocked: boolean;
  blockers: StageBlocker[];
  unlockedHint: string;
  action: { path: string; label?: string };
  liveDetails?: string[];
}

interface Phase {
  key: string;
  title: string;
  trackLabel: string;
  description: string;
  isApplicable: boolean;
  stages: Stage[];
}

interface WorkflowModel {
  isPhysicallyComplete: boolean;
  requiresHandoverBeforeDeed: boolean;
  needsOcCc: boolean;
  agreementDone: boolean;
  afsRegistered: boolean;
  loanBlocked: boolean;
  sections: Phase[];
  progressChecks: { label: string; done: boolean }[];
  journeyLabel: { text: string; done: boolean };
  doneCount: number;
  totalCount: number;
}

function deedInternalStageHint(t: any): string {
  if (t.SalesDeedId == null) return "Not drafted yet — start Sale Deed preparation";
  if (!t.DeedLegalExecutiveId) return "Drafted — next: assign Legal Executive";
  const req = Number(t.DeedDocsRequired || 0);
  const up = Number(t.DeedDocsUploaded || 0);
  const ver = Number(t.DeedDocsVerified || 0);
  if (req > 0 && up < req) return `Drafted — documents uploaded (${up}/${req})`;
  if (t.DeedSeniorApprovalStatus !== "Approved") {
    return `Documents ready — awaiting Senior Approval (${t.DeedSeniorApprovalStatus || "Pending"})`;
  }
  if (!t.DeedSentToCustomerAt) return "Senior approved — send Sale Deed to Customer";
  if (t.DeedCustomerApprovalStatus !== "Approved") {
    return `Sent to customer — awaiting Customer Approval (${t.DeedCustomerApprovalStatus || "Pending"})`;
  }
  if (t.DeedDirectorApprovalStatus !== "Approved") {
    return `Customer approved — awaiting Director Approval (${t.DeedDirectorApprovalStatus || "Pending"})`;
  }
  if (req > 0 && ver < req) return `Director approved — verify mandatory docs (${ver}/${req})`;
  return "Director approved";
}

function buildWorkflowModel(t: any): WorkflowModel {
  const isParkingOnly = t.IsParkingOnly === 1 || t.IsParkingOnly === true;
  const isPlot = t.IsPlotBooking === 1;
  const isPhysicallyComplete = t.ProjectType === "ReadyToMove" || t.ProjectStatus === "Completed";
  const directHandover = !isParkingOnly && (isPlot || isPhysicallyComplete);
  const requiresHandoverBeforeDeed = t.RequiresHandoverBeforeDeed === 1
    || (t.ProjectType === "UnderConstruction" && t.ProjectStatus !== "Completed");

  const done = (key: string) => t[`D_${key}`] === 1;
  const locked = (key: string) => t[`L_${key}`] === 1;

  const bookingId = t.BookingId;
  const agreementDone = done("agrExecuted");
  const afsRegistered = done("afsReg");
  const handoverDone = done("handover");

  const nocType: "Bank" | "Organisation" = t.NocResolvedType === "Bank" ? "Bank" : "Organisation";
  const isLoanFinanced = nocType === "Bank";
  const nocNo = nocType === "Bank" ? t.BankNocNo : t.OrgNocNo;
  const nocStatus = nocType === "Bank" ? t.BankNocStatus : t.OrgNocStatus;
  const hasNocRecord = !!nocStatus;
  const needsOcCc = !isParkingOnly && !isPlot;
  const loanSanction = t.LoanSanctionStatus || null;
  const loanBlocked = t.FinancingType === "LoanFinanced"
    && t.HasOutstandingDues === 1
    && !["Sanctioned", "Disbursed"].includes(loanSanction || "");

  const agreementStages: Stage[] = AGREEMENT_STEPS.map((st, i) => {
    const live: string[] = [];
    if (st.key === "agrPapers" && Number(t.AgrPapersAsked || 0) > 0 && !done(st.key)) {
      live.push(`${t.AgrPapersIn || 0} of ${t.AgrPapersAsked} mandatory papers uploaded`);
    }
    const prevName = AGREEMENT_STEP_NAMES[i - 1];
    return {
      key: st.key,
      label: AGREEMENT_STEP_NAMES[i],
      sublabel: done(st.key) ? "Completed" : st.hint,
      no: i === 0 ? t.AgreementNo || null : null,
      status: null,
      isDone: done(st.key),
      isLocked: locked(st.key),
      blockers: locked(st.key) && prevName
        ? [{ label: `Waiting on: ${prevName}` }]
        : [],
      unlockedHint: prevName ? `Waits for: ${prevName}` : "Ready",
      liveDetails: live,
      action: { path: `/crm/agreements?${t.AgreementId ? `id=${t.AgreementId}&` : ""}tab=${st.tab}`, label: "Open Agreement" },
    };
  });

  // Exact prerequisite blockers for downstream gated steps
  const afsRegBlockers: StageBlocker[] = [];
  if (!agreementDone) afsRegBlockers.push({ label: "Agreement must be Executed first", linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}${t.AgreementId ? `&id=${t.AgreementId}` : ""}&tab=legal` });
  else if (t.AfsQPStatus !== "Confirmed" && !afsRegistered) afsRegBlockers.push({ label: "Confirm Agreement Registration Fees first", linkLabel: "AFS Fees", linkPath: `/crm/agreements?bookingId=${bookingId}${t.AgreementId ? `&id=${t.AgreementId}` : ""}&tab=afs-payment` });

  // Every unit and plot sale registers its agreement; parking-only has its own rule where it is used.
  const agreementGateDone = afsRegistered;
  const agreementGateLabel = "Agreement for Sale must be Registered (Visit 1)";
  const ocCcBlockers: StageBlocker[] = !agreementGateDone
    ? [{ label: agreementGateLabel, linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}${t.AgreementId ? `&id=${t.AgreementId}` : ""}&tab=afs-registry` }]
    : [];

  const prePossBlockers: StageBlocker[] = [];
  if (!afsRegistered) prePossBlockers.push({ label: "Agreement for Sale must be Registered (Visit 1)", linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}${t.AgreementId ? `&id=${t.AgreementId}` : ""}&tab=afs-registry` });
  if (needsOcCc && t.OcCcReceived !== 1) prePossBlockers.push({ label: `${CERTIFICATE_TERMS.ONE} must be Received`, linkLabel: "OC / CC", linkPath: `/crm/oc-cc${t.ProjectId ? `?open=${t.ProjectId}` : ""}` });

  const prePossLive: string[] = [];
  if (t.PrePossessionStatus && !done("prePossession")) {
    prePossLive.push(
      `Docs: ${t.PrePossessionDocCheck ? "✓" : "Pending"}`,
      `${isPlot ? "Boundary/Site" : "Quality"}: ${t.PrePossessionQualityCheck ? "✓" : "Pending"}`,
      `${isPlot ? "Plot Readiness" : "Utilities"}: ${t.PrePossessionUtilityCheck ? "✓" : "Pending"}`,
      `Dues: ${t.HasOutstandingDues === 1 ? "Outstanding" : "✓ Clear"}`,
    );
  }

  const noticeBlockers: StageBlocker[] = [];
  if (!afsRegistered) noticeBlockers.push({ label: "Agreement for Sale must be Registered", linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}${t.AgreementId ? `&id=${t.AgreementId}` : ""}&tab=afs-registry` });
  if (needsOcCc && t.OcCcReceived !== 1) noticeBlockers.push({ label: `${CERTIFICATE_TERMS.ONE} required`, linkLabel: "OC / CC", linkPath: `/crm/oc-cc${t.ProjectId ? `?open=${t.ProjectId}` : ""}` });
  if (!done("prePossession")) noticeBlockers.push({ label: `Pre-Possession Check must be Ready (currently ${t.PrePossessionStatus || "Not started"})`, linkLabel: "Possession", linkPath: `/crm/possession?booking=${bookingId}` });

  const handoverBlockers: StageBlocker[] = [];
  if (isParkingOnly) {
    if (!agreementDone) handoverBlockers.push({ label: "Agreement / Allotment must be Executed first", linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}${t.AgreementId ? `&id=${t.AgreementId}` : ""}&tab=legal` });
  } else {
    if (!agreementGateDone) handoverBlockers.push({ label: agreementGateLabel, linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}${t.AgreementId ? `&id=${t.AgreementId}` : ""}&tab=afs-registry` });
    if (!directHandover) {
      if (!done("prePossession")) handoverBlockers.push({ label: `Pre-Possession must remain Ready (${t.PrePossessionStatus || "Not started"})`, linkLabel: "Possession", linkPath: `/crm/possession?booking=${bookingId}` });
      if (t.PossessionNoticeStatus !== "Acknowledged") handoverBlockers.push({ label: `Customer must acknowledge Possession Notice (${t.PossessionNoticeStatus || "Not sent"})`, linkLabel: "Notice", linkPath: `/crm/possession?booking=${bookingId}` });
    }
  }
  if (["Pending", "Approved"].includes(nocStatus || "")) handoverBlockers.push({ label: `${nocType} NOC is ${nocStatus} — must be Issued`, linkLabel: "Open NOC", linkPath: `/crm/noc?bookingId=${bookingId}&nocType=${nocType}` });
  if (t.HasOutstandingDues === 1) handoverBlockers.push({ label: "All booking payment milestones must be Paid or Waived", linkLabel: "Payments", linkPath: `/crm/payments?bookingId=${bookingId}` });

  const saleDeedBlockers: StageBlocker[] = [];
  if (!agreementGateDone) saleDeedBlockers.push({ label: agreementGateLabel, linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}&tab=afs-registry` });
  if (t.SalesDeedId == null && loanBlocked) {
    saleDeedBlockers.push({
      label: `Home Loan must be Sanctioned or Disbursed (${loanSanction || "No loan recorded"})`,
      linkLabel: "Loan Tracking",
      linkPath: `/crm/loan-details?bookingId=${bookingId}`,
    });
  }
  if (t.SalesDeedId == null && requiresHandoverBeforeDeed && !handoverDone) {
    saleDeedBlockers.push({
      label: "Under-Construction rule: Physical Handover must complete before Sale Deed",
      linkLabel: "Possession",
      linkPath: `/crm/possession?booking=${bookingId}`,
    });
  }

  const deedStatus = t.DeedRegistrationNo ? "Registered"
    : t.DeedExecutedBy ? "Executed"
    : t.SalesDeedId != null ? "Drafted"
    : null;

  const qpFeeMissing = t.SalesDeedId != null && (Number(t.DeedStampDuty || 0) + Number(t.DeedRegistrationFee || 0) <= 0);
  const qpBlockers: StageBlocker[] = [];
  if (!agreementGateDone) qpBlockers.push({ label: agreementGateLabel, linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}&tab=afs-registry` });
  if (t.SalesDeedId == null || !done("salesDeed")) {
    qpBlockers.push({
      label: `Sale Deed must be Director Approved first${t.SalesDeedId == null ? " (not started)" : ` (${t.DeedDirectorApprovalStatus || "Pending"})`}`,
      linkLabel: "Sale Deed",
      linkPath: `/crm/sales-deed?bookingId=${bookingId}`,
    });
  }

  const regBlockers: StageBlocker[] = [];
  if (!agreementGateDone) regBlockers.push({ label: agreementGateLabel });
  if (t.QueryPaymentStatus !== "Confirmed") {
    regBlockers.push({
      label: `Deed Registration Fees must be Confirmed (${t.QueryPaymentStatus || "Pending"})`,
      linkLabel: "Fees Tab",
      linkPath: `/crm/sales-deed?bookingId=${bookingId}&tab=Query+Payment`,
    });
  }

  const mutBlockers: StageBlocker[] = [];
  if (!agreementGateDone) mutBlockers.push({ label: agreementGateLabel });
  if (t.RegistryStatus !== "Completed") {
    mutBlockers.push({
      label: `Sale Deed Registry (Visit 2) must be Completed (${t.RegistryStatus || "Not started"})`,
      linkLabel: "Registry",
      linkPath: `/crm/sales-deed?bookingId=${bookingId}&tab=Registry`,
    });
  }

  const sections: Phase[] = [
    {
      key: "agreement",
      title: "Agreement Preparation & Signing",
      trackLabel: "Phase 1 · Mandatory Foundation",
      isApplicable: true,
      description: "Agreement draft, legal assignment, document verification, senior & customer approval, signing date, and final execution.",
      stages: agreementStages,
    },
    {
      key: "afsVisit1",
      title: "Sub-Registrar Visit 1 — Agreement Registration",
      trackLabel: "Phase 2 · Mandatory Anchor",
      isApplicable: !isParkingOnly,
      description: "Registering the Agreement for Sale anchors ownership protection and unlocks NOC, Possession, and downstream conveyance.",
      stages: [
        {
          key: "afsQP",
          label: "Agreement Registration Fees",
          sublabel: "Stamp duty & registration fee confirmation prior to Visit 1",
          no: t.AfsQPNo || null,
          status: t.AfsQPStatus || null,
          isDone: done("afsQP"),
          isLocked: locked("afsQP"),
          blockers: !agreementDone ? [{ label: "Agreement must be Executed first", linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}&tab=legal` }] : [],
          unlockedHint: "Unlocks once the Agreement is Executed",
          action: { path: `/crm/agreements?${t.AgreementId ? `id=${t.AgreementId}&` : ""}tab=afs-payment`, label: "Open AFS Fees" },
        },
        {
          key: "afsReg",
          label: "Agreement Registry",
          sublabel: "Sub-Registrar appearance (Visit 1) — marks Agreement Registered",
          no: t.AfsRegNo || null,
          status: t.AfsRegistryStatus || null,
          isDone: done("afsReg"),
          isLocked: locked("afsReg"),
          blockers: afsRegBlockers,
          unlockedHint: "Requires AFS Registration Fees to be Confirmed first",
          action: { path: `/crm/agreements?${t.AgreementId ? `id=${t.AgreementId}&` : ""}tab=afs-registry`, label: "Open AFS Registry" },
        },
      ],
    },
    {
      key: "noc",
      title: "No Objection Certificate",
      trackLabel: "Parallel Clearance Track",
      isApplicable: !isParkingOnly,
      description: isLoanFinanced
        ? "Loan-financed booking — obtain Bank NOC clearing the lender's charge once the Agreement is Registered."
        : "Self-funded booking — obtain Organisation NOC confirming no builder dues/objections once the Agreement is Registered.",
      stages: [
        {
          key: "noc",
          label: isLoanFinanced ? "No Objection Certificate — Bank" : "No Objection Certificate — Organisation",
          sublabel: isLoanFinanced
            ? "Single clearance step for loan-financed buyers"
            : "Single clearance step for self-funded buyers",
          no: nocNo || null,
          status: nocStatus || null,
          isDone: done("noc"),
          isLocked: locked("noc"),
          blockers: !agreementGateDone
            ? [{ label: agreementGateLabel, linkLabel: "Agreement", linkPath: `/crm/agreements?bookingId=${bookingId}&tab=afs-registry` }]
            : [],
          unlockedHint: "Unlocks once the Agreement for Sale is Registered",
          action: { path: `/crm/noc?nocType=${nocType}`, label: nocStatus ? "Open NOC" : "Request NOC" },
        },
      ],
    },
    {
      key: "possession",
      title: isParkingOnly ? "Parking Slot Handover" : "Possession & Key Handover",
      trackLabel: isParkingOnly
        ? "Direct Slot Handover (Parking Track)"
        : requiresHandoverBeforeDeed ? "Required Before Sale Deed (Under Construction)" : "Parallel With Sale Deed (Completed / Ready)",
      isApplicable: true,
      description: isParkingOnly
        ? "With Agreement Executed and full payment cleared, schedule and complete physical parking slot / access handover."
        : isPlot
          ? "With Agreement Registered, complete site/boundary check, issue Possession Notice, and hand over plot possession."
          : requiresHandoverBeforeDeed
            ? "For under-construction projects, OC/CC -> Pre-Possession Inspection -> Possession Notice -> Physical Handover MUST complete before the Sale Deed can be prepared."
            : "With OC/CC issued and Agreement Registered, complete Pre-Possession Inspection, issue the Notice, and hand over keys.",
      stages: [
        ...(needsOcCc ? [{
          key: "ocCc",
          label: CERTIFICATE_TERMS.ONE,
          sublabel: t.OcCcSource === "block"
            ? "Verified against this booking's specific block certificate coverage"
            : "Authority certificate recorded at project/block level",
          no: null,
          status: t.OcCcReceived === 1 ? CERT_STATUS_LABEL.Received : "Pending",
          isDone: done("ocCc"),
          isLocked: locked("ocCc"),
          blockers: ocCcBlockers,
          unlockedHint: "Tracked on the OC / CC module for this project/block",
          action: { path: `/crm/oc-cc${t.ProjectId ? `?open=${t.ProjectId}` : ""}`, label: "Open OC / CC" },
        }] : []),
        ...(!isParkingOnly && !directHandover ? [{
          key: "prePossession",
          label: "Pre-Possession Inspection",
          sublabel: isPlot ? "Site documents, boundary demarcation, readiness & dues verification" : "Site documents, quality snag inspection, utility readiness & dues verification",
          no: null,
          status: t.PrePossessionStatus || null,
          isDone: done("prePossession"),
          isLocked: locked("prePossession"),
          blockers: prePossBlockers,
          unlockedHint: isPlot ? "Requires Agreement Registered" : `Requires Agreement Registered & ${CERTIFICATE_TERMS.ONE} Issued`,
          liveDetails: prePossLive,
          action: { path: "/crm/possession", label: t.PrePossessionStatus ? "Open Inspection" : "Start Check" },
        },
        {
          key: "possessionNotice",
          label: "Possession Notice",
          sublabel: "Formal offer of possession with offered date — requires buyer acknowledgement",
          no: t.PossessionNoticeNo || null,
          status: t.PossessionNoticeStatus || null,
          isDone: done("possessionNotice"),
          isLocked: locked("possessionNotice"),
          blockers: noticeBlockers,
          unlockedHint: "Requires Pre-Possession Inspection to be Ready",
          action: { path: "/crm/possession", label: t.PossessionNoticeStatus ? "Open Notice" : "Issue Notice" },
        }] : []),
        {
          key: "handover",
          label: isParkingOnly ? "Parking Slot Handover" : "Physical Handover",
          sublabel: isParkingOnly
            ? "Slot access / allocation handover after dues cleared & Agreement executed"
            : "Key handover after dues cleared, no open snags, acknowledged notice & no pending NOC",
          no: null,
          status: t.HandoverStatus || null,
          isDone: done("handover"),
          isLocked: locked("handover"),
          blockers: handoverBlockers,
          unlockedHint: isParkingOnly ? "Requires Agreement Executed & Full Dues Cleared" : "Requires Acknowledged Notice, Dues Cleared & NOC Issued",
          liveDetails: Number(t.HandoverOpenSnags || 0) > 0 ? [`${t.HandoverOpenSnags} open snag(s)`] : [],
          action: { path: "/crm/possession", label: t.HandoverStatus ? "Open Handover" : "Schedule Handover" },
        },
      ],
    },
    {
      key: "saleDeed",
      title: "Sale Deed Preparation & Approvals",
      trackLabel: requiresHandoverBeforeDeed ? "Unlocks After Handover & Loan Clearance" : "Conveyance Track",
      isApplicable: !isParkingOnly,
      description: requiresHandoverBeforeDeed
        ? "Under-construction project: requires Agreement Registered, Home Loan Sanctioned/Disbursed (if loan-financed), and Physical Handover Completed before Sale Deed creation."
        : "Project is Ready-to-Move / Completed: Sale Deed opens after Agreement Registration and Loan Sanction (Handover runs independently).",
      stages: [
        {
          key: "salesDeed",
          label: "Sale Deed (Director Approved)",
          sublabel: deedInternalStageHint(t),
          no: t.DeedNo || null,
          status: deedStatus,
          isDone: done("salesDeed"),
          isLocked: locked("salesDeed"),
          blockers: saleDeedBlockers,
          unlockedHint: requiresHandoverBeforeDeed
            ? "Requires Agreement Registered, Loan Cleared & Handover Completed"
            : "Requires Agreement Registered & Loan Cleared",
          liveDetails: t.SalesDeedId != null && !done("salesDeed")
            ? [
                t.DeedSeniorApprovalStatus ? `Senior: ${t.DeedSeniorApprovalStatus}` : null,
                t.DeedCustomerApprovalStatus ? `Customer: ${t.DeedCustomerApprovalStatus}` : null,
                t.DeedDirectorApprovalStatus ? `Director: ${t.DeedDirectorApprovalStatus}` : null,
              ].filter((x): x is string => Boolean(x))
            : [],
          action: { path: t.SalesDeedId != null ? `/crm/sales-deed?deedId=${t.SalesDeedId}` : "/crm/sales-deed", label: t.SalesDeedId != null ? "Open Sale Deed" : "Prepare Deed" },
        },
      ],
    },
    {
      key: "afsVisit2",
      title: "Sub-Registrar Visit 2 — Sale Deed Registration",
      trackLabel: "Statutory Conveyance",
      isApplicable: !isParkingOnly,
      description: "Stamp duty & registration fee payment followed by Visit 2 Sub-Registrar execution transferring permanent legal title.",
      stages: [
        {
          key: "queryPayment",
          label: "Deed Registration Fees",
          sublabel: qpFeeMissing
            ? "Enter Stamp Duty & Registration Fee values on the Sale Deed before starting registration fees"
            : "Stamp duty & fee paid against final Director-approved Sale Deed",
          no: t.QPNo || null,
          status: t.QueryPaymentStatus || null,
          isDone: done("queryPayment"),
          isLocked: locked("queryPayment"),
          blockers: qpBlockers,
          unlockedHint: "Requires AFS Registered & Director Approved Sale Deed",
          liveDetails: qpFeeMissing && !done("queryPayment") ? ["Stamp duty / fee amounts not entered on Sale Deed yet"] : [],
          action: { path: "/crm/sales-deed?tab=Query+Payment", label: "Open Fees Tab" },
        },
        {
          key: "registry",
          label: "Deed Registry",
          sublabel: "Sub-Registrar Visit 2 completed & registration number recorded",
          no: t.RegNo || null,
          status: t.RegistryStatus || null,
          isDone: done("registry"),
          isLocked: locked("registry"),
          blockers: regBlockers,
          unlockedHint: "Requires Deed Registration Fees Confirmed first",
          action: { path: "/crm/sales-deed?tab=Registry", label: "Open Registry" },
        },
      ],
    },
    {
      key: "mutation",
      title: "Post-Registration — Property Mutation",
      trackLabel: "Final Municipal Record Update",
      isApplicable: !isParkingOnly,
      description: "Update municipal land/revenue records (Khata / Mutation / Dakhil Kharij) after Sale Deed Registration completes.",
      stages: [
        {
          key: "mutation",
          label: "Property Mutation (Khata Transfer)",
          sublabel: "Municipal record mutation application and approval post-registry",
          no: t.MutationNo || null,
          status: t.MutationStatus || null,
          isDone: done("mutation"),
          isLocked: locked("mutation"),
          blockers: mutBlockers,
          unlockedHint: "Requires Deed Registry (Visit 2) Completed first",
          action: { path: "/crm/mutation", label: t.MutationStatus ? "Open Mutation" : "Apply Mutation" },
        },
      ],
    },
  ];

  const applicableSections = sections.filter((sec) => sec.isApplicable);
  const applicableStages = applicableSections.flatMap((sec) => sec.stages);
  const doneCount = applicableStages.filter((s) => s.isDone).length;
  const totalCount = applicableStages.length;

  const progressChecks = applicableSections.map((sec) => ({
    label: sec.title,
    done: sec.stages.length > 0 && sec.stages.every((s) => s.isDone),
  }));

  const firstOpen = applicableStages.find((s) => !s.isDone && !s.isLocked);
  const firstPending = applicableStages.find((s) => !s.isDone);
  const journeyLabel: { text: string; done: boolean } = !firstPending
    ? { text: "Journey Complete", done: true }
    : firstOpen
      ? { text: firstOpen.label, done: false }
      : { text: `Blocked on: ${firstPending.label}`, done: false };

  return {
    isPhysicallyComplete,
    requiresHandoverBeforeDeed,
    needsOcCc,
    agreementDone,
    afsRegistered,
    loanBlocked,
    sections,
    progressChecks,
    journeyLabel,
    doneCount,
    totalCount,
  };
}

type PhaseState = "done" | "open" | "waiting";
const phaseState = (sec: Phase): PhaseState => {
  if (sec.stages.length && sec.stages.every((s) => s.isDone)) return "done";
  return sec.stages.some((s) => !s.isDone && !s.isLocked) ? "open" : "waiting";
};
const phaseNext = (sec: Phase) => sec.stages.find((s) => !s.isDone && !s.isLocked);
const firstLockedInPhase = (sec: Phase) => sec.stages.find((s) => !s.isDone && s.isLocked);

const PHASE_SHORT: Record<string, string> = {
  agreement: "Agreement", afsVisit1: "Agmt. reg.", noc: "NOC", possession: "Possession",
  saleDeed: "Sale deed", afsVisit2: "Deed reg.", mutation: "Mutation",
};
const PHASE_WORD: Record<PhaseState, string> = { done: "Done", open: "Action Open", waiting: "Blocked / Waiting" };
const phaseName = (sec: Phase) => PHASE_SHORT[sec.key] ?? sec.title;
const workableNow = (m: WorkflowModel) => m.sections.filter((s) => s.isApplicable).flatMap((sec) => { const n = phaseNext(sec); return n ? [{ sec, n }] : []; });

const pctOf = (m: WorkflowModel) => (m.totalCount ? Math.round((m.doneCount / m.totalCount) * 100) : 0);
/** One booking on the Legal Milestones list, from the same model (the web's COLS). */
export const legalJourney = (t: Row) => {
  const m = buildWorkflowModel(t);
  return {
    done: m.journeyLabel.done, text: m.journeyLabel.text, pct: pctOf(m), doneCount: m.doneCount, totalCount: m.totalCount,
    handoverFirst: m.requiresHandoverBeforeDeed, needsOcCc: m.needsOcCc,
    now: workableNow(m).map((x) => `${x.n.label} (${phaseName(x.sec)})`),
    // The web's journeyBar caption (CrmLegalMilestones.tsx).
    caption: m.journeyLabel.done ? "Journey complete" : (() => { const at = m.sections.filter((s) => s.isApplicable && phaseState(s) === "open").map(phaseName); return at.length ? `Active: ${at.join(" · ")}` : "Waiting on prerequisite"; })(),
  };
};

/** A web page's address as this app's screen for the booking. */
function usePath(bookingId: number, title: string) {
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  return (path: string) => {
    const p = { bookingId, title };
    if (path.startsWith("/crm/agreements")) nav.navigate("CrmAgreement", p);
    else if (path.startsWith("/crm/noc")) nav.navigate("CrmNoc", p);
    else if (path.startsWith("/crm/oc-cc")) nav.navigate("CrmRegister", { register: "oc-cc" });
    else if (path.startsWith("/crm/possession")) nav.navigate("CrmPossession", p);
    else if (path.startsWith("/crm/sales-deed")) nav.navigate("CrmSaleDeed", p);
    else if (path.startsWith("/crm/mutation")) nav.navigate("CrmMutation", p);
    else if (path.startsWith("/crm/loan-details")) nav.navigate("CrmLoanTracking", p);
    else if (path.startsWith("/crm/payments")) nav.navigate("CrmBooking", { ...p, focus: "money" });
    else nav.navigate("CrmBooking", p);
  };
}

function StageLine({ stage, go }: { stage: Stage; go: (path: string) => void }) {
  const b = useBrand();
  const workable = !stage.isDone && !stage.isLocked;
  const small = { fontSize: 12.5, lineHeight: 17, fontFamily: fonts.body.regular, color: b.textSecondary } as const;
  const under = joinDot(stage.no, stage.isDone ? stage.status || "Done" : stage.status);
  return (
    <View style={{ flexDirection: "row", gap: 10, paddingVertical: 11, borderTopWidth: 1, borderTopColor: b.border }}>
      <View style={{ width: 20, height: 20, borderRadius: 10, marginTop: 1, alignItems: "center", justifyContent: "center",
        backgroundColor: stage.isDone ? b.success : "transparent", borderWidth: stage.isDone ? 0 : workable ? 2 : 1, borderColor: workable ? b.accent : b.border }}>
        {stage.isDone ? <Check size={11} color="#fff" /> : workable ? null : <Lock size={9} color={b.textFaint} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Tap disabled={!stage.isDone} onPress={() => go(stage.action.path)} accessibilityRole={stage.isDone ? "button" : undefined} accessibilityLabel={stage.isDone ? `Open ${stage.label}` : stage.label}>
          <Text style={{ fontSize: 14, fontFamily: workable ? fonts.heading.semibold : fonts.body.medium, color: stage.isLocked && !stage.isDone ? b.textSecondary : b.textPrimary }}>{stage.label}</Text>
          {under ? <Text style={{ ...small, color: stage.isDone ? b.success : b.textSecondary }}>{under}</Text> : null}
        </Tap>
        {workable ? <Pill label="Ready to work" tone={b.accent} /> : null}
        {!stage.isDone ? <Text style={small}>{stage.isLocked ? stage.unlockedHint : stage.sublabel}</Text> : null}
        {!stage.isDone && stage.isLocked ? stage.blockers.map((x) => (
          <Tap key={x.label} disabled={!x.linkPath} onPress={() => x.linkPath && go(x.linkPath)} accessibilityRole={x.linkPath ? "button" : undefined}>
            <Text style={{ ...small, color: b.warning }}>
              {`Blocked: ${x.label}`}
              {x.linkPath ? <Text style={{ fontFamily: fonts.heading.semibold, textDecorationLine: "underline" }}>{`  ${x.linkLabel || "Fix"}`}</Text> : null}
            </Text>
          </Tap>
        )) : null}
        {!stage.isDone && stage.liveDetails?.length ? <Text style={small}>{joinDot(...stage.liveDetails)}</Text> : null}
        {workable ? <View style={{ flexDirection: "row", marginTop: 4 }}><ActionKey label={stage.action.label ?? (stage.status ? "Continue" : "Start")} onPress={() => go(stage.action.path)} /></View> : null}
      </View>
    </View>
  );
}

function PhaseBlock({ sec, go }: { sec: Phase; go: (path: string) => void }) {
  const b = useBrand();
  const card = useCardStyle();
  const st = phaseState(sec);
  const [open, setOpen] = useState(st === "open");
  const lockedStage = firstLockedInPhase(sec);
  const note = st === "done" ? "All steps complete" : st === "open" ? `Next action: ${phaseNext(sec)?.label ?? "—"}`
    : lockedStage?.blockers[0]?.label || lockedStage?.unlockedHint || "Waiting on earlier phase";
  const tone = st === "done" ? b.success : st === "open" ? b.accent : b.textFaint;
  const Icon = st === "done" ? Check : st === "open" ? CircleDot : Lock;
  return (
    <View style={{ ...card, paddingHorizontal: 14 }}>
      <Tap onPress={() => setOpen((o) => !o)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 13 }}>
        <View style={{ width: 30, height: 30, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: tone }}><Icon size={14} color="#fff" /></View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{sec.title}</Text>
          <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textFaint }}>{sec.trackLabel}</Text>
          <Text numberOfLines={open ? undefined : 2} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{note}</Text>
        </View>
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          <Pill label={PHASE_WORD[st]} tone={tone} />
          <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textSecondary }}>{`${sec.stages.filter((s) => s.isDone).length} / ${sec.stages.length}`}</Text>
        </View>
        {open ? <ChevronUp size={16} color={b.textFaint} /> : <ChevronDown size={16} color={b.textFaint} />}
      </Tap>
      {open ? (
        <View style={{ paddingBottom: 6 }}>
          <Text style={{ fontSize: 12.5, lineHeight: 17, fontFamily: fonts.body.regular, color: b.textSecondary, paddingBottom: 10 }}>{sec.description}</Text>
          {sec.stages.map((s) => <StageLine key={s.key} stage={s} go={go} />)}
        </View>
      ) : null}
    </View>
  );
}

export default function CrmLegalMilestoneScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmLegalMilestone">>();
  const bookingId = Number(params.bookingId);
  const b = useBrand();
  const q = useQuery<Row>({ queryKey: ["crm-legal-milestone-booking", bookingId], queryFn: () => crmGet(`${API}/booking/${bookingId}`) });
  const t = q.data;
  const go = usePath(bookingId, t?.ApplicantName || t?.BookingNo || "Booking");

  if (q.isLoading || q.isError || !t) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        {q.isLoading ? <ActivityIndicator size="large" color={b.accent} />
          : <Text style={{ fontSize: 15, fontFamily: fonts.body.medium, color: b.danger, textAlign: "center" }}>{(q.error as Error | null)?.message || "Couldn't load the legal journey."}</Text>}
      </View>
    );
  }

  const m = buildWorkflowModel(t);
  const parking = t.IsParkingOnly === 1 || t.IsParkingOnly === true;
  const nowOpen = workableNow(m);
  const first = nowOpen[0];
  const caption = m.journeyLabel.done ? "Journey complete" : nowOpen.length ? `Active: ${nowOpen.map((x) => phaseName(x.sec)).join(" · ")}` : "Waiting on prerequisite";
  const nextTitle = m.journeyLabel.done ? "Legal journey complete" : first ? `Next open action: ${first.n.label} (${phaseName(first.sec)})`
    : "No legal action currently unlocked — resolve highlighted gate blockers";
  const nextSub = m.journeyLabel.done ? "All mandatory legal, possession, conveyance, and mutation steps are complete."
    : nowOpen.length > 1 ? `${nowOpen.length} parallel steps can be worked right now: ${nowOpen.map((x) => x.n.label).join(" · ")}.`
    : first ? first.n.sublabel : "Expand the Waiting phases below to jump directly to the blocking requirement (Agreement Visit 1, OC/CC, Loan Sanction, or Dues).";

  return (
    <Page gap={12} onRefresh={() => q.refetch()}>
      <Section title={String(t.ApplicantName || "—")} right={<Pill label={m.journeyLabel.done ? "Complete" : nowOpen.length ? `${nowOpen.length} Open` : "Blocked"} tone={m.journeyLabel.done ? b.success : nowOpen.length ? b.accent : b.warning} />}>
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary }}>
            {joinDot(`Legal Journey · ${t.BookingNo || "—"}`, t.BookingIsFrozen ? "Booking Frozen" : null, t.IsPlotBooking === 1 ? "Plot Sale" : null, parking ? "Parking Only" : null,
              t.ProjectName, t.UnitNo && (parking || t.IsPlotBooking === 1 ? t.UnitNo : `Unit ${t.UnitNo}`),
              m.requiresHandoverBeforeDeed ? "Under-construction (Handover before Sale Deed)" : "Ready-to-Move / Completed (Parallel Deed & Handover)")}
          </Text>
          <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{`${pctOf(m)}% complete (${m.doneCount} of ${m.totalCount} milestones)`}</Text>
          <Bar pct={pctOf(m)} />
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{caption}</Text>
          <View>
            <Kv label="Financing & NOC" value={t.NocResolvedType === "Bank" ? "Home Loan · Bank NOC" : "Self-funded · Organisation NOC"} />
            {t.FinancingType === "LoanFinanced" ? <Kv label="Loan" value={`${t.LoanSanctionStatus || "Not recorded"}${m.loanBlocked ? " (blocks Sale Deed)" : ""}`} tone={m.loanBlocked ? b.warning : b.success} /> : <Kv label="Loan" value="No loan clearance block" />}
            {m.needsOcCc ? <Kv label={CERTIFICATE_TERMS.ONE} value={t.OcCcReceived === 1 ? CERT_STATUS_LABEL.Received : "Pending Issuance"} tone={t.OcCcReceived === 1 ? b.success : b.warning} /> : null}
            <Kv label="Handover Dues Gate" value={t.HasOutstandingDues === 1 ? "Balance Outstanding" : "All Dues Clear"} tone={t.HasOutstandingDues === 1 ? b.warning : b.success} />
            <Kv label="Deed Sequencing Rule" value={m.requiresHandoverBeforeDeed ? "Handover Before Sale Deed" : "Parallel Track Allowed"} note={m.requiresHandoverBeforeDeed ? "Under-Construction rule" : "Ready / Completed project"} />
          </View>
          <View style={{ borderRadius: 12, padding: 12, backgroundColor: b.accentSoft, gap: 4 }}>
            <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{nextTitle}</Text>
            <Text style={{ fontSize: 12.5, lineHeight: 17, fontFamily: fonts.body.regular, color: b.textSecondary }}>{nextSub}</Text>
            {first ? <View style={{ flexDirection: "row", marginTop: 6 }}><ActionKey label={first.n.action.label ?? "Start"} onPress={() => go(first.n.action.path)} /></View> : null}
          </View>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <ActionKey outline label="Agreement" onPress={() => go("/crm/agreements")} />
            <ActionKey outline label="Booking" onPress={() => go("/crm/bookings")} />
          </View>
        </View>
      </Section>
      {m.sections.filter((s) => s.isApplicable).map((sec) => <PhaseBlock key={sec.key} sec={sec} go={go} />)}
    </Page>
  );
}

