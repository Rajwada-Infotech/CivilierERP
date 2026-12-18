import React, { useState } from "react";
import { useServerTable } from "@/hooks/useServerTable";
import { ServerPager } from "@/components/ServerPager";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DocumentText1, Printer } from "iconsax-react";
import { Pencil, Trash2, X } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrError, HrSkeleton, HrStatStrip, hrCard, HR_FIELD, HR_HEAD, HR_LBL, HR_NUM, HR_RULE } from "@/components/hrpayroll/HrUi";
import { KEY_INK, KEY_LINE, TONE } from "@/components/sheet/sheetParts";
import { SheetMark } from "@/components/sheet/Sheet";
import { ExportMenu } from "@/components/ExportMenu";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { safeHtml, escapeHtml, raw } from "@/utils/escapeHtml";
import type { ExportColumn } from "@/lib/export";
import { getEmployeeCompanyOptions, type EmployeeCompanyOption } from "@/api/employeeMasterApi";
import { getFinYears } from "@/api/finYearApi";
import { getDesignations } from "@/api/designationMasterApi";
import { getCandidates, type CandidateRow } from "@/api/candidateMasterApi";
import {
  getOfferLetters,
  addOfferLetter,
  updateOfferLetter,
  confirmJoining,
  deleteOfferLetter,
  getOfferLetterTemplate,
  updateOfferLetterTemplate,
  type OfferLetterRow,
} from "@/api/offerLetterApi";
import { DateInput } from "@/components/ui/date-input";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";

// Sheet fields, table heads and row actions (docs/DESIGN.md).
const labelCls = `block ${HR_LBL} mb-1.5`;
const inputCls = HR_FIELD;
const areaCls = `${HR_FIELD} !h-auto py-2`;
const TH = `${HR_LBL} px-4 py-2.5 font-semibold`;
const ACT = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors";
// A field inside a table row: the in-row height.
const ROW_FIELD = "h-8 px-2 border border-foreground/40 focus:border-foreground bg-card text-xs text-foreground outline-none rounded-none";
const READONLY = "w-full h-9 px-2.5 flex items-center border border-foreground/20 bg-foreground/5 text-sm text-muted-foreground";

const TEMPLATE_PLACEHOLDERS = [
  "CandidateName", "CandidateCode", "CandidateAddress", "Company", "Designation", "FinYear",
  "Salary", "DateOfJoin", "DocumentDate", "DocNo", "Remarks",
];

// Replaces {{Placeholder}} tokens in the letter body with an offer's data —
// unmatched tokens are left blank rather than surfacing "{{Typo}}" verbatim.
function fillTemplate(template: string, offer: OfferLetterRow): string {
  const values: Record<string, string> = {
    CandidateName: offer.CandidateName || "",
    CandidateCode: offer.CandidateCode || "",
    CandidateAddress: offer.CandidateAddress || "",
    Company: offer.CompanyName || "",
    Designation: offer.DesignationName || "",
    FinYear: offer.FinYearName || "",
    Salary: offer.Salary != null ? String(offer.Salary) : "",
    DateOfJoin: offer.DateOfJoin ? offer.DateOfJoin.slice(0, 10) : "",
    DocumentDate: offer.DocumentDate ? offer.DocumentDate.slice(0, 10) : "",
    DocNo: offer.DocNo || "",
    Remarks: offer.Remarks || "",
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key) => values[key] ?? "");
}

const NEWLINE = String.fromCharCode(10);
const BLANK_LINE_SPLIT = NEWLINE + NEWLINE;

// Minimal Markdown -> HTML for the letter body: "# Heading" lines become a
// centered <h1>, "**bold**" spans become <strong>, blank lines separate
// paragraphs, single newlines within a paragraph become <br/>. Each
// paragraph's raw text is escaped FIRST, then the **bold** markup is
// layered on top of the already-escaped text, so candidate/remarks data
// in the template can't break out of the generated HTML.
function renderLetterBody(text: string): string {
  const paragraphs = text.split(BLANK_LINE_SPLIT).map((p) => p.trim()).filter(Boolean);
  return paragraphs
    .map((para) => {
      const trimmed = para.trim();
      const isHeading = trimmed.indexOf("# ") === 0;
      const withoutHeadingMark = isHeading ? trimmed.slice(2) : para;
      const boldPattern = /\*\*(.+?)\*\*/g;
      const escaped = escapeHtml(withoutHeadingMark).replace(boldPattern, "<strong>$1</strong>");
      if (isHeading) return "<h1>" + escaped + "</h1>";
      return "<p>" + escaped.split(NEWLINE).join("<br/>") + "</p>";
    })
    .join(NEWLINE);
}

