// What the sign-in page shows about the company (GET /api/public-stats), and the styles it adds to the drawing sheet
// (SHEET_FRAME_CSS) every page uses: the fields, the other portals, the drafting rule and setting-out lines around the
// form, the title block, and the ink panel. Colours are the theme's.
export interface PublicStats {
  projects: number;
  workOrders: number;
  workOrderCompletionPct: number;
  grns: number;
  activeSuppliers: number;
  quotations: number;
}

export const LOGIN_CSS = `
.login-sheet .ls-input {
  width: 100%; height: 44px; padding: 0 12px; font-size: 14.5px; color: var(--ink);
  background: hsl(var(--card)); border: 1px solid hsl(var(--foreground) / 0.55); border-radius: 0; outline: none;
  transition: border-color .15s;
}
.login-sheet .ls-input::placeholder { color: var(--faint); }
.login-sheet .ls-input:hover { border-color: hsl(var(--foreground) / 0.6); }
.login-sheet .ls-input:focus { border-color: var(--ink); }
.login-sheet .ls-input[aria-invalid="true"] { border-color: var(--red); }
.login-sheet .ls-eye { color: var(--graphite); }
.login-sheet .ls-eye:hover { color: var(--ink); background: var(--blue-wash); }
/* The other portals: one ruled strip of three cells (stacked on phones). */
.login-sheet .ls-portals { display: grid; grid-template-columns: minmax(0, 1fr); border: 1px solid var(--ink); background: hsl(var(--card)); }
.login-sheet .ls-portal { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; padding: 10px 11px 11px; min-width: 0; text-align: left; transition: background-color .15s; }
.login-sheet .ls-portal + .ls-portal { border-top: 1px solid var(--rule); }
@media (min-width: 640px) {
  .login-sheet .ls-portals { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .login-sheet .ls-portal + .ls-portal { border-top: 0; border-left: 1px solid var(--rule); }
}
.login-sheet .ls-portal:hover { background: var(--blue-wash); }
.login-sheet :is(.ls-eye, .ls-portal, .ls-link):focus-visible { outline: 2px solid var(--blue); outline-offset: -2px; }
.login-sheet .ls-link { color: var(--ink); font-weight: 600; border-bottom: 1px dashed var(--graphite); }
.login-sheet .ls-link:hover { color: var(--blue); border-bottom-color: var(--blue); }
/* The ink panel on the right: paper-coloured type and rules on the theme's ink. */
.login-sheet .ls-ink { background: var(--ink); color: hsl(var(--card)); }
.login-sheet .ls-ink .label { color: hsl(var(--card) / 0.6); }
.login-sheet .ls-ink .figure { color: hsl(var(--card)); }
.login-sheet .ls-ink .statrow > div + div { border-left-color: hsl(var(--card) / 0.2); }

/* The drafting rule: a straightedge the width of the sheet, with a scale along its top edge, that glides to the row
   with focus (LoginCard measures it). Red after a failed sign-in. */
.login-sheet .ls-rule {
  position: absolute; left: -100vw; right: -100vw; z-index: 0; pointer-events: none; opacity: 0;
  border-top: 1px solid hsl(var(--primary) / 0.5); border-bottom: 1px solid hsl(var(--primary) / 0.5);
  background-color: hsl(var(--primary) / 0.05);
  background-image:
    repeating-linear-gradient(90deg, hsl(var(--primary) / 0.55) 0 1px, transparent 1px 40px),
    repeating-linear-gradient(90deg, hsl(var(--primary) / 0.4) 0 1px, transparent 1px 8px);
  background-size: 100% 9px, 100% 5px; background-repeat: no-repeat;
}
.login-sheet .ls-rule.bad {
  border-color: hsl(var(--destructive) / 0.55); background-color: hsl(var(--destructive) / 0.05);
  background-image:
    repeating-linear-gradient(90deg, hsl(var(--destructive) / 0.55) 0 1px, transparent 1px 40px),
    repeating-linear-gradient(90deg, hsl(var(--destructive) / 0.4) 0 1px, transparent 1px 8px);
}

/* Setting out: faint guide lines along the form's edges, drawn in from the middle, crossed at its corners. */
@keyframes ls-guide-x { from { transform: scaleX(0); } to { transform: scaleX(1); } }
@keyframes ls-guide-y { from { transform: scaleY(0); } to { transform: scaleY(1); } }
@keyframes ls-cross-in { from { opacity: 0; transform: rotate(-90deg) scale(.4); } to { opacity: 1; transform: none; } }
.login-sheet .ls-guide { position: absolute; z-index: 0; pointer-events: none; background: hsl(var(--foreground) / 0.1); }
.login-sheet .ls-guide-h { left: -100vw; right: -100vw; height: 1px; animation: ls-guide-x 1.2s .15s cubic-bezier(.2,.7,.2,1) both; }
.login-sheet .ls-guide-v { top: -100vh; bottom: -100vh; width: 1px; animation: ls-guide-y 1.2s .3s cubic-bezier(.2,.7,.2,1) both; }
.login-sheet .ls-cross { position: absolute; z-index: 0; width: 15px; height: 15px; pointer-events: none; animation: ls-cross-in .5s 1s cubic-bezier(.2,.7,.2,1) both; }
.login-sheet .ls-cross::before, .login-sheet .ls-cross::after { content: ""; position: absolute; background: hsl(var(--foreground) / 0.55); }
.login-sheet .ls-cross::before { left: 0; right: 0; top: 7px; height: 1px; }
.login-sheet .ls-cross::after { top: 0; bottom: 0; left: 7px; width: 1px; }
.login-sheet .ls-cross.tl { top: -29.5px; left: -29.5px; }
.login-sheet .ls-cross.tr { top: -29.5px; right: -29.5px; }
.login-sheet .ls-cross.bl { bottom: -29.5px; left: -29.5px; }
.login-sheet .ls-cross.br { bottom: -29.5px; right: -29.5px; }
@media (prefers-reduced-motion: reduce) { .login-sheet :is(.ls-guide, .ls-cross) { animation: none; } }

/* The title block along the bottom of the form side: date, the Android app, the version. */
.login-sheet .ls-tb { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); height: 100%; }
.login-sheet .ls-tb > div { padding: 12px 14px 14px; min-width: 0; }
.login-sheet .ls-tb > div + div { border-left: 1px solid var(--rule); }
.login-sheet .ls-tb-v { margin-top: 9px; font-size: 13px; line-height: 1.25; }
@media (min-width: 640px) {
  .login-sheet .ls-tb > div { padding: 16px clamp(1.25rem, 2.5vw, 2.5rem) 18px; }
  .login-sheet .ls-tb-v { font-size: 15px; }
}
`;
