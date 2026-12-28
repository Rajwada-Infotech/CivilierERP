import React from "react";
import { useServerTable } from "@/hooks/useServerTable";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { CompanyFilter, useCompanyRows } from "@/components/hrpayroll/CompanyFilter";
import { AttendanceByEmployee } from "@/components/hrpayroll/AttendanceByEmployee";
import { CompOffRequestsPanel, CorrectionRequestsPanel } from "@/components/hrpayroll/EmployeeRequestsPanels";
import { PunchOutRequestsPanel } from "@/components/hrpayroll/PunchOutRequestsPanel";
import { TimeSelect } from "@/components/hrpayroll/TimeSelect";
import HrAttendanceManagement, { DayMovement, type DayStatusRow } from "./HrAttendanceManagement";
import { useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { CalendarTick } from "iconsax-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { HrSkeleton, HR_RULE, HR_LBL, HR_NUM } from "@/components/hrpayroll/HrUi";
import { MasterPage, type FieldDef, type ColumnDef, type DataChangeEvent, type RecordWithId } from "@/components/MasterPage";
import { AttendancePunchEvidence } from "./AttendancePunchEvidence";
import { getEmployeeOptions } from "@/api/employeeMasterApi";
import {
  getAttendanceRecords,
  addAttendanceRecord,
  updateAttendanceRecord,
  deleteAttendanceRecord,
  type AttendanceRow,
  type AttendanceStatus,
} from "@/api/attendanceRecordApi";
import {
  getLeavePage,
  addLeaveRecord,
  updateLeaveRecord,
  deleteLeaveRecord,
  type LeaveRow,
  type LeaveType,
  type LeaveStatus,
  getLeaveSettings,
  saveLeaveSettings,
} from "@/api/leaveRecordApi";
import {
  addOvertimeRecord,
  updateOvertimeRecord,
  deleteOvertimeRecord,
  type OvertimeRow,
  type OvertimeStatus,
} from "@/api/overtimeRecordApi";

const ATTENDANCE_STATUSES: AttendanceStatus[] = ["Present", "Absent", "Half Day", "On Leave", "Holiday", "Week Off", "Incomplete"];
const LEAVE_TYPES: LeaveType[] = ["Casual", "Sick", "Earned", "Unpaid", "Comp Off"];
const APPROVAL_STATUSES: LeaveStatus[] | OvertimeStatus[] = ["Pending", "Approved", "Rejected"];

const employeeSelectField = (name: string): FieldDef => ({
  name,
  label: "Employee",
  type: "select",
  required: true,
  // Self-fetching rather than reading from a separate useQuery here --
  // MasterPage calls asyncOptions() exactly once on mount, so relying on
  // an outer query's `data` risks a race where it hasn't resolved yet.
  asyncOptions: async () => {
    const list = await getEmployeeOptions();
    return (Array.isArray(list) ? list : []).map((e) => ({
      value: String(e.id),
      label: `${e.label} (${e.code})`,
    }));
  },
});

// ─── Attendance ─────────────────────────────────────────────────────────────

const mapAttendance = (r: AttendanceRow): RecordWithId => ({
  _id: String(r.AttendanceId),
  employeeId: String(r.EmployeeId),
  employeeName: r.EmployeeName,
  employeeCode: r.EmployeeCode,
  companyName: r.CompanyName || "",
  attendanceDate: r.AttendanceDate ? r.AttendanceDate.slice(0, 10) : "",
  status: r.Status,
  checkIn: r.CheckIn || "",
  checkOut: r.CheckOut || "",
  remarks: r.Remarks || "",
  isActive: r.IsActive,
  source: r.Source ?? "Manual",
});

const attendanceFields: FieldDef[] = [
  employeeSelectField("employeeId"),
  { name: "attendanceDate", label: "Date", type: "date", required: true },
  { name: "status", label: "Status", type: "select", required: true, options: ATTENDANCE_STATUSES },
  { name: "checkIn", label: "Check In", type: "custom", render: ({ value, onChange, error }) => <TimeSelect value={String(value ?? "")} onChange={onChange} error={error} /> },
  { name: "checkOut", label: "Check Out", type: "custom", render: ({ value, onChange, error }) => <TimeSelect value={String(value ?? "")} onChange={onChange} error={error} /> },
  { name: "remarks", label: "Remarks", type: "textarea", fullWidth: true },
  { name: "isActive", label: "Active", type: "toggle", defaultValue: true },
];

// The Eye button on a row: the day's details, and (for a punched day) the live photo and location of In and Out.
const attendanceView = {
  title: "Attendance details",
  fields: [
    { key: "employeeName", label: "Employee" },
    { key: "attendanceDate", label: "Date" },
    { key: "status", label: "Status" },
    { key: "checkIn", label: "Check In" },
    { key: "checkOut", label: "Check Out" },
    { key: "remarks", label: "Remarks" },
    { key: "punch", label: "Punch photo and location", wide: true, render: (_v: unknown, row: RecordWithId) => <AttendancePunchEvidence attendanceId={Number(row._id)} /> },
    { key: "movement", label: "Movement while on duty", wide: true, render: (_v: unknown, row: RecordWithId) => <DayMovement employeeId={Number(row.employeeId)} date={String(row.attendanceDate ?? "")} /> },
  ],
};

const attendanceColumns: ColumnDef[] = [
  { key: "employeeName", label: "Employee" },
  { key: "attendanceDate", label: "Date" },
  { key: "status", label: "Status" },
  { key: "checkIn", label: "Check In", hideOnMobile: true, sortable: false },
  { key: "checkOut", label: "Check Out", hideOnMobile: true, sortable: false },
  { key: "isActive", label: "Active" },
];

const attendanceToPayload = (r: Record<string, any>) => ({
  EmployeeId: Number(r.employeeId),
  AttendanceDate: r.attendanceDate,
  Status: r.status,
  CheckIn: r.checkIn?.trim() || null,
  CheckOut: r.checkOut?.trim() || null,
  Remarks: r.remarks?.trim() || null,
  IsActive: r.isActive !== false,
});

// ─── Leave ──────────────────────────────────────────────────────────────────

const mapLeave = (r: LeaveRow): RecordWithId => ({
  _id: String(r.LeaveId),
  employeeId: String(r.EmployeeId),
  employeeName: r.EmployeeName,
  employeeCode: r.EmployeeCode,
  leaveType: r.LeaveType,
  fromDate: r.FromDate ? r.FromDate.slice(0, 10) : "",
  toDate: r.ToDate ? r.ToDate.slice(0, 10) : "",
  totalDays: r.IsHalfDay ? 0.5 : Number(r.TotalDays),
  isHalfDay: !!r.IsHalfDay,
  chargedDays: r.ChargedDays ?? 0,
  paidDays: r.PaidDays ?? 0,
  unpaidDays: r.UnpaidDays ?? 0,
  sandwichDays: r.SandwichDays ?? 0,
  sandwichDates: r.SandwichDates ?? [],
  overLimitDays: r.OverLimitDays ?? 0,
  overLimitDates: r.OverLimitDates ?? [],
  reason: r.Reason || "",
  hrRemarks: r.HrRemarks || "",
  status: r.Status,
  isActive: r.IsActive,
});

const leaveFields: FieldDef[] = [
  employeeSelectField("employeeId"),
  { name: "leaveType", label: "Leave Type", type: "select", required: true, options: LEAVE_TYPES },
  { name: "fromDate", label: "From Date", type: "date", required: true },
  { name: "toDate", label: "To Date (same as From for a half day)", type: "date", required: true },
  { name: "isHalfDay", label: "Half day", type: "toggle", defaultValue: false },
  { name: "reason", label: "Reason", type: "textarea", fullWidth: true },
  { name: "status", label: "Status", type: "select", options: APPROVAL_STATUSES, defaultValue: "Pending" },
  { name: "hrRemarks", label: "HR Remarks (shown to the employee)", type: "textarea", fullWidth: true },
  { name: "isActive", label: "Active", type: "toggle", defaultValue: true },
];

const leaveColumns: ColumnDef[] = [
  { key: "employeeName", label: "Employee" },
  { key: "leaveType", label: "Type" },
  { key: "fromDate", label: "From" },
  { key: "toDate", label: "To" },
  { key: "totalDays", label: "Applied", sortable: false },
  { key: "chargedDays", label: "Charged", sortable: false },
  { key: "unpaidDays", label: "Unpaid", sortable: false },
  { key: "overLimitDays", label: "Monthly limit", sortable: false },
  { key: "status", label: "Status" },
];

const fmtD = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
const leaveRenderers: Record<string, (v: unknown, row: RecordWithId) => React.ReactNode> = {
  totalDays: (v, row) => (row.isHalfDay ? "½ day" : `${v} d`),
  chargedDays: (v, row) => (
    <span title={(row.sandwichDates as string[]).length ? `Sandwich days: ${(row.sandwichDates as string[]).map(fmtD).join(", ")}` : undefined}>
      {Number(v) || "—"}{Number(row.sandwichDays) > 0 && <span className="ml-1 text-xs text-muted-foreground">(+{String(row.sandwichDays)} sandwich)</span>}
    </span>
  ),
  unpaidDays: (v) => (Number(v) > 0 ? <span className="font-semibold text-destructive">{String(v)} d unpaid</span> : "—"),
  overLimitDays: (v, row) => (Number(v) > 0 ? (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold bg-orange-500/15 text-orange-700 dark:text-orange-300 border border-orange-500/40"
      title={`Over the monthly limit on: ${(row.overLimitDates as string[]).map(fmtD).join(", ")}`}>
      ⚠ {String(v)} d over · {(row.overLimitDates as string[]).map(fmtD).join(", ")}
    </span>
  ) : "—"),
};

const leaveToPayload = (r: Record<string, any>) => ({
  EmployeeId: Number(r.employeeId),
  LeaveType: r.leaveType,
  FromDate: r.fromDate,
  ToDate: r.isHalfDay ? r.fromDate : r.toDate,
  IsHalfDay: r.isHalfDay === true,
  Reason: r.reason?.trim() || null,
  Status: r.status || "Pending",
  HrRemarks: (r.hrRemarks ?? "").trim(),
  IsActive: r.isActive !== false,
});

/** Leave rules summary + HR settings (monthly warning limit, service months before leave starts). */
function LeaveRulesBar({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["leave-settings"], queryFn: getLeaveSettings, staleTime: 60_000 });
  const [limit, setLimit] = React.useState<string>("");
  const [months, setMonths] = React.useState<string>("");
  React.useEffect(() => { if (data) { setLimit(String(data.monthlyLimitDays)); setMonths(String(data.serviceMonthsBefore)); } }, [data]);
  const save = async () => {
    try {
      await saveLeaveSettings({ monthlyLimitDays: Number(limit), serviceMonthsBefore: Number(months) });
      toast.success("Leave settings saved");
      qc.invalidateQueries({ queryKey: ["leave-settings"] });
      qc.invalidateQueries({ queryKey: ["leave-record"] });
    } catch (e) { toast.error((e as Error).message); }
  };
  const changed = data && (Number(limit) !== data.monthlyLimitDays || Number(months) !== data.serviceMonthsBefore);
  return (
    <div className="mb-4 border border-foreground/20 bg-card p-4 grid gap-3 lg:grid-cols-[1fr_auto]">
      <ul className="text-xs text-muted-foreground space-y-1 list-disc pl-4">
        <li>Yearly leave starts after <b>{data?.serviceMonthsBefore ?? 6} months</b> of service; that year is pro-rated (months left ÷ 12), full from the next year. An entitlement override for the year always wins.</li>
        <li>Only <b>approved</b> leave is deducted. Two half days = one day. Approved days beyond the balance are <b className="text-destructive">unpaid</b>.</li>
        <li>Sandwich: a holiday / week off between two approved full-day leaves is counted as leave.</li>
        <li>Days beyond <b>{data?.monthlyLimitDays ?? 2}</b> leave days in a month are highlighted <span className="px-1 bg-orange-500/15 text-orange-700 dark:text-orange-300 font-semibold">orange</span> (pending included, so you see it before approving).</li>
      </ul>
      <div className="flex items-end gap-2">
        <label className="text-xs">Monthly limit (days)
          <input type="number" min={0} max={31} step={0.5} value={limit} onChange={(e) => setLimit(e.target.value)} disabled={!canEdit} className="block w-24 mt-1 border border-foreground/30 bg-background px-2 py-1.5 text-sm" />
        </label>
        <label className="text-xs">Service months
          <input type="number" min={0} max={24} value={months} onChange={(e) => setMonths(e.target.value)} disabled={!canEdit} className="block w-24 mt-1 border border-foreground/30 bg-background px-2 py-1.5 text-sm" />
        </label>
        {canEdit && <button type="button" onClick={save} disabled={!changed} className="px-3 py-1.5 text-xs font-semibold bg-foreground text-background disabled:opacity-40">Save</button>}
      </div>
    </div>
  );
}

