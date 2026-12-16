import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Coffee } from "iconsax-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrError, HrSkeleton } from "@/components/hrpayroll/HrUi";
import { SheetMark } from "@/components/sheet/Sheet";
import { MasterPage, type ColumnDef, type DataChangeEvent, type FieldDef, type RecordWithId } from "@/components/MasterPage";
import type { ExportColumn } from "@/lib/export";
import {
  addGapReason, addSnapType, deleteGapReason, deleteSnapType, getGapReasons, getSnapTypes, updateGapReason, updateSnapType,
  type GapReasonRow, type SnapTypePayload, type SnapTypeRow,
} from "@/api/snapTypeMasterApi";

const mapRow = (r: SnapTypeRow): RecordWithId => ({
  _id: r.SnapType,
  snapType: r.SnapType,
  countsAsWork: !!r.CountsAsWork,
  allowedMinutes: r.AllowedMinutes == null ? "" : r.AllowedMinutes,
  requiresNote: !!r.RequiresNote,
  isActive: !!r.IsActive,
  sortOrder: r.SortOrder,
  timesUsed: r.TimesUsed,
});

const columns: ColumnDef[] = [
  { key: "snapType", label: "Snap Type" },
  { key: "countsAsWork", label: "Working Time?" },
  { key: "allowedMinutes", label: "Allowed (min)" },
  { key: "requiresNote", label: "Note Needed", hideOnMobile: true },
  { key: "timesUsed", label: "Times Used", hideOnMobile: true },
  { key: "isActive", label: "Status" },
];
const exportColumns: ExportColumn[] = [
  { header: "Snap Type", accessor: "snapType" },
  { header: "Counts as Working Time", accessor: (r: Record<string, unknown>) => (r.countsAsWork ? "Yes" : "No") },
  { header: "Allowed Minutes", accessor: (r: Record<string, unknown>) => (r.allowedMinutes === "" ? "No limit" : String(r.allowedMinutes)) },
  { header: "Note Needed", accessor: (r: Record<string, unknown>) => (r.requiresNote ? "Yes" : "No") },
  { header: "Status", accessor: (r: Record<string, unknown>) => (r.isActive ? "Active" : "Inactive") },
];

const toPayload = (r: Record<string, unknown>): SnapTypePayload => ({
  SnapType: String(r.snapType ?? "").trim(),
  CountsAsWork: !!r.countsAsWork,
  AllowedMinutes: r.allowedMinutes === "" || r.allowedMinutes == null ? null : Number(r.allowedMinutes),
  RequiresNote: !!r.requiresNote,
  IsActive: r.isActive !== false,
  SortOrder: r.sortOrder === "" || r.sortOrder == null ? null : Number(r.sortOrder),
});