function openGeneratedLetter(offer: OfferLetterRow, template: string) {
  const body = fillTemplate(template, offer);
  const win = window.open("", "_blank", "width=800,height=900");
  if (!win) {
    toast.warning("Your browser blocked the letter window. Allow pop-ups for this site and try again.");
    return;
  }
  win.document.write(safeHtml`<html><head><title>Offer Letter — ${offer.CandidateName}</title>
    <style>
      body { font-family: Georgia, serif; padding: 48px; max-width: 760px; margin: 0 auto; color: #1a1a1a; line-height: 1.7; font-size: 14px; }
      h1 { font-size: 20px; text-align: center; letter-spacing: 1px; margin: 0 0 24px; }
      p { margin: 0 0 14px; }
      strong { font-weight: 700; }
    </style>
  </head><body>${raw(renderLetterBody(body))}</body></html>`);
  win.document.close();
  win.focus();
  win.print();
}

const offerExportColumns: ExportColumn[] = [
  { header: "Doc No", accessor: "docNo" },
  { header: "Candidate", accessor: "candidateName" },
  { header: "Company", accessor: "companyName" },
  { header: "Designation", accessor: "designationName" },
  { header: "Fin Year", accessor: "finYearName" },
  { header: "Salary", accessor: "salary" },
  { header: "Date of Join", accessor: "dateOfJoin" },
  { header: "Document Date", accessor: "documentDate" },
  { header: "Remarks", accessor: "remarks" },
];

