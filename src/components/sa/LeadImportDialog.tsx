import React, { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, ArrowRight, Check, CheckCircle2, Download, GitCompare, Loader2, Pencil, RefreshCw, Search, Sparkles, Upload } from "lucide-react";
import { toast } from "sonner";
import type { FieldDef } from "@/components/MasterPage";
import { refreshSa } from "@/hooks/useLeadActivities";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { buildWorkbook, downloadBlob, type XlsxCell } from "@/lib/xlsxBook";
import {
  ImportFrame, ImportSourceStep, MappingTable, RowEditModal, StatBadge, VisualDiffModal, excelCol, exportNotImported, useSheetSource,
  type ImportField,
} from "@/pages/CRM/CrmCustomerImportDialog";

const API = "/api/sa/lead-import";

type Meta = { fields: ImportField[]; joined: string[]; fillable: string[]; batch: number };
type Match = { id: number; leadUid: string; name: string; status: string; current?: Record<string, string> };
type Row = {
  rowNo: number;
  status: "new" | "existing" | "repeat" | "error";
  reason?: string;
  mobile?: string;
  data: Record<string, string>;
  warnings?: string[];
  match?: Match | null;
};
type RunResult = { rowNo: number; status: "added" | "existing" | "repeat" | "error"; reason?: string; leadUid?: string; noted?: boolean; filled?: boolean };
type Outcome = "added" | "noted" | "filled" | "skipped" | "failed";
type Done = { rowNo: number; name: string; outcome: Outcome; reason?: string; leadUid?: string };
type ExistingMode = "note" | "fill" | "skip";

