import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Package, UserRound, Link2, CalendarDays, Save } from "lucide-react";
import { dependencyAutoName } from "@/lib/dependencyAutoName";
import { TagCombobox } from "@/components/civilworkdpr/TagCombobox";
import { usePageRights } from "@/hooks/usePageRights";
import { updateAssignmentDetail, setActivityTag, getProgressLog, startDelayInfo, type ReportedAssignment } from "@/api/dependencyActivityAssignmentApi";
import { TimelineHint } from "@/components/civilworkdpr/TimelineHint";
import { fmtIstDateTime } from "@/lib/istTime";

// ── Overview tab ─────────────────────────────────────────────────────────

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground mb-0.5">{label}</p>
      <div className="text-sm text-foreground">{children}</div>
    </div>
  );
}

// "Developer" or "Contractor" on its own says nothing — show whose labour / material it is.
export function SourceValue({ source, name }: { source: string | null; name?: string | null }) {
  if (!source) return <>—</>;
  const kind = source.charAt(0) + source.slice(1).toLowerCase();
  return name ? (
    <span className="flex flex-col">
      <span className="text-foreground">{name}</span>
      <span className="text-[0.625rem] uppercase tracking-wide text-muted-foreground">{kind}</span>
    </span>
  ) : (
    <>{kind}</>
  );
}

