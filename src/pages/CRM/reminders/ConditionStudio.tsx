import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CheckCircle2,
  Database,
  Layers,
  Play,
  Plus,
  Power,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_INPUT,
  GridFormField,
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";
import {
  API,
  channelHasTitle,
  channelLabel,
  fieldFriendlyLabel,
  fmtDay,
  getJson,
  NUM,
  PAGE_KEY,
  sendApi,
  type ChannelTemplate,
  type ConditionRule,
  type EntityMeta,
  type Meta,
  type RuleOperator,
  type Situation,
} from "./types";

const OP_OPTIONS: { value: RuleOperator; label: string; needsValue: boolean; placeholder?: string }[] = [
  { value: "eq", label: "Equals", needsValue: true, placeholder: "Value" },
  { value: "neq", label: "Not equals", needsValue: true, placeholder: "Value" },
  { value: "in", label: "Is one of (comma-separated)", needsValue: true, placeholder: "e.g. Executed, Registered" },
  { value: "notIn", label: "Is NOT one of (comma-separated)", needsValue: true, placeholder: "e.g. Resolved, Closed" },
  { value: "isNull", label: "Is empty (NULL)", needsValue: false },
  { value: "isNotNull", label: "Is not empty", needsValue: false },
  { value: "isTrue", label: "Is Yes / True", needsValue: false },
  { value: "isFalse", label: "Is No / False", needsValue: false },
  { value: "gt", label: "Greater than", needsValue: true, placeholder: "Number or date" },
  { value: "lt", label: "Less than", needsValue: true, placeholder: "Number or date" },
  { value: "gte", label: "Greater or equal", needsValue: true, placeholder: "Number or date" },
  { value: "lte", label: "Less or equal", needsValue: true, placeholder: "Number or date" },
];

type CondForm = {
  key: string | null;
  label: string;
  category: string;
  description: string;
  entity: string;
  matchMode: "matching_records" | "missing_or_match" | "payment_coverage";
  milestoneScope: "first" | "all" | "demand" | "extra";
  groupBy: "record" | "booking";
  latestOnly: boolean;
  contactOwnerField: "booking" | "entity";
  starts: string[];
  rules: ConditionRule[];
  completedRules: ConditionRule[];
  defaultTemplates: Record<string, ChannelTemplate>;
  isActive: boolean;
  isSystem: boolean;
};

const blankCondition = (entities: EntityMeta[]): CondForm => {
  const first = entities[0];
  return {
    key: null,
    label: "",
    category: "Custom",
    description: "",
    entity: first?.key || "booking",
    matchMode: "matching_records",
    milestoneScope: "all",
    groupBy: "booking",
    latestOnly: false,
    contactOwnerField: "booking",
    starts: first?.dateColumns?.[0]?.key ? [first.dateColumns[0].key] : ["BookingDate"],
    rules: [],
    completedRules: [],
    defaultTemplates: {},
    isActive: true,
    isSystem: false,
  };
};

const fromSituation = (s: Situation, entities: EntityMeta[]): CondForm => {
  const cfg = s.conditionConfig;
  const entityKey = cfg?.entity || entities[0]?.key || "booking";
  return {
    key: s.key,
    label: s.label,
    category: s.category || "General",
    description: s.description,
    entity: entityKey,
    matchMode: cfg?.matchMode || "matching_records",
    milestoneScope: cfg?.milestoneScope || "all",
    groupBy: cfg?.groupBy || "booking",
    latestOnly: !!cfg?.latestOnly,
    contactOwnerField: cfg?.contactOwnerField || "booking",
    starts: [...(s.starts || [])],
    rules: (cfg?.rules || []).map((r) => ({ ...r, value: Array.isArray(r.value) ? r.value.join(", ") : r.value })),
    completedRules: (cfg?.completedRules || []).map((r) => ({ ...r, value: Array.isArray(r.value) ? r.value.join(", ") : r.value })),
    defaultTemplates: { ...(s.defaultTemplates || {}) },
    isActive: s.isActive !== false,
    isSystem: !!s.isSystem,
  };
};

