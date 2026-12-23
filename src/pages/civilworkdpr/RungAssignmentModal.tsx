import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { X, UserRound, CalendarDays, Package, Loader2, HardHat, FileText, MessageSquare, ChevronDown, ListChecks, Check, Timer, Link2, Flag, ShieldCheck, Plus, Trash2, Users, Search, Eye, PenSquare } from "lucide-react";
import type { LadderActivity, DependencyMasterListRow } from "@/api/dependencyMasterApi";
import {
  getEngineers,
  getProjectContractors,
  getRungAssignment,
  saveRungAssignment,
  getBlueprintAnnotation,
  SOURCE_META,
  type AssignmentMaterial,
  type AssignmentCheckpoint,
  type SourceType,
  type Engineer,
  type ApprovalLevel,
} from "@/api/dependencyActivityAssignmentApi";
import { LEVEL_LABEL, getRoomLayouts } from "@/api/layoutDrawingsApi";
import { LayoutDrawingPreview, LayoutDrawingThumb, RoomLayoutStack } from "@/components/civilworkdpr/LayoutDrawings";
import { KEY } from "@/components/sheet/sheetParts";
import { chainFloorDisplay, roomDisplay } from "@/lib/floorLabel";
import { dependencyAutoName } from "@/lib/dependencyAutoName";
import { PRIORITY_META } from "@/components/civilworkdpr/PriorityBadge";
import { ASSIGNMENT_PRIORITIES, getSourceLog, type AssignmentPriority, type SourceLogEntry } from "@/api/dependencyActivityAssignmentApi";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import BlueprintAnnotationEditor from "./BlueprintAnnotationEditor";
import { DateInput } from "@/components/ui/date-input";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { applyDefaultDays, changeDays, changeEnd, changeStart, type AllocDates } from "./allocationDates";

const inputCls =
  "w-full px-3 py-2.5 text-sm bg-card border border-foreground/40 focus:border-foreground text-foreground focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed";
const labelCls = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground flex items-center gap-1.5 mb-1.5";

