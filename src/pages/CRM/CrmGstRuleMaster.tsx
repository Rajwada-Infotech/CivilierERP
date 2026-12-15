import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  Eye,
  FlaskConical,
  Layers,
  Pencil,
  Plus,
  Power,
  ReceiptText,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CrmAppPage,
  CrmGrid,
  CrmRowMenu,
  exportGrid,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GridColumnChooser,
  GridFormField,
  GridSearch,
  GridTabs,
  GridToneMark,
  useGridPrefs,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import { type CrmSort } from "@/hooks/useCrmListState";
import { cn } from "@/lib/utils";
import { fmtAmount as fmtAmountWith } from "@/lib/format";

const API = "/api/crm-gst-rule";
const OPTIONS_KEY = ["crm-gst-rules", "options"];
const NUM = "tabular-nums";

const APPLIES_TO_LABELS: Record<string, string> = {
  UNIT_PARKING: "Unit & Parking",
  EXTRA_WORK: "Extra Work",
  CONSTRUCTION_ON_CUSTOMER_LAND: "Construction on Customer Land",
  RESALE_FEE: "Resale Fee",
  EXTRA_WORK_LAND: "Extra Work (Plot/Land)",
  RESALE_FEE_LAND: "Resale Fee (Plot/Land)",
};

type GstStatusTab = "all" | "active" | "missing_hsn" | "retired";

interface GstOptions {
  appliesTo: string[];
  hsn: { code: string; label: string }[];
  coverage?: { commercialUnits: number; commercialRules: number } | null;
}

interface RawGstRule {
  Id: number;
  Name: string;
  AppliesTo: string;
  HsnCode: string | null;
  MinValue: number | null;
  MaxValue: number | null;
  LandOwnedByCustomer: boolean | number | null;
  ForCommercial: boolean | number | null;
  Priority: number;
  IsActive: boolean | number;
  Notes: string | null;
  HsnDescription?: string | null;
  HsnRate?: number | null;
}

interface GstRuleRow {
  id: number;
  Id: number;
  Name: string;
  AppliesTo: string;
  HsnCode: string;
  MinValue: string;
  MaxValue: string;
  MinNum: number | null;
  MaxNum: number | null;
  LandOwnedByCustomer: "" | "1" | "0";
  ForCommercial: "" | "1" | "0";
  LandBool: boolean | null;
  CommercialBool: boolean | null;
  Priority: number;
  IsActive: boolean;
  Notes: string;
  HsnRate: number | null;
  HsnDescription: string | null;
  HsnMissing: boolean;
  BandText: string;
  UsageText: string;
  LandText: string;
  HsnText: string;
}

interface GstRuleForm {
  Name: string;
  AppliesTo: string;
  HsnCode: string;
  MinValue: string;
  MaxValue: string;
  ForCommercial: "" | "1" | "0";
  LandOwnedByCustomer: "" | "1" | "0";
  Priority: string;
  Notes: string;
  IsActive: boolean;
}

const EMPTY_FORM: GstRuleForm = {
  Name: "",
  AppliesTo: "",
  HsnCode: "",
  MinValue: "",
  MaxValue: "",
  ForCommercial: "",
  LandOwnedByCustomer: "",
  Priority: "100",
  Notes: "",
  IsActive: true,
};

const inr = (v: number | null | undefined) => fmtAmountWith(v, { maxDecimals: 0 });
const tri = (v: boolean | number | null | undefined): "" | "1" | "0" =>
  v === true || v === 1 ? "1" : v === false || v === 0 ? "0" : "";
const triBool = (v: boolean | number | null | undefined): boolean | null =>
  v === true || v === 1 ? true : v === false || v === 0 ? false : null;

async function fetchOptions(): Promise<GstOptions> {
  const r = await fetchWithAuth(`${API}/options`);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || "Couldn't load GST rule options");
  return body;
}

