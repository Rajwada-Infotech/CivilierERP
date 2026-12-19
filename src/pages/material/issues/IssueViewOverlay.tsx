import { createPortal } from "react-dom";
import { X, Edit3, Printer } from "lucide-react";
import { SheetMark, statusTone } from "@/components/sheet/Sheet";
import { RULE, LBL, HEAD, KEY_LINE, KEY_INK, ACT } from "./config";
import { printMasterPreview } from "@/utils/masterPreviewPrint";
import type { IssuesState } from "./useIssues";

// One issue opened: details, items, print, edit / delete.
export function IssueViewOverlay({ m }: { m: IssuesState }) {
  const { rights, viewingRecord, setViewingRecord, isEditableStatus, handleEdit } = m;
  if (!viewingRecord) return null;
  const items: any[] = viewingRecord.items || [];
  const close = () => setViewingRecord(null);
  const fields = [
    { label: "Doc No", value: viewingRecord.DocNo || viewingRecord.IssueNo, mono: true },
    { label: "Date", value: viewingRecord.Date ? new Date(viewingRecord.Date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—" },
    { label: "Company", value: viewingRecord.CompanyName },
    { label: "Project", value: viewingRecord.ProjectName },
    { label: "Financial Year", value: viewingRecord.FinYearName },
    { label: "Created By", value: viewingRecord.CreatedByName || "—" },
    { label: "Source Godown", value: viewingRecord.GodownName ? `${viewingRecord.GodownName}${viewingRecord.GodownCode ? ` (${viewingRecord.GodownCode})` : ""}` : "—" },
    ...(viewingRecord.BlockName ? [{ label: "Block", value: viewingRecord.BlockName }] : []),
    ...(viewingRecord.FloorNo != null
      ? [{ label: "Floor", value: viewingRecord.FloorNo === 0 ? "Ground Floor" : `Floor ${viewingRecord.FloorNo}` }]
      : []),
    ...(viewingRecord.IssuedTo ? [{ label: "Issued To", value: viewingRecord.IssuedTo }] : []),
    ...(viewingRecord.CostCenter ? [{ label: "Cost Center", value: viewingRecord.CostCenter }] : []),
    ...(viewingRecord.SourceWODocNo ? [{ label: "Work Order", value: viewingRecord.SourceWODocNo }] : []),
  ];

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-stretch sm:items-center justify-center bg-black/60 p-0 sm:p-4"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div className="sheet-frame bg-card w-full max-w-4xl h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[92vh] overflow-y-auto" style={{ margin: 0 }} role="dialog" aria-modal="true">

        {/* Header */}
        <div className="sticky top-0 bg-card z-10" style={{ borderBottom: RULE }}>
          <div className="flex items-start justify-between px-4 sm:px-6 py-4 gap-2">
            <div className="min-w-0">
              <p className={LBL}>Material issue</p>
              <div className="flex flex-wrap items-center gap-2 mt-1">
                <h2 className="font-heading font-bold text-base sm:text-lg tracking-tight truncate max-w-[180px] sm:max-w-none">
                  {viewingRecord.DocNo || viewingRecord.IssueNo || `#${viewingRecord.IssueId}`}
                </h2>
                <SheetMark text={viewingRecord.Status || "Draft"} tone={statusTone(viewingRecord.Status || "Draft")} />
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={() => {
                  const rec = viewingRecord;
                  const itms: any[] = rec.items || [];
                  printMasterPreview({
                    title: rec.DocNo || rec.IssueNo || `#${rec.IssueId}`,
                    subtitle: "Material Issue",
                    code: rec.DocNo,
                    status: rec.Status,
                    sections: [
                      {
                        title: "Issue Details",
                        fields: [
                          { label: "Doc No", value: rec.DocNo || rec.IssueNo },
                          { label: "Date", value: rec.Date ? new Date(rec.Date).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—" },
                          { label: "Company", value: rec.CompanyName },
                          { label: "Project", value: rec.ProjectName },
                          { label: "Financial Year", value: rec.FinYearName },
                          { label: "Created By", value: rec.CreatedByName },
                          { label: "Source Godown", value: rec.GodownName },
                          { label: "Block", value: rec.BlockName },
                          { label: "Floor", value: rec.FloorNo === 0 ? "Ground Floor" : rec.FloorNo != null ? `Floor ${rec.FloorNo}` : null },
                          { label: "Issued To", value: rec.IssuedTo },
                          { label: "Cost Center", value: rec.CostCenter },
                          { label: "Reason", value: rec.Reason },
                          { label: "Remarks", value: rec.Remarks },
                        ],
                      },
                      {
                        title: `Issued Items (${itms.length})`,
                        fields: itms.map((it, i) => ({
                          label: `${i + 1}. ${it.ItemName || it.ItemId}`,
                          value: `${Number(it.Quantity).toFixed(2)} ${it.UOMName || it.UOMCode || ""}${it.Remarks ? ` — ${it.Remarks}` : ""}`,
                        })),
                      },
                    ],
                  });
                }}
                className={`${KEY_LINE} h-8 px-2 sm:px-3`}
              >
                <Printer size={13} /><span className="hidden sm:inline">Print</span>
              </button>
              {rights.canEditStatus(viewingRecord.Status) && isEditableStatus(viewingRecord.Status) && (
                <button
                  onClick={() => { close(); handleEdit(viewingRecord); }}
                  className={`${KEY_INK} h-8 px-2 sm:px-3`}
                >
                  <Edit3 size={13} /><span className="hidden sm:inline">Edit</span>
                </button>
              )}
              <button onClick={close} className={`${ACT} hover:text-foreground hover:border-foreground`} aria-label="Close">
                <X size={15} />
              </button>
            </div>
          </div>
        </div>

        <div className="p-5 space-y-5">

          {/* Detail fields */}
          <div>
            <p className={`${HEAD} mb-3`}>Issue details</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {fields.map(({ label, value, mono }: any) => (
                <div key={label} className="px-3 py-2.5 bg-card border border-foreground/30">
                  <p className="text-[0.5625rem] uppercase tracking-[0.12em] text-muted-foreground mb-0.5">{label}</p>
                  <p className={`text-xs font-semibold truncate ${mono ? "font-heading text-foreground" : "text-foreground"}`}>{value || "—"}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Reason & Remarks */}
          {(viewingRecord.Reason || viewingRecord.Remarks) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {viewingRecord.Reason && (
                <div className="px-3 py-2.5 bg-card border border-foreground/30">
                  <p className="text-[0.5625rem] uppercase tracking-[0.12em] text-muted-foreground mb-1">Reason for Issue</p>
                  <p className="text-xs text-foreground leading-relaxed">{viewingRecord.Reason}</p>
                </div>
              )}
              {viewingRecord.Remarks && (
                <div className="px-3 py-2.5 bg-card border border-foreground/30">
                  <p className="text-[0.5625rem] uppercase tracking-[0.12em] text-muted-foreground mb-1">Remarks</p>
                  <p className="text-xs text-foreground leading-relaxed">{viewingRecord.Remarks}</p>
                </div>
              )}
            </div>
          )}

          {/* Items */}
          <div>
            <p className={`${HEAD} mb-3`}>
              Issued items <span className="ml-1 font-normal tabular-nums text-muted-foreground">{items.length}</span>
            </p>
            <div className="overflow-x-auto" style={{ border: RULE }}>
              <table className="w-full text-xs" style={{ tableLayout: "auto" }}>
                <thead className="bg-card" style={{ borderBottom: RULE }}>
                  <tr>
                    <th className="px-4 py-2.5 text-left text-[0.5625rem] font-heading font-semibold uppercase tracking-[0.12em] text-muted-foreground">Item</th>
                    <th className="px-4 py-2.5 text-left text-[0.5625rem] font-heading font-semibold uppercase tracking-[0.12em] text-muted-foreground hidden sm:table-cell">UOM</th>
                    <th className="px-4 py-2.5 text-right text-[0.5625rem] font-heading font-semibold uppercase tracking-[0.12em] text-muted-foreground">Qty</th>
                    <th className="px-4 py-2.5 text-right text-[0.5625rem] font-heading font-semibold uppercase tracking-[0.12em] text-muted-foreground hidden sm:table-cell">Balance After</th>
                    <th className="px-4 py-2.5 text-left text-[0.5625rem] font-heading font-semibold uppercase tracking-[0.12em] text-muted-foreground hidden sm:table-cell">Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-foreground/10">
                  {items.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">No items found</td></tr>
                  ) : items.map((it, i) => (
                    <tr key={i} className="hover:bg-primary/5 transition-colors">
                      <td className="px-4 py-3 font-medium">
                        {it.ItemName || it.ItemId}
                        {it.ItemGroup && <span className="text-muted-foreground ml-1">· {it.ItemGroup}</span>}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground hidden sm:table-cell">{it.UOMName || it.UOMCode || "—"}</td>
                      <td className="px-4 py-3 text-right font-heading font-semibold">{Number(it.Quantity).toFixed(2)}</td>
                      <td className={`px-4 py-3 text-right font-heading font-semibold hidden sm:table-cell ${Number(it.CurrentBalance) < 0 ? "text-destructive" : "text-foreground"}`}>
                        {Number(it.CurrentBalance).toFixed(2)} {it.UOMSymbol}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground hidden sm:table-cell">{it.Remarks || "—"}</td>
                    </tr>
                  ))}
                </tbody>
                {items.length > 0 && (
                  <tfoot className="bg-card" style={{ borderTop: RULE }}>
                    <tr>
                      <td className="px-4 py-2.5 font-semibold text-muted-foreground">Total</td>
                      <td className="hidden sm:table-cell" />
                      <td className="px-4 py-2.5 text-right font-heading font-bold text-foreground">
                        {items.reduce((s, it) => s + Number(it.Quantity), 0).toFixed(2)}
                      </td>
                      <td className="hidden sm:table-cell" />
                      <td className="hidden sm:table-cell" />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>

        </div>
      </div>
    </div>,
    document.body
  );
}