export function OverviewTab({ row }: { row: ReportedAssignment }) {
  const queryClient = useQueryClient();
  const canTag = usePageRights("civilworkdpr-activity-reporting").canEdit;
  // Tag: pick one from the DPR Tag Master or type a new one — a new tag is saved to the Master on Save.
  const [tag, setTag] = useState(row.tagName ?? "");
  useEffect(() => setTag(row.tagName ?? ""), [row.tagName, row.rungId]);
  const tagMutation = useMutation({
    mutationFn: (name: string) => setActivityTag(row.rungId, name),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-activity-reporting"] });
      queryClient.invalidateQueries({ queryKey: ["dpr-tags"] });
      toast.success(tag.trim() ? "Tag saved." : "Tag cleared.");
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't save the tag."),
  });
  // Each remark is a new entry, so a second (third…) one the same day is just another "Add".
  const [remarks, setRemarks] = useState("");
  const { data: progressLog = [] } = useQuery({
    queryKey: ["activity-progress-log", row.rungId],
    queryFn: () => getProgressLog(row.rungId),
  });
  const remarkHistory = progressLog.filter((e) => !!e.remarks).slice(0, 8);
  const remarksMutation = useMutation({
    mutationFn: (next: string) => updateAssignmentDetail(row.rungId, { remarks: next.trim(), append: true }),
    onSuccess: () => {
      setRemarks("");
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-activity-reporting"] });
      queryClient.invalidateQueries({ queryKey: ["civilworkdpr-work-done-saved-flow"] });
      queryClient.invalidateQueries({ queryKey: ["activity-progress-log", row.rungId] });
      queryClient.invalidateQueries({ queryKey: ["activity-daily-log", row.rungId] });
      toast.success("Remark added");
    },
    onError: (err: any) => toast.error(err?.message || "Couldn't save the remarks."),
  });

  return (
    <div className="flex flex-col gap-5">
      {/* Auto Name — flat, room and activity, derived from the dependency; read-only */}
      <div>
        <p className="flex items-center gap-1.5 text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground mb-1">
          <Link2 size={11} /> Auto Name
        </p>
        <p className="rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-sm text-foreground select-text">
          {dependencyAutoName({ flatName: row.flatName, alias: row.alias, roomName: row.roomName, storey: row.storey, activityName: row.activityName }) || "—"}
        </p>
      </div>
      {/* Tag */}
      <div>
        <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground mb-1">Tag</p>
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <TagCombobox value={tag} onChange={setTag} disabled={!canTag} placeholder="Search or type a new tag…" />
          </div>
          {canTag && (
            <button
              type="button"
              disabled={tagMutation.isPending || tag.trim() === (row.tagName ?? "")}
              onClick={() => tagMutation.mutate(tag.trim())}
              className="shrink-0 px-3 py-2.5 rounded-lg text-xs font-semibold bg-foreground text-card hover:opacity-90 disabled:opacity-40 transition-opacity"
            >
              {tagMutation.isPending ? "Saving…" : "Save tag"}
            </button>
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <Field label="Engineer">
          <span className="flex items-center gap-1.5">
            <UserRound size={13} className="text-muted-foreground" />
            {row.engineerNames || <span className="italic text-muted-foreground">No engineer</span>}
          </span>
        </Field>
        <Field label="Start Date">
          <span className="flex items-center gap-1.5">
            <CalendarDays size={13} className="text-muted-foreground" />
            {row.startDate ? new Date(row.startDate).toLocaleDateString("en-IN") : "—"}
          </span>
          {(() => {
            const delay = startDelayInfo(row.startDate, row.firstReportedAt);
            if (!delay) return null;
            return (
              <span
                className={`mt-1 inline-flex items-center px-1.5 py-0.5 rounded-full text-[0.625rem] font-medium ${
                  delay.tone === "on-time"
                    ? "bg-primary/10 text-foreground"
                    : "bg-primary/10 text-foreground"
                }`}
              >
                {delay.label}
              </span>
            );
          })()}
        </Field>
        <Field label="End Date">{row.endDate ? new Date(row.endDate).toLocaleDateString("en-IN") : "—"}</Field>
        <Field label="Days">
          {row.days ?? "—"}
          <TimelineHint status={row.status} startDate={row.startDate} days={row.days} endDate={row.endDate} className="mt-1" />
        </Field>
        <Field label="Labour Source"><SourceValue source={row.labourSource} name={row.labourSourceName} /></Field>
        <Field label="Material Source"><SourceValue source={row.materialSource} name={row.materialSourceName} /></Field>
      </div>

      {row.description && <Field label="Description">{row.description}</Field>}

      <Field label={`Materials · ${row.materials.length}`}>
        {row.materials.length === 0 ? (
          <span className="text-muted-foreground text-xs">None linked</span>
        ) : (
          <div className="flex flex-col gap-1 mt-1">
            {row.materials.map((m, i) => (
              <span key={i} className="flex items-center gap-1.5 text-xs">
                <Package size={11} className="text-muted-foreground shrink-0" />
                {m.name}
                <span className="text-muted-foreground">
                  · {m.quantity}
                  {m.uom ? ` ${m.uom}` : ""}
                </span>
              </span>
            ))}
          </div>
        )}
      </Field>

      <div>
        <p className="text-[0.625rem] font-heading uppercase tracking-wider text-muted-foreground mb-1">Remarks</p>
        <textarea
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
          rows={3}
          placeholder="Add a note about this activity…"
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:border-foreground resize-none"
        />
        <div className="flex items-center justify-end gap-2 mt-1.5">
          {remarksMutation.isPending && <Loader2 size={11} className="animate-spin text-muted-foreground" />}
          <button
            type="button"
            onClick={() => remarksMutation.mutate(remarks)}
            disabled={!remarks.trim() || remarksMutation.isPending}
            className="flex items-center gap-1.5 px-3 py-1 bg-foreground text-card text-[0.6875rem] font-heading font-semibold disabled:opacity-50 transition-colors"
          >
            <Save size={11} /> Add remark
          </button>
        </div>
        {remarkHistory.length > 0 && (
          <div className="mt-2 rounded-lg border border-border bg-background/60 divide-y divide-border/60 max-h-44 overflow-y-auto">
            {remarkHistory.map((e) => (
              <div key={e.id} className="px-3 py-1.5 text-[0.6875rem]">
                <p className="text-foreground/90 whitespace-pre-wrap break-words">{e.remarks}</p>
                <p className="text-muted-foreground/80 truncate">
                  {e.loggedBy || "—"} ·{" "}
                  {fmtIstDateTime(e.loggedAt, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
