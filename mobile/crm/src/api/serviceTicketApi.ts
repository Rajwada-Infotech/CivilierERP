// RN client for CRM Service Tickets — used by the mobile/maintenance app to
// view and action service requests raised by handed-over residents.
// Mirrors src/api/serviceTicketApi.ts shapes; endpoint is the same backend.
import { fetchWithAuth } from "@/services/fetchWithAuth";

export type TicketStatus = "Open" | "Assigned" | "InProgress" | "Resolved" | "Closed" | "Reopened";
export type TicketCategory = "Warranty" | "Complaint" | "ServiceRequest" | "SocietyIssue" | "Legal" | "Modification" | "Other";
export type TicketPriority = "Low" | "Normal" | "High" | "Urgent";

export interface ServiceTicketRow {
  Id: number;
  TicketNo: string;
  BookingId: number;
  BookingNo: string;
  Category: TicketCategory;
  Priority: TicketPriority;
  Subject: string;
  Description: string | null;
  Status: TicketStatus;
  AssignedTo: number | null;
  AssigneeName: string | null;
  SlaDueDate: string | null;
  ResolvedAt: string | null;
  ResolutionNotes: string | null;
  CustomerRating: number | null;
  CustomerFeedback?: string | null;
  RaisedByCustomer: boolean;
  CreatedAt: string;
  CreatedByName?: string | null;
  UnitNo: string | null;
  ProjectName: string | null;
  ApplicantName: string | null;
  Mobile: string | null;
}

async function getJson<T>(url: string, fallback: string): Promise<T> {
  const res = await fetchWithAuth(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || fallback);
  }
  return res.json();
}

async function act(url: string, body: object, fallback: string): Promise<void> {
  const res = await fetchWithAuth(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || fallback);
  }
}

const BASE = "/api/crm/service-tickets";

export const getHandedOverTickets = (params: { status?: string; search?: string } = {}): Promise<ServiceTicketRow[]> => {
  const qs = new URLSearchParams({ handedOverOnly: "true" });
  if (params.status) qs.set("status", params.status);
  if (params.search) qs.set("search", params.search);
  return getJson<ServiceTicketRow[]>(`${BASE}?${qs.toString()}`, "Couldn't load the service requests.");
};

export const getTicketsForBooking = (bookingId: number | string): Promise<ServiceTicketRow[]> =>
  getJson<ServiceTicketRow[]>(`${BASE}/booking/${bookingId}`, "Couldn't load the tickets.");

export const createServiceTicket = async (data: {
  BookingId: number;
  Category: TicketCategory;
  Priority?: TicketPriority;
  Subject: string;
  Description?: string;
  AssignedTo?: number;
}): Promise<{ TicketNo?: string }> => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || "Couldn't create the ticket.");
  }
  // The server answers with the new ticket (its TicketNo, for the web's "Ticket … raised").
  return res.json().catch(() => ({}));
};

export const markTicketInProgress = (id: number) =>
  act(`${BASE}/${id}/mark-in-progress`, {}, "Couldn't mark in progress.");

export const resolveServiceTicket = (id: number, ResolutionNotes: string) =>
  act(`${BASE}/${id}/resolve`, { ResolutionNotes }, "Couldn't resolve the ticket.");

export const closeServiceTicket = (id: number, body: { CustomerRating?: number | null; CustomerFeedback?: string | null } = {}) =>
  act(`${BASE}/${id}/close`, body, "Couldn't close the ticket.");
/** Assign, reassign, or change priority (crmServiceTickets.js PUT /:id — an Open ticket becomes Assigned when AssignedTo is set). */
export const updateServiceTicket = (id: number, body: { AssignedTo?: number; Priority?: TicketPriority }) =>
  act(`${BASE}/${id}`, body, "Couldn't update the ticket.");
export const assignServiceTicket = (id: number, AssignedTo: number) =>
  updateServiceTicket(id, { AssignedTo });

export const reopenServiceTicket = (id: number, Reason: string) =>
  act(`${BASE}/${id}/reopen`, { Reason }, "Couldn't reopen the ticket.");

/** One ticket, from the tickets list the web page reads (there is no single-ticket route). */
export const getServiceTicket = async (id: number): Promise<ServiceTicketRow | null> =>
  (await getJson<ServiceTicketRow[]>(BASE, "Couldn't load the ticket.")).find((t) => t.Id === id) ?? null;

/** Staff a ticket can be assigned to — the web's list (saLeads.js GET /users). */
export const getAssignableStaff = (): Promise<{ Id: number; Name: string }[]> =>
  getJson(`/api/sa/leads/users`, "Couldn't load the staff.");

/** The words a category reads as ("ServiceRequest" → "Service Request"), as the web shows it. */
export const TICKET_CATEGORIES: TicketCategory[] = ["Warranty", "Complaint", "ServiceRequest", "SocietyIssue", "Legal", "Modification", "Other"];
export const TICKET_PRIORITIES: TicketPriority[] = ["Low", "Normal", "High", "Urgent"];
/** Backend SLA hours per priority (crmServiceTickets.js SLA_HOURS). */
export const SLA_HOURS: Record<TicketPriority, number> = { Urgent: 24, High: 48, Normal: 96, Low: 168 };
