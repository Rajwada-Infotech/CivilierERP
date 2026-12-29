// The sign-in form, drawn on the sheet like a part of the drawing: setting-out lines and registration crosses frame it,
// its parts are lettered like a dashboard's details (A your account, B the other portals), and a drafting rule — a
// straightedge with a scale, running the width of the sheet — glides to whichever row is being worked on. A failed
// sign-in turns the rule and the fields red and shakes the form; Caps Lock is called out under the password.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useAnimationControls } from "framer-motion";
import { AlertCircle, Eye, EyeOff } from "lucide-react";
import { KEY_INK } from "@/components/sheet/sheetParts";
import { BOUNCE, cascade, hop } from "./motion";

export interface LoginCardProps {
  email: string;
  password: string;
  error: string;
  isLoading: boolean;
  loginSuccess: boolean;
  onEmail: (v: string) => void;
  onPassword: (v: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onNavigate: (path: string) => void;
}

const PORTALS = [
  { to: "/supplier-login", label: "Supplier Portal", note: "Vendor & order portal" },
  { to: "/employee-login", label: "Employee Portal", note: "Salary, payslips, attendance & leave" },
  { to: "/crm-client-portal/login", label: "Civilier Home", note: "Booking & owner portal" },
];

const drawRule = { hidden: { scaleX: 0 }, show: { scaleX: 1, transition: { duration: 0.8, ease: [0.2, 0.7, 0.2, 1] as const } } };

/** A lettered part of the form: the tag, its name, and a rule to the edge. */
const Part = ({ tag, title }: { tag: string; title: string }) => (
  <motion.div className="flex items-center gap-2.5" variants={hop}>
    <span className="tag">{tag}</span>
    <span className="label" style={{ color: "var(--ink)" }}>{title}</span>
    <motion.span aria-hidden className="flex-1 h-px origin-left" style={{ background: "var(--rule)" }} variants={drawRule} />
  </motion.div>
);

export function LoginCard(p: LoginCardProps) {
  const [showPass, setShowPass] = useState(false);
  const [caps, setCaps] = useState(false);
  const [rule, setRule] = useState<{ top: number; height: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLElement | null>(null);
  const shake = useAnimationControls();
  const busy = p.isLoading || p.loginSuccess;
  const invalid = !!p.error;

  useEffect(() => {
    if (p.error) shake.start({ x: [0, -10, 9, -6, 4, -2, 0], transition: { duration: 0.5, ease: "easeOut" } });
  }, [p.error, shake]);

  // The drafting rule sits on the row that has focus (a field, the button or a portal), measured from the card.
  const measure = useCallback(() => {
    const row = active.current, box = root.current;
    if (!row || !box) return;
    const r = row.getBoundingClientRect(), c = box.getBoundingClientRect();
    setRule({ top: r.top - c.top, height: r.height });
  }, []);
  useEffect(() => {
    const box = root.current;
    if (!box) return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [measure]);
  const onFocus = (e: React.FocusEvent) => {
    active.current = (e.target as HTMLElement).closest<HTMLElement>("[data-rule]");
    if (active.current) measure();
  };
  const onBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as HTMLElement | null;
    if (!next || !root.current?.contains(next)) {
      active.current = null;
      setRule(null);
    }
  };
  const readCaps = (e: React.KeyboardEvent) => setCaps(e.getModifierState("CapsLock"));

  return (
    <motion.div
      ref={root}
      className="relative w-full max-w-[400px]"
      variants={cascade(0.15, 0.06)}
      initial="hidden"
      animate="show"
      onFocusCapture={onFocus}
      onBlurCapture={onBlur}
      onAnimationComplete={measure}
    >
      {/* Setting out: guide lines along the card's edges, crossed at its corners. */}
      <span aria-hidden className="ls-guide ls-guide-h" style={{ top: -22 }} />
      <span aria-hidden className="ls-guide ls-guide-h" style={{ bottom: -22 }} />
      <span aria-hidden className="ls-guide ls-guide-v" style={{ left: -22 }} />
      <span aria-hidden className="ls-guide ls-guide-v" style={{ right: -22 }} />
      {["tl", "tr", "bl", "br"].map((c) => <span key={c} aria-hidden className={`ls-cross ${c}`} />)}

      {/* The drafting rule */}
      <motion.span
        aria-hidden
        className={`ls-rule${invalid ? " bad" : ""}`}
        style={{ top: 0, height: 0 }}
        initial={false}
        animate={rule ? { top: rule.top - 7, height: rule.height + 14, opacity: 1 } : { opacity: 0 }}
        transition={{ type: "spring", stiffness: 420, damping: 36 }}
      />

      <div className="relative z-[1]">
        <motion.p className="label" variants={hop}>CivilierERP · Sign in</motion.p>
        <motion.h1 className="title" style={{ fontSize: "clamp(28px, 2.6vw, 36px)", lineHeight: 1.08, margin: "8px 0 0" }} variants={hop}>Welcome back</motion.h1>
        <motion.p className="mt-2 text-[13.5px]" style={{ color: "var(--ink-2)" }} variants={hop}>Sign in to continue</motion.p>

        <div className="mt-[clamp(0.75rem,2.6vh,1.75rem)]"><Part tag="A" title="Your account" /></div>

        <motion.form className="mt-[clamp(0.75rem,2.2vh,1.25rem)] flex flex-col gap-[clamp(0.5rem,1.6vh,0.875rem)]" onSubmit={p.onSubmit} variants={cascade(0, 0.06)} animate={shake}>
          <motion.div className="flex flex-col gap-1.5" variants={hop}>
            <label className="label" htmlFor="login-email">Email address</label>
            <input
              id="login-email" name="email" type="email" autoComplete="username" required data-rule
              aria-invalid={invalid || undefined}
              className="ls-input" value={p.email} onChange={(e) => p.onEmail(e.target.value)} placeholder="name@company.com"
            />
          </motion.div>

          <motion.div className="flex flex-col gap-1.5" variants={hop}>
            <label className="label" htmlFor="login-password">Password</label>
            <div className="relative" data-rule>
              <input
                id="login-password" name="password" type={showPass ? "text" : "password"} autoComplete="current-password" required
                aria-invalid={invalid || undefined} aria-describedby={caps ? "login-caps" : undefined}
                className="ls-input pr-12" value={p.password} onChange={(e) => p.onPassword(e.target.value)} placeholder="Your password"
                onKeyDown={readCaps} onKeyUp={readCaps} onBlur={() => setCaps(false)}
              />
              <button
                type="button" onClick={() => setShowPass((s) => !s)}
                aria-label={showPass ? "Hide password" : "Show password"} aria-pressed={showPass}
                className="ls-eye absolute right-1 inset-y-0 my-auto h-9 w-9 flex items-center justify-center"
              >
                {showPass ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            {caps && <p id="login-caps" className="label" style={{ color: "var(--red)" }}>Caps Lock is on</p>}
          </motion.div>

          <AnimatePresence>
            {p.error && (
              <motion.div
                role="alert"
                initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={BOUNCE}
                className="flex items-start gap-2 px-3 py-2.5 text-[13px] bg-destructive/10 text-destructive border border-destructive"
              >
                <AlertCircle size={15} className="shrink-0 mt-0.5" />
                <span>{p.error}</span>
              </motion.div>
            )}
          </AnimatePresence>

          <motion.button type="submit" disabled={busy} data-rule className={`${KEY_INK} w-full h-11 mt-1 text-[0.6875rem]`} variants={hop}>
            {p.isLoading ? (
              <>
                <span className="w-3.5 h-3.5 border-2 border-card/30 border-t-card rounded-full animate-spin" />
                Signing in…
              </>
            ) : (
              "Sign in"
            )}
          </motion.button>
          <motion.p className="text-xs text-center [@media(max-height:780px)]:hidden" style={{ color: "var(--graphite)" }} variants={hop}>Secure access · Role-based permissions</motion.p>
        </motion.form>

        <div className="mt-[clamp(0.75rem,2.6vh,1.75rem)]"><Part tag="B" title="Other portals" /></div>
        <motion.div className="ls-portals mt-[clamp(0.75rem,2.2vh,1.25rem)]" variants={hop}>
          {PORTALS.map(({ to, label, note }) => (
            <button key={to} type="button" data-rule onClick={() => p.onNavigate(to)} className="ls-portal" title={note}>
              <span className="block w-full truncate text-[13px] font-medium" style={{ color: "var(--ink)" }}>{label}</span>
              <span className="block text-[11px] leading-snug line-clamp-2" style={{ color: "var(--graphite)" }}>{note}</span>
            </button>
          ))}
        </motion.div>
      </div>
    </motion.div>
  );
}
