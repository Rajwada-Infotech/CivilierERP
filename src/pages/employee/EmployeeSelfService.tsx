// Employee Portal → Requests: my documents (appointment letter), expense claims with a bill photo, profile change
// (phone / address / bank / nominee) and resignation. HR decides on HR → Employee Requests; answers come as notifications.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, LogOut, Receipt, UserRoundPen } from "lucide-react";
import { toast } from "sonner";
import {
  getPortalAppointmentLetter, getPortalClaims, getPortalDocuments, getPortalProfileChange, getPortalResignation,
  sendPortalClaim, sendPortalProfileChange, sendPortalResignation, withdrawPortalClaim, withdrawPortalResignation,
} from "@/api/employeePortalApi";
import { Card, Mark, PageHeader, fieldCls, fmtDate, inr, isViewOnly, keyInk, keyLine, labelCls } from "./employeeUi";

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** A photo from the file picker, shrunk to at most 1400 px and saved as JPEG (keeps uploads small). */
async function photoToDataUrl(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
    const k = Math.min(1, 1400 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.75);
  } finally { URL.revokeObjectURL(url); }
}

function PhotoPick({ value, onChange, label }: { value: string | null; onChange: (v: string | null) => void; label: string }) {
  return (
    <div>
      <span className={labelCls}>{label}</span>
      <div className="mt-1 flex items-center gap-3">
        <input type="file" accept="image/*" capture="environment" className="text-sm" onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          try { onChange(await photoToDataUrl(f)); } catch { toast.error("Couldn't read that photo — try another."); }
        }} />
        {value && <img src={value} alt="" className="h-14 w-14 object-cover rounded border border-border" />}
      </div>
    </div>
  );
}

