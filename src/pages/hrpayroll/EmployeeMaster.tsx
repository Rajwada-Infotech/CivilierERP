import { getShifts } from "@/api/shiftMasterApi";
import React, { useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Profile2User, Camera } from "iconsax-react";
import { Eye, FileText, MapPin, X } from "lucide-react";
import { EmployeeLiveLocationDialog } from "./EmployeeLiveLocation";
import { useAuth } from "@/contexts/AuthContext";
import { isSuperAdminRole } from "@/contexts/auth.utils";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrAvatar, HrError, HrSkeleton, HrStatStrip, HR_FIELD, HR_HEAD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE, KEY_RED, TONE } from "@/components/sheet/sheetParts";
import { SheetMark } from "@/components/sheet/Sheet";
import { MasterPage, type FieldDef, type ColumnDef, type DataChangeEvent, type RecordWithId } from "@/components/MasterPage";
import { EmployeeDocumentsModal } from "@/components/hrpayroll/EmployeeDocumentsModal";
import {
  getEmployees,
  getEmployeesPage,
  getEmployeeOptions,
  addEmployee,
  updateEmployee,
  deleteEmployee,
  getEmployeeCompanyOptions,
  getNextEmployeeCode,
  getEmployeeSalaryBreakup,
  type EmployeeRow,
  type EmployeePayload,
  type SalaryBreakupResult,
} from "@/api/employeeMasterApi";
import { managerOptions } from "@/lib/managerOptions";
import { getCostCenterOptions } from "@/api/costCenterApi";
import { getUnlinkedEmployeeCandidates, type UnlinkedEmployeeCandidate } from "@/api/offerLetterApi";
import { getSalaryStructureFamilies } from "@/api/salaryStructureApi";
import { getDepartmentOptions } from "@/api/departmentMasterApi";
import { WorkLocationTags } from "./WorkLocationTags";
import { openEmployeePortalView } from "@/api/employeePortalApi";
import { getDesignations } from "@/api/designationMasterApi";
import { Wallet3 } from "iconsax-react";
import { BodyPortal } from "@/components/ui/body-portal";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { CompanyFilter, companyOf } from "@/components/hrpayroll/CompanyFilter";

// Employment types offered on the form (stored as plain text, up to 30 characters).
const EMPLOYMENT_TYPES = ["Permanent", "Probation", "Part-time", "Contract", "Fixed-term", "Temporary", "Daily Wage", "Consultant", "Retainer", "Trainee", "Apprentice", "Intern"];
const GENDERS = ["Male", "Female", "Other"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Week-off days: toggle one or more weekdays (stored as 0 = Sunday … 6 = Saturday). */
function WeekOffPicker({ value, onChange, single }: { value: string[]; onChange: (v: string[]) => void; single?: boolean }) {
  const on = new Set(single ? value.slice(0, 1) : value);
  const toggle = (i: string) => {
    if (single) { onChange(on.has(i) ? [] : [i]); return; }
    const next = new Set(on);
    if (next.has(i)) next.delete(i); else next.add(i);
    onChange([...next].sort());
  };
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Week off days">
      {WEEKDAYS.map((d, i) => {
        const k = String(i), active = on.has(k);
        return (
          <button key={d} type="button" onClick={() => toggle(k)} aria-pressed={active}
            className={`px-2.5 py-1.5 text-xs font-semibold border transition-colors ${active ? "bg-foreground text-background border-foreground" : "border-foreground/30 hover:bg-muted hover:text-foreground"}`}>
            {d}
          </button>
        );
      })}
      {!value.length && <span className="text-xs text-muted-foreground self-center">{single ? "No default day" : "No week off"}</span>}
    </div>
  );
}

