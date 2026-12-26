import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { TrendUp } from "iconsax-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrEmpty, HrError, HrSkeleton, HrStatStrip, hrCard, HR_FIELD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE, KEY_RED, TONE } from "@/components/sheet/sheetParts";
import { SheetMark, type MarkTone } from "@/components/sheet/Sheet";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { usePageRights } from "@/hooks/usePageRights";
import { cancelRevision, createRevision, decideRevision, getRevisionOptions, getRevisions, previewRevision, REVISION_KINDS, type RevisionInput, type RevisionPreview, type RevisionRow } from "@/api/salaryRevisionApi";
import { fmtRupees as inr } from "@/lib/format";

const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const day = (s: string) => s.slice(0, 10).split("-").reverse().join("/");
const per = (f: string) => (f === "Annual" ? "a year" : "a month");
const change = (c: { YearlyChange: number; Percent: number | null }) => `${c.YearlyChange < 0 ? "−" : "+"}${inr(Math.abs(c.YearlyChange))} a year${c.Percent == null ? "" : ` (${c.Percent > 0 ? "+" : ""}${c.Percent}%)`}`;
const stateOf = (r: RevisionRow): [string, MarkTone] => r.Status !== "Approved" ? [r.Status === "Cancelled" ? "Withdrawn" : r.Status, "draft"] : r.EffectiveFrom.slice(0, 10) > today() ? ["Upcoming", "moving"] : ["Applied", "done"];
const Field = ({ label, children }: { label: string; children: React.ReactNode }) => <label className="block min-w-0"><span className={`block ${HR_LBL} mb-1.5`}>{label}</span>{children}</label>;

/** Old and new full-month salary, head by head, and the arrears for months already locked. */
function Compare({ data }: { data: RevisionPreview }) {
  const heads = new Map<string, { name: string; old?: number; now?: number }>();
  for (const [side, k] of [[data.old, "old"], [data.new, "now"]] as const) for (const l of side.lines ?? []) heads.set(l.HeadCode, { name: l.HeadName, ...heads.get(l.HeadCode), [k]: l.Amount });
  const rows: [string, number | undefined, number | undefined, boolean?][] = [
    ...[...heads.values()].map((h) => [h.name, h.old, h.now] as [string, number | undefined, number | undefined]),
    ["Gross", data.old.totals?.GrossSalary, data.new.totals?.GrossSalary, true], ["Net pay", data.old.totals?.NetSalary, data.new.totals?.NetSalary, true],
  ];
  const cell = `px-2 py-1.5 text-right sm:px-3 ${HR_NUM}`;
  return (
    <div className="space-y-3 text-sm">
      <p className="font-semibold" style={{ color: data.change.YearlyChange < 0 ? TONE.red : TONE.blue }}>{change(data.change)}</p>
      {[data.new.error && `New salary: ${data.new.error}`, ...(data.new.warnings ?? [])].filter(Boolean).map((w) => <p key={String(w)} role="alert" className="border border-destructive bg-destructive/5 px-3 py-2 text-destructive">{w}</p>)}
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] border text-[0.8125rem]">
        {["Full month", "Now", "New"].map((h, i) => <span key={h} className={`${HR_LBL} border-b px-2 py-2 sm:px-3 ${i ? "text-right" : ""}`}>{h}</span>)}
        {rows.map(([n, a, b, bold]) => (
          <div key={n} className={`contents ${bold ? "font-semibold" : ""}`}><span className="px-2 py-1.5 sm:px-3">{n}</span><span className={cell}>{a == null ? "—" : inr(a)}</span><span className={cell}>{b == null ? "—" : inr(b)}</span></div>
        ))}
      </div>
      {data.arrears.length > 0 && (
        <div className="border px-3 py-2">
          <p className={HR_LBL}>For months already locked, in the next payroll</p>
          {data.arrears.map((a) => <p key={`${a.year}-${a.month}`} className="mt-1 flex justify-between gap-3"><span>{a.amount < 0 ? "Recover" : "Arrears"} for {a.month}/{a.year}</span><span className={`font-semibold ${HR_NUM}`}>{inr(Math.abs(a.amount))}</span></p>)}
        </div>
      )}
    </div>
  );
}

