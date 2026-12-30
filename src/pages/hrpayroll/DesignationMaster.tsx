import React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { UserSquare } from "iconsax-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HrError, HrSkeleton } from "@/components/hrpayroll/HrUi";
import {
  MasterPage,
  type DataChangeEvent,
  type RecordWithId,
  type FieldDef,
  type ColumnDef,
} from "@/components/MasterPage";
import type { ExportColumn } from "@/lib/export";
import { getDepartmentOptions } from "@/api/departmentMasterApi";
import {
  getDesignations,
  addDesignation,
  updateDesignation,
  deleteDesignation,
  type DesignationRow,
} from "@/api/designationMasterApi";

const mapRow = (r: DesignationRow): RecordWithId => ({
  _id: String(r.Id),
  designationName: r.DesignationName,
  designationCode: r.DesignationCode,
  departmentId: r.DepartmentId ? String(r.DepartmentId) : "",
  departmentName: r.DepartmentName || "-",
  isActive: Boolean(r.IsActive),
});

const columns: ColumnDef[] = [
  { key: "designationName", label: "Designation Name" },
  { key: "designationCode", label: "DG Code" },
  { key: "departmentName", label: "Department", sortable: false },
  { key: "isActive", label: "Status" },
];

const exportColumns: ExportColumn[] = [
  { header: "Designation Name", accessor: "designationName" },
  { header: "DG Code", accessor: "designationCode" },
  { header: "Department", accessor: "departmentName" },
  { header: "Status", accessor: "isActive" },
];

const DesignationMaster: React.FC = () => {
  const rights = usePageRights("designation-master");
  const queryClient = useQueryClient();

  const { data, isLoading, error } = useQuery({
    queryKey: ["designation-master"],
    queryFn: getDesignations,
    staleTime: 60 * 1000,
  });

  const rows: DesignationRow[] = Array.isArray(data) ? data : [];
  const mappedData: RecordWithId[] = rows.map(mapRow);

  // Self-fetching rather than reading from a separate useQuery here --
  // MasterPage calls asyncOptions() exactly once on mount, so relying on an
  // outer query's `data` risks a race where that query hasn't resolved yet
  // and an empty options list gets cached for the rest of the page's life.
  const fields: FieldDef[] = [
    { name: "designationName", label: "Designation Name", type: "text", nameCase: "title", required: true },
    { name: "designationCode", label: "DG Code", type: "text", required: true, uppercase: true },
    {
      name: "departmentId",
      label: "Department",
      type: "select",
      asyncOptions: async () => {
        const list = await getDepartmentOptions();
        return (Array.isArray(list) ? list : []).map((d) => ({
          value: String(d.Id),
          label: d.DepartmentName,
        }));
      },
    },
    { name: "isActive", label: "Status", type: "toggle", defaultValue: true },
  ];

  const toPayload = (r: Record<string, any>) => ({
    DesignationName: r.designationName?.trim() || "",
    DesignationCode: r.designationCode?.trim() || "",
    DepartmentId: r.departmentId ? Number(r.departmentId) : null,
    IsActive: r.isActive !== false,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["designation-master"] });

  const handleDataEvent = async (event: DataChangeEvent) => {
    try {
      if (event.action === "add") {
        await addDesignation(toPayload(event.record));
        toast.success("Designation added");
      }
      if (event.action === "update") {
        await updateDesignation(Number(event.id), toPayload(event.record));
        toast.success("Designation updated");
      }
      if (event.action === "delete") {
        const res = await deleteDesignation(Number(event.id));
        toast.success(res?.message || "Designation deleted!");
      }
      await refresh();
    } catch (err: any) {
      toast.error(err.message || "Operation failed");
    }
  };


  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Setup", "Designations"]} />
      <HrPayrollShell title="Designations" subtitle="Designations, DG codes & department mapping" icon={UserSquare}>
        {isLoading ? (
          <HrSkeleton />
        ) : error ? (
          <HrError text="Couldn't load the designations." />
        ) : (
        <MasterPage
          title="Designation"
          canCreate={rights.canCreate}
          canEdit={rights.canEdit}
          canDelete={rights.canDelete}
          fields={fields}
          columns={columns}
          initialData={mappedData}
          onDataEvent={handleDataEvent}
          exportConfig={{
            title: "Designation Master",
            filename: "designation-master",
            columns: exportColumns,
          }}
          viewConfig={{
            title: "Designation Details",
            fields: [
              { key: "designationName", label: "Designation Name" },
              { key: "designationCode", label: "DG Code" },
              { key: "departmentName", label: "Department" },
              { key: "isActive", label: "Status" },
            ],
          }}
        />
        )}
      </HrPayrollShell>
    </>
  );
};

export default DesignationMaster;
