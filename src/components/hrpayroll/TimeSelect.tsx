// HH : MM picker built from two shadcn Selects (24-hour). Value is "HH:mm" or "" (empty = not set).
import React from "react";
import { Clock, X } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));
const to12 = (h: string) => { const n = Number(h); return `${n % 12 || 12} ${n < 12 ? "AM" : "PM"}`; };

export function TimeSelect({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: boolean }) {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(String(value || "").trim());
  const hh = m ? m[1].padStart(2, "0") : "";
  const mm = m ? m[2] : "";
  const set = (h: string, mi: string) => onChange(h ? `${h}:${mi || "00"}` : "");
  const box = `h-10 rounded-none ${error ? "border-destructive" : "border-foreground/40"}`;
  return (
    <div className="flex items-center gap-2">
      <Clock size={16} className="text-muted-foreground shrink-0" />
      <Select value={hh} onValueChange={(h) => set(h, mm)}>
        <SelectTrigger className={`${box} w-28`}><SelectValue placeholder="Hour" /></SelectTrigger>
        <SelectContent className="max-h-64">
          {HOURS.map((h) => <SelectItem key={h} value={h}>{h} <span className="text-muted-foreground text-xs ml-1">{to12(h)}</span></SelectItem>)}
        </SelectContent>
      </Select>
      <span className="font-semibold">:</span>
      <Select value={mm} onValueChange={(mi) => set(hh || "09", mi)}>
        <SelectTrigger className={`${box} w-20`}><SelectValue placeholder="Min" /></SelectTrigger>
        <SelectContent className="max-h-64">
          {MINUTES.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}
        </SelectContent>
      </Select>
      {value && (
        <button type="button" onClick={() => onChange("")} className="h-8 w-8 inline-flex items-center justify-center text-muted-foreground hover:text-foreground" aria-label="Clear time">
          <X size={14} />
        </button>
      )}
    </div>
  );
}