// Native <select multiple> renders as a raw OS listbox no amount of CSS can
// soften — this pairs a styled trigger with a checkbox list in a Radix
// popover instead, matching the rest of the app's input styling. Shared by
// the Engineers dropdown, the QC dropdown, and each Approval Level's own
// picker below — same look everywhere a "pick some people" control appears
// in this modal.
export function UserMultiSelect({
  users, selected, onChange, placeholder = "Select…", noneLabel = "No one available.",
}: {
  users: Engineer[]; selected: number[]; onChange: (ids: number[]) => void; placeholder?: string; noneLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const visibleUsers = q ? users.filter((u) => (u.name || "").toLowerCase().includes(q)) : users;
  const toggle = (id: number) =>
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  const label =
    selected.length === 0
      ? placeholder
      : selected.length === 1
        ? users.find((e) => e.id === selected[0])?.name || "1 selected"
        : `${selected.length} selected`;

  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQuery(""); }}>
      <PopoverTrigger asChild>
        <button type="button" className={`${inputCls} flex items-center justify-between gap-2 text-left`}>
          <span className={selected.length ? "text-foreground" : "text-muted-foreground"}>{label}</span>
          <ChevronDown size={14} className={`text-muted-foreground shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] max-h-72 overflow-y-auto p-1.5"
      >
        {users.length > 0 && (
          <div className="relative mb-1.5">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search…"
              autoFocus
              className="w-full pl-7 pr-2 py-1.5 text-sm bg-card border border-foreground/40 focus:border-foreground text-foreground focus:outline-none"
            />
          </div>
        )}
        {users.length === 0 ? (
          <p className="text-xs text-muted-foreground italic px-2 py-1.5">{noneLabel}</p>
        ) : visibleUsers.length === 0 ? (
          <p className="text-xs text-muted-foreground italic px-2 py-1.5">No matches.</p>
        ) : (
          visibleUsers.map((u) => (
            <label
              key={u.id}
              className="flex items-center gap-2.5 px-2.5 py-2 text-sm text-foreground hover:bg-primary/10 cursor-pointer transition-colors"
            >
              <Checkbox checked={selected.includes(u.id)} onCheckedChange={() => toggle(u.id)} />
              {u.name}
            </label>
          ))
        )}
      </PopoverContent>
    </Popover>
  );
}

let levelKeySeq = 0;
const newLevel = (index: number): ApprovalLevel => ({
  id: `level-${Date.now()}-${++levelKeySeq}`,
  label: `Level ${index + 1}`,
  userIds: [],
  mode: "all",
});

// Mini Approval Setup, scoped to just THIS activity assignment — not a
// module-wide workflow like the admin Approval Setup page. Add one level per
// approver for a strict one-by-one sequence; on the LAST level, pick more
// than one person and switch its mode to "any one of them" for a
// "one-by-one, then either" chain. Whoever ends up named here (plus
// super_admin, always) gets the right to approve this activity's finished
// work — enforced where that approval action itself lives (Work Reporting).
export function ApprovalLevelsEditor({
  levels, onChange, users,
}: {
  levels: ApprovalLevel[]; onChange: (levels: ApprovalLevel[]) => void; users: Engineer[];
}) {
  const updateLevel = (id: string, patch: Partial<ApprovalLevel>) =>
    onChange(levels.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const removeLevel = (id: string) => onChange(levels.filter((l) => l.id !== id));
  const addLevel = () => onChange([...levels, newLevel(levels.length)]);

  return (
    <div className="border border-dashed border-foreground/40 p-3.5 space-y-2.5">
      <div className="flex items-center justify-between">
        <label className={`${labelCls} mb-0`}>
          <ShieldCheck size={11} /> Approval Setup
        </label>
        <button
          type="button"
          onClick={addLevel}
          className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-foreground underline underline-offset-2"
        >
          <Plus size={11} /> Add Approver Level
        </button>
      </div>

      {levels.length === 0 ? (
        <p className="text-[0.6875rem] text-muted-foreground italic">
          No approvers set — only super_admin can approve this activity's work. Add a level to name who else can.
        </p>
      ) : (
        <div className="space-y-2">
          {levels.map((level, i) => {
            const isLast = i === levels.length - 1;
            return (
              <div key={level.id} className="flex items-center gap-2">
                <span className="shrink-0 w-16 text-[0.625rem] font-heading font-bold uppercase tracking-wide text-muted-foreground">
                  {isLast ? "Final" : `Step ${i + 1}`}
                </span>
                <div className="flex-1">
                  <UserMultiSelect
                    users={users}
                    selected={level.userIds}
                    onChange={(ids) => updateLevel(level.id, { userIds: ids })}
                    placeholder="Select approver(s)…"
                  />
                </div>
                {level.userIds.length > 1 && (
                  <button
                    type="button"
                    onClick={() => updateLevel(level.id, { mode: level.mode === "any" ? "all" : "any" })}
                    title={level.mode === "any" ? "Any one of them can approve — click to require all" : "All must approve — click to allow any one of them"}
                    className={`shrink-0 inline-flex items-center gap-1 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] px-2 py-1 border transition-colors ${
                      level.mode === "any"
                        ? "border-dashed border-foreground text-foreground"
                        : "border-foreground bg-foreground text-card"
                    }`}
                  >
                    <Users size={10} /> {level.mode === "any" ? "Any one" : "All"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => removeLevel(level.id)}
                  className="shrink-0 p-1.5 text-muted-foreground hover:text-destructive transition-colors"
                  title="Remove level"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            );
          })}
          <p className="text-[0.625rem] text-muted-foreground/70 pt-0.5">
            Steps approve one after another. If the final step has more than one person, toggle "Any one" so just one of them clears it.
          </p>
        </div>
      )}
    </div>
  );
}

// Shows the room's blueprint (annotated thumbnail if this rung already has
// markup on it, the raw blueprint otherwise) and opens the Konva editor on
// click. Two activities in the same chain can mark up the same room's
// blueprint independently — see migration 345.
const fmtLogDay = (ymd: string) => new Date(`${ymd}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

/**
 * Under a Labour / Material Given By dropdown: how long the saved source has supplied this activity ("Day 12 · since
 * 07 Nov 2026"), what a changed choice will do once saved, and the sources that came before, each with its dates and
 * days. The log itself is written by the server when the allocation is saved.
 */
