import { SheetMark } from "@/components/sheet/Sheet";
import { Pencil, Trash2, Eye, ShieldAlert } from "lucide-react";
import type { ColumnDef } from "@/components/ui/DataTable";
import { ACT, ACT_DEL, TAG } from "./constants";
import { ProjectAvatar } from "./components/ProjectAvatar";

// ── Table columns ─────────────────────────────────────────────────────────────
export function buildProjectColumns(
  openView: (row: any) => void,
  openEdit: (row: any) => void,
  setDeleteConfirm: (id: number) => void,
  rights: { canEdit: boolean; canDelete: boolean },
  isSuperAdmin: boolean,
  setCascadeTarget: (row: { Id: number; Name: string }) => void,
): ColumnDef<any, unknown>[] {
  return [
    {
      accessorKey: "Code",
      header: "Code",
      cell: ({ getValue }) => (
        <span className="font-heading text-xs font-semibold tabular-nums text-foreground">
          {getValue() as string}
        </span>
      ),
    },
    {
      accessorKey: "Name",
      header: "Project Name",
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <ProjectAvatar
            imageUrl={row.original.ProjectImage}
            name={row.original.Name || "?"}
          />
          <span className="font-semibold text-foreground max-w-[160px] truncate">
            {row.original.Name}
          </span>
        </div>
      ),
    },
    {
      id: "belongs_to_combined",
      header: "Enterprise / Company",
      cell: ({ row }) => {
        const enterprise = row.original.EnterpriseName || "";
        const company = row.original.CompanyName || "";
        const display =
          [enterprise, company].filter(Boolean).join(" / ") || "—";
        return (
          <span className="text-xs text-muted-foreground max-w-[160px] truncate block">
            {display}
          </span>
        );
      },
    },
    {
      id: "project_type",
      header: "Project Type",
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {row.original.ProjectTypeName || "—"}
        </span>
      ),
    },
    {
      accessorKey: "Type",
      header: "Type",
      cell: ({ getValue }) => (
        <span className="text-xs text-muted-foreground">
          {getValue() as string}
        </span>
      ),
    },
    {
      accessorKey: "Status",
      header: "Status",
      cell: ({ getValue }) => {
        const v = getValue() as string;
        return (
          v ? <SheetMark text={v} tone={v === "Completed" || v === "Active" ? "done" : v === "Cancelled" ? "none" : "waiting"} /> : <span className="text-muted-foreground">—</span>
        );
      },
    },
    {
      accessorKey: "JvEnabled",
      header: "JV",
      cell: ({ getValue }) =>
        getValue() ? (
          <span className={TAG}>JV</span>
        ) : (
          <span className="text-muted-foreground/40 text-xs">—</span>
        ),
    },
    {
      accessorKey: "IsActive",
      header: "Active",
      cell: ({ getValue }) => {
        const active = getValue() as boolean;
        return (
          <span
            className={`w-2.5 h-2.5 inline-block border border-foreground ${active ? "bg-foreground" : ""}`}
            title={active ? "Active" : "Inactive"}
          />
        );
      },
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-1">
          <button data-row-view
            onClick={() => openView(row.original)}
            className={ACT} aria-label="View details"
            title="View details"
          >
            <Eye size={13} />
          </button>
          {rights.canEdit && (
            <button
              onClick={() => openEdit(row.original)}
              className={ACT} aria-label="Edit"
              title="Edit"
            >
              <Pencil size={13} />
            </button>
          )}
          {rights.canDelete && (
            <button
              onClick={() => setDeleteConfirm(row.original.Id)}
              className={ACT_DEL} aria-label="Delete"
              title="Delete"
            >
              <Trash2 size={13} />
            </button>
          )}
          {isSuperAdmin && (
            <button
              onClick={() =>
                setCascadeTarget({ Id: row.original.Id, Name: row.original.Name })
              }
              className={ACT_DEL} aria-label="Delete project and all its transactions"
              title="Super Admin: delete project and ALL its transactions"
            >
              <ShieldAlert size={13} />
            </button>
          )}
        </div>
      ),
    },
  ];
}
