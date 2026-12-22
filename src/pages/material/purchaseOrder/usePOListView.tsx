// Purchase Order list: search filter, bulk approval trails, grouping by project and the table columns with their row
// actions. Moved out of usePurchaseOrder as it was.
import { useMemo } from "react";
import { ApprovalActions } from "@/components/ApprovalActions";
import { type ColumnDef } from "@/components/ui/DataTable";
import { getPurchaseOrderById } from "@/api/purchaseOrdersApi";
import { ApprovalStatusChain } from "@/components/ApprovalStatusChain";
import { useApprovalTrailsBulk } from "@/hooks/useApprovalTrailsBulk";
import { Trash2, Eye, FileDown, FilePenLine, Pencil } from "lucide-react";
import { fmt, fmtDate, StatusChip } from "./config";
import type React from "react";
import type { usePageRights } from "@/hooks/usePageRights";
import type { POListItem } from "./config";

export interface POListViewInput {
  listData: POListItem[];
  searchQuery: string;
  rights: ReturnType<typeof usePageRights>;
  goToEdit: (item: POListItem) => unknown;
  goToAmend: (item: POListItem) => unknown;
  handleDelete: (id: string) => unknown;
  handleApprovalSuccess: (recordId?: string, action?: "submit" | "approve" | "reject") => unknown;
  handleGeneratePdf: (po: any) => unknown;
  setViewingPO: React.Dispatch<React.SetStateAction<any | null>>;
  setViewingTab: React.Dispatch<React.SetStateAction<"details" | "supplier">>;
}

