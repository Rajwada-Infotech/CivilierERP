// One plot: its facts, and — once a villa is built on it — the villa: rename it, set or change its villa type (rooms
// re-cut from the type's floor plan), add rooms its plan has and it lacks, or undo the conversion.
import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { AlertCircle, Building2, Compass, MapPin, Network, Pencil, Sparkles } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { GridToneMark } from "@/components/crm/CrmDataTable";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { fetchVillaTypes, villaTypesKey } from "../VillaTypesDialog";
import {
  FIELD_LABEL, GRID_BTN, GRID_INPUT, GRID_KEY_BRAND, HEAD, NUM, SETUP_API, TEXT_LINK,
  plotStatus, plotTotalValue, rupees, sqft, type Plot,
} from "./config";

type Confirm = (message: string, opts?: { okLabel?: string; danger?: boolean }) => Promise<boolean>;

function ReadField({ label, value, num, emptyText = "—" }: { label: string; value: React.ReactNode; num?: boolean; emptyText?: string }) {
  const empty = value == null || value === "";
  return (
    <div className="min-w-0 border-b border-border/70 pb-2">
      <dt className="text-[0.6875rem] font-medium text-muted-foreground">{label}</dt>
      <dd className={`mt-0.5 text-sm truncate ${num ? NUM : ""} ${empty ? "text-muted-foreground/60" : "font-medium text-foreground"}`}>
        {empty ? emptyText : value}
      </dd>
    </div>
  );
}

