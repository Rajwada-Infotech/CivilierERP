import React, { useEffect, useState } from "react";
import { FileText } from "lucide-react";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { FormField } from "./parts";
import type { ApprovalReviewState } from "./useApprovalReview";

// An engineering check (Engineering → Progress), approved here: where it sits, its readings, its files, and the
// checks before and after it on the same unit. Data from GET /api/eng-checks/:id (the inbox review route).
type Reading = { label: string; kind: string; unit: string | null; required: boolean; value: string | number | null };
type ReviewFile = { id: number; fileName: string; mimeType: string; size: number };
type Step = { name: string; status: string | null; current: boolean };
export type EngCheckReview = {
  id: number;
  status: string;
  checkName: string;
  order: number;
  of: number;
  checkDate: string | null;
  remarks: string | null;
  boqNo: string | null;
  place: string;
  activityName: string | null;
  unitLabel: string | null;
  unitType: string | null;
  readings: Reading[];
  files: { label: string; required: boolean; items: ReviewFile[] }[];
  steps: Step[];
};

const LBL = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";

// One file: an image shows as a thumbnail, anything else as its name; both open in a new tab.
const FileTile: React.FC<{ checkId: number; f: ReviewFile }> = ({ checkId, f }) => {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    fetchWithAuth(`/api/eng-checks/${checkId}/files/${f.id}`)
      .then((r) => (r.ok ? r.blob() : Promise.reject()))
      .then((b) => {
        made = URL.createObjectURL(b);
        if (live) setUrl(made);
      })
      .catch(() => {});
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [checkId, f.id]);
  const isImage = /^image\//i.test(f.mimeType);
  return (
    <a
      href={url ?? undefined}
      target="_blank"
      rel="noreferrer"
      title={f.fileName}
      className={`block border border-foreground/25 hover:border-foreground ${url ? "" : "pointer-events-none opacity-60"}`}
    >
      {isImage && url ? (
        <img src={url} alt={f.fileName} className="w-28 h-20 object-cover block" />
      ) : (
        <span className="flex items-center gap-1.5 w-28 h-20 px-2 text-xs text-foreground">
          <FileText size={14} className="shrink-0" /> <span className="truncate">{f.fileName}</span>
        </span>
      )}
    </a>
  );
};

const showValue = (r: Reading) => {
  if (r.value == null || r.value === "") return null;
  if (r.kind === "passfail") return <span className={r.value === "Fail" ? "text-destructive font-semibold" : "font-semibold"}>{r.value}</span>;
  if (r.kind === "number") return <span className="font-heading tabular-nums">{Number(r.value).toLocaleString("en-IN")}{r.unit ? ` ${r.unit}` : ""}</span>;
  return String(r.value);
};

export function ReviewEngCheck({ r }: { r: ApprovalReviewState }) {
  const { item, detail, loadingDetail, detailFailed } = r;
  if (item.Module !== "eng-check") return null;
  const c = (detail as { engCheck?: EngCheckReview } | null)?.engCheck;
  if (loadingDetail) return <div className="h-40 bg-muted animate-pulse" />;
  if (detailFailed || !c) return <p className="text-xs text-muted-foreground">Couldn't load the check — showing the summary only.</p>;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
        <FormField label="BOQ" value={c.boqNo} />
        <FormField label="Activity" value={c.activityName} />
        <FormField label="Unit" value={c.unitLabel} accent />
        <FormField label="Check" value={`${c.checkName} · ${c.order} of ${c.of}`} accent />
        <FormField label="Check date" value={c.checkDate ? new Date(c.checkDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : null} />
        <FormField label="Project" value={c.place || null} />
        {c.unitType && <FormField label="Type" value={c.unitType} />}
      </div>

      <div>
        <p className={`${LBL} mb-2`}>Readings</p>
        {c.readings.length === 0 ? (
          <p className="text-xs text-muted-foreground">This check has no readings.</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {c.readings.map((x) => <FormField key={x.label} label={`${x.label}${x.required ? "" : " · optional"}`} value={showValue(x)} />)}
          </div>
        )}
        {c.remarks && <p className="text-xs text-foreground mt-2.5"><span className={LBL}>Remarks</span> · {c.remarks}</p>}
      </div>

      {c.files.length > 0 && (
        <div className="space-y-3">
          <p className={LBL}>Files</p>
          {c.files.map((slot) => (
            <div key={slot.label}>
              <p className="text-xs font-semibold text-foreground mb-1.5">
                {slot.label}
                <span className="font-normal text-muted-foreground"> · {slot.items.length ? `${slot.items.length} attached` : slot.required ? "missing" : "none"}</span>
              </p>
              {slot.items.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {slot.items.map((f) => <FileTile key={f.id} checkId={c.id} f={f} />)}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div>
        <p className={`${LBL} mb-2`}>Checks on this unit</p>
        <ol className="border border-foreground/25">
          {c.steps.map((s, i) => (
            <li key={s.name + i} className={`flex items-center gap-3 px-3 py-1.5 text-xs border-b border-foreground/10 last:border-0 ${s.current ? "bg-primary/10" : ""}`}>
              <span className="font-heading tabular-nums text-muted-foreground w-5">{i + 1}</span>
              <span className={`flex-1 ${s.current ? "font-semibold text-foreground" : "text-foreground"}`}>{s.name}{s.current ? " · this check" : ""}</span>
              <span className={`${LBL} ${s.status === "Rejected" ? "!text-destructive" : s.status === "Approved" ? "!text-foreground" : ""}`}>
                {s.status === "Pending" ? "Waiting" : s.status === "Rejected" ? "Sent back" : s.status || "Not started"}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
