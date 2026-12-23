import { Pencil, Printer, X } from "lucide-react";
import { SheetMark } from "@/components/sheet/Sheet";
import { BodyPortal } from "@/components/ui/body-portal";
import { LinkedTagsPanel } from "@/components/ui/LinkedTagsCell";
import { panDisplay } from "@/lib/panDisplay";
import { KEY, LBL, RULE, vendorTypeFromCategory } from "../constants";
import type { AccountGroup, Supplier } from "../types";

interface Props {
  viewRecord: Supplier;
  accountGroups: AccountGroup[];
  canPrint: boolean;
  canEdit: boolean;
  onClose: () => void;
  onPrint: (s: Supplier) => void;
  onEdit: (s: Supplier) => void;
}

/** A vendor's particulars in a side drawer, with Print and Edit. */
export function SupplierViewDrawer({ viewRecord, accountGroups, canPrint, canEdit, onClose, onPrint, onEdit }: Props) {
  return (
    <BodyPortal><div className="fixed inset-0 z-[70] flex justify-end">
      <div
        className="absolute inset-0 bg-black/30 backdrop-blur-sm"
        onClick={() => onClose()}
      />
      <div
        className="sheet-frame relative w-full max-w-sm bg-card flex flex-col animate-in slide-in-from-right duration-200"
        style={{ margin: 0, borderLeft: RULE }}
      >
        <div className="flex items-end justify-between gap-3 px-5 py-4" style={{ borderBottom: RULE }}>
          <div className="min-w-0">
            <p className={LBL}>{vendorTypeFromCategory(viewRecord.supplierCategory || "") || "Vendor"}</p>
            <h3 className="font-heading text-lg font-bold tracking-tight text-foreground mt-1 break-words">{viewRecord.LHeadName}</h3>
          </div>
          <button onClick={() => onClose()} className="p-1.5 text-muted-foreground hover:text-foreground transition-colors" aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {[
            {
              label: "Contact Person",
              value: viewRecord.LHeadContactPerson || "—",
            },
            {
              label: "Phone",
              value: viewRecord.LHeadPhone || "—",
              mono: true,
            },
            { label: "Email", value: viewRecord.LHeadEmail || "—" },
            {
              label: "GSTIN (GST Identification Number)",
              value: viewRecord.LGST || "—",
              mono: true,
            },
            {
              label: "PAN (Permanent Account Number)",
              value: panDisplay(viewRecord.LHeadPan) || "—",
              mono: true,
            },
            { label: "GST Type", value: viewRecord.LGSTType || "—" },
            { label: "GST State", value: viewRecord.LGSTState || "—" },
            {
              label: "Supplier Category",
              value: viewRecord.supplierCategory || "—",
            },
            {
              label: "Group Name",
              value:
                viewRecord.LBelongsTo != null
                  ? (accountGroups.find(
                      (g) => g._id === String(viewRecord.LBelongsTo),
                    )?.name ?? "—")
                  : "—",
            },
            { label: "Address", value: viewRecord.LHeadAddress || "—" },
            { label: "Bank Account Number", value: viewRecord.bankAccountNo || "—", mono: true },
            { label: "Bank Name", value: viewRecord.bankName || "—" },
            { label: "Bank Branch Location", value: viewRecord.bankBranchCode || "—", mono: true },
            { label: "IFSC Code", value: viewRecord.bankIfscCode || "—", mono: true },
          ].map(({ label, value, mono }) => (
            <div key={label}>
              <p className={`${LBL} mb-1`}>{label}</p>
              <p className={`text-sm text-foreground break-words ${mono ? "font-heading tabular-nums font-semibold" : ""}`}>
                {value}
              </p>
            </div>
          ))}
          <div>
            <p className={`${LBL} mb-1.5`}>
              Supplied Items
              {viewRecord.SuppliedItems && viewRecord.SuppliedItems.length > 0
                ? ` (${viewRecord.SuppliedItems.length})`
                : ""}
            </p>
            <LinkedTagsPanel
              key={viewRecord.LHeadId}
              noun="item"
              items={(viewRecord.SuppliedItems ?? []).map((item) => ({
                id: item.ItemId,
                label: item.ItemName,
                hint: [item.ItemCode, item.UOM].filter(Boolean).join(" · ") || null,
              }))}
            />
          </div>
          <div>
            <p className={`${LBL} mb-1.5`}>Status</p>
            <SheetMark text={viewRecord.LHeadStatus ? "Active" : "Inactive"} tone={viewRecord.LHeadStatus ? "done" : "none"} />
          </div>
        </div>
        <div className="px-5 py-3 flex justify-end gap-2 flex-wrap" style={{ borderTop: RULE }}>
          {canPrint && (
            <button onClick={() => onPrint(viewRecord)} className={`${KEY} h-9 px-3 border border-foreground text-foreground hover:bg-primary/10`}>
              <Printer size={12} /> Print
            </button>
          )}
          <button onClick={() => onClose()} className={`${KEY} h-9 px-4 border border-foreground text-foreground hover:bg-primary/10`}>
            Close
          </button>
          {canEdit && (
            <button
              onClick={() => {
                onEdit(viewRecord);
              }}
              className={`${KEY} h-9 px-4 bg-foreground text-card border border-foreground`}
            >
              <Pencil size={12} /> Edit
            </button>
          )}
        </div>
      </div>
    </div></BodyPortal>
  );
}
