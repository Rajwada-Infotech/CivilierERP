import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DocumentText1 } from "iconsax-react";
import { Loader2, Printer, Save } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { hrCard, HR_FIELD, HR_LBL, HR_RULE, HrError, HrSkeleton } from "@/components/hrpayroll/HrUi";
import { SheetMark } from "@/components/sheet/Sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { safeHtml, escapeHtml, raw } from "@/utils/escapeHtml";
import {
  generateAppointmentLetter, getAppointmentEmployees, getAppointmentTemplate, saveAppointmentTemplate, type AppointmentEmployee,
} from "@/api/appointmentLetterApi";

const NL = String.fromCharCode(10);
const d = (v?: string | null) => {
  if (!v) return "";
  const [y, m, day] = v.slice(0, 10).split("-");
  return `${day}/${m}/${y}`;
};
const PLACEHOLDERS = ["LetterNo", "LetterDate", "EmployeeName", "EmployeeCode", "Address", "Designation", "Department", "CompanyName",
  "JoiningDate", "ConfirmationDate", "WorkLocation", "ReportingManager", "EmploymentType", "CTC", "CTCFrequency"];

function fill(template: string, e: AppointmentEmployee, letter: { LetterNo: string; LetterDate: string }) {
  const v: Record<string, string> = {
    LetterNo: letter.LetterNo, LetterDate: d(letter.LetterDate), EmployeeName: e.EmployeeName, EmployeeCode: e.EmployeeCode,
    Address: e.Address || "", Designation: e.Designation || "", Department: e.Department || "", CompanyName: e.CompanyName || "",
    JoiningDate: d(e.JoiningDate), ConfirmationDate: d(e.ConfirmationDate) || d(letter.LetterDate), WorkLocation: e.WorkLocation || "",
    ReportingManager: e.ReportingManager || "", EmploymentType: e.EmploymentType || "",
    CTC: e.CTCAmount != null ? Number(e.CTCAmount).toLocaleString("en-IN") : "", CTCFrequency: e.CTCFrequency || "",
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_m, k) => v[k] ?? "");
}

// "# Heading" → centred heading, "**bold**", blank line = paragraph, newline = line break. Text is escaped first.
function render(text: string) {
  return text.split(NL + NL).map((p) => p.trim()).filter(Boolean).map((p) => {
    const h = p.startsWith("# ");
    const html = escapeHtml(h ? p.slice(2) : p).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    return h ? `<h1>${html}</h1>` : `<p>${html.split(NL).join("<br/>")}</p>`;
  }).join(NL);
}

function printLetter(e: AppointmentEmployee, body: string) {
  const win = window.open("", "_blank", "width=800,height=900");
  if (!win) { toast.warning("Your browser blocked the letter window. Allow pop-ups for this site and try again."); return; }
  win.document.write(safeHtml`<html><head><title>Appointment Letter — ${e.EmployeeName}</title>
    <style>
      body { font-family: Georgia, serif; padding: 48px; max-width: 760px; margin: 0 auto; color: #1a1a1a; line-height: 1.7; font-size: 14px; }
      h1 { font-size: 20px; text-align: center; letter-spacing: 1px; margin: 0 0 24px; }
      p { margin: 0 0 14px; } strong { font-weight: 700; }
    </style></head><body>${raw(render(body))}</body></html>`);
  win.document.close();
  win.focus();
  win.print();
}

