// A repeating task's own reminder: the time of day for Daily, the weekday and time for Weekly, the day of the month
// and time for Monthly. Empty time = no reminder of its own (the standard reminders apply).
import type { Frequency } from "@/api/followupRecurringApi";

export interface ReminderValue { time: string; day: string }
export const emptyReminder = (): ReminderValue => ({ time: "", day: "" });

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/** "Every day at 10:30", "Every Wednesday at 10:30", "The 5th of every month at 10:30"; "" when unset. */
export function reminderText(frequency: Frequency | "", time: string | null | undefined, day: number | string | null | undefined): string {
  if (!time || !frequency) return "";
  const d = Number(day);
  if (frequency === "Daily") return `Every day at ${time}`;
  if (frequency === "Weekly") return d >= 1 && d <= 7 ? `Every ${WEEKDAYS[d - 1]} at ${time}` : "";
  return d >= 1 && d <= 31 ? `The ${ordinal(d)} of every month at ${time}${d > 28 ? " (or the month's last day)" : ""}` : "";
}

/** The reminder fields as the API takes them; null when no time is set. */
export function reminderBody(frequency: Frequency, r: ReminderValue): { reminderTime: string | null; reminderDay: number | null } {
  if (!r.time) return { reminderTime: null, reminderDay: null };
  return { reminderTime: r.time, reminderDay: frequency === "Daily" ? null : r.day ? Number(r.day) : null };
}

/** Why the reminder can't be saved, or null. */
export function reminderProblem(frequency: Frequency, r: ReminderValue): string | null {
  if (!r.time || frequency === "Daily" || r.day) return null;
  return frequency === "Weekly" ? "Choose the weekday for the reminder." : "Choose the day of the month for the reminder.";
}

const BOX = "h-9 border border-foreground/40 focus:border-foreground bg-card px-2.5 text-sm text-foreground outline-none";

export function RecurringReminderInput({ frequency, value, onChange }: {
  frequency: Frequency;
  value: ReminderValue;
  onChange: (v: ReminderValue) => void;
}) {
  const set = (patch: Partial<ReminderValue>) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        {frequency === "Weekly" && (
          <select aria-label="Reminder weekday" value={value.day} onChange={(e) => set({ day: e.target.value })} className={`${BOX} min-w-[140px]`}>
            <option value="">Weekday…</option>
            {WEEKDAYS.map((w, i) => <option key={w} value={String(i + 1)}>{w}</option>)}
          </select>
        )}
        {frequency === "Monthly" && (
          <select aria-label="Reminder day of the month" value={value.day} onChange={(e) => set({ day: e.target.value })} className={`${BOX} min-w-[120px]`}>
            <option value="">Day…</option>
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={String(d)}>{ordinal(d)}</option>)}
          </select>
        )}
        <input type="time" aria-label="Reminder time" value={value.time} onChange={(e) => set({ time: e.target.value })} className={`${BOX} w-[130px] tabular-nums`} />
        {value.time && (
          <button type="button" onClick={() => onChange(emptyReminder())} className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2">
            Clear
          </button>
        )}
      </div>
      <p className="text-[0.6875rem] text-muted-foreground">
        {reminderText(frequency, value.time, value.day) ||
          (frequency === "Daily" ? "The time of day the assignee is reminded." : frequency === "Weekly" ? "The weekday and time the assignee is reminded." : "The day of the month and time the assignee is reminded.")}
        {!value.time && " Left empty, the standard reminders apply."}
      </p>
    </div>
  );
}