function SourceTenure({ log, kind, source, contractorId, startDate, developerLabel, nameOf }: {
  log: SourceLogEntry[]; kind: "LABOUR" | "MATERIAL"; source: SourceType | ""; contractorId: number | null; startDate: string;
  developerLabel: string; nameOf: (id: number | null) => string;
}) {
  const [open, setOpen] = useState(false);
  const rows = log.filter((r) => r.kind === kind);
  const current = rows.find((r) => r.current) || null;
  const past = rows.filter((r) => !r.current);
  const label = (r: SourceLogEntry) => (r.source === "DEVELOPER" ? developerLabel : r.contractorName || nameOf(r.contractorId));
  const sameAsSaved = !!current && current.source === source && (current.contractorId ?? null) === (source === "CONTRACTOR" ? contractorId : null);
  const notStarted = !!current && current.days === 0;

  let line: React.ReactNode = null;
  if (source && sameAsSaved) {
    line = notStarted
      ? <>Starts on <b className="text-foreground">{fmtLogDay(current!.startedOn)}</b></>
      : <><b className="text-foreground">Day {current!.days}</b> · since {fmtLogDay(current!.startedOn)}</>;
  } else if (source && current) {
    line = <>Changed — the new source counts from <b className="text-foreground">today</b> once saved; the previous one goes to the history.</>;
  } else if (source) {
    line = <>Day 1 will be <b className="text-foreground">{startDate ? fmtLogDay(startDate) : "today"}</b> once saved.</>;
  } else if (current) {
    line = <>Cleared — the current source ends today once saved.</>;
  }

  if (!line && past.length === 0) return null;
  return (
    <div className="mt-1.5 text-[0.6875rem] text-muted-foreground">
      <div className="flex items-center gap-2 flex-wrap">
        {line && <span className="tabular-nums">{line}</span>}
        {past.length > 0 && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] underline decoration-dashed underline-offset-2 hover:text-foreground">
            {open ? "Hide" : "Show"} previous ({past.length})
          </button>
        )}
      </div>
      {open && past.length > 0 && (
        <ul className="mt-1.5 border-t border-border">
          {past.map((r) => (
            <li key={r.id} className="flex items-baseline justify-between gap-3 py-1.5 border-b border-border/60">
              <span className="text-foreground truncate">{label(r)}</span>
              <span className="shrink-0 tabular-nums">
                {fmtLogDay(r.startedOn)} → {r.endedOn ? fmtLogDay(r.endedOn) : "—"} · {r.days} day{r.days === 1 ? "" : "s"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BlueprintPreviewSection({ roomId, rungId, roomLabel }: { roomId: number; rungId: number; roomLabel: string }) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [previewId, setPreviewId] = useState<number | null>(null);
  // Every drawing covering the room, closest first (Setup › Layout Drawings); the thumbnail is this activity's markup
  // if it has some, else the closest drawing.
  const { data: stack = [], isLoading: stackLoading } = useQuery({
    queryKey: ["room-layouts", roomId],
    queryFn: () => getRoomLayouts(roomId),
  });
  const { data: annotation } = useQuery({
    queryKey: ["blueprint-annotation", rungId, roomId, "allocation"],
    queryFn: () => getBlueprintAnnotation(rungId, roomId, "allocation"),
  });
  // The markup is on a drawing that has since been replaced or removed: say so, and list the ones in use.
  const onEarlier = annotation?.layoutDrawingId != null && !stackLoading && !stack.some((d) => d.id === annotation.layoutDrawingId);
  // The card shows this activity's markup if it has some, else the closest drawing; either way it names the drawing.
  const marked = annotation?.thumbnailBase64 ? `data:image/png;base64,${annotation.thumbnailBase64}` : null;
  const shown = (marked && stack.find((d) => d.id === annotation?.layoutDrawingId)) || stack[0];

  return (
    <div>
      <label className={labelCls}>
        <FileText size={11} /> Reference Blueprint
      </label>
      {stackLoading ? (
        <div className="border border-foreground/40 h-24 flex items-center justify-center">
          <Loader2 size={16} className="animate-spin text-muted-foreground" />
        </div>
      ) : !stack.length ? (
        <p className="text-xs text-muted-foreground italic py-1.5">
          No layout drawing covers this room yet — add one in Setup &gt; Layout Drawings, for the project, block, floor, unit or the room itself.
        </p>
      ) : (
        <div className="space-y-2">
        <div className="border border-foreground/40">
          <button type="button" onClick={() => setEditorOpen(true)} title="Mark up" aria-label="Mark up the drawing" className="block h-64 w-full border-b border-foreground/20">
            <LayoutDrawingThumb id={shown.id} src={marked} label="Layout drawing" className="h-full w-full" />
          </button>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
            <div className="min-w-0 flex-1 basis-40">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-foreground">
                {onEarlier ? null : shown.scopeLabel}
                {annotation && (
                  <span className="px-1.5 py-0.5 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] bg-foreground text-card">
                    {onEarlier ? "Marked · earlier drawing" : "Marked"}
                  </span>
                )}
              </p>
              {!onEarlier && <p className="mt-0.5 break-words text-[0.6875rem] text-muted-foreground">{LEVEL_LABEL[shown.level]} drawing · {shown.fileName}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={() => setPreviewId(onEarlier ? stack[0].id : shown.id)} className={`${KEY} h-8 border border-foreground/40 px-3 text-foreground hover:border-foreground`}>
              <Eye size={13} /> Open
            </button>
            <button type="button" onClick={() => setEditorOpen(true)} className={`${KEY} h-8 border border-foreground bg-foreground px-3 text-card`}>
              <PenSquare size={13} /> Mark up
            </button>
            </div>
          </div>
          <LayoutDrawingPreview drawings={stack} openId={previewId} onOpen={setPreviewId} />
        </div>
        {(stack.length > 1 || onEarlier) && <RoomLayoutStack roomId={roomId} />}
        </div>
      )}
      {editorOpen && (
        <BlueprintAnnotationEditor
          rungId={rungId}
          roomId={roomId}
          roomLabel={roomLabel}
          editableContext="allocation"
          onClose={() => setEditorOpen(false)}
        />
      )}
    </div>
  );
}

interface Props {
  rung: LadderActivity;
  chain: DependencyMasterListRow;
  onClose: () => void;
}

// "Given by" is one combined dropdown — Developer (the project itself) or
// one of the contractors already allocated to this project — encoded as a
// single select value so there's one control instead of a
// source-then-contractor two-step. DEVELOPER carries no contractor id.
const DEVELOPER_VALUE = "DEVELOPER";
const contractorValue = (id: number) => `CONTRACTOR:${id}`;
function parseGivenBy(value: string): { source: SourceType | ""; contractorId: number | null } {
  if (!value) return { source: "", contractorId: null };
  if (value === DEVELOPER_VALUE) return { source: "DEVELOPER", contractorId: null };
  const id = parseInt(value.replace("CONTRACTOR:", ""), 10);
  return { source: "CONTRACTOR", contractorId: Number.isFinite(id) ? id : null };
}
function givenByValue(source: SourceType | "", contractorId: number | null): string {
  if (source === "DEVELOPER") return DEVELOPER_VALUE;
  if (source === "CONTRACTOR" && contractorId != null) return contractorValue(contractorId);
  return "";
}

// Centered modal opened by clicking an activity chip in Work Allocation's
// linked Dependency chain preview — lets the user assign one or more
// engineers, a start date + duration (auto-fills the end date), who's
// supplying labour/material (Developer or a project-allocated contractor),
// a description, remarks, and the quantities of the activity's own linked
// materials (dbo.ActivityItems) needed for that specific chain rung.
export function RungAssignmentModal({ rung, chain, onClose }: Props) {
  const queryClient = useQueryClient();
  const rungId = rung.rungId!;

  const [engineerIds, setEngineerIds] = useState<number[]>([]);
  const [qcUserIds, setQcUserIds] = useState<number[]>([]);
  const [approvalLevels, setApprovalLevels] = useState<ApprovalLevel[]>([]);
  const [startDate, setStartDate] = useState<string>("");
  const [days, setDays] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  // The start date was worked back from a typed end date (tentative), not typed itself.
  const [startAuto, setStartAuto] = useState(false);
  const [labourSource, setLabourSource] = useState<SourceType | "">("");
  const [labourContractorId, setLabourContractorId] = useState<number | null>(null);
  const [materialSource, setMaterialSource] = useState<SourceType | "">("");
  const [materialContractorId, setMaterialContractorId] = useState<number | null>(null);
  const [description, setDescription] = useState<string>("");
  const [descriptionTouched, setDescriptionTouched] = useState(false);
  const [priority, setPriority] = useState<AssignmentPriority | "">("");
  const [remarks, setRemarks] = useState<string>("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  // Read-only here — see the render block below. Tagged in Activity Master,
  // toggled in Reporting.
  const [checkpoints, setCheckpoints] = useState<AssignmentCheckpoint[]>([]);

  const { data: engineers = [] } = useQuery({
    queryKey: ["dependency-activity-assignment-engineers"],
    queryFn: getEngineers,
  });

  const { data: contractors = [] } = useQuery({
    queryKey: ["dependency-activity-assignment-contractors", chain.projectId],
    queryFn: () => getProjectContractors(chain.projectId),
    enabled: !!chain.projectId,
  });

  const { data: sourceLog = [] } = useQuery({
    queryKey: ["dependency-activity-source-log", rungId],
    queryFn: () => getSourceLog(rungId),
  });
  const contractorName = (id: number | null) => contractors.find((c) => c.id === id)?.name || "Contractor";
  const developerLabel = `Developer — ${chain.projectName || "Project"}`;
  const { data: detail, isLoading } = useQuery({
    queryKey: ["dependency-activity-assignment", rungId],
    queryFn: () => getRungAssignment(rungId),
  });

  // Derived from the dependency itself (flat + room + activity) — read-only, never typed.
  const autoName = useMemo(
    () => dependencyAutoName({ flatName: chain.flatName, alias: chain.alias, roomName: chain.roomName, storey: chain.storey, activityName: rung.activityName }),
    [chain, rung],
  );

  const defaultDescription = useMemo(
    () =>
      `Work for ${chain.projectName || "—"}, ${chain.towerName || "—"}, ${chainFloorDisplay(chain.floor)}, ${chain.flatName || "—"}, ${roomDisplay(chain.roomName, chain.storey)} and ${rung.activityName}`,
    [chain, rung],
  );

  useEffect(() => {
    if (!detail?.assignment) {
      setDescription(defaultDescription);
      setQcUserIds([]);
      setApprovalLevels([]);
      // Nothing allocated yet: Days starts at the Activity Master's Days of Completion.
      if (detail?.daysOfCompletion != null) applyDates(applyDefaultDays(curDates(), detail.daysOfCompletion));
      return;
    }
    const a = detail.assignment;
    setEngineerIds(a.engineerIds);
    setQcUserIds(a.qcUserIds || []);
    setApprovalLevels(a.approvalLevels || []);
    // A saved allocation keeps its own dates; Days falls back to the Activity Master's if it has none.
    applyDates(
      applyDefaultDays(
        {
          startDate: a.startDate ? a.startDate.slice(0, 10) : "",
          endDate: a.endDate ? a.endDate.slice(0, 10) : "",
          days: a.days != null ? String(a.days) : "",
          startAuto: false,
        },
        detail.daysOfCompletion,
      ),
    );
    setLabourSource(a.labourSource || "");
    setLabourContractorId(a.labourContractorId ?? null);
    setMaterialSource(a.materialSource || "");
    setMaterialContractorId(a.materialContractorId ?? null);
    setDescription(a.description || defaultDescription);
    setPriority(a.priority || "");
    setRemarks(a.remarks || "");
    const qtyMap: Record<string, string> = {};
    for (const m of a.materials) qtyMap[m.itemId] = String(m.quantity);
    setQuantities(qtyMap);
    setCheckpoints(a.checkpoints || []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail]);

  // Days starts from the Activity Master. Type a Start Date and the End Date is worked out; type an
  // End Date and a tentative Start Date is worked back from it (see allocationDates.ts).
  const curDates = (): AllocDates => ({ startDate, endDate, days, startAuto });
  const applyDates = (n: AllocDates) => {
    setStartDate(n.startDate);
    setEndDate(n.endDate);
    setDays(n.days);
    setStartAuto(n.startAuto);
  };
  const handleDaysChange = (value: string) => applyDates(changeDays(curDates(), value));
  const handleStartDateChange = (value: string) => applyDates(changeStart(curDates(), value));
  const handleEndDateChange = (value: string) => applyDates(changeEnd(curDates(), value));

  const saveMutation = useMutation({
    mutationFn: () => {
      const materials: AssignmentMaterial[] = Object.entries(quantities)
        .map(([itemId, qty]) => ({ itemId, quantity: parseFloat(qty) }))
        .filter((m) => Number.isFinite(m.quantity) && m.quantity > 0);
      return saveRungAssignment(rungId, {
        engineerIds,
        qcUserIds,
        approvalLevels,
        startDate: startDate || null,
        days: days ? parseInt(days, 10) : null,
        endDate: endDate || null,
        labourSource: labourSource || null,
        materialSource: materialSource || null,
        labourContractorId,
        materialContractorId,
        description: description || null,
        remarks: remarks || null,
        priority: priority || null,
        materials,
        checkpoints,
      });
    },
    onSuccess: () => {
      toast.success("Assignment saved");
      queryClient.invalidateQueries({ queryKey: ["dependency-activity-assignment", rungId] });
      queryClient.invalidateQueries({ queryKey: ["dependency-activity-source-log", rungId] });
      // Prefix match — refreshes Work Allocation's "Saved Flow" list for
      // whichever chain is currently open there, without this modal needing
      // to know that page's exact query key/params.
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-work-done-saved-flow"] });
      onClose();
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't save the assignment."),
  });

  const candidateItems = detail?.candidateItems ?? [];

  // Portaled straight to <body> — a plain inline `fixed` div gets trapped
  // inside whatever ancestor stacking context the caller happens to render
  // it under (e.g. EngineeringShell's page header is a z-30 sibling of a
  // z-10 content wrapper; a modal rendered inside that content wrapper can
  // never paint above the header no matter how high its own z-index is).
  // Same fix ActivityDetailModal.tsx already uses.
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={onClose} />
      <div
        className="sheet-frame relative w-full max-w-4xl bg-card flex flex-col max-h-[90vh] animate-in fade-in zoom-in-95 duration-150"
        style={{ margin: 0, border: "1.5px solid hsl(var(--foreground))", boxShadow: "6px 6px 0 hsl(var(--foreground) / 0.12)" }}
      >
        <div className="flex items-end justify-between gap-3 px-6 py-4 shrink-0" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
          <div className="min-w-0">
            <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Work allocation · engineers and material</p>
            <h3 className="font-heading text-lg font-bold tracking-tight text-foreground mt-1 break-words">{rung.activityName}</h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 text-muted-foreground hover:text-foreground transition-colors"
          >
            <X size={15} />
          </button>
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground py-10">
            <Loader2 size={14} className="animate-spin" /> Loading…
          </div>
        ) : (
          <div className="px-6 py-5 space-y-5 overflow-y-auto">
            {/* Mini Approval Setup — who is allowed to approve THIS activity's
                finished work, scoped to just this assignment. Sits above the
                Engineers/QC pickers since it governs both of them. */}
            <ApprovalLevelsEditor levels={approvalLevels} onChange={setApprovalLevels} users={engineers} />

            {/* Engineers & QC — styled multi-select dropdowns, side by side */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>
                  <UserRound size={11} /> Engineers
                </label>
                <UserMultiSelect users={engineers} selected={engineerIds} onChange={setEngineerIds} placeholder="Select engineers…" noneLabel="No engineers available." />
              </div>
              <div>
                <label className={labelCls}>
                  <ShieldCheck size={11} /> Quality Check
                </label>
                <UserMultiSelect users={engineers} selected={qcUserIds} onChange={setQcUserIds} placeholder="Select QC…" noneLabel="No one available." />
              </div>
            </div>

            {/* Start / Duration / End */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className={labelCls}>
                  <CalendarDays size={11} /> Start Date
                </label>
                <DateInput
                  value={startDate}
                  onChange={(e) => handleStartDateChange(e.target.value)}
                  className={inputCls}
                />
                {startAuto && startDate && (
                  <p className="text-[0.625rem] text-foreground font-medium mt-1">Tentative: worked back from the end date</p>
                )}
              </div>
              <div>
                <label className={labelCls}>
                  Days
                  {detail?.daysOfCompletion != null && (
                    <span className="normal-case font-normal text-muted-foreground/70 tracking-normal">
                      · {detail.daysOfCompletion} in Activity Master
                    </span>
                  )}
                </label>
                <input
                  type="number"
                  min={0}
                  placeholder="e.g. 10"
                  value={days}
                  onChange={(e) => handleDaysChange(e.target.value)}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>End Date</label>
                <DateInput
                  value={endDate}
                  onChange={(e) => handleEndDateChange(e.target.value)}
                  className={inputCls}
                />
              </div>
            </div>

            {/* Labour / Material given by — Developer or a project-allocated contractor */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>
                  <HardHat size={11} /> Labour Given By
                </label>
                <div className="flex items-center gap-2">
                  <SearchableNativeSelect
                    value={givenByValue(labourSource, labourContractorId)}
                    onChange={(e) => {
                      const { source, contractorId } = parseGivenBy(e.target.value);
                      setLabourSource(source);
                      setLabourContractorId(contractorId);
                    }}
                    className={inputCls}
                  >
                    <option value="">Select…</option>
                    <option value={DEVELOPER_VALUE}>Developer — {chain.projectName || "Project"}</option>
                    {contractors.map((c) => (
                      <option key={c.id} value={contractorValue(c.id)}>
                        {c.name}
                      </option>
                    ))}
                  </SearchableNativeSelect>
                  {labourSource && (
                    <span
                      className={`shrink-0 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] px-2 py-1 ${SOURCE_META[labourSource].className}`}
                    >
                      {SOURCE_META[labourSource].label}
                    </span>
                  )}
                </div>
                <SourceTenure log={sourceLog} kind="LABOUR" source={labourSource} contractorId={labourContractorId} startDate={startDate} developerLabel={developerLabel} nameOf={contractorName} />
              </div>
              <div>
                <label className={labelCls}>
                  <Package size={11} /> Material Given By
                </label>
                <div className="flex items-center gap-2">
                  <SearchableNativeSelect
                    value={givenByValue(materialSource, materialContractorId)}
                    onChange={(e) => {
                      const { source, contractorId } = parseGivenBy(e.target.value);
                      setMaterialSource(source);
                      setMaterialContractorId(contractorId);
                    }}
                    className={inputCls}
                  >
                    <option value="">Select…</option>
                    <option value={DEVELOPER_VALUE}>Developer — {chain.projectName || "Project"}</option>
                    {contractors.map((c) => (
                      <option key={c.id} value={contractorValue(c.id)}>
                        {c.name}
                      </option>
                    ))}
                  </SearchableNativeSelect>
                  {materialSource && (
                    <span
                      className={`shrink-0 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] px-2 py-1 ${SOURCE_META[materialSource].className}`}
                    >
                      {SOURCE_META[materialSource].label}
                    </span>
                  )}
                </div>
                <SourceTenure log={sourceLog} kind="MATERIAL" source={materialSource} contractorId={materialContractorId} startDate={startDate} developerLabel={developerLabel} nameOf={contractorName} />
              </div>
            </div>

            {/* Activity Priority */}
            <div>
              <label className={labelCls}>
                <Flag size={11} /> Priority
              </label>
              <div className="flex items-center gap-2">
                <select value={priority} onChange={(e) => setPriority(e.target.value as AssignmentPriority | "")} className={inputCls}>
                  <option value="">Select priority…</option>
                  {ASSIGNMENT_PRIORITIES.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
                {priority && (
                  <span className={`shrink-0 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] px-2 py-1 ${PRIORITY_META[priority].className}`}>
                    {priority}
                  </span>
                )}
              </div>
            </div>

            {/* Auto Name — fetched from the dependency (flat, room) and its activity; read-only */}
            <div>
              <label className={labelCls}>
                <Link2 size={11} /> Auto Name
              </label>
              <input value={autoName} readOnly tabIndex={-1} title="Fetched automatically from the dependency — not editable" className={`${inputCls} cursor-default opacity-90`} />
            </div>

            {/* Description — auto-filled from location + activity, editable */}
            <div>
              <label className={labelCls}>
                <FileText size={11} /> Description
              </label>
              <textarea
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  setDescriptionTouched(true);
                }}
                rows={2}
                className={`${inputCls} resize-none`}
              />
              {!descriptionTouched && (
                <p className="text-[0.625rem] text-muted-foreground mt-1">Auto-filled from location — edit freely.</p>
              )}
            </div>

            {/* Reference blueprint — click to open the markup editor */}
            {rung.rungId != null && chain.roomId != null && (
              <BlueprintPreviewSection
                roomId={chain.roomId}
                rungId={rung.rungId}
                roomLabel={chain.scopePath}
              />
            )}

            {/* Material */}
            <div>
              <label className={labelCls}>
                <Package size={11} /> Material
              </label>
              {candidateItems.length === 0 ? (
                <p className="text-xs text-muted-foreground italic py-1.5">
                  No materials are linked to this activity yet.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {candidateItems.map((item) => (
                    <div
                      key={item.itemId}
                      className="flex items-center gap-2.5 border border-foreground/40 px-3 py-2"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-foreground truncate">{item.itemName}</p>
                        {item.itemCode && (
                          <p className="text-[0.625rem] text-muted-foreground">{item.itemCode}</p>
                        )}
                      </div>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        placeholder="Qty"
                        value={quantities[item.itemId] ?? ""}
                        onChange={(e) =>
                          setQuantities((q) => ({ ...q, [item.itemId]: e.target.value }))
                        }
                        className="w-20 px-2 py-1.5 text-xs bg-card border border-foreground/40 focus:border-foreground text-foreground text-right font-heading tabular-nums focus:outline-none"
                      />
                      {item.uom && <span className="text-[0.625rem] text-muted-foreground w-8 shrink-0">{item.uom}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Checkpoints — read-only preview here. These are tagged onto the
                Activity itself in Activity Master (not picked per-rung
                anymore) and auto-seed onto this rung the first time it's
                viewed; checking them off happens in Reporting, not here. */}
            <div>
              <label className={`${labelCls} mb-1.5`}>
                <ListChecks size={11} /> Checkpoints
              </label>
              {checkpoints.length === 0 ? (
                <p className="text-xs text-muted-foreground italic py-1.5">
                  No checkpoints tagged to this activity — add them in Activity Master.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {checkpoints.map((cp, i) => (
                    <div
                      key={`${cp.checkpointId ?? "custom"}-${i}`}
                      className={`flex items-center gap-2 px-2.5 py-1.5 border ${
                        cp.needsRework ? "border-destructive" : "border-foreground/30"
                      }`}
                    >
                      <div
                        className={`w-4 h-4 border flex items-center justify-center shrink-0 ${
                          cp.isChecked ? "bg-foreground border-foreground text-card" : "bg-card border-foreground/50 text-transparent"
                        }`}
                      >
                        <Check size={9} strokeWidth={3} />
                      </div>
                      <span className="text-sm text-foreground flex-1 truncate">{cp.fieldName}</span>
                      {cp.needsRework && (
                        <span className="inline-flex items-center gap-1 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-destructive shrink-0">
                          Redo — rated Poor
                        </span>
                      )}
                      {cp.isDaily && (
                        <span className="inline-flex items-center gap-1 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-muted-foreground shrink-0">
                          <CalendarDays size={9} /> Daily
                        </span>
                      )}
                      {cp.minWaitDays != null && cp.minWaitDays > 0 && (
                        <span className="inline-flex items-center gap-1 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-muted-foreground shrink-0">
                          <Timer size={9} /> {cp.minWaitDays}d wait
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Remarks */}
            <div>
              <label className={labelCls}>
                <MessageSquare size={11} /> Remarks
              </label>
              <textarea
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                rows={2}
                placeholder="Any additional notes…"
                className={`${inputCls} resize-none`}
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 px-6 py-3.5 shrink-0" style={{ borderTop: "1px solid hsl(var(--foreground))" }}>
          <button
            type="button"
            onClick={onClose}
            className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed h-9 px-4 border border-foreground text-foreground hover:bg-primary/10"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending || isLoading}
            className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed shrink-0 h-9 px-5 bg-foreground text-card border border-foreground"
          >
            {saveMutation.isPending && <Loader2 size={12} className="animate-spin" />}
            Save
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
