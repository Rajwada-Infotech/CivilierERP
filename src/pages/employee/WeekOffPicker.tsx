// Flexible week off: the employee picks ONE week-off day for this week and next. Shown only when HR turned
// "Flexible Week Off" on in Employee Master. A week left unchosen has no week off; any other day off is leave.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarOff } from "lucide-react";
import { toast } from "sonner";
import { getPortalWeekOff, setPortalWeekOff } from "@/api/employeePortalApi";
import { Card, fmtDate, isViewOnly } from "./employeeUi";

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

export default function WeekOffPicker() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["ep-week-off"], queryFn: getPortalWeekOff, staleTime: 60_000 });
  const save = useMutation({
    mutationFn: setPortalWeekOff,
    onSuccess: (s) => {
      qc.setQueryData(["ep-week-off"], s);
      qc.invalidateQueries({ queryKey: ["ep-attendance"] });
      toast.success("Week off saved.");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!data?.flexible) return null;
  const today = data.today ?? "";
  const viewOnly = isViewOnly();

  return (
    <Card className="mb-6" title="My week off" right={<CalendarOff size={16} />}>
      <p className="text-sm text-muted-foreground mb-3">
        Choose <b>one</b> day off each week. If you don't choose, that week has no week off.
        Any other day you don't work counts as leave or absent.
      </p>
      <div className="space-y-3">
        {data.weeks.map((w, i) => {
          const locked = !!w.chosen && w.chosen < today;
          return (
            <div key={w.weekStart}>
              <div className="text-xs font-semibold mb-1.5">
                {i === 0 ? "This week" : "Next week"} · {fmtDate(w.weekStart)} – {fmtDate(w.weekEnd)}
                {w.chosen ? <span className="text-muted-foreground"> · chosen {WD[dow(w.chosen)]}</span> : <span className="text-muted-foreground"> · not chosen</span>}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {w.days.map((d) => {
                  const active = w.chosen === d;
                  const disabled = viewOnly || locked || d < today || save.isPending;
                  return (
                    <button key={d} type="button" disabled={disabled} aria-pressed={active}
                      onClick={() => !active && save.mutate(d)}
                      className={`px-2.5 py-1.5 text-xs font-semibold border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${active ? "bg-foreground text-background border-foreground" : "border-foreground/30 hover:bg-muted"}`}>
                      {WD[dow(d)]} {Number(d.slice(8))}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
