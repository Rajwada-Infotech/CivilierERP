// One document from the day breakdown, opened over it: the row the day already has (who, when, status, amount),
// then the document's own fields and items from /api/home/activity-doc. Kinds the server has no view for show the
// row alone. "Open page" goes to the document's page, as clicking a row used to.
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { fmtAmount, fmtDate } from "@/lib/format";
import { Skel } from "@/components/sheet/Sheet";

export type DocRow = {
  Kind: string; Module: string; DocNo: string | null; Title: string; Subtitle: string | null;
  Actor: string | null; Amount: number | null; Status: string | null; At: string; Href: string; RecId?: number | null;
};

type ValueType = "text" | "money" | "date" | "num";
type DocDetail = {
  fields: Array<{ label: string; type: ValueType; value: unknown }>;
  lines: { title: string; columns: Array<{ label: string; type: ValueType }>; rows: unknown[][] } | null;
};

const show = (v: unknown, type: ValueType) => {
  if (v == null || v === "") return "—";
  if (type === "money") return fmtAmount(v as number, { decimals: "auto" });
  if (type === "num") return fmtAmount(v as number, { symbol: "", maxDecimals: 3 });
  if (type === "date") return fmtDate(v as string);
  return String(v);
};
const right = (t: ValueType) => t === "money" || t === "num";
const istDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });

export function DocView({ row, moduleLabel, onClose, onOpen }: {
  row: DocRow;
  moduleLabel: (m: string) => string;
  onClose: () => void;
  onOpen: (href: string) => void;
}) {
  const { data, isLoading, error } = useQuery<DocDetail>({
    queryKey: ["home-activity-doc", row.Kind, row.RecId],
    enabled: row.RecId != null,
    queryFn: async () => {
      const res = await fetchWithAuth(`/api/home/activity-doc?${new URLSearchParams({ kind: row.Kind, id: String(row.RecId) })}`);
      if (!res.ok) throw await failure(res, "this document could not be loaded");
      return res.json();
    },
    staleTime: 60 * 1000,
    retry: 1,
  });

  const summary: Array<[string, string]> = [
    ["Module", moduleLabel(row.Module)],
    ["Status", row.Status ?? "—"],
    ["By", row.Actor ?? "—"],
    ["Created", istDateTime(row.At)],
    ...(row.Amount != null && Number(row.Amount) > 0 ? [["Amount", fmtAmount(row.Amount, { decimals: "auto" })] as [string, string]] : []),
  ];
  // Status is already in the summary.
  const fields = (data?.fields ?? []).filter((f) => !(f.label === "Status"));

  return (
    <motion.div
      style={{ position: "absolute", inset: 0, zIndex: 2, padding: "clamp(8px, 3vw, 36px)", display: "flex", alignItems: "center", justifyContent: "center" }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18 }}
    >
      <div onClick={onClose} style={{ position: "absolute", inset: 0, background: "hsl(var(--foreground) / 0.22)" }} />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={row.Title}
        className="crm-sheet"
        initial={{ y: 14, scale: 0.98 }}
        animate={{ y: 0, scale: 1 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        style={{
          position: "relative", width: "100%", maxWidth: 860, maxHeight: "100%", margin: 0,
          display: "flex", flexDirection: "column", overflow: "hidden",
          boxShadow: "0 30px 80px -20px hsl(var(--foreground) / 0.5)",
        }}
      >
        <header style={{ display: "flex", alignItems: "flex-start", gap: 16, padding: "18px 22px 14px", borderBottom: "1.5px solid var(--ink)" }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <span className="label">{moduleLabel(row.Module)}</span>
            <h2 className="title" style={{ fontSize: "clamp(18px, 2.2vw, 26px)", margin: "6px 0 0", lineHeight: 1.15, overflowWrap: "anywhere" }}>{row.Title}</h2>
            {row.Subtitle && <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--graphite)" }}>{row.Subtitle}</p>}
          </div>
          <button
            onClick={() => onOpen(row.Href)}
            className="h-9"
            style={{ padding: "0 14px", border: "1.5px solid var(--ink)", fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "var(--ink)", flexShrink: 0, whiteSpace: "nowrap" }}
          >
            Open page
          </button>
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

        <div style={{ overflowY: "auto", padding: "18px 22px 24px", display: "flex", flexDirection: "column", gap: 22 }}>
          <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: "14px 22px", margin: 0 }}>
            {[...summary, ...fields.map((f) => [f.label, show(f.value, f.type)] as [string, string])].map(([label, value]) => (
              <div key={label} style={{ minWidth: 0 }}>
                <dt className="label" style={{ marginBottom: 4 }}>{label}</dt>
                <dd style={{ margin: 0, fontSize: 13.5, fontWeight: 600, color: "var(--ink)", overflowWrap: "anywhere" }}>{value}</dd>
              </div>
            ))}
          </dl>

          {error ? (
            <p style={{ margin: 0, fontSize: 13, color: "var(--graphite)" }}>{(error as Error).message}</p>
          ) : isLoading ? (
            <div><Skel h={18} /><Skel h={80} /></div>
          ) : data?.lines ? (
            <section>
              <span className="label" style={{ display: "block", marginBottom: 8 }}>{data.lines.title}</span>
              {data.lines.rows.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: "var(--graphite)" }}>None.</p>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table style={{ minWidth: 560 }}>
                    <thead>
                      <tr>{data.lines.columns.map((c) => <th key={c.label} className={right(c.type) ? "num" : undefined}>{c.label}</th>)}</tr>
                    </thead>
                    <tbody>
                      {data.lines.rows.map((r, i) => (
                        <tr key={i}>
                          {data.lines!.columns.map((c, j) => (
                            <td key={c.label} className={right(c.type) ? "num figure" : undefined} style={right(c.type) ? { fontSize: 13 } : { color: "var(--ink-2)" }}>
                              {show(r[j], c.type)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ) : null}
        </div>
      </motion.div>
    </motion.div>
  );
}
