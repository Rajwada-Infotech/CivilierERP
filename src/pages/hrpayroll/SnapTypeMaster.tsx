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
import { addSnapType, deleteSnapType, getSnapTypes, updateSnapType, type SnapTypePayload, type SnapTypeRow } from "@/api/snapTypeMasterApi";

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
          </>
        )}
      </HrPayrollShell>
    </>
  );
};

export default SnapTypeMaster;