// ── Joining tab row: local date + remarks, submitted via PATCH .../joining ──
const JoiningRow: React.FC<{
  offer: OfferLetterRow;
  canEdit: boolean;
  onSaved: () => void;
}> = ({ offer, canEdit, onSaved }) => {
  const [date, setDate] = useState(offer.ActualDateOfJoining ? offer.ActualDateOfJoining.slice(0, 10) : "");
  const [remarks, setRemarks] = useState(offer.JoiningRemarks || "");

  const mutation = useMutation({
    mutationFn: () => confirmJoining(offer.OfferId, date, remarks?.trim() || null),
    onSuccess: async () => {
      toast.success("Joining confirmed");
      onSaved();
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't confirm joining."),
  });

  return (
    <tr className="hover:bg-primary/5 transition-colors">
      <td className={`px-4 py-2.5 text-xs ${HR_NUM}`}>{offer.DocNo}</td>
      <td className="px-4 py-2.5">
        <div className="font-medium">{offer.CandidateName}</div>
        <div className={`text-[0.6875rem] text-muted-foreground ${HR_NUM}`}>{offer.CandidateCode}</div>
      </td>
      <td className="px-4 py-2.5 hidden sm:table-cell">{offer.CompanyName || "-"}</td>
      <td className={`px-4 py-2.5 hidden sm:table-cell ${HR_NUM}`}>{offer.DateOfJoin ? offer.DateOfJoin.slice(0, 10) : "—"}</td>
      <td className="px-4 py-2.5">
        {canEdit ? (
          <DateInput value={date} onChange={(e) => setDate(e.target.value)} className={ROW_FIELD} />
        ) : (
          date || "-"
        )}
      </td>
      <td className="px-4 py-2.5 hidden lg:table-cell">
        {canEdit ? (
          <input type="text" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Remarks" className={`${ROW_FIELD} w-full`} />
        ) : (
          remarks || "-"
        )}
      </td>
      <td className="px-4 py-2.5">
        <SheetMark text={offer.JoiningConfirmed ? "Joined" : "Pending"} tone={offer.JoiningConfirmed ? "done" : "waiting"} />
      </td>
      {canEdit && (
        <td className="px-4 py-2.5 text-right">
          <button
            onClick={() => date && mutation.mutate()}
            disabled={!date || mutation.isPending}
            className={`${KEY_INK} h-8 px-3`}
          >
            {offer.JoiningConfirmed ? "Update" : "Confirm"}
          </button>
        </td>
      )}
    </tr>
  );
};

// ── Letter Body tab: edit the {{Placeholder}} template used to generate offers ──
const LetterBodyTab: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["offer-letter-template"],
    queryFn: getOfferLetterTemplate,
    staleTime: 60 * 1000,
  });

  const [body, setBody] = useState<string | null>(null);
  const currentBody = body ?? data?.Body ?? "";

  const mutation = useMutation({
    mutationFn: (next: string) => updateOfferLetterTemplate(next),
    onSuccess: async () => {
      toast.success("Letter body saved");
      await queryClient.invalidateQueries({ queryKey: ["offer-letter-template"] });
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't save the letter body."),
  });

  if (isLoading) return <div className="mt-4"><HrSkeleton /></div>;

  return (
    <div className={`${hrCard} mt-4`}>
      <div className="px-5 py-3.5" style={{ borderBottom: HR_RULE }}>
        <h3 className={HR_HEAD}>Offer letter body</h3>
        <p className="text-[0.6875rem] text-muted-foreground mt-0.5">
          This text is merged with each offer's data (via the placeholders below) when you click "Generate" on a record.
        </p>
      </div>
      <div className="p-5 space-y-4">
      <div>
        <p className={`${HR_LBL} mb-2`}>Placeholders</p>
        <div className="flex flex-wrap gap-1.5">
          {TEMPLATE_PLACEHOLDERS.map((p) => (
            <span key={p} className="text-[0.6875rem] font-mono px-2 py-0.5 border border-foreground/30 text-foreground bg-foreground/5">
              {`{{${p}}}`}
            </span>
          ))}
        </div>
      </div>
      <textarea
        className={`${areaCls} font-mono`}
        rows={16}
        value={currentBody}
        onChange={(e) => setBody(e.target.value)}
        disabled={!canEdit}
      />
      </div>
      {canEdit && (
        <div className="flex justify-end px-5 py-3" style={{ borderTop: HR_RULE }}>
          <button
            type="button"
            onClick={() => mutation.mutate(currentBody)}
            disabled={mutation.isPending || !currentBody.trim()}
            className={`${KEY_INK} h-9 px-5`}
          >
            {mutation.isPending ? "Saving…" : "Save letter body"}
          </button>
        </div>
      )}
    </div>
  );
};

interface FormState {
  candidateId: string;
  companyId: string;
  finYearId: string;
  designationId: string;
  salary: string;
  candidateAddress: string;
  dateOfJoin: string;
  documentDate: string;
  remarks: string;
}

const emptyForm: FormState = {
  candidateId: "",
  companyId: "",
  finYearId: "",
  designationId: "",
  salary: "",
  candidateAddress: "",
  dateOfJoin: "",
  documentDate: "",
  remarks: "",
};

