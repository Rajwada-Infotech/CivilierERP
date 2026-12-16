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
import {
  DEFAULT_DESIGN, generateAppointmentLetter, getAppointmentEmployees, getAppointmentTemplate, getLetterCompanies, getLetterhead, saveAppointmentTemplate,
  type AppointmentEmployee, type LetterDesign,
} from "@/api/appointmentLetterApi";
import { fmtD as d, letterHtml, PLACEHOLDERS } from "./appointmentLetterHtml";

const SAMPLE: AppointmentEmployee = {
  EmployeeId: 0, CompanyId: null, EmployeeCode: "EMP/001", EmployeeName: "Sample Employee", Address: "Sonarpur, South 24 Parganas, West Bengal",
  Designation: "Site Engineer", Department: "Site", JoiningDate: "2026-01-05", ConfirmationDate: null, EmploymentType: "Permanent",
  CTCAmount: 28000, CTCFrequency: "Monthly", CompanyName: "Your Company", ReportingManager: "Reporting Manager", WorkLocation: "Head Office",
  MonthsDone: 11, LetterNo: null, LetterDate: null, GeneratedBy: null, GeneratedAt: null,
};

function printHtml(html: string) {
  const win = window.open("", "_blank", "width=860,height=1000");
  if (!win) { toast.warning("Your browser blocked the letter window. Allow pop-ups for this site and try again."); return; }
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 400); // let the logo load first
}

