import React from "react";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { raw, safeHtml } from "@/utils/escapeHtml";
import { fmtAmount as fmtAmountWith } from "@/lib/format";

export const API = "/api/crm/payment-plans";
export const MILESTONE_MASTER_API = "/api/crm/milestone-master";
export const ALL = "all";

export type PlanStatusTab = "all" | "active" | "inactive" | "tagged" | "fallback" | "unbalanced";

export type MilestoneRow = { name: string; pct: number };
export type TaggedProjectRow = { ProjectId: number; ProjectName: string };
export type TaggedBlockRow = { BlockId: number; BlockName: string; ProjectId: number; ProjectName: string };

export interface Company {
  id: number;
  name: string;
}

export interface Project {
  id: number;
  name: string;
  company_id: number;
  company_ids?: string;
}

export interface MilestoneMasterOption {
  Id: number;
  Name: string;
  IsActive: boolean | number;
}

export interface RawPlanRecord {
  Id: number;
  PlanName: string;
  Description?: string | null;
  BookingAmount?: number | null;
  IsActive?: boolean | number | null;
  CreatedAt?: string | null;
  ItemCount?: number | null;
  TotalPercent?: number | null;
  MilestonesJson?: string | null;
  ProjectsJson?: string | null;
  ProjectIds?: string | null;
  BlocksJson?: string | null;
  BlockCount?: number | null;
  UnitCount?: number | null;
  ActiveBookingCount?: number | null;
  TotalBookingCount?: number | null;
  OpenApplicationCount?: number | null;
}

export interface PlanRow {
  id: number;
  planName: string;
  description: string;
  bookingAmount: number;
  isActive: boolean;
  itemCount: number;
  totalPercent: number;
  isBalanced: boolean;
  milestones: MilestoneRow[];
  taggedProjects: TaggedProjectRow[];
  taggedBlocks: TaggedBlockRow[];
  projectIds: string[];
  companyIds: string[];
  isTagged: boolean;
  blockCount: number;
  unitCount: number;
  activeBookingCount: number;
  totalBookingCount: number;
  openApplicationCount: number;
  createdAt: string | null;
}

export interface PlanInspectorResponse {
  plan: RawPlanRecord;
  items: Array<{
    Id?: number;
    MilestoneMasterId?: number | null;
    MilestoneNo: number;
    MilestoneName: string;
    Percent: number;
  }>;
  cascade: {
    projects: TaggedProjectRow[];
    blocks: Array<{ BlockId: number; BlockName: string; ProjectId: number; ProjectName: string | null }>;
    units: Array<{ UnitId: number; UnitName: string; FloorNo: number | null; BlockName: string | null; ProjectName: string | null }>;
  };
  usage: {
    activeBookings: number;
    totalBookings: number;
    openApplications: number;
    recentBookings: Array<{ Id: number; BookingNo: string; Status: string; UnitNo: string | null; ProjectName: string | null }>;
  };
  deleteBlocker: string | null;
}

