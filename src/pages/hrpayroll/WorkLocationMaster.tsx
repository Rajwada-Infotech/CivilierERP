// Work Location: the places employees work, found, seen and changed in one place. The list (or, while adding or editing, the
// form) sits beside one large map; picking a location in either shows it in the other.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Eye, Loader2, Pencil, Plus, Search, Trash2, Users, X } from "lucide-react";
import { toast } from "sonner";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { ExportMenu } from "@/components/ExportMenu";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HR_FIELD, HR_HEAD, HR_LBL, HR_NUM, HR_RULE, HrError, HrSkeleton, HrStatStrip } from "@/components/hrpayroll/HrUi";
import { LocationMapView, LocationWorkspace, emptyGeo, geoMissing, type GeoValue, type SavedPlace } from "@/components/hrpayroll/LocationAreaPicker";
import { PinMoveWarning } from "@/components/hrpayroll/PinMoveWarning";
import { ICON_ACT, ICON_ACT_RED } from "@/components/maintenance/maintParts";
import { SheetMark } from "@/components/sheet/Sheet";
import { KEY_INK, KEY_LINE, KEY_RED_SOLID } from "@/components/sheet/sheetParts";
import { usePageRights } from "@/hooks/usePageRights";
import type { ExportColumn } from "@/lib/export";
import { naturalCompare } from "@/lib/utils";
import {
  addWorkLocation,
  deleteWorkLocation,
  getLocationEmployees,
  getWorkLocations,
  updateWorkLocation,
  PinMoveError,
  type LocationEmployee,
  type PinMoveImpact,
  type WorkLocationRow,
} from "@/api/workLocationMasterApi";

const PAGE_KEY = "work-location-master";
const LIST_KEY = [PAGE_KEY];

interface Place extends SavedPlace {
  address: string;
  punchFor: string;
  visitFor: string;
}

const namesOf = (list: LocationEmployee[], kind: LocationEmployee["AccessType"]) =>
  list.filter((e) => e.AccessType === kind).map((e) => e.EmployeeName).join(", ");

/** `tagged` is this location's employees; undefined until they are read. */
const toPlace = (r: WorkLocationRow, tagged?: LocationEmployee[]): Place => ({
  id: String(r.LocationId),
  name: r.LocationName,
  code: r.LocationCode,
  lat: Number(r.Latitude),
  lng: Number(r.Longitude),
  radius: r.RadiusMeters,
  active: Boolean(r.IsActive),
  address: r.Address || "",
  employees: tagged && new Set(tagged.map((e) => e.EmployeeId)).size,
  punchFor: tagged ? namesOf(tagged, "Punch") : "",
  visitFor: tagged ? namesOf(tagged, "Visit") : "",
});

const statusText = (active: unknown) => (active ? "Active" : "Inactive");

const SORTS: { key: keyof Place; label: string }[] = [
  { key: "name", label: "Location Name" },
  { key: "code", label: "Location Code" },
  { key: "lat", label: "Latitude" },
  { key: "lng", label: "Longitude" },
  { key: "radius", label: "Area (m)" },
  { key: "employees", label: "Employees" },
  { key: "active", label: "Status" },
];

const exportColumns: ExportColumn[] = [
  { header: "Location Name", accessor: "name" },
  { header: "Location Code", accessor: "code" },
  { header: "Latitude", accessor: "lat" },
  { header: "Longitude", accessor: "lng" },
  { header: "Area Radius (m)", accessor: "radius" },
  { header: "Employees", accessor: "employees" },
  { header: "Address", accessor: "address" },
  { header: "Status", accessor: (r) => statusText(r.active) },
];

type StatusView = "active" | "inactive" | "all";
const STATUS_VIEWS: { key: StatusView; label: string }[] = [
  { key: "active", label: "Active" },
  { key: "inactive", label: "Inactive" },
  { key: "all", label: "All" },
];