const mapRow = (r: EmployeeRow): RecordWithId => ({
  _id: String(r.EmployeeId),
  employeeCode: r.EmployeeCode,
  employeeName: r.EmployeeName,
  photoBase64: r.PhotoBase64 || "",
  dateOfBirth: r.DateOfBirth ? r.DateOfBirth.slice(0, 10) : "",
  gender: r.Gender || "",
  mobile: r.Mobile || "",
  email: r.Email || "",
  address: r.Address || "",
  emergencyContactName: r.EmergencyContactName || "",
  emergencyContactPhone: r.EmergencyContactPhone || "",
  joiningDate: r.JoiningDate ? r.JoiningDate.slice(0, 10) : "",
  probation: r.OnProbation && r.ProbationUntil ? r.ProbationUntil : "",
  confirmationDate: r.ConfirmationDate ? r.ConfirmationDate.slice(0, 10) : "",
  companyId: r.CompanyId ? String(r.CompanyId) : "",
  companyName: r.CompanyName || "-",
  department: r.Department || "",
  designation: r.Designation || "",
  branchLocation: r.BranchLocation || "",
  workLocationIds: r.WorkLocationIds ? r.WorkLocationIds.split(",") : [],
  workLocationNames: r.WorkLocationNames || "-",
  visitLocationIds: r.VisitLocationIds ? r.VisitLocationIds.split(",") : [],
  visitLocationNames: r.VisitLocationNames || "-",
  reportingManagerId: r.ReportingManagerId ? String(r.ReportingManagerId) : "",
  reportingManagerName: r.ReportingManagerName || "-",
  employmentType: r.EmploymentType || "",
  flexibleWeekOff: !!r.FlexibleWeekOff,
  punchOutAtVisit: !!r.PunchOutAtVisit,
  shiftId: r.ShiftId != null ? String(r.ShiftId) : "",
  weekOffDays: r.WeekOffDays === "-" ? [] : r.WeekOffDays ? r.WeekOffDays.split(",") : ["0"],
  weekOffText: r.FlexibleWeekOff ? "Flexible" : (r.WeekOffDays === "-" ? [] : r.WeekOffDays ? r.WeekOffDays.split(",") : ["0"]).map((n) => WEEKDAYS[Number(n)]).filter(Boolean).join(", ") || "None",
  gradeLevel: r.GradeLevel || "",
  costCenterId: r.CostCenterId ? String(r.CostCenterId) : "",
  costCenterName: r.CostCenterName || "-",
  candidateId: r.CandidateId ? String(r.CandidateId) : "",
  candidateCode: r.CandidateCode || "",
  candidateName: r.CandidateName || "",
  bankName: r.BankName || "",
  bankAccountNumber: r.BankAccountNumber || "",
  bankIFSC: r.BankIFSC || "",
  pan: r.PAN || "",
  aadhaar: r.Aadhaar || "",
  uan: r.UAN || "",
  esicNumber: r.ESICNumber || "",
  pfNumber: r.PFNumber || "",
  nomineeName: r.NomineeName || "",
  nomineeRelationship: r.NomineeRelationship || "",
  nomineeContact: r.NomineeContact || "",
  ctcAmount: r.CTCAmount == null ? "" : String(r.CTCAmount),
  ctcFrequency: r.CTCFrequency || "",
  salaryStructureCode: r.SalaryStructureCode || "",
  isActive: r.IsActive,
  documentCount: r.DocumentCount || 0,
  faceStatus: r.FaceStatus || "",
});

const toPayload = (form: Record<string, unknown>): EmployeePayload => ({
  EmployeeCode: String(form.employeeCode || "").trim(),
  EmployeeName: String(form.employeeName || "").trim(),
  PhotoBase64: (form.photoBase64 as string) || null,
  DateOfBirth: (form.dateOfBirth as string) || null,
  Gender: (form.gender as string) || null,
  Mobile: (form.mobile as string) || null,
  Email: (form.email as string) || null,
  Address: (form.address as string) || null,
  EmergencyContactName: (form.emergencyContactName as string) || null,
  EmergencyContactPhone: (form.emergencyContactPhone as string) || null,
  JoiningDate: (form.joiningDate as string) || null,
  ConfirmationDate: (form.confirmationDate as string) || null,
  CompanyId: form.companyId ? Number(form.companyId) : null,
  Department: (form.department as string) || null,
  Designation: (form.designation as string) || null,
  BranchLocation: (form.branchLocation as string) || null,
  WorkLocationIds: Array.isArray(form.workLocationIds) ? (form.workLocationIds as string[]).map(Number) : [],
  VisitLocationIds: Array.isArray(form.visitLocationIds) ? (form.visitLocationIds as string[]).map(Number) : [],
  ReportingManagerId: form.reportingManagerId ? Number(form.reportingManagerId) : null,
  EmploymentType: (form.employmentType as string) || null,
  FlexibleWeekOff: !!form.flexibleWeekOff,
  PunchOutAtVisit: !!form.punchOutAtVisit,
  ShiftId: form.shiftId ? Number(form.shiftId) : null,
  WeekOffDays: Array.isArray(form.weekOffDays) ? (form.weekOffDays as string[]).map(Number) : [0],
  GradeLevel: (form.gradeLevel as string) || null,
  CostCenterId: form.costCenterId ? Number(form.costCenterId) : null,
  CandidateId: form.candidateId ? Number(form.candidateId) : null,
  BankName: (form.bankName as string) || null,
  BankAccountNumber: (form.bankAccountNumber as string) || null,
  BankIFSC: (form.bankIFSC as string) || null,
  PAN: (form.pan as string) || null,
  Aadhaar: (form.aadhaar as string) || null,
  UAN: (form.uan as string) || null,
  ESICNumber: (form.esicNumber as string) || null,
  PFNumber: (form.pfNumber as string) || null,
  NomineeName: (form.nomineeName as string) || null,
  NomineeRelationship: (form.nomineeRelationship as string) || null,
  NomineeContact: (form.nomineeContact as string) || null,
  CTCAmount: form.ctcAmount ? Number(form.ctcAmount) : null,
  CTCFrequency: (form.ctcFrequency as "Annual" | "Monthly") || null,
  SalaryStructureCode: (form.salaryStructureCode as string) || null,
  IsActive: form.isActive !== false,
});

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Small self-contained photo upload field for the "custom" FieldDef slot --
// stores a data URI directly on the employee record (small profile photos
// only; large attachments belong in the Documents sub-resource instead).
const PhotoField: React.FC<{
  value: unknown;
  onChange: (v: unknown) => void;
}> = ({ value, onChange }) => {
  const photo = (value as string) || "";
  const inputId = "employee-photo-input";
  return (
    <div className="flex items-center gap-3">
      <div className="w-16 h-16 border border-foreground/40 bg-foreground/5 flex items-center justify-center overflow-hidden shrink-0">
        {photo ? (
          <img src={photo} alt="Employee" className="w-full h-full object-cover" />
        ) : (
          <Camera size={20} className="text-muted-foreground" variant="Linear" />
        )}
      </div>
      <div className="flex items-center gap-2">
        <label
          htmlFor={inputId}
          className={`${KEY_LINE} h-9 px-3 cursor-pointer`}
        >
          <Camera size={13} /> {photo ? "Change Photo" : "Upload Photo"}
        </label>
        {photo && (
          <button
            type="button"
            onClick={() => onChange("")}
            className={`${KEY_RED} h-9 px-3`}
          >
            Remove
          </button>
        )}
      </div>
      <input
        id={inputId}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          if (file.size > 2 * 1024 * 1024) {
            toast.warning("Choose a photo under 2 MB.");
            return;
          }
          const dataUri = await fileToBase64(file);
          onChange(dataUri);
          e.target.value = "";
        }}
      />
    </div>
  );
};