async function fetchRules(): Promise<GstRuleRow[]> {
  const res = await fetchWithAuth(API);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error || "Couldn't load GST rules");
  return (Array.isArray(body) ? (body as RawGstRule[]) : []).map((r) => {
    const minNum = r.MinValue != null ? Number(r.MinValue) : null;
    const maxNum = r.MaxValue != null ? Number(r.MaxValue) : null;
    const landBool = triBool(r.LandOwnedByCustomer);
    const commBool = triBool(r.ForCommercial);
    const hsnRate = r.HsnRate != null ? Number(r.HsnRate) : null;
    const hsnCode = r.HsnCode || "";
    const hsnMissing = Boolean(hsnCode && hsnRate == null);
    return {
      id: r.Id,
      Id: r.Id,
      Name: r.Name,
      AppliesTo: r.AppliesTo,
      HsnCode: hsnCode,
      MinValue: r.MinValue != null ? String(r.MinValue) : "",
      MaxValue: r.MaxValue != null ? String(r.MaxValue) : "",
      MinNum: minNum,
      MaxNum: maxNum,
      LandOwnedByCustomer: tri(r.LandOwnedByCustomer),
      ForCommercial: tri(r.ForCommercial),
      LandBool: landBool,
      CommercialBool: commBool,
      Priority: Number(r.Priority ?? 100),
      IsActive: Boolean(r.IsActive),
      Notes: r.Notes || "",
      HsnRate: hsnRate,
      HsnDescription: r.HsnDescription || null,
      HsnMissing: hsnMissing,
      BandText:
        minNum == null && maxNum == null
          ? "Any amount"
          : [minNum != null ? `Above ${inr(minNum)}` : null, maxNum != null ? `Up to ${inr(maxNum)}` : null]
              .filter(Boolean)
              .join(", "),
      UsageText: commBool === true ? "Commercial" : commBool === false ? "Residential" : "Any",
      LandText: landBool === true ? "Customer's land" : landBool === false ? "Developer land" : "Any",
      HsnText: hsnCode ? `${hsnCode}${hsnRate != null ? ` · ${hsnRate}%` : ""}` : "—",
    };
  });
}

