import { fetchWithAuth } from "@/lib/fetchWithAuth";

// Layout Drawings (Civil Work DPR > Setup, migration 781): one drawing per project, block, floor, unit or room. A room
// shows every drawing that covers it, the closest first: room → unit → floor of its block → floor of all blocks →
// block → project.

const BASE = "/api/dpr-layout-drawings";

export type LayoutLevel = "project" | "block" | "floor" | "unit" | "room";

export interface LayoutDrawing {
  id: number;
  level: LayoutLevel;
  projectId: number;
  blockId: number | null;
  floorNo: number | null;
  unitId: number | null;
  roomId: number | null;
  title: string | null;
  fileName: string;
  mimeType: string;
  fileSize: number | null;
  uploadedBy: string | null;
  uploadedAt: string;
  blockName: string | null;
  unitName: string | null;
  roomName: string | null;
  floorLabel: string | null;
  /** "Whole project", "Block A", "Block A · Floor 3", "Floor 3 · all blocks", "Unit A-302", "A-302 · Kitchen". */
  scopeLabel: string;
}

export interface LayoutDrawingFile extends LayoutDrawing {
  dataBase64: string;
}

export interface LayoutTree {
  blocks: { id: number; name: string }[];
  floors: { blockId: number | null; floorNo: number; floorLabel: string | null; name: string }[];
  units: { id: number; name: string; blockId: number | null; floorNo: number | null }[];
  drawings: LayoutDrawing[];
}

export interface LayoutPlace {
  level: LayoutLevel;
  projectId: number;
  blockId?: number | null;
  floorNo?: number | null;
  unitId?: number | null;
  roomId?: number | null;
}

export const LEVEL_LABEL: Record<LayoutLevel, string> = {
  project: "Project",
  block: "Block",
  floor: "Floor",
  unit: "Unit",
  room: "Room",
};

async function json<T>(res: Response, fallback: string): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string })?.error || fallback);
  return body as T;
}

export const getLayoutTree = async (projectId: number): Promise<LayoutTree> =>
  json(await fetchWithAuth(`${BASE}/tree?projectId=${projectId}`), "Couldn't load the project's drawings");

export const getUnitRooms = async (unitId: number): Promise<{ id: number; name: string; storey: string | null }[]> =>
  json(await fetchWithAuth(`${BASE}/rooms?unitId=${unitId}`), "Couldn't load the unit's rooms");

/** The drawings a room shows, closest first. [] when none covers it. */
export const getRoomLayouts = async (roomId: number): Promise<LayoutDrawing[]> =>
  json(await fetchWithAuth(`${BASE}/room/${roomId}`), "Couldn't load the room's drawings");

export const getLayoutFile = async (id: number): Promise<LayoutDrawingFile> =>
  json(await fetchWithAuth(`${BASE}/${id}/file`), "Couldn't load the drawing");

export const uploadLayoutDrawing = async (place: LayoutPlace, file: File, title?: string): Promise<LayoutDrawing & { replaced: boolean }> => {
  const fd = new FormData();
  fd.append("scopeLevel", place.level);
  fd.append("projectId", String(place.projectId));
  if (place.blockId != null) fd.append("blockId", String(place.blockId));
  if (place.floorNo != null) fd.append("floorNo", String(place.floorNo));
  if (place.unitId != null) fd.append("unitId", String(place.unitId));
  if (place.roomId != null) fd.append("roomId", String(place.roomId));
  if (title) fd.append("title", title);
  fd.append("file", file);
  return json(await fetchWithAuth(BASE, { method: "POST", body: fd }), "Couldn't save the drawing");
};

export const deleteLayoutDrawing = async (id: number): Promise<void> => {
  await json(await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" }), "Couldn't remove the drawing");
};

/** Opens a drawing in a new tab (PDF or image). */
export async function openLayoutDrawing(id: number) {
  const f = await getLayoutFile(id);
  const bytes = Uint8Array.from(atob(f.dataBase64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: f.mimeType || "application/octet-stream" }));
  window.open(url, "_blank", "noopener,noreferrer");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Query keys the drawings are cached under, so an upload or removal refreshes every screen that shows them. */
export const LAYOUT_QUERY_KEYS = [["dpr-layout-tree"], ["room-layouts"], ["room-blueprint"], ["layout-file"]] as const;
