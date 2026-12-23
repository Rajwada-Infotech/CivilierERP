import { useState } from "react";
import { Plus, Check } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { KEY } from "../constants";

// Assignee-stack style picker: collapses to overlapping avatar circles (or
// a bare "Add companies" affordance when empty) and expands into a
// searchable list on click — the same interaction Linear/Notion use for
// assigning multiple people, applied here to companies instead of a wall
// of toggle chips.
export function CompanyTagPicker({
  companies,
  excludeId,
  selectedIds,
  onChange,
}: {
  companies: any[];
  excludeId: string;
  selectedIds: string[];
  onChange: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const options = (companies as any[]).filter((c) => String(c.Id ?? c.id) !== excludeId);
  const selected = options.filter((c) => selectedIds.includes(String(c.Id ?? c.id)));
  const MAX_SHOWN = 5;
  const shownAvatars = selected.slice(0, MAX_SHOWN);
  const extra = selected.length - shownAvatars.length;

  const toggle = (id: string) => {
    onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="group flex items-center gap-2.5 py-1">
          {selected.length === 0 ? (
            <span className={`${KEY} h-8 px-3 border border-dashed border-foreground/50 text-muted-foreground group-hover:text-foreground group-hover:border-foreground`}>
              <Plus size={12} /> Add companies
            </span>
          ) : (
            <>
              <div className="flex items-center -space-x-2.5">
                {shownAvatars.map((c) => {
                  const id = String(c.Id ?? c.id);
                  const name = c.Name ?? c.name ?? "";
                  return (
                    <Avatar key={id} className="h-8 w-8 rounded-none border-2 border-card ring-1 ring-foreground">
                      <AvatarFallback className="rounded-none text-[0.6875rem] font-heading font-bold bg-card text-foreground">
                        {name.charAt(0).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                  );
                })}
                {extra > 0 && (
                  <Avatar className="h-8 w-8 rounded-none border-2 border-card ring-1 ring-foreground">
                    <AvatarFallback className="rounded-none text-[0.625rem] font-heading font-bold bg-foreground text-card">
                      +{extra}
                    </AvatarFallback>
                  </Avatar>
                )}
              </div>
              <span className="text-xs text-muted-foreground group-hover:text-foreground transition-colors">
                {selected.length} tagged
              </span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0 rounded-none border-foreground" align="start">
        <Command>
          <CommandInput placeholder="Search companies…" />
          <CommandList>
            <CommandEmpty>No companies found.</CommandEmpty>
            <CommandGroup>
              {options.map((c) => {
                const id = String(c.Id ?? c.id);
                const name = c.Name ?? c.name ?? "";
                const checked = selectedIds.includes(id);
                return (
                  <CommandItem key={id} value={name} onSelect={() => toggle(id)} className="gap-2">
                    <Avatar className="h-6 w-6 rounded-none">
                      <AvatarFallback className="rounded-none text-[0.625rem] font-heading font-bold border border-foreground bg-card text-foreground">
                        {name.charAt(0).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                    <span className="flex-1 truncate">{name}</span>
                    <Check size={14} className={checked ? "opacity-100 text-foreground" : "opacity-0"} />
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