const OfferLetterJoining: React.FC = () => {
  const rights = usePageRights("offer-letter-joining");
  const queryClient = useQueryClient();

  const [form, setForm] = useState<FormState>(emptyForm);
  const [editingId, setEditingId] = useState<number | null>(null);

  // One page of offers from the server (both tabs list the same page); the stats count every offer.
  const list = useServerTable<OfferLetterRow>(["offer-letter"], "/api/offer-letter", { facet: "JoiningConfirmed" });
  const { isLoading, error } = list;
  const data = list.rows;

  const { data: candidateData } = useQuery({
    queryKey: ["candidate-master"],
    queryFn: getCandidates,
    staleTime: 60 * 1000,
  });

  const { data: companyData } = useQuery({
    queryKey: ["employee-company-options"],
    queryFn: getEmployeeCompanyOptions,
    staleTime: 5 * 60 * 1000,
  });

  const { data: templateData } = useQuery({
    queryKey: ["offer-letter-template"],
    queryFn: getOfferLetterTemplate,
    staleTime: 60 * 1000,
  });

  const rows: OfferLetterRow[] = Array.isArray(data) ? data : [];
  const allCandidates: CandidateRow[] = Array.isArray(candidateData) ? candidateData : [];
  const selectedCandidates = allCandidates.filter((c) => c.InterviewStatus === "Selected");
  const companies: EmployeeCompanyOption[] = Array.isArray(companyData) ? companyData : [];

  const selectedCandidate = allCandidates.find((c) => String(c.CandidateId) === form.candidateId) || null;

  const resetForm = () => {
    setForm(emptyForm);
    setEditingId(null);
  };

  const setField = (key: keyof FormState, value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["offer-letter"] });

  const handleEdit = (row: OfferLetterRow) => {
    setEditingId(row.OfferId);
    setForm({
      candidateId: String(row.CandidateId),
      companyId: row.CompanyId ? String(row.CompanyId) : "",
      finYearId: row.FinYearId ? String(row.FinYearId) : "",
      designationId: row.DesignationId ? String(row.DesignationId) : "",
      salary: row.Salary != null ? String(row.Salary) : "",
      candidateAddress: row.CandidateAddress || "",
      dateOfJoin: row.DateOfJoin ? row.DateOfJoin.slice(0, 10) : "",
      documentDate: row.DocumentDate ? row.DocumentDate.slice(0, 10) : "",
      remarks: row.Remarks || "",
    });
  };

  const handleDelete = async (row: OfferLetterRow) => {
    if (!window.confirm(`Delete offer letter "${row.DocNo}"?`)) return;
    try {
      const res = await deleteOfferLetter(row.OfferId);
      toast.success(res?.message || "Offer letter deleted");
      if (editingId === row.OfferId) resetForm();
      await refresh();
    } catch (err: any) {
      toast.error(err?.message || "Delete failed");
    }
  };

  const handleGenerate = (row: OfferLetterRow) => {
    if (!templateData?.Body) {
      toast.warning("There's no letter text yet. Write it in the Letter Body tab first.");
      return;
    }
    openGeneratedLetter(row, templateData.Body);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.candidateId) return toast.warning("Select the candidate.");
    if (!form.documentDate) return toast.warning("Pick the letter's date.");

    const payload = {
      CandidateId: Number(form.candidateId),
      CompanyId: form.companyId ? Number(form.companyId) : null,
      FinYearId: form.finYearId ? Number(form.finYearId) : null,
      DesignationId: form.designationId ? Number(form.designationId) : null,
      Salary: form.salary !== "" ? Number(form.salary) : null,
      CandidateAddress: form.candidateAddress?.trim() || null,
      DateOfJoin: form.dateOfJoin || null,
      DocumentDate: form.documentDate,
      Remarks: form.remarks?.trim() || null,
    };

    try {
      if (editingId) {
        await updateOfferLetter(editingId, payload);
        toast.success("Offer letter updated");
      } else {
        await addOfferLetter(payload);
        toast.success("Offer letter added");
      }
      resetForm();
      await refresh();
    } catch (err: any) {
      toast.error(err?.message || "Save failed");
    }
  };

  const toExport = (all: OfferLetterRow[]) => all.map((r) => ({
    docNo: r.DocNo,
    candidateName: r.CandidateName,
    companyName: r.CompanyName || "-",
    designationName: r.DesignationName || "-",
    finYearName: r.FinYearName || "-",
    salary: r.Salary ?? "",
    dateOfJoin: r.DateOfJoin ? r.DateOfJoin.slice(0, 10) : "",
    documentDate: r.DocumentDate ? r.DocumentDate.slice(0, 10) : "",
    remarks: r.Remarks || "",
  }));

  const totalOffers = list.page?.all ?? 0;
  const joinedCount = (list.page?.facets?.["true"] ?? 0) + (list.page?.facets?.["1"] ?? 0);
  const pager = list.page && <ServerPager page={list.page.page} pageSize={list.page.pageSize} total={list.page.total} onPageChange={list.setPage} onPageSizeChange={list.setPageSize} />;

  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Offers & Joining"]} />
      <HrPayrollShell title="Offers & Joining" subtitle="Generate offers for selected candidates and confirm joining" icon={DocumentText1}>
        {isLoading ? (
          <HrSkeleton rows={2} />
        ) : error ? (
          <HrError text="Couldn't load the offer letters." />
        ) : (
        <>
        <div className="mb-5">
          <HrStatStrip items={[
            { label: "Offer letters", value: totalOffers },
            { label: "Joined", value: joinedCount, tone: TONE.blue },
            { label: "Awaiting joining", value: totalOffers - joinedCount },
          ]} />
        </div>
        <Tabs defaultValue="offer">
          {/* The three parts as ruled tab cells, the open one underlined in ink. */}
          <TabsList className="!h-auto !bg-transparent !p-0 !rounded-none grid w-full grid-cols-1 sm:grid-cols-3 gap-0 mb-5 bg-card" style={{ border: HR_RULE }}>
            {([
              ["offer", "Offer letter", "Generate offers for selected candidates"],
              ["joining", "Joining", "Confirm each candidate's joining date"],
              ["body", "Letter body", "The template text used for offers"],
            ] as const).map(([v, label, hint], i) => (
              <TabsTrigger key={v} value={v} className={`group relative !justify-start !items-start !rounded-none !shadow-none bg-card px-4 py-3.5 text-left transition-colors data-[state=active]:!bg-primary/5 ${i ? "sm:border-l sm:border-foreground/20 border-t sm:border-t-0 border-foreground/20" : ""}`}>
                <span className="min-w-0">
                  <span className={`block ${HR_LBL} group-data-[state=active]:text-foreground`}>{label}</span>
                  <span className="block text-[0.6875rem] text-muted-foreground truncate mt-1 font-normal normal-case tracking-normal">{hint}</span>
                </span>
                <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-transparent group-data-[state=active]:bg-foreground" />
              </TabsTrigger>
            ))}
          </TabsList>

          {/* ── Offer Letter tab ── */}
          <TabsContent value="offer">
            <div className="space-y-6 mt-4">
              {(rights.canCreate || (editingId && rights.canEdit)) && (
                <form onSubmit={handleSubmit} className={hrCard}>
                  <div className="flex items-center justify-between gap-3 px-5 py-3.5" style={{ borderBottom: HR_RULE }}>
                    <h3 className={HR_HEAD}>{editingId ? "Edit offer letter" : "Generate offer letter"}</h3>
                    {editingId && (
                      <button type="button" onClick={resetForm} className={`${KEY_LINE} h-8 px-3`}>
                        <X size={12} /> Cancel edit
                      </button>
                    )}
                  </div>
                  <div className="p-5 space-y-5">

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className={labelCls}>Candidate * (Selected in Interview)</label>
                      <SearchableNativeSelect className={inputCls} value={form.candidateId} onChange={(e) => setField("candidateId", e.target.value)}>
                        <option value="">Select...</option>
                        {selectedCandidates.map((c) => (
                          <option key={c.CandidateId} value={c.CandidateId}>
                            {c.CandidateCode} — {c.CandidateName}
                          </option>
                        ))}
                      </SearchableNativeSelect>
                      {selectedCandidates.length === 0 && (
                        <p className="text-[0.6875rem] text-muted-foreground mt-1">No candidates marked "Selected" in Interview yet.</p>
                      )}
                    </div>
                    <div>
                      <label className={labelCls}>Document Number</label>
                      <div className={`${READONLY} ${editingId ? HR_NUM : ""}`}>{editingId ? rows.find((r) => r.OfferId === editingId)?.DocNo || "" : "Auto-generated on save"}</div>
                    </div>
                  </div>

                  {selectedCandidate && (
                    <div className="bg-card" style={{ border: "1px solid hsl(var(--foreground) / 0.25)" }}>
                      <p className={`${HR_LBL} px-4 py-2.5`} style={{ borderBottom: "1px solid hsl(var(--foreground) / 0.15)" }}>Candidate details</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2 px-4 py-3 text-xs">
                        {[
                          ["Contact", selectedCandidate.Contact || "—"],
                          ["Email", selectedCandidate.Email || "—"],
                          ["Qualification", selectedCandidate.Qualification || "—"],
                          ["Experience", selectedCandidate.Experience || "—"],
                          ["Expected Salary", selectedCandidate.ExpectedSalary != null ? `₹${Number(selectedCandidate.ExpectedSalary).toLocaleString("en-IN")}` : "—"],
                          ["Current Salary", selectedCandidate.CurrentSalary != null ? `₹${Number(selectedCandidate.CurrentSalary).toLocaleString("en-IN")}` : "—"],
                        ].map(([label, value]) => (
                          <div key={label} className="flex items-center justify-between gap-2 py-0.5" style={{ borderBottom: "1px solid hsl(var(--foreground) / 0.08)" }}>
                            <span className="text-muted-foreground">{label}</span>
                            <span className={`font-medium text-right truncate ${/Salary/.test(label) ? HR_NUM : ""}`}>{value}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                      <label className={labelCls}>Company</label>
                      <select className={inputCls} value={form.companyId} onChange={(e) => setField("companyId", e.target.value)}>
                        <option value="">Select...</option>
                        {companies.map((c) => (
                          <option key={c.id} value={c.id}>{c.label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={labelCls}>Designation</label>
                      <DesignationSelect value={form.designationId} onChange={(v) => setField("designationId", v)} />
                    </div>
                    <div>
                      <label className={labelCls}>Fin Year</label>
                      <FinYearSelect value={form.finYearId} onChange={(v) => setField("finYearId", v)} />
                    </div>
                    <div>
                      <label className={labelCls}>Salary</label>
                      <input type="number" className={inputCls} value={form.salary} onChange={(e) => setField("salary", e.target.value)} />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className={labelCls}>Date of Join</label>
                      <DateInput className={inputCls} value={form.dateOfJoin} onChange={(e) => setField("dateOfJoin", e.target.value)} />
                    </div>
                    <div>
                      <label className={labelCls}>Document Date *</label>
                      <DateInput className={inputCls} value={form.documentDate} onChange={(e) => setField("documentDate", e.target.value)} />
                    </div>
                  </div>

                  <div>
                    <label className={labelCls}>Candidate Address</label>
                    <textarea className={areaCls} rows={2} value={form.candidateAddress} onChange={(e) => setField("candidateAddress", e.target.value)} />
                  </div>

                  <div>
                    <label className={labelCls}>Remarks</label>
                    <textarea className={areaCls} rows={2} value={form.remarks} onChange={(e) => setField("remarks", e.target.value)} />
                  </div>

                  </div>
                  <div className="flex justify-end gap-2 px-5 py-3" style={{ borderTop: HR_RULE }}>
                    <button type="submit" className={`${KEY_INK} h-9 px-5`}>
                      {editingId ? "Update offer letter" : "Save offer letter"}
                    </button>
                  </div>
                </form>
              )}

              <div className={`${hrCard} overflow-hidden`}>
                <div className="flex items-center justify-between gap-3 px-5 py-3.5" style={{ borderBottom: HR_RULE }}>
                  <div className="flex items-baseline gap-2.5">
                    <h3 className={HR_HEAD}>Offer letter records</h3>
                    <span className={`${HR_NUM} text-[0.6875rem] text-muted-foreground`}>{list.page?.total ?? 0}</span>
                  </div>
                  <ExportMenu data={toExport(rows)} fetchData={async () => toExport(await getOfferLetters()) as unknown as Record<string, unknown>[]} columns={offerExportColumns} title="Offer Letter" filename="offer-letter" disabled={rows.length === 0} />
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr style={{ borderBottom: HR_RULE }}>
                        <th className={`${TH} text-left`}>Doc No</th>
                        <th className={`${TH} text-left`}>Candidate</th>
                        <th className={`${TH} text-left hidden sm:table-cell`}>Company</th>
                        <th className={`${TH} text-left hidden sm:table-cell`}>Fin Year</th>
                        <th className={`${TH} text-left`}>Date of Join</th>
                        <th className={`${TH} text-right`}>Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-foreground/15">
                      {rows.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-sm text-muted-foreground">No offer letters yet.</td>
                        </tr>
                      )}
                      {rows.map((r) => (
                        <tr key={r.OfferId} className="hover:bg-primary/5 transition-colors">
                          <td className={`px-4 py-2.5 text-xs ${HR_NUM}`}>{r.DocNo}</td>
                          <td className="px-4 py-2.5">
                            <div className="font-medium">{r.CandidateName}</div>
                            <div className={`text-[0.6875rem] text-muted-foreground ${HR_NUM}`}>{r.CandidateCode}</div>
                          </td>
                          <td className="px-4 py-2.5 hidden sm:table-cell">{r.CompanyName || "-"}</td>
                          <td className="px-4 py-2.5 hidden sm:table-cell">{r.FinYearName || "-"}</td>
                          <td className={`px-4 py-2.5 ${HR_NUM}`}>{r.DateOfJoin ? r.DateOfJoin.slice(0, 10) : "—"}</td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button onClick={() => handleGenerate(r)} className={ACT} title="Generate offer letter">
                                <Printer size={13} />
                              </button>
                              {rights.canEdit && (
                                <button onClick={() => handleEdit(r)} className={ACT} title="Edit">
                                  <Pencil size={13} />
                                </button>
                              )}
                              {rights.canDelete && (
                                <button onClick={() => handleDelete(r)} className={`${ACT} hover:text-destructive hover:border-destructive`} title="Delete">
                                  <Trash2 size={13} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {pager}
              </div>
            </div>
          </TabsContent>

          {/* ── Joining tab ── */}
          <TabsContent value="joining">
            <div className={`${hrCard} overflow-hidden mt-4`}>
              <div className="px-5 py-3.5" style={{ borderBottom: HR_RULE }}>
                <h3 className={HR_HEAD}>Joining</h3>
                <p className="text-[0.6875rem] text-muted-foreground mt-0.5">Confirm each candidate's actual date of joining</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr style={{ borderBottom: HR_RULE }}>
                      <th className={`${TH} text-left`}>Doc No</th>
                      <th className={`${TH} text-left`}>Candidate</th>
                      <th className={`${TH} text-left hidden sm:table-cell`}>Company</th>
                      <th className={`${TH} text-left hidden sm:table-cell`}>Offered Date</th>
                      <th className={`${TH} text-left`}>Actual Date of Joining</th>
                      <th className={`${TH} text-left hidden lg:table-cell`}>Remarks</th>
                      <th className={`${TH} text-left`}>Status</th>
                      {rights.canEdit && <th className={`${TH} text-right`}>Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-foreground/15">
                    {rows.length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-4 py-8 text-center text-sm text-muted-foreground">No offer letters yet — generate one first.</td>
                      </tr>
                    )}
                    {rows.map((r) => (
                      <JoiningRow key={r.OfferId} offer={r} canEdit={rights.canEdit} onSaved={refresh} />
                    ))}
                  </tbody>
                </table>
              </div>
                {pager}
            </div>
          </TabsContent>

          {/* ── Letter Body tab ── */}
          <TabsContent value="body">
            <LetterBodyTab canEdit={rights.canEdit} />
          </TabsContent>
        </Tabs>
        </>
        )}
      </HrPayrollShell>
    </>
  );
};

// Self-fetching -- see note on the same pattern in DesignationMaster/HolidayMaster.
const FinYearSelect: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => {
  const { data } = useQuery({
    queryKey: ["fin-year-options"],
    queryFn: getFinYears,
    staleTime: 5 * 60 * 1000,
  });
  const options = (Array.isArray(data) ? data : []) as any[];
  return (
    <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Select...</option>
      {options.map((fy) => (
        <option key={fy.FId} value={fy.FId}>{fy.FName}</option>
      ))}
    </select>
  );
};

// Self-fetching -- same pattern as FinYearSelect above.
const DesignationSelect: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => {
  const { data } = useQuery({
    queryKey: ["designation-master"],
    queryFn: getDesignations,
    staleTime: 5 * 60 * 1000,
  });
  const options = Array.isArray(data) ? data : [];
  return (
    <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Select...</option>
      {options.map((d) => (
        <option key={d.Id} value={d.Id}>{d.DesignationName}</option>
      ))}
    </select>
  );
};

export default OfferLetterJoining;
