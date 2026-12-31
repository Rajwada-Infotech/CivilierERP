import React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  Search,
  Edit2,
  Trash2,
  Check,
  X,
  Plus,
  Eye,
  Printer,
  ChevronDown,
  ChevronUp,
  ChevronsUpDown,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import { personName, titleName } from "@/lib/nameCase";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/export";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { SheetMark } from "@/components/sheet/Sheet";
import { useInSheet } from "@/components/sheet/useInSheet";
import { naturalCompare } from "@/lib/utils";

export interface FieldDef {
  name: string;
  label: string;
  type:
    | "text"
    | "number"
    | "date"
    | "select"
    | "textarea"
    | "toggle"
    | "multiselect"
    | "custom"
    /** Full-width section heading/divider — no input, no value. Purely
     * visual grouping for forms with several logically-distinct field
     * clusters (e.g. "Reference", "Parties", "Line Items"). */
    | "section";
  required?: boolean;
  options?: string[];
  optionsProvider?: (
    data: RecordWithId[],
    currentId?: string,
    form?: Record<string, unknown>,
  ) => { value: string; label: string }[];
  asyncOptions?: () => Promise<{ value: string; label: string }[]>;
  /** For a "select" field backed by asyncOptions — once options load, seed
   * new (non-edit) records with the first option (e.g. the most recent
   * Financial Year, when the options query already sorts newest-first).
   * Never overrides a value already present, so editing an existing record
   * is unaffected. */
  defaultToFirstOption?: boolean;
  prefix?: string;
  uppercase?: boolean;
  /** Names in Title Case when the user leaves the field: "person" for people, "title" for places, banks and masters. */
  nameCase?: "person" | "title";
  fullWidth?: boolean;
  defaultValue?: string | boolean | string[];
  placeholder?: string;
  mode?: string;
  /** For a "select" field that depends on a parent field (e.g. Project
   * depends on Company) — return true to disable this field and show
   * disabledPlaceholder instead of the normal "Select..." + options, so a
   * child field can never be picked before its parent, and never silently
   * falls back to showing every row unfiltered. */
  disabledWhen?: (form: Record<string, unknown>) => boolean;
  disabledPlaceholder?: string;
  render?: (props: {
    value: unknown;
    onChange: (v: unknown) => void;
    error: boolean;
    field: FieldDef;
    formData: Record<string, unknown>;
  }) => React.ReactNode;
}

// A required "number" field is satisfied by an explicit 0 (e.g. NIL TDS,
// a 0% rate, a free-of-charge line) — only a truthiness check (`!value`)
// would wrongly treat 0 as "empty" and block save. Every other field type
// keeps the original "non-empty after trim" behavior.
function isFieldFilled(field: FieldDef, value: unknown): boolean {
  if (field.type === "number") return value !== null && value !== undefined && value !== "";
  if (typeof value === "string") return value.trim() !== "";
  return !!value;
}

export interface ColumnDef {
  key: string;
  label: string;
  hideOnMobile?: boolean;
  /** Set false to disable the click-to-sort header for a purely computed/rendered column */
  sortable?: boolean;
}

export type RecordWithId = Record<string, unknown> & { _id: string };

export type DataChangeEvent =
  | {
      action: "add";
      record: Record<string, unknown>;
      records: Record<string, unknown>[];
    }
  | {
      action: "update";
      id: string;
      record: Record<string, unknown>;
      records: Record<string, unknown>[];
    }
  | { action: "delete"; id: string; records: Record<string, unknown>[] };

export interface ServerPaging {
  total: number;
  page: number;
  pageSize: number;
  counts?: { active: number; inactive: number; all: number };
  search: string;
  status: "active" | "inactive" | "all";
  sortKey: string | null;
  sortDir: "asc" | "desc";
  loading?: boolean;
  onChange: (p: Partial<{ page: number; search: string; status: "active" | "inactive" | "all"; sortKey: string | null; sortDir: "asc" | "desc" }>) => void;
  suggest?: (q: string) => Promise<{ value: string; field?: string }[]>;
}

