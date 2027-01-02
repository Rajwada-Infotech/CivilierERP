import React, { useId, useMemo, useState } from "react";
import { Search, X, Trash2, AlertTriangle, Info } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { toast } from "sonner";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { SaTabs } from "@/components/sa/SaTabs";
import { inputCls, leadBtn } from "@/components/sa/LeadActions";
import { plural, rupees, SummaryBand } from "@/components/sa/saCells";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { translateError } from "@/lib/translateError";
import { MasterPage, type DataChangeEvent, type FieldDef, type RecordWithId } from "@/components/MasterPage";
import type { ExportColumn } from "@/lib/export";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { naturalCompare } from "@/lib/utils";

// Sales teams master — "Team A, led by X, members Y and Z" — on the same
// MasterPage as every other SA master. Saving moves people's open leads with
// them (see "Leads follow the person" in backend/routes/saTeams.js).
//
// People change outside this page (switched off, or given another role in
// Users). Such a lead or member is flagged rather than hidden, so the team can
// still be opened and fixed; on save the server drops members who are no
// longer active salespeople.

const API = "/api/sa/teams";

const get = async (path: string) => {
  const r = await fetchWithAuth(path);
  if (!r.ok) throw await failure(r, "Couldn't load the team details.");
  return r.json();
};