const CrmGstRuleMaster: React.FC = () => {
  const rights = usePageRights("crm-gst-rule-master");
  const qc = useQueryClient();
  const ask = useSheetAsk();

  const [statusTab, setStatusTab] = useState<GstStatusTab>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CrmSort>({ key: "Priority", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<Map<string | number, GstRuleRow>>(() => new Map());

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<GstRuleForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [viewRule, setViewRule] = useState<GstRuleRow | null>(null);
  const [simOpen, setSimOpen] = useState(false);
  const [simAppliesTo, setSimAppliesTo] = useState("UNIT_PARKING");
  const [simAmount, setSimAmount] = useState("5500000");
  const [simCommercial, setSimCommercial] = useState<"" | "1" | "0">("0");
  const [simLand, setSimLand] = useState<"" | "1" | "0">("0");

  const {
    data: rows = [],
    isLoading,
    isError,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["crm-gst-rules"],
    queryFn: fetchRules,
    staleTime: 60 * 1000,
  });

  const { data: options, isError: optionsFailed } = useQuery({
    queryKey: OPTIONS_KEY,
    queryFn: fetchOptions,
    staleTime: 60 * 1000,
  });

  const coverage = options?.coverage;
  const appliesToList = useMemo(() => {
    const base = options?.appliesTo ?? Object.keys(APPLIES_TO_LABELS);
    return [...new Set([...base, ...rows.map((r) => r.AppliesTo)])].filter(Boolean).sort();
  }, [options, rows]);

  const send = async (url: string, method: string, record?: Record<string, unknown>) => {
    const res = await fetchWithAuth(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: record ? JSON.stringify(record) : undefined,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || "Request failed. Please try again.");
  };

  const openCreate = () => {
    setEditingId(null);
    setForm({
      ...EMPTY_FORM,
      AppliesTo: appliesToList[0] || "UNIT_PARKING",
      HsnCode: options?.hsn?.[0]?.code || "",
    });
    setFormOpen(true);
  };

  const openEdit = (r: GstRuleRow) => {
    setEditingId(r.Id);
    setForm({
      Name: r.Name,
      AppliesTo: r.AppliesTo,
      HsnCode: r.HsnCode,
      MinValue: r.MinValue,
      MaxValue: r.MaxValue,
      ForCommercial: r.ForCommercial,
      LandOwnedByCustomer: r.LandOwnedByCustomer,
      Priority: String(r.Priority),
      Notes: r.Notes,
      IsActive: r.IsActive,
    });
    setFormOpen(true);
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!form.Name.trim() || !form.AppliesTo || !form.HsnCode) {
      toast.warning("Rule name, supply category, and HSN code are required");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        Name: form.Name.trim(),
        AppliesTo: form.AppliesTo,
        HsnCode: form.HsnCode,
        MinValue: form.MinValue === "" ? null : form.MinValue,
        MaxValue: form.MaxValue === "" ? null : form.MaxValue,
        ForCommercial: form.ForCommercial,
        LandOwnedByCustomer: form.LandOwnedByCustomer,
        Priority: form.Priority === "" ? 100 : Number(form.Priority),
        Notes: form.Notes.trim(),
        IsActive: form.IsActive,
      };
      if (editingId != null) {
        await send(`${API}/${editingId}`, "PUT", payload);
        toast.success("GST rule updated");
      } else {
        await send(API, "POST", payload);
        toast.success("GST rule created");
      }
      setFormOpen(false);
      qc.invalidateQueries({ queryKey: ["crm-gst-rules"] });
      qc.invalidateQueries({ queryKey: OPTIONS_KEY });
    } catch (err: unknown) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (r: GstRuleRow) => {
    try {
      if (r.IsActive) {
        if (
          !(await ask.confirm(`Retire GST rule "${r.Name}"? Past bookings keep their tax snapshot.`, {
            okLabel: "Retire",
            danger: true,
          }))
        ) {
          return;
        }
        await send(`${API}/${r.Id}`, "DELETE");
        toast.success("GST rule retired");
      } else {
        await send(`${API}/${r.Id}`, "PUT", {
          Name: r.Name,
          AppliesTo: r.AppliesTo,
          HsnCode: r.HsnCode,
          MinValue: r.MinNum,
          MaxValue: r.MaxNum,
          ForCommercial: r.ForCommercial,
          LandOwnedByCustomer: r.LandOwnedByCustomer,
          Priority: r.Priority,
          Notes: r.Notes,
          IsActive: true,
        });
        toast.success("GST rule reactivated");
      }
      qc.invalidateQueries({ queryKey: ["crm-gst-rules"] });
      qc.invalidateQueries({ queryKey: OPTIONS_KEY });
    } catch (err: unknown) {
      toast.error((err as Error).message);
    }
  };

  const stats = useMemo(() => {
    const active = rows.filter((r) => r.IsActive).length;
    const missingHsn = rows.filter((r) => r.IsActive && r.HsnMissing).length;
    const retired = rows.length - active;
    const categories = new Set(rows.filter((r) => r.IsActive).map((r) => r.AppliesTo)).size;
    return { total: rows.length, active, missingHsn, retired, categories };
  }, [rows]);

  // Exact client mirror of backend/services/gstRules.js resolveHsnCode precedence
  const simMatch = useMemo(() => {
    const amount = Number(simAmount) || 0;
    const commVal = simCommercial === "1" ? true : simCommercial === "0" ? false : null;
    const landVal = simLand === "1" ? true : simLand === "0" ? false : null;

    const candidates = rows.filter((r) => {
      if (!r.IsActive) return false;
      if (r.AppliesTo !== simAppliesTo) return false;
      if (r.MinNum != null && !(amount > r.MinNum)) return false;
      if (r.MaxNum != null && !(amount <= r.MaxNum)) return false;
      if (landVal == null ? r.LandBool !== null : r.LandBool !== null && r.LandBool !== landVal) return false;
      if (commVal == null ? r.CommercialBool !== null : r.CommercialBool !== null && r.CommercialBool !== commVal) {
        return false;
      }
      return true;
    });

    candidates.sort((a, b) => {
      const aLandSpec = a.LandBool == null ? 1 : 0;
      const bLandSpec = b.LandBool == null ? 1 : 0;
      if (aLandSpec !== bLandSpec) return aLandSpec - bLandSpec;
      const aCommSpec = a.CommercialBool == null ? 1 : 0;
      const bCommSpec = b.CommercialBool == null ? 1 : 0;
      if (aCommSpec !== bCommSpec) return aCommSpec - bCommSpec;
      if (a.Priority !== b.Priority) return a.Priority - b.Priority;
      return a.Id - b.Id;
    });

    const winner = candidates[0] || null;
    const rate = winner?.HsnRate ?? null;
    const gstAmount = rate != null ? (amount * rate) / 100 : null;
    return { winner, gstAmount, totalWithGst: gstAmount != null ? amount + gstAmount : null };
  }, [rows, simAppliesTo, simAmount, simCommercial, simLand]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (statusTab === "active" && !r.IsActive) return false;
      if (statusTab === "retired" && r.IsActive) return false;
      if (statusTab === "missing_hsn" && !(r.IsActive && r.HsnMissing)) return false;
      if (!q) return true;
      return (
        r.Name.toLowerCase().includes(q) ||
        r.AppliesTo.toLowerCase().includes(q) ||
        (APPLIES_TO_LABELS[r.AppliesTo] || "").toLowerCase().includes(q) ||
        r.HsnCode.toLowerCase().includes(q) ||
        r.UsageText.toLowerCase().includes(q)
      );
    });
  }, [rows, statusTab, search]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    const dir = sort.dir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (sort.key === "Priority") return (a.Priority - b.Priority) * dir;
      if (sort.key === "IsActive") return (Number(a.IsActive) - Number(b.IsActive)) * dir;
      const va = String((a as unknown as Record<string, unknown>)[sort.key] ?? "");
      const vb = String((b as unknown as Record<string, unknown>)[sort.key] ?? "");
      return va.localeCompare(vb, "en", { sensitivity: "base" }) * dir;
    });
    return list;
  }, [filtered, sort]);

  const cols: GridCol<GstRuleRow>[] = useMemo(
    () => [
      {
        id: "Name",
        label: "Rule",
        locked: true,
        sortKey: "Name",
        csv: (r) => r.Name,
        cell: (r) => (
          <div className="py-0.5">
            <div className="font-semibold text-foreground">{r.Name}</div>
            {r.Notes && <div className="text-[11px] text-muted-foreground truncate max-w-[240px]">{r.Notes}</div>}
          </div>
        ),
      },
      {
        id: "AppliesTo",
        label: "Supply Category",
        sortKey: "AppliesTo",
        csv: (r) => r.AppliesTo,
        cell: (r) => (
          <div>
            <div className="text-xs font-medium text-foreground">{APPLIES_TO_LABELS[r.AppliesTo] || r.AppliesTo}</div>
            <div className="text-[10px] font-mono text-muted-foreground">{r.AppliesTo}</div>
          </div>
        ),
      },
      {
        id: "BandText",
        label: "Amount Slab",
        csv: (r) => r.BandText,
        cell: (r) => <span className={cn("text-xs text-foreground", NUM)}>{r.BandText}</span>,
      },
      {
        id: "UsageText",
        label: "Qualifiers",
        csv: (r) => `${r.UsageText} · ${r.LandText}`,
        cell: (r) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium border",
                r.CommercialBool === true
                  ? "bg-blue-500/10 border-blue-500/25 text-blue-700 dark:text-blue-300"
                  : r.CommercialBool === false
                    ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300"
                    : "bg-muted border-border text-muted-foreground",
              )}
            >
              {r.UsageText}
            </span>
            {r.LandBool !== null && (
              <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                {r.LandText}
              </span>
            )}
          </div>
        ),
      },
      {
        id: "HsnText",
        label: "HSN & Rate",
        sortKey: "HsnCode",
        csv: (r) => r.HsnText,
        cell: (r) =>
          r.HsnMissing ? (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive"
              title="This HSN code isn't active in HSN Master"
            >
              {r.HsnCode} · Missing
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary tabular-nums">
              <span>{r.HsnCode}</span>
              {r.HsnRate != null && <span>· {r.HsnRate}%</span>}
            </span>
          ),
      },
      {
        id: "Priority",
        label: "Priority",
        align: "right",
        sortKey: "Priority",
        csv: (r) => r.Priority,
        cell: (r) => <span className={cn("text-xs text-muted-foreground", NUM)}>{r.Priority}</span>,
      },
      {
        id: "IsActive",
        label: "Status",
        sortKey: "IsActive",
        csv: (r) => (r.IsActive ? "Active" : "Retired"),
        cell: (r) => <GridToneMark tone={r.IsActive ? "done" : "draft"} text={r.IsActive ? "Active" : "Retired"} />,
      },
      {
        id: "actions",
        label: "",
        align: "right",
        locked: true,
        cell: (r) => (
          <CrmRowMenu
            items={[
              {
                label: "View Rule",
                icon: Eye,
                onClick: () => setViewRule(r),
              },
              ...(rights.canEdit
                ? [
                    {
                      label: "Edit Rule",
                      icon: Pencil,
                      onClick: () => openEdit(r),
                    },
                  ]
                : []),
              ...(r.IsActive ? rights.canDelete : rights.canEdit)
                ? [
                    {
                      label: r.IsActive ? "Retire Rule" : "Reactivate Rule",
                      icon: Power,
                      danger: r.IsActive,
                      onClick: () => handleToggleActive(r),
                    },
                  ]
                : [],
            ]}
          />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rights.canEdit, rights.canDelete],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-gst-rule-master", cols);
  const paged = sorted.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div className="space-y-4">
      {ask.node}
      <Breadcrumbs items={["CRM", "Setup", "GST Rules"]} />

      <CrmAppPage
        icon={ReceiptText}
        section="CRM · Setup"
        title="GST Rules"
        subtitle="Configure which HSN tax code governs each sale by supply category, amount slab, residential/commercial usage, and land ownership."
        actions={
          <>
            <button type="button" onClick={() => refetch()} disabled={isFetching} className={GRID_BTN}>
              <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setSimOpen((v) => !v)}
              className={cn(GRID_BTN, simOpen && "border-primary text-primary bg-primary/5")}
            >
              <FlaskConical className="h-3.5 w-3.5" />
              {simOpen ? "Hide Tester" : "Test Rules"}
            </button>
            {rights.canExport && (
              <button
                type="button"
                onClick={() => exportGrid(sorted, cols, "gst-rules")}
                disabled={sorted.length === 0}
                className={GRID_BTN}
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            )}
            {rights.canCreate && (
              <button type="button" onClick={openCreate} className={GRID_BTN_BRAND}>
                <Plus className="h-3.5 w-3.5" />
                New Rule
              </button>
            )}
          </>
        }
      >
        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => {
              setStatusTab("all");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              statusTab === "all" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Total Rules</span>
              <span className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Layers size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.total.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {stats.active} active · {stats.retired} retired
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusTab("active");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              statusTab === "active" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Active Rules</span>
              <span className="h-8 w-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.active.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Across {stats.categories} supply {stats.categories === 1 ? "category" : "categories"}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusTab("missing_hsn");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              statusTab === "missing_hsn" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Missing HSN Link</span>
              <span
                className={cn(
                  "h-8 w-8 rounded-lg flex items-center justify-center",
                  stats.missingHsn > 0
                    ? "bg-destructive/10 text-destructive"
                    : "bg-muted text-muted-foreground",
                )}
              >
                <ShieldAlert size={15} />
              </span>
            </div>
            <div>
              <div
                className={cn(
                  "text-2xl font-bold tracking-tight",
                  stats.missingHsn > 0 ? "text-destructive" : "text-foreground",
                  NUM,
                )}
              >
                {isLoading ? "…" : stats.missingHsn.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {stats.missingHsn > 0 ? "Needs active HSN in HSN Master" : "All active rules linked"}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusTab("retired");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              statusTab === "retired" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Retired Rules</span>
              <span className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center text-muted-foreground">
                <Archive size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.retired.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Kept for historical bookings</p>
            </div>
          </button>
        </div>

        {/* Live GST Rule Tester */}
        {simOpen && (
          <div className={cn(GRID_CARD, "p-4 space-y-3 bg-gradient-to-br from-card via-card to-primary/[0.03]")}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                  <FlaskConical className="h-3.5 w-3.5" />
                </span>
                <div>
                  <div className="text-xs font-semibold text-foreground">Live GST Rule Resolution Simulator</div>
                  <div className="text-[11px] text-muted-foreground">
                    Tests exact backend precedence: Supply Category → Amount Slab → Specificity (Land &amp; Usage) → Priority.
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <GridFormField label="Supply Category">
                <select
                  className={GRID_INPUT}
                  value={simAppliesTo}
                  onChange={(e) => setSimAppliesTo(e.target.value)}
                >
                  {appliesToList.map((a) => (
                    <option key={a} value={a}>
                      {APPLIES_TO_LABELS[a] || a}
                    </option>
                  ))}
                </select>
              </GridFormField>

              <GridFormField label="Pre-Tax Amount (₹)">
                <input
                  type="number"
                  min="0"
                  className={cn(GRID_INPUT, NUM)}
                  value={simAmount}
                  onChange={(e) => setSimAmount(e.target.value)}
                />
              </GridFormField>

              <GridFormField label="Unit Usage">
                <select
                  className={GRID_INPUT}
                  value={simCommercial}
                  onChange={(e) => setSimCommercial(e.target.value as "" | "1" | "0")}
                >
                  <option value="0">Residential</option>
                  <option value="1">Commercial</option>
                  <option value="">Unknown / Any</option>
                </select>
              </GridFormField>

              <GridFormField label="Land Ownership">
                <select
                  className={GRID_INPUT}
                  value={simLand}
                  onChange={(e) => setSimLand(e.target.value as "" | "1" | "0")}
                >
                  <option value="0">Developer / Company Land</option>
                  <option value="1">Customer&apos;s Land</option>
                  <option value="">Unknown / Any</option>
                </select>
              </GridFormField>
            </div>

            <div className="rounded-lg border border-border bg-muted/20 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              {simMatch.winner ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground">Winning Rule:</span>
                    <button
                      type="button"
                      onClick={() => setViewRule(simMatch.winner)}
                      className="font-semibold text-foreground hover:text-primary hover:underline"
                    >
                      {simMatch.winner.Name}
                    </button>
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 font-semibold text-primary tabular-nums">
                      HSN {simMatch.winner.HsnCode}
                      {simMatch.winner.HsnRate != null ? ` (${simMatch.winner.HsnRate}%)` : ""}
                    </span>
                  </div>
                  {simMatch.gstAmount != null && (
                    <div className={cn("font-semibold text-foreground", NUM)}>
                      GST {inr(Math.round(simMatch.gstAmount))} · Total {inr(Math.round(simMatch.totalWithGst!))}
                    </div>
                  )}
                </>
              ) : (
                <span className="text-amber-700 dark:text-amber-400">
                  No active rule matches this combination — add a rule or adjust slab/qualifiers.
                </span>
              )}
            </div>
          </div>
        )}

        {/* Warnings */}
        {coverage && coverage.commercialUnits > 0 && coverage.commercialRules === 0 && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              <strong>{coverage.commercialUnits}</strong> active commercial unit(s) exist, but no active rule targets{" "}
              <strong>Commercial units only</strong>. They are currently falling back to generic/residential rules.
            </span>
          </div>
        )}

        {optionsFailed && (
          <div className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-2.5 text-xs text-destructive">
            Couldn&apos;t load supply categories or HSN codes. Refresh to try again.
          </div>
        )}

        {/* Main Workspace Card */}
        <div className={cn(GRID_CARD, "p-4 space-y-3")}>
          <GridTabs
            active={statusTab}
            label="GST rule filter"
            onChange={(v) => {
              setStatusTab(v as GstStatusTab);
              setPage(1);
            }}
            tabs={[
              { key: "all", label: "All Rules", count: stats.total },
              { key: "active", label: "Active", count: stats.active },
              { key: "missing_hsn", label: "Missing HSN", count: stats.missingHsn },
              { key: "retired", label: "Retired", count: stats.retired },
            ]}
          />

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex-1 min-w-[240px] max-w-md">
              <GridSearch
                value={search}
                onChange={(v) => {
                  setSearch(v);
                  setPage(1);
                }}
                placeholder="Search rule name, category, HSN code, usage…"
              />
            </div>
            <GridColumnChooser cols={cols} prefs={prefs} onChange={setPrefs} />
          </div>

          {isError && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-center justify-between">
              <span>{(error as Error)?.message || "Couldn't load GST rules."}</span>
              <button type="button" onClick={() => refetch()} className={GRID_BTN}>
                Retry
              </button>
            </div>
          )}

          <CrmGrid
            rows={paged}
            cols={cols}
            prefs={prefs}
            onPrefs={setPrefs}
            rowKey={(r) => r.Id}
            onRowClick={(r) => setViewRule(r)}
            loading={isLoading}
            fetching={isFetching}
            sort={sort}
            onSort={(k) =>
              setSort((prev) => ({ key: k, dir: prev.key === k && prev.dir === "asc" ? "desc" : "asc" }))
            }
            selected={selected}
            onSelect={setSelected}
            page={page}
            pageSize={pageSize}
            total={sorted.length}
            onPage={setPage}
            onPageSize={(n) => {
              setPageSize(n);
              setPage(1);
            }}
            empty={
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  {search || statusTab !== "all" ? "No matching GST rules" : "No GST rules configured yet"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {search || statusTab !== "all"
                    ? "Try clearing your search or switching tabs."
                    : "Create your first GST rule to map supply categories to HSN codes."}
                </p>
              </div>
            }
          />
        </div>
      </CrmAppPage>

      {/* Create / Edit GST Rule Modal */}
      <Dialog open={formOpen} onOpenChange={(o) => { if (!o) setFormOpen(false); }}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId != null ? "Edit GST Rule" : "New GST Rule"}</DialogTitle>
            <DialogDescription>
              Choose which HSN code applies based on supply category, pre-tax amount band, usage, and land ownership.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <GridFormField label="Rule Name" required wide>
                <input
                  className={GRID_INPUT}
                  value={form.Name}
                  onChange={(e) => setForm((p) => ({ ...p, Name: e.target.value }))}
                  placeholder="e.g. Affordable Housing (<= 45L)"
                  required
                />
              </GridFormField>

              <GridFormField label="Supply Category (Applies To)" required>
                <select
                  className={GRID_INPUT}
                  value={form.AppliesTo}
                  onChange={(e) => setForm((p) => ({ ...p, AppliesTo: e.target.value }))}
                  required
                >
                  <option value="">Select category…</option>
                  {appliesToList.map((a) => (
                    <option key={a} value={a}>
                      {APPLIES_TO_LABELS[a] ? `${APPLIES_TO_LABELS[a]} (${a})` : a}
                    </option>
                  ))}
                </select>
              </GridFormField>

              <GridFormField label="HSN Code (rate comes from HSN Master)" required>
                <select
                  className={GRID_INPUT}
                  value={form.HsnCode}
                  onChange={(e) => setForm((p) => ({ ...p, HsnCode: e.target.value }))}
                  required
                >
                  <option value="">Select HSN code…</option>
                  {(options?.hsn || []).map((h) => (
                    <option key={h.code} value={h.code}>
                      {h.label}
                    </option>
                  ))}
                </select>
              </GridFormField>

              <GridFormField label="Above Amount (₹)" hint="Exclusive lower bound · blank = no minimum">
                <input
                  type="number"
                  min="0"
                  className={cn(GRID_INPUT, NUM)}
                  value={form.MinValue}
                  onChange={(e) => setForm((p) => ({ ...p, MinValue: e.target.value }))}
                  placeholder="No lower limit"
                />
              </GridFormField>

              <GridFormField label="Up to & Including (₹)" hint="Inclusive upper bound · blank = no maximum">
                <input
                  type="number"
                  min="0"
                  className={cn(GRID_INPUT, NUM)}
                  value={form.MaxValue}
                  onChange={(e) => setForm((p) => ({ ...p, MaxValue: e.target.value }))}
                  placeholder="No upper limit"
                />
              </GridFormField>

              <GridFormField label="Unit Usage">
                <select
                  className={GRID_INPUT}
                  value={form.ForCommercial}
                  onChange={(e) => setForm((p) => ({ ...p, ForCommercial: e.target.value as "" | "1" | "0" }))}
                >
                  <option value="">Any usage</option>
                  <option value="0">Residential units only</option>
                  <option value="1">Commercial units only</option>
                </select>
              </GridFormField>

              <GridFormField label="Land Owned by Customer">
                <select
                  className={GRID_INPUT}
                  value={form.LandOwnedByCustomer}
                  onChange={(e) => setForm((p) => ({ ...p, LandOwnedByCustomer: e.target.value as "" | "1" | "0" }))}
                >
                  <option value="">Doesn&apos;t matter</option>
                  <option value="0">No (Developer / Company land)</option>
                  <option value="1">Yes (Customer&apos;s land)</option>
                </select>
              </GridFormField>

              <GridFormField label="Priority" hint="Lower number wins if specificity ties">
                <input
                  type="number"
                  className={cn(GRID_INPUT, NUM)}
                  value={form.Priority}
                  onChange={(e) => setForm((p) => ({ ...p, Priority: e.target.value }))}
                />
              </GridFormField>

              <GridFormField label="Notes" wide>
                <input
                  className={GRID_INPUT}
                  value={form.Notes}
                  onChange={(e) => setForm((p) => ({ ...p, Notes: e.target.value }))}
                  placeholder="Optional internal note or circular reference"
                />
              </GridFormField>
            </div>

            <label className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={form.IsActive}
                onChange={(e) => setForm((p) => ({ ...p, IsActive: e.target.checked }))}
                className="h-4 w-4 rounded border-input accent-primary"
              />
              <span>Active (used when calculating GST on bookings &amp; invoices)</span>
            </label>

            <DialogFooter>
              <button type="button" onClick={() => setFormOpen(false)} className={GRID_BTN}>
                Cancel
              </button>
              <button type="submit" disabled={saving} className={GRID_BTN_BRAND}>
                {saving ? "Saving…" : editingId != null ? "Save Changes" : "Create Rule"}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* View Rule Details Modal */}
      <Dialog open={!!viewRule} onOpenChange={(o) => { if (!o) setViewRule(null); }}>
        <DialogContent className="sm:max-w-lg">
          {viewRule && (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2.5">
                  <span>{viewRule.Name}</span>
                  <GridToneMark tone={viewRule.IsActive ? "done" : "draft"} text={viewRule.IsActive ? "Active" : "Retired"} />
                </DialogTitle>
                <DialogDescription>
                  {APPLIES_TO_LABELS[viewRule.AppliesTo] || viewRule.AppliesTo} ({viewRule.AppliesTo})
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-3.5 rounded-xl border border-border p-4 text-xs">
                <div>
                  <div className="text-muted-foreground">HSN Code &amp; Rate</div>
                  <div className={cn("mt-1 font-semibold text-foreground", NUM)}>
                    {viewRule.HsnMissing ? `${viewRule.HsnCode} (Missing in HSN Master)` : viewRule.HsnText}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Amount Slab</div>
                  <div className={cn("mt-1 font-medium text-foreground", NUM)}>{viewRule.BandText}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Unit Usage</div>
                  <div className="mt-1 font-medium text-foreground">{viewRule.UsageText}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Land Ownership</div>
                  <div className="mt-1 font-medium text-foreground">{viewRule.LandText}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Priority</div>
                  <div className={cn("mt-1 font-medium text-foreground", NUM)}>{viewRule.Priority}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Notes</div>
                  <div className="mt-1 font-medium text-foreground">{viewRule.Notes || "—"}</div>
                </div>
              </div>

              <DialogFooter>
                <button type="button" onClick={() => setViewRule(null)} className={GRID_BTN}>
                  Close
                </button>
                {rights.canEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = viewRule;
                      setViewRule(null);
                      openEdit(target);
                    }}
                    className={GRID_BTN_BRAND}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit Rule
                  </button>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CrmGstRuleMaster;
