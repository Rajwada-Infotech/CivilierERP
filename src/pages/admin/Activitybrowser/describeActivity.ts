import type { SessionEvent } from "@/api/userActivityApi";

// Turns a raw activity row ("POST /api/dpr-tag-master (from /civilworkdpr/dpr-tag-master)") into words a person
// reads at a glance: "Created DPR Tag Master", on the page it was done from.

const ACRONYMS = new Set(["dpr", "grn", "po", "wo", "jv", "boq", "crm", "gst", "pan", "tan", "emi", "pdc", "mr", "ict", "noc", "qc", "afs", "oc", "cc", "hr", "tds"]);

export function titleFromSlug(slug: string): string {
  return slug
    .replace(/[?#].*$/, "")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

const isId = (seg: string) => /^\d+$/.test(seg) || /^[0-9a-f]{8}-/i.test(seg);

/** "/civilworkdpr/work-transfer" -> "Work Transfer"; an id on the end is dropped. */
export function pageName(path?: string | null): string {
  if (!path) return "";
  const clean = path.split("?")[0].split("#")[0];
  const segs = clean.split("/").filter(Boolean).filter((s) => !isId(s));
  if (!segs.length) return "Home";
  return titleFromSlug(segs[segs.length - 1]);
}

const VERBS: Record<string, string> = { create: "Created", update: "Updated", delete: "Deleted", export: "Exported", settings_change: "Changed settings in", read: "Opened" };

const STATUS_VERBS: Record<string, string> = {
  approve: "Approved", reject: "Rejected", submit: "Submitted", post: "Posted", close: "Closed",
  disburse: "Disbursed", pay: "Paid", cancel: "Cancelled", restore: "Restored",
};

// The Employee Portal app's actions, in plain words (they all live under /employee-portal/attendance/…).
const PORTAL: [RegExp, string, string][] = [
  [/^employee-portal\/attendance\/in$/, "Punched In", "(Employee Portal app)"],
  [/^employee-portal\/attendance\/out$/, "Punched Out", "(Employee Portal app)"],
  [/^employee-portal\/attendance\/break-start$/, "Started a break", "(Employee Portal app)"],
  [/^employee-portal\/attendance\/break-stop$/, "Ended a break", "(Employee Portal app)"],
  [/^employee-portal\/attendance\/missed-out-reason$/, "Gave the reason for", "a missed Punch Out"],
  [/^employee-portal\/attendance\/punch-out-request$/, "Asked HR to correct", "a Punch Out time"],
  [/^employee-portal\/attendance\/movement\/\d+\/reason$/, "Gave the reason for", "a trip / time away from office"],
  [/^employee-portal\/attendance\/movement\/\d+\/skip$/, "Skipped the reason for", "a trip / time away from office"],
  [/^employee-portal\/face\/enroll$/, "Registered", "face for attendance"],
  [/^employee-portal\/week-off$/, "Chose", "week off"],
  [/^employee-portal\/leave$/, "Applied for", "leave"],
  [/^employee-portal\/leave\/\d+$/, "Cancelled", "a leave request"],
];

export interface Described {
  kind: "login" | "logout" | "create" | "update" | "delete" | "export" | "settings_change" | "read";
  verb: string;
  subject: string;
  where: string;
  /** The record the write touched: "#3270 · EB-2026-0012 · ACME Traders". */
  record?: string;
  /** What was submitted, as the server recorded it. */
  fields?: [string, unknown][];
  files?: string[];
}

// Writes logged by the server (backend/middleware/activityAudit.js) carry a JSON Details:
// { v: 2, from, record: { id, no, name }, fields, files, message }. Older rows are a plain sentence.
interface ServerDetails {
  v: 2;
  from?: string;
  record?: { id?: string; no?: string; name?: string };
  fields?: Record<string, unknown>;
  files?: string[];
}
function serverDetails(details?: string | null): ServerDetails | null {
  if (!details || details[0] !== "{") return null;
  try {
    const d = JSON.parse(details);
    return d?.v === 2 ? d : null;
  } catch {
    return null;
  }
}

/** "EDocNo" -> "E Doc No", "item_name" -> "Item Name"; the server shows names for ids, so "Engineer Ids" -> "Engineers"
 *  and "Labour Contractor Id" -> "Labour Contractor". */
export const fieldLabel = (k: string) => {
  const label = titleFromSlug(k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2"));
  return label.replace(/\s+Ids$/i, "s").replace(/\s+Id$/i, "") || label;
};

export function describeActivity(e: SessionEvent): Described {
  if (e.event === "login") return { kind: "login", verb: "Signed in", subject: "", where: "" };
  if (e.event === "logout") return { kind: "logout", verb: "Signed out", subject: "", where: "" };
  const kind = (e.actionType || "read") as Described["kind"];
  const verb = VERBS[kind] || "Action on";

  if (kind === "read") {
    const nav = /Navigated to (\S+)/.exec(e.details || "");
    const path = nav?.[1] || String(e.resource || e.requestUrl || "").replace(/^[^:/]*:/, "");
    return { kind, verb, subject: pageName(path), where: "" };
  }

  // A write: the API path names what was touched, "(from /page)" says where the person was.
  const api = String(e.requestUrl || e.resource || "").replace(/^\/api\//, "");
  const named = api.split("?")[0].split("/").filter(Boolean).filter((seg) => !isId(seg));
  const last = (named[named.length - 1] || "").toLowerCase();
  const done = STATUS_VERBS[last] || STATUS_VERBS[last.split("-")[0]];
  const portal = PORTAL.find(([rx]) => rx.test(api.split("?")[0]));
  const subject = portal ? portal[2] : titleFromSlug((done ? named.slice(0, -1) : named).slice(0, 2).join(" "));
  const sd = serverDetails(e.details);
  const from = sd ? sd.from : /\(from (\S+)\)/.exec(e.details || "")?.[1];
  const r = sd?.record;
  const record = r ? [r.id && `#${r.id}`, r.no, r.name].filter(Boolean).join(" · ") : undefined;
  return {
    kind,
    verb: portal ? (e.requestMethod === "DELETE" && portal[1] === "Chose" ? "Removed" : portal[1]) : done || verb,
    subject,
    where: from ? pageName(from) : "",
    record: record || undefined,
    fields: sd?.fields ? Object.entries(sd.fields) : undefined,
    files: sd?.files,
  };
}