const send = async (path: string, method: string, body?: unknown) => {
  const r = await fetchWithAuth(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(translateError(data.error || "Failed"));
  return data;
};

type Person = { Id: number; Name: string; Email?: string; TeamId?: number | null; TeamName?: string | null; Active?: boolean };

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";

const Avatar: React.FC<{ name: string; muted?: boolean; size?: "sm" | "md" }> = ({ name, muted, size = "md" }) => (
  <span className={`rounded-full font-semibold flex items-center justify-center shrink-0 ${size === "sm" ? "w-5 h-5 text-[0.625rem]" : "w-7 h-7 text-[0.6875rem]"} ${muted ? "bg-muted/60 text-muted-foreground" : "bg-muted text-foreground"}`}>
    {initials(name)}
  </span>
);

// A person as a small chip: names are not unique (two users can both be
// "Sales Person 1"), so the email is on hover. Inactive people are struck out.
const PersonChip: React.FC<{ person: Person }> = ({ person }) => (
  <span
    title={person.Active === false ? `${person.Email || person.Name} — no longer an active salesperson` : person.Email || person.Name}
    className={`inline-flex items-center gap-1.5 rounded-full border pl-0.5 pr-2.5 py-0.5 text-xs max-w-[14rem] ${person.Active === false ? "border-amber-500/50 text-muted-foreground line-through" : "border-border bg-background text-foreground"}`}
  >
    <Avatar name={person.Name} size="sm" muted={person.Active === false} />
    <span className="truncate">{person.Name}</span>
  </span>
);

// Members picker, built to scale to hundreds of salespeople: the form lists
// only this team's members (each removable), and others are added by search —
// a short list of matches, each saying which team the person is in now, so
// moving someone out of another team is never silent. Works from the keyboard:
// arrows move through matches, Enter adds, Escape clears.
const MAX_MATCHES = 8;

const MemberPicker: React.FC<{
  people: Person[];
  departed: Map<string, Person>;
  value: string[];
  onChange: (v: string[]) => void;
  thisTeamId?: number | null;
}> = ({ people, departed, value, onChange, thisTeamId }) => {
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const listId = useId();
  const byId = useMemo(() => new Map(people.map((p) => [String(p.Id), p])), [people]);
  const members = value.map((id) => byId.get(id) ?? departed.get(id)).filter(Boolean) as Person[];
  const needle = q.trim().toLowerCase();
  const matches = needle
    ? people
        .filter((p) => !value.includes(String(p.Id)))
        .filter((p) => p.Name.toLowerCase().includes(needle) || (p.Email || "").toLowerCase().includes(needle))
        // Free people first — adding them moves no one.
        .sort((a, b) => Number(!!a.TeamId) - Number(!!b.TeamId) || naturalCompare(a.Name, b.Name))
    : [];
  const shown = matches.slice(0, MAX_MATCHES);
  const from = (p: Person) => (p.TeamId && p.TeamId !== thisTeamId ? p.TeamName : null);
  const add = (id: string) => { onChange([...value, id]); setQ(""); setCursor(0); };
  const remove = (id: string) => onChange(value.filter((x) => x !== id));
  const leaving = members.filter((m) => m.Active === false).length;

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor((c) => Math.min(c + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); if (shown[cursor]) add(String(shown[cursor].Id)); }
    else if (e.key === "Escape") { setQ(""); setCursor(0); }
  };

  return (
    <div className="rounded-xl border border-border bg-card">
      <div className="relative border-b border-border">
        <div className="flex items-center gap-3 px-3 py-2">
          <Search size={14} className="text-muted-foreground shrink-0" aria-hidden />
          <input
            role="combobox"
            aria-expanded={!!needle}
            aria-controls={listId}
            aria-activedescendant={shown[cursor] ? `${listId}-${shown[cursor].Id}` : undefined}
            aria-label="Add a salesperson"
            value={q}
            onChange={(e) => { setQ(e.target.value); setCursor(0); }}
            onKeyDown={onKey}
            placeholder="Add a salesperson — search by name or email"
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        {needle && (
          <ul id={listId} role="listbox" className="absolute z-20 left-0 right-0 top-full mt-1 rounded-lg border border-border bg-popover shadow-lg overflow-hidden">
            {matches.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">No active salesperson matches "{q}".</li>}
            {shown.map((p, i) => (
              <li
                key={p.Id}
                id={`${listId}-${p.Id}`}
                role="option"
                aria-selected={i === cursor}
                onMouseDown={(e) => { e.preventDefault(); add(String(p.Id)); }}
                onMouseEnter={() => setCursor(i)}
                className={`flex items-center gap-3 px-3 py-2 cursor-pointer ${i === cursor ? "bg-muted" : ""}`}
              >
                <Avatar name={p.Name} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-foreground truncate">{p.Name}</span>
                  <span className="block text-xs text-muted-foreground truncate">{p.Email}</span>
                </span>
                <span className={`text-xs shrink-0 ${from(p) ? "text-amber-600" : "text-muted-foreground"}`}>
                  {from(p) ? `Moves from ${from(p)}` : "Not in a team"}
                </span>
              </li>
            ))}
            {matches.length > MAX_MATCHES && (
              <li className="px-3 py-1.5 text-xs text-muted-foreground border-t border-border">{matches.length - MAX_MATCHES} more — keep typing to narrow down</li>
            )}
          </ul>
        )}
      </div>

      {members.length === 0 ? (
        <p className="px-3 py-6 text-sm text-center text-muted-foreground">No members yet. Search above to add salespeople.</p>
      ) : (
        <ul className="divide-y divide-border max-h-72 overflow-y-auto">
          {members.map((p) => (
            <li key={p.Id} className="flex items-center gap-3 px-3 py-2">
              <Avatar name={p.Name} muted={p.Active === false} />
              <span className="min-w-0 flex-1">
                <span className={`block text-sm truncate ${p.Active === false ? "text-muted-foreground line-through" : "text-foreground"}`}>{p.Name}</span>
                <span className="block text-xs text-muted-foreground truncate">{p.Email}</span>
              </span>
              {p.Active === false
                ? <span className="text-xs text-amber-600 shrink-0">No longer active — leaves on save</span>
                : from(p) && <span className="text-xs text-amber-600 shrink-0">Moves from {from(p)}</span>}
              <button type="button" onClick={() => remove(String(p.Id))} aria-label={`Remove ${p.Name}`} title="Remove from team" className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10">
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="px-3 py-2 border-t border-border text-xs text-muted-foreground">
        {members.length - leaving} member{members.length - leaving === 1 ? "" : "s"}
        {leaving > 0 && ` · ${leaving} no longer active`}
        {" · removed members' open leads go back to the team lead for redistribution"}
      </p>
    </div>
  );
};

const columns = [
  { key: "name", label: "Team" },
  { key: "teamLeadName", label: "Team lead" },
  { key: "memberNames", label: "Members" },
  { key: "openLeads", label: "Open leads" },
  { key: "toDistribute", label: "Waiting to be handed out", hideOnMobile: true },
];

const exportColumns: ExportColumn[] = [
  { header: "Team", accessor: "name" },
  { header: "Team lead", accessor: "teamLeadName" },
  { header: "Members", accessor: "memberNames" },
  { header: "Open leads", accessor: "openLeads" },
  { header: "Waiting to be handed out", accessor: "toDistribute" },
];

// What's wrong with a team, in words — drives the table flags and the banner.
const issuesOf = (row: RecordWithId) => {
  const out: string[] = [];
  if (!row.leadActive) out.push("lead no longer active");
  const gone = ((row.members as Person[]) ?? []).filter((m) => m.Active === false).length;
  if (gone) out.push(`${gone} member${gone === 1 ? "" : "s"} no longer active`);
  return out;
};

// ─── Monthly targets ─────────────────────────────────────────────────────────

interface Goal { Bookings: number | null; Value: number | null; FromMonth?: string }
interface Targeted { Id: number; Name: string; Target: Goal | null; Booked: number; BookedValue: number; LastThree: number }
interface TargetPerson extends Targeted { Email?: string }
interface TargetTeam extends Targeted { TeamLeadName: string; Own: Goal | null; members: TargetPerson[] }
interface Targets { month: string; teams: TargetTeam[]; noTeam: TargetPerson[] }

const monthName = (m: string) => new Date(`${m.slice(0, 7)}-01T00:00:00`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
const nextMonth = (m: string, by: number) => { const [y, n] = m.split("-").map(Number); const d = new Date(Date.UTC(y, n - 1 + by, 1)); return d.toISOString().slice(0, 7); };
const goalKey = (kind: "TeamId" | "UserId", id: number) => `${kind}:${id}`;
const goalText = (g: Goal | null) => [g?.Bookings != null && plural(g.Bookings, "booking"), g?.Value != null && rupees(g.Value)].filter(Boolean).join(" · ");

const TargetsTab: React.FC<{ canSet: boolean }> = ({ canSet }) => {
  const qc = useQueryClient();
  const { get: param, change } = useAddressFilters();
  const month = param("month");
  // Only what was changed is sent, so the others keep the month their target started in.
  const [edits, setEdits] = useState<Record<string, { Bookings?: string; Value?: string }>>({});
  const [saving, setSaving] = useState(false);
  const { data, error } = useQuery<Targets>({ queryKey: ["sa-targets", month], queryFn: () => get(`${API}/targets${month ? `?month=${month}` : ""}`), staleTime: 30_000 });
  if (error) return <p className="text-sm text-destructive">{(error as Error).message}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading targets…</p>;

  const go = (by: number) => { setEdits({}); change({ month: nextMonth(data.month, by) }); };
  const changed = Object.keys(edits).length;
  const goals = data.teams.map((t) => t.Target).concat(data.noTeam.map((p) => p.Target));
  const sum = (k: "Bookings" | "Value") => (goals.some((g) => g?.[k] != null) ? goals.reduce((n, g) => n + Number(g?.[k] ?? 0), 0) : null);
  const total = goalText({ Bookings: sum("Bookings"), Value: sum("Value") });
  const everyone = [...data.teams, ...data.noTeam];
  const done = everyone.reduce((n, x) => n + x.Booked, 0);
  const people = [...data.teams.flatMap((t) => t.members), ...data.noTeam];

  const save = async () => {
    setSaving(true);
    try {
      const all: { key: string; goal: Goal | null }[] = [
        ...data.teams.map((t) => ({ key: goalKey("TeamId", t.Id), goal: t.Own })), ...people.map((p) => ({ key: goalKey("UserId", p.Id), goal: p.Target }))];
      const rows = Object.entries(edits).map(([key, e]) => {
        const [kind, id] = key.split(":");
        const was = all.find((x) => x.key === key)?.goal;
        return { [kind]: Number(id), Bookings: e.Bookings ?? was?.Bookings ?? null, Value: e.Value ?? was?.Value ?? null };
      });
      await send(`${API}/targets`, "PUT", { month: data.month, rows });
      toast.success("Targets saved");
      await refreshSa(qc);
      setEdits({});
    } catch (e) { toast.error((e as Error).message); } finally { setSaving(false); }
  };
  const box = (key: string, goal: Goal | null, k: "Bookings" | "Value", of: string, hint?: number | null) => (
    <input type="number" inputMode="numeric" min="0" step={k === "Bookings" ? "1" : "any"} disabled={!canSet}
      value={edits[key]?.[k] ?? (goal?.[k] == null ? "" : String(goal[k]))} placeholder={hint != null ? String(hint) : "—"}
      aria-label={`${k === "Bookings" ? "Bookings" : "Booking value"} target of ${of}`}
      onChange={(e) => setEdits((x) => ({ ...x, [key]: { ...x[key], [k]: e.target.value } }))}
      className={`${inputCls} tabular-nums text-right ${edits[key]?.[k] !== undefined ? "border-primary" : ""}`} />
  );
  const row = (key: string, x: Targeted, goal: Goal | null, sub: string, team?: TargetTeam) => (
    <div key={key} className={`grid grid-cols-2 sm:grid-cols-[minmax(0,1fr)_7rem_10rem_8rem_8rem] items-center gap-x-3 gap-y-2 px-4 py-2.5 border-t border-border ${team ? "bg-muted/40" : ""}`}>
      <div className="col-span-2 sm:col-span-1 min-w-0">
        <p className={`truncate text-sm ${team ? "font-semibold" : "sm:pl-4"} text-foreground`}>{x.Name}</p>
        <p className={`truncate text-xs text-muted-foreground ${team ? "" : "sm:pl-4"}`}>{sub}</p>
      </div>
      <label className="text-xs text-muted-foreground"><span className="sm:hidden">Bookings</span>{box(key, goal, "Bookings", x.Name, team && !team.Own ? team.Target?.Bookings : null)}</label>
      <label className="text-xs text-muted-foreground"><span className="sm:hidden">Booking value (₹)</span>{box(key, goal, "Value", x.Name, team && !team.Own ? team.Target?.Value : null)}</label>
      <p className="text-sm tabular-nums sm:text-right"><span className="sm:hidden text-xs text-muted-foreground">Booked </span>{x.Booked}{x.BookedValue > 0 && <span className="text-xs text-muted-foreground"> · {rupees(x.BookedValue)}</span>}</p>
      <p className="text-sm tabular-nums text-right text-muted-foreground"><span className="sm:hidden text-xs">Last 3 months </span>{x.LastThree}</p>
    </div>
  );
  return (
    <div className="space-y-4">
      <SummaryBand title={monthName(data.month)} lines={[
        total ? `Target: ${total}` : "No target set for this month",
        `${plural(done, "booking")} so far`,
      ]}>
        <div className="col-span-2 flex items-center gap-2">
          <button type="button" onClick={() => go(-1)} className="min-h-9 rounded-lg border border-slate-600 px-3 text-xs hover:bg-slate-800">{monthName(nextMonth(data.month, -1))}</button>
          <button type="button" onClick={() => go(1)} className="min-h-9 rounded-lg border border-slate-600 px-3 text-xs hover:bg-slate-800">{monthName(nextMonth(data.month, 1))}</button>
        </div>
      </SummaryBand>
      <p className="text-xs text-muted-foreground">A target stays in force every month until you change it. Leave a team empty to add up its people's targets. Leaving everything empty is fine.</p>
      <section className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="hidden sm:grid grid-cols-[minmax(0,1fr)_7rem_10rem_8rem_8rem] gap-x-3 px-4 py-2 text-xs font-medium text-muted-foreground">
          <span>Team or person</span><span className="text-right">Bookings</span><span className="text-right">Booking value (₹)</span><span className="text-right">Booked</span><span className="text-right">Last 3 months</span>
        </div>
        {data.teams.map((t) => (
          <React.Fragment key={t.Id}>
            {row(goalKey("TeamId", t.Id), t, t.Own, `${t.TeamLeadName}${!t.Own && goalText(t.Target) ? ` · people add up to ${goalText(t.Target)}` : ""}`, t)}
            {t.members.map((p) => row(goalKey("UserId", p.Id), p, p.Target, p.Email ?? ""))}
          </React.Fragment>
        ))}
        {data.noTeam.length > 0 && <p className="border-t border-border bg-muted/40 px-4 py-2 text-sm font-semibold">Not in a team</p>}
        {data.noTeam.map((p) => row(goalKey("UserId", p.Id), p, p.Target, p.Email ?? ""))}
        {!everyone.length && <p className="border-t border-border p-6 text-sm text-muted-foreground">No teams or salespeople yet.</p>}
      </section>
      {canSet && changed > 0 && (
        <div className="sticky bottom-3 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-4 py-3 shadow-lg">
          <p className="mr-auto text-sm">{plural(changed, "target")} changed from {monthName(data.month)}</p>
          <button type="button" onClick={() => setEdits({})} className={leadBtn}>Undo</button>
          <button type="button" disabled={saving} onClick={save} className="min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">{saving ? "Saving…" : "Save targets"}</button>
        </div>
      )}
    </div>
  );
};

// ─── Limits of the advice, flags and reports ───────────────────────────────────────────

interface Limit { key: string; group: string; label: string; note: string; unit: string; min: number; max: number; usual: number; value: number }
/** An hour of the day in words: 10 is "10:00 am", 24 "12:00 midnight". */
const hourText = (h: number) => (h % 24 === 0 ? "12:00 midnight" : h === 12 ? "12:00 noon" : `${h % 12}:00 ${h < 12 ? "am" : "pm"}`);
const LimitsTab: React.FC<{ canSet: boolean }> = ({ canSet }) => {
  const qc = useQueryClient();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const { data, error } = useQuery<Limit[]>({ queryKey: ["sa-limits"], queryFn: () => get(`${API}/limits`), staleTime: 30_000 });
  if (error) return <p className="text-sm text-destructive">{(error as Error).message}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading limits…</p>;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await send(`${API}/limits`, "PUT", Object.fromEntries(Object.entries(edits).map(([k, v]) => [k, Number(v)])));
      toast.success("Limits saved");
      await refreshSa(qc);
      setEdits({});
    } catch (err) { toast.error((err as Error).message); } finally { setSaving(false); }
  };
  return (
    <form onSubmit={save} className="space-y-4">
      <p className="text-sm text-muted-foreground">These decide what the advice, flags and reports say. Nothing is stopped or blocked by them. The site visit reminder hours decide when customers are messaged, in India time.</p>
      {[...new Set(data.map((l) => l.group))].map((group) => <section key={group} className="divide-y divide-border rounded-xl border border-border bg-card">
        <h2 className="bg-muted/40 px-4 py-2 text-sm font-semibold text-foreground">{group}</h2>
        {data.filter((l) => l.group === group).map((l) => (
          <label key={l.key} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
            <span className="min-w-0 flex-1 basis-64">
              <span className="block text-sm font-medium text-foreground">{l.label}</span>
              <span className="block text-xs text-muted-foreground">{l.note} Usual: {l.unit === "time" ? hourText(l.usual) : `${l.usual}${l.unit === "%" ? "%" : ` ${l.unit}`}`}.</span>
            </span>
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              {l.unit === "time" ? (
                <select disabled={!canSet} value={edits[l.key] ?? String(l.value)} onChange={(e) => setEdits((x) => ({ ...x, [l.key]: e.target.value }))} className={`${inputCls} w-36 tabular-nums`}>
                  {Array.from({ length: l.max - l.min + 1 }, (_, i) => l.min + i).map((h) => <option key={h} value={h}>{hourText(h)}</option>)}
                </select>
              ) : <><input type="number" min={l.min} max={l.max} step="1" required disabled={!canSet} value={edits[l.key] ?? String(l.value)}
                onChange={(e) => setEdits((x) => ({ ...x, [l.key]: e.target.value }))} className={`${inputCls} w-24 text-right tabular-nums`} />
              <span className="w-10">{l.unit}</span></>}
            </span>
          </label>
        ))}
      </section>)}
      {canSet && <button type="submit" disabled={saving || !Object.keys(edits).length} className="min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">{saving ? "Saving…" : "Save limits"}</button>}
    </form>
  );
};

const TABS = [{ key: "teams", label: "Teams" }, { key: "targets", label: "Monthly Targets" }, { key: "limits", label: "Limits" }] as const;

const SaTeamManagement: React.FC = () => {
  usePageRights("sa-teams");
  const { get: param, change } = useAddressFilters();
  const tab = TABS.find((t) => t.key === param("tab"))?.key ?? "teams";
  const { canDoAction } = useAuth();
  const qc = useQueryClient();
  const [deleting, setDeleting] = useState<RecordWithId | null>(null);
  const [busy, setBusy] = useState(false);

  const teams = useQuery({ queryKey: ["sa-teams"], queryFn: () => get(API), staleTime: 30_000 });
  const options = useQuery({ queryKey: ["sa-team-options"], queryFn: () => get(`${API}/options`), staleTime: 30_000 });
  const { data: me } = useQuery({ queryKey: ["sa-teams-me"], queryFn: () => get(`${API}/me`), staleTime: 5 * 60_000 });

  // Mirrors the server: SA admins manage every team; a team lead may only
  // change the members of their own team.
  const isAdmin = !!me?.isSaAdmin;
  const leads: Person[] = options.data?.leads ?? [];
  const salespeople: Person[] = options.data?.salespeople ?? [];

  const rows: RecordWithId[] = useMemo(() => (Array.isArray(teams.data) ? teams.data : []).map((t: any) => ({
    _id: String(t.Id),
    name: t.Name ?? "",
    teamLeadUserId: String(t.TeamLeadUserId),
    teamLeadName: t.TeamLeadName ?? "",
    teamLeadEmail: t.TeamLeadEmail ?? "",
    leadActive: !!t.LeadActive,
    members: t.Members ?? [],
    memberIds: (t.Members ?? []).map((m: any) => String(m.Id)),
    memberNames: (t.Members ?? []).map((m: any) => m.Name).join(", "),
    openLeads: t.OpenLeads ?? 0,
    toDistribute: t.ToDistribute ?? 0,
  })), [teams.data]);

  // Members who are still in a team but no longer active salespeople — the
  // picker needs them to show (and let you remove) what the options list omits.
  const departed = useMemo(() => {
    const m = new Map<string, Person>();
    rows.forEach((r) => ((r.members as Person[]) ?? []).forEach((p) => { if (p.Active === false) m.set(String(p.Id), p); }));
    return m;
  }, [rows]);

  const needsAttention = rows.filter((r) => issuesOf(r).length);

  const fields: FieldDef[] = [
    { name: "name", label: "Team name", type: "text", required: true, placeholder: "e.g. Team A", disabledWhen: () => !isAdmin },
    {
      name: "teamLeadUserId",
      label: "Team lead",
      type: "select",
      required: true,
      // A lead can head one team: offer active leads with no team, plus this
      // team's own. A lead who is no longer active isn't offered, so the field
      // comes up empty and the team can't be saved until a new lead is chosen.
      optionsProvider: (_data, currentId) => leads
        .filter((l) => !l.TeamId || String(l.TeamId) === currentId)
        .map((l) => ({ value: String(l.Id), label: l.Email ? `${l.Name} — ${l.Email}` : l.Name })),
      // Add Team stays available like on every other master page; when no
      // lead is free, the form says so here instead of the button vanishing.
      disabledWhen: (form) => !isAdmin || (!form.teamLeadUserId && leads.every((l) => !!l.TeamId)),
      disabledPlaceholder: isAdmin
        ? "No free team lead — choose one in Approval Setup, under Sales Team Lead, first"
        : "Only an SA admin can change the team lead",
    },
    {
      name: "memberIds",
      label: "Members",
      type: "custom",
      fullWidth: true,
      defaultValue: [],
      // This team = the team the chosen lead heads (none yet for a new team).
      render: ({ value, onChange, formData }) => (
        <MemberPicker
          people={salespeople}
          departed={departed}
          value={(Array.isArray(value) ? value : []) as string[]}
          onChange={onChange}
          thisTeamId={leads.find((l) => String(l.Id) === String(formData.teamLeadUserId))?.TeamId ?? null}
        />
      ),
    },
  ];

  const refresh = () => refreshSa(qc);

  const onDataEvent = async (event: DataChangeEvent) => {
    const body = (r: Record<string, unknown>) => ({
      Name: r.name,
      TeamLeadUserId: Number(r.teamLeadUserId),
      MemberIds: ((r.memberIds as string[]) ?? []).map(Number),
    });
    // MasterPage shows its own "saved" toast.
    if (event.action === "add") await send(API, "POST", body(event.record));
    if (event.action === "update") await send(`${API}/${event.id}`, "PUT", body(event.record));
    await refresh();
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      const data = await send(`${API}/${deleting._id}`, "DELETE");
      toast.success(data?.message || "Team deleted");
      await refresh();
      setDeleting(null);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (teams.isLoading || options.isLoading) return <div className="p-6 text-muted-foreground">Loading teams…</div>;
  if (teams.error || options.error) return <div className="p-6 text-destructive">Couldn't load teams. Reload the page, and if it keeps happening, check that migration 581 has been applied.</div>;

  const freeLeads = leads.filter((l) => !l.TeamId).length;
  const notInTeam = salespeople.filter((p) => !p.TeamId).length;
  const canDelete = isAdmin && canDoAction("sa-teams", "delete");
  const deletingMembers = ((deleting?.members as Person[]) ?? []).filter((m) => m.Active !== false);

  return (
    <SalesAutoShell
      breadcrumbs={["Sales Automation", "Teams"]}
      title="Teams"
      subtitle={`${rows.length} team${rows.length === 1 ? "" : "s"} · ${salespeople.length - notInTeam} of ${salespeople.length} salespeople in a team${notInTeam ? ` · ${notInTeam} not in any team` : ""}`}
    >
      <SaTabs tabs={[...TABS]} active={tab} onChange={(key) => change({ tab: key === "teams" ? "" : key, month: "" })} />
      {tab === "targets" && <TargetsTab canSet={isAdmin && canDoAction("sa-teams", "edit")} />}
      {tab === "limits" && <LimitsTab canSet={isAdmin && canDoAction("sa-teams", "edit")} />}

      {tab === "teams" && <>
      {isAdmin && options.data && freeLeads === 0 && (
        <div role="note" className="flex gap-3 rounded-xl border border-border bg-muted/30 px-4 py-3">
          <Info size={16} className="text-muted-foreground shrink-0 mt-0.5" aria-hidden />
          <p className="text-sm text-muted-foreground">
            {leads.length ? "Every team lead already heads a team, so a new team can't be saved yet." : "There is no team lead yet."} Choose who leads teams in Approval Setup, under <span className="text-foreground font-medium">Sales Team Lead</span>, then add the team here.
          </p>
        </div>
      )}

      {needsAttention.length > 0 && (
        <div role="status" className="flex gap-3 rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3">
          <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" aria-hidden />
          <div className="text-sm">
            <p className="font-medium text-foreground">
              {needsAttention.length} team{needsAttention.length === 1 ? " needs" : "s need"} attention
            </p>
            <p className="text-muted-foreground mt-0.5">
              {needsAttention.map((r) => `${r.name}: ${issuesOf(r).join(", ")}`).join(" · ")}. Open the team with Edit to fix it.
            </p>
          </div>
        </div>
      )}

      <MasterPage
        title="Team"
        fields={fields}
        columns={columns}
        initialData={rows}
        onDataEvent={onDataEvent}
        canCreate={isAdmin && canDoAction("sa-teams", "create")}
        canEdit={canDoAction("sa-teams", "edit")}
        canDelete={false}
        collapsibleAddForm
        isRowLocked={(row) => (!isAdmin && row.teamLeadUserId !== String(me?.userId) ? "Another team lead's team" : null)}
        rowActions={(row) => canDelete ? (
          <button
            type="button"
            onClick={() => setDeleting(row)}
            aria-label={`Delete ${row.name}`}
            title="Delete team"
            className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10"
          >
            <Trash2 size={14} />
          </button>
        ) : null}
        columnRenderers={{
          name: (v) => <span className="font-medium text-foreground">{String(v)}</span>,
          teamLeadName: (v, row) => (
            <span className="flex flex-col">
              <span className={row.leadActive ? "text-foreground" : "text-muted-foreground line-through"}>{String(v)}</span>
              {row.leadActive
                ? <span className="text-xs text-muted-foreground">{String(row.teamLeadEmail)}</span>
                : <span className="text-xs text-amber-600">No longer active — choose a new lead</span>}
            </span>
          ),
          memberNames: (_v, row) => {
            const ms = (row.members as Person[]) ?? [];
            if (!ms.length) return <span className="text-xs text-muted-foreground">No members yet</span>;
            return (
              <span className="flex flex-wrap gap-1">
                {ms.slice(0, 4).map((m) => <PersonChip key={m.Id} person={m} />)}
                {ms.length > 4 && <span className="text-xs text-muted-foreground self-center">+{ms.length - 4} more</span>}
              </span>
            );
          },
          openLeads: (v) => <span className="tabular-nums">{String(v)}</span>,
          toDistribute: (v) => Number(v) ? <span className="text-amber-600 font-medium tabular-nums">{String(v)}</span> : <span className="tabular-nums">0</span>,
        }}
        exportConfig={{ title: "Sales Teams", filename: "sales-teams", columns: exportColumns }}
        viewConfig={{
          title: "Team",
          fields: [
            { key: "name", label: "Team" },
            { key: "teamLeadName", label: "Team lead" },
            { key: "memberNames", label: "Members" },
            { key: "openLeads", label: "Open leads" },
            { key: "toDistribute", label: "Waiting to be handed out" },
          ],
        }}
      />

      </>}

      <AlertDialog open={!!deleting} onOpenChange={(o) => { if (!o && !busy) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {String(deleting?.name ?? "")}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  {deletingMembers.length
                    ? `${deletingMembers.map((m) => m.Name).join(", ")} will leave the team and won't be in any team.`
                    : "The team has no active members."}
                  {" "}Their open leads go back to {String(deleting?.teamLeadName ?? "")} to be handed out again.
                </p>
                <p>{String(deleting?.teamLeadName ?? "")} stays a team lead and can be given a new team. The team is switched off, not erased.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => { e.preventDefault(); confirmDelete(); }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {busy ? "Deleting…" : "Delete team"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SalesAutoShell>
  );
};

export default SaTeamManagement;
