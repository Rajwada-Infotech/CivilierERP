// Plot Master and its parts: the APIs and loaders, a plot's state, and shared styles for the dialogs.
import React from "react";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import type { MarkTone } from "@/components/sheet/Sheet";
import {
  GRID_BTN,
  GRID_INPUT,
  GRID_KEY_BRAND,
  GRID_KEY_DANGER,
} from "@/components/crm/CrmDataTable";

export { RULE, RULE_SOFT, LBL, KEY_INK, KEY_LINE, KEY_RED, INP } from "../customers/config";
export { GRID_BTN, GRID_INPUT, GRID_KEY_BRAND, GRID_KEY_DANGER };

export const PLOT_API = "/api/plot-master";
export const SETUP_API = "/api/crm/project-auto-setup";
export const FACING_API = "/api/plot-facing-master";
export const ALL = "__all__";

export type Plot = {
  Id: number; ProjectId: number; ProjectName: string; BlockId: number; BlockName: string;
  PlotNo: string; PlotName: string; SurveyNo?: string | null; AreaSqFt?: number | null;
  RatePerSqFt?: number | null; Facing?: string | null; IsCornerPlot?: boolean;
  RoadWidthFt?: number | null; PlotWidthFt?: number | null; PlotDepthFt?: number | null; GuidelineRatePerSqFt?: number | null;
  GridRow?: number | null; GridCol?: number | null;
  PlannedVillaTypeId?: number | null; PlannedVillaTypeCode?: string | null; PlannedVillaTypeName?: string | null;
  ConvertedUnitId?: number | null; ConvertedAt?: string | null; ConvertedUnitName?: string | null;
  ConvertedVillaTypeId?: number | null; ConvertedVillaTypeCode?: string | null; ConvertedVillaTypeName?: string | null;
  ConvertedBuiltUpAreaSqFt?: number | null; ConvertedRoomCount?: number | null; ConvertedFloorCount?: number | null;
  ConvertedMissingRooms?: number | null; ConvertedPlanRoomCount?: number | null;
  ConvertedRoomsWithoutSteps?: number | null; ConvertedTypesWithoutSteps?: string | null;
  LockBookingNo?: string | null; LockApplicationNo?: string | null; LockHoldId?: number | null; AdjacentPlotCount?: number;
};
export type PlotBlock = { BlockId: number; BlockName: string; ProjectId: number; ProjectName: string };
export type ConstructedAssetKind = { Id: number; Code: string; Name: string; SortOrder?: number; IsActive?: boolean; IsLand?: boolean; IsCommercial?: boolean };
// Plot facing is master data (dbo.PlotFacingMaster), not a typed string, so "North"/"north"/"N" cannot all coexist
// and a facing premium has somewhere to live.
export type PlotFacing = { Id: number; Code: string; Name: string; PremiumPercent: number; SortOrder?: number; IsActive?: boolean; PlotCount?: number };

export async function fetchFacings(all = false): Promise<PlotFacing[]> {
  const response = await fetchWithAuth(`${FACING_API}${all ? "?all=1" : ""}`);
  if (!response.ok) throw await failure(response, "Couldn't load plot facings");
  return response.json();
}
export async function fetchPlots(): Promise<Plot[]> {
  const response = await fetchWithAuth(PLOT_API);
  if (!response.ok) throw await failure(response, "Couldn't load Plot Master");
  return response.json();
}
export async function fetchPlotBlocks(): Promise<PlotBlock[]> {
  const response = await fetchWithAuth(`${PLOT_API}/blocks`);
  if (!response.ok) throw await failure(response, "Couldn't load blocks");
  return response.json();
}
export async function fetchConstructedAssetKinds(projectId?: number | null): Promise<ConstructedAssetKind[]> {
  // With a project: only the kinds that project's type sells.
  const response = await fetchWithAuth(`${PLOT_API}/constructed-kinds${projectId ? `?projectId=${projectId}` : ""}`);
  if (!response.ok) throw await failure(response, "Couldn't load constructed asset kinds");
  return response.json();
}

export type StatusKind = "converted" | "booked" | "applied" | "held" | "available";
export function plotStatus(plot: Plot): { kind: StatusKind; label: string; tone: MarkTone } {
  if (plot.ConvertedUnitId) return { kind: "converted", label: "Converted", tone: "moving" };
  if (plot.LockBookingNo) return { kind: "booked", label: `Booked · ${plot.LockBookingNo}`, tone: "stopped" };
  if (plot.LockApplicationNo) return { kind: "applied", label: `Applied · ${plot.LockApplicationNo}`, tone: "waiting" };
  if (plot.LockHoldId) return { kind: "held", label: "On hold", tone: "waiting" };
  return { kind: "available", label: "Available", tone: "done" };
}

// A villa can be built on an unsold plot or on a SOLD one (plot first, villa after — the plot's owner then buys the
// villa as a separate booking). Plots whose ownership is still in flux (applied for, on hold) cannot.
export const canConvert = (plot: Plot) => ["available", "booked"].includes(plotStatus(plot).kind);

export const NUM = "tabular-nums";
export const DIALOG = "rounded-xl border border-border bg-card p-5 sm:p-6 gap-4 shadow-xl";
export const DIALOG_STYLE: React.CSSProperties = {};
export const HEAD = "text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground";
export const FIELD_LABEL = "block text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground";
export const TEXT_LINK = "text-xs font-medium text-primary hover:underline underline-offset-2 disabled:opacity-40 disabled:no-underline";
export const sqft = (v: unknown) => (v ? `${Number(v).toLocaleString("en-IN")} sq ft` : "—");
export const rupees = (v: unknown) => (v ? `₹${Number(v).toLocaleString("en-IN")}` : "—");
export const plotTotalValue = (plot: Pick<Plot, "AreaSqFt" | "RatePerSqFt">) => {
  const area = Number(plot.AreaSqFt || 0);
  const rate = Number(plot.RatePerSqFt || 0);
  return area > 0 && rate > 0 ? Math.round(area * rate) : null;
};

/** A dialog's title block: what it belongs to, then what it is. */
export const DialogHead: React.FC<{ eyebrow: string; title: React.ReactNode; note?: React.ReactNode; Title: React.ElementType }> = ({ eyebrow, title, note, Title }) => (
  <div className="pb-3.5 border-b border-border">
    <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{eyebrow}</p>
    <Title className="mt-1 text-lg font-semibold tracking-tight text-foreground">{title}</Title>
    {note && <p className="mt-1 text-xs text-muted-foreground leading-relaxed">{note}</p>}
  </div>
);

/** A labelled value in a detail grid. */
export const Fact: React.FC<{ label: string; children: React.ReactNode; num?: boolean }> = ({ label, children, num }) => (
  <div className="min-w-0 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
    <p className="text-[0.625rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{label}</p>
    <p className={`mt-0.5 text-sm font-medium text-foreground ${num ? NUM : ""}`}>{children}</p>
  </div>
);
