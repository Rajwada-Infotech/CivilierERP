import React, { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { BookOpen, X } from "lucide-react";
import { getLegalRows } from "@/api/legalMastersApi";
import { getReportList } from "@/api/legalVerificationApi";
import { BodyPortal } from "@/components/ui/body-portal";

/**
 * "How it works" — the Legal module's working flow, opened from the Legal dashboard.
 * KEEP THIS IN STEP WITH THE MODULE: when a Legal screen, status, rule or step changes, update STEPS below in the
 * same change. The activity list, durations, dependencies, reminder days and the report list are read live from
 * Setup / the server, so they never go out of date.
 */
const GUIDE_UPDATED = "29 Dec 2026 · Names are saved and shown in Title Case;  27 Nov · 27 Nov 2026 · Pre-registration classification & conversion gate;  V3 complete: 24 new reports, versioned checklist & legal rules, amendment types, My tasks for inheritance / disputes / events / documents / amendments;  V3 parcels, ownership events, family & inheritance engine;  V3 phase A corrections (rejected activities block review, duplicate confirm, approval terms, deed statuses, activity categories);  Land Records Search phases 1–3 (records, mapping, discrepancies, alternative history, possession, legal review, summary); 26 Nov · Other… adds to masters; Ownership History tree view; Legal V2.1 (Assign tab, My tasks, due-date colours)";

type Step = { title: string; where?: string; points: string[] };
const STEPS: Step[] = [
  { title: "Setup (admin / Legal Admin)", where: "Setup → Legal masters", points: [
    "Locations: District, Sub-division, Block, Police Station, Municipality, Village, Mouza (J.L. no.).",
    "Registration offices (ADSR, DSR, RA, BLRO), RS Khatian, RS Plot and LR RoR registers.",
    "Area units, land types, document and deed types, lookup lists; persons and advocates.",
    "Approval Control: Verifier, Approver, L1 / L2 Approver, Legal Reviewer, Amendment Approver, Legal Admin, Search Executive.",
    "Verification Activities, Activity Dependencies, Activity Reminder Days and Legal Rules (see the live lists below).",
  ] },
  { title: "Land Enquiry", where: "Pipeline → 1", points: [
    "A Dag already on another open enquiry or land is not refused: the match is shown and a user with approve right can confirm it is a different / related parcel (audited). Hold / Reject keep their reason; set a next action date on the enquiry.",
    "The enquiry form takes the RS / LR Dag (plot) and Khatian numbers (several comma-separated); RS / LR records added later keep them in step.",
    "Record the offer: project, mouza, Dag / Khatian, area, owner contact, price, source. A duplicate Dag / Khatian is warned.",
    "Status: New → Under Review → Interested / On Hold / Rejected → Converted to Land Record. Verifiers are notified.",
  ] },
  { title: "Land records search", where: "Pipeline → 2", points: [
    "Sources are kept apart: survey records (CS / RS / LR, record versions), registry offices (deeds: ADSR, DSR, RA), land record offices (BL&LRO) and other searches. Period, district, time limit and mandatory / optional are set per source in Setup → Registration Office Types.",
    "Survey tabs hold the actual record entries (Khatian, Dag, holder, area, classification, source, status, copy); the year grid only logs the search coverage.",
    "Year results: Found, Not Found, Not Applicable (reason required), Under Review, Certified Copy Requested, Awaiting Office Response (these block completion), Unable to Access, Record Not Digitised (complete only with an exception by an approver). Each can carry method, date, reference and evidence.",
    "Record mapping links CS → RS → LR entries (one-to-many / many-to-one) with match status, basis and evidence; holder / area / classification differences show as alerts to investigate — a matching Dag alone never proves the same land.",
    "Only mandatory sources block Land Conversion.",
    "Investigation sections (top row): Record mapping · Discrepancies (type, severity, status, assignee, resolution; raise them straight from a mapping alert) · Alternative history (patta, lease, settlement, tenancy, claims — Other… adds a subcategory) · Possession (who occupies, separate from ownership) · Legal review · Summary.",
    "Legal review: risk level and recommendation with remarks; every review kept, the latest counts. Hold or Not Recommended stops Land Conversion; open discrepancies or search exceptions need a review recommending to proceed.",
    "Summary: everything in one page with observations and the overall status — Print / PDF and Excel (CSV). At Land Conversion the whole search is frozen as a snapshot (with a fingerprint) and the enquiry's lists become read-only.",
    "None of this certifies title: a found record, a deed party or an occupant is never treated as the legal owner — the legal team decides.",
    "Besides the registry offices, every enquiry searches the land records year by year: CS Record (from 1920), RS Record (from 1956) and LR Record (from 1985).",
    "+ Add search adds another search to one enquiry; Other… takes a new name, which is saved in Setup → Registration Office Types and offered next time.",
    "Each registry office gets a timeline with a due date; every year 1956 → today is marked Found / Not Found / Not Applicable.",
    "An office is completed once every year is searched. Due-soon and overdue reminders.",
  ] },
  { title: "Legal verification", where: "Pipeline → 3", points: [
    "A rejected mandatory activity has not passed: the verification stays open until it is reopened and verified, approved N/A, or the whole verification is rejected. Activities have a category and structured findings (Clear, Discrepancy Found, Document Missing, Records Not Available, Further Investigation Required, Not Applicable — remarks required); government expected and next action dates are kept apart from the internal target. Activity 11 is only the LA / ULC requirement check — applications and clearances are in the LA & ULC stage.",
    "Start a workspace for an enquiry: every active activity is created with a target date (internal, not a government timeline).",
    "Assign: the workspace's Assign tab lists every activity with Employee, Verifier and Target date — set them all at once (or \"Apply to all open\"), then Save. Reassigning needs a handover note; everyone assigned is notified.",
    "Employee: assign employee and verifier (different people), set the work status (In Progress, Applied, Report Pending, On Hold with reason and next action), add the activity's entries, link documents in the register, record the finding and government dates.",
    "Submit for verification: needs the finding; open dependencies need an authorised override with a reason (recorded, not a verification); Mouza map needs the updated Dag sketch or an exception.",
    "Verifier: Verify, Return (remarks) or Reject (reason) — never their own work. N/A is requested with a reason and approved by another user. Reopen needs a reason; history is kept.",
    "Uploading a document never verifies it — the verifier verifies or rejects each document; a replaced file becomes a new version.",
  ] },
  { title: "Final Legal Review", where: "Bottom of the workspace (Legal Reviewer)", points: [
    "Opens when every mandatory activity is Verified, N/A or Rejected.",
    "12-point checklist, legal risks (required with discrepancies or exceptions); Approve, Return, Additional Documents, Further Investigation or Reject.",
    "Each decision is a numbered, fingerprinted version that cannot change; Approve locks the workspace and tells the Approvers.",
  ] },
  { title: "Land record and field verification", where: "Lands → Land Profile", points: [
    "Land intelligence panel: Parcels & area (several parcels per enquiry / land, same rows after conversion; areas compared across record, CS / RS / LR, offered, deed, surveyed and ownership).",
    "Ownership events: every transferor and transferee with share (% and exact fraction) and owner kind; another user verifies, disputes or rejects; a verified event changes only through an amendment. Event tree shows unverified / disputed events marked.",
    "Family & inheritance: the family tree (who is related to whom) is separate from ownership. Inheritance cases carry succession type, property type, nature of ownership, will / court order, framework and school; the Legal Officer confirms the framework (never from religion alone).",
    "Provisional share calculation (exact fractions, versioned, rule version shown): Hindu male s.8/s.10, Hindu female s.15(1)(a)/s.16, Muslim Sunni with a son on non-agricultural land. Anything else — agricultural land under Muslim law, coparcenary, wills, disputed or missing heirs — says Requires Legal Review. A second Legal Officer approves; never forced to 100 %.",
    "Case workflow: Draft → Verifier Review → Legal Officer Review → Approved (needs a confirmed framework, an approved calculation or recorded heirs, and no open dispute) — approval adds a verified inheritance event to the ownership history.",
    "Disputes register and land possession / alternative history sit in the same panel; open disputes and unverified events show as risks at Land Approval.",
    "Converting the enquiry creates the land; fill every section (owners, history, inheritance, records, cases, mortgage, transaction, payments, valuation, tax, documents).",
    "In any form, a master dropdown (transfer type, ownership type, relationship, payment mode…) has Other…: type the value and it is added to that master on save.",
    "Every land section has a Structure view (entries drawn as a diagram, oldest first, with completeness and files); Ownership History has a Tree view: each owner hangs under the owner they got the land from (Previous owner); current owners are outlined in green.",
    "Send for verification: the Verifier marks each field ✓ / ✗ / N/A, sends back or saves a version.",
  ] },
  { title: "Land Approval", where: "Approvals", points: [
    "Roles in Approval Control: Verifier, Approver / Land Approver, Legal Reviewer, Legal Officer (frameworks, inheritance approval), Amendment Approver, Legal Admin, Search Executive, Auditor (read-only by page rights).",
    "Final Legal Review says the legal investigation is acceptable; Land Approval is the company's decision to acquire — offered / negotiated / approved price, conditions, the outstanding risks shown, and a written risk acceptance when a high / critical risk is open.",
    "The Approver approves (→ Deed Process) or sends back.",
    "Refused until the Final Legal Review is approved, unless an authorised user records an exception (rule final_review_gate).",
  ] },
  { title: "Deed Process", where: "Pipeline → 5", points: [
    "Deed stage (Drafting → Under Review → Clearance Pending → Ready for Approval, or Cancelled / Not Proceeded with a reason); Submitted for Registration and Registered follow the L2 approval and the registration. Drafter, target date, deed copy.",
    "Submit for final approval → L1 → L2.",
  ] },
  { title: "LA & ULC", where: "Pipeline → 6", points: ["Each clearance on its own: application, queries, report, certificate, expiry. Submitting is not a clearance."] },
  { title: "Pre-registration compliance", where: "Pipeline → 7", points: [
    "Every parcel records its current classification (Setup → Land Type: Bastu, Shali, Doba, Danga, Pukur…), the proposed classification and land use, whether conversion is required (Yes / No / Under Assessment / Legal Review Required) and when (before or after registration), with the reason.",
    "A Legal Officer approves each parcel's assessment; changing the classification sends it back to Pending. The land-type default only suggests — never decides.",
    "Conversion needed before registration: the application is tracked here (office, employee, target, query / response, hearing, fees) up to the order; Order Received → Send for verification → another user verifies. An application alone never completes it.",
    "Conversion permitted after registration: approving the assessment opens the conversion task in Post-registration (mutation stays separate there).",
    "Gate before Deed Registration (L2 approval and the registration itself), parcel by parcel: classification recorded, assessment approved, required pre-registration conversion verified — otherwise \"Registration is blocked\" with the Dag.",
  ] },
  { title: "Deed Registration", where: "Pipeline → 8", points: [
    "Consideration, payment schedule and payments, stamp duty and fees, appointment, attempt, registered deed no. and copy, IGR / deed-location tracking.",
    "Registered land is locked; changes go through an amendment.",
  ] },
  { title: "Post-registration", where: "Pipeline → 9", points: [
    "Tasks with employee, due date and status.",
    "Mutation and Conversion tracked separately (application, office, employee, target, hearing, status, query log). Conversion waits for an approved mutation (rule conversion_after_mutation).",
  ] },
  { title: "Amendments", where: "Land Profile → Amendments", points: ["Request with type and reason → Amendment Approver approves → new version → verified again."] },
  { title: "Every day", points: [
    "My tasks: your verification activities by due date, work returned to you, work waiting for your verification, and your other Legal work — deed drafting, post-registration tasks, mutation and conversion.",
    "Reminders tab and notifications (assignment, due / overdue, report received, submitted, returned, final review and land approval pending). Overdue work escalates to the lead and Legal Admins.",
    "Dashboard counts and workload; Verification reports with dropdown filters and PDF / Excel export; Land Flowchart for each land's journey.",
    "Dates: every due, target, expiry and next-hearing date across the module is coloured — red overdue, amber due today, blue within 7 days (LA / ULC certificates warn 30 days before expiry); finished work shows plain.",
    "Names: type owner, guardian, party, land, mouza and office names in any case — they are saved and shown in Title Case (short forms such as BLRO, ADSR and HDFC stay in capitals).",
    "Rules everywhere: you see only your projects; the maker is never the checker; a second save over someone's change is refused; history is never deleted; registered records are locked.",
  ] },
];

type Row = Record<string, unknown>;
function LiveSetup() {
  const acts = useQuery({ queryKey: ["legal-guide", "activities"], queryFn: () => getLegalRows("verification-activity"), staleTime: 300_000, retry: false });
  const deps = useQuery({ queryKey: ["legal-guide", "deps"], queryFn: () => getLegalRows("activity-dependency"), staleTime: 300_000, retry: false });
  const rem = useQuery({ queryKey: ["legal-guide", "reminders"], queryFn: () => getLegalRows("activity-reminder"), staleTime: 300_000, retry: false });
  const reps = useQuery({ queryKey: ["legal-report-list"], queryFn: getReportList, staleTime: 3600_000, retry: false });
  const active = ((acts.data ?? []) as Row[]).filter((a) => a.IsActive).sort((a, b) => Number(a.SortOrder ?? Number(a.ActivityNo) * 10) - Number(b.SortOrder ?? Number(b.ActivityNo) * 10));
  const waitsFor = (id: unknown) => ((deps.data ?? []) as Row[]).filter((d) => d.IsActive && d.TemplateId === id).map((d) => String(d.DependsOnTemplateId__label ?? ""));
  const days = ((rem.data ?? []) as Row[]).filter((r) => r.IsActive).map((r) => Number(r.DaysBefore)).sort((a, b) => b - a);
  return (
    <>
      <h3 className="mb-1 mt-5 text-xs font-semibold uppercase tracking-[0.08em]">Verification activities <span className="font-normal normal-case text-muted-foreground">(live from Setup)</span></h3>
      {acts.isLoading ? <p className="text-xs text-muted-foreground">Loading…</p> : !active.length ? <p className="text-xs text-muted-foreground">Not available to you.</p> : (
        <table className="w-full text-left text-xs">
          <thead className="text-[0.625rem] uppercase tracking-wider text-muted-foreground"><tr><th className="py-1 pr-2">No.</th><th className="py-1 pr-2">Activity</th><th className="py-1 pr-2">Days</th><th className="py-1 pr-2">Stage</th><th className="py-1">Waits for</th></tr></thead>
          <tbody>
            {active.map((a) => (
              <tr key={String(a.TemplateId)} className="border-t border-border/60 align-top">
                <td className="py-1 pr-2 font-mono">{String(a.DisplayNo ?? a.ActivityNo)}</td>
                <td className="py-1 pr-2">{String(a.ActivityName)}{!a.IsMandatory && <span className="ml-1 text-muted-foreground">(optional)</span>}</td>
                <td className="py-1 pr-2">{a.DefaultDays != null ? String(a.DefaultDays) : "—"}</td>
                <td className="py-1 pr-2">{String(a.Stage ?? "")}</td>
                <td className="py-1">{waitsFor(a.TemplateId).join(", ") || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {days.length > 0 && <p className="mt-2 text-xs">Reminders to the employee: {days.map((d) => (d === 0 ? "on the due date" : `${d} day${d === 1 ? "" : "s"} before`)).join(", ")}, then daily when overdue.</p>}
      {(reps.data?.length ?? 0) > 0 && <>
        <h3 className="mb-1 mt-5 text-xs font-semibold uppercase tracking-[0.08em]">Reports <span className="font-normal normal-case text-muted-foreground">(live)</span></h3>
        <ol className="list-decimal space-y-0.5 pl-5 text-xs">{reps.data!.map((r) => <li key={r.key}>{r.title}</li>)}</ol>
      </>}
    </>
  );
}

/** Who does each step, and the screen to open (the guide's "Open" button). Keyed by step title. */
const STEP_META: Record<string, { who: string; path?: string; short: string }> = {
  "Setup (admin / Legal Admin)": { who: "Admin · Legal Admin", path: "/legal/setup/approval-authority", short: "Setup" },
  "Land Enquiry": { who: "Entry user", path: "/legal/land/enquiries", short: "Enquiry" },
  "Land records search": { who: "Search executive · Legal Officer (review)", path: "/legal/land/deed-search", short: "Records search" },
  "Legal verification": { who: "Employees · Verifiers", path: "/legal/land/verification", short: "Verification" },
  "Final Legal Review": { who: "Legal Reviewer", path: "/legal/land/verification", short: "Final review" },
  "Land record and field verification": { who: "Entry user · Verifier · Legal Officer", path: "/legal/land/properties", short: "Land record" },
  "Land Approval": { who: "Approver / Land Approver", path: "/legal/approvals", short: "Approval" },
  "Deed Process": { who: "Drafter · L1 / L2 Approvers", path: "/legal/land/deed-process", short: "Deed" },
  "LA & ULC": { who: "Assigned employee", path: "/legal/land/la-ulc", short: "LA & ULC" },
  "Pre-registration compliance": { who: "Employee · Legal Officer · Verifier", path: "/legal/land/pre-registration", short: "Conversion gate" },
  "Deed Registration": { who: "Registration team · Approvers", path: "/legal/deed-registration", short: "Registration" },
  "Post-registration": { who: "Assigned employees", path: "/legal/land/post-registration", short: "Post-reg" },
  "Amendments": { who: "Requester · Amendment Approver", path: "/legal/land/properties", short: "Amendments" },
  "Every day": { who: "Everyone", path: "/legal/my-tasks", short: "Every day" },
};
const ROLES: [string, string][] = [
  ["Entry user", "Raises enquiries, enters land data, sends work for verification."],
  ["Search Executive", "Searches the government records and records the results (search activities only)."],
  ["Verifier", "Checks submitted work: verify, return or reject; verifies ownership events, documents and conversion orders. Never their own work."],
  ["Legal Officer", "Confirms succession frameworks, approves inheritance calculations and cases, approves conversion assessments, records legal reviews."],
  ["Legal Reviewer", "Final Legal Review with the checklist and risks; clears court cases."],
  ["Approver / Land Approver", "Company decision to acquire: price, conditions, risk acceptance."],
  ["L1 / L2 Approver", "Approve the deed before registration."],
  ["Amendment Approver", "Approves changes to verified / registered land."],
  ["Legal Admin", "Manages verification setup, may override dependencies with a reason."],
  ["Auditor", "Read-only access (page rights)."],
];
type GuideTab = "flow" | "roles" | "setup" | "new";

/** Corner button: the Legal module's working flow — clickable flow, step list with detail, roles, live setup, what's new. */
export function LegalGuideButton() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<GuideTab>("flow");
  const [step, setStep] = useState(1);
  const [q, setQ] = useState("");
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  const navigate = useNavigate();
  const go = (path?: string) => { if (!path) return; setOpen(false); navigate(path); };
  const term = q.trim().toLowerCase();
  const hits = term ? STEPS.map((st, i) => ({ st, i, pts: st.points.filter((p) => p.toLowerCase().includes(term)) })).filter((x) => x.pts.length || x.st.title.toLowerCase().includes(term)) : [];
  const cur = STEPS[step];
  const meta = STEP_META[cur?.title] ?? { who: "", short: cur?.title };
  const flow = STEPS.map((st, i) => ({ st, i })).filter(({ st }) => !["Setup (admin / Legal Admin)", "Every day"].includes(st.title));
  const news = GUIDE_UPDATED.split(/;\s*/).filter(Boolean);
  return (
    <>
      <button onClick={() => setOpen(true)} title="How the Legal module works" aria-label="How the Legal module works"
        className="inline-flex h-9 items-center gap-1.5 border border-foreground/40 px-3 text-xs font-semibold uppercase tracking-[0.06em] hover:border-foreground">
        <BookOpen size={14} /> <span className="hidden sm:inline">How it works</span>
      </button>
      {open && (
        <BodyPortal>
        {/* Drawn on <body>: inside the page card a fixed panel is clipped to the card. */}
        <div className="fixed inset-0 z-[1000] flex justify-end bg-black/30 text-foreground" onClick={() => setOpen(false)}>
          <aside role="dialog" aria-label="How the Legal module works" onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-5xl flex-col border-l-2 border-foreground bg-card shadow-xl">
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div>
                <h2 className="text-xl font-bold">How the Legal module works</h2>
                <p className="text-xs text-muted-foreground">From enquiry to post-registration — click a step to see who does what and open its screen · updated {news[0]}</p>
              </div>
              <button onClick={() => setOpen(false)} aria-label="Close" className="border border-foreground/40 p-1.5 hover:border-foreground"><X size={16} /></button>
            </div>
            {/* Tabs + search */}
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-2">
              {([["flow", "Workflow"], ["roles", "Who does what"], ["setup", "Activities & reports (live)"], ["new", "What's new"]] as [GuideTab, string][]).map(([k, l]) => (
                <button key={k} onClick={() => { setTab(k); setQ(""); }} className={`h-8 px-3 text-xs font-semibold uppercase tracking-[0.06em] ${tab === k ? "bg-foreground text-background" : "border border-border hover:border-foreground/50"}`}>{l}</button>
              ))}
              <input value={q} onChange={(e) => { setQ(e.target.value); setTab("flow"); }} placeholder="Search the guide (e.g. conversion, N/A, dispute)…"
                className="ml-auto h-8 w-full border border-border bg-background px-2 text-sm sm:w-72" />
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {tab === "flow" && (term ? (
                <div className="space-y-3">
                  <p className="text-xs text-muted-foreground">{hits.length ? `${hits.reduce((a, h) => a + h.pts.length, 0)} match(es) for “${q.trim()}”` : `Nothing found for “${q.trim()}”`}</p>
                  {hits.map(({ st, i, pts }) => (
                    <button key={st.title} onClick={() => { setStep(i); setQ(""); }} className="block w-full border border-border p-3 text-left hover:border-foreground/50">
                      <b className="text-sm">{i}. {st.title}</b>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">{(pts.length ? pts : st.points.slice(0, 2)).map((p) => <li key={p}>{p}</li>)}</ul>
                    </button>
                  ))}
                </div>
              ) : (
                <>
                  {/* Clickable flow */}
                  <div className="mb-4 flex flex-wrap items-center gap-1 text-xs">
                    {flow.map(({ st, i }, n) => (
                      <React.Fragment key={st.title}>
                        <button onClick={() => setStep(i)} className={`border px-2 py-1 ${step === i ? "border-foreground bg-foreground text-background" : "border-border hover:border-foreground/50"}`}>
                          <b className="mr-1 tabular-nums">{n + 1}</b>{STEP_META[st.title]?.short ?? st.title}
                        </button>
                        {n < flow.length - 1 && <span className="text-muted-foreground">→</span>}
                      </React.Fragment>
                    ))}
                  </div>
                  <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
                    {/* Step list */}
                    <ol className="space-y-0.5 border-r-0 border-border md:border-r md:pr-3">
                      {STEPS.map((st, i) => (
                        <li key={st.title}>
                          <button onClick={() => setStep(i)} className={`flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm ${step === i ? "bg-muted font-semibold" : "hover:bg-muted/50 hover:text-foreground"}`}>
                            <span className={`flex h-5 w-5 shrink-0 items-center justify-center text-[0.625rem] font-bold ${step === i ? "bg-foreground text-background" : "bg-muted"}`}>{i}</span>{st.title}
                          </button>
                        </li>
                      ))}
                    </ol>
                    {/* Step detail */}
                    {cur && (
                      <div>
                        <p className="text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Step {step} of {STEPS.length - 1}</p>
                        <h3 className="text-lg font-bold">{cur.title}</h3>
                        <div className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
                          <p className="border border-border bg-muted/30 px-2 py-1.5"><span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">Who</span>{meta.who || "—"}</p>
                          <p className="border border-border bg-muted/30 px-2 py-1.5"><span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">Where</span>{cur.where ?? "—"}</p>
                        </div>
                        <ol className="mt-3 space-y-2">
                          {cur.points.map((p, n) => (
                            <li key={p} className="flex gap-2 text-sm"><span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center border border-foreground/40 text-[0.625rem] font-semibold">{n + 1}</span><span>{p}</span></li>
                          ))}
                        </ol>
                        <div className="mt-4 flex flex-wrap gap-2">
                          {meta.path && <button onClick={() => go(meta.path)} className="h-9 bg-foreground px-4 text-xs font-semibold uppercase tracking-[0.06em] text-background">Open {meta.short} screen →</button>}
                          {step > 0 && <button onClick={() => setStep(step - 1)} className="h-9 border border-border px-3 text-xs">← Previous step</button>}
                          {step < STEPS.length - 1 && <button onClick={() => setStep(step + 1)} className="h-9 border border-border px-3 text-xs">Next step →</button>}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              ))}
              {tab === "roles" && (
                <div className="space-y-3">
                  <p className="text-xs text-muted-foreground">Roles are given in Setup → Approval Control. The person who did the work is never the one who verifies or approves it.</p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {ROLES.map(([r, d]) => <div key={r} className="border border-border p-3"><b className="text-sm">{r}</b><p className="mt-0.5 text-xs text-muted-foreground">{d}</p></div>)}
                  </div>
                </div>
              )}
              {tab === "setup" && <LiveSetup />}
              {tab === "new" && (
                <ol className="space-y-2">
                  {news.map((n, i) => <li key={i} className="border-l-2 border-foreground/30 pl-3 text-sm">{n}</li>)}
                </ol>
              )}
            </div>
          </aside>
        </div>
        </BodyPortal>
      )}
    </>
  );
}
