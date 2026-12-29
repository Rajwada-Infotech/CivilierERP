import React from "react";
import { useServerTable } from "@/hooks/useServerTable";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ProfileAdd, DocumentText } from "iconsax-react";
import { Upload } from "lucide-react";
import { CandidateImportDialog } from "./CandidateImportDialog";
import { CandidateSheetSyncPanel } from "./CandidateSheetSyncPanel";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrError, HrSkeleton, HR_NUM } from "@/components/hrpayroll/HrUi";
import { KEY_LINE, KEY_RED, TONE } from "@/components/sheet/sheetParts";
import { SheetMark, type MarkTone } from "@/components/sheet/Sheet";
import {
  MasterPage,
  type DataChangeEvent,
  type RecordWithId,
  type FieldDef,
  type ColumnDef,
} from "@/components/MasterPage";
import type { ExportColumn } from "@/lib/export";
import {
  getCandidates,
  addCandidate,
  updateCandidate,
  deleteCandidate,
  updateCandidateInterviewStatus,
  type CandidateRow,
  type InterviewResult,
} from "@/api/candidateMasterApi";

// Interview Result can be set two ways -- directly here, or via the
// Interview page's own status sync (see backend/routes/interview.js) --
// both write the same CandidateMaster.InterviewStatus column, so it only
// ever needs these 3 states, plus "no result yet".
const INTERVIEW_RESULT_META: Record<string, { label: string; color: string; tone: MarkTone }> = {
  Selected: { label: "Selected", color: TONE.blue, tone: "done" },
  Rejected: { label: "Rejected", color: TONE.red, tone: "stopped" },
  "On Hold": { label: "Hold", color: TONE.ink, tone: "waiting" },
};

// Inline editable dropdown for the "Interview Result" column -- calls its
// own usePageRights so it can fall back to a read-only badge for viewers
// without needing canEdit threaded down from the parent column config.
const InterviewResultSelect: React.FC<{ candidateId: number; value: string }> = ({ candidateId, value }) => {
  const rights = usePageRights("candidate-master");
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: (status: InterviewResult) => updateCandidateInterviewStatus(candidateId, status),
    onSuccess: async () => {
      toast.success("Interview result updated");
      await queryClient.invalidateQueries({ queryKey: ["candidate-master"] });
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't update the interview result."),
  });

  const color = INTERVIEW_RESULT_META[value]?.color || TONE.graphite;

  if (!rights.canEdit) {
    if (!INTERVIEW_RESULT_META[value]) return <span className="text-xs text-muted-foreground">—</span>;
    return <SheetMark text={INTERVIEW_RESULT_META[value].label} tone={INTERVIEW_RESULT_META[value].tone} />;
  }

  return (
    <select
      value={value}
      disabled={mutation.isPending}
      onChange={(e) => {
        const next = e.target.value;
        if (next) mutation.mutate(next as InterviewResult);
      }}
      // In-row control: an h-8 square in the sheet's key type, outlined in the result's colour.
      className="h-8 px-2 border bg-card font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] outline-none"
      style={{ color, borderColor: color }}
    >
      <option value="">Select...</option>
      <option value="Selected">Selected</option>
      <option value="On Hold">Hold</option>
      <option value="Rejected">Rejected</option>
    </select>
  );
};

// ---- Resume storage: gzip-compress client-side before saving ---------------
// A stored resume string is either:
//  - the legacy plain data URI ("data:<mime>;base64,...") from before this
//    compression logic existed, or from a file gzip couldn't shrink, or
//  - "CZGZ1:<mime>|<base64-of-gzip-bytes>" when compression actually helped.
// Comparing compressed-vs-original size means a resume is never stored
// larger than the file the user picked.
const GZIP_MARKER = "CZGZ1:";

function fileToDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function readAllChunks(readable: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function compressFileForStorage(file: File): Promise<string> {
  const mimeType = file.type || "application/octet-stream";
  if (typeof CompressionStream === "undefined") {
    return fileToDataUri(file);
  }
  try {
    const original = new Uint8Array(await file.arrayBuffer());
    const cs = new CompressionStream("gzip");
    const writer = cs.writable.getWriter();
    writer.write(original as BufferSource);
    writer.close();
    const compressed = await readAllChunks(cs.readable);
    if (compressed.length < original.length) {
      return `${GZIP_MARKER}${mimeType}|${bytesToBase64(compressed)}`;
    }
  } catch {
    // fall through to the uncompressed data URI below
  }
  return fileToDataUri(file);
}

// Resolves a stored resume string into a URL the browser can open/download
// -- decompressing first when it's in the gzip-marker format, or using a
// legacy plain data URI as-is.
async function resolveResumeUrl(stored: string): Promise<string> {
  if (!stored.startsWith(GZIP_MARKER)) return stored;
  const rest = stored.slice(GZIP_MARKER.length);
  const sep = rest.indexOf("|");
  const mimeType = rest.slice(0, sep);
  const base64 = rest.slice(sep + 1);
  const ds = new DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  writer.write(base64ToBytes(base64) as BufferSource);
  writer.close();
  const original = await readAllChunks(ds.readable);
  const blob = new Blob([original as BlobPart], { type: mimeType });
  return URL.createObjectURL(blob);
}

// Read-only display for the server-generated Candidate ID (CAND-00001
// style) — same "(auto-generated on save)" placeholder pattern as
// Interview's Document Number field. formData._id is only present once
// MasterPage has seeded the form from an existing row (edit mode), so
// that's what distinguishes "show the real code" from "still unsaved".
const CandidateIdField: React.FC<{
  value: unknown;
  formData: Record<string, unknown>;
}> = ({ value, formData }) => (
  <div className={`w-full h-9 px-2.5 flex items-center border border-foreground/20 bg-foreground/5 text-sm text-muted-foreground ${formData._id ? HR_NUM : ""}`}>
    {formData._id ? (value as string) || "" : "Auto-generated on save"}
  </div>
);

// Resume upload for the "custom" FieldDef slot — stores a gzip-compressed
// (when smaller) blob + the original filename directly on the candidate
// record (same approach as Employee Master's Photo field), no separate
// attachment table needed for a single resume per candidate.
const ResumeField: React.FC<{
  value: unknown;
  onChange: (v: unknown) => void;
}> = ({ value, onChange }) => {
  const resume = (value as { name: string; stored: string } | null) || null;
  const inputId = "candidate-resume-input";
  const [opening, setOpening] = React.useState(false);

  const handleOpen = async () => {
    if (!resume) return;
    setOpening(true);
    try {
      const url = await resolveResumeUrl(resume.stored);
      window.open(url, "_blank", "noreferrer");
      if (url.startsWith("blob:")) setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      toast.error("Couldn't open the resume.");
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="flex items-center gap-3">
      {resume ? (
        <button
          type="button"
          onClick={handleOpen}
          disabled={opening}
          className={`${KEY_LINE} h-9 px-3 max-w-[220px] normal-case tracking-normal`}
        >
          <DocumentText size={13} className="shrink-0" /> <span className="truncate">{opening ? "Opening…" : resume.name}</span>
        </button>
      ) : (
        <span className="text-xs text-muted-foreground">No resume uploaded</span>
      )}
      <label
        htmlFor={inputId}
        className={`${KEY_LINE} h-9 px-3 cursor-pointer`}
      >
        {resume ? "Replace" : "Upload Resume"}
      </label>
      {resume && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className={`${KEY_RED} h-9 px-3`}
        >
          Remove
        </button>
      )}
      <input
        id={inputId}
        type="file"
        accept=".pdf,.doc,.docx"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          if (file.size > 5 * 1024 * 1024) {
            toast.warning("Choose a resume file under 5 MB.");
            return;
          }
          const stored = await compressFileForStorage(file);
          onChange({ name: file.name, stored });
          e.target.value = "";
        }}
      />
    </div>
  );
};

