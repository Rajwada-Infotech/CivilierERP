// An activity line's breakdown by Work Type: "Pile 600 mm dia" × 17, "Pile 450 mm dia" × 12. Shown as a ruled band under
// the line. The line keeps its own area, rate and amount; the breakdown only says what it is made of, and Checking makes
// one unit per number, grouped by type. The types come from Work Types (per activity).
import React from "react";
import { Plus, X } from "lucide-react";
import type { BreakdownRow } from "./config";

const LBL: React.CSSProperties = {
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: "0.07em",
  textTransform: "uppercase",
  color: "hsl(var(--muted-foreground))",
};
const FIELD: React.CSSProperties = {
  height: 32,
  border: "1px solid hsl(var(--foreground) / 0.3)",
  background: "hsl(var(--background))",
  padding: "0 7px",
  fontSize: 12,
  color: "hsl(var(--foreground))",
  outline: "none",
  fontFamily: "inherit",
};
const NUM: React.CSSProperties = { fontFamily: "'DM Sans', 'Noto Sans', sans-serif", fontVariantNumeric: "tabular-nums" };

export const breakdownTotal = (rows: BreakdownRow[]) => rows.reduce((s, b) => s + (parseInt(b.count, 10) || 0), 0);

interface Props {
  rows: BreakdownRow[];
  /** The active Work Types of the line's activity. */
  types: string[];
  colSpan: number;
  readOnly?: boolean;
  onChange: (rows: BreakdownRow[]) => void;
}

export const Breakdown: React.FC<Props> = ({ rows, types, colSpan, readOnly, onChange }) => {
  const total = breakdownTotal(rows);
  const used = new Set(rows.map((r) => r.type));
  const free = types.filter((t) => !used.has(t));
  const set = (i: number, patch: Partial<BreakdownRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <tr style={{ borderBottom: "1px solid hsl(var(--foreground) / 0.2)", background: "hsl(var(--foreground) / 0.025)" }}>
      <td colSpan={colSpan} style={{ padding: "8px 12px 10px 54px" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: readOnly ? 4 : 6 }}>
          <span style={LBL}>Breakdown</span>
          <span style={{ ...NUM, fontSize: 11, fontWeight: 600, color: "hsl(var(--foreground))" }}>{total.toLocaleString("en-IN")} nos</span>
          <span style={{ fontSize: 11, color: "hsl(var(--muted-foreground))" }}>· checked one by one, type by type</span>
        </div>

        {readOnly ? (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 18px", fontSize: 12.5 }}>
            {rows.map((r) => (
              <span key={r.type}>
                {r.type} <span style={{ ...NUM, fontWeight: 600 }}>× {r.count}</span>
              </span>
            ))}
          </div>
        ) : (
          <div style={{ display: "grid", gap: 6, maxWidth: 560 }}>
            {rows.map((r, i) => {
              const options = [r.type, ...free].filter(Boolean);
              return (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 96px 28px", gap: 6, alignItems: "center" }}>
                  <select value={r.type} onChange={(e) => set(i, { type: e.target.value })} style={FIELD} aria-label={`Type ${i + 1}`}>
                    <option value="">Pick a type…</option>
                    {options.map((t) => <option key={t} value={t}>{t}{types.includes(t) ? "" : " (not in Work Types)"}</option>)}
                  </select>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={r.count}
                    placeholder="Nos"
                    onChange={(e) => set(i, { count: e.target.value.replace(/[^\d]/g, "") })}
                    style={{ ...FIELD, ...NUM, textAlign: "right" }}
                    aria-label={`Number of type ${i + 1}`}
                  />
                  <button
                    type="button"
                    onClick={() => onChange(rows.filter((_, j) => j !== i))}
                    style={{ width: 28, height: 28, display: "inline-flex", alignItems: "center", justifyContent: "center", background: "none", border: "none", cursor: "pointer", color: "hsl(var(--muted-foreground))" }}
                    aria-label={`Remove type ${i + 1}`}
                    title="Remove this type"
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
            <div>
              <button
                type="button"
                disabled={!free.length}
                onClick={() => onChange([...rows, { type: free[0] ?? "", count: "" }])}
                title={free.length ? "Add another type" : "Every type of this activity is already here"}
                style={{ display: "inline-flex", alignItems: "center", gap: 5, height: 28, padding: "0 10px", border: "1px dashed hsl(var(--foreground) / 0.4)", background: "none", cursor: free.length ? "pointer" : "not-allowed", opacity: free.length ? 1 : 0.45, ...LBL, color: "hsl(var(--foreground))" }}
              >
                <Plus size={11} /> Add type
              </button>
            </div>
          </div>
        )}
      </td>
    </tr>
  );
};