/** Search box with a suggestion list: values that match what is typed (from the server, or from the loaded rows). */
function SearchSuggest({ value, onChange, suggest, className }: {
  value: string; onChange: (v: string) => void; suggest: (q: string) => Promise<{ value: string; field?: string }[]>; className: string;
}) {
  const [text, setText] = useState(value);
  const [items, setItems] = useState<{ value: string; field?: string }[]>([]);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  useEffect(() => { setText(value); }, [value]);
  useEffect(() => {
    const q = text.trim();
    if (!q) { setItems([]); return; }
    let alive = true;
    const t = setTimeout(() => { suggest(q).then((r) => { if (alive) { setItems(r.slice(0, 10)); setHi(-1); } }).catch(() => {}); }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [text, suggest]);
  useEffect(() => { const t = setTimeout(() => { if (text !== value) onChange(text); }, 350); return () => clearTimeout(t); }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (v: string) => { setText(v); onChange(v); setOpen(false); };
  return (
    <>
      <input type="text" placeholder="Search..." value={text} className={className} role="combobox" aria-expanded={open && items.length > 0} aria-autocomplete="list"
        onChange={(e) => { setText(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!open || !items.length) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(items.length - 1, h + 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
          else if (e.key === "Enter" && hi >= 0) { e.preventDefault(); pick(items[hi].value); }
          else if (e.key === "Escape") setOpen(false);
        }} />
      {open && items.length > 0 && (
        <ul role="listbox" className="absolute right-0 top-full z-30 mt-1 max-h-72 w-72 max-w-[90vw] overflow-y-auto border border-foreground bg-card shadow-lg">
          {items.map((it, i) => (
            <li key={`${it.value}-${it.field}-${i}`} role="option" aria-selected={i === hi}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(it.value)}
                className={`flex w-full items-baseline justify-between gap-2 px-3 py-2 text-left text-xs ${i === hi ? "bg-primary/10" : "hover:bg-primary/5"}`}>
                <span className="truncate font-medium text-foreground">{it.value}</span>
                {it.field && <span className="shrink-0 text-[0.625rem] uppercase tracking-[0.06em] text-muted-foreground">{it.field}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

interface MasterPageProps {
  title: string;
  fields: FieldDef[];
  columns: ColumnDef[];
  columnRenderers?: Record<
    string,
    (value: unknown, row: RecordWithId, data: RecordWithId[]) => React.ReactNode
  >;
  defaultRenderers?: boolean;
  contextData?: Record<string, unknown>;
  loading?: boolean;
  initialData: Record<string, unknown>[];
  onDataChange?: (records: Record<string, unknown>[]) => void;
  onDataEvent?: (
    event: DataChangeEvent,
  ) => void | Record<string, unknown> | Promise<void | Record<string, unknown>>;
  onFormChange?: (
    form: Record<string, unknown>,
    updateForm: (patch: Record<string, unknown>) => void,
    allRecords: Record<string, unknown>[],
  ) => void;
  onFieldChange?: (
    form: Record<string, unknown>,
    fieldName: string,
  ) => Record<string, unknown>;
  onCustomSave?: (
    formData: Record<string, unknown>,
    isEdit: boolean,
    allRecords: Record<string, unknown>[],
  ) => Record<string, unknown> | null;
  saveButtonClass?: string;
  externalFormPatch?: Record<string, unknown> | null;
  externalFormPatchKey?: string | number | null;
  /**
   * Opens the form pre-filled for the row with this _id, exactly as if its
   * Edit button had been clicked — for pages that render `hideTable` and
   * drive their own custom list view (e.g. a grouped tree), which has
   * nowhere else to trigger MasterPage's own edit mode from. Only fires
   * once per `requestEditKey` change (same one-shot pattern as
   * externalFormPatch/externalFormPatchKey), so the caller bumps the key
   * (e.g. `${id}-${Date.now()}`) on every click, even re-clicking the same row.
   */
  requestEditId?: string | null;
  requestEditKey?: string | number | null;
  /**
   * When provided, an Export button appears in the table toolbar.
   * Pass ExportColumn[] — plain { header, accessor } descriptors.
   *
   * @example
   * exportConfig={{
   *   title: "Purchase Order",
   *   filename: "purchase-orders",
   *   columns: [
   *     { header: "PO No", accessor: "poNumber" },
   *     { header: "Supplier", accessor: "supplierName" },
   *   ],
   * }}
   */
  /** Extra buttons placed in the table toolbar, just before Export (e.g. an Import button). */
  toolbarExtra?: React.ReactNode;
  exportConfig?: {
    title: string;
    filename?: string;
    subtitle?: string;
    columns: ExportColumn[];
    /** Server paging: load every matching row for the export (the table only holds one page). */
    fetchAll?: () => Promise<Record<string, unknown>[]>;
  };
  /** When true, hides the records table and shows only the form card */
  hideTable?: boolean;
  /**
   * When provided, an Eye button appears per row to show a read-only detail
   * modal. Pass the field keys + labels you want displayed.
   */
  viewConfig?: {
    title: string;
    fields: {
      key: string;
      label: string;
      mono?: boolean;
      /** Custom display for this field in the view modal (e.g. a download
       *  link for an attached file) instead of the plain stringified value. */
      render?: (value: unknown, row: RecordWithId) => React.ReactNode;
      /** Span both columns of the view modal (for wide content such as a photo or a map). */
      wide?: boolean;
    }[];
    /** A different field list for some rows (e.g. a repeating task among one-off ones); falls back to `fields`. */
    fieldsFor?: (row: RecordWithId) => { key: string; label: string; mono?: boolean; render?: (value: unknown, row: RecordWithId) => React.ReactNode; wide?: boolean }[] | null | undefined;
  };
  /**
   * When provided, a Print button appears per row. Called with the row record
   * so the page can open a print layout or window.print().
   */
  onPrint?: (row: RecordWithId) => void;
  rowActions?: (row: RecordWithId, data: RecordWithId[]) => React.ReactNode;
  /** Keep the Actions column in view while a wide table scrolls sideways under it. */
  pinActions?: boolean;
  /** Clicking a row (outside its buttons, links and inputs) calls this, e.g. to show the row's details. */
  onRowClick?: (row: RecordWithId) => void;
  /** Extra classes for a row, e.g. a tint by status. */
  rowClassName?: (row: RecordWithId) => string | undefined;
  /** Rows with an Active / Inactive `status` get Active · Inactive · All tabs above the table, showing Active
   *  first, so inactive records never sit among the live ones unnoticed. */
  statusTabs?: boolean;
  /**
   * Server paging: `data` is one page, already searched / filtered / sorted by the server. The page owns the state
   * (search, status, sort, page) and refetches on `onChange`. `suggest` feeds the search box's suggestion list.
   */
  server?: ServerPaging;
  /** Permission flags — when omitted everything is visible (default-open) */
  canCreate?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  canExport?: boolean;
  /**
   * Optional per-row lock check. Return a short reason string to grey out
   * and disable that row's Edit AND Delete buttons (shown as a tooltip),
   * or null/undefined to leave the row unlocked. Omit entirely for pages
   * with no row-level locking — existing behavior is unchanged when this
   * prop isn't passed.
   */
  isRowLocked?: (row: RecordWithId) => string | null | undefined;
  /** As isRowLocked, for the Edit button only (Delete stays enabled). */
  isEditLocked?: (row: RecordWithId) => string | null | undefined;
  /**
   * Optional per-row check that greys out and disables only the Delete
   * button (Edit stays enabled) — for masters like Block Master where a
   * record can still be renamed/reassigned while locked, but can't be
   * removed while it has dependent child records (e.g. a Block with
   * Booked/OnHold Units under it). Combines with isRowLocked if both are
   * passed; has no effect on its own on the Edit button.
   */
  isDeleteLocked?: (row: RecordWithId) => string | null | undefined;
  /** Rows whose edit and delete come from rowActions instead (a different kind of record in the same list): the
   *  standard Edit and Delete keys are left off those rows rather than shown greyed out. */
  ownRowButtons?: (row: RecordWithId) => boolean;
  /** Form field grid columns at the md breakpoint. Defaults to 2. */
  gridCols?: 2 | 3;
  /**
   * Lay out by the space this page actually has rather than the screen size: the form fits as many columns as
   * its width allows and the table toolbar wraps under the title when narrow. For pages that share the screen
   * with side panels (Legal). Off by default, so other pages are unchanged.
   */
  fluid?: boolean;
  /**
   * When true, the Add form starts collapsed behind a "+ New Entry" button
   * instead of always being expanded -- useful for forms with many fields
   * where the record list would otherwise sit far below the fold. Editing
   * an existing row still opens the form automatically. Defaults to false
   * (existing always-open behavior, unchanged for every other page).
   */
  collapsibleAddForm?: boolean;
  /**
   * For a page that shows the form only when asked (with `hideTable`): called after a save, on Cancel, and by the
   * Close button this puts in the form's header.
   */
  onFormClose?: () => void;
  /** Label of the button that opens a collapsed add form (default "New Entry"). */
  addButtonLabel?: string;
  /** Word before the title on the new-record form ("Add" by default; Legal uses "New"). */
  addWord?: string;
}

function getDefaults(f: FieldDef[]): Record<string, unknown> {
  const d: Record<string, unknown> = {};
  f.forEach((field) => {
    if (field.type === "toggle") d[field.name] = field.defaultValue ?? true;
    else if (field.type === "multiselect")
      d[field.name] = field.defaultValue ?? [];
    else d[field.name] = field.defaultValue ?? "";
  });
  return d;
}

function seedWithIds(rows: Record<string, unknown>[]): RecordWithId[] {
  return rows.map((row) => ({
    ...row,
    _id: (row._id as string) || `seed-${Math.random().toString(36).slice(2)}`,
  }));
}

export const MasterPage: React.FC<MasterPageProps> = ({
  title,
  fields,
  columns,
  columnRenderers,
  initialData,
  onDataChange,
  onDataEvent,
  onFormChange,
  onFieldChange,
  onCustomSave,
  saveButtonClass,
  externalFormPatch,
  externalFormPatchKey,
  requestEditId,
  requestEditKey,
  toolbarExtra,
  exportConfig,
  hideTable,
  viewConfig,
  ownRowButtons,
  onPrint,
  rowActions,
  pinActions = false,
  onRowClick,
  rowClassName,
  canCreate = true,
  canEdit = true,
  canDelete = true,
  canExport = true,
  gridCols = 2,
  fluid = false,
  isRowLocked,
  isEditLocked,
  isDeleteLocked,
  collapsibleAddForm = false,
  onFormClose,
  addButtonLabel = "New Entry",
  addWord = "Add",
  statusTabs = false,
  server,
}) => {
  const [data, setData] = useState<RecordWithId[]>(() =>
    seedWithIds(initialData),
  );
  // A refresh (or an accidental navigation away and back) used to wipe
  // whatever was typed into the "Add" form — nothing here persisted it.
  // Restore an in-progress draft on mount so that's no longer lost; scoped
  // per `title` since each MasterPage instance is a different master.
  const draftKey = `masterpage-draft:${title}`;
  const [form, setForm] = useState<Record<string, unknown>>(() => {
    try {
      const saved = localStorage.getItem(draftKey);
      if (saved) return { ...getDefaults(fields), ...JSON.parse(saved) };
    } catch {
      // Corrupt/unparseable draft — fall through to a clean form rather
      // than crash the page over a stale localStorage value.
    }
    return getDefaults(fields);
  });
  const [viewRow, setViewRow] = useState<RecordWithId | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(!collapsibleAddForm);
  const [errors, setErrors] = useState<Record<string, boolean>>({});

  // Long forms (3+ sections) show one section at a time behind tabs, so the
  // user isn't scrolling one very long page. Values in every section are
  // kept while switching; saving is unchanged.
  const sectionGroups = useMemo(() => {
    const groups: { key: string; label: string; fields: string[] }[] = [];
    let cur = { key: "__general", label: "General", fields: [] as string[] };
    fields.forEach((f) => {
      if (f.type === "section") {
        if (cur.fields.length) groups.push(cur);
        cur = { key: f.name, label: f.label || f.name, fields: [] };
      } else {
        cur.fields.push(f.name);
      }
    });
    if (cur.fields.length) groups.push(cur);
    return groups;
  }, [fields]);
  const tabbed = sectionGroups.length >= 3;
  const sectionOf = useMemo(() => {
    const m: Record<string, string> = {};
    sectionGroups.forEach((g) => g.fields.forEach((n) => { m[n] = g.key; }));
    return m;
  }, [sectionGroups]);
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const currentSection = tabbed ? (sectionGroups.find((g) => g.key === activeSection) ?? sectionGroups[0]) : null;
  const currentSectionIdx = currentSection ? sectionGroups.indexOf(currentSection) : -1;
  const [search, setSearch] = useState("");
  const [statusView, setStatusView] = useState<"active" | "inactive" | "all">("active");
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const toggleSort = (key: string) => {
    if (server) {
      if (server.sortKey !== key) server.onChange({ sortKey: key, sortDir: "asc", page: 1 });
      else if (server.sortDir === "asc") server.onChange({ sortDir: "desc", page: 1 });
      else server.onChange({ sortKey: null, sortDir: "asc", page: 1 });
      return;
    }
    if (sortKey !== key) { setSortKey(key); setSortDir("asc"); }
    else if (sortDir === "asc") setSortDir("desc");
    else { setSortKey(null); setSortDir("asc"); }
  };

  // Cache for asyncOptions — keyed by field name
  const [asyncOptionsCache, setAsyncOptionsCache] = useState<
    Record<string, { value: string; label: string }[]>
  >({});

  React.useEffect(() => {
    fields.forEach((field) => {
      if (field.type === "select" && field.asyncOptions) {
        field
          .asyncOptions()
          .then((opts) => {
            setAsyncOptionsCache((prev) => ({ ...prev, [field.name]: opts }));
          })
          .catch(() => {
            toast.error(`Failed to load options for ${field.label}`);
          });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Seed defaultToFirstOption fields once their options arrive — only for a
  // record that's still untouched (new record, field not yet set), so this
  // never clobbers a value being edited.
  React.useEffect(() => {
    fields.forEach((field) => {
      if (field.type === "select" && field.defaultToFirstOption) {
        const opts = asyncOptionsCache[field.name];
        if (opts?.length) {
          setForm((prev) =>
            editingId === null && !prev[field.name]
              ? { ...prev, [field.name]: opts[0].value }
              : prev,
          );
        }
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asyncOptionsCache, editingId]);

  // keep internal data in sync when initialData changes (e.g. after DB refetch)
  const prevInitialRef = React.useRef<Record<string, unknown>[]>([]);
  // tracks whether we have ever received a non-empty initialData — once true,
  // an empty array arriving later is a real "clear" event, not the mount default
  const hasSeenDataRef = React.useRef(false);
  React.useEffect(() => {
    const prev = prevInitialRef.current;
    if (initialData.length > 0) hasSeenDataRef.current = true;
    const same =
      // if both are empty AND we have never seen real data, skip (mount default)
      prev.length === 0 && initialData.length === 0 && !hasSeenDataRef.current
        ? true
        : prev.length === initialData.length &&
          initialData.every(
            (row, i) => JSON.stringify(row) === JSON.stringify(prev[i]),
          );
    if (!same) {
      prevInitialRef.current = initialData;
      setData(seedWithIds(initialData));
    }
  }, [initialData]);

  const prevPatchKeyRef = React.useRef<string | number | null>(null);
  React.useEffect(() => {
    if (externalFormPatchKey === null || externalFormPatchKey === undefined)
      return;
    if (prevPatchKeyRef.current === externalFormPatchKey) return;
    prevPatchKeyRef.current = externalFormPatchKey;
    setForm((current) => ({ ...current, ...(externalFormPatch ?? {}) }));
    setErrors({});
  }, [externalFormPatch, externalFormPatchKey]);

  const applyPatch = (
    next: Record<string, unknown>,
    currentData: RecordWithId[],
  ) => {
    if (onFormChange) {
      onFormChange(
        next,
        (patch) => {
          setForm((current) => ({ ...current, ...patch }));
        },
        currentData,
      );
    }
  };

  const updateField = (name: string, value: unknown, field: FieldDef) => {
    let v = value;
    if (field.uppercase && typeof v === "string") v = v.toUpperCase();
    setForm((prev) => {
      const next = onFieldChange
        ? onFieldChange({ ...prev, [name]: v }, name)
        : { ...prev, [name]: v };
      applyPatch(next, data);
      return next;
    });
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: false }));
  };

  const updateCustomField = (name: string, value: unknown) => {
    setForm((prev) => {
      const next = { ...prev, [name]: value };
      applyPatch(next, data);
      return next;
    });
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: false }));
  };

  useEffect(() => { setActiveSection(null); }, [formOpen, editingId]);

  const validate = () => {
    const errs: Record<string, boolean> = {};
    fields.forEach((f) => {
      if (f.required && !isFieldFilled(f, form[f.name])) errs[f.name] = true;
    });
    setErrors(errs);
    // Jump to the first section that has a missing required field.
    if (tabbed) {
      const first = sectionGroups.find((g) => g.fields.some((n) => errs[n]));
      if (first) setActiveSection(first.key);
    }
    return Object.keys(errs).length === 0;
  };

  const handleSave = async () => {
    if (!validate()) return;

    const finalData: Record<string, unknown> = onCustomSave
      ? (onCustomSave(form, editingId !== null, data) ?? {})
      : { ...form };

    if (onCustomSave && Object.keys(finalData).length === 0) return;

    if (editingId !== null) {
      const next = data.map((row) =>
        row._id === editingId ? { ...finalData, _id: editingId } : row,
      );
      const stripped = next.map(({ _id, ...rest }) => rest);
      try {
        // Await the server first — committing `next` to local state before
        // this resolved meant a rejected save (e.g. a 409 duplicate/lock)
        // still left the edited row showing in the table with no visible
        // failure, because nothing here checked for a rejection either way.
        await onDataEvent?.({
          action: "update",
          id: editingId,
          record: finalData,
          records: stripped,
        });
        setData(next);
        onDataChange?.(stripped);
        setEditingId(null);
        toast.success(`${title.replace(/ Master$/, "")} updated`);
        setForm({ ...getDefaults(fields), ...(externalFormPatch ?? {}) });
        if (collapsibleAddForm) setFormOpen(false);
        onFormClose?.();
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Failed to save. Please try again.",
        );
      }
    } else {
      const newId = `record-${Date.now()}`;
      const newRecord: RecordWithId = { ...finalData, _id: newId };
      const next = [...data, newRecord];
      const stripped = next.map(({ _id, ...rest }) => rest);
      try {
        // Same fix as the update branch above — a rejected add (e.g. the
        // Block/Unit duplicate guard returning 409) must not land in local
        // state or show a success toast just because nothing threw yet.
        const result = await onDataEvent?.({
          action: "add",
          record: finalData,
          records: stripped,
        });
        setData(next);
        onDataChange?.(stripped);
        toast.success(`${title.replace(/ Master$/, "")} saved`);
        setForm({
          ...getDefaults(fields),
          ...(externalFormPatch ?? {}),
          ...(result && typeof result === "object" && !Array.isArray(result)
            ? result
            : {}),
        });
        if (collapsibleAddForm) setFormOpen(false);
        if (onFormClose) {
          // Gone from the page before the draft effect below could clear it.
          try { localStorage.removeItem(draftKey); } catch { /* no storage, no draft */ }
          onFormClose();
        }
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Failed to save. Please try again.",
        );
      }
    }
  };

  const handleEdit = (id: string) => {
    const row = data.find((r) => r._id === id);
    if (!row) return;
    // Re-apply externalFormPatch (e.g. __blocks/__paymentPlans) on top of the
    // row data. Without this, entering edit mode replaces the whole form
    // with just the row's own fields, wiping out any lookup data a page
    // injected via externalFormPatch — which is only ever applied once, on
    // mount, via a separate effect keyed on externalFormPatchKey. That left
    // any optionsProvider depending on it (e.g. Block filtered by Project)
    // with nothing to read and rendering as an empty "Select..." dropdown
    // as soon as Edit was clicked.
    setForm({ ...row, ...(externalFormPatch ?? {}) });
    setEditingId(id);
    setFormOpen(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const prevRequestEditKeyRef = React.useRef<string | number | null>(null);
  React.useEffect(() => {
    if (requestEditKey === null || requestEditKey === undefined) return;
    if (prevRequestEditKeyRef.current === requestEditKey) return;
    prevRequestEditKeyRef.current = requestEditKey;
    if (requestEditId) handleEdit(requestEditId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestEditId, requestEditKey]);

  const handleDelete = async (id: string) => {
    // Compute next state first so we can pass records to onDataEvent
    const next = data.filter((r) => r._id !== id);
    const stripped = next.map(({ _id, ...rest }) => rest);
    try {
      await onDataEvent?.({ action: "delete", id, records: stripped });
      // API confirmed — now update local state
      setData(next);
      onDataChange?.(stripped);
      setDeleteConfirmId(null);
      if (editingId === id) {
        setEditingId(null);
        setForm({ ...getDefaults(fields), ...(externalFormPatch ?? {}) });
      }
      toast.success(`${title.replace(/ Master$/, "")} deleted`);
    } catch (err) {
      setDeleteConfirmId(null);
      toast.error(
        err instanceof Error ? err.message : "Failed to delete. Please try again.",
      );
    }
  };

  const handleReset = () => {
    setForm({ ...getDefaults(fields), ...(externalFormPatch ?? {}) });
    setEditingId(null);
    setErrors({});
    if (collapsibleAddForm) setFormOpen(false);
    if (editingId !== null) onFormClose?.();
  };

  const defaults = { ...getDefaults(fields), ...(externalFormPatch ?? {}) };
  const isDirty = Object.keys(form).some(
    (k) => String(form[k] ?? "") !== String(defaults[k] ?? "")
  );

  // Keep the draft in sync with what's actually typed — cleared the moment
  // the form goes back to a clean/default state (a successful save or an
  // explicit Reset both do this via setForm(defaults), so no separate
  // "clear on save" call is needed here). Only while adding a new record —
  // editingId !== null means the form was seeded from an existing row, and
  // persisting that as a generic "draft" risks it reappearing over a
  // different row entirely after a refresh.
  React.useEffect(() => {
    if (editingId !== null) return;
    try {
      if (isDirty) localStorage.setItem(draftKey, JSON.stringify(form));
      else localStorage.removeItem(draftKey);
    } catch {
      // localStorage unavailable (private browsing quota, etc.) — the
      // draft simply won't persist; nothing else here depends on it.
    }
  }, [form, editingId, isDirty, draftKey]);

  const canSave = fields.every((f) => !f.required || isFieldFilled(f, form[f.name]));

  const hasStatus = statusTabs && (server ? !!server.counts : data.some((row) => typeof row.status === "boolean"));
  const statusCount = server?.counts ?? {
    active: data.filter((row) => row.status === true).length,
    inactive: data.filter((row) => row.status === false).length,
    all: data.length,
  };
  // Client mode suggestions: distinct values in the loaded rows that match what is typed.
  const localSuggest = React.useCallback(async (q: string) => {
    const t = q.toLowerCase(), seen = new Set<string>(), out: { value: string; field?: string }[] = [];
    for (const row of data) for (const col of columns) {
      const v = row[col.key]; if (v == null || typeof v === "object") continue;
      const sv = String(v); if (!sv.toLowerCase().includes(t) || seen.has(sv)) continue;
      seen.add(sv); out.push({ value: sv, field: col.label }); if (out.length >= 10) return out;
    }
    return out;
  }, [data, columns]);
  const statusNow = server ? server.status : statusView;
  const setStatusNow = (v: "active" | "inactive" | "all") => (server ? server.onChange({ status: v, page: 1 }) : setStatusView(v));
  const sortKeyNow = server ? server.sortKey : sortKey;
  const sortDirNow = server ? server.sortDir : sortDir;
  const filtered = server ? data : data.filter((row) => {
    if (hasStatus && statusView !== "all" && row.status !== (statusView === "active")) return false;
    if (!search) return true;
    return Object.values(row).some((v) =>
      String(v).toLowerCase().includes(search.toLowerCase()),
    );
  });

  // Numeric-aware-then-string comparator — most master data is either plain
  // numbers/dates (sort numerically) or free text (sort alphabetically);
  // trying Number() first and falling back to localeCompare covers both
  // without per-column configuration.
  const sorted = server || !sortKey ? filtered : [...filtered].sort((a, b) => {
    const av = a[sortKey], bv = b[sortKey];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    const an = Number(av), bn = Number(bv);
    const cmp = (Number.isFinite(an) && Number.isFinite(bn) && av !== "" && bv !== "")
      ? an - bn
      : naturalCompare(av, bv);
    return sortDir === "asc" ? cmp : -cmp;
  });

  // This component serves pages on the drawing sheet and pages that are not. On a sheet it draws itself to match
  // (ruled boxes, capital labels, ink keys, square marks); elsewhere it is drawn as before. `sx(classic, drawn)` picks.
  const rootRef = React.useRef<HTMLDivElement>(null);
  const sheet = useInSheet(rootRef);
  const sx = (classic: string, drawn: string) => (sheet ? drawn : classic);
  const RULE = "1px solid hsl(var(--foreground))";
  const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
  const ACT = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors";

  const inputBase = sx(
    "w-full px-3 py-2 rounded-lg text-sm font-body bg-muted border transition-all focus:outline-none focus:ring-2 focus:ring-primary text-foreground",
    "w-full px-3 py-2.5 text-sm bg-card border focus:outline-none text-foreground",
  );
  // Field border: red when missing, otherwise the theme's (classic) or ink (drawn).
  const bd = (bad: boolean) => (bad ? "border-destructive" : sx("border-border", "border-foreground/40 focus:border-foreground"));

  return (
    <div className="space-y-5" ref={rootRef}>
      {/* ── FORM CARD ── */}
      {/* A collapsible form on a page that can't create shows only while a row
          is being edited — otherwise it would offer "New Entry" with a Save
          that can never be clicked. */}
      {(canCreate || canEdit) && !(collapsibleAddForm && !canCreate && editingId === null) && <div
        className={sx("rounded-xl bg-card/80 backdrop-blur-lg border border-border shadow-sm overflow-hidden", "bg-card")}
        style={sheet ? { border: RULE } : undefined}
        // Enter inside a text/number/date/select field must not act like a
        // form submit — there's no <form> here, but this still guards
        // against it acting as one accidentally (e.g. a future <form> wrap,
        // or a browser/extension quirk). Textareas keep Enter = newline;
        // buttons (Save/Reset/etc.) keep Enter = activate, since suppressing
        // that would break keyboard-only use of the form's own actions.
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          const tag = (e.target as HTMLElement).tagName;
          if (tag === "TEXTAREA" || tag === "BUTTON") return;
          e.preventDefault();
        }}
      >
        {/* Header — title, plus a New Entry toggle for collapsible forms */}
        <div
          className={sx("flex items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-border bg-muted/20 rounded-t-xl", "flex items-center justify-between gap-3 px-4 py-3")}
          style={sheet && (formOpen || editingId !== null) ? { borderBottom: RULE } : undefined}
        >
          <div>
            <h2 className={sx("font-heading font-semibold text-foreground text-sm", "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground")}>
              {editingId !== null ? `Edit ${title}` : `${addWord} ${title}`}
            </h2>
            <p className="text-[0.6875rem] text-muted-foreground mt-0.5">
              {editingId !== null
                ? "Modify the details below and save."
                : !formOpen
                  ? `Click "${addButtonLabel}" to add a record.`
                  : fields.some((f) => f.required)
                    ? <>Fields marked <span className="text-destructive">*</span> are required</>
                    : "Fill in the details to create a new record."}
            </p>
          </div>
          {onFormClose && (
            <button type="button" onClick={onFormClose} className="flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-heading font-semibold border border-border text-muted-foreground hover:bg-muted hover:text-foreground">
              <X size={12} /> Close
            </button>
          )}
          {collapsibleAddForm && editingId === null && (
            <button
              onClick={() => setFormOpen((v) => !v)}
              className={sheet
                ? `flex-shrink-0 ${KEY} h-9 px-4 border border-foreground ${formOpen ? "text-foreground hover:bg-primary/10" : "bg-foreground text-card"}`
                : `flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-heading font-semibold transition-colors ${
                formOpen
                  ? "border border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                  : "gradient-accent text-white shadow-sm"
              }`}
            >
              {formOpen ? <X size={12} /> : <Plus size={12} />}
              {formOpen ? "Close" : addButtonLabel}
            </button>
          )}
        </div>

        {(formOpen || editingId !== null) && (<>
        <div className={sx("p-5", "px-4 py-5")}>
          {tabbed && currentSection && (
            <div className="-mx-1 mb-4 flex gap-1 overflow-x-auto thin-scroll pb-1" role="tablist">
              {sectionGroups.map((g, i) => {
                const active = g.key === currentSection.key;
                // Dot = this section still has an empty required field (Save
                // stays disabled until they're filled), or a failed validation.
                const hasError = g.fields.some((n) => {
                  if (errors[n]) return true;
                  const f = fields.find((x) => x.name === n);
                  return !!f?.required && !isFieldFilled(f, form[n]);
                });
                return (
                  <button
                    key={g.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveSection(g.key)}
                    className={sheet
                      ? `relative shrink-0 inline-flex items-center gap-2 px-3 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] border border-foreground transition-colors ${active ? "bg-foreground text-card" : "text-foreground hover:bg-primary/10"}`
                      : `relative shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-heading font-semibold border transition-colors ${
                      active
                        ? "gradient-accent text-white border-transparent shadow-sm"
                        : "border-border text-muted-foreground hover:text-foreground hover:bg-muted"
                    }`}
                  >
                    <span className={sheet ? "tabular-nums opacity-70" : `w-4 h-4 rounded-full text-[0.625rem] flex items-center justify-center ${active ? "bg-white/25" : "bg-muted"}`}>{i + 1}</span>
                    {g.label}
                    {hasError && <span className="w-1.5 h-1.5 rounded-full bg-destructive" aria-label="has missing fields" />}
                  </button>
                );
              })}
            </div>
          )}
          <div
            className={fluid && !tabbed ? "grid gap-x-3 sm:gap-x-4 gap-y-3.5" : `grid ${tabbed ? "grid-cols-2 mp-tabbed" : "grid-cols-1"} gap-x-3 sm:gap-x-4 gap-y-3.5 ${gridCols === 3 ? "md:grid-cols-2 xl:grid-cols-3" : "md:grid-cols-2"}`}
            style={fluid && !tabbed ? { gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${gridCols === 3 ? "15rem" : "18rem"}), 1fr))` } : undefined}
          >
            {fields.map((field) => {
              if (tabbed && currentSection && (field.type === "section" || sectionOf[field.name] !== currentSection.key)) return null;
              const isFullWidth =
                field.fullWidth || field.type === "textarea" || field.type === "section";
              return (
                <div
                  key={field.name}
                  className={isFullWidth ? (fluid && !tabbed ? "col-span-full" : gridCols === 3 ? `${tabbed ? "col-span-2 " : ""}md:col-span-2 xl:col-span-3` : `${tabbed ? "col-span-2 " : ""}md:col-span-2`) : "min-w-0"}
                >
                  {field.type !== "toggle" && field.type !== "section" && field.label && (
                    <label className={sx("block text-[0.6875rem] uppercase tracking-widest font-heading text-muted-foreground mb-1.5", "block font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground mb-1.5")}>
                      {field.label}
                      {field.required && (
                        <span className="text-destructive ml-0.5">*</span>
                      )}
                    </label>
                  )}

                  {field.type === "section" ? (
                    <div className={fields[0] === field ? "" : "pt-3 -mb-1"}>
                      <p
                        className={sx("flex items-center gap-2 text-xs uppercase tracking-widest font-heading font-semibold text-foreground pb-2 border-b border-border/70", "font-heading text-[0.625rem] font-bold uppercase tracking-[0.14em] text-foreground pb-2")}
                        style={sheet ? { borderBottom: RULE } : undefined}
                      >
                        {!sheet && <span className="w-1 h-3.5 rounded-full gradient-accent" aria-hidden="true" />}
                        {field.label}
                      </p>
                    </div>
                  ) : field.type === "custom" && field.render ? (
                    field.render({
                      value: form[field.name],
                      onChange: (v) => updateCustomField(field.name, v),
                      error: !!errors[field.name],
                      field,
                      formData: form,
                    })
                  ) : field.type === "text" || field.type === "number" ? (
                    <div className="relative">
                      {field.prefix && (
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                          {field.prefix}
                        </span>
                      )}
                      <input
                        type={field.type === "number" ? "number" : "text"}
                        value={
                          form[field.name] !== null && form[field.name] !== undefined
                            ? (form[field.name] as string | number)
                            : ""
                        }
                        onChange={(e) =>
                          updateField(field.name, e.target.value, field)
                        }
                        onBlur={field.nameCase ? (e) => {
                          const v = (field.nameCase === "person" ? personName : titleName)(e.target.value);
                          if (v !== e.target.value) updateField(field.name, v, field);
                        } : undefined}
                        placeholder={field.placeholder}
                        disabled={field.disabledWhen?.(form) ?? false}
                        className={`${inputBase} ${field.prefix ? "pl-7" : ""} ${bd(!!errors[field.name])} disabled:opacity-50 disabled:cursor-not-allowed`}
                      />
                    </div>
                  ) : field.type === "date" ? (
                    <div className="relative">
                      <CalendarDays
                        size={14}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-foreground pointer-events-none opacity-70"
                      />
                      <DateInput
                        value={(form[field.name] as string) || ""}
                        onChange={(e) =>
                          updateField(field.name, e.target.value, field)
                        }
                        className={`${inputBase} pl-8 ${bd(!!errors[field.name])} [&::-webkit-calendar-picker-indicator]:opacity-60 [&::-webkit-calendar-picker-indicator]:invert [&::-webkit-calendar-picker-indicator]:cursor-pointer`}
                      />
                    </div>
                  ) : field.type === "select" ? (
                    (() => {
                      const isDisabled = field.disabledWhen?.(form) ?? false;
                      return (
                        <div className="relative">
                          <select
                            value={(form[field.name] as string) || ""}
                            onChange={(e) =>
                              updateField(field.name, e.target.value, field)
                            }
                            disabled={isDisabled}
                            className={`${inputBase} appearance-none pr-9 ${bd(!!errors[field.name])} ${isDisabled ? "opacity-50 cursor-not-allowed" : ""}`}
                          >
                            <option value="">
                              {isDisabled ? (field.disabledPlaceholder ?? "Select...") : "Select..."}
                            </option>
                            {/* A locked field that already has a value (e.g. a
                                read-only field while editing) still shows that
                                value, not the empty placeholder. */}
                            {(!isDisabled || !!form[field.name]) && (() => {
                              let opts: { value: string; label: string }[] = [];
                              const editingRow = editingId
                                ? data.find((r) => r._id === editingId)
                                : undefined;
                              if (field.optionsProvider) {
                                opts = field.optionsProvider(
                                  data,
                                  editingRow?._id,
                                  form,
                                );
                              } else if (asyncOptionsCache[field.name]) {
                                opts = asyncOptionsCache[field.name];
                              } else if (field.options) {
                                opts = field.options.map((o) => ({
                                  value: o,
                                  label: o,
                                }));
                              }
                              return opts.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ));
                            })()}
                          </select>
                          <ChevronDown
                            size={14}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                          />
                        </div>
                      );
                    })()
                  ) : field.type === "textarea" ? (
                    <textarea
                      value={(form[field.name] as string) || ""}
                      onChange={(e) =>
                        updateField(field.name, e.target.value, field)
                      }
                      rows={3}
                      placeholder={field.placeholder}
                      disabled={field.disabledWhen?.(form) ?? false}
                      className={`${inputBase} ${bd(!!errors[field.name])} disabled:opacity-50 disabled:cursor-not-allowed`}
                    />
                  ) : field.type === "toggle" ? (
                    <div className="flex items-center gap-3 pt-7">
                      {sheet ? (
                        // On the sheet: the square on / off key every sheet form uses (Broker Master, Project Type…).
                        <button
                          type="button"
                          role="switch"
                          aria-checked={!!form[field.name]}
                          onClick={() => updateField(field.name, !form[field.name], field)}
                          className={`relative h-4 w-7 shrink-0 border border-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40 ${form[field.name] ? "bg-foreground" : "bg-card"}`}
                        >
                          <span className={`absolute top-[2px] h-2.5 w-2.5 transition-all ${form[field.name] ? "left-[14px] bg-card" : "left-[2px] bg-foreground"}`} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            updateField(field.name, !form[field.name], field)
                          }
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-primary/30 ${form[field.name] ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
                        >
                          <span
                            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${form[field.name] ? "translate-x-4" : "translate-x-0.5"}`}
                          />
                        </button>
                      )}
                      {sheet ? (
                        <span className="text-xs">
                          <span className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-foreground">{field.label}</span>
                          <span className="text-muted-foreground"> — {form[field.name] ? "Active" : "Inactive"}</span>
                        </span>
                      ) : (
                        <span className="text-xs font-heading font-medium text-muted-foreground uppercase tracking-wider">
                          {field.label} —{" "}
                          <span className={form[field.name] ? "text-emerald-600" : "text-foreground"}>
                            {form[field.name] ? "Active" : "Inactive"}
                          </span>
                        </span>
                      )}
                    </div>
                  ) : field.type === "multiselect" ? (
                    <div className="flex flex-wrap gap-2">
                      {field.options?.map((o) => {
                        const selected = (
                          (form[field.name] as string[]) || []
                        ).includes(o);
                        return (
                          <button
                            key={o}
                            type="button"
                            onClick={() => {
                              const current =
                                (form[field.name] as string[]) || [];
                              const next = selected
                                ? current.filter((x) => x !== o)
                                : [...current, o];
                              updateField(field.name, next, field);
                            }}
                            className={sheet
                              ? `px-3 py-1.5 text-xs border border-foreground transition-colors ${selected ? "bg-foreground text-card" : "text-foreground hover:bg-primary/10"}`
                              : `px-3 py-1 rounded-full text-xs font-heading border transition-all ${selected ? "btn-module text-white border-primary" : "bg-muted text-muted-foreground border-border hover:border-primary"}`}
                          >
                            {o}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {errors[field.name] && (
                    <p className="text-[0.6875rem] text-destructive mt-1">
                      {field.label} is required
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {tabbed && currentSection && (
            <div className={sx("flex items-center justify-between gap-2 mt-5 pt-3 border-t border-border/60", "flex items-center justify-between gap-2 mt-5 pt-3 border-t border-border")}>
              <button
                type="button"
                disabled={currentSectionIdx <= 0}
                onClick={() => setActiveSection(sectionGroups[currentSectionIdx - 1]?.key ?? null)}
                className={sx("inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border border-border text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed", `${KEY} px-3 py-2 border border-foreground text-foreground hover:bg-primary/10`)}
              >
                <ChevronLeft size={13} /> Previous
              </button>
              <span className="text-[0.6875rem] text-muted-foreground">
                Section {currentSectionIdx + 1} of {sectionGroups.length}
              </span>
              <button
                type="button"
                disabled={currentSectionIdx >= sectionGroups.length - 1}
                onClick={() => setActiveSection(sectionGroups[currentSectionIdx + 1]?.key ?? null)}
                className={sx("inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border border-border text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed", `${KEY} px-3 py-2 border border-foreground text-foreground hover:bg-primary/10`)}
              >
                <span className="hidden sm:inline">Next{sectionGroups[currentSectionIdx + 1] ? `: ${sectionGroups[currentSectionIdx + 1].label}` : ""}</span>
                <span className="sm:hidden">Next</span>
                <ChevronRight size={13} />
              </button>
            </div>
          )}

        </div>

        {/* Footer — actions */}
        <div
          className={fluid
            ? sx("flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6 py-3 sm:py-4 border-t border-border bg-muted/20 rounded-b-xl overflow-hidden", "flex flex-wrap items-center justify-between gap-2 px-4 py-3")
            : sx("flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-4 sm:px-6 py-3 sm:py-4 border-t border-border bg-muted/20 rounded-b-xl overflow-hidden", "flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-4 py-3")}
          style={sheet ? { borderTop: RULE } : undefined}
        >
          <p className={fluid ? "w-full text-[0.6875rem] text-muted-foreground sm:w-auto sm:min-w-[10rem] sm:flex-1" : "text-[0.6875rem] text-muted-foreground hidden sm:block"}>
            {canSave
              ? sheet ? <SheetMark text="Ready to save" tone="done" /> : <span className="text-emerald-500 font-medium">Ready to save</span>
              : fields.some((f) => f.required)
                ? "Fill in the required fields to save"
                : ""}
          </p>
          <div className={fluid ? "flex w-full flex-wrap items-center justify-end gap-2 sm:ml-auto sm:w-auto" : "flex flex-wrap items-center gap-2 sm:ml-auto"}>
            <button
              onClick={handleReset}
              disabled={!isDirty && editingId === null}
              className={sx("flex-1 sm:flex-none px-4 py-1.5 rounded-lg text-xs font-heading border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5", `${KEY} flex-1 sm:flex-none h-9 px-4 border border-foreground text-foreground hover:bg-primary/10`)}
            >
              <RotateCcw size={12} />
              {editingId !== null ? "Cancel" : "Reset"}
            </button>
            <button
              onClick={handleSave}
              disabled={!canSave || (editingId === null ? !canCreate : !canEdit)}
              className={sheet
                ? `${KEY} flex-1 sm:flex-none min-h-9 px-5 py-1 bg-foreground text-card border border-foreground sm:whitespace-nowrap`
                : `flex-1 sm:flex-none px-4 sm:px-5 py-2 rounded-lg text-sm font-heading font-semibold ${saveButtonClass || "gradient-accent"} text-white shadow-sm disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-opacity whitespace-nowrap`}
            >
              {editingId !== null ? <Check size={14} /> : <Plus size={14} />}
              {editingId !== null ? `Update ${title}` : `Save ${title}`}
            </button>
          </div>
        </div>
        </>)}
      </div>}

      {/* ── TABLE CARD ── */}
      {!hideTable && (
        <div className={sx("rounded-xl bg-card/80 backdrop-blur-lg border border-border shadow-sm overflow-visible", "bg-card overflow-visible")} style={sheet ? { border: RULE } : undefined}>
          <div
            className={fluid
              ? sx("flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-3 sm:py-3.5 border-b border-border bg-card/60 rounded-t-xl overflow-visible", "flex flex-wrap items-center justify-between gap-2 px-4 py-3 overflow-visible")
              : sx("flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-4 sm:px-5 py-3 sm:py-3.5 border-b border-border bg-card/60 rounded-t-xl overflow-visible", "flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-4 py-3 overflow-visible")}
            style={sheet ? { borderBottom: RULE } : undefined}
          >
            {sheet ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <p className="flex items-baseline gap-2.5">
                <span className="font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground">{title} records</span>
                <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">{server ? server.total : filtered.length}</span>
              </p>
              {hasStatus && (
                <div className="inline-flex border border-foreground" role="tablist" aria-label="Show records">
                  {(["active", "inactive", "all"] as const).map((v, i) => (
                    <button
                      key={v}
                      role="tab"
                      aria-selected={statusNow === v}
                      onClick={() => setStatusNow(v)}
                      className={`${i ? "border-l border-foreground " : ""}px-2.5 py-1 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${statusNow === v ? "bg-foreground text-card" : "text-muted-foreground hover:bg-primary/10 hover:text-foreground"}`}
                    >
                      {v === "active" ? "Active" : v === "inactive" ? "Inactive" : "All"} <span className="tabular-nums">{statusCount[v]}</span>
                    </button>
                  ))}
                </div>
              )}
              </div>
            ) : (
            <div className={fluid ? "min-w-[9rem]" : undefined}>
              <h3 className="font-heading font-semibold text-foreground text-sm">
                {title} Records
              </h3>
              <p className="text-[0.6875rem] text-muted-foreground mt-0.5">
                {server ? server.total : filtered.length} record{(server ? server.total : filtered.length) !== 1 ? "s" : ""}
              </p>
            </div>
            )}
            <div className={fluid ? "flex w-full min-w-0 items-center justify-end gap-2 sm:w-auto sm:min-w-[15rem] sm:flex-1" : "flex items-center gap-2 w-full sm:w-auto"}>
              {toolbarExtra}
              {exportConfig && canExport && (
                <ExportMenu
                  data={sorted as Record<string, unknown>[]}
                  columns={exportConfig.columns}
                  title={exportConfig.title}
                  filename={exportConfig.filename}
                  subtitle={exportConfig.subtitle}
                  fetchData={exportConfig.fetchAll}
                  disabled={filtered.length === 0}
                />
              )}
              <div className={fluid ? "relative min-w-0 flex-1 sm:max-w-[14rem]" : "relative flex-1 sm:flex-none"}>
                <Search
                  size={13}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                />
                <SearchSuggest
                  value={server ? server.search : search}
                  onChange={(v) => (server ? server.onChange({ search: v, page: 1 }) : setSearch(v))}
                  suggest={server?.suggest ?? localSuggest}
                  className={sx("pl-8 pr-3 py-1.5 rounded-lg text-xs font-body bg-muted border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary w-full sm:w-44", "pl-8 pr-3 h-9 text-xs bg-card border border-foreground/40 focus:border-foreground text-foreground focus:outline-none w-full sm:w-48")}
                />
              </div>
            </div>
          </div>

          <div className="overflow-x-auto overflow-y-hidden rounded-b-xl thin-scroll">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  {columns.map((col) => {
                    const canSort = col.sortable !== false;
                    const active = sortKeyNow === col.key;
                    return (
                      <th
                        key={col.key}
                        onClick={canSort ? () => toggleSort(col.key) : undefined}
                        className={`px-4 py-3 text-left text-[0.625rem] font-heading uppercase tracking-widest text-muted-foreground whitespace-nowrap select-none${col.hideOnMobile ? " hidden sm:table-cell" : ""}${canSort ? " cursor-pointer hover:text-foreground transition-colors" : ""}`}
                      >
                        <span className="inline-flex items-center gap-1">
                          {col.label}
                          {canSort && (
                            <span className="text-muted-foreground/50">
                              {active && sortDirNow === "asc" ? (
                                <ChevronUp size={11} className={sx("text-primary", "text-foreground")} />
                              ) : active && sortDirNow === "desc" ? (
                                <ChevronDown size={11} className={sx("text-primary", "text-foreground")} />
                              ) : (
                                <ChevronsUpDown size={11} />
                              )}
                            </span>
                          )}
                        </span>
                      </th>
                    );
                  })}
                  <th className={`${pinActions ? "sticky right-0 z-10 bg-card px-2 sm:px-4" : "px-4"} py-3 text-right text-[0.625rem] font-heading uppercase tracking-widest text-muted-foreground`}>
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className={sx("divide-y divide-border", "")}>
                {sorted.length === 0 ? (
                  <tr>
                    <td
                      colSpan={columns.length + 1}
                      className="px-4 py-10 text-center text-muted-foreground text-sm"
                    >
                      {search
                        ? "No records match your search."
                        : hasStatus && data.length > 0
                          ? `No ${statusNow} records. ${statusNow === "active" ? "Inactive" : "Active"} ones are under "${statusNow === "active" ? "Inactive" : "Active"}".`
                          : "No records yet. Add one above."}
                    </td>
                  </tr>
                ) : (
                  sorted.map((row) => {
                    const lockReason = isRowLocked?.(row) || null;
                    const deleteOnlyLockReason = isDeleteLocked?.(row) || null;
                    const editOnlyLockReason = isEditLocked?.(row) || null;
                    // None of the backends these pages call return the
                    // inserted row's real ID on POST — so a freshly-added
                    // row sits on this client-side placeholder ID until the
                    // page's invalidateQueries refetch replaces it with the
                    // real one. Editing/deleting during that brief window
                    // would PUT/DELETE to a NaN id (parseInt on
                    // "record-<timestamp>") and fail. Lock the row instead
                    // of letting that be the user's first sign anything was
                    // wrong.
                    const pendingLockReason = row._id.startsWith("record-")
                      ? "Still saving — try again in a moment"
                      : null;
                    return (
                    <tr
                      key={row._id}
                      className={`${sheet ? "" : `hover:bg-muted/20 transition-colors ${editingId === row._id ? "bg-primary/5 border-l-2 border-l-primary" : ""}`}${onRowClick ? " cursor-pointer" : ""}${rowClassName ? ` ${rowClassName(row) ?? ""}` : ""}`}
                      onClick={onRowClick ? (e) => { if (!(e.target as HTMLElement).closest("button, a, input, select, textarea, label")) onRowClick(row); } : undefined}
                      style={sheet && editingId === row._id ? { boxShadow: "inset 3px 0 0 hsl(var(--primary))" } : undefined}
                    >
                      {columns.map((col) => (
                        <td
                          key={col.key}
                          className={`px-4 py-3 text-foreground text-sm${col.hideOnMobile ? " hidden sm:table-cell" : ""}`}
                        >
                          {columnRenderers && columnRenderers[col.key] ? (
                            columnRenderers[col.key](row[col.key], row, data)
                          ) : col.key === "status" && sheet && typeof row[col.key] === "string" && row[col.key] ? (
                            // A worded status (Pending / Approved / Paid / Present …) shows its own word — only an on/off
                            // value means Active / Inactive. Solid = settled, red = stopped, hatched = still waiting.
                            <SheetMark
                              text={String(row[col.key])}
                              tone={/^inactive$/i.test(String(row[col.key])) ? "draft"
                                : /reject|cancel|absent|fail|bounce/i.test(String(row[col.key])) ? "stopped"
                                : /approv|paid|present|posted|closed|complete|active|cleared|holiday|week off/i.test(String(row[col.key])) ? "done"
                                : "waiting"}
                            />
                          ) : col.key === "status" && sheet ? (
                            <SheetMark text={row[col.key] ? "Active" : "Inactive"} tone={row[col.key] ? "done" : "none"} />
                          ) : col.key === "status" ? (
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[0.6875rem] font-heading border ${
                                row[col.key]
                                  ? "bg-primary/10 text-primary border-primary/20"
                                  : "bg-destructive/10 text-destructive border-destructive/20"
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full mr-1.5 ${row[col.key] ? "bg-primary" : "bg-destructive"}`}
                              />
                              {row[col.key] ? "Active" : "Inactive"}
                            </span>
                          ) : (
                            <span className="text-foreground">
                              {String(row[col.key] ?? "")}
                            </span>
                          )}
                        </td>
                      ))}
                      <td className={pinActions ? "sticky right-0 z-10 bg-card px-2 sm:px-4 py-3" : "px-4 py-3"}>
                        <div className="flex items-center justify-end gap-1">
                          {deleteConfirmId === row._id ? (
                            <>
                              {!sheet && <span className="text-[0.6875rem] text-muted-foreground mr-1">
                                Confirm?
                              </span>}
                              <button
                                onClick={() => handleDelete(row._id)}
                                className={sx("p-1.5 rounded-lg text-destructive hover:bg-destructive/10 transition-colors", "h-7 px-2 flex items-center gap-1 border border-destructive bg-destructive text-destructive-foreground font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em]")}
                                title="Confirm delete"
                              >
                                <Check size={13} />{sheet && " Delete"}
                              </button>
                              <button
                                onClick={() => setDeleteConfirmId(null)}
                                className={sx("p-1.5 rounded-lg text-muted-foreground hover:bg-muted transition-colors", ACT)}
                                title="Cancel"
                              >
                                <X size={13} />
                              </button>
                            </>
                          ) : (
                            <>
                              {viewConfig && (
                                <button data-row-view
                                  onClick={() => setViewRow(row)}
                                  className={sx("p-1.5 rounded-lg text-sky-500 hover:bg-sky-500/10 transition-colors", ACT)}
                                  title="View details"
                                >
                                  <Eye size={13} />
                                </button>
                              )}
                              {onPrint && (
                                <button
                                  onClick={() => onPrint(row)}
                                  className={sx("p-1.5 rounded-lg text-amber-500 hover:bg-[#ffe2021a] transition-colors", ACT)}
                                  title="Print"
                                >
                                  <Printer size={13} />
                                </button>
                              )}
                              {rowActions?.(row, data)}
                              {canEdit && !ownRowButtons?.(row) && (
                                (lockReason || editOnlyLockReason || pendingLockReason) ? (
                                  <button
                                    disabled
                                    className={sx("p-1.5 rounded-lg text-muted-foreground/30 cursor-not-allowed", "w-7 h-7 flex items-center justify-center text-muted-foreground/30 cursor-not-allowed")}
                                    title={lockReason || editOnlyLockReason || pendingLockReason || undefined}
                                  >
                                    <Edit2 size={13} />
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => handleEdit(row._id)}
                                    className={sx("p-1.5 rounded-lg text-blue-400 hover:bg-blue-400/10 transition-colors", ACT)}
                                    title="Edit"
                                  >
                                    <Edit2 size={13} />
                                  </button>
                                )
                              )}
                              {canDelete && !ownRowButtons?.(row) && (
                                (lockReason || deleteOnlyLockReason || pendingLockReason) ? (
                                  <button
                                    disabled
                                    className={sx("p-1.5 rounded-lg text-muted-foreground/30 cursor-not-allowed", "w-7 h-7 flex items-center justify-center text-muted-foreground/30 cursor-not-allowed")}
                                    title={lockReason || deleteOnlyLockReason || pendingLockReason || undefined}
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => setDeleteConfirmId(row._id)}
                                    className={sx("p-1.5 rounded-lg text-destructive hover:bg-destructive/10 transition-colors", "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-destructive hover:border-destructive transition-colors")}
                                    title="Delete"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                )
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          {server && server.total > server.pageSize && (() => {
            const pages = Math.max(1, Math.ceil(server.total / server.pageSize));
            const p = Math.min(server.page, pages);
            const from = (p - 1) * server.pageSize + 1, to = Math.min(server.total, p * server.pageSize);
            const nums = Array.from(new Set([1, p - 1, p, p + 1, pages])).filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
            const pbtn = (on: boolean) => `min-w-8 h-8 px-2 text-xs tabular-nums border ${on ? "border-foreground bg-foreground text-background" : "border-border hover:border-foreground"} disabled:opacity-40`;
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5">
                <span className="text-xs text-muted-foreground">{server.loading ? "Loading… " : ""}Showing <b className="tabular-nums text-foreground">{from}–{to}</b> of <b className="tabular-nums text-foreground">{server.total}</b></span>
                <div className="flex items-center gap-1">
                  <button className={pbtn(false)} disabled={p <= 1} onClick={() => server.onChange({ page: p - 1 })}>‹ Prev</button>
                  {nums.map((n, i) => (
                    <React.Fragment key={n}>
                      {i > 0 && n - nums[i - 1] > 1 && <span className="px-1 text-xs text-muted-foreground">…</span>}
                      <button className={pbtn(n === p)} onClick={() => server.onChange({ page: n })}>{n}</button>
                    </React.Fragment>
                  ))}
                  <button className={pbtn(false)} disabled={p >= pages} onClick={() => server.onChange({ page: p + 1 })}>Next ›</button>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* ── VIEW DETAIL MODAL ── */}
      {viewConfig && (
        <Dialog
          open={!!viewRow}
          onOpenChange={(open) => !open && setViewRow(null)}
        >
          <DialogContent className={sx("max-w-lg", "sheet-frame max-w-2xl p-8")} style={sheet ? { margin: 0 } : undefined}>
            <DialogHeader>
              {sheet ? (
                <div className="pb-4" style={{ borderBottom: RULE }}>
                  <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{title}</p>
                  <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1">{viewConfig.title}</DialogTitle>
                </div>
              ) : (
              <DialogTitle className="font-heading text-base">
                {viewConfig.title}
              </DialogTitle>
              )}
            </DialogHeader>
            {viewRow && (
              <div className={sx("grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 pt-1", "grid grid-cols-1 sm:grid-cols-2 gap-x-12 gap-y-6 pt-4")}>
                {(viewConfig.fieldsFor?.(viewRow) ?? viewConfig.fields).map(({ key, label, mono, render, wide }) => {
                  const val = viewRow[key];
                  const display =
                    typeof val === "boolean"
                      ? val
                        ? "Active"
                        : "Inactive"
                      : val != null && val !== ""
                        ? String(val)
                        : "—";
                  return (
                    <div key={key} className={wide ? "sm:col-span-2" : undefined}>
                      <p className={sx("text-[0.625rem] uppercase tracking-widest font-heading text-muted-foreground mb-0.5", "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground mb-1.5")}>
                        {label}
                      </p>
                      {render ? (
                        render(val, viewRow)
                      ) : (
                        <p
                          className={`text-sm text-foreground break-words ${mono ? sx("font-mono", "font-heading font-semibold tabular-nums") : "font-body"}`}
                        >
                          {display}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <div className={sx("flex justify-end gap-2 pt-2 border-t border-border mt-2", "flex justify-end gap-2 pt-4 mt-5")} style={sheet ? { borderTop: RULE } : undefined}>
              {onPrint && viewRow && (
                <button
                  onClick={() => {
                    onPrint(viewRow);
                  }}
                  className={sx("flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-heading border border-border text-muted-foreground hover:bg-muted transition-all", `${KEY} h-9 px-4 border border-foreground text-foreground hover:bg-primary/10`)}
                >
                  <Printer size={13} />
                  Print
                </button>
              )}
              <button
                onClick={() => setViewRow(null)}
                className={sx("flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-heading btn-module text-white transition-all", `${KEY} h-9 px-5 bg-foreground text-card border border-foreground`)}
              >
                Close
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
};