export function usePOListView({ listData, searchQuery, rights, goToEdit, goToAmend, handleDelete, handleApprovalSuccess, handleGeneratePdf, setViewingPO, setViewingTab }: POListViewInput) {
  const filteredList = useMemo(() => {
    if (!searchQuery.trim()) return listData;
    const q = searchQuery.toLowerCase();
    return listData.filter(
      (r) =>
        r.poNumber.toLowerCase().includes(q) ||
        r.supplierName.toLowerCase().includes(q) ||
        r.companyName.toLowerCase().includes(q) ||
        r.projectName.toLowerCase().includes(q),
    );
  }, [listData, searchQuery]);

  // One request for every visible row's approval trail instead of one per
  // row — see useApprovalTrailsBulk's own comment.
  const { trails: poApprovalTrails, isLoading: poApprovalTrailsLoading } = useApprovalTrailsBulk(
    "PurchaseOrders",
    filteredList.map((r: any) => r._id),
  );

  // Grouped by Project, same collapsible pattern Material Request's own
  // list uses — groups.set() on first appearance preserves the order rows
  // arrive in, and the list is already newest-first (server sort), so a
  // project's group lands wherever its most recently created PO would.
  const groupedByProject = useMemo(() => {
    const groups = new Map<string, { key: string; projectName: string | null; rows: any[] }>();
    for (const r of filteredList) {
      const key = r.projectName || "no-project";
      if (!groups.has(key)) {
        groups.set(key, { key, projectName: r.projectName || null, rows: [] });
      }
      groups.get(key)!.rows.push(r);
    }
    return Array.from(groups.values());
  }, [filteredList]);

  // Extracted from the DataTable JSX below so it can be rendered once per
  // project group instead of duplicated — not memoized since it was
  // recomputed every render as an inline literal before this too.
  const poColumns = [
    {
      id: "poNumber",
      accessorFn: (row: any) => row.poNumber || row.docNo,
      header: "PO No",
      size: 130,
      cell: ({ row }: any) => {
        const item = row.original;
        return (
          <div className="flex items-center gap-1.5">
            <span className="font-heading text-xs font-semibold text-foreground">
              {item.poNumber || item.docNo || "—"}
            </span>
            {item.poType === "WO_PO" && (
              <span className="inline-flex items-center px-1.5 py-0.5 text-[0.625rem] font-bold bg-card text-foreground border border-foreground/40">
                WO-PO
              </span>
            )}
            {item.poType === "Direct" && (
              <span className="inline-flex items-center px-1.5 py-0.5 text-[0.625rem] font-bold bg-card text-foreground border border-foreground/40">
                Direct
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: "poDate",
      accessorKey: "poDate",
      header: "Date",
      size: 90,
      meta: { className: "hidden sm:table-cell" },
      cell: ({ getValue }: any) => (
        <span className="text-sm text-muted-foreground">{fmtDate(getValue() as string)}</span>
      ),
    },
    {
      id: "supplierName",
      accessorKey: "supplierName",
      header: "Supplier",
      size: 130,
      meta: { className: "hidden sm:table-cell" },
      cell: ({ getValue }: any) => (
        <span className="text-sm font-medium">{String(getValue() || "—")}</span>
      ),
    },
    {
      id: "companyName",
      accessorKey: "companyName",
      header: "Company",
      size: 120,
      meta: { className: "hidden md:table-cell" },
      cell: ({ getValue }: any) => (
        <span className="text-sm text-muted-foreground">{String(getValue() || "—")}</span>
      ),
    },
    {
      id: "projectName",
      accessorKey: "projectName",
      header: "Project / Site",
      size: 130,
      meta: { className: "hidden lg:table-cell" },
      cell: ({ getValue }: any) => (
        <span className="text-sm text-muted-foreground">{String(getValue() || "—")}</span>
      ),
    },
    {
      id: "effectiveMRDocNo",
      accessorKey: "effectiveMRDocNo",
      header: "MR Ref",
      size: 100,
      meta: { className: "hidden lg:table-cell" },
      cell: ({ getValue }: any) => {
        const v = getValue() as string | null;
        return v ? (
          <span className="inline-flex items-center px-1.5 py-0.5 text-[0.625rem] font-heading font-semibold bg-card text-foreground border border-foreground/40">
            {v}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        );
      },
    },
    {
      id: "totalAmount",
      accessorKey: "totalAmount",
      header: "Amount",
      size: 100,
      meta: { className: "hidden sm:table-cell" },
      cell: ({ getValue }: any) => (
        <span className="text-sm font-semibold">{fmt(getValue() as number)}</span>
      ),
    },
    {
      id: "status",
      accessorKey: "status",
      header: "Status",
      size: 140,
      meta: { className: "hidden sm:table-cell" },
      cell: ({ row }: any) => (
        <div className="flex flex-col items-start gap-1">
          <ApprovalStatusChain
            table="PurchaseOrders"
            recordId={row.original._id}
            fallback={<StatusChip status={row.original.status} />}
            preloaded={poApprovalTrails.get(String(row.original._id)) ?? null}
            preloadedLoading={poApprovalTrailsLoading}
          />
        </div>
      ),
    },
    {
      id: "actions",
      header: "Actions",
      size: 120,
      cell: ({ row }: any) => {
        const item = row.original;
        return (
          <div className="flex items-center justify-end gap-1">
            <ApprovalActions
              status={item.status}
              recordId={item._id}
              endpoint="/api/purchase-orders"
              submitOnly
              onSuccess={(action) => handleApprovalSuccess(item._id, action)}
            />
            <button data-row-view
              onClick={async () => {
                setViewingTab("details");
                try {
                  const full = await getPurchaseOrderById(item._id);
                  setViewingPO(full);
                } catch {
                  setViewingPO(item);
                }
              }}
              className="p-1 text-foreground hover:bg-primary/5 transition-colors"
              title="View details"
            >
              <Eye size={15} />
            </button>
            <button
              onClick={() => handleGeneratePdf(item)}
              className="p-1 text-foreground hover:bg-primary/5 transition-colors"
              title="Generate PDF"
            >
              <FileDown size={15} />
            </button>
            {["Draft", "Pending", "Rejected", "Approved"].includes(item.status || "Draft") && rights.canEditStatus(item.status) && (
              <button
                onClick={() => void goToEdit(item)}
                className="p-1 text-foreground hover:bg-primary/5 transition-colors"
                title={item.status === "Approved" ? "Edit (goes back for approval)" : "Edit this order"}
                aria-label="Edit this order"
              >
                <Pencil size={15} />
              </button>
            )}
            {rights.canEdit && item.status === "Approved" && (
              <button
                onClick={() => void goToAmend(item)}
                className="p-1 text-foreground hover:bg-primary/5 transition-colors"
                title="Amend this order — any change, with a reason; its GRNs follow once approved"
                aria-label="Amend this order"
              >
                <FilePenLine size={15} />
              </button>
            )}
            {rights.canDelete && (
              <button
                onClick={() => handleDelete(item._id)}
                className="p-1 text-destructive hover:bg-destructive/10 transition-colors"
                title="Delete this order"
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        );
      },
    },
  ] as ColumnDef<any, unknown>[];

  return { filteredList, poApprovalTrails, poApprovalTrailsLoading, groupedByProject, poColumns };
}