const mapRow = (r: CandidateRow): RecordWithId => ({
  _id: String(r.CandidateId),
  candidateCode: r.CandidateCode,
  candidateName: r.CandidateName,
  contact: r.Contact || "",
  email: r.Email || "",
  qualification: r.Qualification || "",
  experience: r.Experience || "",
  expectedSalary: r.ExpectedSalary ?? "",
  currentSalary: r.CurrentSalary ?? "",
  noticePeriod: r.NoticePeriod || "",
  resume: r.ResumeBase64 ? { name: r.ResumeFileName || "resume", stored: r.ResumeBase64 } : null,
  interviewStatus: r.InterviewStatus || "",
  remarks: r.Remarks || "",
  isActive: Boolean(r.IsActive),
});

const toPayload = (r: Record<string, any>) => {
  const resume = r.resume as { name: string; stored: string } | null;
  return {
    CandidateCode: r.candidateCode?.trim() || "",
    CandidateName: r.candidateName?.trim() || "",
    Contact: r.contact?.trim() || null,
    Email: r.email?.trim() || null,
    Qualification: r.qualification?.trim() || null,
    Experience: r.experience?.trim() || null,
    ExpectedSalary: r.expectedSalary !== "" && r.expectedSalary != null ? Number(r.expectedSalary) : null,
    CurrentSalary: r.currentSalary !== "" && r.currentSalary != null ? Number(r.currentSalary) : null,
    NoticePeriod: r.noticePeriod?.trim() || null,
    ResumeFileName: resume?.name || null,
    ResumeBase64: resume?.stored || null,
    InterviewStatus: r.interviewStatus || null,
    Remarks: r.remarks?.trim() || null,
    IsActive: r.isActive !== false,
  };
};

const fields: FieldDef[] = [
  {
    name: "candidateCode",
    label: "Candidate ID",
    type: "custom",
    render: (p) => <CandidateIdField value={p.value} formData={p.formData} />,
  },
  { name: "candidateName", label: "Name", type: "text", nameCase: "person", required: true },
  { name: "contact", label: "Contact", type: "text" },
  { name: "email", label: "Email", type: "text" },
  { name: "qualification", label: "Qualification", type: "text" },
  { name: "experience", label: "Experience", type: "text", placeholder: "e.g. 3 years 6 months" },
  { name: "expectedSalary", label: "Expected Salary", type: "number" },
  { name: "currentSalary", label: "Current Salary", type: "number" },
  { name: "noticePeriod", label: "Notice Period", type: "text", placeholder: "e.g. 30 days / Immediate" },
  { name: "resume", label: "Resume", type: "custom", fullWidth: true, render: (p) => <ResumeField value={p.value} onChange={p.onChange} /> },
  { name: "remarks", label: "Remarks", type: "textarea", fullWidth: true },
  { name: "isActive", label: "Status", type: "toggle", defaultValue: true },
];

const columns: ColumnDef[] = [
  { key: "candidateCode", label: "Candidate ID" },
  { key: "candidateName", label: "Name" },
  { key: "contact", label: "Contact", hideOnMobile: true },
  { key: "email", label: "Email", hideOnMobile: true },
  { key: "experience", label: "Experience", hideOnMobile: true },
  { key: "interviewStatus", label: "Interview Result", sortable: false },
  { key: "isActive", label: "Status" },
];

const columnRenderers: Record<string, (value: unknown, row: RecordWithId) => React.ReactNode> = {
  candidateCode: (value) => <span className={HR_NUM}>{String(value ?? "")}</span>,
  interviewStatus: (value, row) => (
    <InterviewResultSelect candidateId={Number(row._id)} value={(value as string) || ""} />
  ),
};

