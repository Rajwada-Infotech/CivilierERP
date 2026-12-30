// Check Master: the checks Engineering can do on a BOQ line (Depth Boring, Cage Length, Cover Block …) — the readings
// each asks for and the files it needs. Which checks an activity needs, and in what order, is set on the activity in
// Engineering Activity Master. Backend: routes/engChecks.js (/types).
import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Edit3, Plus, Trash2, X } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell, SheetMark } from "@/components/sheet/Sheet";
import { KEY_INK, KEY_LINE, KEY_RED, SheetStats } from "@/components/sheet/sheetParts";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePageRights } from "@/hooks/usePageRights";
import { getUomList } from "@/api/uomApi";
import {
  addCheckType,
  deleteCheckType,
  FIELD_KIND_LABEL,
  getCheckTypes,
  updateCheckType,
  type CheckField,
  type CheckFileSlot,
  type CheckType,
  type CheckTypeInput,
  type FieldKind,
} from "@/api/engChecksApi";
import { INPUT, LBL, RULE } from "./checking/CheckDialog";

const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const ICON = "w-7 h-7 inline-flex items-center justify-center text-muted-foreground border border-transparent hover:border-foreground/40 hover:text-foreground disabled:opacity-30";

type DraftField = CheckField & { optionsText?: string };
const blankField = (): DraftField => ({ key: "", label: "", kind: "number", required: true });
const blankFile = (): CheckFileSlot => ({ key: "", label: "", accept: "image", required: true });

function move<T>(list: T[], i: number, by: number): T[] {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

interface UomRow { Id: number; UOMName: string; UOMCode?: string | null; IsActive?: boolean | number | null }

// A number reading's unit, picked from UOM Master. A unit saved earlier that isn't in UOM Master stays selectable.
const UnitSelect: React.FC<{ value: string; uoms: UomRow[]; onChange: (v: string) => void }> = ({ value, uoms, onChange }) => {
  const names = uoms.filter((u) => u.IsActive !== false && u.IsActive !== 0).map((u) => u.UOMName).filter(Boolean);
  const list = value && !names.includes(value) ? [value, ...names] : names;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={INPUT} aria-label="Unit">
      <option value="">Unit…</option>
      {list.map((n) => <option key={n} value={n}>{n}</option>)}
    </select>
  );
};

