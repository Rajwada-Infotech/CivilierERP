import { createPortal } from "react-dom";
import { ShieldAlert } from "lucide-react";
import { LBL, KEY, KEY_LINE, INPUT, DIALOG_STYLE } from "../constants";

interface CascadeDeleteDialogProps {
  /** The project's name: the user types it to confirm. */
  name: string;
  confirmText: string;
  setConfirmText: (v: string) => void;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Super admin: delete a project and every transaction under it, after typing its name. */
export function CascadeDeleteDialog({ name, confirmText, setConfirmText, pending, onCancel, onConfirm }: CascadeDeleteDialogProps) {
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm">
      <div className="sheet-frame bg-card p-6 w-[26rem]" style={{ ...DIALOG_STYLE, border: "1px solid hsl(var(--destructive))" }}>
        <div className="pb-3 mb-4" style={{ borderBottom: "1px solid hsl(var(--destructive))" }}>
          <div>
            <p className={`${LBL} !text-destructive flex items-center gap-1.5`}><ShieldAlert size={11} /> Super admin</p>
            <p className="font-heading text-base font-bold tracking-tight text-foreground mt-1">
              Delete "{name}" and ALL its transactions?
            </p>
            <p className="text-xs text-muted-foreground">
              Every purchase order, GRN, invoice, payment, journal
              voucher, stock ledger entry, follow-up record and more
              under this project will be permanently deleted. This
              cannot be undone.
            </p>
          </div>
        </div>
        <label className={`${LBL} block mb-1.5`}>
          Type the project name to confirm: <span className="font-heading normal-case tracking-normal text-foreground">{name}</span>
        </label>
        <input
          autoFocus
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          placeholder="Type project name exactly"
          className={`${INPUT} mb-4 focus:!border-destructive`}
        />
        <div className="flex gap-3">
          <button
            onClick={onCancel}
            className={`${KEY_LINE} flex-1 h-9`}
          >
            Cancel
          </button>
          <button
            disabled={
              confirmText.trim() !== name ||
              pending
            }
            onClick={() => onConfirm()}
            className={`${KEY} flex-1 h-9 bg-destructive text-destructive-foreground border border-destructive`}
          >
            {pending ? "Deleting…" : "Delete everything"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
