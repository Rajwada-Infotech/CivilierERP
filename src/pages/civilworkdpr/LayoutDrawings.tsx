import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Eye, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { usePageRights } from "@/hooks/usePageRights";
import { SheetShell } from "@/components/sheet/Sheet";
import { KEY_LINE } from "@/components/sheet/sheetParts";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { DataTable, type ColumnDef } from "@/components/ui/DataTable";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { fmtIstDateTime } from "@/lib/istTime";
import { LayoutDrawingPreview, LayoutDrawingSlot, RoomLayoutStack, refreshLayoutQueries } from "@/components/civilworkdpr/LayoutDrawings";
import {
  LEVEL_LABEL, deleteLayoutDrawing, getLayoutTree, getUnitRooms,
  type LayoutDrawing, type LayoutLevel, type LayoutPlace, type LayoutTree,
} from "@/api/layoutDrawingsApi";

// Layout Drawings (Civil Work DPR > Setup, migration 781). One drawing per project, block, floor, unit or room; each
// room shows every drawing that covers it, the closest first — room, unit, floor of its block, floor of every block,
// block, project — in Work Allocation, Reporting and the phone app. Replaces the uploads that were in Floor Master and
// Flat Master.

type Option = { id: number; label: string };
const LEVELS: LayoutLevel[] = ["project", "block", "floor", "unit", "room"];
const LEVEL_HINT: Record<LayoutLevel, string> = {
  project: "Every room in the project shows it, unless a block, floor, unit or room has its own.",
  block: "Every room in the block shows it, unless its floor, unit or room has its own.",
  floor: "Every room on this floor shows it, unless its unit or room has its own. Choose All blocks for the same floor in every block; a block's own floor drawing comes first.",
  unit: "Every room in the unit shows it, unless the room has its own.",
  room: "Only this room shows it, above every other drawing.",
};

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const RULE = "1px solid hsl(var(--foreground))";
const ACT = "w-8 h-8 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors";
const inputCls = "w-full h-9 border border-foreground/40 focus:border-foreground bg-card px-3 text-sm text-foreground focus:outline-none disabled:opacity-50";
const ALL = "all";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetchWithAuth(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body as T;
}
const toOptions = (rows: unknown): Option[] =>
  (Array.isArray(rows) ? rows : []).map((r: any) => ({ id: Number(r.id), label: String(r.label ?? r.name ?? "") }));

const plural = (n: number, one: string) => `${n.toLocaleString("en-IN")} ${one}${n === 1 ? "" : "s"}`;

/** How much a drawing covers, in units (a room drawing covers one room). */
function coverage(d: Pick<LayoutDrawing, "level" | "blockId" | "floorNo" | "unitId">, units: LayoutTree["units"]): string {
  switch (d.level) {
    case "project": return plural(units.length, "unit");
    case "block": return plural(units.filter((u) => u.blockId === d.blockId).length, "unit");
    case "floor": return plural(units.filter((u) => u.floorNo === d.floorNo && (d.blockId == null || u.blockId === d.blockId)).length, "unit");
    case "unit": return "1 unit";
    default: return "1 room";
  }
}

