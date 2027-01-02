import React, { useEffect, useState } from "react";
import { ServerPager } from "@/components/ServerPager";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Calculator, Lock1, Eye } from "iconsax-react";
import { CalendarX2, Plus, Trash2 } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrAvatar, HrEmpty, HrError, HrSkeleton, HrStatStrip, hrCard, HR_FIELD, HR_HEAD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE, KEY_RED_SOLID, TONE } from "@/components/sheet/sheetParts";
import { SheetMark, type MarkTone } from "@/components/sheet/Sheet";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { getEmployeeCompanyOptions } from "@/api/employeeMasterApi";
import { EmployeeDeductionsPanel } from "@/components/hrpayroll/EmployeeDeductionsPanel";
import { RunApproval } from "@/components/hrpayroll/RunApproval";
import { RunAdjustmentsDialog } from "@/components/hrpayroll/RunAdjustmentsDialog";
import { RunDeductionsDialog } from "@/components/hrpayroll/RunDeductionsDialog";
import {
  getPayrollRuns,
  getPayrollRunPage,
  createPayrollRun,
  createSupplementaryRun,
  processPayrollRun,
  lockPayrollRun,
  deletePayrollRun,
  partMonthLabel,
  type ProcessNote,
  type PayrollRunStatus,
} from "@/api/payrollRunApi";
import { fmtAmount as fmtAmountWith } from "@/lib/format";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// Sheet fields and keys (docs/DESIGN.md).
const inputBase = HR_FIELD;
const labelBase = `block ${HR_LBL} mb-1.5`;
// Icon-only row action: a 7x7 square, outlined on hover.
const ACT = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors";

