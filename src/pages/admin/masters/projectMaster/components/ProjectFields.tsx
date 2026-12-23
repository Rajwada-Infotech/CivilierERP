import { CalendarDays, ChevronDown } from "lucide-react";
import { AutoInput, DateInput } from "@/components/ui/date-input";
import type { Dispatch, SetStateAction } from "react";
import type { Project } from "../types";
import { LBL, INPUT } from "../constants";

/** The form's two field builders — fi (text / date input) and se (select) — bound to the form state.
 *  Each tab calls them as fi(label, key, …) / se(label, key, options). */
export function makeProjectFields(form: Project, setForm: Dispatch<SetStateAction<Project>>) {
// Reusable text input
  const fi = (
  label: string,
  key: keyof Project,
  type = "text",
  ph = "",
  readOnly = false,
  required = false,
) => (
  <div key={key}>
    <label className={`${LBL} block mb-1.5`}>
      {label}
      {required && <span className="text-destructive ml-0.5">*</span>}
    </label>
    {type === "date" ? (
      <div className="relative">
        <CalendarDays
          size={14}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
        />
        <DateInput
          value={(form[key] as string) || ""}
          onChange={(e) =>
            !readOnly && setForm((p) => ({ ...p, [key]: e.target.value }))
          }
          readOnly={readOnly}
          className={`${INPUT} pl-8 ${readOnly ? "opacity-60 cursor-not-allowed border-dashed" : ""}`}
        />
      </div>
    ) : (
      <AutoInput
        type={type}
        value={(form[key] as string) || ""}
        onChange={(e) =>
          !readOnly && setForm((p) => ({ ...p, [key]: e.target.value }))
        }
        placeholder={ph || label}
        readOnly={readOnly}
        className={`${INPUT} ${readOnly ? "opacity-60 cursor-not-allowed border-dashed" : ""}`}
      />
    )}
  </div>
);

  const se = (label: string, key: keyof Project, options: string[]) => (
  <div key={key}>
    <label className={`${LBL} block mb-1.5`}>
      {label}
    </label>
    <div className="relative">
      <select
        value={(form[key] as string) || ""}
        onChange={(e) => setForm((p) => ({ ...p, [key]: e.target.value }))}
        className={`${INPUT} pr-8 appearance-none`}
      >
        <option value="">— Select —</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
      <ChevronDown
        size={13}
        className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  </div>
);

  return { fi, se };
}

export type ProjectFields = ReturnType<typeof makeProjectFields>;