// ─── Overtime ───────────────────────────────────────────────────────────────

const mapOvertime = (r: OvertimeRow): RecordWithId => ({
  _id: String(r.OvertimeId),
  employeeId: String(r.EmployeeId),
  employeeName: r.EmployeeName,
  employeeCode: r.EmployeeCode,
  overtimeDate: r.OvertimeDate ? r.OvertimeDate.slice(0, 10) : "",
  hours: String(r.Hours),
  rateMultiplier: String(r.RateMultiplier),
  paidIn: r.PaidIn || "—",
  remarks: r.Remarks || "",
  status: r.Status,
  isActive: r.IsActive,
});

const overtimeFields: FieldDef[] = [
  employeeSelectField("employeeId"),
  { name: "overtimeDate", label: "Date", type: "date", required: true },
  { name: "hours", label: "Hours", type: "number", required: true },
  { name: "rateMultiplier", label: "Rate Multiplier", type: "number", defaultValue: "1.5" },
  { name: "remarks", label: "Remarks", type: "textarea", fullWidth: true },
  { name: "status", label: "Status", type: "select", options: APPROVAL_STATUSES, defaultValue: "Pending" },
  { name: "isActive", label: "Active", type: "toggle", defaultValue: true },
];

const overtimeColumns: ColumnDef[] = [
  { key: "employeeName", label: "Employee" },
  { key: "overtimeDate", label: "Date" },
  { key: "hours", label: "Hours" },
  { key: "rateMultiplier", label: "Rate", hideOnMobile: true },
  { key: "status", label: "Status" },
  { key: "paidIn", label: "Payroll", hideOnMobile: true },
];

