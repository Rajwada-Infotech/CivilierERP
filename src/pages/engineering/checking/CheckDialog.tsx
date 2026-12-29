// One check of one unit: its readings, files, approval and history. A new check is saved as a draft first (files hang
// off the saved check), then submitted; an approver approves it, sends it back for revision, or rejects it.
import React, { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileText, Loader2, Trash2, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SheetMark } from "@/components/sheet/Sheet";
import { KEY_INK, KEY_LINE, KEY_RED } from "@/components/sheet/sheetParts";
import { useCanApprove } from "@/hooks/useCanApprove";
import { fmtDate } from "@/lib/format";
import {
  approveCheck,
  cellState,
  checkFileUrl,
  createCheck,
  deleteCheck,
  deleteCheckFile,
  getCheck,
  rejectCheck,
  reviseCheck,
  submitCheck,
  updateCheck,
  uploadCheckFile,
  type CheckField,
  type CheckFile,
  type CheckFileSlot,
  type CheckUnit,
  type CheckValues,
  type LineCheck,
  type LineDetail,
} from "@/api/engChecksApi";

export const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
export const RULE = "1px solid hsl(var(--foreground))";
export const INPUT = "w-full h-9 px-2.5 text-sm bg-card border border-foreground/40 focus:border-foreground outline-none disabled:opacity-60";

const today = () => new Date().toISOString().slice(0, 10);
const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

