import { Save, RotateCcw } from "lucide-react";
import type { GRNState } from "./useGRN";

// Save / update and reset.
export function GRNFormActions({ m }: { m: GRNState }) {
  const { editingId, setEditingId, buildEmptyForm, formData, setFormData, setErrors, createMutation, updateMutation, onSubmit } = m;
  return (
    <>
      {/* ── Actions ── */}
      {(() => {
        const isSaving =
          createMutation.isPending || updateMutation.isPending || m.labUploadingIndex !== null;
        const canSave =
          !!formData.poId &&
          !!formData.supplierId &&
          formData.items.some((i) => i.receivedQty > 0);
        const isDirty =
          formData.poId !== "" ||
          formData.remarks !== "" ||
          formData.godownId !== "" ||
          formData.projectId !== "" ||
          formData.docNo !== "" ||
          formData.items.some((i) => i.receivedQty > 0 || i.rate > 0);
        return (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-4 sm:px-6 py-3 sm:py-4 border-t border-foreground/30 bg-card overflow-hidden">
            <p className="text-[0.6875rem] text-muted-foreground hidden sm:block">
              {canSave ? (
                <span className="text-foreground font-medium">
                  Ready to save
                </span>
              ) : (
                "Fill in the required fields to save"
              )}
            </p>
            <div className="flex items-center gap-2 sm:ml-auto">
              <button
                onClick={() => {
                  setFormData(buildEmptyForm());
                  setEditingId(null);
                  setErrors({});
                }}
                disabled={!isDirty || isSaving}
                className="flex-1 sm:flex-none px-4 py-1.5 text-xs font-heading border border-foreground/30 text-muted-foreground hover:text-foreground hover:bg-primary/5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
              >
                <RotateCcw size={12} /> Reset
              </button>
              <button
                onClick={onSubmit}
                disabled={!canSave || isSaving}
                className="flex-1 sm:flex-none px-5 py-2 text-sm font-heading font-semibold bg-foreground text-card border border-foreground disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2 transition-opacity whitespace-nowrap"
              >
                {isSaving ? (
                  <span className="w-4 h-4 border-2 border-white/30 border-t-white animate-spin" />
                ) : (
                  <Save size={14} />
                )}
                {isSaving
                  ? "Saving…"
                  : m.amend.amending
                    ? "Review amendment"
                    : editingId
                    ? "Update GRN"
                    : "Save GRN"}
              </button>
            </div>
          </div>
        );
      })()}
    </>
  );
}