function RevisionForm({ busy, onSave, onCancel }: { busy: boolean; onSave: (b: RevisionInput) => void; onCancel: () => void }) {
  const opts = useQuery({ queryKey: ["salary-revision", "options"], queryFn: getRevisionOptions });
  const [f, setF] = useState({ employeeId: "", kind: "Increment", effectiveFrom: `${today().slice(0, 7)}-01`, ctc: "", frequency: "Monthly", structure: "", reason: "" });
  const [shown, setShown] = useState<{ key: string; data: RevisionPreview } | null>(null);
  const emp = opts.data?.employees.find((e) => String(e.id) === f.employeeId);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const pick = (id: string) => { const e = opts.data?.employees.find((x) => String(x.id) === id); setF((x) => ({ ...x, employeeId: id, ctc: e ? String(e.ctc) : "", frequency: e?.frequency ?? "Monthly", structure: e?.structure ?? "" })); };
  const body = { ...f, employeeId: Number(f.employeeId), ctc: Number(f.ctc) };
  const key = JSON.stringify({ ...body, reason: "" });
  const ready = !!emp && Number(f.ctc) > 0 && !!f.effectiveFrom && !!f.structure;
  const preview = useMutation({ retry: false, mutationFn: () => previewRevision(body), onSuccess: (data) => setShown({ key, data }), onError: (e: Error) => { setShown(null); toast.error(e.message); } });
  const current = shown?.key === key ? shown.data : null; // a preview of other figures is never shown as this one's
  if (opts.isError) return <p className="text-sm text-destructive">{(opts.error as Error).message}</p>;
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (current && f.reason.trim()) onSave(body); else if (ready) preview.mutate(); }}>
      <div className="sm:col-span-2"><Field label="Employee">
        <SearchableNativeSelect value={f.employeeId} onChange={(e) => pick(e.target.value)} className={HR_FIELD} disabled={opts.isLoading} searchPlaceholder="Search employee…">
          <option value="">Select…</option>
          {(opts.data?.employees ?? []).map((e) => <option key={e.id} value={String(e.id)}>{e.name} ({e.code})</option>)}
        </SearchableNativeSelect>
      </Field>
        {emp && <p className="mt-1.5 text-xs text-muted-foreground">Now {inr(emp.ctc)} {per(emp.frequency)}, structure {emp.structure}{emp.since && `, since ${day(emp.since)}`}</p>}
      </div>
      <Field label="Kind"><select value={f.kind} onChange={set("kind")} className={HR_FIELD}>{REVISION_KINDS.map((k) => <option key={k}>{k}</option>)}</select></Field>
      <Field label="Applies from"><DateInput value={f.effectiveFrom} onChange={set("effectiveFrom")} className={HR_FIELD} /></Field>
      <Field label="New CTC (₹)"><input type="number" min={1} step="0.01" value={f.ctc} onChange={set("ctc")} className={HR_FIELD} /></Field>
      <Field label="CTC is"><select value={f.frequency} onChange={set("frequency")} className={HR_FIELD}><option value="Monthly">Monthly</option><option value="Annual">Annual</option></select></Field>
      <div className="sm:col-span-2"><Field label="Salary structure"><select value={f.structure} onChange={set("structure")} className={HR_FIELD}><option value="">Select…</option>{(opts.data?.structures ?? []).map((s) => <option key={s.Code} value={s.Code}>{s.Name} ({s.Code})</option>)}</select></Field></div>
      <div className="sm:col-span-2"><Field label="Reason"><input value={f.reason} maxLength={500} onChange={set("reason")} className={HR_FIELD} /></Field></div>
      {current && <div className="sm:col-span-2"><Compare data={current} /></div>}
      <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
        <button type="button" disabled={busy} onClick={onCancel} className={`${KEY_LINE} h-9 px-3`}>Cancel</button>
        <button type="button" disabled={!ready || preview.isPending} onClick={() => preview.mutate()} className={`${current ? KEY_LINE : KEY_INK} h-9 px-4`}>{preview.isPending ? "Working…" : "Compare"}</button>
        {current && <button type="submit" disabled={busy || !f.reason.trim() || !!current.new.error} className={`${KEY_INK} h-9 px-4`}>{busy ? "Saving…" : "Send for approval"}</button>}
      </div>
    </form>
  );
}