const FieldInput: React.FC<{ field: CheckField; value: string | number | undefined; disabled: boolean; onChange: (v: string) => void }> = ({ field, value, disabled, onChange }) => {
  const v = value === undefined || value === null ? "" : String(value);
  if (field.kind === "choice") {
    return (
      <select value={v} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={INPUT}>
        <option value="">Choose…</option>
        {(field.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  if (field.kind === "passfail") {
    return (
      <div className="flex h-9" style={{ border: "1px solid hsl(var(--foreground) / 0.4)" }}>
        {(["Pass", "Fail"] as const).map((o) => (
          <button
            key={o}
            type="button"
            disabled={disabled}
            onClick={() => onChange(v === o ? "" : o)}
            className={`flex-1 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors disabled:cursor-not-allowed ${
              v === o ? (o === "Pass" ? "bg-primary/10 text-primary" : "bg-destructive/10 text-destructive") : "text-muted-foreground hover:bg-foreground/5"
            }`}
            aria-pressed={v === o}
          >
            {o}
          </button>
        ))}
      </div>
    );
  }
  return (
    <div className="relative">
      <input
        type={field.kind === "number" ? "number" : field.kind === "date" ? "date" : "text"}
        step="any"
        value={v}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT} ${field.kind === "number" ? "font-heading tabular-nums" : ""} ${field.unit ? "pr-12" : ""}`}
      />
      {field.unit && <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-heading text-[0.625rem] text-muted-foreground">{field.unit}</span>}
    </div>
  );
};

// A file of the check: an image shows as a thumbnail (loaded with the sign-in header), anything else as its name.
const FileTile: React.FC<{ file: CheckFile; canRemove: boolean; onRemove: () => void }> = ({ file, canRemove, onRemove }) => {
  const [url, setUrl] = useState<string | null>(null);
  const isImage = file.mimeType.startsWith("image/");
  useEffect(() => {
    let gone = false;
    let made: string | null = null;
    if (isImage) checkFileUrl(file.id).then((u) => (gone ? URL.revokeObjectURL(u) : setUrl((made = u)))).catch(() => {});
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [file.id, isImage]);
  const open = async () => {
    try {
      const u = url || (await checkFileUrl(file.id));
      window.open(u, "_blank", "noopener");
    } catch {
      toast.error("Couldn't open the file.");
    }
  };
  return (
    <div className="relative w-28" style={{ border: "1px solid hsl(var(--foreground) / 0.25)" }}>
      <button type="button" onClick={open} className="block w-full h-20 bg-foreground/5 overflow-hidden" title={file.fileName}>
        {isImage ? (
          url ? <img src={url} alt={file.fileName} className="w-full h-full object-cover" /> : <Loader2 size={14} className="mx-auto animate-spin text-muted-foreground" />
        ) : (
          <FileText size={22} className="mx-auto text-muted-foreground" />
        )}
      </button>
      <div className="px-1.5 py-1">
        <p className="text-[0.6875rem] text-foreground truncate" title={file.fileName}>{file.fileName}</p>
        <p className="font-heading text-[0.5625rem] tabular-nums text-muted-foreground">{sizeText(file.size)}</p>
      </div>
      {canRemove && (
        <button type="button" onClick={onRemove} className="absolute top-1 right-1 w-6 h-6 inline-flex items-center justify-center bg-card border border-foreground/30 text-muted-foreground hover:text-destructive" title="Remove file">
          <Trash2 size={11} />
        </button>
      )}
    </div>
  );
};

const SlotBlock: React.FC<{ slot: CheckFileSlot; files: CheckFile[]; canUpload: boolean; uploadNote: string | null; onUpload: (f: File) => Promise<void>; onRemove: (id: number) => void }> = ({ slot, files, canUpload, uploadNote, onUpload, onRemove }) => {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    try {
      for (const f of Array.from(list)) await onUpload(f);
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = "";
    }
  };
  return (
    <div>
      <div className="flex items-center gap-2 mb-2">
        <p className={LBL}>
          {slot.label}
          {slot.required && <span className="text-destructive"> *</span>}
          <span className="tabular-nums"> · {files.length}</span>
        </p>
        <span className="flex-1" />
        {canUpload && (
          <>
            <input ref={ref} type="file" multiple accept={slot.accept === "image" ? "image/*" : "image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv"} className="hidden" onChange={(e) => pick(e.target.files)} />
            <button type="button" onClick={() => ref.current?.click()} disabled={busy} className={`${KEY_LINE} h-8 px-3`}>
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />} {slot.accept === "image" ? "Add images" : "Add files"}
            </button>
          </>
        )}
      </div>
      {files.length ? (
        <div className="flex flex-wrap gap-2">
          {files.map((f) => <FileTile key={f.id} file={f} canRemove={canUpload} onRemove={() => onRemove(f.id)} />)}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{uploadNote || "None yet."}</p>
      )}
    </div>
  );
};

export const CheckDialog: React.FC<{
  detail: LineDetail;
  unit: CheckUnit;
  check: LineCheck;
  rights: { canCreate: boolean; canEdit: boolean; canDelete: boolean };
  onClose: () => void;
}> = ({ detail, unit, check, rights, onClose }) => {
  const qc = useQueryClient();
  const cell = unit.checks[check.checkTypeId];
  const [checkId, setCheckId] = useState<number | null>(cell?.id ?? null);
  const { data: record, isLoading, refetch } = useQuery({
    queryKey: ["eng-check", checkId],
    queryFn: () => getCheck(checkId as number),
    enabled: checkId != null,
  });

  const [date, setDate] = useState(today());
  const [values, setValues] = useState<CheckValues>({});
  const [remarks, setRemarks] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [decision, setDecision] = useState<"revision" | "reject" | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!record) return;
    setDate(String(record.checkDate).slice(0, 10));
    setValues(record.values || {});
    setRemarks(record.remarks || "");
    setDirty(false);
  }, [record]);

  const status = record?.status ?? (checkId ? cell?.status : undefined);
  const editableNow = !checkId ? rights.canCreate : (status === "Draft" || status === "Rejected") && rights.canEdit;
  const canAct = useCanApprove("eng-check", checkId ?? undefined, status === "Pending");
  const state = cellState(record ? { id: record.id, status: record.status, outcome: record.outcome, checkDate: record.checkDate, fileCount: record.files.length } : cell, true);
  const order = detail.checks.findIndex((c) => c.checkTypeId === check.checkTypeId) + 1;

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["eng-check-line", detail.boq.boqId, detail.line.activityId] });
    await qc.invalidateQueries({ queryKey: ["eng-check-boqs"] });
    if (checkId) await refetch();
  };

  const run = async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label);
    try {
      await fn();
      if (done) toast.success(done);
      await refresh();
      return true;
    } catch (e: any) {
      toast.error(e?.message || "Something went wrong.");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const body = () => ({ checkDate: date, values, remarks: remarks.trim() || null });
  // Saves the form (creating the draft the first time) and returns the check's id.
  const save = async (): Promise<number> => {
    if (!checkId) {
      const r = await createCheck(unit.id, check.checkTypeId, body());
      setCheckId(r.id);
      setDirty(false);
      return r.id;
    }
    if (dirty) await updateCheck(checkId, body());
    setDirty(false);
    return checkId;
  };

  const onSave = () => run("save", () => save(), "Saved as draft");
  const onSubmit = () =>
    run("submit", async () => {
      const id = await save();
      await submitCheck(id);
    }, "Sent for approval");
  const onDelete = () => {
    if (!checkId) return;
    run("delete", () => deleteCheck(checkId), "Draft deleted").then((ok) => ok && onClose());
  };
  const onUpload = async (slotKey: string, file: File) => {
    try {
      const id = await save();
      await uploadCheckFile(id, slotKey, file);
      await refresh();
    } catch (e: any) {
      toast.error(`${file.name}: ${e?.message || "upload failed"}`);
    }
  };
  const onRemoveFile = (id: number) => run("file", () => deleteCheckFile(id));
  const onApprove = () => run("approve", () => approveCheck(checkId as number), "Check approved");
  const onDecide = () => {
    if (!checkId || !decision) return;
    const fn = decision === "revision" ? () => reviseCheck(checkId, note.trim()) : () => rejectCheck(checkId, note.trim());
    run("decide", fn, decision === "revision" ? "Sent back for revision" : "Check rejected").then((ok) => {
      if (ok) {
        setDecision(null);
        setNote("");
      }
    });
  };

  const setValue = (key: string, v: string) => {
    setValues((cur) => {
      const next = { ...cur };
      if (v === "") delete next[key];
      else next[key] = v;
      return next;
    });
    setDirty(true);
  };

  const files = record?.files ?? [];
  const lastSendBack = [...(record?.history ?? [])].reverse().find((h) => h.status === "Rejected");

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sheet-frame max-w-2xl max-h-[90vh] overflow-y-auto" style={{ margin: 0 }}>
        <DialogHeader>
          <div className="pb-3" style={{ borderBottom: RULE }}>
            <p className={LBL}>
              {detail.boq.boqNo} · {detail.line.activityName} · check {order} of {detail.checks.length}
            </p>
            <div className="flex items-center gap-3 mt-1">
              <DialogTitle className="font-heading text-lg font-bold tracking-tight">{check.name} · {unit.label}</DialogTitle>
              <span className="flex-1" />
              {checkId ? <SheetMark text={state.word} tone={state.tone === "none" ? "draft" : state.tone} /> : <SheetMark text="New" tone="draft" />}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {[detail.boq.projectName, detail.boq.blockName, detail.boq.floorNo ? `Floor ${detail.boq.floorNo}` : null].filter(Boolean).join(" · ")}
            </p>
          </div>
        </DialogHeader>

        {checkId && isLoading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="space-y-5">
            {record?.status === "Rejected" && lastSendBack && (
              <div className="px-3 py-2.5 text-sm bg-destructive/10" style={{ border: "1px solid hsl(var(--destructive))" }}>
                <p className={`${LBL} text-destructive`}>{record.outcome === "Revision" ? "Sent back for revision" : "Rejected"} · {fmtDate(lastSendBack.at)}{lastSendBack.by ? ` · ${lastSendBack.by}` : ""}</p>
                <p className="text-foreground mt-1">{lastSendBack.note}</p>
                {editableNow && <p className="text-xs text-muted-foreground mt-1">Correct it and submit again.</p>}
              </div>
            )}

            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
              <label className="block">
                <span className={LBL}>Check date <span className="text-destructive">*</span></span>
                <input type="date" value={date} disabled={!editableNow} onChange={(e) => { setDate(e.target.value); setDirty(true); }} className={`${INPUT} mt-1 font-heading tabular-nums`} />
              </label>
              {check.fields.map((f) => (
                <label key={f.key} className="block">
                  <span className={LBL}>
                    {f.label}
                    {f.required && <span className="text-destructive"> *</span>}
                  </span>
                  <div className="mt-1">
                    <FieldInput field={f} value={values[f.key]} disabled={!editableNow} onChange={(v) => setValue(f.key, v)} />
                  </div>
                </label>
              ))}
            </div>

            <label className="block">
              <span className={LBL}>Remarks</span>
              <textarea value={remarks} disabled={!editableNow} maxLength={1000} rows={2} onChange={(e) => { setRemarks(e.target.value); setDirty(true); }} className={`${INPUT} h-auto py-2 mt-1`} />
            </label>

            {check.files.length > 0 && (
              <div className="space-y-4 pt-4" style={{ borderTop: "1px solid hsl(var(--foreground) / 0.15)" }}>
                {check.files.map((slot) => (
                  <div key={slot.key}>
                    <SlotBlock
                      slot={slot}
                      files={files.filter((f) => f.slotKey === slot.key)}
                      canUpload={editableNow && (checkId ? rights.canEdit : rights.canCreate)}
                      uploadNote={!editableNow && !files.length ? "None." : null}
                      onUpload={(f) => onUpload(slot.key, f)}
                      onRemove={onRemoveFile}
                    />
                  </div>
                ))}
              </div>
            )}

            {(record?.history?.length ?? 0) > 0 && (
              <div className="pt-4" style={{ borderTop: "1px solid hsl(var(--foreground) / 0.15)" }}>
                <p className={`${LBL} mb-2`}>History</p>
                <div className="space-y-1">
                  {record!.history.map((h, i) => (
                    <p key={i} className="text-xs text-foreground">
                      <span className={`font-semibold ${h.status === "Rejected" ? "text-destructive" : ""}`}>{h.status === "Pending" ? "Submitted" : h.status === "Rejected" ? "Sent back" : h.status}</span>
                      <span className="text-muted-foreground font-heading tabular-nums">{" · "}{fmtDate(h.at)}{h.by ? ` · ${h.by}` : ""}</span>
                      {h.note ? `: ${h.note}` : ""}
                    </p>
                  ))}
                </div>
              </div>
            )}

            {status === "Pending" && canAct && decision && (
              <div className="space-y-2">
                <p className={LBL}>{decision === "revision" ? "What needs correcting" : "Why it failed"}</p>
                <textarea autoFocus value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} className={`${INPUT} h-auto py-2`} />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-4" style={{ borderTop: RULE }}>
              {checkId && status === "Draft" && rights.canDelete && (
                <button type="button" onClick={onDelete} disabled={!!busy} className={`${KEY_RED} h-9 px-4`}>Delete draft</button>
              )}
              <span className="flex-1" />
              {status === "Pending" && !canAct && <p className="text-xs text-muted-foreground">Waiting for approval.</p>}
              {status === "Approved" && <p className="text-xs text-muted-foreground">Approved — {order < detail.checks.length ? `${detail.checks[order].name} is open for this ${detail.line.unitName?.toLowerCase() || "line"}.` : "the last check is done."}</p>}
              {status === "Pending" && canAct && !decision && (
                <>
                  <button type="button" onClick={() => setDecision("reject")} disabled={!!busy} className={`${KEY_RED} h-9 px-4`}>Reject</button>
                  <button type="button" onClick={() => setDecision("revision")} disabled={!!busy} className={`${KEY_LINE} h-9 px-4`}>Send for revision</button>
                  <button type="button" onClick={onApprove} disabled={!!busy} className={`${KEY_INK} h-9 px-5`}>{busy === "approve" ? "Approving…" : "Approve"}</button>
                </>
              )}
              {status === "Pending" && canAct && decision && (
                <>
                  <button type="button" onClick={() => { setDecision(null); setNote(""); }} disabled={!!busy} className={`${KEY_LINE} h-9 px-4`}>Cancel</button>
                  <button type="button" onClick={onDecide} disabled={!!busy || !note.trim()} className={`${decision === "reject" ? KEY_RED : KEY_INK} h-9 px-5`}>
                    {decision === "revision" ? "Send back" : "Reject check"}
                  </button>
                </>
              )}
              {editableNow && (
                <>
                  <button type="button" onClick={onSave} disabled={!!busy || (!!checkId && !dirty)} className={`${KEY_LINE} h-9 px-4`}>{busy === "save" ? "Saving…" : "Save draft"}</button>
                  <button type="button" onClick={onSubmit} disabled={!!busy} className={`${KEY_INK} h-9 px-5`}>{busy === "submit" ? "Submitting…" : status === "Rejected" ? "Submit again" : "Submit for approval"}</button>
                </>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
