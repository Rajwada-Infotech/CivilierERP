import { storeyDisplay, storeyRank as sharedStoreyRank } from "@/lib/floorLabel";
import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidateRoomData } from "@/lib/roomQueries";
import { toast } from "sonner";
import { FileText, Upload, Sparkles, Loader2, CheckCircle2, ChevronDown, ChevronRight, Eye, Printer, Pencil, Trash2, Building2, Building, FolderTree, Layers, LayoutGrid, AlertTriangle } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { getProjectOverrides } from "@/api/unitLayoutOverrideApi";
import { getLayoutTypes, LAYOUT_TYPES_QUERY_KEY, type LayoutType } from "@/api/unitBhkConfigApi";
import { getRoomCategoryOptions, type RoomCategory } from "@/api/roomCategoryMasterApi";
import { resolveLayout, compositionText, roomTotal,
  type Level, type Position, type LayoutOverrideRow,
} from "@/lib/layoutResolve";
import { InlineLayoutEditor, type NodeType } from "./InlineLayoutEditor";
import { usePageRights } from "@/hooks/usePageRights";
import { useAuth } from "@/contexts/AuthContext";
import { safeHtml } from "@/utils/escapeHtml";
import { SheetShell, SheetMark } from "@/components/sheet/Sheet";
import {
  MasterPage,
  type DataChangeEvent,
  type RecordWithId,
  type FieldDef,
} from "@/components/MasterPage";
import { ExportMenu } from "@/components/ExportMenu";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import type { ExportColumn } from "@/lib/export";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { openBlueprintFrom, BLUEPRINT_ACCEPT, BLUEPRINT_MIME_TYPES } from "@/lib/openBlueprint";

import { isSuperAdminRole } from "@/contexts/auth.utils";
import { naturalCompare } from "@/lib/utils";
const API = "/api/room-master";

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const RULE = "1px solid hsl(var(--foreground))";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const ACT = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors";
const ACT_DEL = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-destructive hover:border-destructive transition-colors";

// A room's blueprint — its own, or else the floor drawing from Floor Master (the server falls back).
const openBlueprint = (roomId: string | number) => openBlueprintFrom(`${API}/${roomId}/blueprint`);

// Extracted out of the (now hidden, see hideTable below) MasterPage table's
// onPrint prop so the custom grouped table's own Print button can call it
// directly.
function printRoom(row: RecordWithId) {
  const win = window.open("", "_blank", "width=600,height=400");
  if (!win) return;
  win.document.write(safeHtml`
    <html><head><title>Room — ${row.roomName}</title>
    <style>body{font-family:sans-serif;padding:24px;color:#111}h2{margin-bottom:16px}table{border-collapse:collapse;width:100%}td{padding:6px 12px;border:1px solid #ddd;font-size:13px}td:first-child{font-weight:600;width:40%;background:#f5f5f5}</style>
    </head><body><h2>Room Card</h2><table>
      <tr><td>Project</td><td>${row.projectName || "—"}</td></tr>
      <tr><td>Block</td><td>${row.blockName || "—"}</td></tr>
      <tr><td>Unit</td><td>${row.unitName || "—"}</td></tr>
      <tr><td>Room Name</td><td>${row.roomName || "—"}</td></tr>
      <tr><td>Floor</td><td>${row.floor || "—"}</td></tr>
      <tr><td>Status</td><td>${row.isActive ? "Active" : "Inactive"}</td></tr>
    </table></body></html>
  `);
  win.document.close();
  win.print();
}