// Spec 6's "Employee Salary Details" -- read-only calculated breakup for
// one employee, using their own CTC + assigned Salary Structure. Same
// modal pattern as EmployeeDocumentsModal.
const SalaryBreakupModal: React.FC<{
  employeeId: number;
  employeeName: string;
  onClose: () => void;
}> = ({ employeeId, employeeName, onClose }) => {
  const { data, isLoading, error } = useQuery({
    queryKey: ["employee-salary-breakup", employeeId],
    queryFn: () => getEmployeeSalaryBreakup(employeeId),
  });
  const result = data as SalaryBreakupResult | undefined;

  return (
    <BodyPortal><div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-card w-full max-w-2xl max-h-[85vh] overflow-y-auto" style={{ border: HR_RULE }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3.5" style={{ borderBottom: HR_RULE }}>
          <div>
            <h3 className={HR_HEAD}>Salary details</h3>
            <p className="text-[0.6875rem] text-muted-foreground mt-0.5">{employeeName}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"><X size={14} /></button>
        </div>
        <div className="p-5">
          {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
          {error && <p className="text-sm text-destructive">{(error as Error).message || "Couldn't load the salary breakup."}</p>}
          {result && !result.valid && (
            <div className="space-y-1">
              {result.errors.map((e, i) => (
                <p key={i} className="text-sm text-destructive">{e.message}</p>
              ))}
            </div>
          )}
          {result && result.valid && result.totals && (
            <div className="space-y-3">
              <p className="text-[0.6875rem] text-muted-foreground">
                Structure: {result.SalaryStructureName} (v{result.SalaryStructureVersion})
              </p>
              <div className="overflow-hidden" style={{ border: HR_RULE }}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className={HR_LBL} style={{ borderBottom: HR_RULE }}>
                      <th className="text-left px-3 py-2">Salary Head</th>
                      <th className="text-left px-3 py-2">Type</th>
                      <th className="text-left px-3 py-2">Calculation</th>
                      <th className="text-right px-3 py-2">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-foreground/15">
                    {result.lines.map((l) => (
                      <tr key={l.DeductionAdditionId}>
                        <td className="px-3 py-2 font-medium">{l.HeadName}</td>
                        <td className="px-3 py-2 text-muted-foreground">{l.HeadType}</td>
                        <td className="px-3 py-2 text-muted-foreground">{l.Calculation}</td>
                        <td className="px-3 py-2 text-right font-heading tabular-nums">₹{l.Amount.toLocaleString("en-IN")}</td>
                      </tr>
                    ))}
                    <tr className="font-semibold" style={{ borderTop: HR_RULE }}>
                      <td className="px-3 py-2" colSpan={3}>Gross Salary</td>
                      <td className="px-3 py-2 text-right font-heading tabular-nums">₹{result.totals.GrossSalary.toLocaleString("en-IN")}</td>
                    </tr>
                    <tr className="font-semibold">
                      <td className="px-3 py-2" colSpan={3}>Total Employee Deduction</td>
                      <td className="px-3 py-2 text-right font-heading tabular-nums">₹{result.totals.TotalEmployeeDeduction.toLocaleString("en-IN")}</td>
                    </tr>
                    <tr className="font-semibold">
                      <td className="px-3 py-2" colSpan={3}>Net Salary</td>
                      <td className="px-3 py-2 text-right font-heading tabular-nums">₹{result.totals.NetSalary.toLocaleString("en-IN")}</td>
                    </tr>
                    <tr className="font-semibold">
                      <td className="px-3 py-2" colSpan={3}>Employer Contribution</td>
                      <td className="px-3 py-2 text-right font-heading tabular-nums">₹{result.totals.TotalEmployerContribution.toLocaleString("en-IN")}</td>
                    </tr>
                    <tr className="bg-primary/5 font-bold" style={{ borderTop: HR_RULE }}>
                      <td className="px-3 py-2" colSpan={3}>Total CTC</td>
                      <td className="px-3 py-2 text-right font-heading tabular-nums">₹{result.totals.TotalCTC.toLocaleString("en-IN")}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div></BodyPortal>
  );
};

/** Employee ID: read-only. New employee → preview of the next ID for the chosen company; existing → its ID. */
const EmployeeCodeField: React.FC<{ existing: string | null; companyId: string }> = ({ existing, companyId }) => {
  const { data, isFetching } = useQuery({
    queryKey: ["employee-next-code", companyId],
    queryFn: () => getNextEmployeeCode(companyId),
    enabled: existing === null && !!companyId,
    staleTime: 0,
  });
  const box = "w-full h-9 px-2.5 flex items-center border border-foreground/20 bg-foreground/5 text-sm";
  if (existing !== null) return <div className={`${box} ${HR_NUM}`}>{existing || "—"}</div>;
  if (!companyId) return <div className={`${box} text-muted-foreground`}>Auto — choose the company first</div>;
  return (
    <div className={box}>
      <span className={HR_NUM}>{isFetching ? "…" : data?.code ?? "—"}</span>
      <span className="ml-2 text-[0.6875rem] text-muted-foreground">auto · confirmed on save</span>
    </div>
  );
};

export default function EmployeeMaster() {
  const rights = usePageRights("employee-master");
  const portalRights = usePageRights("employee-portal-access");
  const { currentUser } = useAuth();
  const isSuperAdmin = isSuperAdminRole(currentUser?.role);
  const [liveLoc, setLiveLoc] = useState<{ id: number; name: string } | null>(null);
  const queryClient = useQueryClient();
  const [docsFor, setDocsFor] = useState<{ id: number; name: string } | null>(null);
  const [breakupFor, setBreakupFor] = useState<{ id: number; name: string } | null>(null);

  // One page at a time from the server (search / company / Active–Inactive / sort there).
  const [pg, setPg] = useState<{ page: number; search: string; status: "active" | "inactive" | "all"; sortKey: string | null; sortDir: "asc" | "desc" }>(
    { page: 1, search: "", status: "all", sortKey: null, sortDir: "asc" });
  const [company, setCompany] = useState("");
  const { data: empPage, isLoading, error, isFetching } = useQuery({
    queryKey: ["employee-master", "page", pg, company],
    queryFn: () => getEmployeesPage(pg, company),
    placeholderData: keepPreviousData,
  });
  const data = empPage?.rows;

  // Department and Designation come from their masters (Department Master / Designation Master).
  const { data: departmentData } = useQuery({ queryKey: ["department-master-options"], queryFn: getDepartmentOptions, staleTime: 5 * 60 * 1000 });
  const { data: designationData } = useQuery({ queryKey: ["designation-master"], queryFn: getDesignations, staleTime: 5 * 60 * 1000 });
  const departmentNames = (Array.isArray(departmentData) ? departmentData : []).filter((d) => d.IsActive !== false).map((d) => d.DepartmentName);
  const designationList = (Array.isArray(designationData) ? designationData : []).filter((d) => d.IsActive !== false);

  // "Reporting To" offers every active employee; the table itself only holds the page being looked at.
  const { data: managerData } = useQuery({ queryKey: ["employee-master", "manager-options"], queryFn: getEmployeeOptions, staleTime: 60 * 1000 });

  const { data: unlinkedData } = useQuery({
    queryKey: ["offer-letter-unlinked-employees"],
    queryFn: getUnlinkedEmployeeCandidates,
    staleTime: 30 * 1000,
  });

  // Mapped once per fetch (a fresh [] each render made the whole list re-map and re-render every time).
  const allMapped: RecordWithId[] = React.useMemo(() => (Array.isArray(data) ? (data as EmployeeRow[]) : []).map(mapRow), [data]);
  const mappedData = allMapped;
  const unlinkedCandidates: UnlinkedEmployeeCandidate[] = Array.isArray(unlinkedData) ? unlinkedData : [];

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["employee-master"] });
    queryClient.invalidateQueries({ queryKey: ["offer-letter-unlinked-employees"] });
  };

  // Selecting a candidate in the (new-record-only) Candidate dropdown
  // auto-fills the rest of the form from their Offer Letter & Joining
  // record, via MasterPage's externalFormPatch mechanism (applied in its
  // own effect -- safe from the render-order races that come with driving
  // several field updates off onFormChange's nested setState). Cleared
  // right after so a later Edit on an unrelated row never gets it merged
  // in via handleEdit's unconditional externalFormPatch spread.
  const [pickedCandidateId, setPickedCandidateId] = useState("");
  const pickedCandidate = unlinkedCandidates.find((c) => String(c.CandidateId) === pickedCandidateId);
  const candidatePatch = pickedCandidate
    ? {
        candidateId: pickedCandidateId,
        employeeName: pickedCandidate.CandidateName || "",
        mobile: pickedCandidate.Contact || "",
        email: pickedCandidate.Email || "",
        address: pickedCandidate.CandidateAddress || "",
        companyId: pickedCandidate.CompanyId ? String(pickedCandidate.CompanyId) : "",
        department: pickedCandidate.DepartmentName || "",
        designation: pickedCandidate.DesignationName || "",
        joiningDate: pickedCandidate.ActualDateOfJoining ? pickedCandidate.ActualDateOfJoining.slice(0, 10) : "",
        candidateCode: pickedCandidate.CandidateCode || "",
        candidateName: pickedCandidate.CandidateName || "",
      }
    : null;
  const handlePickCandidate = (candidateId: string) => {
    setPickedCandidateId(candidateId);
    if (candidateId) setTimeout(() => setPickedCandidateId(""), 0);
  };

  const handleDataEvent = async (event: DataChangeEvent) => {
    if (event.action === "add") {
      // A failed save must REACH the page (rethrow): MasterPage only adds the row to its list and says "saved" when
      // this handler doesn't throw — swallowing the error here showed an employee that was never stored.
      try {
        const saved = await addEmployee(toPayload(event.record));
        toast.success(saved?.code ? `Employee added — ID ${saved.code}` : "Employee added");
      } catch (err: any) {
        throw new Error(err?.message || "Couldn't save the employee. Please try again.");
      }
      await refresh();
    }
    if (event.action === "update") {
      try {
        await updateEmployee(Number(event.id), toPayload(event.record));
      } catch (err: any) {
        throw new Error(err?.message || "Couldn't update the employee. Please try again.");
      }
      toast.success("Employee updated");
      await refresh();
    }
    if (event.action === "delete") {
      let res: { message?: string } | undefined;
      try {
        res = await deleteEmployee(Number(event.id));
      } catch (err: any) {
        throw new Error(err?.message || "Couldn't delete the employee. Please try again.");
      }
      toast.success(res?.message || "Employee removed");
      await refresh();
    }
  };

  const fields: FieldDef[] = [
    { name: "sec-basic", label: "Basic Information", type: "section" },
    {
      name: "candidateId",
      label: "Candidate",
      type: "custom",
      fullWidth: true,
      render: (p) => {
        const isExistingRecord = !!p.formData._id;
        if (isExistingRecord) {
          return p.formData.candidateId ? (
            <div className="w-full min-h-9 px-2.5 py-2 border border-foreground/20 bg-foreground/5 text-sm text-foreground">
              <span className={HR_NUM}>{(p.formData.candidateCode as string) || "-"}</span> {(p.formData.candidateName as string) ? `— ${p.formData.candidateName}` : ""}
              <span className="ml-2 text-[0.6875rem] text-muted-foreground">(auto-linked from Offer Letter &amp; Joining)</span>
            </div>
          ) : (
            <div className="w-full h-9 px-2.5 flex items-center border border-foreground/20 bg-foreground/5 text-sm text-muted-foreground">
              Not linked to a candidate — created directly in Employees
            </div>
          );
        }
        return (
          <div>
            <SearchableNativeSelect
              value={(p.value as string) || ""}
              onChange={(e) => {
                p.onChange(e.target.value);
                handlePickCandidate(e.target.value);
              }}
              className={HR_FIELD}
            >
              <option value="">— Not linked (fill in manually) —</option>
              {unlinkedCandidates.map((c) => (
                <option key={c.CandidateId} value={String(c.CandidateId)}>
                  {c.CandidateCode} — {c.CandidateName}
                </option>
              ))}
            </SearchableNativeSelect>
            <p className="text-[0.6875rem] text-muted-foreground mt-1">
              Only candidates with a confirmed Offer Letter &amp; Joining who aren't already an employee are listed. Picking one fills in the fields below.
            </p>
          </div>
        );
      },
    },
    // Rows of three on desktop: identity → contact → personal → photo/address.
    // Auto: company prefix + next number (Delta Realtech → DELREA001). Assigned by the server on save; never typed.
    {
      name: "employeeCode", label: "Employee ID / Employee Code", type: "custom",
      render: (p) => <EmployeeCodeField existing={p.formData._id ? String(p.formData.employeeCode ?? "") : null} companyId={String(p.formData.companyId ?? "")} />,
    },
    { name: "employeeName", label: "Employee Name", type: "text", nameCase: "person", required: true },
    // MasterPage calls asyncOptions once, when the form first mounts — so it fetches (via the shared query cache)
    // instead of returning companyOptions, which is still empty if the query hadn't finished yet.
    {
      name: "companyId", label: "Company", type: "select", required: true,
      asyncOptions: async () =>
        (await queryClient.fetchQuery({ queryKey: ["employee-company-options"], queryFn: getEmployeeCompanyOptions, staleTime: 5 * 60 * 1000 }))
          .map((c) => ({ value: String(c.id), label: c.label })),
    },
    { name: "mobile", label: "Mobile", type: "text" },
    { name: "email", label: "Email", type: "text" },
    { name: "dateOfBirth", label: "Date of Birth", type: "date" },
    { name: "gender", label: "Gender", type: "select", options: GENDERS },
    { name: "emergencyContactName", label: "Emergency Contact Name", type: "text", nameCase: "person" },
    { name: "emergencyContactPhone", label: "Emergency Contact Phone", type: "text" },
    { name: "photoBase64", label: "Photo", type: "custom", fullWidth: true, render: (p) => <PhotoField value={p.value} onChange={p.onChange} /> },
    { name: "address", label: "Address", type: "textarea", fullWidth: true },

    { name: "sec-employment", label: "Employment Details", type: "section" },
    { name: "joiningDate", label: "Joining Date", type: "date" },
    { name: "confirmationDate", label: "Confirmation Date", type: "date" },
    {
      name: "department",
      label: "Department",
      type: "select",
      optionsProvider: (_all, _id, form) => {
        const names = [...departmentNames];
        const cur = String(form?.department ?? "");
        // An older record may carry a department name typed before the master existed — keep it selectable.
        if (cur && !names.includes(cur)) names.unshift(cur);
        return names.map((n) => ({ value: n, label: n }));
      },
    },
    {
      name: "designation",
      label: "Designation",
      type: "select",
      optionsProvider: (_all, _id, form) => {
        const dept = String(form?.department ?? "");
        // With a department chosen, offer that department's designations plus the ones not tied to any department.
        const names = designationList
          .filter((d) => !dept || !d.DepartmentName || d.DepartmentName === dept)
          .map((d) => d.DesignationName);
        const cur = String(form?.designation ?? "");
        if (cur && !names.includes(cur)) names.unshift(cur);
        return Array.from(new Set(names)).map((n) => ({ value: n, label: n }));
      },
    },
    {
      name: "workLocationIds", label: "Punch Office (In / Out)", type: "custom", fullWidth: true, defaultValue: [] as string[],
      render: ({ value, onChange, formData }) => <WorkLocationTags value={Array.isArray(value) ? (value as string[]) : []} onChange={onChange} exclude={Array.isArray(formData?.visitLocationIds) ? (formData.visitLocationIds as string[]) : []} excludeNote="visit" />,
    },
    {
      name: "visitLocationIds", label: "Visit Offices (tracked on attendance)", type: "custom", fullWidth: true, defaultValue: [] as string[],
      render: ({ value, onChange, formData }) => <WorkLocationTags value={Array.isArray(value) ? (value as string[]) : []} onChange={onChange} title="Select Visit Working Location" exclude={Array.isArray(formData?.workLocationIds) ? (formData.workLocationIds as string[]) : []} excludeNote="punch" />,
    },
    {
      // On: Punch Out also allowed at any Visit Office above. Punch In stays at the Punch Office only.
      name: "punchOutAtVisit", label: "Allow Punch Out at Visit Offices (Punch In: own office only)", type: "toggle", defaultValue: false,
    },
    {
      // Late In / early Out are marked against this shift and its grace time (Setup → Shift Master).
      name: "shiftId", label: "Shift (late / early marking)", type: "select",
      asyncOptions: async () => [{ value: "", label: "No shift — no late / early marking" },
        ...(await queryClient.fetchQuery({ queryKey: ["shift-master"], queryFn: getShifts, staleTime: 5 * 60 * 1000 }).catch(() => []))
          .filter((x) => x.IsActive).map((x) => ({ value: String(x.ShiftId), label: `${x.ShiftName} (${x.InTime}–${x.OutTime})` }))],
    },
    { name: "branchLocation", label: "Branch / Location", type: "text" },
    {
      name: "reportingManagerId",
      label: "Reporting To",
      type: "select",
      optionsProvider: (pageRows, currentId) =>
        managerOptions(Array.isArray(managerData) ? managerData : [], pageRows.find((r) => r._id === currentId)),
    },
    { name: "employmentType", label: "Employment Type", type: "select", options: EMPLOYMENT_TYPES },
    {
      name: "flexibleWeekOff", label: "Flexible Week Off", type: "custom", defaultValue: false,
      render: ({ value, onChange }) => (
        <label className="flex items-start gap-2 text-sm cursor-pointer pt-1">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
          <span>
            Employee chooses the week off
            <span className="block text-xs text-muted-foreground">One day per week, picked on the Employee Portal. Any other day off counts as leave / absent.</span>
          </span>
        </label>
      ),
    },
    {
      name: "weekOffDays", label: "Week Off", type: "custom", defaultValue: ["0"] as string[],
      render: ({ value, onChange, formData }) => (
        formData?.flexibleWeekOff
          ? <p className="text-sm text-muted-foreground pt-1">Flexible: the employee picks one day each week on the Employee Portal.</p>
          : <WeekOffPicker value={Array.isArray(value) ? (value as string[]) : ["0"]} onChange={onChange} />
      ),
    },
    { name: "gradeLevel", label: "Grade / Level", type: "text" },
    {
      name: "costCenterId", label: "Cost Centre", type: "select",
      asyncOptions: async () =>
        (await queryClient.fetchQuery({ queryKey: ["cost-center-options"], queryFn: getCostCenterOptions, staleTime: 5 * 60 * 1000 }))
          .map((c) => ({ value: String(c.id), label: c.code ? c.code + " - " + c.label : c.label })),
    },

    { name: "sec-payroll", label: "Payroll", type: "section" },
    { name: "ctcAmount", label: "CTC Amount", type: "number" },
    { name: "ctcFrequency", label: "CTC Frequency", type: "select", options: ["Annual", "Monthly"] },
    {
      name: "salaryStructureCode",
      label: "Salary Structure",
      type: "select",
      asyncOptions: async () => {
        const list = await getSalaryStructureFamilies();
        return (Array.isArray(list) ? list : []).map((s) => ({ value: s.Code, label: s.Label || s.Name }));
      },
    },

    { name: "sec-bank", label: "Bank Details", type: "section" },
    { name: "bankName", label: "Bank Name", type: "text", nameCase: "title" },
    { name: "bankAccountNumber", label: "Account Number", type: "text" },
    { name: "bankIFSC", label: "IFSC Code", type: "text", uppercase: true },

    { name: "sec-statutory", label: "Statutory Details", type: "section" },
    { name: "pan", label: "PAN (Permanent Account Number)", type: "text", uppercase: true },
    { name: "aadhaar", label: "Aadhaar", type: "text" },
    { name: "uan", label: "UAN", type: "text" },
    { name: "esicNumber", label: "ESIC Number", type: "text" },

    { name: "sec-nominee", label: "Nominee Details", type: "section" },
    { name: "nomineeName", label: "Nominee Name", type: "text", nameCase: "person" },
    { name: "nomineeRelationship", label: "Nominee Relationship", type: "text", nameCase: "person" },
    { name: "nomineeContact", label: "Nominee Contact", type: "text" },

    { name: "isActive", label: "Active", type: "toggle", defaultValue: true },
  ];

  const columns: ColumnDef[] = [
    { key: "employeeCode", label: "Code" },
    { key: "employeeName", label: "Name" },
    { key: "companyName", label: "Company", hideOnMobile: true, sortable: false },
    { key: "candidateCode", label: "Candidate", hideOnMobile: true, sortable: false },
    { key: "designation", label: "Designation", hideOnMobile: true },
    { key: "department", label: "Department", hideOnMobile: true },
    { key: "workLocationNames", label: "Punch Office", hideOnMobile: true, sortable: false },
    { key: "visitLocationNames", label: "Visit Offices", hideOnMobile: true, sortable: false },
    { key: "employmentType", label: "Type", hideOnMobile: true },
    { key: "probation", label: "Probation", hideOnMobile: true },
    { key: "weekOffText", label: "Week Off", hideOnMobile: true, sortable: false },
    { key: "reportingManagerName", label: "Reporting To", hideOnMobile: true, sortable: false },
    { key: "faceStatus", label: "Face", hideOnMobile: true },
    { key: "documents", label: "Documents", sortable: false },
    { key: "salaryBreakup", label: "Salary", sortable: false },
    { key: "isActive", label: "Status" },
  ];

  // A small ruled tag for a word in a cell.
  const chip = "inline-flex items-center px-1.5 py-0.5 border border-foreground/30 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-foreground";

  const columnRenderers: Record<string, (value: unknown, row: RecordWithId) => React.ReactNode> = {
    probation: (v) => (v ? <span className={`${chip} border-amber-600 text-amber-700 dark:text-amber-400`}
      title="No paid leave; comp off only from balance; 15 days notice. Ends earlier if HR sets the Confirmation Date.">Till {new Date(`${String(v)}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</span> : <span className="text-muted-foreground">Confirmed</span>),
    // Visit offices: a wide column, so a long list wraps over 2–3 lines instead of one word a line.
    visitLocationNames: (v) => <div className="min-w-[260px] max-w-[360px] leading-snug">{String(v ?? "-")}</div>,
    // Face registration: "Approve" stands out — a self-registration from the app is waiting for HR.
    faceStatus: (v) => v === "Pending" ? <span className="text-xs font-semibold text-amber-600">Approve</span>
      : v === "Active" ? <span className="text-xs text-emerald-600">Active</span> : <span className="text-xs text-muted-foreground">—</span>,
    employeeCode: (value) => (
      <span className={`${HR_NUM} text-[0.6875rem] font-semibold`}>{String(value || "—")}</span>
    ),
    employeeName: (value, row) => (
      <div className="flex items-center gap-2.5 min-w-0">
        <HrAvatar name={String(value || "")} size={28} />
        <div className="min-w-0">
          <p className="font-medium text-foreground truncate">{String(value || "-")}</p>
          {(row.mobile || row.email) && (
            <p className="text-[0.6875rem] text-muted-foreground truncate">{String(row.mobile || row.email)}</p>
          )}
        </div>
      </div>
    ),
    designation: (value) => (value ? <span className="text-sm text-foreground">{String(value)}</span> : <span className="text-xs text-muted-foreground">-</span>),
    department: (value) =>
      value ? <span className={chip}>{String(value)}</span> : <span className="text-xs text-muted-foreground">—</span>,
    employmentType: (value) =>
      value ? (
        <span className={chip}>{String(value)}</span>
      ) : <span className="text-xs text-muted-foreground">-</span>,
    candidateCode: (value, row) =>
      value ? (
        <span className={`text-xs ${HR_NUM}`} title={row.candidateName as string}>{String(value)}</span>
      ) : (
        <span className="text-xs text-muted-foreground">-</span>
      ),
    isActive: (value) => <SheetMark text={value ? "Active" : "Inactive"} tone={value ? "done" : "draft"} />,
    documents: (_value, row) => (
      <button
        type="button"
        onClick={() =>
          setDocsFor({ id: Number(row._id), name: (row.employeeName as string) || "" })
        }
        className={`${KEY_LINE} h-8 px-3`}
        title="Documents"
      >
        <FileText size={12} /> <span className="font-heading tabular-nums">{Number(row.documentCount || 0)}</span>
      </button>
    ),
    salaryBreakup: (_value, row) =>
      row.ctcAmount && row.salaryStructureCode ? (
        <button
          type="button"
          onClick={() => setBreakupFor({ id: Number(row._id), name: (row.employeeName as string) || "" })}
          className={`${KEY_INK} h-8 px-3`}
        >
          <Wallet3 size={12} /> View
        </button>
      ) : (
        <span className="text-[0.6875rem] text-muted-foreground">No CTC</span>
      ),
  };

  // Stats over every matching employee (from the server), not just the page on screen.
  const st = empPage?.stats;
  const summary = [
    ["Total", st?.total ?? 0], ["Active", st?.active ?? 0], ["Inactive", st?.inactive ?? 0],
    ["Departments", st?.departments ?? 0], ["With salary / CTC", st?.withCtc ?? 0],
  ] as const;;

  return (
    <>
      <Breadcrumbs items={[{ label: "Dashboard", path: "/home" }, { label: "HR and Payroll", path: "/hr-payroll" }, { label: "Setup" }, { label: "Employees" }]} />
      <HrPayrollShell title="Employees" subtitle="Employees, roles, statutory & bank details" icon={Profile2User}>
        {isLoading ? (
          <HrSkeleton rows={2} />
        ) : error ? (
          <HrError text="Couldn't load the employees." />
        ) : (
        <>
        <div className="mb-4">
          <HrStatStrip items={summary.map(([label, n], i) => ({ label, value: n, tone: i === 1 ? TONE.blue : i === 2 && n ? TONE.red : undefined }))} />
        </div>
        <CompanyFilter counts={empPage?.companies} value={company} onChange={(c) => { setCompany(c); setPg((p) => ({ ...p, page: 1 })); }} />
        <MasterPage
          canCreate={rights.canCreate}
          canEdit={rights.canEdit}
          canDelete={rights.canDelete}
          rowActions={(row) => (<>
            {isSuperAdmin && row.isActive !== false && (
              <button type="button" onClick={() => setLiveLoc({ id: Number(row._id), name: String(row.employeeName ?? "") })}
                className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-500/10 transition-colors"
                title="Where is this employee now? (only while punched in)" aria-label="Current location">
                <MapPin size={13} />
              </button>
            )}
            {portalRights.canView ? (
            <button
              type="button"
              onClick={() => openEmployeePortalView(Number(row._id)).catch((e: Error) => toast.error(e.message))}
              className="p-1.5 rounded-lg text-sky-500 hover:bg-sky-500/10 transition-colors"
              title="View this employee's portal (view only, no login needed)"
              aria-label="View employee portal"
            >
              <Eye size={13} />
            </button>
          ) : null}</>)}
          title="Employee"
          gridCols={3}
          collapsibleAddForm
          fields={fields}
          columns={columns}
          columnRenderers={columnRenderers}
          initialData={mappedData}
          server={empPage ? {
            total: empPage.total, page: empPage.page, pageSize: empPage.pageSize, counts: empPage.counts,
            search: pg.search, status: pg.status, sortKey: pg.sortKey, sortDir: pg.sortDir, loading: isFetching,
            onChange: (c) => setPg((p) => ({ ...p, ...c, page: c.page ?? 1 })),
          } : undefined}
          onDataEvent={handleDataEvent}
          onFieldChange={(next, fieldName) => {
            if (fieldName !== "department") return next;
            const dept = String(next.department ?? "");
            const des = String(next.designation ?? "");
            if (!des) return next;
            const d = designationList.find((x) => x.DesignationName === des);
            // Keep the designation if it is unassigned or belongs to the chosen department; otherwise clear it.
            return !dept || !d || !d.DepartmentName || d.DepartmentName === dept ? next : { ...next, designation: "" };
          }}
          externalFormPatch={candidatePatch}
          externalFormPatchKey={pickedCandidateId || null}
          exportConfig={rights.canExport ? {
            title: "Employees",
            filename: "employee-master",
            fetchAll: async () => (await getEmployees()).map(mapRow).filter((r) => !company || companyOf(r.companyName) === company) as unknown as Record<string, unknown>[],
            columns: [
              { header: "Employee Code", accessor: "employeeCode" },
              { header: "Employee Name", accessor: "employeeName" },
              { header: "Company", accessor: "companyName" },
              { header: "Department", accessor: "department" },
              { header: "Designation", accessor: "designation" },
              { header: "Punch Office", accessor: "workLocationNames" },
              { header: "Visit Offices", accessor: "visitLocationNames" },
              { header: "Branch / Location", accessor: "branchLocation" },
              { header: "Reporting To", accessor: "reportingManagerName" },
              { header: "Employment Type", accessor: "employmentType" },
              { header: "Grade / Level", accessor: "gradeLevel" },
              { header: "Cost Centre", accessor: "costCenterName" },
              { header: "Mobile", accessor: "mobile" },
              { header: "Email", accessor: "email" },
              { header: "PAN (Permanent Account Number)", accessor: "pan" },
              { header: "Aadhaar", accessor: "aadhaar" },
              { header: "Status", accessor: (r) => (r.isActive ? "Active" : "Inactive") },
            ],
          } : undefined}
        />
        </>
        )}
      </HrPayrollShell>
      {docsFor && (
        <EmployeeDocumentsModal
          employeeId={docsFor.id}
          employeeName={docsFor.name}
          onClose={() => {
            setDocsFor(null);
            refresh();
          }}
        />
      )}
      {breakupFor && (
        <SalaryBreakupModal
          employeeId={breakupFor.id}
          employeeName={breakupFor.name}
          onClose={() => setBreakupFor(null)}
        />
      )}
      {liveLoc && isSuperAdmin && <EmployeeLiveLocationDialog id={liveLoc.id} name={liveLoc.name} onClose={() => setLiveLoc(null)} />}
    </>
  );
}
