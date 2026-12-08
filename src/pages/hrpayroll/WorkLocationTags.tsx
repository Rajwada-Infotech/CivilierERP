// Employee Master field: tag the employee to any number of Work Locations (chips, click to add or remove).
import { useQuery } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import { getWorkLocations } from "@/api/workLocationMasterApi";

// `exclude`: offices already chosen in the other field (Punch vs Visit). An office is either the
// employee's punch office or a visit office, never both, so those are left out here.
export function WorkLocationTags({ value, onChange, title = "Punch Working Location", exclude = [], excludeNote }: {
  value: string[]; onChange: (v: string[]) => void; title?: string; exclude?: string[]; excludeNote?: "punch" | "visit";
}) {
  const { data, isLoading, isError } = useQuery({ queryKey: ["work-location-master"], queryFn: getWorkLocations, staleTime: 60 * 1000 });
  const all = Array.isArray(data) ? data : [];
  // Inactive locations are offered only if the employee is already tagged to one.
  // Offices picked in the other field are hidden, unless (older data) this field already has them.
  const list = all.filter((l) => {
    const id = String(l.LocationId);
    return (l.IsActive || value.includes(id)) && (!exclude.includes(id) || value.includes(id));
  });
  const hidden = exclude.filter((id) => !value.includes(id) && all.some((l) => String(l.LocationId) === id)).length;
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);

  return (
    <div>
      <p className="text-xs font-semibold text-muted-foreground mb-1.5 flex items-center gap-1"><MapPin size={12} /> {title} <span className="font-normal">(select one or more)</span></p>
      {isLoading ? <p className="text-xs text-muted-foreground">Loading…</p>
        : isError ? <p className="text-xs text-destructive">Could not load work locations.</p>
        : !list.length ? <p className="text-xs text-muted-foreground">{hidden ? `All work locations are already chosen as ${excludeNote === "punch" ? "punch" : "visit"} offices.` : "No work locations yet. Add them under Setup → Work Location."}</p>
        : (
          <div className="flex flex-wrap gap-2">
            {list.map((l) => {
              const id = String(l.LocationId);
              const on = value.includes(id);
              return (
                <button key={id} type="button" onClick={() => toggle(id)} aria-pressed={on}
                  className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${on ? "bg-primary text-primary-foreground border-primary" : "bg-muted text-muted-foreground border-border hover:border-primary"}`}>
                  {l.LocationName} ({l.LocationCode}){l.IsActive ? "" : " - inactive"}
                </button>
              );
            })}
          </div>
        )}
      {hidden > 0 && list.length > 0 && (
        <p className="text-[11px] text-muted-foreground mt-1">
          {hidden} office{hidden > 1 ? "s" : ""} hidden: already chosen as {excludeNote === "punch" ? "the punch office" : "a visit office"}.
        </p>
      )}
    </div>
  );
}