export const companiesOf = (p: { company_id?: number; company_ids?: string }): string[] =>
  String(p.company_ids ?? p.company_id ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

export const inr = (value: number) => fmtAmountWith(value, { maxDecimals: 0, round: true, emptyAsZero: true });

export function parseMilestones(json: string | null | undefined): MilestoneRow[] {
  if (!json) return [];
  try {
    return (JSON.parse(json) as Array<{ name?: string; pct?: number | string }>).map((r) => ({
      name: String(r.name ?? ""),
      pct: Number(r.pct) || 0,
    }));
  } catch {
    return [];
  }
}

export function parseTaggedProjects(json: string | null | undefined): TaggedProjectRow[] {
  if (!json) return [];
  try {
    return (JSON.parse(json) as Array<{ ProjectId?: number | string; ProjectName?: string }>).map((r) => ({
      ProjectId: Number(r.ProjectId),
      ProjectName: String(r.ProjectName ?? ""),
    }));
  } catch {
    return [];
  }
}

export function parseTaggedBlocks(json: string | null | undefined): TaggedBlockRow[] {
  if (!json) return [];
  try {
    return (
      JSON.parse(json) as Array<{
        BlockId?: number | string;
        BlockName?: string;
        ProjectId?: number | string;
        ProjectName?: string | null;
      }>
    ).map((r) => ({
      BlockId: Number(r.BlockId),
      BlockName: String(r.BlockName ?? ""),
      ProjectId: Number(r.ProjectId),
      ProjectName: String(r.ProjectName ?? ""),
    }));
  } catch {
    return [];
  }
}

export function normalizePlans(raw: RawPlanRecord[], projects: Project[]): PlanRow[] {
  const projectById = new Map<string, Project>();
  for (const p of projects) projectById.set(String(p.id), p);

  return raw.map((item) => {
    const milestones = parseMilestones(item.MilestonesJson);
    const taggedProjects = parseTaggedProjects(item.ProjectsJson);
    const taggedBlocks = parseTaggedBlocks(item.BlocksJson);
    const projectIds = item.ProjectIds
      ? String(item.ProjectIds).split(",").map((x) => x.trim()).filter(Boolean)
      : taggedProjects.map((tp) => String(tp.ProjectId));

    const cSet = new Set<string>();
    for (const pid of projectIds) {
      const p = projectById.get(pid);
      if (p) for (const cid of companiesOf(p)) cSet.add(cid);
    }

    const totalPercent = Number(item.TotalPercent ?? 0) || 0;
    const isBalanced = Math.round(totalPercent * 100) === 10000;

    return {
      id: item.Id,
      planName: item.PlanName ?? "",
      description: item.Description ?? "",
      bookingAmount: Number(item.BookingAmount ?? 0) || 0,
      isActive: Boolean(item.IsActive),
      itemCount: Number(item.ItemCount ?? milestones.length) || 0,
      totalPercent,
      isBalanced,
      milestones,
      taggedProjects,
      taggedBlocks,
      projectIds,
      companyIds: Array.from(cSet),
      isTagged: taggedProjects.length > 0,
      blockCount: Number(item.BlockCount ?? 0) || 0,
      unitCount: Number(item.UnitCount ?? 0) || 0,
      activeBookingCount: Number(item.ActiveBookingCount ?? 0) || 0,
      totalBookingCount: Number(item.TotalBookingCount ?? 0) || 0,
      openApplicationCount: Number(item.OpenApplicationCount ?? 0) || 0,
      createdAt: item.CreatedAt ?? null,
    };
  });
}

export function deleteBlockerReason(plan: PlanRow): string | null {
  if (plan.activeBookingCount > 0) {
    return `${plan.activeBookingCount} active booking${plan.activeBookingCount === 1 ? "" : "s"}`;
  }
  if (plan.totalBookingCount > 0) {
    return `${plan.totalBookingCount} historical booking${plan.totalBookingCount === 1 ? "" : "s"}`;
  }
  if (plan.openApplicationCount > 0) {
    return `${plan.openApplicationCount} open application${plan.openApplicationCount === 1 ? "" : "s"}`;
  }
  if (plan.taggedProjects.length > 0) {
    return `Tagged to ${plan.taggedProjects.length} active project${plan.taggedProjects.length === 1 ? "" : "s"}`;
  }
  return null;
}

export function simulateSchedule(
  unitValue: number,
  bookingAmount: number,
  milestones: MilestoneRow[],
): Array<{ index: number; name: string; pct: number; amount: number; cumulative: number }> {
  const safeValue = Math.max(0, Number.isFinite(unitValue) ? unitValue : 0);
  const booking = Math.min(safeValue, Math.max(0, Number.isFinite(bookingAmount) ? bookingAmount : 0));
  const balance = Math.max(0, safeValue - booking);
  let cumulative = 0;

  return milestones.map((m, idx) => {
    const amount = idx === 0 ? Math.round(booking) : Math.round((balance * (Number(m.pct) || 0)) / 100);
    cumulative += amount;
    return { index: idx + 1, name: m.name, pct: idx === 0 ? 0 : m.pct, amount, cumulative };
  });
}

export async function fetchAllPlans(): Promise<RawPlanRecord[]> {
  const res = await fetchWithAuth(`${API}?showAll=true`);
  if (!res.ok) throw await failure(res, "Couldn't load the payment plans.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function fetchMilestoneMaster(): Promise<MilestoneMasterOption[]> {
  const res = await fetchWithAuth(MILESTONE_MASTER_API);
  if (!res.ok) throw await failure(res, "Couldn't load the milestones");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function fetchCompanyProjectDropdown(): Promise<{ companies: Company[]; projects: Project[] }> {
  const res = await fetchWithAuth("/api/business/dropdown");
  if (!res.ok) throw await failure(res, "Couldn't load companies & projects");
  return res.json();
}

export async function fetchPlanDetail(id: number): Promise<{ plan: RawPlanRecord; items: Array<{ MilestoneMasterId?: number | null; MilestoneName: string; Percent: number }> }> {
  const res = await fetchWithAuth(`${API}/${id}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Couldn't load the plan");
  return data;
}

export async function fetchPlanInspector(id: number): Promise<PlanInspectorResponse> {
  const res = await fetchWithAuth(`${API}/${id}/inspector`);
  if (!res.ok) throw await failure(res, "Couldn't load payment plan cascade telemetry.");
  return res.json();
}

export async function togglePlanStatus(id: number, isActive: boolean): Promise<{ message?: string }> {
  const res = await fetchWithAuth(`${API}/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update payment plan status.");
  return body;
}

export async function bulkTogglePlanStatus(ids: number[], isActive: boolean): Promise<{ message?: string; updatedCount?: number }> {
  const res = await fetchWithAuth(`${API}/bulk-status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Ids: ids, IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update payment plan statuses.");
  return body;
}

export async function deletePlan(id: number): Promise<{ success?: boolean; error?: string }> {
  const res = await fetchWithAuth(`${API}/${id}`, { method: "DELETE" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't delete payment plan.");
  return body;
}

export function printPlanCard(plan: PlanRow) {
  const win = window.open("", "_blank", "width=720,height=560");
  if (!win) return;
  const rowsHtml = plan.milestones
    .map((m, i) =>
      safeHtml`<tr><td>${i + 1}</td><td>${m.name}</td><td style="text-align:right">${i === 0 ? inr(plan.bookingAmount) : `${m.pct}%`}</td></tr>`,
    )
    .join("");
  win.document.write(safeHtml`
    <html>
      <head>
        <title>Payment Plan — ${plan.planName}</title>
        <style>
          body { font-family: "DM Sans", system-ui, sans-serif; padding: 28px; color: #0f172a; }
          .eyebrow { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: #64748b; }
          h2 { margin: 4px 0 8px; font-size: 22px; }
          p.desc { margin: 0 0 16px; color: #475569; font-size: 13px; }
          table { border-collapse: collapse; width: 100%; margin-top: 10px; }
          th, td { padding: 8px 12px; border: 1px solid #cbd5e1; font-size: 13px; }
          th { background: #f8fafc; text-align: left; }
        </style>
      </head>
      <body>
        <div class="eyebrow">CivilierERP · CRM · Payment Plan</div>
        <h2>${plan.planName}</h2>
        <p class="desc">${plan.description || "Standard payment schedule"}</p>
        <p style="font-size:12px"><strong>Status:</strong> ${plan.isActive ? "Active" : "Inactive"} &nbsp;|&nbsp; <strong>Scope:</strong> ${plan.isTagged ? plan.taggedProjects.map((p) => p.ProjectName).join(", ") : "Global fallback"}</p>
        <table>
          <thead><tr><th>#</th><th>Milestone</th><th style="text-align:right">Share / Booking ₹</th></tr></thead>
          <tbody>${raw(rowsHtml)}</tbody>
        </table>
      </body>
    </html>
  `);
  win.document.close();
  win.print();
}

const SEGMENTS = [
  "bg-slate-700 dark:bg-slate-300",
  "bg-primary",
  "bg-emerald-500",
  "bg-sky-500",
  "bg-amber-500",
  "bg-indigo-500",
];

export const segmentToneClass = (i: number) => SEGMENTS[i % SEGMENTS.length];

export const MilestoneBar: React.FC<{ milestones: MilestoneRow[]; heightClass?: string }> = ({
  milestones,
  heightClass = "h-2",
}) => {
  const after = milestones.slice(1);
  if (after.length === 0) return <div className={`w-full rounded-full bg-muted ${heightClass}`} />;
  return (
    <div className={`flex w-full rounded-full overflow-hidden bg-muted gap-px ${heightClass}`}>
      {after.map((m, i) => (
        <div
          key={`${m.name}-${i}`}
          title={`${m.name} — ${m.pct}%`}
          style={{ width: `${Math.max(0, m.pct)}%` }}
          className={segmentToneClass(i + 1)}
        />
      ))}
    </div>
  );
};

export function printPaymentMasterSchedule(
  plans: PlanRow[],
  milestones: Array<{ sortOrder: number; name: string; planCount: number; isActive: boolean }>,
) {
  const win = window.open("", "_blank", "width=960,height=720");
  if (!win) return;
  const planRows = plans
    .map(
      (p) => safeHtml`<tr>
        <td>${p.planName}</td>
        <td class="num">${inr(p.bookingAmount)}</td>
        <td>${p.milestones.map((m) => `${m.name} (${m.pct}%)`).join(" → ")}</td>
        <td class="num">${p.totalPercent}%</td>
        <td>${!p.isTagged ? "Global" : `${p.taggedProjects.length} project(s)`}</td>
        <td>${p.isActive ? "Active" : "Inactive"}</td>
      </tr>`,
    )
    .join("");
  const msRows = milestones
    .map(
      (m) => safeHtml`<tr>
        <td class="num">${m.sortOrder}</td>
        <td>${m.name}</td>
        <td class="num">${m.planCount}</td>
        <td>${m.isActive ? "Active" : "Inactive"}</td>
      </tr>`,
    )
    .join("");

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Payment Plans & Milestones Catalog</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 28px; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    h2 { font-size: 15px; margin: 22px 0 8px; }
    .sub { color: #64748b; font-size: 12px; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; }
    th, td { border: 1px solid #cbd5e1; padding: 7px 10px; text-align: left; font-size: 12px; }
    th { background: #f8fafc; font-weight: 600; }
    .num { font-variant-numeric: tabular-nums; text-align: right; }
  </style>
</head>
<body>
  <h1>Payment Plans &amp; Milestones</h1>
  <div class="sub">${plans.length} plan(s) · ${milestones.length} milestone(s) · Generated ${new Date().toLocaleString("en-IN")}</div>
  <h2>Payment Plans</h2>
  <table>
    <thead><tr><th>Plan Name</th><th class="num">Booking ₹</th><th>Schedule</th><th class="num">Total %</th><th>Scope</th><th>Status</th></tr></thead>
    <tbody>${planRows || `<tr><td colspan="6">No payment plans in current filter.</td></tr>`}</tbody>
  </table>
  <h2>Milestone Catalog</h2>
  <table>
    <thead><tr><th class="num">Order</th><th>Milestone Name</th><th class="num">Used In Plans</th><th>Status</th></tr></thead>
    <tbody>${msRows || `<tr><td colspan="4">No milestones in current filter.</td></tr>`}</tbody>
  </table>
</body>
</html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  win.print();
}