const RuleRowEditor: React.FC<{
  rules: ConditionRule[];
  columns: { name: string; type: string }[];
  onChange: (next: ConditionRule[]) => void;
  emptyText: string;
}> = ({ rules, columns, onChange, emptyText }) => {
  const addRow = () => onChange([...rules, { field: columns[0]?.name || "Status", op: "eq", value: "" }]);
  return (
    <div className="space-y-2">
      {!rules.length && <p className="text-[11px] text-muted-foreground italic">{emptyText}</p>}
      {rules.map((r, i) => {
        const opDef = OP_OPTIONS.find((o) => o.value === r.op) || OP_OPTIONS[0];
        return (
          <div key={i} className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_minmax(0,1fr)_auto] gap-2 items-center">
            <select
              className={GRID_INPUT}
              value={r.field}
              onChange={(e) => onChange(rules.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)))}
            >
              {columns.map((c) => (
                <option key={c.name} value={c.name}>
                  {fieldFriendlyLabel(c.name)} ({c.type})
                </option>
              ))}
            </select>
            <select
              className={GRID_INPUT}
              value={r.op}
              onChange={(e) => onChange(rules.map((x, j) => (j === i ? { ...x, op: e.target.value as RuleOperator } : x)))}
            >
              {OP_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {opDef.needsValue ? (
              <input
                className={GRID_INPUT}
                value={Array.isArray(r.value) ? r.value.join(", ") : String(r.value ?? "")}
                placeholder={opDef.placeholder || "Value"}
                onChange={(e) => onChange(rules.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
              />
            ) : (
              <span className="text-[11px] text-muted-foreground px-2">No value needed</span>
            )}
            <button
              type="button"
              onClick={() => onChange(rules.filter((_, j) => j !== i))}
              className="h-8 w-8 rounded-lg border border-border hover:bg-destructive/10 hover:text-destructive flex items-center justify-center text-muted-foreground"
              title="Remove condition row"
            >
              <Trash2 size={13} />
            </button>
          </div>
        );
      })}
      <button type="button" onClick={addRow} className={GRID_BTN}>
        <Plus size={12} /> Add Filter Condition
      </button>
    </div>
  );
};