const STATUS_BADGE: Record<Row["status"], { text: string; cls: string }> = {
  new: { text: "New", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300" },
  existing: { text: "Existing", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" },
  repeat: { text: "Duplicate", cls: "bg-orange-100 text-orange-800 dark:bg-orange-950/40 dark:text-orange-300" },
  error: { text: "Error", cls: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300 font-semibold" },
};
const OUTCOME_BADGE: Record<Outcome, { text: string; cls: string }> = {
  added: { text: "Added", cls: STATUS_BADGE.new.cls },
  noted: { text: "Enquired again", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300" },
  filled: { text: "Filled in", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300" },
  skipped: { text: "Skipped", cls: STATUS_BADGE.existing.cls },
  failed: { text: "Failed", cls: STATUS_BADGE.error.cls },
};

const EXISTING_CHOICES: { key: ExistingMode; title: string; text: string }[] = [
  { key: "note", title: "1. Note that they enquired again", text: "Adds an \"enquired again\" note to their lead with a follow-up due today. A Lost lead is opened again." },
  { key: "fill", title: "2. Fill in their blank details only", text: "Only fills details that are empty on their lead. Leads that are closed, in CRM or someone else's are not touched." },
  { key: "skip", title: "3. Leave existing leads as they are", text: "Matched leads are not touched; only brand-new leads are added. Best for old lists." },
];

const smallKey = "px-2.5 py-1 rounded-lg border border-border hover:bg-muted text-muted-foreground font-medium text-xs";
const mainKey = "btn-module inline-flex items-center gap-1.5 text-white text-xs font-semibold px-5 py-2 rounded-xl disabled:opacity-40 transition-all shadow-sm";
const selectCls = "w-full text-xs border border-border rounded-lg px-3 py-2 bg-background";

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetchWithAuth(`${API}${path}`, { method: "POST", body: JSON.stringify(body) });
  if (!res.ok) throw await failure(res, "The server didn't accept this request. Please try again.");
  return res.json();
}

const optionsOf = async (f: FieldDef) => (f.asyncOptions ? f.asyncOptions() : (f.options ?? []).map((o) => ({ value: o, label: o })));

const SelectOptions: React.FC<{ field: FieldDef }> = ({ field }) => {
  const { data = [] } = useQuery({ queryKey: ["lead-import-options", field.name], queryFn: () => optionsOf(field), staleTime: 5 * 60_000 });
  return <>{data.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</>;
};

/** A mobile twice in the file: only its first row counts. Worked out again after every correction. */
function markRepeats(rows: Row[]): Row[] {
  const first = new Map<string, number>();
  return rows.map((r) => {
    const status = r.status === "repeat" ? (r.match ? "existing" : "new") : r.status;
    if (status === "error" || !r.mobile) return { ...r, status };
    const at = first.get(r.mobile);
    if (at !== undefined) return { ...r, status: "repeat", reason: `Same mobile as row ${at} in this file` };
    first.set(r.mobile, r.rowNo);
    return { ...r, status, reason: status === "new" ? undefined : r.reason };
  });
}

async function downloadTemplate(fields: ImportField[], listFields: FieldDef[]) {
  const header = fields.map((f) => ({ v: `${f.label}${f.required ? " *" : ""}`, s: f.required ? "required" : "header" }) as XlsxCell);
  const sample: Record<string, string> = {
    CustomerName: "Rahul Sharma", Mobile: "9830012345", AltMobile: "9830099999", Email: "rahul.sharma@example.com", CustomerRemarks: "Wants a site visit on Sunday",
    PreferredLocation: "Salt Lake", BudgetMin: "50 lakh", BudgetMax: "75 lakh", CapturedAt: "15/08/2026",
  };
  const lists = (await Promise.all(listFields.map(async (lf) => {
    const at = fields.findIndex((f) => f.key === lf.name);
    // Excel takes a typed list of up to 255 characters, and no commas inside a choice.
    const text = (await optionsOf(lf)).map((o) => o.value).filter((v) => !/[",]/.test(v)).join(",");
    return at >= 0 && text && text.length <= 250 ? [{ sqref: `${excelCol(at)}2:${excelCol(at)}1000`, formula: `"${text}"` }] : [];
  }))).flat();
  const widths = fields.map((f) => Math.min(Math.max(f.label.length + 6, 16), 34));
  const columnStyles = fields.map(() => "text" as const); // text, so Excel can't shorten a mobile or swap a date
  const notes = [
    "1. Fill in the 'Leads' sheet, one enquiry per row, starting from row 2.",
    "2. Mobile is mandatory. A mobile that is already a lead is not added again.",
    "3. Two numbers in one cell ('9830012345 / 9830099999') are split into Mobile and Other mobile.",
    "4. Budgets can be written as 5000000, 50 lakh, 1.2 cr or 50-75 lakh.",
    "5. Dates: DD/MM/YYYY or YYYY-MM-DD. Example: 15/08/2026.",
    "6. Add any other column you like: it is kept in the lead's remarks.",
  ];
  await downloadBlob(await buildWorkbook([
    { name: "Leads", rows: [header, ...Array.from({ length: 150 }, () => fields.map(() => ""))], widths, columnStyles, freezeBelowRow: 2, lists },
    { name: "Sample Data", rows: [header, fields.map((f) => sample[f.key] ?? "")], widths, columnStyles, freezeBelowRow: 2 },
    {
      name: "Field Guide", widths: [28, 12, 60, 60], freezeBelowRow: 2,
      rows: [
        ["Field Name", "Required?", "Format / Rules", "Headings it is recognised by"].map((v) => ({ v, s: "header" }) as XlsxCell),
        ...fields.map((f) => [f.label, f.required ? "YES" : "Optional", f.description ?? "", (f.aliases ?? []).slice(0, 8).join(", ")]),
      ],
    },
    { name: "Instructions", widths: [100], rows: [[{ v: "Civilier ERP — Lead Bulk Import Template", s: "title" }], ...notes.map((v) => [{ v, s: "note" }] as XlsxCell[])] },
  ]), "Civilier_Lead_Import_Template.xlsx");
}

interface Props {
  onClose: () => void;
  /** The lead form's own source fields (How they came, Platform, Campaign, Ad, Channel Partner) — same options as adding one lead. */
  sourceFields: FieldDef[];
  /** Lead fields whose choices become dropdowns in the template. */
  listFields: FieldDef[];
  /** May change existing leads: needed to fill in their blank details. */
  canEdit: boolean;
}

/** Sales Automation → Leads → Import: the customer import's window and steps, for leads from Meta, Google, a portal or any sheet. */
export const LeadImportDialog: React.FC<Props> = ({ onClose, sourceFields, listFields, canEdit }) => {
  const qc = useQueryClient();
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [remembered, setRemembered] = useState(false);
  const [origin, setOrigin] = useState<Record<string, string>>({});
  const [sendWelcome, setSendWelcome] = useState(false);
  const [distributeNow, setDistributeNow] = useState(false);
  const [existing, setExisting] = useState<ExistingMode>("note");
  const [rows, setRows] = useState<Row[]>([]);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState<"all" | "warnings" | Row["status"]>("all");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Row | null>(null);
  const [comparing, setComparing] = useState<Row | null>(null);
  const [done, setDone] = useState<Done[]>([]);
  const [busy, setBusy] = useState<"" | "matching" | "checking" | "saving" | "importing">("");
  const [progress, setProgress] = useState("");
  const latest = useRef(0);

  const { data: meta, error: metaError } = useQuery({
    queryKey: ["lead-import-fields"],
    queryFn: async (): Promise<Meta> => {
      const r = await fetchWithAuth(`${API}/fields`);
      if (!r.ok) throw await failure(r, "Couldn't load the import fields");
      return r.json();
    },
  });
  const fields = useMemo(() => meta?.fields ?? [], [meta]);
  const leadFields = useMemo(() => fields.filter((f) => !meta?.joined.includes(f.key) && !f.key.startsWith("__")), [fields, meta]);

  const matchColumns = async (headings: string[], fresh = false) => {
    const turn = ++latest.current;
    setBusy("matching");
    try {
      const m = await post<{ mapping: Record<string, string>; source: Record<string, string> | null; remembered: boolean }>("/mapping", { headings, fresh });
      if (turn !== latest.current) return;
      setMapping(m.mapping);
      setRemembered(m.remembered);
      if (m.source) setOrigin(Object.fromEntries(Object.entries(m.source).map(([k, v]) => [k, String(v)])));
    } catch (e) {
      if (turn === latest.current) toast.error((e as Error).message);
    } finally {
      if (turn === latest.current) setBusy("");
    }
  };

  const source = useSheetSource({
    fields,
    onHeaders: (h) => { setRows([]); setMapping({}); matchColumns(h); },
    onReset: () => { setRows([]); setDone([]); setMapping({}); setOrigin({}); },
  });
  const { headers, rawRows, headerRowIdx, sampleRows, file, sourceType } = source;
  const fileName = file?.name || (sourceType === "paste" ? "a pasted table" : "a web sheet");
  const mobileMapped = Object.values(mapping).includes("Mobile");
  const batch = meta?.batch ?? 0;

  const mapColumn = (i: number, field: string) => setMapping((m) => {
    const next = { ...m };
    // One column fills one field; only "Add to remarks" takes several.
    if (field && !field.startsWith("__")) Object.keys(next).forEach((h) => { if (next[h] === field) delete next[h]; });
    if (field) next[headers[i]] = field; else delete next[headers[i]];
    return next;
  });

  /** Checked rows go back under the field names, so corrections made here are what is saved. */
  const asRows = (list: Row[]) => {
    const keys = leadFields.map((f) => f.key);
    return { headings: keys, mapping: Object.fromEntries(keys.map((k) => [k, k])), rows: list.map((r) => keys.map((k) => r.data[k] ?? "")), rowNos: list.map((r) => r.rowNo) };
  };

  const check = async () => {
    const lines = rawRows.map((cells, i) => ({ cells, rowNo: i + 1 })).slice(headerRowIdx + 1).filter((l) => l.cells.some((c) => String(c ?? "").trim()));
    if (!lines.length) { toast.warning("No lead rows found under the heading row."); return; }
    setBusy("checking");
    try {
      const out: Row[] = [];
      for (let i = 0; i < lines.length; i += batch) {
        setProgress(`Checking ${i} of ${lines.length}…`);
        const part = lines.slice(i, i + batch);
        const r = await post<{ results: Row[] }>("/run", { headings: headers, mapping, rows: part.map((l) => l.cells), rowNos: part.map((l) => l.rowNo), source: origin, distributeNow, dryRun: true });
        out.push(...r.results);
      }
      setRows(markRepeats(out));
      setExcluded(new Set());
      setFilter("all");
      setSearch("");
      setStep(3);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(""); setProgress("");
    }
  };

  const saveEdit = async (data: Record<string, string>) => {
    if (!editing) return;
    setBusy("saving");
    try {
      const r = await post<{ results: Row[] }>("/run", { ...asRows([{ ...editing, data }]), source: origin, distributeNow, dryRun: true });
      setRows((all) => markRepeats(all.map((x) => (x.rowNo === editing.rowNo ? r.results[0] : x))));
      setEditing(null);
      if (r.results[0].status === "error") toast.warning(`Row ${editing.rowNo}: ${r.results[0].reason}`);
      else toast.success(`Row ${editing.rowNo} corrected and checked again.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  const included = useMemo(() => rows.filter((r) => !excluded.has(r.rowNo)), [rows, excluded]);
  const toAdd = included.filter((r) => r.status === "new");
  const toTouch = existing === "skip" ? [] : included.filter((r) => r.status === "existing");
  const count = (s: Row["status"]) => rows.filter((r) => r.status === s).length;

  const runImport = async () => {
    const send = [...toAdd, ...toTouch].sort((a, b) => a.rowNo - b.rowNo);
    const byRow = new Map(rows.map((r) => [r.rowNo, r]));
    const nameOf = (n: number) => byRow.get(n)?.data.CustomerName || byRow.get(n)?.mobile || "";
    const out: Done[] = included.filter((r) => !send.includes(r)).map((r) => ({
      rowNo: r.rowNo, name: nameOf(r.rowNo), outcome: r.status === "error" ? "failed" : "skipped", reason: r.reason, leadUid: r.match?.leadUid,
    }));
    let distributed = 0;
    setBusy("importing");
    for (let i = 0; i < send.length; i += batch) {
      setProgress(`Importing ${i} of ${send.length}…`);
      const part = send.slice(i, i + batch);
      try {
        const r = await post<{ results: RunResult[]; distributed: number }>("/run", {
          ...asRows(part), source: origin, existing, sendWelcome, distributeNow, fileName, dryRun: false, remember: { headings: headers, mapping },
        });
        distributed += r.distributed ?? 0;
        out.push(...r.results.map((x): Done => ({
          rowNo: x.rowNo, name: nameOf(x.rowNo), reason: x.reason, leadUid: x.leadUid,
          outcome: x.status === "added" ? "added" : x.status === "error" ? "failed" : x.noted ? "noted" : x.filled ? "filled" : "skipped",
        })));
      } catch (e) {
        const why = `${(e as Error).message} Import this row again; a lead that was already added won't be added twice.`;
        out.push(...send.slice(i).map((r): Done => ({ rowNo: r.rowNo, name: nameOf(r.rowNo), outcome: "failed", reason: why })));
        toast.error((e as Error).message);
        break;
      }
    }
    const added = out.filter((d) => d.outcome === "added").length;
    setDone(out.sort((a, b) => a.rowNo - b.rowNo));
    setBusy(""); setProgress("");
    setStep(4);
    toast.success(`${added} lead${added === 1 ? "" : "s"} added${distributeNow ? ` · ${distributed} handed to team leads` : ""}`);
    if (distributeNow && added > distributed) {
      toast.warning(`${added - distributed} not handed out — no active distribution rule covers them. Set one up in Lead Distribution, or hand them out there.`);
    }
    refreshSa(qc);
  };

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => (filter === "all" || (filter === "warnings" ? !!r.warnings?.length : r.status === filter))
      && (!q || String(r.rowNo) === q || [...Object.values(r.data), r.reason, r.match?.leadUid, r.match?.name].some((v) => String(v ?? "").toLowerCase().includes(q))));
  }, [rows, filter, search]);

  const keepOnly = (s: Row["status"]) => setExcluded(new Set(rows.filter((r) => r.status !== s).map((r) => r.rowNo)));
  const leaveOut = (s: Row["status"]) => setExcluded((x) => new Set([...x, ...rows.filter((r) => r.status === s).map((r) => r.rowNo)]));
  const toggle = (n: number) => setExcluded((x) => { const next = new Set(x); if (!next.delete(n)) next.add(n); return next; });
  const doneCount = (...o: Outcome[]) => done.filter((d) => o.includes(d.outcome)).length;
  const labelled = (keys: string[]) => leadFields.filter((f) => keys.includes(f.key)).map((f) => ({ key: f.key, label: f.label }));
  const budget = (r: Row) => [r.data.BudgetMin, r.data.BudgetMax].filter(Boolean).map((v) => `₹${Number(v).toLocaleString("en-IN")}`).join(" – ");

  return (
    <ImportFrame
      label="Import leads"
      subtitle="From Meta, Google Ads, a property portal, an Excel or CSV file, or a copied table. Every row is checked first — nothing is saved until you confirm."
      step={step}
      busy={!!busy && busy !== "matching"}
      onTemplate={() => (meta ? downloadTemplate(leadFields, listFields).catch(() => toast.error("Couldn't make the template. Please try again.")) : undefined)}
      onBack={() => setStep((n) => (n - 1) as 1 | 2 | 3)}
      onClose={onClose}
      primary={
        <>
          {progress && <span className="text-xs text-muted-foreground tabular-nums">{progress}</span>}
          {step === 1 && (
            <button type="button" disabled={rawRows.length < 2 || !!busy} onClick={() => setStep(2)} className={mainKey}>
              {busy === "matching" && <Loader2 size={13} className="animate-spin" />} Next: Map Columns <ArrowRight size={13} />
            </button>
          )}
          {step === 2 && (
            <button type="button" disabled={!mobileMapped || !!busy} onClick={check} className={mainKey}>
              {busy === "checking" ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} Check rows
            </button>
          )}
          {step === 3 && (
            <button type="button" disabled={!!busy || !(toAdd.length + toTouch.length)} onClick={runImport} className={mainKey}>
              {busy === "importing" ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
              {toAdd.length + toTouch.length ? `Import ${toAdd.length} new${toTouch.length ? ` + ${toTouch.length} existing` : ""}` : "Nothing to import"}
            </button>
          )}
          {step === 4 && <button type="button" onClick={onClose} className={mainKey}>Done & View Leads</button>}
        </>
      }
      overlays={
        <>
          {comparing?.match?.current && (
            <VisualDiffModal
              rowNo={comparing.rowNo}
              matched={<>Lead <strong className="text-foreground">{comparing.match.leadUid}</strong> ({comparing.match.name || "no name"}) via Mobile</>}
              current={{ ...comparing.match.current, CustomerName: comparing.match.name }}
              incoming={comparing.data}
              fields={labelled(["Mobile", ...(meta?.fillable ?? [])])}
              onClose={() => setComparing(null)}
            />
          )}
          {editing && (
            <RowEditModal
              rowNo={editing.rowNo}
              data={editing.data}
              saving={busy === "saving"}
              fields={leadFields.map((f) => ({ key: f.key, label: `${f.label}${f.required ? " *" : ""}`, wide: f.key === "CustomerName" || f.key === "CustomerRemarks" }))}
              onSave={saveEdit}
              onClose={() => setEditing(null)}
            />
          )}
        </>
      }
    >
      {!meta && (metaError
        ? <p className="text-sm text-destructive">{(metaError as Error).message}</p>
        : <Loader2 size={20} className="animate-spin text-muted-foreground mx-auto" />)}

      {/* STEP 1: where the leads come from */}
      {meta && step === 1 && (
        <ImportSourceStep source={source} noun="lead" pasteExample={"Name\tMobile\tEmail\tBudget\nRahul Sharma\t9830012345\trahul@example.com\t50 lakh"}>
          <p className="text-xs text-muted-foreground self-center">
            Leads Center, Google Ads, LinkedIn and portal exports are recognised by their headings. The next step shows every column, so you can check and change any.
          </p>
        </ImportSourceStep>
      )}

      {/* STEP 2: columns, and where the whole file came from */}
      {step === 2 && (
        <div className="space-y-6">
          <div className="flex items-center justify-between flex-wrap gap-3 p-4 rounded-xl border border-border bg-muted/20">
            <div>
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2"><Sparkles size={16} className="text-primary" /> Match the columns</h3>
              <p className="text-xs text-muted-foreground">
                {remembered ? "Matched the way you did last time for this kind of file." : "Matched by name — check and change any."} Columns set to "Add to remarks" are kept in the lead's remarks.
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`text-xs px-2.5 py-1 rounded-full font-medium border ${mobileMapped
                ? "bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-300"
                : "bg-red-50 text-red-800 border-red-300 dark:bg-red-950/40 dark:text-red-300"}`}>
                {mobileMapped ? "✓ Mobile column mapped" : "⚠ Choose which column holds the mobile number"}
              </span>
              <span className="text-xs px-2.5 py-1 rounded-full bg-muted font-medium text-muted-foreground">{Object.keys(mapping).length} of {headers.length} mapped</span>
              <button type="button" disabled={!!busy} onClick={() => matchColumns(headers, true)} className={`${smallKey} inline-flex items-center gap-1.5`}><RefreshCw size={12} /> Auto-Map All</button>
              <button type="button" onClick={() => setMapping({})} className={smallKey}>Clear All</button>
            </div>
          </div>

          <MappingTable headers={headers} sampleRows={sampleRows} fields={fields} valueOf={(i) => mapping[headers[i]] ?? ""} onMap={mapColumn} target="Lead" mainKeys={["Mobile"]} />

          <div className="rounded-xl border border-border p-4 bg-muted/10 space-y-3">
            <h4 className="text-xs font-semibold text-foreground">Where these leads came from</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {sourceFields.map((f) => (
                <label key={f.name} className="block">
                  <span className="text-xs text-muted-foreground block mb-1">{f.label}</span>
                  <select className={selectCls} value={origin[f.name] ?? ""} onChange={(e) => setOrigin((o) => ({ ...o, [f.name]: e.target.value }))}>
                    <option value="">—</option>
                    <SelectOptions field={f} />
                  </select>
                </label>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input type="checkbox" checked={sendWelcome} onChange={(e) => setSendWelcome(e.target.checked)} />
              Send each new lead the welcome message (leave off for old lists)
            </label>
            <label className="flex items-center gap-2 text-xs text-foreground">
              <input type="checkbox" checked={distributeNow} onChange={(e) => setDistributeNow(e.target.checked)} />
              Hand the new leads to team leads now, by your distribution rules
            </label>
          </div>
        </div>
      )}

      {/* STEP 3: every row as it will be saved */}
      {step === 3 && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
            <StatBadge label="Total Rows" value={rows.length} active={filter === "all"} onClick={() => setFilter("all")} />
            <StatBadge label="New Leads" value={count("new")} tone="good" active={filter === "new"} onClick={() => setFilter("new")} />
            <StatBadge label="Existing Matches" value={count("existing")} tone="warn" active={filter === "existing"} onClick={() => setFilter("existing")} />
            <StatBadge label="File Duplicates" value={count("repeat")} tone="warn" active={filter === "repeat"} onClick={() => setFilter("repeat")} />
            <StatBadge label="Errors" value={count("error")} tone={count("error") ? "bad" : "good"} active={filter === "error"} onClick={() => setFilter("error")} />
            <StatBadge label="Warnings" value={rows.filter((r) => r.warnings?.length).length} tone="info" active={filter === "warnings"} onClick={() => setFilter("warnings")} />
          </div>

          <div className="rounded-xl border border-border p-4 bg-muted/20 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">People who are already leads ({count("existing")} found)</h4>
              <div className="flex gap-2 flex-wrap">
                <button type="button" onClick={() => keepOnly("new")} className={smallKey}>Select Only New</button>
                <button type="button" onClick={() => keepOnly("existing")} className={smallKey}>Select Only Existing</button>
                {count("error") > 0 && <button type="button" onClick={() => leaveOut("error")} className={smallKey}>Exclude All Errors ({count("error")})</button>}
                {count("repeat") > 0 && <button type="button" onClick={() => leaveOut("repeat")} className={smallKey}>Exclude In-File Duplicates</button>}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {EXISTING_CHOICES.map((c) => (
                <button key={c.key} type="button" onClick={() => setExisting(c.key)} aria-pressed={existing === c.key} disabled={c.key === "fill" && !canEdit}
                  title={c.key === "fill" && !canEdit ? "Needs the Edit right on Leads" : undefined}
                  className={`p-3 rounded-xl border text-left transition-all disabled:opacity-50 ${existing === c.key ? "border-primary bg-primary/10 text-primary shadow-xs" : "border-border bg-background hover:bg-muted/50 text-foreground"}`}>
                  <span className="font-semibold block text-xs">{c.title}</span>
                  <span className="text-[0.6875rem] text-muted-foreground block mt-0.5">{c.text}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[240px]">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, phone, email, or row number…"
                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-xl border border-border bg-background" />
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs text-muted-foreground">
                {toAdd.length} new lead{toAdd.length === 1 ? "" : "s"} to add{toTouch.length ? ` · ${toTouch.length} existing to ${existing === "fill" ? "fill in" : "note"}` : ""} · errors and duplicates are not saved ({excluded.size} excluded by you)
              </span>
              <button type="button" onClick={() => setExcluded(new Set())} className={smallKey}>Include All</button>
            </div>
          </div>

          <div className="rounded-xl border border-border max-h-[380px] overflow-auto">
            <table className="w-full min-w-[56rem] text-xs">
              <thead className="sticky top-0 bg-muted text-muted-foreground border-b border-border z-10">
                <tr>
                  <th className="px-3 py-2 text-center w-10">Import</th>
                  <th className="px-3 py-2 text-left w-14">Row</th>
                  <th className="px-3 py-2 text-left w-24">Status</th>
                  <th className="px-3 py-2 text-left w-44">Name</th>
                  <th className="px-3 py-2 text-left w-32">Mobile</th>
                  <th className="px-3 py-2 text-left w-44">Requirement</th>
                  <th className="px-3 py-2 text-left">What was found</th>
                  <th className="px-3 py-2 text-center w-20">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {shown.slice(0, 500).map((r) => (
                  <tr key={r.rowNo} className={excluded.has(r.rowNo) ? "opacity-40 bg-muted/20 line-through" : r.status === "error" ? "bg-red-50/40 dark:bg-red-950/10" : "hover:bg-muted/10"}>
                    <td className="px-3 py-2 text-center"><input type="checkbox" checked={!excluded.has(r.rowNo)} onChange={() => toggle(r.rowNo)} aria-label={`Import row ${r.rowNo}`} /></td>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">{r.rowNo}</td>
                    <td className="px-3 py-2"><span className={`px-2 py-0.5 rounded-full text-[0.625rem] ${STATUS_BADGE[r.status].cls}`}>{STATUS_BADGE[r.status].text}</span></td>
                    <td className="px-3 py-2 font-medium text-foreground">{r.data.CustomerName || "—"}{r.data.Email && <span className="block text-[0.625rem] text-muted-foreground">{r.data.Email}</span>}</td>
                    <td className="px-3 py-2 tabular-nums">{r.data.Mobile || "—"}{r.data.AltMobile && <span className="block text-[0.625rem] text-muted-foreground">Other: {r.data.AltMobile}</span>}</td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {[r.data.BhkPreference, r.data.PropertyType, r.data.PreferredLocation].filter(Boolean).join(" · ") || (budget(r) ? "" : "—")}
                      {budget(r) && <span className="block">{budget(r)}</span>}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">
                      {r.status === "existing" && <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300 font-medium"><AlertTriangle size={13} className="shrink-0" />{r.reason}</span>}
                      {r.status === "repeat" && <span className="text-orange-700 dark:text-orange-300">{r.reason}</span>}
                      {r.status === "error" && <span className="flex items-center gap-1 text-red-600 dark:text-red-400 font-semibold"><AlertCircle size={13} className="shrink-0" />{r.reason}</span>}
                      {!!r.warnings?.length && <span className="block text-amber-600 dark:text-amber-400 text-[0.6875rem]">{r.warnings.join("; ")}</span>}
                      {r.status === "new" && !r.warnings?.length && <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400"><Check size={12} /> Ready to add</span>}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-center gap-1">
                        {r.match?.current && <button type="button" onClick={() => setComparing(r)} className="p-1 rounded hover:bg-muted text-primary" title="Compare with the lead already there"><GitCompare size={13} /></button>}
                        <button type="button" onClick={() => setEditing(r)} className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground" title="Edit this row"><Pencil size={13} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length > 500 && <p className="px-3 py-2 text-xs text-muted-foreground">Showing the first 500 of {shown.length} rows. Search or pick a box above to see others; all of them are imported.</p>}
            {!shown.length && <p className="px-3 py-6 text-center text-xs text-muted-foreground">No rows here.</p>}
          </div>
        </div>
      )}

      {/* STEP 4: what happened to each row */}
      {step === 4 && (
        <div className="space-y-6">
          <div className="text-center p-6 rounded-2xl bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/40">
            <CheckCircle2 size={32} className="mx-auto mb-2 text-emerald-600" />
            <h3 className="text-base font-bold text-emerald-950 dark:text-emerald-200">Lead import finished</h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatBadge label="Leads Added" value={doneCount("added")} tone="good" />
            <StatBadge label="Existing Updated" value={doneCount("noted", "filled")} tone="good" />
            <StatBadge label="Skipped" value={doneCount("skipped")} tone="warn" />
            <StatBadge label="Failed" value={doneCount("failed")} tone={doneCount("failed") ? "bad" : "default"} />
          </div>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Every row ({done.length} total)</h4>
            {doneCount("skipped", "failed") > 0 && (
              <button type="button" className={`${smallKey} inline-flex items-center gap-1.5`}
                onClick={() => exportNotImported(
                  done.filter((d) => d.outcome === "skipped" || d.outcome === "failed")
                    .map((d) => ({ rowNo: d.rowNo, status: d.outcome, reason: d.reason ?? "", data: rows.find((r) => r.rowNo === d.rowNo)?.data ?? {} })),
                  leadFields, "Lead_Import_Exceptions")}>
                <Download size={13} /> Download Skipped / Failed Rows (.xlsx)
              </button>
            )}
          </div>
          <div className="rounded-xl border border-border max-h-[300px] overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted text-muted-foreground border-b border-border">
                <tr><th className="px-3 py-2 text-left w-14">Row</th><th className="px-3 py-2 text-left w-28">Result</th><th className="px-3 py-2 text-left">Lead</th><th className="px-3 py-2 text-left">Why</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {done.slice(0, 1000).map((d) => (
                  <tr key={d.rowNo}>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">{d.rowNo}</td>
                    <td className="px-3 py-2 whitespace-nowrap"><span className={`px-2 py-0.5 rounded-full text-[0.625rem] ${OUTCOME_BADGE[d.outcome].cls}`}>{OUTCOME_BADGE[d.outcome].text}</span></td>
                    <td className="px-3 py-2 text-foreground">{d.name || "—"}{d.leadUid && <span className="block text-[0.625rem] text-muted-foreground">{d.leadUid}</span>}</td>
                    <td className="px-3 py-2 text-muted-foreground">{d.reason || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </ImportFrame>
  );
};