const SnapTypeMaster: React.FC = () => {
  const rights = usePageRights("snap-type-master");
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["snap-type-master"], queryFn: getSnapTypes, staleTime: 60_000 });
  const rows: SnapTypeRow[] = Array.isArray(data) ? data : [];
  const refresh = () => qc.invalidateQueries({ queryKey: ["snap-type-master"] });

  const fields: FieldDef[] = [
    { name: "snapType", label: "Snap Type (cannot be renamed later)", type: "text", required: true },
    { name: "countsAsWork", label: "Counts as working time (On = added to working time · Off = taken off working time)", type: "toggle", defaultValue: false },
    { name: "allowedMinutes", label: "Allowed minutes (empty = no limit; time beyond it is Extra)", type: "number" },
    { name: "requiresNote", label: "Employee must write a note", type: "toggle", defaultValue: false },
    { name: "sortOrder", label: "Order in the list", type: "number" },
    { name: "isActive", label: "Active (shown to employees)", type: "toggle", defaultValue: true },
  ];

  // One click on the row: switch between "working time" and "not working time".
  const flip = async (row: RecordWithId) => {
    if (!rights.canEdit) return;
    try {
      await updateSnapType(String(row._id), { ...toPayload(row), CountsAsWork: !row.countsAsWork });
      toast.success(`${row.snapType}: ${!row.countsAsWork ? "now added to working time" : "now taken off working time"}`);
      await refresh();
    } catch (e) { toast.error((e as Error).message); }
  };

  const handleDataEvent = async (event: DataChangeEvent) => {
    if (event.action === "add") { await addSnapType(toPayload(event.record)); toast.success("Snap type added"); }
    if (event.action === "update") {
      if (String(event.record.snapType).trim() !== String(event.id)) throw new Error("A snap type can't be renamed — add a new one and set this one Inactive.");
      await updateSnapType(String(event.id), toPayload(event.record)); toast.success("Snap type saved");
    }
    if (event.action === "delete") { const r = await deleteSnapType(String(event.id)); toast.success(r.message); }
    await refresh();
  };

  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Setup", "Snap Types"]} />
      <HrPayrollShell title="Snap Types" subtitle="The snaps an employee can take, and whether each counts as working time" icon={Coffee}>
        {isLoading ? <HrSkeleton /> : error ? <HrError text="Couldn't load the snap types." /> : (
          <>
            <p className="text-xs text-muted-foreground mb-3">
              <b>Working time</b> button: <b>Yes</b> — the snap's time is added to working time (e.g. a meeting at another office).
              <b> No</b> — it is taken off working time (e.g. lunch, tea). Changes apply to new snaps; past days keep the rule they were taken with.
            </p>
            <MasterPage
              title="Snap Types"
              canCreate={rights.canCreate}
              canEdit={rights.canEdit}
              canDelete={rights.canDelete}
              fields={fields}
              columns={columns}
              initialData={rows.map(mapRow)}
              onDataEvent={handleDataEvent}
              columnRenderers={{
                countsAsWork: (v, row) => (
                  <button type="button" disabled={!rights.canEdit} onClick={(e) => { e.stopPropagation(); flip(row); }}
                    title={rights.canEdit ? "Click to switch" : undefined}
                    className={`h-8 px-3 text-xs font-semibold border inline-flex items-center gap-1.5 disabled:cursor-default ${v ? "border-emerald-700 text-emerald-800 bg-emerald-500/10 dark:text-emerald-300" : "border-foreground/40 text-muted-foreground hover:bg-primary/10"}`}>
                    <span className={`w-2 h-2 rounded-full ${v ? "bg-emerald-600" : "bg-foreground/30"}`} />
                    {v ? "Yes — added to working time" : "No — not working time"}
                  </button>
                ),
                allowedMinutes: (v) => (v === "" || v == null ? <span className="text-muted-foreground">No limit</span> : `${v} min`),
                requiresNote: (v) => (v ? "Yes" : "—"),
                isActive: (v) => <SheetMark text={v ? "Active" : "Inactive"} tone={v ? "done" : "draft"} />,
              }}
              exportConfig={{ title: "Snap Types", filename: "snap-types", columns: exportColumns }}
            />
            <div className="mt-8"><GapReasons canCreate={rights.canCreate} canEdit={rights.canEdit} canDelete={rights.canDelete} /></div>
          </>
        )}
      </HrPayrollShell>
    </>
  );
};