export const ConditionStudio: React.FC<{
  meta: Meta;
  initialKey?: string | null;
  canEdit: boolean;
  canCreate: boolean;
  canDelete?: boolean;
  onClose: () => void;
  onSaved?: (savedKey: string) => void;
}> = ({ meta, initialKey, canEdit, canCreate, canDelete = false, onClose, onSaved }) => {
  const qc = useQueryClient();
  const fullQ = useQuery<Meta>({
    queryKey: [PAGE_KEY, "meta", "all"],
    queryFn: () => getJson(`${API}/situations?includeInactive=1`),
    staleTime: 0,
  });

  const liveMeta = fullQ.data || meta;
  const entities = liveMeta.entities || [];
  const allSituations = liveMeta.situations || [];
  const categories = useMemo(() => {
    const set = new Set(allSituations.map((s) => s.category || "General"));
    ["Payments & Billing", "Onboarding", "Legal & Agreements", "Possession & Handover", "Customer Service", "Custom"].forEach((c) =>
      set.add(c),
    );
    return [...set];
  }, [allSituations]);

  const [search, setSearch] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | "new">(initialKey || allSituations[0]?.key || "new");
  const [f, setF] = useState<CondForm>(() => {
    const found = initialKey ? allSituations.find((s) => s.key === initialKey) : allSituations[0];
    return found ? fromSituation(found, entities) : blankCondition(entities);
  });
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    matchCount: number;
    startField: string;
    samples: { bookingNo: string; customer: string; project: string; unit: string; itemLabel: string; amount: string | null; startDate: string | null }[];
  } | null>(null);
  const [tplChannel, setTplChannel] = useState<string>("Staff:Bell");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (selectedKey === "new") return;
    const found = allSituations.find((s) => s.key === selectedKey);
    if (found) setF(fromSituation(found, entities));
  }, [selectedKey, fullQ.data]);

  const entity = entities.find((e) => e.key === f.entity) || entities[0];
  const filteredSituations = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allSituations;
    return allSituations.filter((s) => `${s.label} ${s.category || ""} ${s.description}`.toLowerCase().includes(q));
  }, [allSituations, search]);

  const selectEntity = (entityKey: string) => {
    const nextEnt = entities.find((e) => e.key === entityKey);
    setTestResult(null);
    setF((prev) => ({
      ...prev,
      entity: entityKey,
      matchMode: nextEnt?.supportsPaymentCoverage ? prev.matchMode : prev.matchMode === "payment_coverage" ? "matching_records" : prev.matchMode,
      starts: nextEnt?.dateColumns?.length ? [nextEnt.dateColumns[0].key] : ["BookingDate"],
      rules: [],
      completedRules: [],
    }));
  };

  const toggleStart = (sk: string) => {
    setF((prev) => {
      const has = prev.starts.includes(sk);
      const next = has ? prev.starts.filter((x) => x !== sk) : [...prev.starts, sk];
      return { ...prev, starts: next.length ? next : prev.starts };
    });
  };

  const tplEntries = [
    ...(liveMeta.channels?.Staff || ["Bell", "Email", "SMS", "WhatsApp"]).map((c) => ({
      key: `Staff:${c}`,
      legacyKey: c,
      aud: "Staff" as const,
      ch: c,
      label: `Team ${c === "Bell" ? "Bell" : channelLabel(liveMeta, c)}`,
    })),
    ...(liveMeta.channels?.Customer || ["App", "Portal", "SMS", "WhatsApp", "Email"]).map((c) => ({
      key: `Customer:${c}`,
      legacyKey: c,
      aud: "Customer" as const,
      ch: c,
      label: `Customer ${c === "App" ? "App" : c === "Portal" ? "Portal" : channelLabel(liveMeta, c)}`,
    })),
  ];
  const activeTpl = tplEntries.find((t) => t.key === tplChannel) || tplEntries[0];
  const readTplValue = (entry: typeof activeTpl): ChannelTemplate =>
    f.defaultTemplates[entry.key]
    || (entry.aud === "Customer" || entry.ch === "Bell" ? f.defaultTemplates[entry.legacyKey] : undefined)
    || { title: "", body: "" };

  const payload = () => ({
    label: f.label,
    category: f.category,
    description: f.description,
    entity: f.entity,
    matchMode: f.matchMode,
    milestoneScope: f.milestoneScope,
    groupBy: f.groupBy,
    latestOnly: f.latestOnly,
    contactOwnerField: f.contactOwnerField,
    starts: f.starts,
    rules: f.rules,
    completedRules: f.completedRules,
    fields: entity?.fields,
    defaultTemplates: f.defaultTemplates,
    isActive: f.isActive,
  });

  const runLiveTest = async () => {
    setTesting(true);
    try {
      const res = await sendApi(`${API}/situations/test`, "POST", payload(), { skipRefresh: true, skipActivityLog: true });
      setTestResult(res);
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      if (selectedKey === "new" || !f.key) {
        const res = await sendApi(`${API}/situations`, "POST", payload());
        toast.success("Trigger condition created");
        await qc.invalidateQueries({ queryKey: [PAGE_KEY, "meta"] });
        setSelectedKey(res.key);
        onSaved?.(res.key);
      } else {
        await sendApi(`${API}/situations/${encodeURIComponent(f.key)}`, "PUT", payload());
        toast.success("Trigger condition updated");
        await qc.invalidateQueries({ queryKey: [PAGE_KEY, "meta"] });
        onSaved?.(f.key);
      }
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (nextActive: boolean) => {
    if (!f.key) return;
    setToggling(true);
    try {
      await sendApi(`${API}/situations/${encodeURIComponent(f.key)}/toggle`, "PATCH", { isActive: nextActive });
      toast.success(nextActive ? "Condition enabled" : "Condition disabled");
      setF((prev) => ({ ...prev, isActive: nextActive }));
      await qc.invalidateQueries({ queryKey: [PAGE_KEY] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setToggling(false);
    }
  };

  const readOnly = selectedKey === "new" ? !canCreate : !canEdit;

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent accent="crm" className="max-w-[1180px] w-[96vw] h-[88vh] p-0 sm:p-0 gap-0 sm:rounded-xl bg-card flex flex-col overflow-hidden">
        <DialogHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 px-6 py-3.5 pr-12 border-b border-border text-left shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="h-9 w-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Layers size={17} />
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-base font-semibold leading-snug">Trigger Conditions Library</DialogTitle>
              <DialogDescription className="text-xs mt-0.5">
                Configure CRM lifecycle conditions dynamically using live modules, fields, filter rules, and starter wording.
              </DialogDescription>
            </div>
          </div>
          {canCreate && (
            <button
              type="button"
              onClick={() => {
                setSelectedKey("new");
                setF(blankCondition(entities));
                setTestResult(null);
              }}
              className={GRID_BTN_BRAND}
            >
              <Plus size={13} /> New Condition
            </button>
          )}
        </DialogHeader>

        <div className="flex-1 min-h-0 grid lg:grid-cols-[270px_minmax(0,1fr)_310px]">
          {/* Column 1: Conditions List */}
          <aside className="border-r border-border bg-muted/25 flex flex-col min-h-0">
            <div className="p-3 border-b border-border space-y-2 shrink-0">
              <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  className={cn(GRID_INPUT, "pl-8")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search conditions…"
                />
              </div>
              <p className="text-[11px] text-muted-foreground">
                {allSituations.length} conditions configured across CRM
              </p>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filteredSituations.map((s) => {
                const active = selectedKey === s.key;
                return (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => {
                      setSelectedKey(s.key);
                      setF(fromSituation(s, entities));
                      setTestResult(null);
                    }}
                    className={cn(
                      "w-full text-left px-3 py-2 rounded-lg transition-colors border",
                      active ? "bg-primary/10 border-primary/40 text-foreground" : "border-transparent hover:bg-muted/50 text-foreground",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate">{s.label}</span>
                      <span
                        className={cn(
                          "h-1.5 w-1.5 rounded-full shrink-0",
                          s.isActive === false ? "bg-muted-foreground/40" : "bg-emerald-500",
                        )}
                      />
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate mt-0.5">{s.category || "General"}</p>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Column 2: Dynamic Builder */}
          <div className="overflow-y-auto p-5 space-y-5 border-r border-border">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  {selectedKey === "new" ? "New Condition" : "Condition Settings"}
                </span>
                {selectedKey !== "new" && <GridToneMark text={f.isActive ? "Active" : "Disabled"} tone={f.isActive ? "done" : "draft"} />}
              </div>
              {selectedKey !== "new" && canEdit && (
                <button
                  type="button"
                  onClick={() => toggleActive(!f.isActive)}
                  disabled={toggling}
                  className={GRID_BTN}
                >
                  <Power size={12} />
                  {f.isActive ? "Disable Condition" : "Enable Condition"}
                </button>
              )}
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <GridFormField label="Condition Name" required>
                <input
                  className={GRID_INPUT}
                  value={f.label}
                  disabled={readOnly}
                  onChange={(e) => setF((p) => ({ ...p, label: e.target.value }))}
                  placeholder="e.g. Sale deed draft pending customer approval"
                />
              </GridFormField>
              <GridFormField label="Category">
                <input
                  list="crm-cond-cats"
                  className={GRID_INPUT}
                  value={f.category}
                  disabled={readOnly}
                  onChange={(e) => setF((p) => ({ ...p, category: e.target.value }))}
                />
                <datalist id="crm-cond-cats">
                  {categories.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </GridFormField>
            </div>

            <GridFormField label="Plain-Language Description" required>
              <textarea
                rows={2}
                className={cn(GRID_INPUT, "h-auto py-2 resize-y")}
                value={f.description}
                disabled={readOnly}
                onChange={(e) => setF((p) => ({ ...p, description: e.target.value }))}
                placeholder="Explain when bookings enter this condition and when reminders automatically stop."
              />
            </GridFormField>

            <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-4">
              <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Database size={13} className="text-primary" /> CRM Module &amp; Matching Logic
              </p>

              <div className="grid sm:grid-cols-2 gap-3.5">
                <GridFormField label="CRM Module" required>
                  <select className={GRID_INPUT} value={f.entity} disabled={readOnly} onChange={(e) => selectEntity(e.target.value)}>
                    {entities.map((ent) => (
                      <option key={ent.key} value={ent.key}>
                        {ent.label}
                      </option>
                    ))}
                  </select>
                </GridFormField>
                <GridFormField label="How Bookings Should Match">
                  <select
                    className={GRID_INPUT}
                    value={f.matchMode}
                    disabled={readOnly}
                    onChange={(e) => setF((p) => ({ ...p, matchMode: e.target.value as CondForm["matchMode"] }))}
                  >
                    <option value="matching_records">Any record matching the filters below</option>
                    <option value="missing_or_match">Bookings missing a completed step / record</option>
                    {entity?.supportsPaymentCoverage && (
                      <option value="payment_coverage">Unpaid payment milestones (live receipt coverage)</option>
                    )}
                  </select>
                </GridFormField>
              </div>

              {f.matchMode === "payment_coverage" && (
                <GridFormField label="Payment Milestone Scope">
                  <select
                    className={GRID_INPUT}
                    value={f.milestoneScope}
                    disabled={readOnly}
                    onChange={(e) => setF((p) => ({ ...p, milestoneScope: e.target.value as CondForm["milestoneScope"] }))}
                  >
                    <option value="first">First booking milestone only</option>
                    <option value="all">All unpaid milestones</option>
                    <option value="demand">Milestones where a demand was raised</option>
                    <option value="extra">Extra charges &amp; parking dues</option>
                  </select>
                </GridFormField>
              )}

              <div className="grid sm:grid-cols-2 gap-3.5">
                <GridFormField label="Grouping">
                  <select
                    className={GRID_INPUT}
                    value={f.groupBy}
                    disabled={readOnly}
                    onChange={(e) => setF((p) => ({ ...p, groupBy: e.target.value as "record" | "booking" }))}
                  >
                    <option value="booking">One reminder per booking</option>
                    <option value="record">One per matching record</option>
                  </select>
                </GridFormField>
                <GridFormField label="Staff Owner Source">
                  <select
                    className={GRID_INPUT}
                    value={f.contactOwnerField}
                    disabled={readOnly}
                    onChange={(e) => setF((p) => ({ ...p, contactOwnerField: e.target.value as "booking" | "entity" }))}
                  >
                    <option value="booking">Booking salesperson</option>
                    <option value="entity">Record assignee (falls back to booking salesperson)</option>
                  </select>
                </GridFormField>
              </div>

              {f.matchMode === "missing_or_match" ? (
                <div className="space-y-2 pt-1">
                  <label className="text-xs font-medium text-foreground block">
                    Mark as Completed When Record Matches (bookings without such a record trigger reminders):
                  </label>
                  <RuleRowEditor
                    rules={f.completedRules}
                    columns={entity?.columns || []}
                    onChange={(completedRules) => setF((p) => ({ ...p, completedRules }))}
                    emptyText="Any existing record marks the booking done (no extra status filter)."
                  />
                </div>
              ) : (
                <div className="space-y-2 pt-1">
                  <label className="text-xs font-medium text-foreground block">
                    Only Trigger When Record Matches These Rules ({entity?.label}):
                  </label>
                  <RuleRowEditor
                    rules={f.rules}
                    columns={entity?.columns || []}
                    onChange={(rules) => setF((p) => ({ ...p, rules }))}
                    emptyText="No extra filter rows — base module criteria apply."
                  />
                </div>
              )}

              <div className="space-y-2">
                <label className="text-xs font-medium text-foreground block">
                  Available Reference Dates (for Schedule &amp; Hours):
                </label>
                <div className="flex flex-wrap gap-2">
                  {(entity?.dateColumns || []).map((dc) => {
                    const checked = f.starts.includes(dc.key);
                    return (
                      <label
                        key={dc.key}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer",
                          checked ? "border-primary bg-primary/10 text-primary font-medium" : "border-border bg-background/70 text-foreground",
                        )}
                      >
                        <input type="checkbox" checked={checked} disabled={readOnly} onChange={() => toggleStart(dc.key)} />
                        <span>{dc.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Starter Wording stored in DB */}
            <div className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <Sparkles size={13} className="text-primary" /> Starter Message Templates
                </p>
                <div className="flex flex-wrap gap-1">
                  {tplEntries.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setTplChannel(t.key)}
                      className={cn(
                        "px-2 py-0.5 rounded-md text-[11px] font-medium border",
                        tplChannel === t.key
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background/70 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
              {activeTpl && channelHasTitle(liveMeta, activeTpl.ch) && (
                <GridFormField label={`${activeTpl.label} Subject / Title`}>
                  <input
                    className={GRID_INPUT}
                    value={readTplValue(activeTpl).title || ""}
                    disabled={readOnly}
                    onChange={(e) =>
                      setF((p) => ({
                        ...p,
                        defaultTemplates: {
                          ...p.defaultTemplates,
                          [activeTpl.key]: { title: e.target.value, body: readTplValue(activeTpl).body || "" },
                        },
                      }))
                    }
                    placeholder="Optional default title"
                  />
                </GridFormField>
              )}
              {activeTpl && (
                <GridFormField label={`${activeTpl.label} Body`} hint={`Available tags: ${(entity?.fields || []).map((x) => `{${x}}`).join(" ")}`}>
                  <textarea
                    rows={3}
                    className={cn(GRID_INPUT, "h-auto py-2 resize-y")}
                    value={readTplValue(activeTpl).body || ""}
                    disabled={readOnly}
                    onChange={(e) =>
                      setF((p) => ({
                        ...p,
                        defaultTemplates: {
                          ...p.defaultTemplates,
                          [activeTpl.key]: { title: readTplValue(activeTpl).title, body: e.target.value },
                        },
                      }))
                    }
                    placeholder="Default message inserted when a user chooses this condition"
                  />
                </GridFormField>
              )}
            </div>
          </div>

          {/* Column 3: Live Condition Tester */}
          <aside className="bg-muted/20 p-4 flex flex-col gap-3 overflow-y-auto">
            <div>
              <p className="text-xs font-semibold text-foreground">Live Booking Match Check</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Tests these filter rules safely against current CRM records before saving.
              </p>
            </div>
            <button type="button" onClick={runLiveTest} disabled={testing} className={cn(GRID_BTN_BRAND, "w-full justify-center")}>
              <Play size={12} />
              {testing ? "Checking…" : "Test Condition Now"}
            </button>

            {testResult && (
              <div className="space-y-3">
                <div className="rounded-xl border border-border bg-background/80 p-3 flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">Matching bookings</span>
                  <span className={cn(NUM, "text-lg font-bold text-primary flex items-center gap-1")}>
                    <CheckCircle2 size={14} /> {testResult.matchCount}
                  </span>
                </div>
                {testResult.samples.length > 0 ? (
                  <div className="rounded-xl border border-border bg-background/80 divide-y divide-border overflow-hidden">
                    {testResult.samples.map((s, idx) => (
                      <div key={idx} className="px-3 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className={cn(NUM, "font-semibold text-foreground")}>{s.bookingNo}</span>
                          {s.startDate && <span className="text-[11px] text-muted-foreground">{fmtDay(s.startDate)}</span>}
                        </div>
                        <p className="text-muted-foreground truncate">
                          {s.customer} · {s.project} {s.unit}
                        </p>
                        {(s.itemLabel || s.amount) && (
                          <p className="text-[11px] text-foreground mt-0.5 truncate">
                            {s.itemLabel}
                            {s.amount ? ` · ${s.amount}` : ""}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground text-center py-4 rounded-lg border border-dashed border-border">
                    No active bookings currently match this filter.
                  </p>
                )}
              </div>
            )}
          </aside>
        </div>

        <DialogFooter className="px-6 py-3.5 border-t border-border bg-muted/40 shrink-0 sm:justify-between">
          <div className="flex items-center gap-3">
            <span className="text-[11px] text-muted-foreground">
              {f.key ? `Condition key: ${f.key}` : "Key will be generated automatically on save"}
            </span>
            {f.key && !f.isSystem && canDelete && (
              <button
                type="button"
                disabled={deleting || saving}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    await sendApi(`${API}/situations/${encodeURIComponent(f.key!)}`, "DELETE");
                    toast.success("Custom condition deleted");
                    await qc.invalidateQueries({ queryKey: [PAGE_KEY] });
                    onSaved?.("");
                    setSelectedKey("new");
                    setF(blankCondition(entities));
                  } catch (e: any) {
                    toast.error(translateError(e.message));
                  } finally {
                    setDeleting(false);
                  }
                }}
                className="text-xs text-destructive hover:underline font-medium inline-flex items-center gap-1"
              >
                <Trash2 size={12} /> {deleting ? "Deleting…" : "Delete"}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} disabled={saving || deleting} className={GRID_BTN}>
              Close
            </button>
            {!readOnly && (
              <button type="button" onClick={save} disabled={saving || deleting} className={GRID_BTN_BRAND}>
                {saving ? "Saving…" : selectedKey === "new" ? "Create Condition" : "Save Condition"}
              </button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
