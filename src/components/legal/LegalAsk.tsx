import React, { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LEGAL_GRADIENT } from "./LegalShell";

// In-app confirm / reason dialog for the Legal module, instead of the browser's prompt() and confirm(). askLegal (in
// askLegal.ts, re-exported here) asks; this host, mounted once by LegalShell, shows the dialog and answers.
import { ASK_LEGAL_EVENT, type AskPending } from "./askLegal";
export { askLegal, type AskOptions } from "./askLegal";
type Pending = AskPending;
const EVENT = ASK_LEGAL_EVENT;

export const LegalAskHost: React.FC = () => {
  const [ask, setAsk] = useState<Pending | null>(null);
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);

  useEffect(() => {
    const open = (e: Event) => { setValue(""); setAsk((e as CustomEvent<Pending>).detail); };
    window.addEventListener(EVENT, open);
    return () => window.removeEventListener(EVENT, open);
  }, []);
  useEffect(() => { if (ask?.input) setTimeout(() => ref.current?.focus(), 50); }, [ask]);

  const close = (result: string | true | null) => { ask?.resolve(result); setAsk(null); };
  const min = ask?.input?.minLength ?? (ask?.input?.required ? 1 : 0);
  const ok = !ask?.input || value.trim().length >= min;
  const submit = () => { if (ok) close(ask?.input ? value.trim() : true); };
  const field = "mt-1 w-full rounded-lg border border-border bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#a06a3f]";

  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && close(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{ask?.title}</DialogTitle>
          {ask?.message && <DialogDescription>{ask.message}</DialogDescription>}
        </DialogHeader>
        {ask?.input && (
          <label className="block text-xs text-muted-foreground">
            {ask.input.label}{ask.input.required ? " *" : ""}
            {ask.input.multiline !== false ? (
              <textarea ref={ref} rows={3} className={field} placeholder={ask.input.placeholder} value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(); }} />
            ) : (
              <input ref={ref} className={field} placeholder={ask.input.placeholder} value={value}
                onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} />
            )}
            {min > 1 && <span className="mt-1 block text-[0.6875rem]">At least {min} characters.</span>}
          </label>
        )}
        <DialogFooter className="gap-2">
          <button type="button" onClick={() => close(null)} className="rounded-lg border border-border px-4 py-2 text-sm hover:bg-muted hover:text-foreground">Cancel</button>
          <button type="button" disabled={!ok} onClick={submit}
            className={`rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50 ${ask?.tone === "danger" ? "bg-rose-600 hover:bg-rose-700 text-white" : "text-card"}`}
            style={ask?.tone === "danger" ? undefined : { background: LEGAL_GRADIENT }}>
            {ask?.confirmText ?? "OK"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
