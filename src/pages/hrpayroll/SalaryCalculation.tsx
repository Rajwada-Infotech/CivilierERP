import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Calculator } from "iconsax-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrAvatar, HrEmpty, HrStepHead, hrCard, HR_FIELD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { SalaryDueView, showDay, showMonth } from "@/components/hrpayroll/SalaryDueView";
import { KEY_INK, KEY_LINE } from "@/components/sheet/sheetParts";
import { CalendarX2 } from "lucide-react";
import { getEmployees, getSalaryDue, getSalaryDueStart } from "@/api/employeeMasterApi";
import { fmtRupees as inr } from "@/lib/format";
import { DateInput } from "@/components/ui/date-input";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";

// Sheet fields and labels (docs/DESIGN.md): square h-9 fields, small-capital labels.
const inputBase = HR_FIELD;
const labelBase = `block ${HR_LBL} mb-1.5`;

const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

// What an employee has earned since the last paid salary: from the day after it, up to the chosen date. Worked out month
// by month with the same steps as Payroll Run (backend/services/salaryDue.js); nothing is saved.
const SalaryCalculation: React.FC = () => {
  const { data: employeeData, isLoading: employeesLoading } = useQuery({
    queryKey: ["employee-master"],
    queryFn: getEmployees,
    staleTime: 60 * 1000,
  });
  const employees = Array.isArray(employeeData) ? employeeData : [];

  const [employeeId, setEmployeeId] = useState("");
  const [to, setTo] = useState(today);
  const [chosenFrom, setChosenFrom] = useState(""); // only for someone never paid through payroll
  const [on, setOn] = useState(false); // Calculate was pressed: from then on the result follows the employee and dates
  const [attendance, setAttendance] = useState(false);

  const start = useQuery({ queryKey: ["salary-due-start", employeeId], queryFn: () => getSalaryDueStart(Number(employeeId)), enabled: !!employeeId, staleTime: 0 });
  const paid = start.data?.lastPaid ?? null;
  const monthStart = to ? `${to.slice(0, 7)}-01` : "";
  const joined = start.data?.joined ?? "";
  const from = !start.data ? "" : start.data.from ?? (chosenFrom || (joined > monthStart ? joined : monthStart));
  const days = from && to && from <= to ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1 : 0;

  const ask = [employeeId, to, from];
  const due = useQuery({ queryKey: ["salary-due", ...ask], queryFn: () => getSalaryDue(Number(employeeId), to, from), enabled: on && !!employeeId && days > 0, retry: false, staleTime: 0, gcTime: 0 });
  const calculate = (withAttendance: boolean) => { setAttendance(withAttendance); if (on) void due.refetch(); else setOn(true); };
  const selectedEmployee = employees.find((e) => String(e.EmployeeId) === employeeId);

  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Salary Calculation"]} />
      <HrPayrollShell title="Salary Calculation" subtitle="What an employee has earned since their last paid salary, up to the date you choose" icon={Calculator}>
        <div className="space-y-5">
          <div className={`${hrCard} p-5`}>
            <HrStepHead n={1} title="Who and when" hint="Pick an employee. The period starts the day after their last paid salary" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_12rem_12rem] items-start">
              <div className="min-w-0 sm:col-span-2 xl:col-span-1">
                <label className={labelBase}>Employee</label>
                <SearchableNativeSelect value={employeeId} onChange={(e) => { setEmployeeId(e.target.value); setChosenFrom(""); }} className={inputBase} disabled={employeesLoading} searchPlaceholder="Search name or code…">
                  <option value="">Select...</option>
                  {employees.map((e) => (
                    <option key={e.EmployeeId} value={String(e.EmployeeId)}>
                      {e.EmployeeName} ({e.EmployeeCode})
                    </option>
                  ))}
                </SearchableNativeSelect>
              </div>
              <div>
                <label className={labelBase}>From</label>
                {start.data && !paid ? <DateInput value={from} onChange={(e) => setChosenFrom(e.target.value)} className={inputBase} />
                  : <div className={`${inputBase} flex items-center bg-foreground/5 text-muted-foreground ${HR_NUM}`}>{from ? from.split("-").reverse().join("/") : start.isFetching ? "Checking…" : "Day after last paid"}</div>}
              </div>
              <div>
                <label className={labelBase}>To (as of date)</label>
                <DateInput value={to} onChange={(e) => setTo(e.target.value)} className={inputBase} />
              </div>
            </div>
            {start.isError && <p className="mt-3 text-sm text-destructive">{(start.error as Error).message}</p>}
            {start.data && (
              <p className="mt-3 text-sm">
                {paid ? <>Last paid salary: <b>{showMonth(paid.year, paid.month)}</b>, up to {showDay(paid.upTo)}.{paid.due != null && paid.due > 0.5 && <span className="text-destructive"> {inr(paid.due)} of it is still to be paid.</span>}</>
                  : <>No salary is locked in Payroll Run for this employee yet, so check the <b>From</b> date.</>}
                {" "}{days > 0 ? <>Calculating <b>{showDay(from)} to {showDay(to)}</b> ({days} day{days === 1 ? "" : "s"}).</> : to && <span className="text-destructive">Choose a date after {showDay(paid?.upTo ?? from)}.</span>}
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-3">
              <button onClick={() => calculate(false)} disabled={!days || due.isFetching} className={`${KEY_INK} h-9 px-4`}>
                <Calculator size={13} /> {due.isFetching && !attendance ? "Calculating…" : "Calculate"}
              </button>
              <button onClick={() => calculate(true)} disabled={!days || due.isFetching} className={`${KEY_LINE} h-9 px-4 whitespace-nowrap`} title="Calculate with absences, unpaid leave and late days deducted">
                <CalendarX2 size={13} /> {due.isFetching && attendance ? "Calculating…" : "Attendance deduction"}
              </button>
            </div>

            {selectedEmployee && (
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto_auto] bg-card" style={{ border: HR_RULE }}>
                <div className="flex items-center gap-3 px-3.5 py-3 min-w-0">
                  <HrAvatar name={selectedEmployee.EmployeeName} size={34} />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground truncate">{selectedEmployee.EmployeeName}</p>
                    <p className={`text-[0.6875rem] text-muted-foreground ${HR_NUM}`}>{selectedEmployee.EmployeeCode}</p>
                  </div>
                </div>
                <div className="px-3.5 py-3 border-t sm:border-t-0 sm:border-l border-foreground/20">
                  <p className={HR_LBL}>CTC</p>
                  <p className={`${HR_NUM} text-sm font-bold mt-1 ${selectedEmployee.CTCAmount == null ? "text-destructive" : "text-foreground"}`}>
                    {selectedEmployee.CTCAmount != null ? `₹${Number(selectedEmployee.CTCAmount).toLocaleString("en-IN")}` : "Not set"}
                    {selectedEmployee.CTCAmount != null && <span className="font-normal text-muted-foreground"> / {selectedEmployee.CTCFrequency}</span>}
                  </p>
                </div>
                <div className="px-3.5 py-3 border-t sm:border-t-0 sm:border-l border-foreground/20">
                  <p className={HR_LBL}>Structure</p>
                  <p className={`${HR_NUM} text-sm font-bold mt-1 ${selectedEmployee.SalaryStructureCode ? "text-foreground" : "text-destructive"}`}>
                    {selectedEmployee.SalaryStructureCode || "Not assigned"}
                  </p>
                </div>
              </div>
            )}
          </div>

          {due.isError && (
            <div role="alert" className="border border-destructive bg-destructive/5 p-4">
              <p className="text-sm text-destructive">{(due.error as Error).message}</p>
            </div>
          )}

          {!due.data && !due.isError && (
            <div className={hrCard}>
              <HrEmpty icon={Calculator} title={due.isFetching ? "Calculating…" : !employeeId ? "Pick an employee to see their salary" : !days ? "Choose a later date" : "Press Calculate to see the salary"} text="Every month in the period is worked out the same way Payroll Run does it." />
            </div>
          )}

          {due.data && !due.isError && <SalaryDueView key={ask.join("|")} data={due.data} attendance={attendance} />}
        </div>
      </HrPayrollShell>
    </>
  );
};

export default SalaryCalculation;
