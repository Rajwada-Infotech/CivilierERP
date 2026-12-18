// HR → Employee Requests: profile changes, expense claims and resignations sent from the Employee Portal / app.
// Approve / reject with a note; expense claims can be approved for a lower amount and then marked paid.
import { ServerPager } from "@/components/ServerPager";
import React, { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { People } from "iconsax-react";
import { Check, Image as ImageIcon, Wallet, X } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HR_FIELD, HR_LBL, HR_RULE, HrEmpty, HrError, HrSkeleton, hrCard } from "@/components/hrpayroll/HrUi";
import { SheetMark } from "@/components/sheet/Sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  decideClaim, decideProfileRequest, decideResignation, getEmployeeRequests, getRequestImage,
  type HrClaim, type HrProfileRequest, type HrResignation,
} from "@/api/employeeRequestsApi";

const fmtDay = (d?: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const fmtWhen = (d?: string | null) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const inr = (n?: number | null) => (n == null ? "—" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const tone = (s: string) => (s === "Pending" ? "waiting" : s === "Approved" || s === "Accepted" || s === "Paid" ? "done" : s === "Rejected" ? "stopped" : "draft") as "waiting" | "done" | "stopped" | "draft";
const btnOk = "h-8 px-3 text-xs font-semibold inline-flex items-center gap-1 bg-emerald-600 text-white disabled:opacity-50";
const btnNo = "h-8 px-3 text-xs font-semibold inline-flex items-center gap-1 border border-destructive text-destructive disabled:opacity-50";
const btnLine = "h-8 px-3 text-xs font-semibold inline-flex items-center gap-1 border border-foreground/40 disabled:opacity-50";

function Who({ name, code, extra }: { name: string | null; code: string | null; extra?: string | null }) {
  return <p className="text-sm"><b>{name}</b> <span className="text-xs text-muted-foreground">{code}{extra ? ` · ${extra}` : ""}</span></p>;
}

function PhotoButton({ kind, id }: { kind: "receipt" | "proof"; id: number }) {
  const [img, setImg] = useState<string | null>(null);
  const load = useMutation({ mutationFn: () => getRequestImage(kind, id), onSuccess: (r) => setImg(r.image), onError: (e: Error) => toast.error(e.message) });
  return (
    <>
      <button type="button" className={btnLine} onClick={() => (img ? setImg(img) : load.mutate())} disabled={load.isPending}>
        <ImageIcon size={13} /> {kind === "receipt" ? "Bill photo" : "Proof photo"}
      </button>
      {img && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setImg(null)} role="dialog" aria-label="Photo">
          <img src={img} alt="" className="max-h-[90vh] max-w-[90vw] object-contain bg-white" />
        </div>
      )}
    </>
  );
}

/** A note box shown under a card when HR needs to write something (reject / lower amount / paid ref). */
function NoteBar({ label, placeholder, busy, button, onSubmit, onCancel, extra }: {
  label: string; placeholder: string; busy: boolean; button: string; onSubmit: (note: string) => void; onCancel: () => void; extra?: React.ReactNode;
}) {
  const [note, setNote] = useState("");
  return (
    <div className="mt-3 pt-3 border-t border-foreground/15 flex flex-wrap items-end gap-3">
      {extra}
      <label className="flex-1 min-w-[220px]"><span className={HR_LBL}>{label}</span>
        <input className={`${HR_FIELD} mt-1`} value={note} onChange={(e) => setNote(e.target.value)} placeholder={placeholder} /></label>
      <button type="button" disabled={busy || note.trim().length < 2} onClick={() => onSubmit(note)} className="h-9 px-4 text-xs font-semibold bg-foreground text-card disabled:opacity-50">{button}</button>
      <button type="button" onClick={onCancel} className="h-9 px-4 text-xs font-semibold border border-foreground">Cancel</button>
    </div>
  );
}

