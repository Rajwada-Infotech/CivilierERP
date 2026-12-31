import React from "react";

// One shared tab-switcher primitive — was hand-rolled independently in
// SaAdMaster.tsx (List/Performance) and, before this overhaul, in
// SaLeadManagement.tsx and SaLeadDistribution.tsx too (both now gone or
// reduced to 2 tabs using this same style). Same pill-in-a-muted-box look
// used throughout the module; no more per-page reinventions of it.
export interface SaTabDef<K extends string> {
  key: K;
  label: string;
  icon?: React.ElementType;
}

interface SaTabsProps<K extends string> {
  tabs: SaTabDef<K>[];
  active: K;
  onChange: (key: K) => void;
  /** Underlined tabs across the page, for its main parts. The boxed pill is for a choice inside one part. */
  line?: boolean;
}

export function SaTabs<K extends string>({ tabs, active, onChange, line }: SaTabsProps<K>) {
  if (line) return (
    <div role="tablist" className="flex min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {tabs.map(({ key, label, icon: Icon }) => (
        <button key={key} type="button" role="tab" aria-selected={active === key} onClick={() => onChange(key)}
          className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-sm whitespace-nowrap ${active === key ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"}`}>
          {Icon && <Icon size={14} />} {label}
        </button>
      ))}
    </div>
  );
  return (
    <div className="flex gap-1 p-1 rounded-lg border border-border bg-muted/30 w-fit">
      {tabs.map(({ key, label, icon: Icon }) => (
        <button
          key={key}
          type="button"
          onClick={() => onChange(key)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
            active === key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {Icon && <Icon size={13} />} {label}
        </button>
      ))}
    </div>
  );
}