export default function AppointmentLetter() {
  const rights = usePageRights("appointment-letter");
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<"pending" | "all">("pending");
  const list = useQuery({ queryKey: ["appointment-letter", "eligible"], queryFn: getAppointmentEmployees });
  const tpl = useQuery({ queryKey: ["appointment-letter", "template"], queryFn: getAppointmentTemplate });
  const [body, setBody] = useState("");
  useEffect(() => { if (tpl.data) setBody(tpl.data.Body); }, [tpl.data]);

  const gen = useMutation({
    mutationFn: async (e: AppointmentEmployee) => ({ e, letter: await generateAppointmentLetter(e.EmployeeId) }),
    onSuccess: ({ e, letter }) => {
      printLetter(e, fill(tpl.data?.Body || body, e, letter));
      if (letter.isNew) toast.success(`Appointment letter ${letter.LetterNo} generated`);
      qc.invalidateQueries({ queryKey: ["appointment-letter", "eligible"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });
  const saveTpl = useMutation({
    mutationFn: () => saveAppointmentTemplate(body),
    onSuccess: () => { toast.success("Letter text saved"); qc.invalidateQueries({ queryKey: ["appointment-letter", "template"] }); },
    onError: (err: Error) => toast.error(err.message),
  });

  const rows = (list.data ?? [])
    .filter((e) => show === "all" || !e.LetterNo)
    .filter((e) => !search.trim() || `${e.EmployeeName} ${e.EmployeeCode} ${e.Designation ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  const pending = (list.data ?? []).filter((e) => !e.LetterNo).length;
  const th = "font-semibold px-4 py-2.5 text-left";
  const td = "px-4 py-3";

  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "HR", "Appointment Letters"]} />
      <HrPayrollShell title="Appointment Letters" subtitle="Employees who have completed 6 months — generate their appointment letter" icon={DocumentText1}>
        <Tabs defaultValue="employees">
          <TabsList className="!h-auto !bg-transparent !p-0 !rounded-none grid w-full grid-cols-2 gap-0 mb-5 bg-card" style={{ border: HR_RULE }}>
            {([["employees", "Employees", "Completed 6 months since joining"], ["body", "Letter text", "The template used for every letter"]] as const).map(([v, label, hint], i) => (
              <TabsTrigger key={v} value={v} className={`group relative !justify-start !items-start !rounded-none !shadow-none bg-card px-4 py-3.5 text-left data-[state=active]:!bg-primary/5 ${i ? "border-l border-foreground/20" : ""}`}>
                <span className="min-w-0">
                  <span className={`block ${HR_LBL} group-data-[state=active]:text-foreground`}>{label}</span>
                  <span className="block text-[0.6875rem] text-muted-foreground truncate mt-1 font-normal normal-case tracking-normal">{hint}</span>
                </span>
                <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-transparent group-data-[state=active]:bg-foreground" />
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="employees" className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex bg-card" style={{ border: HR_RULE }}>
                {([["pending", `Letter not generated (${pending})`], ["all", `All (${list.data?.length ?? 0})`]] as const).map(([k, l], i) => (
                  <button key={k} type="button" onClick={() => setShow(k)}
                    className={`${i ? "border-l border-foreground/30 " : ""}h-9 px-4 text-xs font-semibold ${show === k ? "bg-foreground text-card" : "hover:bg-primary/10"}`}>{l}</button>
                ))}
              </div>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, code or designation" className={`${HR_FIELD.replace("w-full ", "")} ml-auto w-64`} />
            </div>
            {list.isLoading ? <HrSkeleton /> : list.error ? <HrError text="Couldn't load the employees." /> : (
              <div className={`${hrCard} overflow-x-auto`}>
                <table className="w-full text-sm">
                  <thead className={HR_LBL} style={{ borderBottom: HR_RULE }}>
                    <tr><th className={th}>Employee</th><th className={`${th} hidden md:table-cell`}>Designation</th><th className={th}>Joined</th>
                      <th className={`${th} hidden sm:table-cell`}>Completed</th><th className={th}>Letter</th><th className={`${th} text-right`}><span className="sr-only">Actions</span></th></tr>
                  </thead>
                  <tbody className="divide-y divide-foreground/15">
                    {!rows.length && <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">{show === "pending" ? "Every employee who completed 6 months has a letter." : "No employee has completed 6 months yet."}</td></tr>}
                    {rows.map((e) => (
                      <tr key={e.EmployeeId}>
                        <td className={td}><p className="font-medium">{e.EmployeeName}</p><p className="text-xs text-muted-foreground tabular-nums">{e.EmployeeCode}{e.CompanyName ? ` · ${e.CompanyName}` : ""}</p></td>
                        <td className={`${td} hidden md:table-cell`}>{e.Designation || "—"}<p className="text-xs text-muted-foreground">{e.Department || ""}</p></td>
                        <td className={`${td} tabular-nums`}>{d(e.JoiningDate)}</td>
                        <td className={`${td} hidden sm:table-cell tabular-nums`}>{Math.floor(e.MonthsDone / 12) ? `${Math.floor(e.MonthsDone / 12)} y ` : ""}{e.MonthsDone % 12} m</td>
                        <td className={td}>{e.LetterNo
                          ? <><SheetMark text="Generated" tone="done" /><p className="text-xs text-muted-foreground tabular-nums mt-1">{e.LetterNo} · {d(e.LetterDate)}</p></>
                          : <SheetMark text="Not generated" tone="draft" />}</td>
                        <td className={`${td} text-right`}>
                          {(e.LetterNo ? rights.canView : rights.canCreate) && (
                            <button type="button" disabled={gen.isPending || !tpl.data} onClick={() => gen.mutate(e)}
                              className={`h-9 px-3 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 ${e.LetterNo ? "border border-foreground hover:bg-primary/10" : "bg-foreground text-card hover:opacity-90"}`}>
                              {gen.isPending && gen.variables?.EmployeeId === e.EmployeeId ? <Loader2 size={13} className="animate-spin" /> : <Printer size={13} />}
                              {e.LetterNo ? "Print again" : "Generate letter"}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>

          <TabsContent value="body" className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Fill-ins: {PLACEHOLDERS.map((p) => `{{${p}}}`).join("  ")}. "# " starts the heading, **text** is bold, a blank line starts a new paragraph.
            </p>
            {tpl.isLoading ? <HrSkeleton /> : (
              <textarea value={body} onChange={(e) => setBody(e.target.value)} readOnly={!rights.canEdit} rows={24}
                className={`${HR_FIELD} font-mono text-[0.8125rem] leading-relaxed`} />
            )}
            {rights.canEdit && (
              <div className="flex justify-end">
                <button type="button" disabled={saveTpl.isPending || !body.trim()} onClick={() => saveTpl.mutate()}
                  className="h-9 px-4 text-xs font-semibold bg-foreground text-card inline-flex items-center gap-1.5 disabled:opacity-40">
                  {saveTpl.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save letter text
                </button>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </HrPayrollShell>
    </>
  );
}
