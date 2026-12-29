// Work Types: the types an Engineering activity's BOQ line can be broken down into — "Pile 600 mm dia, 17 m" and
// "Pile 450 mm dia, 12 m" under Piling. In the BOQ, a line's breakdown picks from its activity's types with how many of
// each; Checking then makes one unit per number, grouped by type. Backend: routes/engChecks.js (/work-types).
import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Edit3, Plus, Trash2 } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell, SheetMark } from "@/components/sheet/Sheet";
import { KEY_INK, KEY_LINE, KEY_RED, SheetStats } from "@/components/sheet/sheetParts";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/SearchableSelect";
import { usePageRights } from "@/hooks/usePageRights";
import { getActivities, type DbActivity } from "@/api/engineeringActivityMasterApi";
import { addWorkType, deleteWorkType, getWorkTypes, updateWorkType, type WorkType } from "@/api/engChecksApi";
import { INPUT, LBL, RULE } from "./checking/CheckDialog";

const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const ICON = "w-7 h-7 inline-flex items-center justify-center text-muted-foreground border border-transparent hover:border-foreground/40 hover:text-foreground";

const Editor: React.FC<{ record: WorkType | null; activities: DbActivity[]; onClose: () => void; onSaved: () => void }> = ({ record, activities, onClose, onSaved }) => {
  const [activityId, setActivityId] = useState(record ? String(record.activityId) : "");
  const [name, setName] = useState(record?.name ?? "");
  const [description, setDescription] = useState(record?.description ?? "");
  const [isActive, setIsActive] = useState(record?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const options = activities.map((a) => ({ value: String(a.id), label: a.activity_name ?? `Activity ${a.id}` }));

  const save = async () => {
    setBusy(true);
    try {
      const body = { activityId: Number(activityId), name: name.trim(), description: description.trim() || null, isActive };
      if (record) await updateWorkType(record.id, body);
      else await addWorkType(body);
      toast.success(record ? "Type saved" : "Type added");
      onSaved();
      onClose();
    } catch (e: any) {
      toast.error(e?.message || "Couldn't save the type.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sheet-frame max-w-lg" style={{ margin: 0 }}>
        <DialogHeader>
          <DialogTitle className="font-heading text-base">{record ? `Edit ${record.name}` : "New work type"}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3.5">
          <label className="grid gap-1.5">
            <span className={LBL}>Activity</span>
            <SearchableSelect options={options} value={activityId} onChange={setActivityId} placeholder="Pick the activity…" />
          </label>
          <label className="grid gap-1.5">
            <span className={LBL}>Type</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="e.g. Pile 600 mm dia, 17 m" className={INPUT} />
          </label>
          <label className="grid gap-1.5">
            <span className={LBL}>Description · optional</span>
            <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} className={INPUT} />
          </label>
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
            Active — offered in new BOQ breakdowns
          </label>
        </div>
        <DialogFooter className="pt-4" style={{ borderTop: RULE }}>
          <button type="button" onClick={onClose} className={`${KEY_LINE} h-9 px-4`}>Cancel</button>
          <button type="button" onClick={save} disabled={busy || !name.trim() || !activityId} className={`${KEY_INK} h-9 px-5`}>{busy ? "Saving…" : record ? "Save" : "Add type"}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default function WorkTypes() {
  const rights = usePageRights("engineering-work-types");
  const qc = useQueryClient();
  const { data: types = [], isLoading } = useQuery({ queryKey: ["eng-work-types"], queryFn: () => getWorkTypes(), enabled: rights.canView });
  const { data: allActivities = [] } = useQuery({ queryKey: ["eng-activities"], queryFn: getActivities, enabled: rights.canView, staleTime: 5 * 60_000 });
  const activities = useMemo(() => allActivities.filter((a) => a.activity_type === 1 && a.is_active !== false), [allActivities]);
  const [editing, setEditing] = useState<WorkType | "new" | null>(null);
  const [confirm, setConfirm] = useState<WorkType | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: ["eng-work-types"] });

  // Types under their activity, activities A–Z.
  const groups = useMemo(() => {
    const m = new Map<string, WorkType[]>();
    for (const t of types) {
      const k = t.activityName || `Activity ${t.activityId}`;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(t);
    }
    return [...m];
  }, [types]);

  const remove = async () => {
    if (!confirm) return;
    try {
      await deleteWorkType(confirm.id);
      toast.success("Type deleted");
      reload();
    } catch (e: any) {
      toast.error(e?.message || "Couldn't delete the type.");
    } finally {
      setConfirm(null);
    }
  };

  return (
    <>
      <Breadcrumbs items={[{ label: "Engineering", path: "/engineering" }, { label: "Work Types" }]} />
      <SheetShell
        eyebrow="CivilierERP · Engineering"
        title="Work Types"
        subtitle="The types a BOQ activity line is broken down into — pile sizes under Piling, footing sizes under Footing. In the BOQ, give each type's number; Progress lists the units type by type."
        action={rights.canCreate ? <button type="button" onClick={() => setEditing("new")} className={`${KEY_INK} h-9 px-4`}><Plus size={13} /> New type</button> : undefined}
      >
        {!rights.canView ? (
          <div className="p-8 text-center text-sm text-muted-foreground border border-dashed border-foreground/40">You don't have access to this page.</div>
        ) : (
          <>
            <div className="bg-card" style={{ border: RULE, padding: "16px 16px 18px" }}>
              <SheetStats
                loading={isLoading}
                items={[
                  { label: "Types", value: types.length, note: `${types.filter((t) => t.isActive).length} active` },
                  { label: "Activities", value: groups.length, note: "with at least one type" },
                ]}
              />
            </div>

            <div className="bg-card" style={{ border: RULE }}>
              <div className="flex items-baseline gap-2.5 px-4 py-3" style={{ borderBottom: RULE }}>
                <span className={HEAD}>Types by activity</span>
                <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">{isLoading ? "…" : types.length}</span>
              </div>
              {isLoading ? (
                <div className="m-4 h-20 border border-foreground/20 bg-muted/30 animate-pulse" />
              ) : types.length === 0 ? (
                <p className="p-6 text-sm text-muted-foreground">No types yet — add the first one, e.g. "Pile 600 mm dia, 17 m" under Piling.</p>
              ) : (
                groups.map(([activity, list]) => (
                  <div key={activity} className="border-b border-foreground/10 last:border-0">
                    <div className="px-4 pt-3 pb-1.5 flex items-baseline gap-2">
                      <span className={LBL}>{activity}</span>
                      <span className="font-heading text-[0.625rem] tabular-nums text-muted-foreground">{list.length}</span>
                    </div>
                    {list.map((t) => (
                      <div key={t.id} className="px-4 py-2 flex gap-4 items-center hover:bg-foreground/[0.02]">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-3">
                            <span className="text-sm font-semibold text-foreground">{t.name}</span>
                            {!t.isActive && <SheetMark text="Inactive" tone="draft" />}
                          </div>
                          {t.description && <p className="text-xs text-muted-foreground mt-0.5">{t.description}</p>}
                        </div>
                        <div className="flex gap-1 shrink-0">
                          {rights.canEdit && <button type="button" className={ICON} onClick={() => setEditing(t)} title="Edit"><Edit3 size={13} /></button>}
                          {rights.canDelete && <button type="button" className={`${ICON} hover:text-destructive`} onClick={() => setConfirm(t)} title="Delete"><Trash2 size={13} /></button>}
                        </div>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </SheetShell>

      {editing && <Editor record={editing === "new" ? null : editing} activities={activities} onClose={() => setEditing(null)} onSaved={reload} />}
      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent className="sheet-frame max-w-md" style={{ margin: 0 }}>
          <DialogHeader>
            <DialogTitle className="font-heading text-base">Delete {confirm?.name}?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">BOQs already broken down by it keep it as they are; it just won't be offered in new ones. To keep it but stop offering it, make it inactive instead.</p>
          <DialogFooter className="pt-4" style={{ borderTop: RULE }}>
            <button type="button" onClick={() => setConfirm(null)} className={`${KEY_LINE} h-9 px-4`}>Cancel</button>
            <button type="button" onClick={remove} className={`${KEY_RED} h-9 px-5`}>Delete</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