export default function LayoutDrawings() {
  const rights = usePageRights("dpr-layout-drawings");
  const qc = useQueryClient();
  const [companyId, setCompanyId] = useState("");
  const [projectId, setProjectId] = useState("");

  const [level, setLevel] = useState<LayoutLevel>("project");
  const [blockSel, setBlockSel] = useState(""); // block id, or ALL (floor level: every block)
  const [floorSel, setFloorSel] = useState("");
  const [unitSel, setUnitSel] = useState("");
  const [roomSel, setRoomSel] = useState("");

  const { data: companies = [] } = useQuery({
    queryKey: ["enterprise-options", "C"],
    queryFn: async () => toOptions(await getJson("/api/enterprises/options?business_type=C")),
  });
  const { data: projects = [] } = useQuery({
    queryKey: ["enterprise-options", "P", companyId],
    queryFn: async () => toOptions(await getJson(`/api/enterprises/options?business_type=P&enterprise_id=${companyId}`)),
    enabled: !!companyId,
  });
  const { data: tree, isLoading } = useQuery({
    queryKey: ["dpr-layout-tree", projectId],
    queryFn: () => getLayoutTree(Number(projectId)),
    enabled: !!projectId,
  });
  const { data: rooms = [] } = useQuery({
    queryKey: ["dpr-layout-rooms", unitSel],
    queryFn: () => getUnitRooms(Number(unitSel)),
    enabled: level === "room" && !!unitSel,
  });

  const blocks = tree?.blocks ?? [];
  const units = tree?.units ?? [];
  const drawings = tree?.drawings ?? [];
  const projectName = projects.find((p) => String(p.id) === projectId)?.label ?? "the project";

  // Floors offered: for one block, its floors plus the all-block ones; for All blocks (or none chosen), every number.
  const floorOptions = useMemo(() => {
    const fl = tree?.floors ?? [];
    const pick = blockSel && blockSel !== ALL ? fl.filter((f) => f.blockId === Number(blockSel) || f.blockId == null) : fl;
    const byNo = new Map<number, string>();
    for (const f of pick) if (!byNo.has(f.floorNo) || f.floorLabel) byNo.set(f.floorNo, f.name);
    return [...byNo.entries()].sort((a, b) => a[0] - b[0]).map(([no, name]) => ({ no, name }));
  }, [tree?.floors, blockSel]);

  const unitOptions = useMemo(() => units.filter((u) =>
    (!blockSel || blockSel === ALL || u.blockId === Number(blockSel)) && (floorSel === "" || u.floorNo === Number(floorSel))), [units, blockSel, floorSel]);

  const resetBelow = (from: "level" | "block" | "floor" | "unit") => {
    if (from === "level") setBlockSel("");
    if (from === "level" || from === "block") setFloorSel("");
    if (from !== "unit") setUnitSel("");
    setRoomSel("");
  };

  // The place chosen, once it's complete.
  const place: LayoutPlace | null = useMemo(() => {
    if (!projectId) return null;
    const pid = Number(projectId);
    switch (level) {
      case "project": return { level, projectId: pid };
      case "block": return blockSel && blockSel !== ALL ? { level, projectId: pid, blockId: Number(blockSel) } : null;
      case "floor": return blockSel && floorSel !== "" ? { level, projectId: pid, blockId: blockSel === ALL ? null : Number(blockSel), floorNo: Number(floorSel) } : null;
      case "unit": return unitSel ? { level, projectId: pid, unitId: Number(unitSel) } : null;
      case "room": return unitSel && roomSel ? { level, projectId: pid, unitId: Number(unitSel), roomId: Number(roomSel) } : null;
    }
  }, [projectId, level, blockSel, floorSel, unitSel, roomSel]);

  // The drawing in use at that place, and the replaced or removed ones kept from it.
  const { here, earlier } = useMemo(() => {
    const isHere = (d: LayoutDrawing) => !!place && d.level === place.level
      && (place.level === "project"
        || (place.level === "block" && d.blockId === place.blockId)
        || (place.level === "floor" && d.floorNo === place.floorNo && (d.blockId ?? null) === (place.blockId ?? null))
        || (place.level === "unit" && d.unitId === place.unitId)
        || (place.level === "room" && d.roomId === place.roomId));
    return { here: drawings.find(isHere) ?? null, earlier: (tree?.earlier ?? []).filter(isHere) };
  }, [drawings, tree?.earlier, place]);

  const placeLabel = useMemo(() => {
    if (!place) return "";
    const blockName = blocks.find((b) => b.id === place.blockId)?.name;
    const floorName = floorOptions.find((f) => f.no === place.floorNo)?.name ?? `Floor ${place.floorNo}`;
    const unitName = units.find((u) => u.id === place.unitId)?.name;
    switch (place.level) {
      case "project": return projectName;
      case "block": return blockName ?? "the block";
      case "floor": return place.blockId == null ? `${floorName} · all blocks` : `${blockName} · ${floorName}`;
      case "unit": return `Unit ${unitName}`;
      case "room": return `${unitName} · ${rooms.find((r) => r.id === place.roomId)?.name ?? "the room"}`;
    }
  }, [place, blocks, floorOptions, units, rooms, projectName]);

  // "Change" on a listed drawing: aim the form at its place.
  const editPlace = (d: LayoutDrawing) => {
    setLevel(d.level);
    setBlockSel(d.level === "floor" ? (d.blockId == null ? ALL : String(d.blockId)) : d.level === "block" ? String(d.blockId) : "");
    setFloorSel(d.level === "floor" ? String(d.floorNo) : "");
    setUnitSel(d.unitId != null ? String(d.unitId) : "");
    setRoomSel(d.roomId != null ? String(d.roomId) : "");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const remove = async (d: LayoutDrawing) => {
    if (!window.confirm(`Remove the drawing for ${d.scopeLabel}? Its rooms will show the next drawing up (or none). Markup already drawn on it is kept.`)) return;
    try {
      await deleteLayoutDrawing(d.id);
      toast.success(`Drawing removed from ${d.scopeLabel}`);
      refreshLayoutQueries(qc);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const [openId, setOpenId] = useState<number | null>(null);
  const counts = LEVELS.map((l) => ({ level: l, n: drawings.filter((d) => d.level === l).length }));

  // The list follows the form above it: drawings at the chosen level, narrowed by whatever block, floor, unit or room
  // is picked. A block's floor also lists the all-block drawing for that floor, which its rooms show too.
  const [showAll, setShowAll] = useState(false);
  const shown = useMemo(() => {
    if (showAll) return drawings;
    const block = blockSel && blockSel !== ALL ? Number(blockSel) : null;
    const inUnits = new Set(unitOptions.map((u) => u.id));
    return drawings.filter((d) => {
      if (d.level !== level) return false;
      switch (level) {
        case "project": return true;
        case "block": return block == null || d.blockId === block;
        case "floor":
          return (blockSel === ALL ? d.blockId == null : block == null || d.blockId === block || d.blockId == null)
            && (floorSel === "" || d.floorNo === Number(floorSel));
        case "unit": return unitSel ? d.unitId === Number(unitSel) : d.unitId != null && inUnits.has(d.unitId);
        case "room":
          if (roomSel) return d.roomId === Number(roomSel);
          return unitSel ? d.unitId === Number(unitSel) : d.unitId != null && inUnits.has(d.unitId);
      }
    });
  }, [showAll, drawings, level, blockSel, floorSel, unitSel, roomSel, unitOptions]);
  const filterLabel = [
    LEVEL_LABEL[level].toLowerCase(),
    blockSel === ALL ? "all blocks" : blocks.find((b) => String(b.id) === blockSel)?.name,
    floorSel !== "" ? floorOptions.find((f) => String(f.no) === floorSel)?.name : null,
    unitSel ? units.find((u) => String(u.id) === unitSel)?.name : null,
    roomSel ? rooms.find((r) => String(r.id) === roomSel)?.name : null,
  ].filter(Boolean).join(" · ");

  const columns: ColumnDef<LayoutDrawing, unknown>[] = [
    { id: "level", header: "Level", cell: ({ row }) => <span className={LBL}>{LEVEL_LABEL[row.original.level]}</span> },
    { id: "for", header: "Applies to", cell: ({ row }) => <span className="font-medium">{row.original.level === "project" ? projectName : row.original.scopeLabel}</span> },
    { id: "file", header: "Drawing", cell: ({ row }) => <span className="truncate max-w-[16rem] inline-block align-bottom">{row.original.fileName}</span> },
    { id: "covers", header: "Covers", cell: ({ row }) => <span className="font-heading text-xs tabular-nums text-muted-foreground">{coverage(row.original, units)}</span> },
    { id: "uploaded", header: "Uploaded", cell: ({ row }) => <span className="text-xs text-muted-foreground tabular-nums">{fmtIstDateTime(row.original.uploadedAt)}{row.original.uploadedBy ? ` · ${row.original.uploadedBy}` : ""}</span> },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-1">
          <button onClick={() => setOpenId(row.original.id)} className={ACT} title="Open" aria-label="Open the drawing"><Eye size={14} /></button>
          {rights.canEdit && <button onClick={() => editPlace(row.original)} className={ACT} title="Replace" aria-label="Replace the drawing"><Pencil size={13} /></button>}
          {rights.canDelete && (
            <button onClick={() => remove(row.original)} className="w-8 h-8 flex items-center justify-center border border-transparent text-muted-foreground hover:text-destructive hover:border-destructive transition-colors" title="Remove" aria-label="Remove the drawing">
              <Trash2 size={13} />
            </button>
          )}
        </div>
      ),
    },
  ];

  const blockSelect = (allowAll: boolean, required: boolean) => (
    <div className="space-y-1.5">
      <label className={`${LBL} block`}>Block</label>
      <select className={inputCls} value={blockSel} onChange={(e) => { setBlockSel(e.target.value); resetBelow("block"); }}>
        <option value="">{required ? "— Select block —" : "Any block"}</option>
        {allowAll && <option value={ALL}>All blocks</option>}
        {blocks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </div>
  );
  const floorSelect = (disabled: boolean, required: boolean) => (
    <div className="space-y-1.5">
      <label className={`${LBL} block`}>Floor</label>
      <select className={inputCls} value={floorSel} disabled={disabled} onChange={(e) => { setFloorSel(e.target.value); resetBelow("floor"); }}>
        <option value="">{required ? "— Select floor —" : "Any floor"}</option>
        {floorOptions.map((f) => <option key={f.no} value={f.no}>{f.name}</option>)}
      </select>
    </div>
  );
  const unitSelect = (
    <div className="space-y-1.5">
      <label className={`${LBL} block`}>Unit</label>
      <select className={inputCls} value={unitSel} onChange={(e) => { setUnitSel(e.target.value); setRoomSel(""); }}>
        <option value="">{unitOptions.length ? "— Select unit —" : "No units here"}</option>
        {unitOptions.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
    </div>
  );

  return (
    <>
      <Breadcrumbs items={[{ label: "Civil Work DPR", path: "/civilworkdpr" }, { label: "Layout Drawings" }]} />
      <SheetShell
        eyebrow="CivilierERP · Civil Work DPR"
        title="Layout Drawings"
        subtitle="Upload a drawing once for a project, block, floor, unit or room. Each room shows every drawing that covers it, the closest first, in Work Allocation, Reporting and the phone app. Remove a closer one and the next one up shows again."
      >
        <div className="bg-card" style={{ border: RULE }}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4">
            <div className="space-y-1.5">
              <label className={`${LBL} block`}>Company</label>
              <select className={inputCls} value={companyId} onChange={(e) => { setCompanyId(e.target.value); setProjectId(""); resetBelow("level"); }}>
                <option value="">— Select company —</option>
                {companies.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className={`${LBL} block`}>Project</label>
              <select className={inputCls} value={projectId} disabled={!companyId} onChange={(e) => { setProjectId(e.target.value); resetBelow("level"); }}>
                <option value="">{companyId ? (projects.length ? "— Select project —" : "No projects for this company") : "— Select company first —"}</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </div>
          </div>
        </div>

        {projectId && (
          <div className="bg-card" style={{ border: RULE }}>
            <div className="statrow five" style={{ padding: "16px 16px 18px" }}>
              {counts.map((x) => (
                <div key={x.level}>
                  <p className="label">{LEVEL_LABEL[x.level]}</p>
                  <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9 }}>{x.n.toLocaleString("en-IN")}</p>
                  <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.n === 1 ? "drawing" : "drawings"}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {projectId && (
          <div className="bg-card" style={{ border: RULE }}>
            <div className="px-4 py-3" style={{ borderBottom: RULE }}>
              <span className="font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground">Add or replace a drawing</span>
            </div>
            <div className="p-4 space-y-4">
              <div role="radiogroup" aria-label="Where the drawing applies" className="inline-flex flex-wrap border border-foreground">
                {LEVELS.map((l) => (
                  <button
                    key={l}
                    type="button"
                    role="radio"
                    aria-checked={level === l}
                    onClick={() => { setLevel(l); resetBelow("level"); }}
                    className={`h-9 px-4 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${level === l ? "bg-foreground text-card" : "text-foreground hover:bg-muted"}`}
                  >
                    {LEVEL_LABEL[l]}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground max-w-[65ch]">{LEVEL_HINT[level]}</p>

              {level !== "project" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {level === "block" && blockSelect(false, true)}
                  {level === "floor" && <>{blockSelect(true, true)}{floorSelect(!blockSel, true)}</>}
                  {(level === "unit" || level === "room") && <>{blockSelect(false, false)}{floorSelect(false, false)}{unitSelect}</>}
                  {level === "room" && (
                    <div className="space-y-1.5">
                      <label className={`${LBL} block`}>Room</label>
                      <select className={inputCls} value={roomSel} disabled={!unitSel} onChange={(e) => setRoomSel(e.target.value)}>
                        <option value="">{unitSel ? (rooms.length ? "— Select room —" : "No rooms in this unit") : "— Select unit first —"}</option>
                        {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}{r.storey ? ` · ${r.storey}` : ""}</option>)}
                      </select>
                    </div>
                  )}
                </div>
              )}

              <LayoutDrawingSlot
                place={place}
                drawing={here}
                earlier={earlier}
                placeLabel={placeLabel}
                covers={place ? coverage({ level: place.level, blockId: place.blockId ?? null, floorNo: place.floorNo ?? null, unitId: place.unitId ?? null }, units) : undefined}
                canCreate={rights.canCreate}
                canEdit={rights.canEdit}
                canDelete={rights.canDelete}
              />

              {level === "room" && place && (
                <div className="space-y-1.5">
                  <p className={LBL}>What this room shows</p>
                  <RoomLayoutStack roomId={place.roomId!} emptyText="No drawing covers this room yet." />
                </div>
              )}
            </div>
          </div>
        )}

        <div className="bg-card overflow-hidden" style={{ border: RULE }}>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" style={{ borderBottom: RULE }}>
            <p className="flex items-baseline gap-2.5">
              <span className="font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground">Drawings</span>
              <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">
                {showAll ? drawings.length : `${shown.length} of ${drawings.length}`}
              </span>
              {!showAll && projectId && <span className="text-xs text-muted-foreground">{filterLabel}</span>}
            </p>
            {projectId && drawings.length > 0 && (
              <button type="button" onClick={() => setShowAll((v) => !v)} className={`${KEY_LINE} h-8 px-3`}>
                {showAll ? "Match the form" : "Show all"}
              </button>
            )}
          </div>
          <DataTable
            columns={columns}
            data={shown}
            loading={!!projectId && isLoading}
            emptyMessage={
              !projectId ? "Select a company and project to see its drawings."
                : !drawings.length ? "No drawings for this project yet."
                  : `No ${filterLabel} drawings. Pick other filters above, or Show all.`
            }
          />
        </div>
        <LayoutDrawingPreview drawings={shown} openId={openId} onOpen={setOpenId} />
      </SheetShell>
    </>
  );
}