function RevisionView({ r, canEdit, canApprove, busy, act }: { r: RevisionRow; canEdit: boolean; canApprove: boolean; busy: boolean; act: (fn: () => Promise<{ message: string }>) => void }) {
  const [mode, setMode] = useState<"" | "reject" | "cancel">("");
  const [note, setNote] = useState("");
  const pending = r.Status === "Pending";
  const q = useQuery({
    queryKey: ["salary-revision", "preview", r.RevisionId], enabled: pending, retry: false,
    queryFn: () => previewRevision({ employeeId: r.EmployeeId, kind: r.Kind, effectiveFrom: r.EffectiveFrom.slice(0, 10), ctc: r.NewCTC, frequency: r.NewFrequency, structure: r.NewStructureCode, reason: r.Reason }),
  });
  const upcoming = r.Status === "Approved" && r.EffectiveFrom.slice(0, 10) > today();
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-2 gap-3">
        {([["Before", `${inr(r.OldCTC)} ${per(r.OldFrequency)}`], ["New", `${inr(r.NewCTC)} ${per(r.NewFrequency)}`], ["Structure", r.OldStructureCode === r.NewStructureCode ? r.NewStructureCode : `${r.OldStructureCode} → ${r.NewStructureCode}`], ["Applies from", day(r.EffectiveFrom)], ["Proposed by", r.CreatedByName || "—"], [stateOf(r)[0], r.DecidedByName || "—"]] as const).map(([l, v]) => (
          <div key={l} className="min-w-0"><dt className={HR_LBL}>{l}</dt><dd className={`mt-0.5 break-words font-semibold ${HR_NUM}`}>{v}</dd></div>
        ))}
      </dl>
      <p><span className="text-muted-foreground">{r.Kind}: </span>{r.Reason}</p>
      {r.DecisionNote && <p className="text-muted-foreground">Note: {r.DecisionNote}</p>}
      {pending && (q.isLoading ? <p className="text-muted-foreground">Working out the new salary…</p> : q.isError ? <p className="text-destructive">{(q.error as Error).message}</p> : q.data && <Compare data={q.data} />)}
      {mode === "" ? (
        <div className="flex flex-wrap gap-2">
          {canApprove && pending && <><button disabled={busy || !q.data || !!q.data.new.error} onClick={() => act(() => decideRevision(r.RevisionId, "approve"))} className={`${KEY_INK} h-9 px-4`}>{busy ? "Working…" : "Approve"}</button><button disabled={busy} onClick={() => setMode("reject")} className={`${KEY_RED} h-9 px-3`}>Reject</button></>}
          {canEdit && (pending || upcoming) && <button disabled={busy} onClick={() => setMode("cancel")} className={`${KEY_LINE} h-9 px-3`}>Withdraw</button>}
        </div>
      ) : (
        <div className="space-y-3 border p-3">
          <Field label={mode === "reject" ? "Why is it rejected?" : "Why is it withdrawn?"}><input autoFocus value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className={HR_FIELD} /></Field>
          <div className="flex justify-end gap-2">
            <button disabled={busy} onClick={() => setMode("")} className={`${KEY_LINE} h-9 px-3`}>Back</button>
            <button disabled={busy || !note.trim()} onClick={() => act(() => (mode === "reject" ? decideRevision(r.RevisionId, "reject", note) : cancelRevision(r.RevisionId, note)))} className={`${KEY_RED} h-9 px-4`}>{mode === "reject" ? "Reject" : "Withdraw"}</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function SalaryRevisions() {
  const rights = usePageRights("salary-revision");
  const approver = usePageRights("payroll-approval");
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["salary-revision"], queryFn: getRevisions });
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [find, setFind] = useState("");
  const m = useMutation({
    retry: false, // a repeated save could record the revision twice
    mutationFn: (fn: () => Promise<{ message: string }>) => fn(),
    onSuccess: (r) => { toast.success(r.message); setAdding(false); setOpenId(null); for (const k of ["salary-revision", "employee-master", "payroll-run-checks"]) qc.invalidateQueries({ queryKey: [k] }); },
    onError: (e: Error) => { toast.error(e.message); },
  });
  const rows = q.data ?? [];
  const open = rows.find((r) => r.RevisionId === openId);
  const text = find.trim().toLowerCase();
  const shown = rows.filter((r) => !text || `${r.EmployeeName} ${r.EmployeeCode} ${r.Kind}`.toLowerCase().includes(text));
  const count = (s: string) => rows.filter((r) => stateOf(r)[0] === s).length;
  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Salary Revisions"]} />
      <HrPayrollShell title="Salary Revisions" subtitle="Raises, promotions and corrections, each from its own date" icon={TrendUp}
        action={rights.canCreate ? <button onClick={() => setAdding(true)} className={`${KEY_INK} h-9 px-4`}>New revision</button> : undefined}>
        {q.isLoading ? <HrSkeleton rows={2} /> : q.isError ? <HrError text={(q.error as Error).message} /> : (
          <div className="space-y-5">
            <HrStatStrip items={[{ label: "Waiting for approval", value: count("Pending") }, { label: "Upcoming", value: count("Upcoming") }, { label: "Applied", value: count("Applied"), tone: TONE.blue }]} />
            <div className={hrCard}>
              {rows.length === 0 ? <HrEmpty icon={TrendUp} title="No salary revisions yet" text="Earlier months keep the salary they were paid. A raise from a past date adds arrears to the next payroll." /> : (
                <>
                  <div className="px-4 py-2.5 sm:px-5" style={{ borderBottom: HR_RULE }}><input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search employee…" aria-label="Search revisions" className={`${HR_FIELD} sm:w-72`} /></div>
                  <div className="divide-y divide-foreground/15">
                    {shown.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">Nothing matches the search.</p>}
                    {shown.map((r) => {
                      const [label, tone] = stateOf(r);
                      return (
                        <button key={r.RevisionId} type="button" onClick={() => setOpenId(r.RevisionId)} className="flex w-full flex-wrap items-center gap-x-5 gap-y-1.5 px-4 py-3 text-left hover:bg-primary/5 sm:px-5">
                          <span className="w-full sm:w-auto sm:flex-1"><span className="block text-sm font-semibold">{r.EmployeeName}</span><span className={`block text-xs text-muted-foreground ${HR_NUM}`}>{r.EmployeeCode} · {r.Kind} from {day(r.EffectiveFrom)}</span></span>
                          <span className="text-sm"><span className={`block font-semibold ${HR_NUM}`}>{inr(r.NewCTC)} {per(r.NewFrequency)}</span><span className={`block text-xs text-muted-foreground ${HR_NUM}`}>{change(r)}</span></span>
                          <span className="ml-auto sm:ml-0 sm:w-28"><SheetMark text={label} tone={tone} /></span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </HrPayrollShell>
      <Dialog open={adding} onOpenChange={(v) => { if (!v && !m.isPending) setAdding(false); }}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>New salary revision</DialogTitle><DialogDescription>Compare the old and new salary, then send it for approval.</DialogDescription></DialogHeader>
          {adding && <RevisionForm busy={m.isPending} onCancel={() => setAdding(false)} onSave={(b) => m.mutate(() => createRevision(b))} />}
        </DialogContent>
      </Dialog>
      <Dialog open={!!open} onOpenChange={(v) => { if (!v && !m.isPending) setOpenId(null); }}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{open?.EmployeeName}</DialogTitle><DialogDescription>{open?.EmployeeCode}</DialogDescription></DialogHeader>
          {open && <RevisionView key={open.RevisionId} r={open} canEdit={rights.canEdit} canApprove={approver.canEdit} busy={m.isPending} act={(fn) => m.mutate(fn)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
