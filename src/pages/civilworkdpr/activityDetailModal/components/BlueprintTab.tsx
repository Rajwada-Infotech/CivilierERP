import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, ImageOff, PenSquare, ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { usePageRights } from "@/hooks/usePageRights";
import { LayoutDrawingViewer, RoomLayoutStack } from "@/components/civilworkdpr/LayoutDrawings";
import { getRoomLayouts } from "@/api/layoutDrawingsApi";
import BlueprintAnnotationEditor from "../../BlueprintAnnotationEditor";
import { getBlueprintAnnotationHistory } from "@/api/dependencyActivityAssignmentApi";
import { fmtDateTime } from "../helpers";

// ── Blueprint tab ────────────────────────────────────────────────────────

// The drawings covering the room (Setup › Layout Drawings, closest first), a Mark up button for people who can edit
// Reporting or Work Done, and the activity's markup revisions.
export function BlueprintTab({ rungId, roomId, roomLabel }: { rungId: number; roomId: number; roomLabel: string }) {
  const reportingRights = usePageRights("civilworkdpr-activity-reporting");
  const workDoneRights = usePageRights("civilworkdpr-work-done");
  const canMarkup = reportingRights.canEdit || workDoneRights.canEdit;
  const [editorOpen, setEditorOpen] = useState(false);
  // The drawing shown below the list: the room's top one, or the one picked in the list.
  const [pickedId, setPickedId] = useState<number | null>(null);
  const { data: stack = [] } = useQuery({ queryKey: ["room-layouts", roomId], queryFn: () => getRoomLayouts(roomId), staleTime: 60_000 });
  const shownId = stack.some((d) => d.id === pickedId) ? pickedId : stack[0]?.id ?? null;
  const drawings = (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Layout drawings</p>
        {canMarkup && (
          <button
            type="button"
            onClick={() => setEditorOpen(true)}
            className="h-8 px-3 inline-flex items-center gap-1.5 border border-foreground text-foreground font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] hover:bg-muted transition-colors"
          >
            <PenSquare size={12} /> Mark up
          </button>
        )}
      </div>
      <RoomLayoutStack roomId={roomId} selectedId={shownId} onSelect={stack.length > 1 ? (d) => setPickedId(d.id) : undefined} />
      {shownId != null && <LayoutDrawingViewer key={shownId} id={shownId} />}
      {editorOpen && (
        <BlueprintAnnotationEditor rungId={rungId} roomId={roomId} roomLabel={roomLabel} editableContext="allocation" onClose={() => setEditorOpen(false)} />
      )}
    </div>
  );
  return (
    <div className="flex flex-col gap-5">
      {drawings}
      <BlueprintHistory rungId={rungId} roomId={roomId} />
    </div>
  );
}

export function BlueprintHistory({ rungId, roomId }: { rungId: number; roomId: number }) {
  const { data: history, isLoading } = useQuery({
    queryKey: ["blueprint-annotation-history", rungId, roomId],
    queryFn: () => getBlueprintAnnotationHistory(rungId, roomId, "allocation"),
  });
  const [revIndex, setRevIndex] = useState(0);
  const [zoom, setZoom] = useState(1);

  // Resets to the latest revision whenever a (different) blueprint's
  // history loads — never leaves the scrubber stuck mid-history from a
  // previously opened activity.
  useEffect(() => {
    if (history && history.length > 0) setRevIndex(history.length - 1);
  }, [history]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 size={20} className="animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!history || history.length === 0) {
    return (
      <div className="flex items-center gap-2 py-2">
        <ImageOff size={16} className="text-muted-foreground" />
        <p className="text-sm text-muted-foreground">No markup saved for this activity yet.</p>
      </div>
    );
  }

  const rev = history[revIndex];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setRevIndex((i) => Math.max(0, i - 1))}
            disabled={revIndex === 0}
            className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30"
          >
            <ChevronLeft size={13} />
          </button>
          <span className="text-xs font-heading font-semibold text-foreground px-1.5">
            Rev {rev.version} <span className="text-muted-foreground font-normal">of {history.length}</span>
          </span>
          <button
            type="button"
            onClick={() => setRevIndex((i) => Math.min(history.length - 1, i + 1))}
            disabled={revIndex === history.length - 1}
            className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30"
          >
            <ChevronRight size={13} />
          </button>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, z - 0.5))}
            disabled={zoom <= 1}
            className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30"
          >
            <ZoomOut size={13} />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3, z + 0.5))}
            disabled={zoom >= 3}
            className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-30"
          >
            <ZoomIn size={13} />
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-border bg-muted/10 overflow-auto max-h-[52vh]">
        {rev.thumbnailBase64 ? (
          <img
            src={`data:image/png;base64,${rev.thumbnailBase64}`}
            alt={`Blueprint revision ${rev.version}`}
            style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }}
            className="pointer-events-none block max-w-none" // keeps Edge's Visual Search button off it
          />
        ) : (
          <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">No preview for this revision.</div>
        )}
      </div>

      <p className="text-[0.6875rem] text-muted-foreground text-center">
        {rev.updatedBy ? `${rev.updatedBy} · ` : ""}
        {fmtDateTime(rev.updatedAt)}
      </p>
    </div>
  );
}