// The "custom" field's render prop is just a function, not a component, so
// it can't hold a ref/hook itself — pulled out into its own component so a
// hidden <input type="file"> + a normal styled <button> can drive it. The
// native input's own "block w-full" + pseudo-element styling used to leave
// a full-row invisible click target (clicking anywhere past the visible
// "Choose File"/"No file chosen" text still opened the picker) and its
// browser-default button never matched the app's own controls — this
// button-triggers-hidden-input pattern fixes both at once.
function BlueprintUploadField({
  value,
  onChange,
  formData,
}: {
  value: unknown;
  onChange: (v: unknown) => void;
  formData?: Record<string, unknown>;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const pendingFile = value as File | undefined;
  const existingName = formData?.blueprintFileName as string | undefined;
  const existingId = formData?._id as string | undefined;
  return (
    <div className="space-y-2">
      {pendingFile ? (
        <div className="flex items-center gap-2 border border-dashed border-foreground/50 px-3 py-2 text-sm">
          <Upload size={13} className="text-muted-foreground shrink-0" />
          <span className="flex-1 truncate">{pendingFile.name}</span>
          <span className="text-[0.625rem] text-muted-foreground shrink-0">Will upload on save</span>
        </div>
      ) : existingName ? (
        <button
          type="button"
          onClick={() => existingId && openBlueprint(existingId)}
          className="flex items-center gap-2 w-full border border-foreground/40 px-3 py-2 text-sm hover:border-foreground transition-colors text-left"
        >
          <FileText size={13} className="text-muted-foreground shrink-0" />
          <span className="flex-1 truncate font-medium text-foreground">{existingName}</span>
          <span className="text-[0.625rem] text-muted-foreground shrink-0">View current</span>
        </button>
      ) : formData?.floorBlueprintFileName ? (
        <button
          type="button"
          onClick={() => existingId && openBlueprint(existingId)}
          className="flex items-center gap-2 w-full border border-dashed border-foreground/40 px-3 py-2 text-sm hover:border-foreground transition-colors text-left"
        >
          <Layers size={13} className="text-muted-foreground shrink-0" />
          <span className="flex-1 truncate text-foreground">{String(formData.floorBlueprintFileName)}</span>
          <span className="text-[0.625rem] text-muted-foreground shrink-0">Floor's drawing — upload to use this room's own</span>
        </button>
      ) : (
        <p className="text-xs text-muted-foreground">No blueprint uploaded yet.</p>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={BLUEPRINT_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          if (!BLUEPRINT_MIME_TYPES.has(file.type)) {
            toast.warning("Choose a PDF, JPG or PNG file for the blueprint.");
            e.target.value = "";
            return;
          }
          onChange(file);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className={`${KEY} h-8 px-3 border border-foreground text-foreground hover:bg-primary/10`}
      >
        <Upload size={12} />
        {pendingFile || existingName ? "Replace file" : "Choose file"}
      </button>
    </div>
  );
}

// ── API helpers ────────────────────────────────────────────────────────────────
async function fetchRooms(): Promise<any[]> {
  const res = await fetchWithAuth(`${API}?activeOnly=1`);
  if (!res.ok) throw await failure(res, "Couldn't load the rooms.");
  return res.json().catch(() => []);
}

async function fetchProjectOptions(): Promise<
  { value: string; label: string }[]
> {
  const res = await fetchWithAuth(`${API}/projects`);
  if (!res.ok) throw await failure(res, "Couldn't load the projects.");
  const data: { Id: number; Name: string }[] = await res.json().catch(() => []);
  return data.map((p) => ({ value: String(p.Id), label: p.Name }));
}

type UnitOption = {
  Id: number;
  Name: string;
  ProjectId: number;
  BlockId: number;
  BlockName: string | null;
  UnitType: string | null;
  FloorNo: number | null;
  /** Land kept as a unit row (a plot) — never has rooms. */
  IsLand?: boolean;
  /** A villa built on a plot — no tower floor; its rooms sit on the villa's own floors. */
  IsVilla?: boolean;
};

// A villa's own floors (RoomMaster.Storey): Ground, then 1, 2 …, then named ones.
const storeyRank = sharedStoreyRank;
const storeyName = storeyDisplay;
// Villa rooms bottom floor first; rooms without a villa floor keep their order.
const byStorey = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  a.storey && b.storey ? storeyRank(String(a.storey)) - storeyRank(String(b.storey)) : 0;

// 0 = Ground -> "G", otherwise the numbered floor, same convention
// CrmProjectAutoSetupFloor.FloorLabel and the backend's own Floor-derivation
// (roomMaster.js POST/PUT/generate) already use — kept in sync here purely
// for display, the actual stored value always comes from the server.
function floorLabel(floorNo: number | null | undefined): string | null {
  if (floorNo == null) return null;
  return floorNo === 0 ? "G" : String(floorNo);
}

type UnitRoomsResponse = {
  unit: { Id: number; UnitName: string; UnitType: string | null };
  template: { quantity: number; alias: string }[];
  existing: { Id: number; RoomName: string; IsActive: boolean; BlueprintFileName: string | null }[];
};

async function fetchUnitRooms(unitId: string): Promise<UnitRoomsResponse> {
  const res = await fetchWithAuth(`${API}/unit-rooms/${unitId}`);
  if (!res.ok) throw await failure(res, "Failed to fetch this unit's rooms");
  return res.json();
}

// Preview of a unit's room template (from Unit Composition, keyed off its
// Unit Type) next to what's already been created for it, with a one-click
// bulk-create — this is what replaces the old one-room-at-a-time flow for
// the common case of "generate every room this unit's layout calls for".
// The Add Room form below still exists for anything the template doesn't
// cover.
function UnitRoomConfigCard({ unitId }: { unitId: string }) {
  const qc = useQueryClient();
  const [generating, setGenerating] = React.useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ["room-master-unit-rooms", unitId],
    queryFn: () => fetchUnitRooms(unitId),
  });

  const templateTotal = (data?.template ?? []).reduce((s, r) => s + r.quantity, 0);
  const activeExisting = (data?.existing ?? []).filter((r) => r.IsActive);
  const allCreated = templateTotal > 0 && activeExisting.length >= templateTotal;

  const handleGenerate = async () => {
    setGenerating(true);
    try {
      const res = await fetchWithAuth(`${API}/generate/${unitId}`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't create the rooms.");
      toast.success(body.message || "Rooms created");
      await invalidateRoomData(qc);
    } catch (e: any) {
      toast.error(e.message ?? "Couldn't create the rooms.");
    } finally {
      setGenerating(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground py-3">
        <Loader2 size={12} className="animate-spin" /> Loading room configuration…
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="border border-foreground/40 p-3 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className={LBL}>
          Room configuration{data.unit.UnitType ? ` — ${data.unit.UnitType}` : ""}
        </p>
        <button
          type="button"
          onClick={handleGenerate}
          disabled={generating || templateTotal === 0 || allCreated}
          className={`${KEY} h-8 px-3 bg-foreground text-card border border-foreground`}
        >
          {generating ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
          {allCreated ? "All rooms created" : "Create Rooms"}
        </button>
      </div>

      {data.template.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">
          {data.unit.UnitType
            ? `No room template set up for "${data.unit.UnitType}" — configure one in Unit Composition first.`
            : "This unit has no Unit Type set — set one in Unit Master first."}
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {data.template.map((t) => (
            <span key={t.alias} className="text-xs font-medium border border-foreground/40 px-2 py-1">
              {t.alias} <span className="text-muted-foreground">×{t.quantity}</span>
            </span>
          ))}
        </div>
      )}

      {activeExisting.length > 0 && (
        <div className="space-y-1">
          <p className="text-[0.6875rem] font-medium text-muted-foreground">
            {activeExisting.length} room{activeExisting.length === 1 ? "" : "s"} already tagged to this unit:
          </p>
          <div className="flex flex-wrap gap-1.5">
            {activeExisting.map((r) => (
              <span
                key={r.Id}
                className="inline-flex items-center gap-1 text-[0.6875rem] border border-foreground/40 px-2 py-0.5"
              >
                <CheckCircle2 size={10} className="text-foreground shrink-0" />
                {r.RoomName}
                {r.BlueprintFileName && (
                  <button
                    type="button"
                    onClick={() => openBlueprint(r.Id)}
                    className="text-foreground opacity-70 hover:opacity-100"
                    title="View blueprint"
                  >
                    <FileText size={10} />
                  </button>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// Bulk counterpart of the per-unit "Create Rooms" above: builds the rooms of
// every unit in a project (or one block) from each unit's own Unit
// Composition layout. For units that existed before rooms were generated
// automatically — units created from now on get theirs at creation.
// Idempotent/add-only server-side (roomMaster.js POST /generate-bulk).
function BulkGenerateRoomsPanel({ units }: { units: UnitOption[] }) {
  const qc = useQueryClient();
  const [projectId, setProjectId] = React.useState("");
  const [blockId, setBlockId] = React.useState("");
  const [running, setRunning] = React.useState(false);

  const { data: projects = [] } = useQuery<{ Id: number; Name: string }[]>({
    queryKey: ["room-master-projects"],
    queryFn: async () => {
      const res = await fetchWithAuth(`${API}/projects`);
      if (!res.ok) throw await failure(res, "Couldn't load the projects.");
      return res.json().catch(() => []);
    },
    staleTime: 10 * 60 * 1000,
  });

  const projectIdsWithUnits = React.useMemo(() => new Set(units.map((u) => String(u.ProjectId))), [units]);
  const projectOptions = projects.filter((p) => projectIdsWithUnits.has(String(p.Id)));
  const blockOptions = React.useMemo(() => {
    const m = new Map<string, string>();
    units.filter((u) => String(u.ProjectId) === projectId)
      .forEach((u) => m.set(String(u.BlockId), u.BlockName ?? `Block ${u.BlockId}`));
    return [...m.entries()].sort((a, b) => naturalCompare(a[1], b[1]));
  }, [units, projectId]);
  const unitCount = units.filter((u) => String(u.ProjectId) === projectId && (!blockId || String(u.BlockId) === blockId)).length;

  const handleRun = async () => {
    if (!projectId) return;
    const scope = blockId ? blockOptions.find(([id]) => id === blockId)?.[1] ?? "this block" : "this project";
    if (!window.confirm(`Generate & sync rooms for all ${unitCount} unit(s) in ${scope} from their Unit Composition layouts? Missing rooms are added; unused empty rooms are removed. Rooms with work or blueprints are always kept.`)) return;
    setRunning(true);
    try {
      const res = await fetchWithAuth(`${API}/generate-bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ProjectId: parseInt(projectId, 10), BlockId: blockId ? parseInt(blockId, 10) : null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't generate the rooms.");
      if (body.failed?.length) toast.warning(body.message);
      else toast.success(body.message || "Rooms generated");
      await invalidateRoomData(qc);
    } catch (e: any) {
      toast.error(e.message ?? "Couldn't generate the rooms.");
    } finally {
      setRunning(false);
    }
  };

  const selectCls = "h-9 border border-foreground/40 focus:border-foreground bg-card px-2 text-xs text-foreground outline-none min-w-[10rem]";
  return (
    <div className="bg-card p-4 flex flex-wrap items-end gap-3" style={{ border: RULE }}>
      <div className="flex-1 min-w-[14rem]">
        <p className={HEAD}>Generate rooms in bulk</p>
        <p className="text-xs text-muted-foreground mt-1">
          Syncs every unit's rooms to its Unit Composition layout — adds missing rooms and removes unused empty ones.
        </p>
      </div>
      <select value={projectId} onChange={(e) => { setProjectId(e.target.value); setBlockId(""); }} className={selectCls}>
        <option value="">Select Project</option>
        {projectOptions.map((p) => <option key={p.Id} value={String(p.Id)}>{p.Name}</option>)}
      </select>
      <select value={blockId} onChange={(e) => setBlockId(e.target.value)} disabled={!projectId} className={`${selectCls} disabled:opacity-50`}>
        <option value="">All Blocks</option>
        {blockOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <button
        type="button"
        onClick={handleRun}
        disabled={!projectId || running || unitCount === 0}
        className={`${KEY} h-9 px-4 bg-foreground text-card border border-foreground`}
      >
        {running ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
        {running ? "Generating…" : projectId ? `Generate for ${unitCount} unit(s)` : "Generate"}
      </button>
    </div>
  );
}

type UnitRoomGroup = {
  key: string;
  unitId: string;
  projectId: string;
  blockId: string;
  projectName: string;
  blockName: string;
  unitName: string;
  floorNo: number | null;
  bhkType: string | null;
  rooms: RecordWithId[];
  /** Built on a plot: listed under the block's "Villas" row, not a floor. */
  isVilla?: boolean;
};

// One collapsible level of the Room Records tree (Project / Block / Floor),
// indented by depth, with its rolled-up unit and room counts.
function TreeRow({ depth, expanded, onToggle, icon, label, units, rooms, strong = false, custom = false, chips, onEditLayout, editing = false, onDeleteLevel }: {
  depth: number; expanded: boolean; onToggle: () => void; icon: React.ReactNode;
  label: string; units: number; rooms: number; strong?: boolean;
  custom?: boolean; chips?: React.ReactNode; onEditLayout?: () => void; editing?: boolean; onDeleteLevel?: () => void;
}) {
  return (
    <div className="flex items-center hover:bg-primary/5 transition-colors">
      <button
        type="button"
        onClick={onToggle}
        className="flex-1 min-w-0 flex items-center gap-2.5 pr-2 py-2 text-left"
        style={{ paddingLeft: 16 + depth * 20 }}
      >
        {expanded ? <ChevronDown size={13} className="text-muted-foreground shrink-0" /> : <ChevronRight size={13} className="text-muted-foreground shrink-0" />}
        {icon}
        <span className={`truncate text-foreground ${strong ? "font-heading text-xs font-bold uppercase tracking-[0.1em]" : "text-sm font-medium"}`}>{label}</span>
        {custom && <CustomBadge />}
        {chips}
        <span className="ml-auto flex items-baseline gap-3 shrink-0 text-[0.6875rem] text-muted-foreground">
          <span><span className="font-heading font-semibold tabular-nums text-foreground">{units}</span> unit{units === 1 ? "" : "s"}</span>
          <span><span className="font-heading font-semibold tabular-nums text-foreground">{rooms}</span> room{rooms === 1 ? "" : "s"}</span>
        </span>
      </button>
      <div className="mr-3 flex items-center gap-1 shrink-0 w-[124px] justify-end">
        {onEditLayout && <EditLayoutButton onClick={onEditLayout} active={editing} />}
        {onDeleteLevel && rooms > 0 && (
          <button type="button" onClick={onDeleteLevel}
            className={ACT_DEL} aria-label="Delete rooms in this level"
            title={`Delete all ${rooms} room(s) in this level`}>
            <Trash2 size={13} />
          </button>
        )}
      </div>
    </div>
  );
}

function CustomBadge() {
  return (
    <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-foreground border border-dashed border-foreground px-1.5 py-0.5 shrink-0"
      title="This level has its own layout (overrides the one above)">
      Custom
    </span>
  );
}

function EditLayoutButton({ onClick, active = false }: { onClick: () => void; active?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-expanded={active}
      className={`${KEY} shrink-0 h-7 px-2 border ${
        active ? "bg-foreground text-card border-foreground" : "border-foreground/40 text-muted-foreground hover:text-foreground hover:border-foreground"}`}
      title="View / set this level's room layout">
      <LayoutGrid size={11} /> Layout
    </button>
  );
}

// "2 BHK · 6" chips: rooms per unit this level defines for each type in it.
function LayoutChips({ items }: { items: { label: string; total: number; text: string }[] }) {
  if (!items.length) return null;
  return (
    <span className="hidden md:flex items-center gap-1 min-w-0 overflow-hidden">
      {items.map((i) => (
        <span key={i.label} title={`${i.label}: ${i.text || "no rooms"}`}
          className="text-[0.625rem] text-muted-foreground border border-foreground/25 px-1.5 py-0.5 shrink-0">
          {i.label} · {i.total}
        </span>
      ))}
    </span>
  );
}

// Sentinel for a unit with no FloorNo set — real floor numbers are >= 0
// (0 = Ground), so this can never collide with an actual value.
const NO_FLOOR = "__none__";

// ── Fields ────────────────────────────────────────────────────────────────────
// A real cascade — Project -> Block -> Floor -> Unit — instead of a flat
// Unit dropdown with Block/Floor shown read-only afterwards. All four levels
// come from the same __units list (Unit Master, populated by CRM Auto
// Project Setup), filtered client-side at each step rather than round-
// tripping to /structure or /floor-units per selection. Block/Floor are
// still re-derived from the chosen Unit server-side on save (roomMaster.js
// POST/PUT) — these selects are purely a faster way to land on the right
// unit, not something the server trusts blindly.
const fields: FieldDef[] = [
  {
    name: "projectId",
    label: "Project",
    type: "select",
    required: true,
    asyncOptions: fetchProjectOptions,
  },
  {
    name: "blockId",
    label: "Block",
    type: "select",
    required: true,
    disabledWhen: (form) => !form?.projectId,
    disabledPlaceholder: "Select a project first",
    optionsProvider: (_data, _currentId, form) => {
      const units: UnitOption[] = (form?.__units as any) ?? [];
      const selectedProject = form?.projectId as string | undefined;
      const seen = new Map<string, string>();
      units
        .filter((u) => (selectedProject ? String(u.ProjectId) === selectedProject : true))
        .forEach((u) => {
          if (u.BlockId != null) seen.set(String(u.BlockId), u.BlockName || `Block ${u.BlockId}`);
        });
      return Array.from(seen, ([value, label]) => ({ value, label }))
        .sort((a, b) => naturalCompare(a.label, b.label));
    },
  },
  {
    name: "floorId",
    label: "Floor",
    type: "select",
    required: true,
    disabledWhen: (form) => !form?.blockId,
    disabledPlaceholder: "Select a block first",
    optionsProvider: (_data, _currentId, form) => {
      const units: UnitOption[] = (form?.__units as any) ?? [];
      const selectedBlock = form?.blockId as string | undefined;
      if (!selectedBlock) return [];
      const floorNos = new Set<number | null>();
      units
        .filter((u) => String(u.BlockId) === selectedBlock)
        .forEach((u) => floorNos.add(u.FloorNo));
      return Array.from(floorNos)
        .sort((a, b) => (a ?? -Infinity) - (b ?? -Infinity))
        .map((f) => ({
          value: f == null ? NO_FLOOR : String(f),
          label: f == null ? "No Floor" : `Floor ${floorLabel(f)}`,
        }));
    },
  },
  {
    name: "unitId",
    label: "Unit",
    type: "select",
    required: true,
    disabledWhen: (form) => !form?.floorId,
    disabledPlaceholder: "Select a floor first",
    optionsProvider: (_data, _currentId, form) => {
      const units: UnitOption[] = (form?.__units as any) ?? [];
      const selectedBlock = form?.blockId as string | undefined;
      const selectedFloor = form?.floorId as string | undefined;
      if (!selectedBlock || !selectedFloor) return [];
      return units
        .filter((u) => {
          if (String(u.BlockId) !== selectedBlock) return false;
          return selectedFloor === NO_FLOOR ? u.FloorNo == null : String(u.FloorNo) === selectedFloor;
        })
        .map((u) => ({ value: String(u.Id), label: u.Name }));
    },
  },
  // Rooms are created exclusively from the unit's template below (Create
  // Rooms) — there's no more manual "type a Room Name and Save" path, so
  // that field was removed; canCreate is hardcoded false on MasterPage to
  // match (the Save button only ever does Edit now).
  {
    name: "roomConfigPreview",
    label: "Room Configuration",
    type: "custom",
    fullWidth: true,
    render: ({ formData }) => {
      const unitId = formData?.unitId as string | undefined;
      if (!unitId) return null;
      return <UnitRoomConfigCard unitId={unitId} />;
    },
  },
  {
    name: "blueprintUpload",
    label: "Blueprint (PDF, JPG or PNG)",
    type: "custom",
    fullWidth: true,
    render: ({ value, onChange, formData }) => (
      <BlueprintUploadField value={value} onChange={onChange} formData={formData} />
    ),
  },
  {
    name: "isActive",
    label: "Status",
    type: "toggle",
    defaultValue: true,
  },
];

const columns = [
  { key: "projectName", label: "Project" },
  { key: "blockName", label: "Block" },
  { key: "unitName", label: "Unit" },
  { key: "roomName", label: "Room Name" },
  { key: "floor", label: "Floor" },
  { key: "isActive", label: "Status" },
];

const exportColumns: ExportColumn[] = [
  { header: "Project", accessor: "projectName" },
  { header: "Block", accessor: "blockName" },
  { header: "Unit", accessor: "unitName" },
  { header: "Room Name", accessor: "roomName" },
  { header: "Floor", accessor: "floor" },
  { header: "Status", accessor: "isActive" },
];

// Shared between MasterPage's own view modal (viewConfig, still reachable
// while the Add/Edit form is open) and the custom grouped table's own View
// dialog below, so the two never drift apart.
const roomViewFields: {
  key: string;
  label: string;
  render?: (val: unknown, row: RecordWithId) => React.ReactNode;
}[] = [
  { key: "projectName", label: "Project" },
  { key: "blockName", label: "Block" },
  { key: "unitName", label: "Unit" },
  { key: "roomName", label: "Room Name" },
  { key: "floor", label: "Floor" },
  { key: "isActive", label: "Status" },
  {
    key: "blueprintFileName",
    label: "Blueprint",
    render: (val, row) =>
      val ? (
        <button
          type="button"
          onClick={() => openBlueprint(row._id)}
          className="inline-flex items-center gap-1.5 text-sm text-foreground underline underline-offset-2 hover:no-underline"
        >
          <FileText size={13} className="shrink-0" />
          <span className="truncate">{String(val)}</span>
        </button>
      ) : row.floorBlueprintFileName ? (
        <button
          type="button"
          onClick={() => openBlueprint(row._id)}
          title="No drawing of its own: this room uses its floor's blueprint from Floor Master"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground"
        >
          <Layers size={13} className="shrink-0" />
          <span className="truncate">Floor · {String(row.floorBlueprintFileName)}</span>
        </button>
      ) : (
        <p className="text-sm text-muted-foreground">Not uploaded</p>
      ),
  },
];

// ── Component ─────────────────────────────────────────────────────────────────
const RoomMaster: React.FC = () => {
  const rights = usePageRights("civilworkdpr-room-master");
  const { currentUser } = useAuth();
  const canBulkDelete = isSuperAdminRole(currentUser?.role);
  const queryClient = useQueryClient();

  const {
    data: rooms,
    isLoading,
    error,
  } = useQuery({
    queryKey: ["room-master"],
    queryFn: fetchRooms,
    staleTime: 5 * 60 * 1000,
  });

  // Fetch all units once — passed into form as __units so optionsProvider /
  // the read-only block+floor displays can filter & look up by id, and
  // reused below for the Generate Rooms panel's own Project/Unit pickers.
  const { data: allUnits = [] } = useQuery<UnitOption[]>({
    queryKey: ["room-master-units"],
    queryFn: async () => {
      const res = await fetchWithAuth(`${API}/units`);
      if (!res.ok) throw await failure(res, "Couldn't load the units.");
      return res.json().catch(() => []);
    },
    staleTime: 5 * 60 * 1000,
  });

  // Backend → frontend shape; also inject __units so optionsProvider/render can see them
  const mappedData: RecordWithId[] = React.useMemo(() => {
    if (!Array.isArray(rooms)) return [];
    return rooms.map((item) => ({
      _id: String(item.Id),
      projectId: String(item.ProjectId),
      projectName: item.ProjectName ?? "",
      blockId: String(item.BlockId),
      blockName: item.BlockName ?? "",
      // Floor cascade field expects the raw FloorNo ("0" for Ground, NO_FLOOR
      // sentinel for none) — item.Floor is the display label ("G", "3", …)
      // computed server-side at save time, so undo floorLabel's "G" mapping
      // to get back to a value the Floor select's options actually contain.
      floorId: item.Floor === "G" ? "0" : item.Floor ? String(item.Floor) : NO_FLOOR,
      unitId: String(item.UnitId),
      unitName: item.UnitName ?? "",
      roomName: item.RoomName ?? "",
      roomCategoryId: item.RoomCategoryId ?? null,
      floor: item.Floor ?? "",
      // A villa room's own floor inside the villa (G, 1, 2 …); "" for flats.
      storey: item.Storey ?? "",
      isActive: Boolean(item.IsActive),
      blueprintFileName: item.BlueprintFileName ?? null,
      blueprintMimeType: item.BlueprintMimeType ?? null,
      floorBlueprintFileName: item.FloorBlueprintFileName ?? null,
    }));
  }, [rooms]);

  // Rooms grouped by their owning Unit — collapsible, same "PO grouping its
  // GRNs" pattern GRN.tsx uses. Sorted by Project/Block/Unit so the list
  // reads in the same order the old flat table's default sort did.
  const { data: projectList = [] } = useQuery<{ Id: number; Name: string }[]>({
    queryKey: ["room-master-projects"],
    queryFn: async () => {
      const res = await fetchWithAuth(`${API}/projects`);
      if (!res.ok) throw await failure(res, "Couldn't load the projects.");
      return res.json().catch(() => []);
    },
    staleTime: 10 * 60 * 1000,
  });

  const roomGroups = React.useMemo(() => {
    const projectName = new Map(projectList.map((p) => [String(p.Id), p.Name]));
    const map = new Map<string, UnitRoomGroup>();
    // Every active unit is a node — including one with no rooms yet, so a
    // unit that is out of sync with its layout is visible (0/7), not hidden.
    // Land (plots kept as unit rows) never has rooms, so it isn't listed —
    // unless a room somehow points at it (then the loop below still adds it).
    for (const u of allUnits) {
      if (u.IsLand) continue;
      map.set(`u:${u.Id}`, {
        key: `u:${u.Id}`, unitId: String(u.Id), projectId: String(u.ProjectId), blockId: String(u.BlockId),
        projectName: projectName.get(String(u.ProjectId)) || "", blockName: u.BlockName || "", unitName: u.Name || "",
        floorNo: u.FloorNo ?? null, bhkType: u.UnitType ?? null, rooms: [], isVilla: !!u.IsVilla,
      });
    }
    for (const r of mappedData) {
      const key = `u:${r.unitId}`;
      if (!map.has(key)) {
        // A room whose unit is no longer active — still listed, placed by
        // the room's own Project/Block/Floor.
        const floorNo = r.floor === "G" ? 0 : r.floor ? Number(r.floor) : null;
        map.set(key, {
          key, unitId: r.unitId as string, projectId: r.projectId as string, blockId: r.blockId as string,
          projectName: (r.projectName as string) || "", blockName: (r.blockName as string) || "", unitName: (r.unitName as string) || "",
          floorNo: Number.isFinite(floorNo as number) ? (floorNo as number) : null, bhkType: null, rooms: [],
        });
      }
      const g = map.get(key)!;
      if (!g.projectName && r.projectName) g.projectName = r.projectName as string;
      g.rooms.push(r);
    }
    return Array.from(map.values());
  }, [mappedData, allUnits, projectList]);

  // Room Records as a tree: Project > Block > Floor > Unit > Rooms. Every
  // level collapsible, collapsed by default; counts roll up at each level.
  const roomTree = React.useMemo(() => {
    const natural = naturalCompare;
    const projects = new Map<string, { key: string; name: string; blocks: Map<string, { key: string; name: string; floors: Map<string, { key: string; floorNo: number | null; units: UnitRoomGroup[] }> }> }>();
    for (const g of roomGroups) {
      if (!projects.has(g.projectId)) projects.set(g.projectId, { key: `p:${g.projectId}`, name: g.projectName || `Project #${g.projectId}`, blocks: new Map() });
      const p = projects.get(g.projectId)!;
      if (!p.blocks.has(g.blockId)) p.blocks.set(g.blockId, { key: `b:${g.projectId}-${g.blockId}`, name: g.blockName || "—", floors: new Map() });
      const b = p.blocks.get(g.blockId)!;
      // A villa has no tower floor: villas get their own row in the block.
      const fk = g.isVilla ? "villas" : g.floorNo == null ? "none" : String(g.floorNo);
      if (!b.floors.has(fk)) b.floors.set(fk, { key: `f:${g.projectId}-${g.blockId}-${fk}`, floorNo: g.floorNo, units: [] });
      b.floors.get(fk)!.units.push(g);
    }
    const count = (units: UnitRoomGroup[]) => ({ unitCount: units.length, roomCount: units.reduce((s, u) => s + u.rooms.length, 0) });
    return Array.from(projects.values()).sort((a, b) => natural(a.name, b.name)).map((p) => {
      const blocks = Array.from(p.blocks.values()).sort((a, b) => natural(a.name, b.name)).map((b) => {
        const floors = Array.from(b.floors.values())
          .sort((a, c) => (a.floorNo ?? Number.MAX_SAFE_INTEGER) - (c.floorNo ?? Number.MAX_SAFE_INTEGER))
          .map((f) => {
            const units = [...f.units].sort((a, c) => natural(a.unitName, c.unitName));
            return { ...f, units, ...count(units) };
          });
        const all = floors.flatMap((f) => f.units);
        return { key: b.key, blockIdNum: Number(b.key.split("-").pop()), name: b.name, floors, ...count(all) };
      });
      const all = blocks.flatMap((b) => b.floors.flatMap((f) => f.units));
      return { key: p.key, name: p.name, blocks, ...count(all) };
    });
  }, [roomGroups]);

  // Layout overrides of every project in the tree — drives the "Custom"
  // badges. One small request per project.
  const treeProjectIds = React.useMemo(() => roomTree.map((p) => Number(p.key.slice(2))).filter(Number.isInteger), [roomTree]);
  const { data: overrides = [] } = useQuery<LayoutOverrideRow[]>({
    queryKey: ["layout-overrides-project", treeProjectIds],
    queryFn: async () => (await Promise.all(treeProjectIds.map((id) => getProjectOverrides(id)))).flat(),
    enabled: treeProjectIds.length > 0,
    staleTime: 30 * 1000,
  });
  const isCustom = {
    project: (pid: number) => overrides.some((o) => o.ScopeLevel === "PROJECT" && o.ProjectId === pid),
    block: (bid: number) => overrides.some((o) => o.ScopeLevel === "BLOCK" && o.BlockId === bid),
    floor: (bid: number, floorNo: number | null) => floorNo != null && overrides.some((o) => o.ScopeLevel === "FLOOR" && o.BlockId === bid && floorNo >= (o.FloorFrom ?? 0) && floorNo <= (o.FloorTo ?? -1)),
    unit: (uid: number) => overrides.some((o) => o.ScopeLevel === "UNIT" && o.UnitId === uid),
  };

  // Global layouts (Unit Composition) by label — a unit's UnitType is its
  // layout type's Label (migration 477 canonicalized them).
  const { data: layoutTypes = [] } = useQuery<LayoutType[]>({ queryKey: LAYOUT_TYPES_QUERY_KEY, queryFn: getLayoutTypes, staleTime: 60 * 1000 });
  const typeByLabel = React.useMemo(() => new Map(layoutTypes.map((t) => [t.label, t])), [layoutTypes]);
  const { data: roomCategories = [] } = useQuery<RoomCategory[]>({ queryKey: ["room-categories-options"], queryFn: getRoomCategoryOptions, staleTime: 5 * 60 * 1000 });

  // Types present among some units, with counts — for a node's chips / editor.
  const typesOf = React.useCallback((units: UnitRoomGroup[]): NodeType[] => {
    const counts = new Map<string, number>();
    for (const u of units) if (u.bhkType) counts.set(u.bhkType, (counts.get(u.bhkType) || 0) + 1);
    return [...counts.entries()].map(([label, n]) => typeByLabel.get(label) && ({
      layoutTypeId: typeByLabel.get(label)!.id, label, units: n, global: typeByLabel.get(label)!.composition ?? [],
    })).filter(Boolean).sort((a, b) => naturalCompare((a as NodeType).label, (b as NodeType).label)) as NodeType[];
  }, [typeByLabel]);

  // What each type gets AT this level (ignoring exceptions below it).
  const chipsFor = (types: NodeType[], pos: Position, level: Level) => types.map((t) => {
    const r = resolveLayout(overrides, t.global, t.layoutTypeId, pos, level);
    return { label: t.label, total: roomTotal(r.composition), text: compositionText(r.composition) };
  });

  // Rooms a unit SHOULD have (its effective layout) vs what it has.
  const expectedRooms = (g: UnitRoomGroup) => {
    const t = g.bhkType ? typeByLabel.get(g.bhkType) : undefined;
    if (!t) return null;
    const r = resolveLayout(overrides, t.composition ?? [], t.id, {
      projectId: Number(g.projectId), blockId: Number(g.blockId), floorNo: g.floorNo, unitId: Number(g.unitId),
    });
    return roomTotal(r.composition);
  };

  // One inline layout editor open at a time; switching away from unsaved
  // changes asks first.
  const [editing, setEditing] = React.useState<{ key: string; level: Level; position: Position & { projectId: number }; types: NodeType[] } | null>(null);
  const editingDirty = React.useRef(false);
  const onDirtyChange = React.useCallback((d: boolean) => { editingDirty.current = d; }, []);
  const toggleEditor = (next: { key: string; level: Level; position: Position & { projectId: number }; types: NodeType[] }) => {
    if (editing?.key === next.key) {
      if (editingDirty.current && !window.confirm("Discard the unsaved layout changes?")) return;
      editingDirty.current = false;
      setEditing(null);
      return;
    }
    if (editing && editingDirty.current && !window.confirm("Discard the unsaved layout changes?")) return;
    editingDirty.current = false;
    setEditing(next);
  };
  const closeEditor = React.useCallback(() => { editingDirty.current = false; setEditing(null); }, []);
  const editorFor = (key: string) => editing?.key === key && (
    <InlineLayoutEditor
      key={key}
      level={editing.level}
      position={editing.position}
      types={editing.types}
      overrides={overrides}
      categories={roomCategories}
      canEdit={rights.canEdit}
      onClose={closeEditor}
      onDirtyChange={onDirtyChange}
    />
  );

  const allTreeKeys = React.useMemo(() => {
    const keys: string[] = [];
    for (const p of roomTree) {
      keys.push(p.key);
      for (const b of p.blocks) {
        keys.push(b.key);
        for (const f of b.floors) {
          keys.push(f.key);
          for (const u of f.units) keys.push(u.key);
        }
      }
    }
    return keys;
  }, [roomTree]);

  // Collapsed by default — the same reasoning as every other "N rows under
  // one parent" list in this app (Work Allocation's dependency chains,
  // Approval Inbox's per-module groups): a flat 21-row table was the actual
  // complaint, not any one unit's own room count.
  const [expandedUnits, setExpandedUnits] = React.useState<Set<string>>(new Set());
  const toggleUnit = (key: string) =>
    setExpandedUnits((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // Edit re-opens MasterPage's own Add/Edit form from outside — the table
  // itself is hidden (hideTable below) in favour of this grouped view, so
  // there's no in-table Edit button to click anymore.
  const [requestEditId, setRequestEditId] = React.useState<string | null>(null);
  const [requestEditKey, setRequestEditKey] = React.useState(0);
  const requestEdit = (id: string) => {
    setRequestEditId(id);
    setRequestEditKey((k) => k + 1);
  };
  const [viewRoom, setViewRoom] = React.useState<RecordWithId | null>(null);
  const [deletingRoom, setDeletingRoom] = React.useState<RecordWithId | null>(null);
  const [deletingLevel, setDeletingLevel] = React.useState<{ level: string; position: Position & { projectId: number }; name: string; roomCount: number } | null>(null);
  const [deletingLevelInFlight, setDeletingLevelInFlight] = React.useState(false);

  // externalFormPatch injects __units into the form so optionsProvider/render can filter/look up
  const unitsPatch = React.useMemo(() => ({ __units: allUnits }), [allUnits]);

  const toPayload = (r: Record<string, any>) => ({
    ProjectId: parseInt(r.projectId),
    UnitId: parseInt(r.unitId),
    RoomName: r.roomName?.trim() || null,
    IsActive: r.isActive !== false,
  });

  // Blueprint upload is a separate multipart request, kept out of
  // toPayload's plain-JSON body (a File can't be JSON.stringify'd
  // meaningfully) — fired right after the room record itself is
  // created/updated, once its id is known. A failure here is reported but
  // doesn't roll back the room save, same as Loan Sanction's own
  // document-attach-after-create flow.
  const uploadBlueprintIfStaged = async (roomId: string, record: Record<string, unknown>) => {
    const file = record.blueprintUpload as File | undefined;
    if (!file) return;
    const formData = new FormData();
    formData.append("file", file);
    const res = await fetchWithAuth(`${API}/${roomId}/blueprint`, {
      method: "POST",
      body: formData,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || "Blueprint upload failed");
    }
  };

  const handleDataEvent = async (event: DataChangeEvent) => {
    if (event.action === "add") {
      const res = await fetchWithAuth(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toPayload(event.record)),
      });
      // Read the body ONCE — ReadableStream can only be consumed once.
      // Previously: error-check path consumed body first, then the success
      // path tried to read it again and always got {}, so body.id was always
      // undefined and the blueprint upload received "undefined" as roomId.
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((body as any).error || "Couldn't add the room.");
      const newId = (body as any).id;
      if (!newId) throw new Error("Server did not return the new room ID");
      toast.success("Room added");
      try {
        await uploadBlueprintIfStaged(String(newId), event.record);
      } catch (err: any) {
        toast.warning(`Room saved, but the blueprint didn't upload: ${err.message} Open the room and upload it again.`);
      }
    }
    if (event.action === "update") {
      // toPayload's RoomName is always null now (the field is gone from the
      // form) — carry the room's existing name through instead, since the
      // backend still requires it and this form no longer edits it.
      const existing = mappedData.find((m) => m._id === event.id);
      const payload = { ...toPayload(event.record), RoomName: (existing?.roomName as string) || null };
      const res = await fetchWithAuth(`${API}/${event.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok)
        throw new Error((await res.json()).error || "Couldn't update the room.");
      toast.success("Room updated");
      try {
        await uploadBlueprintIfStaged(event.id, event.record);
      } catch (err: any) {
        toast.warning(`Room updated, but the blueprint didn't upload: ${err.message} Open the room and upload it again.`);
      }
    }
    if (event.action === "delete") {
      const res = await fetchWithAuth(`${API}/${event.id}`, {
        method: "DELETE",
      });
      if (!res.ok)
        throw new Error((await res.json()).error || "Couldn't delete the room.");
      toast.success("Room deleted");
    }
    await invalidateRoomData(queryClient);
  };

  if (isLoading)
    return <div className="p-6 text-sm text-muted-foreground">Loading rooms…</div>;
  if (error)
    return <div className="p-6 text-sm text-destructive">Failed to load rooms.</div>;

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Civil Work DPR", "Setup", "Flat Master"]} />
      <SheetShell
        eyebrow="CivilierERP · Civil Work DPR"
        title="Flat master"
        subtitle="Every room of every unit, by project, block and floor. Rooms are built from each unit's layout; a level can carry its own layout over the one above."
      >
      <div className="bg-card" style={{ border: RULE }}>
        <div className="statrow four" style={{ padding: "16px 16px 18px" }}>
          {[
            { label: "Projects", value: roomTree.length, note: "with rooms" },
            { label: "Units", value: roomGroups.length, note: "with rooms" },
            { label: "Rooms", value: mappedData.length, note: "in all" },
            { label: "Active", value: mappedData.filter((r) => r.isActive).length, note: "open for DPR work" },
          ].map((x) => (
            <div key={x.label}>
              <p className="label">{x.label}</p>
              <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9 }}>{x.value.toLocaleString("en-IN")}</p>
              <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</p>
            </div>
          ))}
        </div>
      </div>
      {rights.canCreate && <BulkGenerateRoomsPanel units={allUnits} />}
      <MasterPage
        title="Room"
        // Rooms are only ever created via the Room Configuration card's
        // "Create Rooms" (template-driven) — the manual Save-a-new-room path
        // is gone, so Save is disabled in Add mode regardless of the create
        // right. Edit still works, for toggling Active / swapping a blueprint.
        canCreate={false}
        canEdit={rights.canEdit}
        canDelete={rights.canDelete}
        fields={fields}
        columns={columns}
        initialData={mappedData}
        onDataEvent={handleDataEvent}
        // The records table itself is hidden in favour of the grouped-by-
        // Unit view below — requestEditId/requestEditKey re-opens this same
        // Add/Edit form from that view's own Edit button, exactly as if a
        // (now nonexistent) in-table Edit button had been clicked.
        hideTable
        requestEditId={requestEditId}
        requestEditKey={requestEditKey}
        // Inject __units + cascade-reset the fields below whichever level changed
        externalFormPatch={unitsPatch}
        externalFormPatchKey={allUnits.length}
        onFieldChange={(form, fieldName) => {
          if (fieldName === "projectId") {
            return { ...form, blockId: "", floorId: "", unitId: "" };
          }
          if (fieldName === "blockId") {
            return { ...form, floorId: "", unitId: "" };
          }
          if (fieldName === "floorId") {
            return { ...form, unitId: "" };
          }
          return form;
        }}
      />

      {/* ── Room Records — grouped by Unit, collapsible, same "PO groups its
          GRNs" pattern GRN.tsx uses. Row-level actions (View/Print/Edit/
          Delete) are unchanged from the old flat table, just reached from
          here instead. ── */}
      <div className="bg-card overflow-hidden" style={{ border: RULE }}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" style={{ borderBottom: RULE }}>
          <p className="flex items-baseline gap-2.5">
            <span className={HEAD}>Room records</span>
            <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">{mappedData.length}</span>
          </p>
          <div className="flex items-center gap-2">
          {roomTree.length > 0 && (
            <>
              <button type="button" onClick={() => setExpandedUnits(new Set(allTreeKeys))}
                className={`${KEY} h-8 px-3 border border-foreground/40 text-muted-foreground hover:text-foreground hover:border-foreground`}>
                Expand all
              </button>
              <button type="button" onClick={() => setExpandedUnits(new Set())}
                className={`${KEY} h-8 px-3 border border-foreground/40 text-muted-foreground hover:text-foreground hover:border-foreground`}>
                Collapse all
              </button>
            </>
          )}
          <ExportMenu
            data={mappedData}
            columns={exportColumns}
            title="Flat Master"
            filename="room-master"
            disabled={mappedData.length === 0}
          />
          </div>
        </div>

        {roomGroups.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">No rooms recorded yet.</p>
        ) : (
          <div className="divide-y divide-foreground/15">
            {roomTree.map((p) => (
              <div key={p.key}>
                {(() => {
                  const pos = { projectId: Number(p.key.slice(2)) };
                  const types = typesOf(p.blocks.flatMap((b) => b.floors.flatMap((f) => f.units)));
                  return (
                    <TreeRow depth={0} expanded={expandedUnits.has(p.key)} onToggle={() => toggleUnit(p.key)}
                      icon={<FolderTree size={13} className="text-foreground shrink-0" />} label={p.name} units={p.unitCount} rooms={p.roomCount} strong
                      custom={isCustom.project(pos.projectId)} chips={<LayoutChips items={chipsFor(types, pos, "PROJECT")} />}
                      editing={editing?.key === p.key}
                      onEditLayout={() => toggleEditor({ key: p.key, level: "PROJECT", position: pos, types })}
                      onDeleteLevel={canBulkDelete ? () => setDeletingLevel({ level: "PROJECT", position: pos, name: p.name, roomCount: p.roomCount }) : undefined} />
                  );
                })()}
                {editorFor(p.key)}
                {expandedUnits.has(p.key) && p.blocks.map((b) => (
                  <div key={b.key}>
                    {(() => {
                      const pos = { projectId: Number(p.key.slice(2)), blockId: b.blockIdNum };
                      const types = typesOf(b.floors.flatMap((f) => f.units));
                      return (
                        <TreeRow depth={1} expanded={expandedUnits.has(b.key)} onToggle={() => toggleUnit(b.key)}
                          icon={<Building size={13} className="text-muted-foreground shrink-0" />} label={`Block ${b.name}`} units={b.unitCount} rooms={b.roomCount}
                          custom={isCustom.block(b.blockIdNum)} chips={<LayoutChips items={chipsFor(types, pos, "BLOCK")} />}
                          editing={editing?.key === b.key}
                          onEditLayout={() => toggleEditor({ key: b.key, level: "BLOCK", position: pos, types })}
                          onDeleteLevel={canBulkDelete ? () => setDeletingLevel({ level: "BLOCK", position: pos, name: `Block ${b.name}`, roomCount: b.roomCount }) : undefined} />
                      );
                    })()}
                    {editorFor(b.key)}
                    {expandedUnits.has(b.key) && b.floors.map((f) => (
                      <div key={f.key}>
                        {(() => {
                          const pos = { projectId: Number(p.key.slice(2)), blockId: b.blockIdNum, floorNo: f.floorNo };
                          const types = typesOf(f.units);
                          const floorLabelText = f.key.endsWith("-villas") ? "Villas" : f.floorNo == null ? "No floor" : f.floorNo === 0 ? "Ground Floor" : `Floor ${f.floorNo}`;
                          return (
                            <TreeRow depth={2} expanded={expandedUnits.has(f.key)} onToggle={() => toggleUnit(f.key)}
                              icon={<Layers size={13} className="text-muted-foreground shrink-0" />}
                              label={floorLabelText}
                              units={f.unitCount} rooms={f.roomCount}
                              custom={isCustom.floor(b.blockIdNum, f.floorNo)}
                              chips={f.floorNo == null ? undefined : <LayoutChips items={chipsFor(types, pos, "FLOOR")} />}
                              editing={editing?.key === f.key}
                              onEditLayout={f.floorNo == null ? undefined : () => toggleEditor({ key: f.key, level: "FLOOR", position: pos, types })}
                              onDeleteLevel={canBulkDelete ? () => setDeletingLevel({ level: "FLOOR", position: pos, name: floorLabelText, roomCount: f.roomCount }) : undefined} />
                          );
                        })()}
                        {editorFor(f.key)}
                        {expandedUnits.has(f.key) && f.units.map((g) => {
                          const expanded = expandedUnits.has(g.key);
                          return (
                            <div key={g.key}>
                              <div className="flex items-center hover:bg-primary/5 transition-colors">
                              <button
                                type="button"
                                onClick={() => toggleUnit(g.key)}
                                className="flex-1 min-w-0 flex items-center gap-2.5 pr-2 py-2 text-left"
                                style={{ paddingLeft: 16 + 3 * 20 }}
                              >
                                {expanded ? (
                                  <ChevronDown size={13} className="text-muted-foreground shrink-0" />
                                ) : (
                                  <ChevronRight size={13} className="text-muted-foreground shrink-0" />
                                )}
                                <Building2 size={13} className="text-muted-foreground shrink-0" />
                                <span className="text-sm font-medium text-foreground">{g.unitName || "—"}</span>
                                {g.bhkType && (
                                  <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-foreground border border-foreground/40 px-1.5 py-0.5 shrink-0">
                                    {g.bhkType}
                                  </span>
                                )}
                                {isCustom.unit(Number(g.unitId)) && <CustomBadge />}
                                {(() => {
                                  // layout rooms only — a custom room with no category (e.g. "Pooja Room") is
                                  // an intentional extra the sync never touches, not a mismatch
                                  const active = g.rooms.filter((r) => r.isActive && r.roomCategoryId != null).length;
                                  const exp = expectedRooms(g);
                                  return exp != null && active !== exp ? (
                                    <span className="ml-auto inline-flex items-center gap-1 text-[0.6875rem] font-semibold tabular-nums text-destructive border border-destructive px-1.5 py-0.5 shrink-0"
                                      title={`Has ${active} active room(s); its layout calls for ${exp}. Run "Generate" in Generate Rooms in Bulk, or check the layout.`}>
                                      <AlertTriangle size={10} /> {active}/{exp} rooms
                                    </span>
                                  ) : (
                                    <span className="ml-auto text-[0.6875rem] text-muted-foreground shrink-0">
                                      <span className="font-heading font-semibold tabular-nums text-foreground">{g.rooms.length}</span> room{g.rooms.length === 1 ? "" : "s"}
                                    </span>
                                  );
                                })()}
                              </button>
                              <div className="mr-3 flex items-center gap-1 shrink-0 w-[124px] justify-end">
                                {g.bhkType && typeByLabel.get(g.bhkType) && (
                                  <EditLayoutButton active={editing?.key === g.key} onClick={() => toggleEditor({
                                    key: g.key, level: "UNIT",
                                    position: { projectId: Number(g.projectId), blockId: Number(g.blockId), floorNo: g.floorNo, unitId: Number(g.unitId) },
                                    types: typesOf([g]),
                                  })} />
                                )}
                                {canBulkDelete && g.rooms.length > 0 && (
                                  <button type="button" onClick={() => setDeletingLevel({ level: "UNIT", position: { projectId: Number(g.projectId), blockId: Number(g.blockId), floorNo: g.floorNo, unitId: Number(g.unitId) }, name: g.unitName, roomCount: g.rooms.length })}
                                    className={ACT_DEL} aria-label="Delete rooms in this unit"
                                    title={`Delete all ${g.rooms.length} room(s) in this unit`}>
                                    <Trash2 size={13} />
                                  </button>
                                )}
                              </div>
                              </div>
                              {editorFor(g.key)}

                              {expanded && (
                                <div className="overflow-x-auto">
                                  <table className="w-full text-sm">
                                    <thead>
                                      <tr className={`text-left ${LBL}`} style={{ boxShadow: "inset 0 -1px 0 hsl(var(--foreground) / 0.25)" }}>
                                        <th className="pr-3 py-2" style={{ paddingLeft: 16 + 4 * 20 + 8 }}>Room Name</th>
                                        <th className="px-3 py-2">Floor</th>
                                        <th className="px-3 py-2">Status</th>
                                        <th className="px-5 py-2 text-right">Actions</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {[...g.rooms].sort(byStorey).map((room) => (
                                        <tr key={room._id} className="hover:bg-primary/5">
                                          <td className="pr-3 py-2.5 font-medium text-foreground" style={{ paddingLeft: 16 + 4 * 20 + 8 }}>{room.roomName as string}</td>
                                          {/* A villa room's floor is the villa's own (Ground / 1 / 2); a flat's is the unit's. */}
                                          <td className="px-3 py-2.5 text-muted-foreground">{room.storey ? storeyName(String(room.storey)) : (room.floor as string) || "—"}</td>
                                          <td className="px-3 py-2.5">
                                            {room.isActive ? <SheetMark text="Active" tone="done" /> : <span className={LBL}>Inactive</span>}
                                          </td>
                                          <td className="px-5 py-2.5">
                                            <div className="flex items-center justify-end gap-1">
                                              <button data-row-view
                                                onClick={() => setViewRoom(room)}
                                                className={ACT}
                                                title="View"
                                              >
                                                <Eye size={13} />
                                              </button>
                                              <button
                                                onClick={() => printRoom(room)}
                                                className={ACT}
                                                title="Print"
                                              >
                                                <Printer size={13} />
                                              </button>
                                              {rights.canEdit && (
                                                <button
                                                  onClick={() => requestEdit(room._id)}
                                                  className={ACT}
                                                  title="Edit"
                                                >
                                                  <Pencil size={13} />
                                                </button>
                                              )}
                                              {rights.canDelete && (
                                                <button
                                                  onClick={() => setDeletingRoom(room)}
                                                  className={ACT_DEL}
                                                  title="Delete"
                                                >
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
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ── View dialog — same fields MasterPage's own viewConfig would have shown ── */}
      <Dialog open={!!viewRoom} onOpenChange={(open) => !open && setViewRoom(null)}>
        <DialogContent className="sheet-frame max-w-md" style={{ margin: 0 }}>
          <DialogHeader>
            <div className="pb-3" style={{ borderBottom: RULE }}>
              <p className={LBL}>Room</p>
              <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1">{(viewRoom?.roomName as string) || "Room details"}</DialogTitle>
            </div>
          </DialogHeader>
          {viewRoom && (
            <div className="space-y-3 pt-1">
              {roomViewFields.map((f) => (
                <div key={f.key} className="space-y-0.5">
                  <p className={LBL}>{f.label}</p>
                  <div className="text-sm text-foreground">
                    {f.render ? f.render(viewRoom[f.key], viewRoom) : String(viewRoom[f.key] ?? "—")}
                  </div>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Delete confirm dialog ── */}
      <Dialog open={!!deletingRoom} onOpenChange={(open) => !open && setDeletingRoom(null)}>
        <DialogContent className="sheet-frame max-w-sm" style={{ margin: 0 }}>
          <DialogHeader>
            <div className="pb-3" style={{ borderBottom: RULE }}>
              <p className={LBL}>Room</p>
              <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1">Delete room</DialogTitle>
            </div>
          </DialogHeader>
          <p className="text-sm text-muted-foreground pt-1">
            Delete <strong>{deletingRoom?.roomName as string}</strong>? This can't be undone.
          </p>
          <DialogFooter className="pt-3 gap-2" style={{ borderTop: RULE }}>
            <button onClick={() => setDeletingRoom(null)} className={`${KEY} h-9 px-4 border border-foreground text-foreground hover:bg-primary/10`}>
              Cancel
            </button>
            <button
              onClick={async () => {
                if (!deletingRoom) return;
                try {
                  await handleDataEvent({ action: "delete", id: deletingRoom._id, records: mappedData });
                } finally {
                  setDeletingRoom(null);
                }
              }}
              className={`${KEY} h-9 px-5 bg-destructive text-destructive-foreground border border-destructive`}
            >
              Delete
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Bulk Delete confirm dialog ── */}
      <Dialog open={!!deletingLevel} onOpenChange={(open) => { if (!open && !deletingLevelInFlight) setDeletingLevel(null); }}>
        <DialogContent className="sheet-frame max-w-sm" style={{ margin: 0 }}>
          <DialogHeader>
            <div className="pb-3" style={{ borderBottom: RULE }}>
              <p className={LBL}>{deletingLevel?.level ? deletingLevel.level.charAt(0) + deletingLevel.level.slice(1).toLowerCase() : "Level"}</p>
              <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1">Delete rooms</DialogTitle>
            </div>
          </DialogHeader>
          <p className="text-sm text-muted-foreground pt-1">
            Delete all <strong>{deletingLevel?.roomCount}</strong> room(s) in <strong>{deletingLevel?.name}</strong>?
            Rooms with work entries or blueprints will be automatically retained.
          </p>
          <DialogFooter className="pt-3 gap-2" style={{ borderTop: RULE }}>
            <button
              onClick={() => setDeletingLevel(null)}
              disabled={deletingLevelInFlight}
              className={`${KEY} h-9 px-4 border border-foreground text-foreground hover:bg-primary/10`}
            >
              Cancel
            </button>
            <button
              disabled={deletingLevelInFlight}
              onClick={async () => {
                if (!deletingLevel || deletingLevelInFlight) return;
                setDeletingLevelInFlight(true);
                try {
                  const res = await fetchWithAuth(`${API}/delete-bulk`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ level: deletingLevel.level, position: deletingLevel.position }),
                  });
                  const body = await res.json().catch(() => ({}));
                  if (!res.ok) throw new Error(body.error || "Couldn't delete the rooms.");
                  if (body.count === 0 && body.skipped > 0) toast.warning(body.message);
                  else toast.success(body.message || "Rooms deleted");
                  await invalidateRoomData(queryClient);
                  setDeletingLevel(null);
                } catch (e: any) {
                  toast.error(e.message || "Couldn't delete the rooms.");
                } finally {
                  setDeletingLevelInFlight(false);
                }
              }}
              className={`${KEY} h-9 px-5 bg-destructive text-destructive-foreground border border-destructive`}
            >
              {deletingLevelInFlight ? (
                <><Loader2 size={13} className="animate-spin" /> Deleting…</>
              ) : "Delete all"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </SheetShell>
    </>
  );
};

export default RoomMaster;