export const PlotDetailDialog: React.FC<{
  plot: Plot | null; open: boolean; onOpenChange: (open: boolean) => void;
  canCreate?: boolean; canEdit: boolean; canDelete: boolean; confirm: Confirm;
  facingName: (code?: string | null) => string;
  onPlotChange: (patch: Partial<Plot>) => void;
  onEdit: (plot: Plot) => void; onNeighbours: (plot: Plot) => void;
  onConvert?: (plot: Plot) => void;
}> = ({ plot, open, onOpenChange, canCreate, canEdit, canDelete, confirm, facingName, onPlotChange, onEdit, onNeighbours, onConvert }) => {
  const queryClient = useQueryClient();
  const [renameTo, setRenameTo] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [builtVillaType, setBuiltVillaType] = useState("");
  const [settingVillaType, setSettingVillaType] = useState(false);
  const [changingType, setChangingType] = useState(false);
  const [takeAreas, setTakeAreas] = useState(true);
  const [addingRooms, setAddingRooms] = useState(false);
  useEffect(() => { setRenameTo(null); setBuiltVillaType(""); setChangingType(false); }, [plot?.Id]);

  const { data: villaTypes = [] } = useQuery({
    queryKey: [...villaTypesKey(plot?.ProjectId), "active"],
    queryFn: () => fetchVillaTypes(plot!.ProjectId),
    enabled: open && !!plot?.ConvertedUnitId && plot?.ProjectId != null,
  });

  const refresh = async (units = false) => {
    await queryClient.invalidateQueries({ queryKey: ["plot-master"] });
    await queryClient.invalidateQueries({ queryKey: ["plot-summary"] });
    if (units) await queryClient.invalidateQueries({ queryKey: ["unit-master"] });
  };

  const renameVilla = async (p: Plot) => {
    if (!p.ConvertedUnitId || !renameTo?.trim()) return;
    setRenaming(true);
    try {
      const response = await fetchWithAuth(`${SETUP_API}/villas/${p.ConvertedUnitId}/rename`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ UnitName: renameTo.trim() }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not rename the villa");
      const extra = [body.chainsRenamed ? `${body.chainsRenamed} DPR chain(s)` : "", body.bookingsUpdated ? `${body.bookingsUpdated} booking(s)` : "", body.applicationsUpdated ? `${body.applicationsUpdated} application(s)` : ""].filter(Boolean).join(", ");
      toast.success(`Renamed to ${body.UnitName}${extra ? ` — ${extra} updated` : ""}`);
      setRenameTo(null);
      onPlotChange({ ConvertedUnitName: body.UnitName });
      await refresh(true);
    } catch (e: any) { toast.error(e.message); } finally { setRenaming(false); }
  };

  const setVillaTypeOnBuilt = async (p: Plot) => {
    if (!p.ConvertedUnitId || !builtVillaType) return;
    const type = villaTypes.find((t) => String(t.Id) === builtVillaType);
    if (!(await confirm(`Set ${p.ConvertedUnitName || "this villa"} to ${type?.Code} — ${type?.Name}? Its rooms are rebuilt floor by floor from the type's plan.`, { okLabel: "Go ahead" }))) return;
    setSettingVillaType(true);
    try {
      const response = await fetchWithAuth(`${SETUP_API}/villas/${p.ConvertedUnitId}/villa-type`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ VillaTypeId: Number(builtVillaType), TakeAreas: takeAreas }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not set the villa type");
      const missing = body.roomsWithoutSteps?.length ? ` · ${body.roomsWithoutSteps.length} room(s) have no DPR steps yet — set those room types in Dependency Master` : "";
      toast.success(`${type?.Code} applied: ${body.rooms} rooms${body.areasTaken ? ", areas updated" : ""}${missing}`);
      setBuiltVillaType(""); setChangingType(false);
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ["villa-types"] });
    } catch (e: any) { toast.error(e.message); } finally { setSettingVillaType(false); }
  };

  const addMissingRooms = async (p: Plot) => {
    if (!p.ConvertedUnitId) return;
    setAddingRooms(true);
    try {
      const url = `${SETUP_API}/villas/${p.ConvertedUnitId}/add-missing-rooms`;
      const preview = await fetchWithAuth(`${url}?dryRun=1`, { method: "POST" });
      const pb = await preview.json().catch(() => ({}));
      if (!preview.ok) throw new Error(pb.error || "Could not check the plan");
      if (!pb.added) { toast.info(pb.message); return; }
      const steps = pb.withoutSteps?.length ? `\n\n${pb.withoutSteps.length} of them have no DPR step list yet (${pb.withoutSteps.slice(0, 6).join(", ")}${pb.withoutSteps.length > 6 ? "…" : ""}) — they get steps once their room type has one.` : "";
      if (!(await confirm(`Add ${pb.added} room(s) from the ${p.ConvertedVillaTypeCode} floor plan to ${p.ConvertedUnitName}?\nExisting rooms and their DPR work stay exactly as they are.${steps}`, { okLabel: "Go ahead" }))) return;
      const response = await fetchWithAuth(url, { method: "POST" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not add the rooms");
      toast.success(body.message);
      await refresh();
    } catch (e: any) { toast.error(e.message); } finally { setAddingRooms(false); }
  };

  const undoConversion = async (p: Plot) => {
    if (!p.ConvertedUnitId) return;
    if (!(await confirm(`Undo the conversion of ${p.PlotName}? The villa ${p.ConvertedUnitName || ""} and its untouched DPR steps are retired and the plot can be converted again.`, { okLabel: "Undo conversion", danger: true }))) return;
    try {
      const response = await fetchWithAuth(`${SETUP_API}/plots/unconvert`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ UnitId: p.ConvertedUnitId }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || body.message || "Could not undo the conversion");
      toast.success(body.message || "Conversion undone");
      onOpenChange(false);
      await refresh(true);
    } catch (e: any) { toast.error(e.message); }
  };

  const status = plot ? plotStatus(plot) : null;
  const totalVal = plot ? plotTotalValue(plot) : null;
  const isAvailable = status?.kind === "available";
  const missingSpecs = plot && !plot.AreaSqFt && !plot.RatePerSqFt && !plot.Facing;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl rounded-xl border border-border bg-card p-0 gap-0 overflow-hidden shadow-2xl">
        {/* Hero Highlights Header — inspired by CrmBookingDetail / GridHighlights */}
        <div className="bg-muted/30 border-b border-border">
          <div className="px-5 pt-5 pb-4 flex items-start gap-3.5 pr-12">
            <span className="w-11 h-11 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shrink-0 shadow-sm">
              {plot?.ConvertedUnitId ? <Building2 size={20} /> : <MapPin size={20} />}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                {plot ? `${plot.ProjectName} · Block ${plot.BlockName}` : "Plot Master"}
              </p>
              <div className="mt-0.5 flex flex-wrap items-center gap-2">
                <DialogTitle className={`text-xl font-bold tracking-tight text-foreground ${NUM}`}>
                  {plot?.PlotName || "Plot details"}
                </DialogTitle>
                {status && <GridToneMark text={status.label} tone={status.tone} />}
                {plot?.IsCornerPlot && (
                  <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[0.6875rem] font-semibold text-amber-700 dark:text-amber-400">
                    Corner plot
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Key Metrics Strip */}
          {plot && (
            <dl className="px-5 py-3 border-t border-border/70 bg-card/60 grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div>
                <dt className="text-[0.6875rem] font-medium text-muted-foreground">Plot Area</dt>
                <dd className={`mt-0.5 text-sm font-semibold text-foreground ${NUM}`}>{sqft(plot.AreaSqFt)}</dd>
              </div>
              <div>
                <dt className="text-[0.6875rem] font-medium text-muted-foreground">Rate / sq ft</dt>
                <dd className={`mt-0.5 text-sm font-semibold text-foreground ${NUM}`}>{rupees(plot.RatePerSqFt)}</dd>
              </div>
              <div>
                <dt className="text-[0.6875rem] font-medium text-muted-foreground">Est. Land Value</dt>
                <dd className={`mt-0.5 text-sm font-semibold text-foreground ${NUM}`}>{totalVal ? rupees(totalVal) : "—"}</dd>
              </div>
              <div>
                <dt className="text-[0.6875rem] font-medium text-muted-foreground">Facing</dt>
                <dd className="mt-0.5 text-sm font-semibold text-foreground inline-flex items-center gap-1">
                  {facingName(plot.Facing) ? <><Compass size={13} className="text-primary" /> {facingName(plot.Facing)}</> : "—"}
                </dd>
              </div>
            </dl>
          )}
        </div>

        {/* Body */}
        {plot && (
          <div className="px-5 py-4 space-y-5 max-h-[62vh] overflow-y-auto thin-scroll">
            {/* Completeness Callout when an available plot has no specs yet */}
            {missingSpecs && isAvailable && canEdit && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-3.5 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <AlertCircle size={16} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  <p className="text-xs text-foreground">
                    <span className="font-semibold">Specifications pending.</span> Add area, dimensions, facing, and rate to make this plot ready for booking.
                  </p>
                </div>
                <button type="button" onClick={() => onEdit(plot)} className={`${GRID_BTN} h-7 px-2.5 text-xs shrink-0`}>
                  <Sparkles size={12} /> Complete specs
                </button>
              </div>
            )}

            {/* Clean Hairline Details Grid (ReadField style from CrmBookingDetail) */}
            <div>
              <h4 className="mb-3 text-[0.6875rem] font-semibold uppercase tracking-[0.1em] text-muted-foreground">
                Plot Specifications
              </h4>
              <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3.5">
                <ReadField label="Plot number" value={plot.PlotNo} num />
                <ReadField label="Survey number" value={plot.SurveyNo} />
                <ReadField label="Dimensions" value={plot.PlotWidthFt || plot.PlotDepthFt ? `${plot.PlotWidthFt || "—"} ft × ${plot.PlotDepthFt || "—"} ft` : null} num />
                <ReadField label="Road width" value={plot.RoadWidthFt ? `${plot.RoadWidthFt} ft` : null} num />
                <ReadField label="Guideline rate" value={plot.GuidelineRatePerSqFt ? `${rupees(plot.GuidelineRatePerSqFt)} / sq ft` : null} num />
                <ReadField label="Adjacent neighbours" value={plot.AdjacentPlotCount ? `${plot.AdjacentPlotCount} linked` : "None linked"} num />
                {!plot.ConvertedUnitId && (
                  <ReadField label="Planned villa type" value={plot.PlannedVillaTypeName ? `${plot.PlannedVillaTypeCode} — ${plot.PlannedVillaTypeName}` : null} />
                )}
                <ReadField
                  label="Site grid position"
                  value={plot.GridRow != null && plot.GridCol != null ? `Row ${plot.GridRow + 1}, Col ${plot.GridCol + 1}` : "Not placed"}
                  num
                />
              </dl>
            </div>

            {/* Built Villa Section */}
            {plot.ConvertedUnitId && (
              <section className="rounded-xl border border-sky-500/25 bg-sky-500/[0.03] overflow-hidden">
                <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-sky-500/20 bg-sky-500/[0.06]">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.08em] text-sky-700 dark:text-sky-400">
                    <Building2 size={13} /> Villa built on this plot
                  </span>
                  {canDelete && (
                    <button onClick={() => undoConversion(plot)} className={`${GRID_BTN} h-7 px-2.5 text-destructive border-destructive/40 hover:bg-destructive/10`}
                      title="Only while the villa is unsold and no DPR work has started">Undo conversion</button>
                  )}
                </div>
                <div className="px-4 py-3.5 space-y-3">
                  {renameTo === null ? (
                    <p className="flex flex-wrap items-center gap-3">
                      <span className={`text-sm font-semibold text-foreground ${NUM}`}>{plot.ConvertedUnitName || `Unit #${plot.ConvertedUnitId}`}</span>
                      {canEdit && <button type="button" onClick={() => setRenameTo((plot.ConvertedUnitName || "").split("/").pop() || "")} className={TEXT_LINK}>Rename</button>}
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <input autoFocus value={renameTo} onChange={(e) => setRenameTo(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") renameVilla(plot); if (e.key === "Escape") setRenameTo(null); }}
                          maxLength={80} placeholder="e.g. V-100 or Rose Villa" className={`${GRID_INPUT} !h-8 min-w-[12rem] flex-1 !w-auto`} />
                        <button type="button" onClick={() => renameVilla(plot)} disabled={renaming || !renameTo.trim()} className={`${GRID_KEY_BRAND} h-8 px-3`}>{renaming ? "Saving…" : "Save"}</button>
                        <button type="button" onClick={() => setRenameTo(null)} className={`${GRID_BTN} h-8 px-3`}>Cancel</button>
                      </div>
                      <p className="text-xs text-muted-foreground">The project and block prefix is kept. DPR chains and live bookings take the new name.</p>
                    </div>
                  )}

                  <div className="pt-3 space-y-2 border-t border-border/70">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className={FIELD_LABEL}>Villa type</p>
                        {plot.ConvertedVillaTypeId ? (
                          <p className="mt-1 text-sm">
                            <span className="font-semibold">{plot.ConvertedVillaTypeCode} — {plot.ConvertedVillaTypeName}</span>
                            <span className="text-muted-foreground">
                              {" · "}<span className={NUM}>{plot.ConvertedRoomCount ?? 0}</span> rooms
                              {plot.ConvertedFloorCount ? <> on <span className={NUM}>{plot.ConvertedFloorCount}</span> floor{plot.ConvertedFloorCount === 1 ? "" : "s"}</> : ""}
                              {plot.ConvertedBuiltUpAreaSqFt ? <> · <span className={NUM}>{Number(plot.ConvertedBuiltUpAreaSqFt).toLocaleString("en-IN")}</span> sq ft built-up</> : ""}
                            </span>
                          </p>
                        ) : (
                          <p className="mt-1 text-sm text-muted-foreground">Not set — <span className={NUM}>{plot.ConvertedRoomCount ?? 0}</span> rooms from a generic layout, no floors.</p>
                        )}
                      </div>
                      {canEdit && !changingType && (
                        <button type="button" onClick={() => { setChangingType(true); setBuiltVillaType(plot.ConvertedVillaTypeId ? String(plot.ConvertedVillaTypeId) : ""); }} className={`${GRID_BTN} h-8 px-3 shrink-0`}>
                          {plot.ConvertedVillaTypeId ? "Change type" : "Set type"}
                        </button>
                      )}
                    </div>
                    {plot.ConvertedVillaTypeId && Number(plot.ConvertedMissingRooms || 0) > 0 && (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/[0.06] px-3 py-2">
                        <span className="text-xs flex-1 min-w-[12rem]"><span className={NUM}>{plot.ConvertedMissingRooms}</span> room(s) of the <span className={NUM}>{plot.ConvertedPlanRoomCount}</span>-room floor plan are not built into this villa yet</span>
                        {canEdit && (
                          <button type="button" onClick={() => addMissingRooms(plot)} disabled={addingRooms} className={`${GRID_KEY_BRAND} h-7 px-2.5`}>
                            {addingRooms ? "Checking…" : `Add ${plot.ConvertedMissingRooms} missing room(s)`}
                          </button>
                        )}
                      </div>
                    )}
                    {Number(plot.ConvertedRoomsWithoutSteps || 0) > 0 && (
                      <p className="text-xs text-muted-foreground">
                        <span className={NUM}>{plot.ConvertedRoomsWithoutSteps}</span> room{Number(plot.ConvertedRoomsWithoutSteps) === 1 ? "" : "s"} have no DPR steps yet
                        {plot.ConvertedTypesWithoutSteps ? ` (${plot.ConvertedTypesWithoutSteps})` : ""} — they get steps automatically once their room type has a step list in{" "}
                        <Link to="/civilworkdpr/dependency" className={TEXT_LINK}>Dependency</Link>.
                      </p>
                    )}
                    {canEdit && changingType && (
                      <div className="space-y-2 pt-1">
                        <div className="flex flex-wrap gap-2">
                          <select value={builtVillaType} onChange={(e) => setBuiltVillaType(e.target.value)} className={`${GRID_INPUT} flex-1 !w-auto min-w-[12rem]`}>
                            <option value="">Choose a villa type</option>
                            {villaTypes.map((t) => <option key={t.Id} value={t.Id} disabled={!t.LayoutLabel}>{t.Code} — {t.Name}{t.LayoutLabel ? "" : " (no rooms yet)"}</option>)}
                          </select>
                          <button onClick={() => setVillaTypeOnBuilt(plot)} disabled={!builtVillaType || settingVillaType || builtVillaType === String(plot.ConvertedVillaTypeId ?? "")} className={`${GRID_KEY_BRAND} h-9 px-3`}>
                            {settingVillaType ? "Applying…" : "Apply"}
                          </button>
                          <button type="button" onClick={() => { setChangingType(false); setBuiltVillaType(""); }} className={`${GRID_BTN} h-9 px-3`}>Cancel</button>
                        </div>
                        {(() => {
                          const pick = villaTypes.find((t) => String(t.Id) === builtVillaType);
                          const differs = !!pick && Number(pick.BuiltUpAreaSqFt) !== Number(plot.ConvertedBuiltUpAreaSqFt || 0);
                          return pick && differs ? (
                            <label className="flex items-start gap-2 text-sm">
                              <input type="checkbox" className="mt-0.5 h-3.5 w-3.5 accent-primary" checked={takeAreas} onChange={(e) => setTakeAreas(e.target.checked)} />
                              <span>Also take {pick.Code}&apos;s areas — built-up <span className={NUM}>{Number(pick.BuiltUpAreaSqFt).toLocaleString("en-IN")}</span> sq ft{pick.SuperBuiltUpAreaSqFt ? <>, super built-up <span className={NUM}>{Number(pick.SuperBuiltUpAreaSqFt).toLocaleString("en-IN")}</span></> : ""} (now <span className={NUM}>{Number(plot.ConvertedBuiltUpAreaSqFt || 0).toLocaleString("en-IN")}</span>). Not allowed once the villa is booked.</span>
                            </label>
                          ) : null;
                        })()}
                        <p className="text-xs text-muted-foreground">Its rooms are rebuilt floor by floor from the type&apos;s plan, with their DPR steps. Only while no DPR work has started.</p>
                        {villaTypes.length === 0 && <p className="text-xs text-muted-foreground">No active villa types in this project — add or restore them in Villa types.</p>}
                      </div>
                    )}
                  </div>
                </div>
              </section>
            )}
          </div>
        )}

        {/* Footer */}
        {plot && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-t border-border bg-muted/20">
            <div className="flex items-center gap-2">
              {canEdit && !plot.ConvertedUnitId && (
                <button onClick={() => onNeighbours(plot)} className={`${GRID_BTN} h-9 px-3.5`}><Network size={13} /> Neighbours</button>
              )}
              {canCreate && onConvert && !plot.ConvertedUnitId && (status?.kind === "available" || status?.kind === "booked") && (
                <button onClick={() => onConvert(plot)} className={`${GRID_BTN} h-9 px-3.5`}><Building2 size={13} /> Build villa</button>
              )}
            </div>
            <div className="flex items-center gap-2 ml-auto">
              <button onClick={() => onOpenChange(false)} className={`${GRID_BTN} h-9 px-4`}>Close</button>
              {canEdit && isAvailable && (
                <button onClick={() => onEdit(plot)} className={`${GRID_KEY_BRAND} h-9 px-4`}><Pencil size={13} /> Edit plot</button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
