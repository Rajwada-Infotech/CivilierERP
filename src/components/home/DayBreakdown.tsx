// The breakdown of one day of the home page's "Seven days of work" chart. Clicking a bar opens it: the day's
// documents by module and by person (totals for the whole day, so they add up to the bar), then the documents
// themselves, newest first; a row opens that document over the day (DocView), with a link on to its page. Data comes from /api/home/activity-day, scoped to the same
// modules as the chart.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { useQuery } from "@tanstack/react-query";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { Skel, money, fmtInt, share } from "@/components/sheet/Sheet";
import { DocView, type DocRow } from "./DocView";

export type DayPick = { date: string; origin: { x: number; y: number } };

type DayItem = DocRow;
type DayData = {
  date: string;
  total: number;
  amount: number;
  byModule: Array<{ module: string; count: number; amount: number }>;
  byPerson: Array<{ actor: string | null; count: number; amount: number }>;
  items: DayItem[];
};

const longDay = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const istTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
const docs = (n: number) => `${fmtInt(n)} document${n === 1 ? "" : "s"}`;

export function DayBreakdown({
  pick, modules, moduleLabel, onClose, onOpen,
}: {
  pick: DayPick | null;
  /** The chart's ?modules= list (empty = every module). */
  modules: string;
  moduleLabel: (m: string) => string;
  onClose: () => void;
  onOpen: (href: string) => void;
}) {
  const { data, isLoading, error } = useQuery<DayData>({
    queryKey: ["home-activity-day", pick?.date, modules],
    enabled: !!pick,
    queryFn: async () => {
      const qs = new URLSearchParams({ date: pick!.date });
      if (modules) qs.set("modules", modules);
      const res = await fetchWithAuth(`/api/home/activity-day?${qs}`);
      if (!res.ok) throw await failure(res, "that day's work could not be loaded");
      return res.json();
    },
    staleTime: 60 * 1000,
    retry: 1,
  });

  // The document opened from a row; Escape closes it before the day.
  const [doc, setDoc] = useState<DayItem | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  useEffect(() => setDoc(null), [pick?.date]);

  useEffect(() => {
    if (!pick) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (docRef.current) setDoc(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [pick, onClose]);

  const o = pick?.origin ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };

  return createPortal(
    <AnimatePresence>
      {pick && (
        <motion.div key="day-breakdown" style={{ position: "fixed", inset: 0, zIndex: 60 }} initial={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.2 } }}>
          <motion.div
            onClick={onClose}
            style={{ position: "absolute", inset: 0, background: "hsl(var(--foreground) / 0.28)", backdropFilter: "blur(3px)" }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          />
          <motion.div
            onClick={(e) => e.target === e.currentTarget && onClose()}
            style={{ position: "absolute", inset: 0, padding: "clamp(8px, 3vw, 36px)", display: "flex", alignItems: "center", justifyContent: "center" }}
            initial={{ clipPath: `circle(0px at ${o.x}px ${o.y}px)` }}
            animate={{ clipPath: `circle(150vmax at ${o.x}px ${o.y}px)` }}
            exit={{ clipPath: `circle(0px at ${o.x}px ${o.y}px)` }}
            transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Work on ${longDay(pick.date)}`}
              className="crm-sheet"
              style={{
                position: "relative", width: "100%", maxWidth: 1080, maxHeight: "100%", margin: 0,
                display: "flex", flexDirection: "column", overflow: "hidden",
                boxShadow: "0 30px 80px -20px hsl(var(--foreground) / 0.45)",
              }}
            >
              <header style={{ display: "flex", alignItems: "flex-start", gap: 16, padding: "18px 22px 14px", borderBottom: "1.5px solid var(--ink)" }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <span className="label">Work on</span>
                  <h2 className="title" style={{ fontSize: "clamp(20px, 2.6vw, 30px)", margin: "6px 0 0", lineHeight: 1.1 }}>{longDay(pick.date)}</h2>
                  <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--graphite)" }}>
                    {data ? `${docs(data.total)} · ${money(data.amount)}` : isLoading ? "Reading…" : " "}
                  </p>
                </div>
                <button
                  onClick={onClose}
                  aria-label="Close"
                  style={{
                    width: 34, height: 34, padding: 0, border: "1.5px solid var(--ink)", borderRadius: "50%", flexShrink: 0,
                    display: "inline-flex", alignItems: "center", justifyContent: "center", color: "var(--ink)",
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M1 1L11 11M11 1L1 11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                </button>
              </header>

              <div style={{ overflowY: "auto", padding: "18px 22px 24px", display: "flex", flexDirection: "column", gap: 26 }}>
                {error ? (
                  <p style={{ margin: 0, fontSize: 13, color: "var(--graphite)" }}>{(error as Error).message}</p>
                ) : !data ? (
                  <div><Skel h={18} /><Skel h={18} w="80%" /><Skel h={120} /></div>
                ) : data.total === 0 ? (
                  <p style={{ margin: 0, fontSize: 13, color: "var(--graphite)" }}>Nothing was created on this day.</p>
                ) : (
                  <>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 26 }}>
                      <Tally
                        title="By module"
                        total={data.total}
                        rows={data.byModule.map((m) => ({ key: m.module, name: moduleLabel(m.module), count: m.count, amount: m.amount }))}
                      />
                      <Tally
                        title="By person"
                        total={data.total}
                        rows={data.byPerson.map((p) => ({ key: p.actor ?? "", name: p.actor ?? "Not recorded", count: p.count, amount: p.amount, muted: !p.actor }))}
                      />
                    </div>

                    <section>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 8 }}>
                        <span className="label">Documents</span>
                        {data.items.length < data.total && (
                          <span style={{ fontSize: 12, color: "var(--graphite)" }}>Newest {fmtInt(data.items.length)} of {fmtInt(data.total)}</span>
                        )}
                      </div>
                      <div style={{ overflowX: "auto" }}>
                        <table style={{ minWidth: 720 }}>
                          <thead>
                            <tr><th>Time</th><th>Module</th><th>Item</th><th>By</th><th>Status</th><th className="num">Amount</th></tr>
                          </thead>
                          <tbody>
                            {data.items.map((it, i) => (
                              <tr key={`${it.Kind}-${it.DocNo ?? i}-${it.At}`} className="go" onClick={() => setDoc(it)}>
                                <td style={{ whiteSpace: "nowrap", color: "var(--graphite)" }}>{istTime(it.At)}</td>
                                <td className="label" style={{ whiteSpace: "nowrap", color: "var(--ink-2)" }}>{moduleLabel(it.Module)}</td>
                                <td style={{ maxWidth: 340 }}>
                                  <span style={{ display: "block", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.Title}</span>
                                  {it.Subtitle && <span style={{ display: "block", fontSize: 11.5, color: "var(--graphite)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.Subtitle}</span>}
                                </td>
                                <td style={{ color: "var(--ink-2)", whiteSpace: "nowrap" }}>{it.Actor ?? "—"}</td>
                                <td className="label" style={{ whiteSpace: "nowrap" }}>{it.Status ?? "—"}</td>
                                <td className="num figure" style={{ fontSize: 13 }}>{it.Amount != null && Number(it.Amount) > 0 ? money(it.Amount) : "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  </>
                )}
              </div>
            </div>
          </motion.div>
          <AnimatePresence>
            {doc && <DocView key={`${doc.Kind}-${doc.RecId}`} row={doc} moduleLabel={moduleLabel} onClose={() => setDoc(null)} onOpen={onOpen} />}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

// A count per name with its share of the day drawn as a bar, and the value beside it.
function Tally({ title, total, rows }: { title: string; total: number; rows: Array<{ key: string; name: string; count: number; amount: number; muted?: boolean }> }) {
  return (
    <section>
      <span className="label" style={{ display: "block", marginBottom: 8 }}>{title}</span>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {rows.map((r) => (
          <div key={r.key}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10, fontSize: 13 }}>
              <span style={{ flex: 1, minWidth: 0, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: r.muted ? "var(--graphite)" : "var(--ink)" }}>{r.name}</span>
              <span className="figure" style={{ fontSize: 13 }}>{fmtInt(r.count)}</span>
              <span style={{ width: 78, textAlign: "right", fontSize: 12, color: "var(--graphite)" }}>{r.amount > 0 ? money(r.amount) : "—"}</span>
            </div>
            <div style={{ height: 6, marginTop: 5, background: "var(--blue-wash)" }}>
              <div style={{ width: `${share(r.count, total)}%`, height: "100%", background: "var(--blue)" }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