const overtimeToPayload = (r: Record<string, any>) => ({
  EmployeeId: Number(r.employeeId),
  OvertimeDate: r.overtimeDate,
  Hours: Number(r.hours),
  RateMultiplier: r.rateMultiplier ? Number(r.rateMultiplier) : 1.5,
  Remarks: r.remarks?.trim() || null,
  Status: r.status || "Pending",
  IsActive: r.isActive !== false,
});

// ─── Page ───────────────────────────────────────────────────────────────────

const AttendanceLeaveOvertime: React.FC = () => {
  const rights = usePageRights("attendance-leave-overtime");
  // Punch details (the former Team Attendance page) keep their own right, so Role Rights still decide who sees them.
  const punchRights = usePageRights("hr-attendance-management");
  const [params, setParams] = useSearchParams();
  const tabParam = params.get("tab");
  // "punches" (the old Punch details tab) is now part of Attendance.
  const tab = !tabParam || tabParam === "punches" ? "attendance" : tabParam;
  const setTab = (v: string) => setParams((p) => { const n = new URLSearchParams(p); n.set("tab", v); return n; }, { replace: true });
  const queryClient = useQueryClient();

  const { data: attendanceData, isLoading: attendanceLoading } = useQuery({
    queryKey: ["attendance-record"],
    queryFn: getAttendanceRecords,
    staleTime: 60 * 1000,
  });
  // Leave: one page at a time from the server (searched / sorted / Active–Inactive there).
  const [leavePg, setLeavePg] = React.useState<{ page: number; search: string; status: "active" | "inactive" | "all"; sortKey: string | null; sortDir: "asc" | "desc" }>(
    { page: 1, search: "", status: "all", sortKey: null, sortDir: "asc" });
  const { data: leavePage, isLoading: leaveLoading, isFetching: leaveFetching } = useQuery({
    queryKey: ["leave-record", "page", leavePg],
    queryFn: () => getLeavePage(leavePg),
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const leaveData = leavePage?.rows;
  // Overtime: one page at a time from the server.
  const otList = useServerTable<Parameters<typeof mapOvertime>[0]>(["overtime-record"], "/api/overtime-record");
  const overtimeData = otList.rows;
  const overtimeLoading = otList.isLoading;

  const attendanceAll = React.useMemo(() => (Array.isArray(attendanceData) ? attendanceData.map(mapAttendance) : []), [attendanceData]);
  const [attCompany, setAttCompany] = React.useState("");
  const attendanceRows = useCompanyRows(attendanceAll, (r) => r.companyName, attCompany);
  // "employees": date → unique employees; clicking one opens that employee's date-wise records.
  const [attView, setAttView] = React.useState<"employees" | "all">("employees");
  const [attEmp, setAttEmp] = React.useState<{ id: string; name: string } | null>(null);
  const attEmpRows = React.useMemo(
    () => (attEmp ? attendanceAll.filter((r) => String(r.employeeId) === attEmp.id)
      .sort((a, b) => String(b.attendanceDate).localeCompare(String(a.attendanceDate))) : []),
    [attendanceAll, attEmp],
  );
  const leaveRows = Array.isArray(leaveData) ? leaveData.map(mapLeave) : [];
  const overtimeRows = Array.isArray(overtimeData) ? overtimeData.map(mapOvertime) : [];

  const handleAttendanceEvent = async (event: DataChangeEvent) => {
    try {
      if (event.action === "add") {
        await addAttendanceRecord(attendanceToPayload(event.record));
        toast.success("Attendance recorded");
      }
      if (event.action === "update") {
        await updateAttendanceRecord(Number(event.id), attendanceToPayload(event.record));
        toast.success("Attendance updated");
      }
      if (event.action === "delete") {
        const res = await deleteAttendanceRecord(Number(event.id));
        toast.success(res?.message || "Attendance deleted!");
      }
      await queryClient.invalidateQueries({ queryKey: ["attendance-record"] });
    } catch (err: any) {
      toast.error(err.message || "Operation failed");
    }
  };

  const handleLeaveEvent = async (event: DataChangeEvent) => {
    try {
      if (event.action === "add") {
        await addLeaveRecord(leaveToPayload(event.record));
        toast.success("Leave recorded");
      }
      if (event.action === "update") {
        await updateLeaveRecord(Number(event.id), leaveToPayload(event.record));
        toast.success("Leave updated");
      }
      if (event.action === "delete") {
        const res = await deleteLeaveRecord(Number(event.id));
        toast.success(res?.message || "Leave deleted!");
      }
      await queryClient.invalidateQueries({ queryKey: ["leave-record"] });
    } catch (err: any) {
      toast.error(err.message || "Operation failed");
    }
  };

  const handleOvertimeEvent = async (event: DataChangeEvent) => {
    try {
      if (event.action === "add") {
        await addOvertimeRecord(overtimeToPayload(event.record));
        toast.success("Overtime recorded");
      }
      if (event.action === "update") {
        await updateOvertimeRecord(Number(event.id), overtimeToPayload(event.record));
        toast.success("Overtime updated");
      }
      if (event.action === "delete") {
        const res = await deleteOvertimeRecord(Number(event.id));
        toast.success(res?.message || "Overtime deleted!");
      }
      await queryClient.invalidateQueries({ queryKey: ["overtime-record"] });
    } catch (err: any) {
      toast.error(err.message || "Operation failed");
    }
  };

  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Attendance Records"]} />
      <HrPayrollShell title="Attendance Records" subtitle="Daily attendance, leave requests, and overtime hours per employee" icon={CalendarTick}>
        <Tabs value={tab} onValueChange={setTab}>
          {/* The three lists as ruled tab cells: what each holds and how many records it has. */}
          <TabsList className={`!h-auto !bg-transparent !p-0 !rounded-none grid w-full grid-cols-1 sm:grid-cols-3 gap-0 mb-5 bg-card`} style={{ border: HR_RULE }}>
            {([
              ["attendance", "Attendance", "Punches, hours, snaps, movement and day status", ""],
              ["leave", "Leave", "Leave requests and days", leaveRows.length],
              ["overtime", "Overtime", "Extra hours per employee", overtimeRows.length],
            ] as const).map(([v, label, hint, n], i) => (
              <TabsTrigger
                key={v}
                value={v}
                className={`group relative !justify-between !items-end gap-3 !rounded-none !shadow-none bg-card px-4 py-3.5 text-left transition-colors data-[state=active]:!bg-primary/5 ${i ? "sm:border-l sm:border-foreground/20 border-t sm:border-t-0 border-foreground/20" : ""}`}
              >
                <span className="min-w-0">
                  <span className={`block ${HR_LBL} group-data-[state=active]:text-foreground`}>{label}</span>
                  <span className="block text-[0.6875rem] text-muted-foreground truncate mt-1 font-normal normal-case tracking-normal">{hint}</span>
                </span>
                <span className={`${HR_NUM} text-xl font-bold text-foreground leading-none`}>{n}</span>
                <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-transparent group-data-[state=active]:bg-foreground" />
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="attendance">
            {punchRights.canView ? (
              <HrAttendanceManagement embedded statusRows={attendanceRows as unknown as DayStatusRow[]}
                alerts={<><PunchOutRequestsPanel canEdit={rights.canEdit} /><CorrectionRequestsPanel canEdit={rights.canEdit} /><CompOffRequestsPanel canEdit={rights.canEdit} /></>}
                markedByHr={
                  <>
                    <p className="text-xs text-muted-foreground mb-2">Days HR marked or corrected by hand (Absent, Leave, Holiday, Half Day …). Punched days are under "All days".</p>
                    <MasterPage
                      key="marked-by-hr"
                      title="Marked by HR"
                      canCreate={rights.canCreate}
                      canEdit={rights.canEdit}
                      canDelete={rights.canDelete}
                      fields={attendanceFields}
                      columns={attendanceColumns}
                      initialData={attendanceRows.filter((r) => r.source === "Manual")}
                      viewConfig={attendanceView}
                      onDataEvent={handleAttendanceEvent}
                      collapsibleAddForm
                    />
                  </>
                } />
            ) : attendanceLoading ? (
              <HrSkeleton />
            ) : (
              <>
              {!attEmp && <><PunchOutRequestsPanel canEdit={rights.canEdit} /><CorrectionRequestsPanel canEdit={rights.canEdit} /><CompOffRequestsPanel canEdit={rights.canEdit} /></>}
              {!attEmp && (
                <div className="flex flex-wrap items-start gap-3 mb-3">
                  <div className="flex-1 min-w-0"><CompanyFilter rows={attendanceAll} get={(r) => r.companyName} value={attCompany} onChange={setAttCompany} /></div>
                  <div className="flex" style={{ border: HR_RULE }}>
                    {([["employees", "By employee"], ["all", "All records"]] as const).map(([v, l]) => (
                      <button key={v} type="button" onClick={() => setAttView(v)}
                        className={`h-9 px-3 text-xs font-semibold ${attView === v ? "bg-foreground text-background" : "bg-card"}`}>{l}</button>
                    ))}
                  </div>
                </div>
              )}
              {attEmp ? (
                <>
                  <div className="flex items-center gap-3 mb-3">
                    <button type="button" onClick={() => setAttEmp(null)} className="h-9 px-3 text-xs font-semibold inline-flex items-center gap-1.5 bg-card" style={{ border: HR_RULE }}>
                      <ArrowLeft size={14} /> Back to employees
                    </button>
                    <span className="text-sm"><b>{attEmp.name}</b> · {attEmpRows.length} day{attEmpRows.length === 1 ? "" : "s"} of attendance</span>
                  </div>
                  <MasterPage
                    key={`emp-${attEmp.id}`}
                    title={`Attendance · ${attEmp.name}`}
                    canCreate={rights.canCreate}
                    canEdit={rights.canEdit}
                    canDelete={rights.canDelete}
                    fields={attendanceFields}
                    columns={attendanceColumns}
                    initialData={attEmpRows}
                    viewConfig={attendanceView}
                    onDataEvent={handleAttendanceEvent}
                    collapsibleAddForm
                  />
                </>
              ) : attView === "employees" ? (
                <AttendanceByEmployee rows={attendanceRows} onOpen={(id, name) => setAttEmp({ id, name })} />
              ) : (
              <MasterPage
                title="Attendance"
                canCreate={rights.canCreate}
                canEdit={rights.canEdit}
                canDelete={rights.canDelete}
                fields={attendanceFields}
                columns={attendanceColumns}
                initialData={attendanceRows}
                viewConfig={attendanceView}
                onDataEvent={handleAttendanceEvent}
                collapsibleAddForm
              />
              )}
              </>
            )}
          </TabsContent>

          <TabsContent value="leave">
            {leaveLoading ? (
              <HrSkeleton />
            ) : (
              <>
              <LeaveRulesBar canEdit={rights.canEdit} />
              <MasterPage
                title="Leave"
                canCreate={rights.canCreate}
                canEdit={rights.canEdit}
                canDelete={rights.canDelete}
                fields={leaveFields}
                columns={leaveColumns}
                columnRenderers={leaveRenderers}
                rowClassName={(row) => (Number(row.overLimitDays) > 0 ? "bg-orange-500/10" : undefined)}
                initialData={leaveRows}
                onDataEvent={handleLeaveEvent}
                server={leavePage ? {
                  total: leavePage.total, page: leavePage.page, pageSize: leavePage.pageSize, counts: leavePage.counts,
                  search: leavePg.search, status: leavePg.status, sortKey: leavePg.sortKey, sortDir: leavePg.sortDir, loading: leaveFetching,
                  onChange: (c) => setLeavePg((p) => ({ ...p, ...c, page: c.page ?? (("search" in c || "status" in c || "sortKey" in c || "sortDir" in c) ? 1 : p.page) })),
                } : undefined}
                collapsibleAddForm
              />
              </>
            )}
          </TabsContent>


          <TabsContent value="overtime">
            {overtimeLoading ? (
              <HrSkeleton />
            ) : (
              <MasterPage
                title="Overtime"
                canCreate={rights.canCreate}
                canEdit={rights.canEdit}
                canDelete={rights.canDelete}
                fields={overtimeFields}
                columns={overtimeColumns}
                initialData={overtimeRows}
                server={otList.server}
                onDataEvent={handleOvertimeEvent}
                collapsibleAddForm
              />
            )}
          </TabsContent>
        </Tabs>
      </HrPayrollShell>
    </>
  );
};

export default AttendanceLeaveOvertime;