function Documents() {
  const { data } = useQuery({ queryKey: ["ep-documents"], queryFn: getPortalDocuments, staleTime: 5 * 60_000 });
  const open = useMutation({
    mutationFn: getPortalAppointmentLetter,
    onSuccess: (r) => {
      const w = window.open("", "_blank");
      if (!w) { toast.error("Allow pop-ups to open the letter."); return; }
      w.document.write(r.html); w.document.close(); w.focus(); setTimeout(() => w.print(), 400);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const docs = data?.documents ?? [];
  return (
    <Card className="mb-6" title="My documents" right={<FileText size={16} className="text-muted-foreground" />}>
      <div className="px-4 py-3">
        {!docs.length ? <p className="text-sm text-muted-foreground">No documents yet. Your appointment letter appears here once HR issues it. Payslips are under Payslips.</p> : (
          <ul className="divide-y divide-foreground/15">
            {docs.map((d) => (
              <li key={d.key} className="py-2 flex flex-wrap items-center justify-between gap-3 text-sm">
                <span><b>{d.title}</b> <span className="text-muted-foreground">· {d.number} · {fmtDate(d.date)}</span></span>
                <button className={keyLine} disabled={open.isPending} onClick={() => open.mutate()}>Open / print</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function Claims() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["ep-claims"], queryFn: getPortalClaims, staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ date: today(), category: "", amount: "", description: "" });
  const [receipt, setReceipt] = useState<string | null>(null);
  const done = (r: Awaited<ReturnType<typeof getPortalClaims>>) => qc.setQueryData(["ep-claims"], r);
  const send = useMutation({
    mutationFn: () => sendPortalClaim({ date: f.date, category: f.category, amount: Number(f.amount), description: f.description, receipt: receipt! }),
    onSuccess: (r) => { done(r); toast.success("Claim sent to HR."); setOpen(false); setF({ date: today(), category: "", amount: "", description: "" }); setReceipt(null); },
    onError: (e: Error) => toast.error(e.message),
  });
  const withdraw = useMutation({ mutationFn: withdrawPortalClaim, onSuccess: (r) => { done(r); toast.success("Claim withdrawn."); }, onError: (e: Error) => toast.error(e.message) });
  if (data && !data.enabled) return null;
  const ok = f.category && Number(f.amount) > 0 && f.description.trim().length >= 5 && !!receipt;
  return (
    <Card className="mb-6" title="Expense claims" right={<Receipt size={16} className="text-muted-foreground" />}>
      <div className="px-4 py-3 space-y-3">
        <p className="text-sm text-muted-foreground">Claim money you spent for work (travel, fuel, site purchase …) with a photo of the bill.</p>
        {!open && <button className={keyLine} disabled={isViewOnly()} onClick={() => setOpen(true)}>New claim</button>}
        {open && (
          <div className="p-4 border border-foreground/30 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block"><span className={labelCls}>Date</span>
              <input type="date" max={today()} className={`${fieldCls} mt-1 w-full`} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
            <label className="block"><span className={labelCls}>Category</span>
              <select className={`${fieldCls} mt-1 w-full`} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                <option value="">Choose…</option>{(data?.categories ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
              </select></label>
            <label className="block"><span className={labelCls}>Amount (₹)</span>
              <input type="number" min={1} inputMode="decimal" className={`${fieldCls} mt-1 w-full`} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
            <label className="block sm:col-span-3"><span className={labelCls}>What for</span>
              <textarea className={`${fieldCls} mt-1 w-full min-h-[60px]`} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. Auto fare to Luxuria Phase 2 site and back" /></label>
            <div className="sm:col-span-3"><PhotoPick label="Bill photo" value={receipt} onChange={setReceipt} /></div>
            <div className="sm:col-span-3 flex gap-2">
              <button className={keyInk} disabled={!ok || send.isPending} onClick={() => send.mutate()}>Send to HR</button>
              <button className={keyLine} onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </div>
        )}
        {(data?.claims ?? []).length > 0 && (
          <div className="overflow-x-auto"><table className="w-full text-sm min-w-[560px]">
            <thead><tr className="text-left text-[0.6875rem] font-bold uppercase tracking-[0.12em] text-muted-foreground">
              <th className="py-2 pr-3">Claim</th><th className="py-2 pr-3">Date</th><th className="py-2 pr-3">Category</th><th className="py-2 pr-3 text-right">Amount</th><th className="py-2 pr-3">Status</th><th />
            </tr></thead>
            <tbody className="divide-y divide-foreground/15">
              {data!.claims.map((c) => (
                <tr key={c.claimId}>
                  <td className="py-2 pr-3">{c.claimNo}<span className="block text-xs text-muted-foreground">{c.description}</span></td>
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(c.expenseDate)}</td>
                  <td className="py-2 pr-3">{c.category}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{inr(c.amount)}{c.approvedAmount != null && c.approvedAmount !== c.amount && <span className="block text-xs text-muted-foreground">approved {inr(c.approvedAmount)}</span>}</td>
                  <td className="py-2 pr-3"><Mark text={c.status} />{c.decisionNote && <span className="block text-xs text-muted-foreground">HR: {c.decisionNote}</span>}{c.paidRef && <span className="block text-xs text-muted-foreground">{c.paidRef}</span>}</td>
                  <td className="py-2 text-right">{c.status === "Pending" && <button className="text-xs underline text-muted-foreground" disabled={isViewOnly() || withdraw.isPending} onClick={() => withdraw.mutate(c.claimId)}>Withdraw</button>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </div>
    </Card>
  );
}

function ProfileChange() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["ep-profile-change"], queryFn: getPortalProfileChange, staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [proof, setProof] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => sendPortalProfileChange({ changes: Object.fromEntries(Object.entries(vals).filter(([, v]) => v.trim())), reason, proof }),
    onSuccess: (r) => { qc.setQueryData(["ep-profile-change"], r); toast.success("Sent to HR."); setOpen(false); setVals({}); setReason(""); setProof(null); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!data?.enabled) return null;
  const waiting = data.requests.some((r) => r.status === "Pending");
  const bank = ["BankName", "BankAccountNumber", "BankIFSC"].some((k) => vals[k]?.trim());
  return (
    <Card className="mb-6" title="Change my details" right={<UserRoundPen size={16} className="text-muted-foreground" />}>
      <div className="px-4 py-3 space-y-3">
        <p className="text-sm text-muted-foreground">Phone, address, emergency contact, bank account or nominee changed? Send the new details — HR updates your record once approved.</p>
        {waiting ? <p className="text-sm">A change is waiting for HR.</p> : !open && <button className={keyLine} disabled={isViewOnly()} onClick={() => setOpen(true)}>Request a change</button>}
        {open && (
          <div className="p-4 border border-foreground/30 space-y-3">
            <p className="text-xs text-muted-foreground">Fill only what changes.</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {data.fields.map((x) => (
                <label key={x.field} className="block"><span className={labelCls}>{x.label}</span>
                  <input className={`${fieldCls} mt-1 w-full`} value={vals[x.field] ?? ""} onChange={(e) => setVals({ ...vals, [x.field]: e.target.value })}
                    placeholder={data.current[x.field] ? `Now: ${data.current[x.field]}` : "Not set"} /></label>
              ))}
            </div>
            <label className="block"><span className={labelCls}>Reason (optional)</span>
              <input className={`${fieldCls} mt-1 w-full`} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            {bank && <PhotoPick label="Cancelled cheque / passbook photo (needed for a bank change)" value={proof} onChange={setProof} />}
            <div className="flex gap-2">
              <button className={keyInk} disabled={send.isPending || !Object.values(vals).some((v) => v.trim()) || (bank && !proof)} onClick={() => send.mutate()}>Send to HR</button>
              <button className={keyLine} onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </div>
        )}
        {data.requests.length > 0 && (
          <ul className="divide-y divide-foreground/15">
            {data.requests.map((r) => (
              <li key={r.requestId} className="py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>{r.changes.map((c) => c.label).join(", ")}</span><Mark text={r.status} />
                <span className="text-xs text-muted-foreground">{fmtDate(r.requestedAt)}{r.decisionNote ? ` · HR: ${r.decisionNote}` : ""}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function Resignation() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["ep-resignation"], queryFn: getPortalResignation, staleTime: 60_000 });
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [lastDay, setLastDay] = useState(() => new Date(Date.now() + 330 * 60_000 + 30 * 86_400_000).toISOString().slice(0, 10));
  const done = (r: Awaited<ReturnType<typeof getPortalResignation>>) => qc.setQueryData(["ep-resignation"], r);
  const send = useMutation({ mutationFn: () => sendPortalResignation({ reason, lastDay }), onSuccess: (r) => { done(r); setOpen(false); toast.success("Resignation sent to HR."); }, onError: (e: Error) => toast.error(e.message) });
  const withdraw = useMutation({ mutationFn: withdrawPortalResignation, onSuccess: (r) => { done(r); toast.success("Resignation withdrawn."); }, onError: (e: Error) => toast.error(e.message) });
  if (!data?.enabled) return null;
  const cur = data.current;
  const minLast = new Date(Date.now() + 330 * 60_000 + (data.noticeDays ?? 30) * 86_400_000).toISOString().slice(0, 10);
  return (
    <Card className="mb-6" title="Resignation" right={<LogOut size={16} className="text-muted-foreground" />}>
      <div className="px-4 py-3 space-y-3">
        {cur ? (
          <div className="text-sm space-y-1">
            <p><Mark text={cur.status} /> <span className="ml-2">Sent {fmtDate(cur.submittedAt)} · last day asked {fmtDate(cur.requestedLastDay)}</span></p>
            {cur.status === "Accepted" && <p className="font-semibold">Your last working day: {fmtDate(cur.acceptedLastDay)}</p>}
            {cur.decisionNote && <p className="text-muted-foreground">HR: {cur.decisionNote}</p>}
            {cur.status === "Pending" && <button className={keyLine} disabled={isViewOnly() || withdraw.isPending} onClick={() => { if (confirm("Withdraw your resignation?")) withdraw.mutate(); }}>Withdraw resignation</button>}
          </div>
        ) : !open ? (
          <>
            <p className="text-sm text-muted-foreground">Leaving the company? Send your resignation to HR here.</p>
            <button className={keyLine} disabled={isViewOnly()} onClick={() => { setLastDay(minLast); setOpen(true); }}>Resign</button>
          </>
        ) : (
          <div className="p-4 border border-foreground/30 space-y-3">
            <p className="text-xs text-muted-foreground">Notice period: <b>{data.noticeDays ?? 30} days</b>{data.onProbation ? ` (on probation till ${fmtDate(data.probationUntil)})` : ""} — the last working day can be {fmtDate(minLast)} or later.</p>
            <label className="block"><span className={labelCls}>Last working day you ask for</span>
              <input type="date" min={minLast} className={`${fieldCls} mt-1 w-48`} value={lastDay} onChange={(e) => setLastDay(e.target.value)} /></label>
            <label className="block"><span className={labelCls}>Reason</span>
              <textarea className={`${fieldCls} mt-1 w-full min-h-[80px]`} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            <div className="flex gap-2">
              <button className={keyInk} disabled={send.isPending || reason.trim().length < 10 || !lastDay} onClick={() => { if (confirm("Send your resignation to HR?")) send.mutate(); }}>Send resignation</button>
              <button className={keyLine} onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

export default function EmployeeSelfService() {
  return (
    <div>
      <PageHeader title="Requests" subtitle="Documents, expense claims, profile changes and resignation" />
      <Documents />
      <Claims />
      <ProfileChange />
      <Resignation />
    </div>
  );
}