function ProfileCard({ r, canEdit, refresh }: { r: HrProfileRequest; canEdit: boolean; refresh: () => void }) {
  const [rejecting, setRejecting] = useState(false);
  const m = useMutation({
    mutationFn: (v: { approve: boolean; note: string }) => decideProfileRequest(r.requestId, v.approve, v.note),
    onSuccess: (_d, v) => { toast.success(v.approve ? "Approved — Employee Master updated." : "Rejected."); setRejecting(false); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className={`${hrCard} p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><Who name={r.employeeName} code={r.employeeCode} /><p className="text-xs text-muted-foreground">Sent {fmtWhen(r.requestedAt)}</p></div>
        <SheetMark text={r.status} tone={tone(r.status)} />
      </div>
      <div className="overflow-x-auto mt-3"><table className="w-full text-sm min-w-[420px]">
        <thead><tr className="text-left">{["Field", "Now", "New"].map((h) => <th key={h} className={`${HR_LBL} py-1 pr-3`}>{h}</th>)}</tr></thead>
        <tbody>{r.changes.map((c) => (
          <tr key={c.field} className="border-t border-foreground/10"><td className="py-1.5 pr-3">{c.label}</td><td className="py-1.5 pr-3 text-muted-foreground">{c.old || "—"}</td><td className="py-1.5 font-semibold">{c.new}</td></tr>
        ))}</tbody>
      </table></div>
      {r.reason && <p className="text-xs mt-2"><span className="text-muted-foreground">Reason: </span>{r.reason}</p>}
      {r.decisionNote && <p className="text-xs mt-1 text-muted-foreground">HR: {r.decisionNote}{r.decidedByName ? ` — ${r.decidedByName}` : ""}</p>}
      <div className="flex flex-wrap gap-2 mt-3">
        {r.hasProof && <PhotoButton kind="proof" id={r.requestId} />}
        {canEdit && r.status === "Pending" && <>
          <button type="button" className={btnOk} disabled={m.isPending} onClick={() => m.mutate({ approve: true, note: "" })}><Check size={13} /> Approve &amp; update</button>
          <button type="button" className={btnNo} disabled={m.isPending} onClick={() => setRejecting(true)}><X size={13} /> Reject</button>
        </>}
      </div>
      {rejecting && <NoteBar label="Why reject?" placeholder="Shown to the employee" busy={m.isPending} button="Reject" onCancel={() => setRejecting(false)} onSubmit={(note) => m.mutate({ approve: false, note })} />}
    </div>
  );
}

function ClaimCard({ c, canEdit, refresh }: { c: HrClaim; canEdit: boolean; refresh: () => void }) {
  const [mode, setMode] = useState<null | "reject" | "lower" | "paid">(null);
  const [amount, setAmount] = useState(String(c.amount));
  const m = useMutation({
    mutationFn: (v: { action: "approve" | "reject" | "paid"; note?: string; amount?: number; ref?: string }) => decideClaim(c.claimId, v.action, v),
    onSuccess: (_d, v) => { toast.success(v.action === "paid" ? "Marked paid." : v.action === "approve" ? "Approved." : "Rejected."); setMode(null); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className={`${hrCard} p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><Who name={c.employeeName} code={c.employeeCode} extra={c.companyName} />
          <p className="text-xs text-muted-foreground">{c.claimNo} · sent {fmtWhen(c.requestedAt)}</p></div>
        <SheetMark text={c.status} tone={tone(c.status)} />
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3 text-sm">
        <div><p className={HR_LBL}>Date</p><p>{fmtDay(c.expenseDate)}</p></div>
        <div><p className={HR_LBL}>Category</p><p>{c.category}</p></div>
        <div><p className={HR_LBL}>Claimed</p><p className="font-semibold tabular-nums">{inr(c.amount)}</p></div>
        <div><p className={HR_LBL}>Approved</p><p className="font-semibold tabular-nums">{c.approvedAmount != null ? inr(c.approvedAmount) : "—"}</p></div>
      </div>
      <p className="text-sm mt-2">{c.description}</p>
      {c.decisionNote && <p className="text-xs mt-1 text-muted-foreground">HR: {c.decisionNote}{c.decidedByName ? ` — ${c.decidedByName}` : ""}</p>}
      {c.paidRef && <p className="text-xs mt-1 text-muted-foreground">Paid {fmtWhen(c.paidAt)} · {c.paidRef}{c.paidByName ? ` — ${c.paidByName}` : ""}</p>}
      <div className="flex flex-wrap gap-2 mt-3">
        {c.hasReceipt && <PhotoButton kind="receipt" id={c.claimId} />}
        {canEdit && c.status === "Pending" && <>
          <button type="button" className={btnOk} disabled={m.isPending} onClick={() => m.mutate({ action: "approve" })}><Check size={13} /> Approve {inr(c.amount)}</button>
          <button type="button" className={btnLine} disabled={m.isPending} onClick={() => setMode("lower")}>Approve less</button>
          <button type="button" className={btnNo} disabled={m.isPending} onClick={() => setMode("reject")}><X size={13} /> Reject</button>
        </>}
        {canEdit && c.status === "Approved" && <button type="button" className={btnOk} disabled={m.isPending} onClick={() => setMode("paid")}><Wallet size={13} /> Mark paid</button>}
      </div>
      {mode === "reject" && <NoteBar label="Why reject?" placeholder="Shown to the employee" busy={m.isPending} button="Reject" onCancel={() => setMode(null)} onSubmit={(note) => m.mutate({ action: "reject", note })} />}
      {mode === "lower" && <NoteBar label="Why a lower amount?" placeholder="e.g. Only fuel for 40 km is eligible" busy={m.isPending} button="Approve" onCancel={() => setMode(null)}
        extra={<label className="w-36"><span className={HR_LBL}>Amount (₹)</span><input type="number" min={0} max={c.amount} className={`${HR_FIELD} mt-1`} value={amount} onChange={(e) => setAmount(e.target.value)} /></label>}
        onSubmit={(note) => m.mutate({ action: "approve", note, amount: Number(amount) })} />}
      {mode === "paid" && <NoteBar label="Payment reference" placeholder="UTR / cheque / voucher no., or 'With salary Dec'" busy={m.isPending} button="Mark paid" onCancel={() => setMode(null)} onSubmit={(ref) => m.mutate({ action: "paid", ref })} />}
    </div>
  );
}

function ResignationCard({ x, canEdit, refresh }: { x: HrResignation; canEdit: boolean; refresh: () => void }) {
  const [mode, setMode] = useState<null | "accept" | "reject">(null);
  const [lastDay, setLastDay] = useState(x.requestedLastDay);
  const m = useMutation({
    mutationFn: (v: { accept: boolean; note: string }) => decideResignation(x.resignationId, v.accept, { note: v.note, lastDay }),
    onSuccess: (_d, v) => { toast.success(v.accept ? "Accepted — the employee is told the last working day." : "Not accepted."); setMode(null); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className={`${hrCard} p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><Who name={x.employeeName} code={x.employeeCode} extra={[x.designation, x.department, x.companyName].filter(Boolean).join(" · ")} />
          <p className="text-xs text-muted-foreground">Joined {fmtDay(x.joiningDate)} · resigned {fmtWhen(x.submittedAt)}</p></div>
        <SheetMark text={x.status} tone={tone(x.status)} />
      </div>
      <div className="grid grid-cols-2 gap-3 mt-3 text-sm">
        <div><p className={HR_LBL}>Last day asked</p><p className="font-semibold">{fmtDay(x.requestedLastDay)}</p></div>
        <div><p className={HR_LBL}>Last day accepted</p><p className="font-semibold">{fmtDay(x.acceptedLastDay)}</p></div>
      </div>
      <p className="text-sm mt-2"><span className="text-muted-foreground">Reason: </span>{x.reason}</p>
      {x.decisionNote && <p className="text-xs mt-1 text-muted-foreground">HR: {x.decisionNote}{x.decidedByName ? ` — ${x.decidedByName}` : ""}</p>}
      {x.status === "Accepted" && <p className="text-xs mt-2 text-amber-700 dark:text-amber-400">On the last working day, set the employee Inactive in Employee Master and settle dues.</p>}
      {canEdit && x.status === "Pending" && (
        <div className="flex flex-wrap gap-2 mt-3">
          <button type="button" className={btnOk} disabled={m.isPending} onClick={() => setMode("accept")}><Check size={13} /> Accept</button>
          <button type="button" className={btnNo} disabled={m.isPending} onClick={() => setMode("reject")}><X size={13} /> Don't accept</button>
        </div>
      )}
      {mode === "accept" && <NoteBar label="Note to the employee (optional detail, e.g. notice period)" placeholder="e.g. As per 30 days notice" busy={m.isPending} button="Accept"
        extra={<label className="w-44"><span className={HR_LBL}>Last working day</span><input type="date" className={`${HR_FIELD} mt-1`} value={lastDay} onChange={(e) => setLastDay(e.target.value)} /></label>}
        onCancel={() => setMode(null)} onSubmit={(note) => m.mutate({ accept: true, note })} />}
      {mode === "reject" && <NoteBar label="Why not accepted?" placeholder="Shown to the employee" busy={m.isPending} button="Don't accept" onCancel={() => setMode(null)} onSubmit={(note) => m.mutate({ accept: false, note })} />}
    </div>
  );
}

export default function EmployeeRequests() {
  const rights = usePageRights("employee-requests");
  const qc = useQueryClient();
  const [status, setStatus] = useState("Pending");
  // One page of the open tab's list from the server; every tab's count comes with it.
  const [tab, setTab] = useState<"profile" | "claims" | "resignations">("profile");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  useEffect(() => setPage(1), [status, tab]);
  const { data, isLoading, error } = useQuery({ queryKey: ["employee-requests", status, tab, page, size], placeholderData: keepPreviousData,
    queryFn: () => getEmployeeRequests(status, tab, page, size), staleTime: 30_000 });
  const pager = data && <ServerPager page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} onPageSizeChange={(n) => { setSize(n); setPage(1); }} />;
  const refresh = () => qc.invalidateQueries({ queryKey: ["employee-requests"] });
  const tabs: [string, string, number][] = [
    ["profile", "Profile changes", data?.totals?.profile ?? 0],
    ["claims", "Expense claims", data?.totals?.claims ?? 0],
    ["resignations", "Resignations", data?.totals?.resignations ?? 0],
  ];
  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "HR", "Employee Requests"]} />
      <HrPayrollShell title="Employee Requests" subtitle="Profile changes, expense claims and resignations sent from the Employee Portal" icon={People}>
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={`${HR_FIELD} !w-auto`} aria-label="Show">
            <option value="Pending">Waiting (and approved, not yet paid / left)</option><option value="Approved">Approved</option>
            <option value="Accepted">Accepted</option><option value="Paid">Paid</option><option value="Rejected">Rejected</option><option value="All">All</option>
          </select>
        </div>
        {isLoading ? <HrSkeleton /> : error ? <HrError text="Couldn't load the requests." /> : !data?.enabled ? (
          <HrError text="Employee requests aren't set up on the server yet (migration 772)." />
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
            <TabsList className="!h-auto !bg-transparent !p-0 !rounded-none grid w-full grid-cols-3 gap-0 mb-5 bg-card" style={{ border: HR_RULE }}>
              {tabs.map(([v, label, n], i) => (
                <TabsTrigger key={v} value={v} className={`!justify-start !rounded-none !shadow-none bg-card px-4 py-3 text-left data-[state=active]:!bg-primary/5 ${i ? "border-l border-foreground/20" : ""}`}>
                  <span className="text-sm font-semibold">{label}</span><span className="ml-2 text-xs text-muted-foreground tabular-nums">{n}</span>
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="profile" className="space-y-3">
              {data.profile.length ? data.profile.map((r) => <ProfileCard key={r.requestId} r={r} canEdit={rights.canEdit} refresh={refresh} />)
                : <HrEmpty icon={People} title="No profile change requests" />}
              {pager}
            </TabsContent>
            <TabsContent value="claims" className="space-y-3">
              {data.claims.length ? data.claims.map((c) => <ClaimCard key={c.claimId} c={c} canEdit={rights.canEdit} refresh={refresh} />)
                : <HrEmpty icon={Wallet} title="No expense claims" />}
              {pager}
            </TabsContent>
            <TabsContent value="resignations" className="space-y-3">
              {data.resignations.length ? data.resignations.map((x) => <ResignationCard key={x.resignationId} x={x} canEdit={rights.canEdit} refresh={refresh} />)
                : <HrEmpty icon={People} title="No resignations" />}
              {pager}
            </TabsContent>
          </Tabs>
        )}
      </HrPayrollShell>
    </>
  );
}