export default function AppointmentLetter() {
  const rights = usePageRights("appointment-letter");
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<"pending" | "all">("pending");
  const list = useQuery({ queryKey: ["appointment-letter", "eligible"], queryFn: getAppointmentEmployees });
  const tpl = useQuery({ queryKey: ["appointment-letter", "template"], queryFn: getAppointmentTemplate });
  const [body, setBody] = useState("");
  const [design, setDesign] = useState<LetterDesign>(DEFAULT_DESIGN);
  useEffect(() => { if (tpl.data) { setBody(tpl.data.Body); setDesign({ ...DEFAULT_DESIGN, ...(tpl.data.Design ?? {}) }); } }, [tpl.data]);
  const set = <K extends keyof LetterDesign>(k: K, v: LetterDesign[K]) => setDesign((x) => ({ ...x, [k]: v }));
  const savedDesign = { ...DEFAULT_DESIGN, ...(tpl.data?.Design ?? {}) };
  // Preview: any company can be picked; it shows that company's letterhead with one of its employees (or a sample).
  // Each employee's real letter always uses their own company.
  const companies = useQuery({ queryKey: ["appointment-letter", "companies"], queryFn: getLetterCompanies, staleTime: 10 * 60_000 });
  const [pickCompany, setPickCompany] = useState<number | null>(null);
  const defaultCompany = list.data?.find((x) => x.CompanyId)?.CompanyId ?? companies.data?.[0]?.CompanyId ?? null;
  const previewCompany = pickCompany ?? defaultCompany;
  const sample = list.data?.find((x) => x.CompanyId === previewCompany) ?? { ...SAMPLE, CompanyId: previewCompany };
  const head = useQuery({ queryKey: ["appointment-letter", "letterhead", previewCompany], queryFn: () => getLetterhead(previewCompany!), enabled: previewCompany != null, staleTime: 10 * 60_000 });

  const gen = useMutation({
    mutationFn: async (e: AppointmentEmployee) => {
      const letter = await generateAppointmentLetter(e.EmployeeId);
      const lh = e.CompanyId ? await qc.fetchQuery({ queryKey: ["appointment-letter", "letterhead", e.CompanyId], queryFn: () => getLetterhead(e.CompanyId!), staleTime: 10 * 60_000 }).catch(() => null) : null;
      return { e, letter, lh };
    },
    onSuccess: ({ e, letter, lh }) => {
      printHtml(letterHtml(savedDesign, lh, e, letter, tpl.data?.Body || body));
      if (letter.isNew) toast.success(`Appointment letter ${letter.LetterNo} generated`);
      qc.invalidateQueries({ queryKey: ["appointment-letter", "eligible"] });
    },
    onError: (err: Error) => toast.error(err.message),
  });
  const saveTpl = useMutation({
    mutationFn: () => saveAppointmentTemplate(body, design),
    onSuccess: () => { toast.success("Letter design saved"); qc.invalidateQueries({ queryKey: ["appointment-letter", "template"] }); },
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
            {([["employees", "Employees", "Completed 6 months since joining"], ["body", "Letter design", "Letterhead, colours, signatory and text — with live preview"]] as const).map(([v, label, hint], i) => (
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

          <TabsContent value="body">
            {tpl.isLoading ? <HrSkeleton /> : (
              <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] gap-4">
                <div className="space-y-4">
                  <div className={`${hrCard} p-4 space-y-3`}>
                    <p className={HR_LBL}>Letterhead</p>
                    <div className="grid grid-cols-3 gap-2">
                      {([["band", "Colour band"], ["classic", "Classic centred"], ["minimal", "Minimal"]] as const).map(([k, l]) => (
                        <button key={k} type="button" disabled={!rights.canEdit} onClick={() => set("style", k)}
                          className={`h-16 text-xs font-semibold border flex flex-col items-center justify-center gap-1.5 ${design.style === k ? "border-foreground bg-primary/10" : "border-foreground/30 hover:bg-primary/5"}`}>
                          <span className="w-12 h-3 rounded-sm" style={k === "band" ? { background: design.accent } : k === "classic" ? { borderBottom: `2px solid ${design.accent}` } : { borderLeft: `3px solid ${design.accent}` }} />
                          {l}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-muted-foreground mr-1">Colour</span>
                      {["#1f4e5f", "#14532d", "#7c2d12", "#1e3a8a", "#581c87", "#111827", "#9f1239"].map((c) => (
                        <button key={c} type="button" disabled={!rights.canEdit} onClick={() => set("accent", c)} aria-label={c}
                          className={`w-7 h-7 rounded-full border-2 ${design.accent === c ? "border-foreground scale-110" : "border-transparent"}`} style={{ background: c }} />
                      ))}
                      <input type="color" value={design.accent} disabled={!rights.canEdit} onChange={(e) => set("accent", e.target.value)} className="w-8 h-8 p-0 border-0 bg-transparent cursor-pointer" title="Any colour" />
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
                      <label className="inline-flex items-center gap-2"><span className="text-xs text-muted-foreground">Font</span>
                        <select value={design.font} disabled={!rights.canEdit} onChange={(e) => set("font", e.target.value as LetterDesign["font"])} className={`${HR_FIELD.replace("w-full ", "")} w-32`}>
                          <option value="serif">Classic serif</option><option value="sans">Modern sans</option>
                        </select></label>
                      {([["showLogo", "Company logo"], ["showDetails", "Address & contact"], ["showAcceptance", "Acceptance box"], ["watermark", "Watermark"]] as const).map(([k, l]) => (
                        <label key={k} className="inline-flex items-center gap-1.5"><input type="checkbox" disabled={!rights.canEdit} checked={design[k]} onChange={(e) => set(k, e.target.checked)} /> {l}</label>
                      ))}
                    </div>
                  </div>
                  <div className={`${hrCard} p-4 space-y-3`}>
                    <p className={HR_LBL}>Title, signatory & footer</p>
                    <label className="block"><span className="text-xs text-muted-foreground">Title</span>
                      <input value={design.title} readOnly={!rights.canEdit} onChange={(e) => set("title", e.target.value)} className={HR_FIELD} /></label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block"><span className="text-xs text-muted-foreground">Signatory name</span>
                        <input value={design.signatoryName} readOnly={!rights.canEdit} onChange={(e) => set("signatoryName", e.target.value)} placeholder="e.g. HR Manager's name" className={HR_FIELD} /></label>
                      <label className="block"><span className="text-xs text-muted-foreground">Signatory designation</span>
                        <input value={design.signatoryTitle} readOnly={!rights.canEdit} onChange={(e) => set("signatoryTitle", e.target.value)} className={HR_FIELD} /></label>
                    </div>
                    <label className="block"><span className="text-xs text-muted-foreground">Footer line (optional)</span>
                      <input value={design.footer} readOnly={!rights.canEdit} onChange={(e) => set("footer", e.target.value)} placeholder="e.g. This is a computer-generated letter." className={HR_FIELD} /></label>
                  </div>
                  <div className={`${hrCard} p-4 space-y-2`}>
                    <p className={HR_LBL}>Letter text</p>
                    <p className="text-[0.6875rem] text-muted-foreground leading-relaxed">Fill-ins: {PLACEHOLDERS.map((p) => `{{${p}}}`).join(" ")}<br />**text** = bold · "# " = sub-heading · blank line = new paragraph</p>
                    <textarea value={body} onChange={(e) => setBody(e.target.value)} readOnly={!rights.canEdit} rows={16}
                      className={`${HR_FIELD} !h-auto py-2 font-mono text-[0.8125rem] leading-relaxed`} />
                  </div>
                  {rights.canEdit && (
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => { setDesign(savedDesign); setBody(tpl.data?.Body ?? ""); }}
                        className="h-9 px-4 text-xs font-semibold border border-foreground/40 hover:bg-primary/10">Undo changes</button>
                      <button type="button" disabled={saveTpl.isPending || !body.trim()} onClick={() => saveTpl.mutate()}
                        className="h-9 px-4 text-xs font-semibold bg-foreground text-card inline-flex items-center gap-1.5 disabled:opacity-40">
                        {saveTpl.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save design
                      </button>
                    </div>
                  )}
                </div>
                <div className={`${hrCard} p-3 xl:sticky xl:top-4 self-start`}>
                  <div className="flex items-center justify-between mb-2">
                    <p className={HR_LBL}>Live preview <span className="normal-case tracking-normal font-normal text-muted-foreground">— {sample.EmployeeId ? sample.EmployeeName : "sample employee"}</span></p>
                    <select value={previewCompany ?? ""} onChange={(e) => setPickCompany(e.target.value ? Number(e.target.value) : null)}
                      className="h-9 px-2 text-xs border border-foreground/30 bg-card max-w-[14rem]" aria-label="Company for the preview" title="Preview with this company's letterhead">
                      {(companies.data ?? []).map((c) => <option key={c.CompanyId} value={c.CompanyId}>{c.CompanyName}</option>)}
                    </select>
                    <button type="button" onClick={() => printHtml(letterHtml(design, head.data ?? null, sample, { LetterNo: "APL/2026/0000", LetterDate: new Date().toISOString().slice(0, 10) }, body))}
                      className="h-8 px-3 text-xs font-semibold border border-foreground inline-flex items-center gap-1.5 hover:bg-primary/10"><Printer size={13} /> Test print</button>
                  </div>
                  <iframe title="Letter preview" className="w-full bg-white border border-foreground/20" style={{ height: "78vh" }}
                    srcDoc={letterHtml(design, head.data ?? null, sample, { LetterNo: "APL/2026/0000", LetterDate: new Date().toISOString().slice(0, 10) }, body)} />
                </div>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </HrPayrollShell>
    </>
  );
}
