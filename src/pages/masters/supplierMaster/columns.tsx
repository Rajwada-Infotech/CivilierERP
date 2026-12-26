import { Pencil, Trash2, Eye, Printer, Check, X } from "lucide-react";
import type { ColumnDef } from "@/components/ui/DataTable";
import { LinkedTagsCell } from "@/components/ui/LinkedTagsCell";
import { SheetMark } from "@/components/sheet/Sheet";
import { panDisplay } from "@/lib/panDisplay";
import { LBL, ACT, vendorTypeFromCategory } from "./constants";
import type { Supplier } from "./types";

// ─── Column builder ────────────────────────────────────────────────────────────
const WA_SVG = (
  <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
  </svg>
);


export function buildSupplierColumns(
  _editingId: number | null,
  deleteConfirm: number | null,
  setDeleteConfirm: (id: number | null) => void,
  startEdit: (s: Supplier) => void,
  deleteMut: { mutate: (id: number) => void },
  onView: (s: Supplier) => void,
  onPrint: (s: Supplier) => void,
  onWhatsApp: (s: Supplier) => void,
  canEdit: boolean,
  canDelete: boolean,
  canPrint: boolean,
): ColumnDef<Supplier, unknown>[] {
  return [
    {
      accessorKey: "LHeadName",
      header: "Vendor Name",
      cell: ({ getValue, row }) => {
        const type = vendorTypeFromCategory(row.original.supplierCategory || "");
        return (
          <div className="min-w-0">
            <p className="font-medium text-foreground">{getValue() as string}</p>
            {type && <p className={`${LBL} mt-1`}>{type}{type === "Supplier" && row.original.supplierCategory !== "Supplier" ? ` · ${row.original.supplierCategory}` : ""}</p>}
          </div>
        );
      },
    },
    {
      accessorKey: "LHeadContactPerson",
      header: "Contact Person",
      cell: ({ getValue }) => <span className="text-sm text-muted-foreground">{(getValue() as string) || "—"}</span>,
    },
    {
      accessorKey: "LHeadPhone",
      header: "Phone",
      cell: ({ getValue }) => <span className="font-heading text-xs tabular-nums text-foreground">{(getValue() as string) || "—"}</span>,
    },
    {
      accessorKey: "LGST",
      header: "GSTIN / GST Type",
      cell: ({ getValue, row }) => {
        const gst = getValue() as string | null;
        const gstType = (row.original as any).LGSTType as string | null;
        const label = gstType === "Registered" ? "Registered" : gstType === "Unregistered" ? "Unregistered" : "Not stated";
        return (
          <div className="flex flex-col gap-1">
            <span className="font-heading text-[0.6875rem] font-semibold tabular-nums text-foreground">{gst || "—"}</span>
            <span className={LBL}>{label}</span>
          </div>
        );
      },
    },
    {
      accessorKey: "LHeadStatus",
      header: "Status",
      cell: ({ getValue }) => {
        const active = getValue() as boolean;
        return <SheetMark text={active ? "Active" : "Inactive"} tone={active ? "done" : "none"} />;
      },
    },
    {
      accessorKey: "IsTdsApplicable",
      header: "TDS",
      cell: ({ getValue }) =>
        (getValue() as boolean) ? <SheetMark text="TDS" tone="waiting" /> : <span className="text-xs text-muted-foreground/50">—</span>,
    },
    {
      id: "suppliedItems",
      header: "Supplied Items",
      size: 195,
      enableSorting: false,
      cell: ({ row }) => {
        const items = row.original.SuppliedItems ?? [];
        return (
          <LinkedTagsCell
            noun="item"
            items={items.map((item) => ({
              id: item.ItemId,
              label: item.ItemName,
              hint: [item.ItemCode, item.UOM].filter(Boolean).join(" · ") || null,
            }))}
          />
        );
      },
    },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      meta: { align: "right", className: "text-right" },
      cell: ({ row }) => {
        const id = row.original.LHeadId;
        if (deleteConfirm === id) {
          return (
            <div className="flex items-center gap-1 justify-start">
              <button
                onClick={() => deleteMut.mutate(id)}
                className="h-7 px-2 flex items-center gap-1 border border-destructive bg-destructive text-destructive-foreground font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em]"
                title="Confirm delete"
              >
                <Check size={12} /> Delete
              </button>
              <button onClick={() => setDeleteConfirm(null)} className={ACT} title="Keep" aria-label="Keep">
                <X size={13} />
              </button>
            </div>
          );
        }
        const hasPhone = !!(row.original.LHeadPhone?.replace(/\D/g, ""));
        return (
          <div className="flex items-center justify-start gap-1 w-full min-w-[150px]">
            <button data-row-view onClick={() => onView(row.original)} className={ACT} title="View details" aria-label="View details">
              <Eye size={13} />
            </button>
            {canPrint && (
              <button onClick={() => onPrint(row.original)} className={ACT} title="Print" aria-label="Print">
                <Printer size={13} />
              </button>
            )}
            <button
              onClick={() => onWhatsApp(row.original)}
              disabled={!hasPhone}
              className={hasPhone ? ACT : "w-7 h-7 flex items-center justify-center text-muted-foreground/30 cursor-not-allowed"}
              title={hasPhone ? "Send portal link via WhatsApp" : "Add phone number to enable WhatsApp"}
            >
              {WA_SVG}
            </button>
            {canEdit && (
              <button onClick={() => startEdit(row.original)} className={ACT} title="Edit" aria-label="Edit">
                <Pencil size={13} />
              </button>
            )}
            {canDelete && (
              <button
                onClick={() => setDeleteConfirm(id)}
                className="w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-destructive hover:border-destructive transition-colors"
                title="Delete"
                aria-label="Delete"
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>
        );
      },
    },
  ];
}