const Editor: React.FC<{ record: CheckType | null; onClose: () => void; onSaved: () => void }> = ({ record, onClose, onSaved }) => {
  const { data: uoms = [] } = useQuery<UomRow[]>({ queryKey: ["uom-master-list"], queryFn: getUomList, staleTime: 5 * 60_000 });
  const [name, setName] = useState(record?.name ?? "");
  const [description, setDescription] = useState(record?.description ?? "");
  const [isActive, setIsActive] = useState(record?.isActive ?? true);
  const [fields, setFields] = useState<DraftField[]>(record ? record.fields.map((f) => ({ ...f, optionsText: (f.options || []).join(", ") })) : [blankField()]);
  const [files, setFiles] = useState<CheckFileSlot[]>(record?.files ?? []);
  const [busy, setBusy] = useState(false);
  const used = (record?.checkCount ?? 0) > 0;

  const setField = (i: number, patch: Partial<DraftField>) => setFields((list) => list.map((f, k) => (k === i ? { ...f, ...patch } : f)));
  const setFile = (i: number, patch: Partial<CheckFileSlot>) => setFiles((list) => list.map((f, k) => (k === i ? { ...f, ...patch } : f)));

  const save = async () => {
    const body: CheckTypeInput = {
      name: name.trim(),
      description: description.trim() || null,
      isActive,
      fields: fields.map(({ optionsText, ...f }) => ({
        ...f,
        ...(f.kind === "choice" ? { options: String(optionsText || "").split(",").map((o) => o.trim()).filter(Boolean) } : { options: undefined }),
        ...(f.kind === "number" ? {} : { unit: undefined }),
      })),
      files,
    };
    setBusy(true);
    try {
      if (record) await updateCheckType(record.id, body);
      else await addCheckType(body);
      toast.success(record ? "Check saved" : "Check added");
      onSaved();
      onClose();
    } catch (e: any) {
      toast.error(e?.message || "Couldn't save the check.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sheet-frame max-w-3xl max-h-[90vh] overflow-y-auto" style={{ margin: 0 }}>
        <DialogHeader>
          <div className="pb-3" style={{ borderBottom: RULE }}>
            <p className={LBL}>Check Master</p>
            <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1">{record ? `Edit ${record.name}` : "New check"}</DialogTitle>
            {used && <p className="text-xs text-muted-foreground mt-1">Done {record!.checkCount} time{record!.checkCount === 1 ? "" : "s"} already — a reading renamed or removed here no longer shows on those checks.</p>}
          </div>
        </DialogHeader>

        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
            <label className="block">
              <span className={LBL}>Name <span className="text-destructive">*</span></span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="e.g. Depth Boring" className={`${INPUT} mt-1`} />
            </label>
            <label className="block">
              <span className={LBL}>Status</span>
              <select value={isActive ? "1" : "0"} onChange={(e) => setIsActive(e.target.value === "1")} className={`${INPUT} mt-1`}>
                <option value="1">Active</option>
                <option value="0">Inactive</option>
              </select>
            </label>
          </div>
          <label className="block">
            <span className={LBL}>What it checks</span>
            <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder="e.g. Boring depth reached and verified on site" className={`${INPUT} mt-1`} />
          </label>

          <div>
            <div className="flex items-center mb-2">
              <p className={LBL}>Readings · {fields.length}</p>
              <span className="flex-1" />
              <button type="button" onClick={() => setFields((l) => [...l, blankField()])} className={`${KEY_LINE} h-8 px-3`}><Plus size={12} /> Add reading</button>
            </div>
            {fields.length === 0 ? (
              <p className="text-sm text-muted-foreground">No readings — the check is only its files.</p>
            ) : (
              <div style={{ border: "1px solid hsl(var(--foreground) / 0.25)" }}>
                {fields.map((f, i) => (
                  <div key={i} className="p-2.5 border-b border-foreground/10 last:border-0 space-y-2">
                    <div className="grid gap-2 sm:grid-cols-[1fr_9rem_9rem_auto] items-center">
                      <input value={f.label} onChange={(e) => setField(i, { label: e.target.value })} maxLength={80} placeholder="Label, e.g. Boring depth" className={INPUT} aria-label="Reading label" />
                      <select value={f.kind} onChange={(e) => setField(i, { kind: e.target.value as FieldKind })} className={INPUT} aria-label="Kind">
                        {(Object.keys(FIELD_KIND_LABEL) as FieldKind[]).map((k) => <option key={k} value={k}>{FIELD_KIND_LABEL[k]}</option>)}
                      </select>
                      {f.kind === "number" ? (
                        <UnitSelect value={f.unit || ""} uoms={Array.isArray(uoms) ? uoms : []} onChange={(v) => setField(i, { unit: v })} />
                      ) : <span />}
                      <div className="flex items-center gap-1">
                        <label className="flex items-center gap-1.5 text-xs text-foreground mr-1 cursor-pointer">
                          <input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} /> Required
                        </label>
                        <button type="button" className={ICON} disabled={i === 0} onClick={() => setFields((l) => move(l, i, -1))} title="Move up"><ArrowUp size={12} /></button>
                        <button type="button" className={ICON} disabled={i === fields.length - 1} onClick={() => setFields((l) => move(l, i, 1))} title="Move down"><ArrowDown size={12} /></button>
                        <button type="button" className={`${ICON} hover:text-destructive`} onClick={() => setFields((l) => l.filter((_, k) => k !== i))} title="Remove"><X size={12} /></button>
                      </div>
                    </div>
                    {f.kind === "choice" && (
                      <input value={f.optionsText || ""} onChange={(e) => setField(i, { optionsText: e.target.value })} placeholder="Choices, separated by commas — e.g. Bored, Driven, Under-reamed" className={INPUT} aria-label="Choices" />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="flex items-center mb-2">
              <p className={LBL}>Files · {files.length}</p>
              <span className="flex-1" />
              <button type="button" onClick={() => setFiles((l) => [...l, blankFile()])} className={`${KEY_LINE} h-8 px-3`}><Plus size={12} /> Add file</button>
            </div>
            {files.length === 0 ? (
              <p className="text-sm text-muted-foreground">No files asked for.</p>
            ) : (
              <div style={{ border: "1px solid hsl(var(--foreground) / 0.25)" }}>
                {files.map((f, i) => (
                  <div key={i} className="p-2.5 border-b border-foreground/10 last:border-0 grid gap-2 sm:grid-cols-[1fr_11rem_auto] items-center">
                    <input value={f.label} onChange={(e) => setFile(i, { label: e.target.value })} maxLength={80} placeholder="Label, e.g. Site images" className={INPUT} aria-label="File label" />
                    <select value={f.accept} onChange={(e) => setFile(i, { accept: e.target.value as "image" | "any" })} className={INPUT} aria-label="File kind">
                      <option value="image">Images only</option>
                      <option value="any">Image, PDF, Word or Excel</option>
                    </select>
                    <div className="flex items-center gap-1">
                      <label className="flex items-center gap-1.5 text-xs text-foreground mr-1 cursor-pointer">
                        <input type="checkbox" checked={f.required} onChange={(e) => setFile(i, { required: e.target.checked })} /> Required
                      </label>
                      <button type="button" className={`${ICON} hover:text-destructive`} onClick={() => setFiles((l) => l.filter((_, k) => k !== i))} title="Remove"><X size={12} /></button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="pt-4" style={{ borderTop: RULE }}>
          <button type="button" onClick={onClose} className={`${KEY_LINE} h-9 px-4`}>Cancel</button>
          <button type="button" onClick={save} disabled={busy || !name.trim()} className={`${KEY_INK} h-9 px-5`}>{busy ? "Saving…" : record ? "Save" : "Add check"}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default function CheckMaster() {
  const rights = usePageRights("engineering-check-master");
  const qc = useQueryClient();
  const { data: types = [], isLoading } = useQuery({ queryKey: ["eng-check-types"], queryFn: getCheckTypes, enabled: rights.canView });
  const [editing, setEditing] = useState<CheckType | "new" | null>(null);
  const [confirm, setConfirm] = useState<CheckType | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: ["eng-check-types"] });

  const remove = async () => {
    if (!confirm) return;
    try {
      await deleteCheckType(confirm.id);
      toast.success("Check deleted");
      reload();
    } catch (e: any) {
      toast.error(e?.message || "Couldn't delete the check.");
    } finally {
      setConfirm(null);
    }
  };

  return (
    <>
      <Breadcrumbs items={[{ label: "Engineering", path: "/engineering" }, { label: "Check Master" }]} />
      <SheetShell
        eyebrow="CivilierERP · Engineering"
        title="Check Master"
        subtitle="The checks done on BOQ lines, with the readings and files each needs. Attach them to an activity, in order, in Engineering Activity Master."
        action={rights.canCreate ? <button type="button" onClick={() => setEditing("new")} className={`${KEY_INK} h-9 px-4`}><Plus size={13} /> New check</button> : undefined}
      >
        {!rights.canView ? (
          <div className="p-8 text-center text-sm text-muted-foreground border border-dashed border-foreground/40">You don't have access to this page.</div>
        ) : (
          <>
            <div className="bg-card" style={{ border: RULE, padding: "16px 16px 18px" }}>
              <SheetStats
                loading={isLoading}
                items={[
                  { label: "Checks", value: types.length, note: `${types.filter((t) => t.isActive).length} active` },
                  { label: "On activities", value: types.filter((t) => t.activityCount > 0).length, note: "used by at least one" },
                  { label: "Done so far", value: types.reduce((n, t) => n + t.checkCount, 0).toLocaleString("en-IN"), note: "across all BOQs" },
                  { label: "Need files", value: types.filter((t) => t.files.some((f) => f.required)).length, note: "an image or report required" },
                ]}
              />
            </div>

            <div className="bg-card" style={{ border: RULE }}>
              <div className="flex items-baseline gap-2.5 px-4 py-3" style={{ borderBottom: RULE }}>
                <span className={HEAD}>Checks</span>
                <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">{isLoading ? "…" : types.length}</span>
                <span className="flex-1" />
                <Link to="/masters/engineering-activity" className="text-xs text-muted-foreground underline hover:text-foreground">Set checks on activities</Link>
              </div>
              {isLoading ? (
                <div className="m-4 h-20 border border-foreground/20 bg-muted/30 animate-pulse" />
              ) : types.length === 0 ? (
                <p className="p-6 text-sm text-muted-foreground">No checks yet — add the first one.</p>
              ) : (
                types.map((t) => (
                  <div key={t.id} className="px-4 py-3 border-b border-foreground/10 last:border-0 flex gap-4 items-start">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-3">
                        <span className="text-sm font-semibold text-foreground">{t.name}</span>
                        <SheetMark text={t.isActive ? "Active" : "Inactive"} tone={t.isActive ? "done" : "draft"} />
                      </div>
                      {t.description && <p className="text-xs text-muted-foreground mt-0.5">{t.description}</p>}
                      <p className="text-xs text-foreground mt-1.5">
                        {t.fields.length ? t.fields.map((f) => `${f.label}${f.unit ? ` (${f.unit})` : ""}${f.required ? "" : " – optional"}`).join(" · ") : <span className="text-muted-foreground">No readings</span>}
                      </p>
                      {t.files.length > 0 && (
                        <p className="text-xs text-muted-foreground mt-0.5">Files: {t.files.map((f) => `${f.label}${f.required ? "" : " – optional"}`).join(" · ")}</p>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-heading text-xs tabular-nums text-muted-foreground">{t.activityCount} activit{t.activityCount === 1 ? "y" : "ies"} · {t.checkCount} done</p>
                      <div className="flex justify-end gap-1 mt-1.5">
                        {rights.canEdit && <button type="button" className={ICON} onClick={() => setEditing(t)} title="Edit"><Edit3 size={13} /></button>}
                        {rights.canDelete && <button type="button" className={`${ICON} hover:text-destructive`} onClick={() => setConfirm(t)} title="Delete"><Trash2 size={13} /></button>}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </SheetShell>

      {editing && <Editor record={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={reload} />}
      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent className="sheet-frame max-w-md" style={{ margin: 0 }}>
          <DialogHeader>
            <DialogTitle className="font-heading text-base">Delete {confirm?.name}?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">It can be deleted only while no activity uses it and it has never been done. Otherwise make it inactive.</p>
          <DialogFooter className="pt-4" style={{ borderTop: RULE }}>
            <button type="button" onClick={() => setConfirm(null)} className={`${KEY_LINE} h-9 px-4`}>Cancel</button>
            <button type="button" onClick={remove} className={`${KEY_RED} h-9 px-5`}>Delete</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
