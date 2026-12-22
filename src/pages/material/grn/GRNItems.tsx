import React from "react";
import { Package, AlertCircle, Lock, FlaskConical } from "lucide-react";
import { type UOM } from "@/api/grnApi";
import { fmt, fmtQty, inp, SectionCard, SectionTitle } from "./config";
import type { GRNState } from "./useGRN";
import { LabTestDocs } from "./LabTestDocs";

// The PO lines: ordered, already received, received now, quality and brand.
export function GRNItems({ m }: { m: GRNState }) {
  const { formData, errors, grnTotalWithGST, updateItemField, updateItemLabTest, updateReceivedQty, labUploadingIndex, addLabDocs, removeLabDoc } = m;
  const labDocs = (idx: number) => (
    <LabTestDocs
      docs={formData.items[idx].labTestDocs ?? []}
      itemName={formData.items[idx].itemName}
      uploading={labUploadingIndex === idx}
      onAdd={(files) => void addLabDocs(idx, files)}
      onRemove={(id) => removeLabDoc(idx, id)}
    />
  );
  return (
    <>
      {/* ── Section 3: Items Table ── */}
      <SectionCard>
        <SectionTitle
          icon={Package}
          label="Received Items"
          sub={
            formData.poId
              ? `${formData.items.length} item${formData.items.length !== 1 ? "s" : ""} from PO`
              : "Select a PO above"
          }
        />

        {errors.items && (
          <div className="flex items-center gap-2 px-3 py-2 bg-destructive/10 border border-destructive/20 text-destructive text-xs">
            <AlertCircle size={12} />
            {errors.items}
          </div>
        )}

        {/* Mobile cards */}
        <div className="md:hidden space-y-3">
          {!formData.poId ? (
            <div className="border-2 border-dashed border-foreground/30 py-10 text-center text-muted-foreground/40 text-sm italic">
              Select a Purchase Order above
            </div>
          ) : (
            formData.items.map((item, idx) => (
              <div
                key={idx}
                className="border border-foreground/30 p-4 space-y-3 bg-card"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-sm truncate">
                    {item.itemName || "—"}
                  </span>
                  <span className="shrink-0 text-[0.625rem] px-2 py-0.5 bg-card text-muted-foreground">
                    {item.uom || "—"}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  {[
                    ["Ordered", String(item.orderedQty), ""],
                    [
                      "Pending Qty",
                      fmtQty(item.remainingQty),
                      item.remainingQty > 0
                        ? "text-amber-500"
                        : "text-green-500",
                    ],
                    [
                      "Total",
                      item.totalAmount > 0
                        ? `₹${fmt(item.totalAmount)}`
                        : "—",
                      "text-emerald-600 dark:text-emerald-400 font-bold",
                    ],
                  ].map(([l, v, c]) => (
                    <div key={l}>
                      <p className="text-[0.5625rem] uppercase tracking-[0.12em] text-muted-foreground mb-0.5">
                        {l}
                      </p>
                      <p className={`font-semibold ${c}`}>{v}</p>
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(["receivedQty", "rate", "quantity"] as const).map(
                    (field) => (
                      <div key={field}>
                        <label className="block text-[0.5625rem] uppercase tracking-[0.12em] text-muted-foreground mb-1">
                          {field === "receivedQty"
                            ? "Received"
                            : field === "rate"
                              ? "Rate ₹"
                              : "Qty Bill"}
                          <span className="text-destructive ml-0.5">
                            *
                          </span>
                        </label>
                        {formData.grnSourceMode === "vehicleInOut" ? (
                          <div
                            className={`${inp} text-right text-xs flex items-center justify-end gap-1 bg-card`}
                            title="Locked to the quantity recorded on the selected Vehicle In/Out"
                          >
                            <Lock size={10} className="text-muted-foreground shrink-0" />
                            {field === "receivedQty"
                              ? item.receivedQty
                              : field === "rate"
                                ? item.rate
                                : item.quantity}
                          </div>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            step={
                              field !== "receivedQty" ? "0.01" : "0.001"
                            }
                            value={
                              field === "receivedQty"
                                ? item.receivedQty
                                : field === "rate"
                                  ? item.rate
                                  : item.quantity
                            }
                            onChange={(e) =>
                              updateItemField(
                                idx,
                                field,
                                Number(e.target.value),
                              )
                            }
                            className={`${inp} text-right text-xs`}
                          />
                        )}
                      </div>
                    ),
                  )}
                </div>
                <LabTestField
                  checked={!!item.labTested}
                  remarks={item.labTestRemarks ?? ""}
                  onCheck={(v) => updateItemLabTest(idx, { labTested: v })}
                  onRemarks={(v) => updateItemLabTest(idx, { labTestRemarks: v })}
                />
                {item.labTested && labDocs(idx)}
              </div>
            ))
          )}
          {formData.poId && grnTotalWithGST > 0 && (
            <div className="space-y-1.5">
              <div className="flex justify-between items-center px-4 py-3 bg-card border border-foreground/40">
                <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  GRN Total (this receipt)
                </span>
                <span className="font-bold text-foreground">
                  ₹{fmt(grnTotalWithGST)}
                </span>
              </div>
              {formData.poTotalAmount > 0 &&
                (() => {
                  const diff =
                    formData.poTotalAmount -
                    formData.poReceivedAmount -
                    grnTotalWithGST;
                  return (
                    <div className="grid grid-cols-2 gap-1.5">
                      <div className="flex flex-col px-3 py-2.5 bg-card border border-foreground/30">
                        <span className="text-[0.5625rem] uppercase tracking-[0.12em] text-muted-foreground mb-0.5">
                          PO Value{formData.poSupplierChargesGst ? " (incl. GST)" : ""}
                        </span>
                        <span className="text-xs font-semibold text-foreground">
                          ₹{fmt(formData.poTotalAmount)}
                        </span>
                      </div>
                      {formData.poReceivedAmount > 0 && (
                        <div className="flex flex-col px-3 py-2.5 bg-card border border-foreground/30">
                          <span className="text-[0.5625rem] uppercase tracking-[0.12em] text-muted-foreground mb-0.5">
                            Already Received
                          </span>
                          <span className="text-xs font-semibold text-foreground">
                            ₹{fmt(formData.poReceivedAmount)}
                          </span>
                        </div>
                      )}
                      <div
                        className={`flex flex-col px-3 py-2.5 border ${diff > 0.005 ? "bg-card border-foreground/40" : "bg-card border-foreground/40"}`}
                      >
                        <span className="text-[0.5625rem] uppercase tracking-[0.12em] text-muted-foreground mb-0.5">
                          Balance on PO
                        </span>
                        <span
                          className={`text-xs font-semibold ${diff > 0.005 ? "text-foreground" : "text-foreground"}`}
                        >
                          {diff > 0.005
                            ? `₹${fmt(diff)}`
                            : "Fully received"}
                        </span>
                      </div>
                    </div>
                  );
                })()}
            </div>
          )}
        </div>

        {/* Desktop table */}
        <div className="hidden md:block border border-foreground/30 overflow-hidden">
          <table className="w-full text-sm table-fixed">
            <colgroup>
              <col style={{ width: "19%" }} />
              <col style={{ width: "8%" }} />
              <col style={{ width: "10%" }} />
              <col style={{ width: "9%" }} />
              <col style={{ width: "7%" }} />
              <col style={{ width: "13%" }} />
              <col style={{ width: "12%" }} />
              <col style={{ width: "14%" }} />
              <col style={{ width: "8%" }} />
            </colgroup>
            <thead>
              <tr className="bg-card border-b border-foreground/30">
                {[
                  { h: "Item", align: "text-left" },
                  { h: "Ordered", align: "text-right" },
                  { h: "Received *", align: "text-right" },
                  { h: "Pending Qty", align: "text-right" },
                  { h: "UOM", align: "text-left" },
                  { h: "Rate (₹) *", align: "text-right" },
                  { h: "Qty Bill *", align: "text-right" },
                  { h: "Total (₹)", align: "text-right" },
                  { h: "Lab test", align: "text-center" },
                ].map(({ h, align }) => (
                  <th
                    key={h}
                    className={`px-3 py-2.5 ${align} text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground whitespace-nowrap`}
                  >
                    {h.replace(" *", "")}
                    {h.includes("*") && (
                      <span className="text-destructive ml-0.5">*</span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-foreground/10">
              {!formData.poId ? (
                <tr>
                  <td
                    colSpan={9}
                    className="py-12 text-center text-muted-foreground/40 text-sm italic"
                  >
                    Select a Purchase Order above — items will autofill
                    from the PO
                  </td>
                </tr>
              ) : (
                formData.items.map((item, idx) => (
                  <React.Fragment key={idx}>
                  <tr
                    className={`hover:bg-primary/5 transition-colors ${item.labTested ? "border-b-0" : ""}`}
                  >
                    <td className="px-3 py-2.5">
                      <span className="text-xs font-medium text-foreground">
                        {item.itemName || "—"}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right text-xs text-muted-foreground">
                      {item.orderedQty}
                    </td>
                    <td className="px-1.5 py-1.5">
                      {formData.grnSourceMode === "vehicleInOut" ? (
                        <span
                          className="flex items-center justify-end gap-1 text-xs font-medium text-foreground pr-2 py-1.5"
                          title="Locked to the quantity recorded on the selected Vehicle In/Out"
                        >
                          <Lock size={10} className="text-muted-foreground shrink-0" />
                          {item.receivedQty}
                        </span>
                      ) : (
                        <input
                          type="number"
                          min={0}
                          max={item.orderedQty || undefined}
                          step="0.001"
                          value={item.receivedQty}
                          onChange={(e) =>
                            updateReceivedQty(idx, Number(e.target.value))
                          }
                          className={`${inp} text-right text-xs py-1.5`}
                        />
                      )}
                    </td>
                    <td
                      className={`px-2 py-2 text-right text-xs font-semibold ${item.remainingQty > 0 ? "text-foreground" : "text-foreground"}`}
                    >
                      {fmtQty(item.remainingQty)}
                    </td>
                    <td className="px-2 py-2 text-xs text-muted-foreground">
                      {item.uom || "—"}
                    </td>
                    <td className="px-1.5 py-1.5">
                      {formData.grnSourceMode === "vehicleInOut" ? (
                        <span
                          className="flex items-center justify-end gap-1 text-xs font-medium text-foreground pr-2 py-1.5"
                          title="Locked to the quantity recorded on the selected Vehicle In/Out"
                        >
                          <Lock size={10} className="text-muted-foreground shrink-0" />
                          {item.rate}
                        </span>
                      ) : (
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={item.rate}
                          onChange={(e) =>
                            updateItemField(
                              idx,
                              "rate",
                              Number(e.target.value),
                            )
                          }
                          className={`${inp} text-right text-xs py-1.5`}
                          placeholder="0.00"
                        />
                      )}
                    </td>
                    <td className="px-1.5 py-1.5">
                      {formData.grnSourceMode === "vehicleInOut" ? (
                        <span
                          className="flex items-center justify-end gap-1 text-xs font-medium text-foreground pr-2 py-1.5"
                          title="Locked to the quantity recorded on the selected Vehicle In/Out"
                        >
                          <Lock size={10} className="text-muted-foreground shrink-0" />
                          {item.quantity}
                        </span>
                      ) : (
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={item.quantity}
                          onChange={(e) =>
                            updateItemField(
                              idx,
                              "quantity",
                              Number(e.target.value),
                            )
                          }
                          className={`${inp} text-right text-xs py-1.5`}
                          placeholder="0"
                        />
                      )}
                    </td>
                    <td className="px-2 py-2 text-right text-xs font-semibold text-foreground">
                      {item.totalAmount > 0
                        ? `₹${fmt(item.totalAmount)}`
                        : "—"}
                    </td>
                    <td className="px-2 py-2 text-center">
                      <input
                        type="checkbox"
                        checked={!!item.labTested}
                        onChange={(e) => updateItemLabTest(idx, { labTested: e.target.checked })}
                        aria-label={`Lab tested: ${item.itemName || `line ${idx + 1}`}`}
                        title="Tick when this item has been lab tested (RMC, TMT bars and the like)"
                        className="h-4 w-4 accent-foreground cursor-pointer align-middle"
                      />
                    </td>
                  </tr>
                  {item.labTested && (
                    <tr className="bg-primary/[0.03]">
                      <td colSpan={9} className="px-4 pt-1 pb-4">
                        <LabTestRemarks
                          value={item.labTestRemarks ?? ""}
                          itemName={item.itemName}
                          onChange={(v) => updateItemLabTest(idx, { labTestRemarks: v })}
                        />
                        <div className="flex items-start gap-4 border-l-2 border-foreground/30 pl-4 pt-2">
                          <span className="mt-2 w-36 shrink-0 text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Lab reports</span>
                          {labDocs(idx)}
                        </div>
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                ))
              )}
            </tbody>
            {formData.poId && grnTotalWithGST > 0 && (
              <tfoot>
                <tr className="bg-card border-t-2 border-foreground/40">
                  <td
                    colSpan={7}
                    className="px-4 py-3 text-right text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                  >
                    GRN Total (this receipt)
                  </td>
                  <td className="px-4 py-3 text-right font-bold text-foreground text-sm">
                    ₹{fmt(grnTotalWithGST)}
                  </td>
                <td />
                </tr>
                {formData.poTotalAmount > 0 &&
                  (() => {
                    const diff =
                      formData.poTotalAmount -
                      formData.poReceivedAmount -
                      grnTotalWithGST;
                    return (
                      <>
                        <tr className="bg-card border-t border-foreground/30">
                          <td
                            colSpan={7}
                            className="px-4 py-2 text-right text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                          >
                            PO Value{formData.poSupplierChargesGst ? " (incl. GST)" : ""}
                          </td>
                          <td className="px-4 py-2 text-right text-xs font-semibold text-foreground">
                            ₹{fmt(formData.poTotalAmount)}
                          </td>
                        <td />
                        </tr>
                        {formData.poReceivedAmount > 0 && (
                          <tr className="bg-card border-t border-foreground/30">
                            <td
                              colSpan={7}
                              className="px-4 py-2 text-right text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                            >
                              Already Received
                            </td>
                            <td className="px-4 py-2 text-right text-xs font-semibold text-foreground">
                              −₹{fmt(formData.poReceivedAmount)}
                            </td>
                          <td />
                          </tr>
                        )}
                        <tr
                          className={
                            diff > 0.005
                              ? "bg-card border-t border-foreground/40"
                              : "bg-card border-t border-foreground/40"
                          }
                        >
                          <td
                            colSpan={7}
                            className="px-4 py-2 text-right text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                          >
                            Balance on PO
                          </td>
                          <td
                            className={`px-4 py-2 text-right text-xs font-bold ${diff > 0.005 ? "text-foreground" : "text-foreground"}`}
                          >
                            {diff > 0.005
                              ? `₹${fmt(diff)}`
                              : "Fully received"}
                          </td>
                        <td />
                        </tr>
                      </>
                    );
                  })()}
              </tfoot>
            )}
          </table>
        </div>
      </SectionCard>
    </>
  );
}

// The remarks box that opens under a line once Lab test is ticked.
function LabTestRemarks({ value, itemName, onChange }: { value: string; itemName?: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-start gap-4 border-l-2 border-foreground/30 pl-4 py-1">
      <span className="mt-2.5 inline-flex w-36 shrink-0 items-center gap-1.5 text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        <FlaskConical size={12} /> Lab test remarks
      </span>
      <textarea
        rows={2}
        maxLength={500}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Test done, lab, report no., result…"
        aria-label={`Lab test remarks${itemName ? ` for ${itemName}` : ""}`}
        className={`${inp} text-xs leading-relaxed px-3 py-2 resize-y min-h-[3.5rem]`}
      />
    </label>
  );
}

// Mobile card: the tick, and the remarks once ticked.
function LabTestField({ checked, remarks, onCheck, onRemarks }: { checked: boolean; remarks: string; onCheck: (v: boolean) => void; onRemarks: (v: string) => void }) {
  return (
    <div className="space-y-2.5 border-t border-foreground/15 pt-3">
      <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
        <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} className="h-4 w-4 accent-foreground" />
        <FlaskConical size={12} className="text-muted-foreground" /> Lab tested
      </label>
      {checked && (
        <textarea
          rows={2}
          maxLength={500}
          value={remarks}
          onChange={(e) => onRemarks(e.target.value)}
          placeholder="Test done, lab, report no., result…"
          aria-label="Lab test remarks"
          className={`${inp} text-xs leading-relaxed px-3 py-2 resize-y min-h-[3.5rem]`}
        />
      )}
    </div>
  );
}
