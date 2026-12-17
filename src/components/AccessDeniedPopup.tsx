// The popup for a refused request (see lib/forbidden.ts): what was refused and why, in the server's words. Drawn as
// a sheet dialog, the same as SheetAsk's confirm.
import { useEffect, useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { onForbidden, type Forbidden } from "@/lib/forbidden";

const RULE = "1px solid hsl(var(--foreground))";
const KEY_INK =
  "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center " +
  "h-9 px-5 rounded-none mt-0 bg-foreground text-card border border-foreground hover:bg-foreground/90 transition-colors";

export function AccessDeniedPopup() {
  const [shown, setShown] = useState<Forbidden | null>(null);
  useEffect(() => onForbidden(setShown), []);

  return (
    <AlertDialog open={!!shown} onOpenChange={(open) => !open && setShown(null)}>
      <AlertDialogContent className="max-w-md p-5 gap-4 rounded-none sm:rounded-none" style={{ border: RULE }}>
        <AlertDialogHeader>
          <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-destructive">Access</span>
          <AlertDialogTitle className="font-heading text-[0.75rem] font-bold uppercase tracking-[0.14em]">Not allowed</AlertDialogTitle>
          <AlertDialogDescription className="text-sm text-foreground leading-relaxed">{shown?.message}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2 pt-3" style={{ borderTop: RULE }}>
          <AlertDialogAction className={KEY_INK}>OK</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
