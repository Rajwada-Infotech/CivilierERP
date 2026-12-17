// One attendance day as a full page (instead of a pop-up): figures, the day timeline, punch photos, movement,
// location points and the HR correction form. Opened from Attendance Records.
import React from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { CalendarTick } from "iconsax-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrError } from "@/components/hrpayroll/HrUi";
import { getHrRecord } from "@/api/employeeAttendanceApi";
import { fmtDateIst } from "@/lib/attendanceFormat";
import { RecordDetail } from "./HrAttendanceManagement";

export default function AttendanceDayPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const rights = usePageRights("hr-attendance-management");
  const n = Number(id);
  const { data } = useQuery({ queryKey: ["hr-attendance-record", n], queryFn: () => getHrRecord(n), enabled: Number.isInteger(n) && n > 0 });
  const rec = data?.record;
  const title = rec ? `${rec.employeeName} · ${fmtDateIst(rec.attendanceDate)}` : "Attendance day";
  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Attendance", "Attendance Records", title]} />
      <HrPayrollShell title={title} subtitle={rec ? `${rec.employeeCode}${rec.department ? ` · ${rec.department}` : ""}${rec.companyName ? ` · ${rec.companyName}` : ""}` : undefined} icon={CalendarTick}>
        <button type="button" onClick={() => (window.history.length > 1 ? nav(-1) : nav("/hr-payroll/attendance-leave-overtime"))}
          className="mb-4 h-9 px-3 text-xs font-semibold border border-foreground inline-flex items-center gap-1.5"><ArrowLeft size={14} /> Back to Attendance Records</button>
        {!rights.canView ? <HrError text="You don't have access to attendance punch details." />
          : !(Number.isInteger(n) && n > 0) ? <HrError text="This attendance day was not found." />
          : <div className="max-w-5xl"><RecordDetail id={n} canEdit={rights.canEdit} /></div>}
      </HrPayrollShell>
    </>
  );
}
