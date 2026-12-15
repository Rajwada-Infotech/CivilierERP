// Flexible week off: the employee picks ONE week-off day for this week and next. Shown only when HR turned
// "Flexible Week Off" on in Employee Master. A week left unchosen has no week off; any other day off is leave.
import { useState } from "react";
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
  const [pick, setPick] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: setPortalWeekOff,
    onSuccess: (s) => {
      qc.setQueryData(["ep-week-off"], s);
      qc.invalidateQueries({ queryKey: ["ep-attendance"] });
      setPick({});
      toast.success("Week off saved.");
    },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!data?.flexible) return null;
  const today = data.today ?? "";
  const viewOnly = isViewOnly();
  const blocked = data.blocked ?? {};

  return (
    <Card className="mb-6" title="My week off" right={<CalendarOff size={16} className="text-muted-foreground" />}>
      <div className="px-4 py-4 space-y-5">
        <p className="text-sm text-muted-foreground">
          Pick <b className="text-foreground">one</b> day off each week, then Submit. A week with no pick has no week off, and any other day
          you don't work counts as leave or absent.
        </p>
        {viewOnly && <p className="text-xs border border-dashed border-foreground/30 px-3 py-2">Preview: only the employee can choose.</p>}
        {data.weeks.map((w, i) => {
          const locked = w.locked ?? (!!w.chosen && w.chosen < today); // server: worked on the chosen day → not used, still movable
          const sel = pick[w.weekStart] ?? w.chosen;
          const changed = !!pick[w.weekStart] && pick[w.weekStart] !== w.chosen;
          return (
            <div key={w.weekStart}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-2">
                <span className="text-sm font-semibold">{i === 0 ? "This week" : "Next week"}
                  <span className="font-normal text-muted-foreground"> · {fmtDate(w.weekStart)} – {fmtDate(w.weekEnd)}</span></span>
                <span className={`text-xs font-semibold ${w.chosen ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}`}>
                  {w.chosen ? `Week off: ${WD[dow(w.chosen)]}, ${fmtDate(w.chosen)}` : "Not chosen yet"}
                </span>
              </div>
              <div className="grid grid-cols-7 gap-1.5 sm:gap-2">
                {w.days.map((d) => {
                  const active = sel === d;
                  const reason = locked ? "This week's week off is already used" : blocked[d];
                  const disabled = viewOnly || !!reason || save.isPending;
                  return (
                    <button key={d} type="button" disabled={disabled && !active} aria-pressed={active}
                      title={reason ?? (active ? "Selected" : "Select as week off")}
                      onClick={() => !disabled && setPick((p) => ({ ...p, [w.weekStart]: d }))}
                      className={`flex flex-col items-center justify-center rounded-md border py-2 sm:py-2.5 min-h-[3.25rem] transition-colors
                        ${active ? "bg-foreground text-background border-foreground" : "border-foreground/20 hover:border-foreground hover:bg-muted"}
                        ${d === today && !active ? "ring-1 ring-foreground/50" : ""}
                        disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:border-foreground/20`}>
                      <span className="text-[0.625rem] sm:text-[0.6875rem] font-bold uppercase tracking-wider">{WD[dow(d)]}</span>
                      <span className="text-base sm:text-lg font-heading font-bold leading-tight">{Number(d.slice(8))}</span>
                    </button>
                  );
                })}
              </div>
              {changed && (
                <div className="flex flex-wrap items-center justify-end gap-2 mt-2">
                  <button type="button" className="ep-btn ep-btn-line" onClick={() => setPick((p) => { const n = { ...p }; delete n[w.weekStart]; return n; })}>Cancel</button>
                  <button type="button" className="ep-btn ep-btn-gold" disabled={save.isPending} onClick={() => save.mutate(sel!)}>
                    {save.isPending ? "Saving…" : `Submit ${WD[dow(sel!)]}, ${fmtDate(sel!)}`}
                  </button>
                </div>
              )}
              {w.days.some((d) => blocked[d] && d >= today) && (
                <p className="text-xs text-muted-foreground mt-1.5">
                  {w.days.filter((d) => blocked[d] && d >= today).map((d) => `${WD[dow(d)]} ${Number(d.slice(8))}: ${blocked[d]}`).join(" · ")}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