/** Reasons an employee gives for a trip outside or a tracking gap. Work → working time; Snap (or a reason not on the list) → snap time. */
const GapReasons: React.FC<{ canCreate: boolean; canEdit: boolean; canDelete: boolean }> = ({ canCreate, canEdit, canDelete }) => {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["gap-reasons"], queryFn: getGapReasons, staleTime: 60_000 });
  const refresh = () => qc.invalidateQueries({ queryKey: ["gap-reasons"] });
  const toPayload = (r: Record<string, unknown>) => ({
    Reason: String(r.reason ?? "").trim(), Category: (r.isWork ? "Work" : "Snap") as "Work" | "Snap", IsActive: r.isActive !== false,
    SortOrder: r.sortOrder === "" || r.sortOrder == null ? null : Number(r.sortOrder),
  });
  const rows: RecordWithId[] = (Array.isArray(data) ? data : []).map((r: GapReasonRow) => ({
    _id: String(r.ReasonId), reason: r.Reason, isWork: r.Category === "Work", isActive: !!r.IsActive, sortOrder: r.SortOrder,
  }));
  const flip = async (row: RecordWithId) => {
    if (!canEdit) return;
    try { await updateGapReason(Number(row._id), { ...toPayload(row), Category: row.isWork ? "Snap" : "Work" }); toast.success(`${row.reason}: ${row.isWork ? "now snap time" : "now working time"}`); await refresh(); }
    catch (e) { toast.error((e as Error).message); }
  };
  const handle = async (event: DataChangeEvent) => {
    if (event.action === "add") { await addGapReason(toPayload(event.record)); toast.success("Reason added"); }
    if (event.action === "update") { await updateGapReason(Number(event.id), toPayload(event.record)); toast.success("Reason saved"); }
    if (event.action === "delete") { await deleteGapReason(Number(event.id)); toast.success("Reason deleted"); }
    await refresh();
  };
  if (isLoading) return <HrSkeleton />;
  if (error) return <HrError text="Couldn't load the reasons." />;
  return (
    <>
      <p className="text-xs text-muted-foreground mb-3">
        When an employee leaves the office or the phone stops sending location for over 30 minutes, the app asks why.
        A <b>Work</b> reason adds that time to working time; a <b>Snap</b> reason, a reason not on this list, or no answer takes it off.
        A gap caused by no network is never made a snap without a reason — HR decides it.
      </p>
      <MasterPage
        title="Away / Tracking Gap Reasons"
        canCreate={canCreate} canEdit={canEdit} canDelete={canDelete}
        fields={[
          { name: "reason", label: "Reason (shown to employees)", type: "text", required: true },
          { name: "isWork", label: "Counts as working time (On = Work · Off = Snap)", type: "toggle", defaultValue: false },
          { name: "sortOrder", label: "Order in the list", type: "number" },
          { name: "isActive", label: "Active (shown to employees)", type: "toggle", defaultValue: true },
        ]}
        columns={[{ key: "reason", label: "Reason" }, { key: "isWork", label: "Working Time?" }, { key: "isActive", label: "Status" }]}
        initialData={rows}
        onDataEvent={handle}
        columnRenderers={{
          isWork: (v, row) => (
            <button type="button" disabled={!canEdit} onClick={(e) => { e.stopPropagation(); flip(row); }} title={canEdit ? "Click to switch" : undefined}
              className={`h-8 px-3 text-xs font-semibold border inline-flex items-center gap-1.5 disabled:cursor-default ${v ? "border-emerald-700 text-emerald-800 bg-emerald-500/10 dark:text-emerald-300" : "border-foreground/40 text-muted-foreground hover:bg-primary/10"}`}>
              <span className={`w-2 h-2 rounded-full ${v ? "bg-emerald-600" : "bg-foreground/30"}`} />
              {v ? "Work — added to working time" : "Snap — not working time"}
            </button>
          ),
          isActive: (v) => <SheetMark text={v ? "Active" : "Inactive"} tone={v ? "done" : "draft"} />,
        }}
        exportConfig={{ title: "Away / Tracking Gap Reasons", filename: "gap-reasons", columns: [
          { header: "Reason", accessor: "reason" },
          { header: "Category", accessor: (r: Record<string, unknown>) => (r.isWork ? "Work" : "Snap") },
          { header: "Status", accessor: (r: Record<string, unknown>) => (r.isActive ? "Active" : "Inactive") },
        ] }}
      />
    </>
  );
};

export default SnapTypeMaster;
