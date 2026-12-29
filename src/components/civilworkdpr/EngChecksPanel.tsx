// Civil Work DPR's read-only view of Engineering's checks (Engineering → Checking) — every project the user can see, or
// the one picked: each approved BOQ line that has checks, and per check how many of its units are approved, waiting or
// sent back. Checks are raised and approved in Engineering, not here.
import React from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { getCheckSummary } from "@/api/engChecksApi";
import { usePageRights } from "@/hooks/usePageRights";

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const RULE = "1px solid hsl(var(--foreground))";

export const EngChecksPanel: React.FC<{ projectId?: number | null; projectName?: string | null }> = ({ projectId, projectName }) => {
  const canOpen = usePageRights("engineering-checking").canView;
  const { data: lines = [], isLoading, error } = useQuery({ queryKey: ["eng-check-summary", projectId ?? null], queryFn: () => getCheckSummary(projectId) });

  if (!isLoading && !error && lines.length === 0) return null;

  return (
    <div className="bg-card" style={{ border: RULE }}>
      <div className="px-4 py-3 flex flex-wrap items-baseline gap-2.5" style={{ borderBottom: RULE }}>
        <span className={HEAD}>Engineering checks</span>
        <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">{isLoading ? "…" : lines.length}</span>
        <span className="text-xs text-muted-foreground">from approved BOQs{projectName ? ` of ${projectName}` : ""} · read-only</span>
      </div>
      {isLoading ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">Loading…</p>
      ) : error ? (
        <p className="px-4 py-4 text-sm text-destructive">{(error as Error).message}</p>
      ) : (
        lines.map((l) => (
          <div key={`${l.boqId}-${l.activityId}`} className="px-4 py-3 border-b border-foreground/10 last:border-0">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="text-sm font-semibold text-foreground">{l.activityName}</span>
              <span className="text-xs text-muted-foreground">
                {l.boqNo}
                {!projectId && l.projectName ? ` · ${l.projectName}` : ""}
                {l.blockName ? ` · ${l.blockName}` : ""}
                {l.floorNo ? ` · Floor ${l.floorNo}` : ""} · <span className="font-heading tabular-nums">{l.units}</span> unit{l.units === 1 ? "" : "s"}
              </span>
              <span className="flex-1" />
              {canOpen && (
                <Link to={`/engineering/checking?boq=${l.boqId}&activity=${l.activityId}`} className="text-xs text-muted-foreground underline hover:text-foreground">Open in Checking</Link>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5">
              {l.checks.map((c) => (
                <div key={c.checkTypeId} className="min-w-[7.5rem]">
                  <p className={LBL}>{c.name}</p>
                  <p className="font-heading text-xs tabular-nums text-foreground">
                    <span className={c.approved === l.units ? "text-primary" : ""}>{c.approved} / {l.units}</span>
                    {c.pending ? <span className="text-muted-foreground"> · {c.pending} waiting</span> : null}
                    {c.sentBack ? <span className="text-destructive"> · {c.sentBack} sent back</span> : null}
                  </p>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
};