const exportColumns: ExportColumn[] = [
  { header: "Candidate ID", accessor: "candidateCode" },
  { header: "Name", accessor: "candidateName" },
  { header: "Contact", accessor: "contact" },
  { header: "Email", accessor: "email" },
  { header: "Qualification", accessor: "qualification" },
  { header: "Experience", accessor: "experience" },
  { header: "Expected Salary", accessor: "expectedSalary" },
  { header: "Current Salary", accessor: "currentSalary" },
  { header: "Notice Period", accessor: "noticePeriod" },
  { header: "Interview Result", accessor: "interviewStatus" },
  { header: "Remarks", accessor: "remarks" },
  { header: "Status", accessor: "isActive" },
];

const CandidateMaster: React.FC = () => {
  const rights = usePageRights("candidate-master");
  const queryClient = useQueryClient();
  const [importOpen, setImportOpen] = React.useState(false);

  // One page at a time from the server (search / sort / Active–Inactive there). Pickers elsewhere still load the full list.
  const list = useServerTable<CandidateRow>(["candidate-master"], "/api/candidate-master");
  const { isLoading, error } = list;
  const data = list.rows;

  const rows: CandidateRow[] = Array.isArray(data) ? data : [];
  const mappedData: RecordWithId[] = rows.map(mapRow);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["candidate-master"] });

  const handleDataEvent = async (event: DataChangeEvent) => {
    try {
      if (event.action === "add") {
        await addCandidate(toPayload(event.record));
        toast.success("Candidate added");
      }
      if (event.action === "update") {
        await updateCandidate(Number(event.id), toPayload(event.record));
        toast.success("Candidate updated");
      }
      if (event.action === "delete") {
        const res = await deleteCandidate(Number(event.id));
        toast.success(res?.message || "Candidate deleted!");
      }
      await refresh();
    } catch (err: any) {
      toast.error(err.message || "Operation failed");
    }
  };

  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Setup", "Candidates"]} />
      <HrPayrollShell title="Candidates" subtitle="Recruitment pipeline & interview tracking" icon={ProfileAdd}
        action={rights.canCreate ? (
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-semibold border border-foreground/40 hover:bg-muted whitespace-nowrap"
            >
              <Upload size={13} /> Import Excel / Google Sheet
            </button>
          ) : null}
      >
        <CandidateSheetSyncPanel canEdit={rights.canCreate} />
        {isLoading ? (
          <HrSkeleton />
        ) : error ? (
          <HrError text="Couldn't load the candidates." />
        ) : (
        <MasterPage
          title="Candidate"
          canCreate={rights.canCreate}
          canEdit={rights.canEdit}
          canDelete={rights.canDelete}
          fields={fields}
          columns={columns}
          columnRenderers={columnRenderers}
          initialData={mappedData}
          server={list.server}
          onDataEvent={handleDataEvent}
          exportConfig={{
            title: "Candidate Master",
            filename: "candidate-master",
            columns: exportColumns,
            fetchAll: async () => (await getCandidates()).map(mapRow) as unknown as Record<string, unknown>[],
          }}
          viewConfig={{
            title: "Candidate Details",
            fields: [
              { key: "candidateCode", label: "Candidate ID" },
              { key: "candidateName", label: "Name" },
              { key: "contact", label: "Contact" },
              { key: "email", label: "Email" },
              { key: "qualification", label: "Qualification" },
              { key: "experience", label: "Experience" },
              { key: "expectedSalary", label: "Expected Salary" },
              { key: "currentSalary", label: "Current Salary" },
              { key: "noticePeriod", label: "Notice Period" },
              { key: "interviewStatus", label: "Interview Result" },
              { key: "remarks", label: "Remarks" },
              { key: "isActive", label: "Status" },
            ],
          }}
        />
        )}
        <CandidateImportDialog open={importOpen} onClose={() => setImportOpen(false)} />
      </HrPayrollShell>
    </>
  );
};

export default CandidateMaster;
