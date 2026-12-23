// The activity detail modal: the shell and its tab bar live here; each tab, and the helpers they
// share, are in ./activityDetailModal/ (helpers.ts, components/).
import { useEffect, useMemo, useRef, useState } from "react";
import ActivityCommentsTab from "./ActivityCommentsTab";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { X, Camera as CameraIcon, Activity as ActivityIcon, ScanLine, Users2, ListChecks, History, CalendarClock, MessageSquare, type LucideIcon } from "lucide-react";
import { getRoomLayouts } from "@/api/layoutDrawingsApi";
import { getActivityPhotos, getBlueprintAnnotation, type ReportedAssignment } from "@/api/dependencyActivityAssignmentApi";
import { AssignmentStatusSelect } from "@/components/civilworkdpr/AssignmentStatusSelect";
import { QcBadge, AttemptBadge } from "@/components/civilworkdpr/QcBadge";
import { useOverlayBackClose } from "@/hooks/useOverlayBackClose";
import { useAuth } from "@/contexts/AuthContext";
import { isSuperAdminRole } from "@/contexts/auth.utils";
import type { DetailTab } from "./activityDetailModal/helpers";
import { PhotosTab } from "./activityDetailModal/components/PhotosTab";
import { BlueprintTab } from "./activityDetailModal/components/BlueprintTab";
import { AttendanceTab } from "./activityDetailModal/components/AttendanceTab";
import { CheckpointsTab } from "./activityDetailModal/components/CheckpointsTab";
import { OverviewTab } from "./activityDetailModal/components/OverviewTab";
import { ProgressDragBar } from "./activityDetailModal/components/ProgressDragBar";
import { HistoryTab } from "./activityDetailModal/components/HistoryTab";
import { DailyLogTab } from "./activityDetailModal/components/DailyLogTab";
import { RestoreCancelledButton } from "./activityDetailModal/components/RestoreCancelledButton";

// ── Modal shell ──────────────────────────────────────────────────────────

const TABS: Array<{ id: DetailTab; label: string; icon: LucideIcon }> = [
  { id: "overview", label: "Overview", icon: ActivityIcon },
  { id: "blueprint", label: "Blueprint", icon: ScanLine },
  { id: "photos", label: "Photos", icon: CameraIcon },
  { id: "attendance", label: "Attendance", icon: Users2 },
  { id: "checkpoints", label: "Checkpoints", icon: ListChecks },
  { id: "daily-log", label: "Daily Log", icon: CalendarClock },
  { id: "comments", label: "Comments", icon: MessageSquare },
  { id: "history", label: "History", icon: History },
];

export default function ActivityDetailModal({
  row,
  initialTab = "overview",
  onClose,
}: {
  row: ReportedAssignment;
  initialTab?: DetailTab;
  onClose: () => void;
}) {
  useOverlayBackClose(onClose);
  const backdropDown = useRef(false);
  const [tab, setTab] = useState<DetailTab>(initialTab);
  const { currentUser } = useAuth();
  const canRestore = isSuperAdminRole(currentUser?.role) && row.status === "CANCELLED";

  const { data: annotation } = useQuery({
    queryKey: ["blueprint-annotation", row.rungId, row.roomId, "allocation"],
    queryFn: () => getBlueprintAnnotation(row.rungId, row.roomId as number, "allocation"),
    enabled: row.roomId != null,
  });
  const { data: photos } = useQuery({
    queryKey: ["activity-photos", row.rungId],
    queryFn: () => getActivityPhotos(row.rungId),
  });
  const { data: roomLayouts = [] } = useQuery({
    queryKey: ["room-layouts", row.roomId],
    queryFn: () => getRoomLayouts(row.roomId as number),
    enabled: row.roomId != null,
  });

  const hasBlueprint = row.roomId != null && (!!annotation || roomLayouts.length > 0);
  const photoCount = (photos?.before.length ?? 0) + (photos?.after.length ?? 0);

  const visibleTabs = useMemo(
    () =>
      TABS.filter((t) => t.id !== "blueprint" || hasBlueprint)
        .filter((t) => t.id !== "history" || row.attemptNo > 1),
    [hasBlueprint, row.attemptNo],
  );

  // Lock the page behind while the popup is open, so the wheel scrolls only the popup.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  return createPortal(
    // A click on the dimmed backdrop closes it — only when the press also started there, so a text selection
    // dragged out of the modal doesn't close it.
    <div
      className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center p-4 overscroll-contain"
      onMouseDown={(e) => { backdropDown.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (backdropDown.current && e.target === e.currentTarget) onClose(); backdropDown.current = false; }}
    >
      <div
        className="sheet-frame w-full max-w-6xl max-h-[94dvh] overflow-hidden flex flex-col bg-card"
        style={{ margin: 0, border: "1.5px solid hsl(var(--foreground))", boxShadow: "6px 6px 0 hsl(var(--foreground) / 0.12)" }}
      >
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-4 py-3.5 shrink-0" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
          <div className="min-w-0">
            <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Activity</p>
            <h3 className="font-heading text-lg font-bold tracking-tight text-foreground mt-1 break-words">{row.activityName}</h3>
            {row.scopePath && <p className="text-xs text-muted-foreground mt-0.5 break-words">{row.scopePath}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <QcBadge qcStatus={row.qcStatus} />
            <AttemptBadge attemptNo={row.attemptNo} />
            {canRestore && <RestoreCancelledButton row={row} onClose={onClose} />}
            <AssignmentStatusSelect rungId={row.rungId} status={row.status} resumed={!!row.resumedAt} />
            <button onClick={onClose} aria-label="Close" className="p-1 text-muted-foreground hover:text-foreground transition-colors">
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="flex flex-col flex-1 min-h-0">
          <div className="overflow-hidden flex flex-col flex-1 min-h-0">
            {/* Six tabs' worth of icon+label never fit a phone's width — this
                used to just overflow the flex row silently (no scrollbar, no
                affordance), clipping "Daily Log"/"History" off-screen with
                no way to reach them. overflow-x-auto + shrink-0 makes it a
                swipeable strip instead; thin-scroll keeps the scrollbar from
                looking like a stray horizontal rule when it does show. */}
            <div className="flex items-center gap-1 px-4 pt-3 border-b border-border shrink-0 overflow-x-auto thin-scroll">
              {visibleTabs.map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`flex items-center gap-1.5 px-3 py-2 text-xs font-heading font-semibold border-b-2 transition-colors shrink-0 whitespace-nowrap focus:outline-none focus-visible:bg-primary/10 ${
                      active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Icon size={13} />
                    {t.label}
                    {t.id === "photos" && photoCount > 0 && (
                      <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 font-heading text-[0.5625rem] font-bold tabular-nums bg-foreground text-card">
                        {photoCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-4">
              {tab === "overview" && <OverviewTab row={row} />}
              {tab === "blueprint" && row.roomId != null && <BlueprintTab rungId={row.rungId} roomId={row.roomId} roomLabel={row.scopePath || row.roomName || ""} />}
              {tab === "photos" && <PhotosTab rungId={row.rungId} />}
              {tab === "attendance" && <AttendanceTab rungId={row.rungId} />}
              {tab === "checkpoints" && <CheckpointsTab rungId={row.rungId} />}
              {tab === "daily-log" && <DailyLogTab rungId={row.rungId} />}
              {tab === "comments" && <ActivityCommentsTab rungId={row.rungId} />}
              {tab === "history" && <HistoryTab rungId={row.rungId} />}
            </div>

            <ProgressDragBar row={row} />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
