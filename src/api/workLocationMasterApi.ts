import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/work-location-master";

export interface WorkLocationRow {
  LocationId: number;
  LocationName: string;
  LocationCode: string;
  Latitude: number;
  Longitude: number;
  Address: string | null;
  RadiusMeters: number;
  IsActive: boolean;
}

export interface WorkLocationPayload {
  LocationName: string;
  LocationCode: string;
  Latitude: number | string;
  Longitude: number | string;
  Address: string | null;
  RadiusMeters: number;
  IsActive?: boolean;
}

/** An active employee tagged to a location: Punch = may punch in there, Visit = may visit it. */
export interface LocationEmployee {
  LocationId: number;
  EmployeeId: number;
  EmployeeName: string;
  AccessType: "Punch" | "Visit";
}

/** A changed pin, radius or status, and what it does to the people punching there (their punches of the last `days` days). */
export interface PinMoveImpact {
  /** More punches would be refused than today. */
  risk: boolean;
  name: string;
  from: { lat: number; lng: number };
  to: { lat: number; lng: number };
  moved: number;
  radiusFrom: number;
  radiusTo: number;
  closing: boolean;
  days: number;
  punches: number;
  outside: number;
  assigned: number;
  punchedIn: number;
  people: { employeeId: number; name: string; punches: number; outside: number }[];
}
/** The server has not saved: it wants the user to confirm the change first. */
export class PinMoveError extends Error {
  constructor(message: string, readonly impact: PinMoveImpact) { super(message); }
}

async function handle<T = unknown>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (data?.code === "PIN_MOVE" && data.impact) throw new PinMoveError(data.error, data.impact);
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data as T;
}

const json = (method: string, body: unknown) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const getWorkLocations = async (): Promise<WorkLocationRow[]> => handle(await fetchWithAuth(BASE));
export const getLocationEmployees = async (): Promise<LocationEmployee[]> => handle(await fetchWithAuth(`${BASE}/employees`));
export const addWorkLocation = async (p: WorkLocationPayload) => handle<{ message: string }>(await fetchWithAuth(BASE, json("POST", p)));
export const updateWorkLocation = async (id: number, p: WorkLocationPayload & { confirmMove?: boolean }) => handle<{ message: string }>(await fetchWithAuth(`${BASE}/${id}`, json("PUT", p)));
export const deleteWorkLocation = async (id: number) => handle<{ message: string }>(await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" }));