// Payroll Run -- functional table-based UI (kept simpler than Salary
// Structure Master by design): create a run for a Company + Month/Year,
// Process it (computes every eligible employee's salary via the same
// formula engine Salary Structure's Preview uses), Approve it, then Lock it to freeze
// the snapshot (spec 13/15).
const PayrollRun: React.FC = () => {
  const rights = usePageRights("payroll-run");
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const { data, isLoading, error } = useQuery({ queryKey: ["payroll-run"], queryFn: getPayrollRuns, staleTime: 30 * 1000 });
  const { data: companyData } = useQuery({ queryKey: ["employee-company-options"], queryFn: getEmployeeCompanyOptions, staleTime: 5 * 60 * 1000 });

  const runs = Array.isArray(data) ? data : [];
  const companyOptions = Array.isArray(companyData) ? companyData : [];

  const now = new Date();
  const [companyId, setCompanyId] = useState("");
  const [periodMonth, setPeriodMonth] = useState(now.getMonth() + 1);
  const [periodYear, setPeriodYear] = useState(now.getFullYear());
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);
  const [dedEmployee, setDedEmployee] = useState<number | null>(null);

  const [dedRun, setDedRun] = useState<number | null>(null); // "Attendance deduction" for the whole run

  const [adjRun, setAdjRun] = useState<number | null>(null); // adjustments of a run
  const [askExtra, setAskExtra] = useState<number | null>(null); // asked before making a supplementary run

  // Who the last Process left out or flagged; stays on screen until the next one.
  const [notes, setNotes] = useState<{ runId: number; skipped: ProcessNote[]; warnings: ProcessNote[] } | null>(null);

  const approver = usePageRights("payroll-approval");
  const refresh = () => Promise.all(["payroll-run", "payroll-run-checks"].map((k) => queryClient.invalidateQueries({ queryKey: [k] })));

  // The run's employees come one page at a time from the server; totals cover all of them.
  const [empPg, setEmpPg] = useState(1);
  const [empSize, setEmpSize] = useState(20);
  const [empQ, setEmpQ] = useState("");
  useEffect(() => { setEmpPg(1); setEmpQ(""); }, [selectedRunId]);
  const { data: detail, refetch: refetchDetail } = useQuery({
    queryKey: ["payroll-run-detail", selectedRunId, empPg, empSize, empQ],
    queryFn: () => getPayrollRunPage(selectedRunId as number, empPg, empSize, empQ.trim()),
    enabled: selectedRunId !== null,
    placeholderData: keepPreviousData,
  });

  const handleCreate = async () => {
    setBusy(true);
    try {
      const res = await createPayrollRun({ CompanyId: companyId ? Number(companyId) : null, PeriodMonth: periodMonth, PeriodYear: periodYear });
      toast.success("Payroll run created");
      setSelectedRunId(res.id);
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't create the payroll run.");
    } finally {
      setBusy(false);
    }
  };

  const handleProcess = async (id: number) => {
    setBusy(true);
    try {
      const res = await processPayrollRun(id);
      toast.success(res.message);
      setNotes({ runId: id, skipped: res.skipped, warnings: res.warnings ?? [] });
      setSelectedRunId(id);
      await refresh();
      await refetchDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't process the payroll run.");
    } finally {
      setBusy(false);
    }
  };

  const handleLock = async (id: number) => {
    setBusy(true);
    try {
      await lockPayrollRun(id);
      toast.success("Payroll run locked");
      await refresh();
      await refetchDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't lock the payroll run.");
    } finally {
      setBusy(false);
    }
  };

  const handleSupplementary = async (id: number) => {
    setBusy(true);
    try {
      const res = await createSupplementaryRun(id);
      toast.success(res.message);
      setAskExtra(null);
      setSelectedRunId(res.id);
      setAdjRun(res.id);
      await refresh();
    } catch (err) {
      setAskExtra(null);
      toast.error(err instanceof Error ? err.message : "Couldn't create the supplementary run.");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setBusy(true);
    try {
      const res = await deletePayrollRun(id);
      toast.success(res?.message || "Payroll run deleted");
      setDeleteConfirmId(null);
      if (selectedRunId === id) setSelectedRunId(null);
      await refresh();
    } catch (err) {
      setDeleteConfirmId(null);
      toast.error(err instanceof Error ? err.message : "Couldn't delete the payroll run.");
    } finally {
      setBusy(false);
    }
  };

  // ── Display-only derived numbers (no new requests) ─────────────────────
  const counts = {
    total: runs.length,
    draft: runs.filter((r) => r.Status === "Draft").length,
    processed: runs.filter((r) => r.Status === "Processed").length,
    approved: runs.filter((r) => r.Status === "Approved").length,
    locked: runs.filter((r) => r.Status === "Locked").length,
  };
  const totals = detail ? detail.Totals : null;
  const inr = (n: number) => fmtAmountWith(n, { maxDecimals: 0, emptyAsZero: true });
  const stepOf = (st: PayrollRunStatus) => (st === "Draft" ? 1 : st === "Processed" ? 2 : st === "Approved" ? 3 : 4);

  const runTone = (st: PayrollRunStatus): MarkTone => (st === "Locked" ? "done" : st === "Draft" ? "draft" : "moving");
  const TH = `${HR_LBL} py-2.5 font-semibold`;

  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Payroll Run"]} />
      <HrPayrollShell title="Payroll Run" subtitle="Compute, review, and lock monthly payroll" icon={Calculator}>
        {isLoading ? (
          <HrSkeleton rows={2} />
        ) : error ? (
          <HrError text="Couldn't load the payroll runs." />
        ) : (
        <div className="space-y-5">
          {/* ── How a run works: Create → Process → Approve → Lock ── */}
          <div className="bg-card" style={{ border: HR_RULE }}>
            <p className={`${HR_LBL} px-4 pt-3`}>Monthly payroll in four steps</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
              {([
                ["1", "Create", "Pick the company and month"],
                ["2", "Process", "Compute every employee's salary"],
                ["3", "Approve", "Read the checks, then approve"],
                ["4", "Lock", "Freeze the payslips for the month"],
              ] as const).map(([n, t, d], i) => (
                <div key={n} className="flex items-center gap-3 px-4 py-3" style={{ borderLeft: i ? "1px solid hsl(var(--foreground) / 0.15)" : undefined }}>
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center border border-foreground text-[0.6875rem] font-bold text-foreground ${HR_NUM}`}>{n}</span>
                  <div className="min-w-0">
                    <p className={`${HR_HEAD} leading-tight`}>{t}</p>
                    <p className="text-[0.6875rem] text-muted-foreground truncate mt-0.5">{d}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* ── At a glance ── */}
          <HrStatStrip
            items={[
              { label: "Total runs", value: counts.total },
              { label: "Draft", value: counts.draft, tone: TONE.graphite },
              { label: "Processed", value: counts.processed },
              { label: "Approved", value: counts.approved },
              { label: "Locked", value: counts.locked, tone: TONE.blue },
            ]}
          />

          {/* ── Create ── */}
          {rights.canCreate && (
            <div className={hrCard}>
              <div className="px-5 py-3.5" style={{ borderBottom: HR_RULE }}>
                <h2 className={HR_HEAD}>New payroll run</h2>
                <p className="text-[0.6875rem] text-muted-foreground mt-0.5">Choose who and when — you can process it right after.</p>
              </div>
              <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto_auto] gap-4 items-end">
                <div className="min-w-0">
                  <label className={labelBase}>Company</label>
                  <SearchableNativeSelect value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={inputBase} searchPlaceholder="Search company…">
                    <option value="">All Companies</option>
                    {companyOptions.map((c) => <option key={c.id} value={String(c.id)}>{c.label}</option>)}
                  </SearchableNativeSelect>
                </div>
                <div className="min-w-0">
                  <label className={labelBase}>Month</label>
                  <select value={periodMonth} onChange={(e) => setPeriodMonth(Number(e.target.value))} className={inputBase}>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelBase}>Year</label>
                  <div className="flex h-9 items-stretch border border-foreground/40 bg-card">
                    <button type="button" onClick={() => setPeriodYear((y) => y - 1)} className="w-9 text-muted-foreground hover:bg-primary/10 hover:text-foreground" aria-label="Previous year">−</button>
                    <input type="number" value={periodYear} onChange={(e) => setPeriodYear(Number(e.target.value))} className={`w-16 bg-transparent text-center text-sm font-semibold focus:outline-none border-x border-foreground/20 ${HR_NUM}`} />
                    <button type="button" onClick={() => setPeriodYear((y) => y + 1)} className="w-9 text-muted-foreground hover:bg-primary/10 hover:text-foreground" aria-label="Next year">+</button>
                  </div>
                </div>
                <button onClick={handleCreate} disabled={busy} className={`${KEY_INK} h-9 px-4 whitespace-nowrap`}>
                  <Calculator size={13} /> {busy ? "Working…" : `Create ${MONTHS[periodMonth - 1].slice(0, 3)} ${periodYear} run`}
                </button>
              </div>
            </div>
          )}

          {/* ── Runs ── */}
          <div className={hrCard}>
            <div className="flex items-baseline gap-2.5 px-5 py-3.5" style={{ borderBottom: HR_RULE }}>
              <h3 className={HR_HEAD}>Payroll runs</h3>
              <span className={`${HR_NUM} text-[0.6875rem] text-muted-foreground`}>{runs.length}</span>
              <span className="text-[0.6875rem] text-muted-foreground">· open one to see its employees</span>
            </div>
            {runs.length === 0 ? (
              <HrEmpty
                icon={Calculator}
                title="No payroll runs yet"
                text={rights.canCreate ? "Create your first run above — pick the company and the month." : "Runs created by payroll staff will appear here."}
              />
            ) : (
              <div className="divide-y divide-foreground/15">
                {runs.map((r) => {
                  const step = stepOf(r.Status);
                  const selected = selectedRunId === r.PayrollRunId;
                  return (
                    <div
                      key={r.PayrollRunId}
                      onClick={() => setSelectedRunId(r.PayrollRunId)}
                      className={`group flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-3 cursor-pointer transition-colors ${selected ? "bg-primary/5" : "hover:bg-primary/5"}`}
                      style={selected ? { boxShadow: "inset 3px 0 0 hsl(var(--foreground))" } : undefined}
                    >
                      {/* Month box */}
                      <div className="flex h-11 w-11 shrink-0 flex-col items-center justify-center border border-foreground text-foreground">
                        <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] leading-none">{MONTHS[r.PeriodMonth - 1].slice(0, 3)}</span>
                        <span className={`${HR_NUM} text-sm font-bold leading-tight`}>{String(r.PeriodYear).slice(2)}</span>
                      </div>
                      <div className="min-w-0 flex-1 basis-40">
                        <p className="font-heading font-semibold text-foreground">{MONTHS[r.PeriodMonth - 1]} {r.PeriodYear}{r.RunType === "Supplementary" && " · Supplementary"}</p>
                        <p className="text-xs text-muted-foreground truncate">{r.CompanyName || "All Companies"} · <span className={HR_NUM}>{r.EmployeeCount}</span> employee{r.EmployeeCount === 1 ? "" : "s"}</p>
                      </div>
                      {/* Progress through Create → Process → Approve → Lock */}
                      <div className="hidden md:flex items-center gap-1" title={`Step ${step} of 4`}>
                        {[1, 2, 3, 4].map((k) => (
                          <span key={k} className="h-2 w-7 border border-foreground" style={{ background: k <= step ? (step === 4 ? "hsl(var(--primary))" : "hsl(var(--foreground))") : "transparent" }} />
                        ))}
                      </div>
                      <div className="w-28"><SheetMark text={r.Status} tone={runTone(r.Status)} /></div>
                      <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <button data-row-view="hide" onClick={() => setSelectedRunId(r.PayrollRunId)} title="View records" className={ACT}>
                          <Eye size={14} />
                        </button>
                        {rights.canCreate && (r.Status === "Draft" || r.Status === "Processed") && (
                          <button onClick={() => handleProcess(r.PayrollRunId)} disabled={busy} title="Process" className={`${KEY_LINE} h-8 px-3`}>
                            <Calculator size={12} /> Process
                          </button>
                        )}
                        {rights.canEdit && r.Status === "Processed" && (
                          <button onClick={() => { setSelectedRunId(r.PayrollRunId); setDedRun(r.PayrollRunId); }} disabled={busy} title="Deduct absences, unpaid leave, late days… for everyone in this run" className={`${KEY_LINE} h-8 px-3`}>
                            <CalendarX2 size={12} /> Attendance deduction
                          </button>
                        )}
                        {rights.canEdit && (r.Status === "Draft" || r.Status === "Processed") && (
                          <button onClick={() => { setSelectedRunId(r.PayrollRunId); setAdjRun(r.PayrollRunId); }} disabled={busy} title="Add one-off earnings or deductions" className={`${KEY_LINE} h-8 px-3`}>
                            <Plus size={12} /> Adjustments
                          </button>
                        )}
                        {rights.canCreate && r.Status === "Locked" && r.RunType !== "Supplementary" && (
                          askExtra === r.PayrollRunId ? (
                            <span className="flex items-center gap-1.5">
                              <button onClick={() => handleSupplementary(r.PayrollRunId)} disabled={busy} className={`${KEY_INK} h-8 px-3`}>Create</button>
                              <button onClick={() => setAskExtra(null)} className={`${KEY_LINE} h-8 px-3`}>Cancel</button>
                            </span>
                          ) : (
                            <button onClick={() => setAskExtra(r.PayrollRunId)} disabled={busy} title="Pay a missed employee, late overtime or a correction for this month" className={`${KEY_LINE} h-8 px-3`}>
                              <Plus size={12} /> Supplementary run
                            </button>
                          )
                        )}
                        {rights.canCreate && r.Status === "Approved" && (
                          <button onClick={() => handleLock(r.PayrollRunId)} disabled={busy} title="Lock" className={`${KEY_INK} h-8 px-3`}>
                            <Lock1 size={12} /> Lock
                          </button>
                        )}
                        {rights.canDelete && (r.Status === "Draft" || r.Status === "Processed") && (
                          deleteConfirmId === r.PayrollRunId ? (
                            <div className="flex items-center gap-1.5">
                              <button onClick={() => handleDelete(r.PayrollRunId)} disabled={busy} className={`${KEY_RED_SOLID} h-8 px-3`}>Confirm</button>
                              <button onClick={() => setDeleteConfirmId(null)} className={`${KEY_LINE} h-8 px-3`}>Cancel</button>
                            </div>
                          ) : (
                            <button onClick={() => setDeleteConfirmId(r.PayrollRunId)} title="Delete" className={`${ACT} hover:text-destructive hover:border-destructive`}>
                              <Trash2 size={14} />
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* ── Selected run ── */}
          {detail && (
            <div className={hrCard}>
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5" style={{ borderBottom: HR_RULE }}>
                <div className="min-w-0">
                  <h3 className={HR_HEAD}>
                    {MONTHS[detail.PeriodMonth - 1]} {detail.PeriodYear} <span className="text-muted-foreground font-semibold">— {detail.CompanyName || "All Companies"}{detail.RunType === "Supplementary" && " · Supplementary"}</span>
                  </h3>
                  <p className="text-[0.6875rem] text-muted-foreground mt-0.5"><span className={HR_NUM}>{detail.EmployeeCount}</span> employee(s) computed</p>
                </div>
                <SheetMark text={detail.Status} tone={runTone(detail.Status)} />
              </div>
              {notes?.runId === detail.PayrollRunId && ([
                ["Not paid in this run", notes.skipped],
                ["Check these", notes.warnings],
              ] as const).map(([title, list]) => list.length > 0 && (
                <div key={title} role="alert" className="px-5 py-3 bg-destructive/5 max-h-60 overflow-y-auto" style={{ borderBottom: HR_RULE }}>
                  <p className={`${HR_LBL} !text-destructive`}>{title} ({list.length})</p>
                  <ul className="mt-1 space-y-0.5 text-xs text-foreground">
                    {list.map((n) => <li key={n.EmployeeId}><b>{n.EmployeeName}</b>: {n.reason}</li>)}
                  </ul>
                </div>
              ))}
              {detail.Status !== "Draft" && <RunApproval runId={detail.PayrollRunId} status={detail.Status} canApprove={approver.canEdit} onDone={async () => { await refresh(); await refetchDetail(); }} />}
              {totals && detail.EmployeeCount > 0 && (
                <div className="grid grid-cols-2 lg:grid-cols-4" style={{ borderBottom: HR_RULE }}>
                  {([
                    ["Gross", totals.gross, TONE.ink],
                    ["Deductions", totals.ded, TONE.red],
                    ["Net pay", totals.net, TONE.ink],
                    ["Total CTC", totals.ctc, TONE.blue],
                  ] as const).map(([l, v, c], i) => (
                    <div key={l} className="px-5 py-3" style={{ borderLeft: i ? "1px solid hsl(var(--foreground) / 0.15)" : undefined }}>
                      <p className={HR_LBL}>{l}</p>
                      <p className={`${HR_NUM} mt-1 text-lg font-bold`} style={{ color: c }}>{inr(v)}</p>
                    </div>
                  ))}
                </div>
              )}
              {detail.EmployeeCount > 0 && (
                <div className="px-5 py-2.5" style={{ borderBottom: HR_RULE }}>
                  <input value={empQ} onChange={(e) => { setEmpQ(e.target.value); setEmpPg(1); }} placeholder="Search employee name or code…"
                    className="h-8 w-full sm:w-72 border border-foreground/30 bg-background px-2.5 text-sm" aria-label="Search employees in this run" />
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr style={{ borderBottom: HR_RULE }}>
                      <th className={`${TH} text-left px-5`}>Employee</th>
                      <th className={`${TH} text-left px-4`}>Structure</th>
                      <th className={`${TH} text-right px-4`}>Gross</th>
                      <th className={`${TH} text-right px-4`}>Deduction</th>
                      <th className={`${TH} text-right px-4`}>Attendance &amp; leave</th>
                      <th className={`${TH} text-right px-4`}>Net</th>
                      <th className={`${TH} text-right px-4`}>CTC</th>
                      <th className={`${TH} text-right px-5`}>Payslip</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-foreground/15">
                    {detail.Employees.length === 0 ? (
                      <tr><td colSpan={8} className="px-4 py-10 text-center text-sm text-muted-foreground">{detail.EmployeeCount > 0 ? "No employee matches the search." : <>Not processed yet — use <b>Process</b> on this run above.</>}</td></tr>
                    ) : (
                      detail.Employees.map((e) => (
                        <tr key={e.PayrollRunEmployeeId} className="hover:bg-primary/5 transition-colors">
                          <td className="px-5 py-2.5">
                            <div className="flex items-center gap-2.5">
                              <HrAvatar name={e.EmployeeName} size={28} />
                              <div className="min-w-0">
                                <p className="font-medium text-foreground truncate">{e.EmployeeName}</p>
                                <p className={`text-muted-foreground text-[0.6875rem] ${HR_NUM}`}>{[e.EmployeeCode, e.IsTopUp ? "Top-up" : partMonthLabel(e.PaidFrom, e.PaidTo)].filter(Boolean).join(" · ")}</p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-muted-foreground">{e.SalaryStructureName || "—"}</td>
                          <td className={`px-4 py-2.5 text-right ${HR_NUM}`}>₹{e.GrossSalary.toLocaleString("en-IN")}</td>
                          <td className={`px-4 py-2.5 text-right text-destructive ${HR_NUM}`}>₹{e.TotalEmployeeDeduction.toLocaleString("en-IN")}</td>
                          <td className="px-4 py-2.5 text-right">
                            <button type="button" onClick={() => setDedEmployee(e.EmployeeId)}
                              className={`${KEY_LINE} h-8 px-3 ${e.DeductionReasons ? "" : "opacity-70"}`}
                              title="Attendance & leave deduction details — choose what to deduct">
                              {e.AttendanceDeduction ? <span className={`text-destructive ${HR_NUM}`}>−₹{Number(e.AttendanceDeduction).toLocaleString("en-IN")}</span> : "Review"}
                              {!!e.DeductionReasons && <span className="ml-1.5 text-[10px] text-muted-foreground">{e.DeductionsSelected ?? 0}/{e.DeductionReasons}</span>}
                            </button>
                          </td>
                          <td className={`px-4 py-2.5 text-right font-semibold ${HR_NUM}`}>₹{e.NetSalary.toLocaleString("en-IN")}</td>
                          <td className={`px-4 py-2.5 text-right ${HR_NUM}`}>₹{e.TotalCTC.toLocaleString("en-IN")}</td>
                          <td className="px-5 py-2.5 text-right">
                            <button data-row-view
                              onClick={() => navigate(`/hr-payroll/payroll-run/${detail.PayrollRunId}/payslip/${e.EmployeeId}`)}
                              className={`${KEY_LINE} h-8 px-3`}
                            >
                              <Eye size={12} /> Payslip
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <ServerPager page={detail.Page} pageSize={detail.PageSize} total={detail.EmployeeTotal} onPageChange={setEmpPg} onPageSizeChange={(n) => { setEmpSize(n); setEmpPg(1); }} />
            </div>
          )}
        </div>
        )}
      </HrPayrollShell>
      {adjRun != null && <RunAdjustmentsDialog runId={adjRun} onClose={() => setAdjRun(null)} />}
      {dedRun != null && <RunDeductionsDialog runId={dedRun} onClose={() => setDedRun(null)} />}
      {detail && (
        <EmployeeDeductionsPanel runId={detail.PayrollRunId} employeeId={dedEmployee} open={dedEmployee != null}
          onOpenChange={(v) => { if (!v) setDedEmployee(null); }} canEdit={rights.canEdit} />
      )}
    </>
  );
};

export default PayrollRun;