/** The form: a new location when `id` is missing. */
interface FormState {
  id?: string;
  name: string;
  code: string;
  active: boolean;
  geo: GeoValue;
}
const emptyForm = (): FormState => ({ name: "", code: "", active: true, geo: emptyGeo });
const formOf = (p: Place): FormState => ({
  id: p.id, name: p.name, code: p.code, active: p.active,
  geo: { latitude: String(p.lat), longitude: String(p.lng), radius: String(p.radius), address: p.address },
});

// A new location being typed survives a refresh; Cancel or Save clears it.
const DRAFT_KEY = "work-location-draft";
const readDraft = (): FormState | null => {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    return d ? { ...emptyForm(), ...d, id: undefined, geo: { ...emptyGeo, ...d.geo } } : null;
  } catch {
    return null;
  }
};
const writeDraft = (f: FormState | null) => {
  try {
    if (f && JSON.stringify({ ...f, id: undefined }) !== JSON.stringify(emptyForm())) localStorage.setItem(DRAFT_KEY, JSON.stringify(f));
    else localStorage.removeItem(DRAFT_KEY);
  } catch {
    // Storage blocked or full: the draft just isn't kept.
  }
};

const WorkLocationMaster: React.FC = () => {
  const rights = usePageRights(PAGE_KEY);
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: LIST_KEY, queryFn: getWorkLocations, staleTime: 60 * 1000 });
  const { data: tags } = useQuery({ queryKey: [...LIST_KEY, "employees"], queryFn: getLocationEmployees, staleTime: 60 * 1000 });

  const [search, setSearch] = useState("");
  const [view, setView] = useState<StatusView>("active");
  const [sort, setSort] = useState<{ key: keyof Place; desc: boolean }>({ key: "name", desc: false });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(readDraft);
  const [saving, setSaving] = useState(false);
  const [impact, setImpact] = useState<PinMoveImpact | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const places = useMemo(() => {
    const byLocation = new Map<number, LocationEmployee[]>();
    for (const t of tags ?? []) byLocation.set(t.LocationId, [...(byLocation.get(t.LocationId) ?? []), t]);
    return (Array.isArray(data) ? data : []).map((r) => toPlace(r, tags && (byLocation.get(r.LocationId) ?? [])));
  }, [data, tags]);
  const active = places.filter((p) => p.active);
  const counts: Record<StatusView, number> = { active: active.length, inactive: places.length - active.length, all: places.length };

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return places
      .filter((p) => view === "all" || p.active === (view === "active"))
      .filter((p) => !q || [p.name, p.code, p.address, p.lat, p.lng, p.radius, p.punchFor, p.visitFor].some((x) => String(x).toLowerCase().includes(q)))
      .sort((a, b) => {
        const x = a[sort.key], y = b[sort.key];
        const c = typeof x === "string" ? naturalCompare(x, y) : Number(x ?? 0) - Number(y ?? 0);
        return sort.desc ? -c : c;
      });
  }, [places, view, search, sort]);

  useEffect(() => { if (form && !form.id) writeDraft(form); }, [form]);

  const open = useCallback((f: FormState) => {
    setConfirmId(null);
    setSelectedId(null);
    setForm(f);
    panelRef.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const edit = useCallback((id: string) => {
    const p = places.find((x) => x.id === id);
    if (p) open(formOf(p));
  }, [places, open]);
  const close = () => {
    writeDraft(null);
    setSelectedId(form?.id ?? null);
    setForm(null);
  };
  const select = useCallback((id: string) => {
    setSelectedId(id);
    // Only the list scrolls (not the page, which would take the map away on a phone).
    const list = listRef.current, row = list?.querySelector<HTMLElement>(`[data-id="${id}"]`);
    if (list && row) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - (list.clientHeight - row.clientHeight) / 2;
  }, []);

  /** Chosen in the list: on a phone the map is above it, so bring it into view. */
  const pick = (id: string | null) => {
    setSelectedId(id);
    if (id) panelRef.current?.querySelector(".leaflet-container")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  const needed = form ? [...(form.name.trim() ? [] : ["Location Name"]), ...(form.code.trim() ? [] : ["Location Code"]), ...geoMissing(form.geo)] : [];
  const allowed = form?.id ? rights.canEdit : rights.canCreate;

  /** `confirmMove`: the user has seen the old and new pin and confirmed the change. */
  const save = async (confirmMove = false) => {
    if (!form || needed.length || !allowed || saving) return;
    setSaving(true);
    const code = form.code.trim();
    const payload = {
      LocationName: form.name.trim(),
      LocationCode: code,
      Latitude: form.geo.latitude.trim(),
      Longitude: form.geo.longitude.trim(),
      Address: form.geo.address.trim() || null,
      RadiusMeters: Number(form.geo.radius),
      IsActive: form.active,
    };
    try {
      if (form.id) await updateWorkLocation(Number(form.id), { ...payload, confirmMove });
      else await addWorkLocation(payload);
      toast.success(`Work Location ${form.id ? "updated" : "saved"}`);
      setImpact(null);
      await queryClient.invalidateQueries({ queryKey: LIST_KEY });
      // Back to the list, on the location just saved, with nothing hiding it.
      const row = queryClient.getQueryData<WorkLocationRow[]>(LIST_KEY)?.find((r) => r.LocationCode === code);
      writeDraft(null);
      setForm(null);
      setSearch("");
      setView((v) => (v === "all" || (v === "active") === form.active ? v : "all"));
      setSelectedId(row ? String(row.LocationId) : null);
    } catch (err) {
      if (err instanceof PinMoveError) setImpact(err.impact);
      else toast.error(err instanceof Error ? err.message : "Failed to save. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    setConfirmId(null);
    try {
      await deleteWorkLocation(Number(id));
      toast.success("Work Location deleted");
      setSelectedId((s) => (s === id ? null : s));
      await queryClient.invalidateQueries({ queryKey: LIST_KEY });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete. Please try again.");
    }
  };

  const detail = detailId ? places.find((p) => p.id === detailId) : undefined;
  const stats = [
    { label: "Total", value: counts.all },
    { label: "Active", value: counts.active },
    { label: "Inactive", value: counts.inactive },
    { label: "Employees assigned", value: tags ? new Set(tags.map((t) => t.EmployeeId)).size : "—" },
    { label: "No employees", value: tags ? active.filter((p) => p.employees === 0).length : "—" },
  ];

  const rowActions = (p: Place) => confirmId === p.id ? (
    <>
      <button type="button" title="Confirm delete" onClick={() => void remove(p.id)} className={`${KEY_RED_SOLID} h-7 px-2`}><Check size={13} /> Delete</button>
      <button type="button" title="Cancel" aria-label="Cancel" onClick={() => setConfirmId(null)} className={ICON_ACT}><X size={13} /></button>
    </>
  ) : (
    <>
      <button type="button" title="View details" aria-label="View details" onClick={() => setDetailId(p.id)} className={ICON_ACT}><Eye size={14} /></button>
      {rights.canEdit && <button type="button" title="Edit" aria-label="Edit" onClick={() => edit(p.id)} className={ICON_ACT}><Pencil size={13} /></button>}
      {rights.canDelete && <button type="button" title="Delete" aria-label="Delete" onClick={() => setConfirmId(p.id)} className={ICON_ACT_RED}><Trash2 size={13} /></button>}
    </>
  );

  const list = (
    <>
      <div className="space-y-2.5 p-3" style={{ borderBottom: HR_RULE }}>
        <div className="flex items-baseline gap-2.5">
          <h2 className={HR_HEAD}>Work Location records</h2>
          <span className={`${HR_NUM} text-[0.6875rem] text-muted-foreground`}>{shown.length}</span>
        </div>
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input className={`${HR_FIELD} !pl-8`} value={search} placeholder="Search..." aria-label="Search" onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="flex border border-foreground" role="tablist" aria-label="Show records">
          {STATUS_VIEWS.map((s, i) => (
            <button key={s.key} type="button" role="tab" aria-selected={view === s.key} onClick={() => setView(s.key)}
              className={`${i ? "border-l border-foreground " : ""}h-8 flex-1 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${view === s.key ? "bg-foreground text-card" : "text-muted-foreground hover:bg-primary/10 hover:text-foreground"}`}>
              {s.label} <span className="tabular-nums">{counts[s.key]}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <select className={`${HR_FIELD} flex-1`} aria-label="Sort" value={sort.key} onChange={(e) => setSort({ key: e.target.value as keyof Place, desc: false })}>
            {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
          <button type="button" aria-label="Sort" aria-pressed={sort.desc} onClick={() => setSort((s) => ({ ...s, desc: !s.desc }))} className={`${KEY_LINE} h-9 w-9 shrink-0`}>
            {sort.desc ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
          </button>
        </div>
      </div>
      <ul ref={listRef} className="thin-scroll min-h-0 flex-1 divide-y divide-border lg:overflow-y-auto">
        {shown.length === 0 && <li className="px-4 py-10 text-center text-sm text-muted-foreground">{search ? "No records match your search." : places.length ? `No ${view} records.` : "No records yet."}</li>}
        {shown.map((p) => {
          const on = p.id === selectedId;
          return (
            <li key={p.id} data-id={p.id} className={on ? "bg-primary/10" : "hover:bg-primary/5"} style={on ? { boxShadow: "inset 3px 0 0 hsl(var(--foreground))" } : undefined}>
              <button type="button" aria-pressed={on} onClick={() => pick(on ? null : p.id)}
                className="block w-full px-4 pb-1 pt-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/40">
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0 break-words text-sm font-semibold text-foreground">{p.name}</span>
                  <span className="shrink-0"><SheetMark text={statusText(p.active)} tone={p.active ? "done" : "draft"} /></span>
                </span>
                {p.address && <span className="mt-1 line-clamp-2 text-xs text-muted-foreground" title={p.address}>{p.address}</span>}
              </button>
              <div className="flex items-center justify-between gap-2 px-4 pb-2">
                <span className={`${HR_NUM} flex min-w-0 items-center gap-3 text-xs font-semibold text-foreground`}>
                  <span className="truncate">{p.code}</span>
                  <span title="Area (m)" className="shrink-0">{p.radius} m</span>
                  {p.employees != null && <span title="Employees" className="inline-flex shrink-0 items-center gap-1"><Users size={12} aria-label="Employees" /> {p.employees}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-0.5">{rowActions(p)}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );

  const star = <span className="text-destructive">*</span>;
  const formPanel = (f: FormState, geoFields: React.ReactNode) => (
    <>
      <div className="flex items-start justify-between gap-3 p-3" style={{ borderBottom: HR_RULE }}>
        <div>
          <h2 className={HR_HEAD}>{f.id ? "Edit Work Location" : "Add Work Location"}</h2>
          <p className="mt-0.5 text-[0.6875rem] text-muted-foreground">Fields marked {star} are required</p>
        </div>
        <button type="button" aria-label="Cancel" title="Cancel" onClick={close} disabled={saving} className={ICON_ACT}><X size={14} /></button>
      </div>
      <div className="thin-scroll min-h-0 flex-1 space-y-3.5 p-3 lg:overflow-y-auto">
        <label className="block">
          <span className={`mb-1.5 block ${HR_LBL}`}>Location Name {star}</span>
          <input className={HR_FIELD} value={f.name} maxLength={100} onChange={(e) => setForm({ ...f, name: e.target.value })} />
        </label>
        <div className="flex items-end gap-3">
          <label className="block min-w-0 flex-1">
            <span className={`mb-1.5 block ${HR_LBL}`}>Location Code {star}</span>
            <input className={HR_FIELD} value={f.code} maxLength={30} onChange={(e) => setForm({ ...f, code: e.target.value.toUpperCase() })} />
          </label>
          <div className="flex h-9 flex-1 items-center gap-2.5">
            <button type="button" role="switch" aria-checked={f.active} aria-label="Status" onClick={() => setForm({ ...f, active: !f.active })}
              className={`relative h-4 w-7 shrink-0 border border-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40 ${f.active ? "bg-foreground" : "bg-card"}`}>
              <span className={`absolute top-[2px] h-2.5 w-2.5 transition-all ${f.active ? "left-[14px] bg-card" : "left-[2px] bg-foreground"}`} />
            </button>
            <span className="text-xs">
              <span className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em]">Status</span>
              <span className="text-muted-foreground"> — {statusText(f.active)}</span>
            </span>
          </div>
        </div>
        {geoFields}
      </div>
      <div className="space-y-2.5 p-3" style={{ borderTop: HR_RULE }}>
        <div className="text-[0.6875rem] text-muted-foreground" aria-live="polite">
          {needed.length ? `Still needed: ${needed.join(", ")}` : <SheetMark text="Ready to save" tone="done" />}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={close} disabled={saving} className={`${KEY_LINE} h-9 px-4`}>Cancel</button>
          <button type="button" onClick={() => void save()} disabled={needed.length > 0 || !allowed || saving} className={`${KEY_INK} h-9 flex-1 px-3`}>
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {f.id ? "Update" : "Save"}
          </button>
        </div>
      </div>
    </>
  );

  const line = (label: string, text: React.ReactNode, wide = false) => (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <p className={`mb-1 ${HR_LBL}`}>{label}</p>
      <div className="break-words text-sm text-foreground">{text || "—"}</div>
    </div>
  );

  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Setup", "Work Location"]} />
      <HrPayrollShell
        title="Work Location"
        subtitle="Where employees work — name, map point, address and marked area"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <ExportMenu data={shown as unknown as Record<string, unknown>[]} columns={exportColumns} title="Work Location Master" filename="work-location-master" disabled={!shown.length} />
            {rights.canCreate && <button type="button" disabled={!!form} onClick={() => open(emptyForm())} className={`${KEY_INK} h-9 px-4`}><Plus size={13} /> New Entry</button>}
          </div>
        }
      >
        {isLoading ? (
          <HrSkeleton />
        ) : error ? (
          <HrError text="Couldn't load the work locations." />
        ) : (
          <>
            <HrStatStrip items={stats} />
            <div ref={panelRef} className="scroll-mt-20">
              <LocationWorkspace
                value={form?.geo ?? null}
                onChange={(geo) => setForm((f) => f && { ...f, geo })}
                home={form?.id ? places.find((p) => p.id === form.id) : undefined}
                saved={form ? places : shown}
                currentId={form ? (form.id ?? "new") : undefined}
                selectedId={form ? null : selectedId}
                onSelect={form ? undefined : select}
                onEditSaved={rights.canEdit && !form ? edit : undefined}
              >
                {(geoFields) => (form ? formPanel(form, geoFields) : list)}
              </LocationWorkspace>
            </div>
          </>
        )}
        {impact && <PinMoveWarning impact={impact} saving={saving} onBack={() => setImpact(null)} onConfirm={() => void save(true)} />}
        {detail && (
          <Dialog open onOpenChange={(o) => { if (!o) setDetailId(null); }}>
            <DialogContent className="sheet-frame max-w-2xl" style={{ margin: 0 }}>
              <DialogHeader>
                <div className="pb-3" style={{ borderBottom: HR_RULE }}>
                  <p className={HR_LBL}>Work Location</p>
                  <DialogTitle className="mt-1 font-heading text-lg font-bold tracking-tight">Work Location Details</DialogTitle>
                </div>
              </DialogHeader>
              <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                {line("Location Name", detail.name)}
                {line("Location Code", detail.code)}
                {line("Latitude", <span className={HR_NUM}>{detail.lat.toFixed(6)}</span>)}
                {line("Longitude", <span className={HR_NUM}>{detail.lng.toFixed(6)}</span>)}
                {line("Area Radius (metres)", <span className={HR_NUM}>{detail.radius}</span>)}
                {line("Status", statusText(detail.active))}
                {line("Punch Office for", detail.punchFor, true)}
                {line("Visit Office for", detail.visitFor, true)}
                {line("Address", detail.address, true)}
                {line("Map", <LocationMapView latitude={detail.lat} longitude={detail.lng} radius={detail.radius} />, true)}
              </div>
              <a className="text-xs underline underline-offset-2" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${detail.lat},${detail.lng}`}>Open in Google Maps</a>
            </DialogContent>
          </Dialog>
        )}
      </HrPayrollShell>
    </>
  );
};

export default WorkLocationMaster;
