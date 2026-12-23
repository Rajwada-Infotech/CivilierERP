import { createPortal } from "react-dom";
import { LBL, RULE, KEY, KEY_LINE, DIALOG_STYLE } from "../constants";

interface DeleteProjectDialogProps {
  onCancel: () => void;
  onConfirm: () => void;
}

/** Confirm deleting one project. */
export function DeleteProjectDialog({ onCancel, onConfirm }: DeleteProjectDialogProps) {
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm">
      <div className="sheet-frame bg-card p-6 w-80" style={DIALOG_STYLE}>
        <div className="pb-3 mb-4" style={{ borderBottom: RULE }}>
          <div>
            <p className={LBL}>Project</p>
            <p className="font-heading text-lg font-bold tracking-tight text-foreground mt-1">
              Delete project
            </p>
            <p className="text-xs text-muted-foreground">
              This action cannot be undone.
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => onCancel()}
            className={`${KEY_LINE} flex-1 h-9`}
          >
            Cancel
          </button>
          <button
            onClick={() => onConfirm()}
            className={`${KEY} flex-1 h-9 bg-destructive text-destructive-foreground border border-destructive`}
          >
            Delete
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
