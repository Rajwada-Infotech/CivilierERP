// The Checks section of an Engineering activity: which checks (from Check Master) its BOQ lines go through, in order —
// each opens once the one before is approved — and whether a line is checked per unit ("Pile", made one per unit of
// BOQ quantity) or once as a whole. Backend: routes/engChecks.js (/activity/:activityId).
import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { getActivityChecks, getCheckTypes, saveActivityChecks } from "@/api/engChecksApi";
import { LBL } from "./ActivityTree";

const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const KEY_INK = `${KEY} bg-foreground text-card border border-foreground`;
const KEY_LINE = `${KEY} border border-foreground text-foreground hover:bg-primary/10`;
const ICON = "w-6 h-6 inline-flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30";
const INPUT = "w-full h-8 px-2 text-sm bg-card border border-foreground/40 focus:border-foreground outline-none disabled:opacity-60";

export const ActivityChecks: React.FC<{ activityId: number; canEdit: boolean }> = ({ activityId, canEdit }) => {
  const qc = useQueryClient();
  const { data: setup, isLoading } = useQuery({ queryKey: ["eng-activity-checks", activityId], queryFn: () => getActivityChecks(activityId) });
  const { data: types = [] } = useQuery({ queryKey: ["eng-check-types"], queryFn: getCheckTypes });
  const [perUnit, setPerUnit] = useState(true);
  const [unitName, setUnitName] = useState("");
  const [ids, setIds] = useState<number[]>([]);
  const [adding, setAdding] = useState("");
  const [busy, setBusy] = useState(false);

  const reset = () => {
    if (!setup) return;
    setPerUnit(setup.checks.length === 0 ? true : !!setup.unitName);
    setUnitName(setup.unitName || "");
    setIds(setup.checks.map((c) => c.checkTypeId));
  };
  useEffect(reset, [setup]);

  const name = (id: number) => types.find((t) => t.id === id)?.name ?? setup?.checks.find((c) => c.checkTypeId === id)?.name ?? `#${id}`;
  const inactive = (id: number) => types.find((t) => t.id === id)?.isActive === false;
  const offered = types.filter((t) => t.isActive && !ids.includes(t.id));
  const savedIds = setup?.checks.map((c) => c.checkTypeId) ?? [];
  const targetUnit = ids.length && perUnit ? unitName.trim() || null : null;
  const dirty = !!setup && (JSON.stringify(ids) !== JSON.stringify(savedIds) || targetUnit !== (setup.unitName || null) || (ids.length > 0 && perUnit && !unitName.trim()));

  const move = (i: number, by: number) =>
    setIds((l) => {
      const j = i + by;
      if (j < 0 || j >= l.length) return l;
      const next = [...l];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const save = async () => {
    if (ids.length && perUnit && !unitName.trim()) {
      toast.error("Name the unit that is checked, e.g. Pile.");
      return;
    }
    setBusy(true);
    try {
      await saveActivityChecks(activityId, targetUnit, ids);
      toast.success("Checks saved");
      await qc.invalidateQueries({ queryKey: ["eng-activity-checks", activityId] });
      await qc.invalidateQueries({ queryKey: ["eng-check-types"] });
    } catch (e: any) {
      toast.error(e?.message || "Couldn't save the checks.");
    } finally {
      setBusy(false);
    }
  };

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading checks…</p>;

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className={LBL}>Checks · {ids.length}</p>
        <Link to="/engineering/check-master" className="text-[0.6875rem] text-muted-foreground underline hover:text-foreground">Check Master</Link>
      </div>
      <p className="text-xs text-muted-foreground mb-2">Done on this activity's BOQ lines in this order — each opens once the one before is approved.</p>

      {ids.length === 0 ? (
        <p className="text-sm text-muted-foreground mb-2">No checks — BOQ lines of this activity aren't checked.</p>
      ) : (
        <div className="mb-2" style={{ border: "1px solid hsl(var(--foreground) / 0.25)" }}>
          {ids.map((id, i) => (
            <div key={id} className="flex items-center gap-2 px-3 py-1.5 border-b border-foreground/10 last:border-0">
              <span className="font-heading text-[0.625rem] tabular-nums text-muted-foreground w-4">{i + 1}</span>
              <span className={`text-sm flex-1 truncate ${inactive(id) ? "text-muted-foreground" : "text-foreground"}`}>
                {name(id)}
                {inactive(id) ? " · inactive" : ""}
              </span>
              {canEdit && (
                <>
                  <button type="button" className={ICON} disabled={i === 0} onClick={() => move(i, -1)} title="Earlier"><ArrowUp size={11} /></button>
                  <button type="button" className={ICON} disabled={i === ids.length - 1} onClick={() => move(i, 1)} title="Later"><ArrowDown size={11} /></button>
                  <button type="button" className={`${ICON} hover:text-destructive`} onClick={() => setIds((l) => l.filter((x) => x !== id))} title="Remove"><X size={11} /></button>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {canEdit && offered.length > 0 && (
        <div className="flex gap-1.5 mb-3">
          <select value={adding} onChange={(e) => setAdding(e.target.value)} className={INPUT} aria-label="Add a check">
            <option value="">Add a check…</option>
            {offered.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <button
            type="button"
            disabled={!adding}
            onClick={() => {
              setIds((l) => [...l, Number(adding)]);
              setAdding("");
            }}
            className={`${KEY_LINE} h-8 px-2 shrink-0`}
          >
            <Plus size={11} /> Add
          </button>
        </div>
      )}

      {ids.length > 0 && (
        <div className="space-y-1.5 mb-3">
          <p className={LBL}>Checked</p>
          <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
            <input type="radio" checked={perUnit} disabled={!canEdit} onChange={() => setPerUnit(true)} /> Per unit — one per unit of BOQ quantity
          </label>
          {perUnit && (
            <input value={unitName} disabled={!canEdit} maxLength={40} onChange={(e) => setUnitName(e.target.value)} placeholder="Unit name, e.g. Pile" className={`${INPUT} ml-6 w-[calc(100%-1.5rem)]`} aria-label="Unit name" />
          )}
          <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
            <input type="radio" checked={!perUnit} disabled={!canEdit} onChange={() => setPerUnit(false)} /> Once for the whole line
          </label>
        </div>
      )}

      {canEdit && dirty && (
        <div className="flex justify-end gap-1.5">
          <button type="button" onClick={reset} disabled={busy} className={`${KEY_LINE} h-8 px-3`}>Undo</button>
          <button type="button" onClick={save} disabled={busy} className={`${KEY_INK} h-8 px-3`}>{busy ? "Saving…" : "Save checks"}</button>
        </div>
      )}
    </div>
  );
};
