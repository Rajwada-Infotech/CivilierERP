// The Legal module's in-app confirm / reason dialog, the asking side only: it fires an event that the dialog host
// (LegalAskHost in LegalAsk.tsx, mounted by LegalShell) answers. Kept free of React and UI imports so API modules can
// use it without pulling the dialog in.
//   const reason = await askLegal({ title: "Skip this step?", input: { label: "Reason", required: true } });
//   → the text, or null when cancelled.   Without `input`: true / null.
import type { ReactNode } from "react";

export interface AskOptions {
  title: string;
  message?: ReactNode;
  input?: { label: string; placeholder?: string; required?: boolean; minLength?: number; multiline?: boolean };
  confirmText?: string;
  /** "danger" for irreversible / negative actions (cancel, reject). */
  tone?: "default" | "danger";
}
export type AskPending = AskOptions & { resolve: (v: string | true | null) => void };

export const ASK_LEGAL_EVENT = "legal:ask";

export function askLegal(opts: AskOptions & { input: NonNullable<AskOptions["input"]> }): Promise<string | null>;
export function askLegal(opts: AskOptions): Promise<true | null>;
export function askLegal(opts: AskOptions): Promise<string | true | null> {
  return new Promise((resolve) => window.dispatchEvent(new CustomEvent<AskPending>(ASK_LEGAL_EVENT, { detail: { ...opts, resolve } })));
}
