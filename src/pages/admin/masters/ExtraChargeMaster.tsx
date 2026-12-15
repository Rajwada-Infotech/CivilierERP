import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Archive,
  CheckCircle2,
  Download,
  Eye,
  IndianRupee,
  Layers,
  Pencil,
  Plus,
  PlusCircle,
  Power,
  Printer,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
import { safeHtml } from "@/utils/escapeHtml";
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

const API = "/api/extra-charge-master";
const NUM = "tabular-nums";

type ChargeStatusTab = "all" | "active" | "in_use" | "inactive";

interface RawExtraCharge {
  Id: number;
  ChargeName: string;
  DefaultAmount: number | null;
  GstRate: number | null;
  IsActive: boolean | number;
  UseCount?: number;
  ActiveUseCount?: number;
  TotalBilledAmount?: number;
}

interface ExtraChargeRow {
  id: number;
  chargeName: string;
  defaultAmount: number | null;
  gstRate: number;
  isActive: boolean;
  useCount: number;
  activeUseCount: number;
  totalBilledAmount: number;
}

interface ExtraChargeUsageRow {
  Id: number;
  BookingId: number | null;
  ApplicationId: number | null;
  BookingNo: string | null;
  ApplicationNo: string | null;
  ApplicantName: string | null;
  ProjectName: string | null;
  UnitNo: string | null;
  Description: string | null;
  Amount: number | null;
  GstRate: number | null;
  TotalAmount: number | null;
}

interface ChargeForm {
  chargeName: string;
  defaultAmount: string;
  gstRate: string;
  isActive: boolean;
}

const EMPTY_FORM: ChargeForm = {
  chargeName: "",
  defaultAmount: "",
  gstRate: "18",
  isActive: true,
};

const fmtINR = (v: number | null | undefined) => fmtAmountWith(v, { maxDecimals: 2 });

async function fetchChargeTypes(): Promise<ExtraChargeRow[]> {
  const res = await fetchWithAuth(API);
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error || "Couldn't load extra charge types.");
  return (Array.isArray(body) ? (body as RawExtraCharge[]) : []).map((item) => ({
    id: item.Id,
    chargeName: item.ChargeName ?? "",
    defaultAmount: item.DefaultAmount != null ? Number(item.DefaultAmount) : null,
    gstRate: item.GstRate != null ? Number(item.GstRate) : 18,
    isActive: Boolean(item.IsActive),
    useCount: Number(item.UseCount) || 0,
    activeUseCount: Number(item.ActiveUseCount ?? item.UseCount) || 0,
    totalBilledAmount: Number(item.TotalBilledAmount) || 0,
  }));
}

function printChargeCard(row: ExtraChargeRow) {
  const win = window.open("", "_blank", "width=600,height=420");
  if (!win) return;
  win.document.write(safeHtml`
    <html>
      <head>
        <title>Extra Charge — ${row.chargeName}</title>
        <style>
          body { font-family: system-ui, sans-serif; padding: 28px; color: #0f172a; }
          h2 { margin: 0 0 16px; font-size: 20px; }
          table { border-collapse: collapse; width: 100%; }
          th, td { padding: 9px 12px; border: 1px solid #cbd5e1; font-size: 13px; text-align: left; }
          th { font-weight: 600; width: 38%; background: #f8fafc; }
        </style>
      </head>
      <body>
        <h2>${row.chargeName || "Extra Charge"}</h2>
        <table>
          <tr><th>Charge Name</th><td>${row.chargeName || "—"}</td></tr>
          <tr><th>Suggested Amount</th><td>${fmtINR(row.defaultAmount)}</td></tr>
          <tr><th>Default GST %</th><td>${row.gstRate}%</td></tr>
          <tr><th>Active Bookings</th><td>${row.activeUseCount}</td></tr>
          <tr><th>Total Billed</th><td>${fmtINR(row.totalBilledAmount)}</td></tr>
          <tr><th>Status</th><td>${row.isActive ? "Active" : "Inactive"}</td></tr>
        </table>
      </body>
    </html>
  `);
  win.document.close();
  win.focus();
  win.print();
}

const ExtraChargeMaster: React.FC = () => {
  const rights = usePageRights("followup-extra-charge-master");
  const qc = useQueryClient();
  const ask = useSheetAsk();

  const [statusTab, setStatusTab] = useState<ChargeStatusTab>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CrmSort>({ key: "chargeName", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<Map<string | number, ExtraChargeRow>>(() => new Map());

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<ChargeForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [viewRow, setViewRow] = useState<ExtraChargeRow | null>(null);

  const {
    data: rows = [],
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ["extra-charge-master"],
    queryFn: fetchChargeTypes,
    staleTime: 5 * 60 * 1000,
  });

  const { data: usageRows = [], isLoading: usageLoading } = useQuery<ExtraChargeUsageRow[]>({
    queryKey: ["extra-charge-usage", viewRow?.id],
    enabled: Boolean(viewRow?.id),
    queryFn: async () => {
      const r = await fetchWithAuth(`${API}/${viewRow!.id}/usage`);
      return r.ok ? r.json() : [];
    },
    staleTime: 30_000,
  });

  const invalidateAll = async () => {
    await qc.invalidateQueries({ queryKey: ["extra-charge-master"] });
    await qc.invalidateQueries({ queryKey: ["extra-charge-master-all"] });
    await qc.invalidateQueries({ queryKey: ["extra-charge-usage"] });
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormOpen(true);
  };

  const openEdit = (r: ExtraChargeRow) => {
    setEditingId(r.id);
    setForm({
      chargeName: r.chargeName,
      defaultAmount: r.defaultAmount != null ? String(r.defaultAmount) : "",
      gstRate: String(r.gstRate),
      isActive: r.isActive,
    });
    setFormOpen(true);
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!form.chargeName.trim()) {
      toast.warning("Charge name is required");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ChargeName: form.chargeName.trim(),
        DefaultAmount: form.defaultAmount !== "" ? parseFloat(form.defaultAmount) : null,
        GstRate: form.gstRate !== "" ? parseFloat(form.gstRate) : 18,
        IsActive: form.isActive,
      };
      const res = await fetchWithAuth(editingId != null ? `${API}/${editingId}` : API, {
        method: editingId != null ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't save extra charge type.");
      toast.success(editingId != null ? "Extra charge updated" : "Extra charge created");
      setFormOpen(false);
      await invalidateAll();
    } catch (err: unknown) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (r: ExtraChargeRow) => {
    try {
      const res = await fetchWithAuth(`${API}/${r.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ChargeName: r.chargeName,
          DefaultAmount: r.defaultAmount,
          GstRate: r.gstRate,
          IsActive: !r.isActive,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't update status.");
      toast.success(`Charge "${r.chargeName}" ${r.isActive ? "deactivated" : "activated"}`);
      await invalidateAll();
    } catch (err: unknown) {
      toast.error((err as Error).message);
    }
  };

  const handleDelete = async (r: ExtraChargeRow) => {
    if (r.useCount > 0) {
      toast.info(`Used on ${r.useCount} booking charge(s) — deactivate it instead.`);
      return;
    }
    if (
      !(await ask.confirm(`Delete "${r.chargeName}"? This cannot be undone.`, {
        okLabel: "Delete",
        danger: true,
      }))
    ) {
      return;
    }
    try {
      const res = await fetchWithAuth(`${API}/${r.id}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't delete extra charge type.");
      toast.success("Extra charge deleted");
      await invalidateAll();
    } catch (err: unknown) {
      toast.error((err as Error).message);
    }
  };

  const stats = useMemo(() => {
    const active = rows.filter((r) => r.isActive).length;
    const inUse = rows.filter((r) => r.useCount > 0).length;
    const totalBookings = rows.reduce((sum, r) => sum + r.activeUseCount, 0);
    const totalBilled = rows.reduce((sum, r) => sum + r.totalBilledAmount, 0);
    return {
      total: rows.length,
      active,
      inactive: rows.length - active,
      inUse,
      totalBookings,
      totalBilled,
    };
  }, [rows]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (statusTab === "active" && !r.isActive) return false;
      if (statusTab === "inactive" && r.isActive) return false;
      if (statusTab === "in_use" && r.useCount === 0) return false;
      if (!q) return true;
      return r.chargeName.toLowerCase().includes(q);
    });
  }, [rows, statusTab, search]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    const dir = sort.dir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (sort.key === "defaultAmount") return ((a.defaultAmount ?? 0) - (b.defaultAmount ?? 0)) * dir;
      if (sort.key === "gstRate") return (a.gstRate - b.gstRate) * dir;
      if (sort.key === "activeUseCount") return (a.activeUseCount - b.activeUseCount) * dir;
      if (sort.key === "totalBilledAmount") return (a.totalBilledAmount - b.totalBilledAmount) * dir;
      if (sort.key === "isActive") return (Number(a.isActive) - Number(b.isActive)) * dir;
      return a.chargeName.localeCompare(b.chargeName, "en", { sensitivity: "base" }) * dir;
    });
    return list;
  }, [filtered, sort]);

  const cols: GridCol<ExtraChargeRow>[] = useMemo(
    () => [
      {
        id: "chargeName",
        label: "Charge Name",
        locked: true,
        sortKey: "chargeName",
        csv: (r) => r.chargeName,
        cell: (r) => <div className="font-semibold text-foreground py-0.5">{r.chargeName}</div>,
      },
      {
        id: "defaultAmount",
        label: "Suggested Amount",
        align: "right",
        sortKey: "defaultAmount",
        csv: (r) => r.defaultAmount ?? "",
        cell: (r) => (
          <div className="text-right">
            <div className={cn("font-medium text-foreground", NUM)}>{fmtINR(r.defaultAmount)}</div>
            {r.defaultAmount != null && (
              <div className="text-[11px] text-muted-foreground">
                Incl. GST {fmtINR(r.defaultAmount * (1 + r.gstRate / 100))}
              </div>
            )}
          </div>
        ),
      },
      {
        id: "gstRate",
        label: "Default GST",
        align: "right",
        sortKey: "gstRate",
        csv: (r) => `${r.gstRate}%`,
        cell: (r) => (
          <span className="inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary tabular-nums">
            {r.gstRate}%
          </span>
        ),
      },
      {
        id: "activeUseCount",
        label: "Bookings",
        align: "right",
        sortKey: "activeUseCount",
        csv: (r) => r.activeUseCount,
        cell: (r) => (
          <span
            className={cn(
              "inline-flex items-center justify-center rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums",
              r.activeUseCount > 0 ? "bg-blue-500/10 text-blue-700 dark:text-blue-300" : "bg-muted text-muted-foreground",
            )}
          >
            {r.activeUseCount}
          </span>
        ),
      },
      {
        id: "totalBilledAmount",
        label: "Total Billed",
        align: "right",
        sortKey: "totalBilledAmount",
        csv: (r) => r.totalBilledAmount,
        cell: (r) => (
          <span className={cn("text-xs font-medium text-foreground", NUM)}>
            {r.totalBilledAmount > 0 ? fmtINR(r.totalBilledAmount) : "—"}
          </span>
        ),
      },
      {
        id: "isActive",
        label: "Status",
        sortKey: "isActive",
        csv: (r) => (r.isActive ? "Active" : "Inactive"),
        cell: (r) => <GridToneMark tone={r.isActive ? "done" : "draft"} text={r.isActive ? "Active" : "Inactive"} />,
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
                label: "Details & Bookings",
                icon: Eye,
                onClick: () => setViewRow(r),
              },
              ...(rights.canEdit
                ? [
                    {
                      label: "Edit Charge",
                      icon: Pencil,
                      onClick: () => openEdit(r),
                    },
                    {
                      label: r.isActive ? "Deactivate" : "Activate",
                      icon: Power,
                      onClick: () => handleToggleActive(r),
                    },
                  ]
                : []),
              {
                label: "Print Card",
                icon: Printer,
                onClick: () => printChargeCard(r),
              },
              ...(rights.canDelete && r.useCount === 0
                ? [
                    {
                      label: "Delete Charge",
                      icon: Trash2,
                      danger: true,
                      onClick: () => handleDelete(r),
                    },
                  ]
                : []),
            ]}
          />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rights.canEdit, rights.canDelete],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-extra-charge-master", cols);
  const paged = sorted.slice((page - 1) * pageSize, page * pageSize);

  const previewTotal =
    form.defaultAmount !== "" && Number.isFinite(Number(form.defaultAmount))
      ? Number(form.defaultAmount) * (1 + (Number(form.gstRate || 0) / 100))
      : null;

  return (
    <div className="space-y-4">
      {ask.node}
      <Breadcrumbs items={["CRM", "Setup", "Extra Charges"]} />

      <CrmAppPage
        icon={PlusCircle}
        section="CRM · Setup"
        title="Extra Charges"
        subtitle="Configure optional booking charges (club membership, legal fees, corner premium) with suggested amounts and track live booking usage."
        actions={
          <>
            <button type="button" onClick={() => refetch()} disabled={isFetching} className={GRID_BTN}>
              <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
              Refresh
            </button>
            {rights.canExport && (
              <button
                type="button"
                onClick={() => exportGrid(sorted, cols, "extra-charges")}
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
                New Charge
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
              <span className="text-xs font-medium text-muted-foreground">Charge Types</span>
              <span className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Layers size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.total.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {stats.active} active · {stats.inactive} inactive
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
              <span className="text-xs font-medium text-muted-foreground">Active Charges</span>
              <span className="h-8 w-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.active.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Available on bookings</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusTab("in_use");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              statusTab === "in_use" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Billed on Bookings</span>
              <span className="h-8 w-8 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-600 dark:text-blue-400">
                <IndianRupee size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : fmtINR(stats.totalBilled)}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {stats.totalBookings} booking charges ({stats.inUse} types)
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusTab("inactive");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              statusTab === "inactive" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Inactive</span>
              <span className="h-8 w-8 rounded-lg bg-muted flex items-center justify-center text-muted-foreground">
                <Archive size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.inactive.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Kept on past bookings</p>
            </div>
          </button>
        </div>

        {/* Main Workspace Card */}
        <div className={cn(GRID_CARD, "p-4 space-y-3")}>
          <GridTabs
            active={statusTab}
            label="Extra charge status filter"
            onChange={(v) => {
              setStatusTab(v as ChargeStatusTab);
              setPage(1);
            }}
            tabs={[
              { key: "all", label: "All Charges", count: stats.total },
              { key: "active", label: "Active", count: stats.active },
              { key: "in_use", label: "Used on Bookings", count: stats.inUse },
              { key: "inactive", label: "Inactive", count: stats.inactive },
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
                placeholder="Search extra charge name…"
              />
            </div>
            <GridColumnChooser cols={cols} prefs={prefs} onChange={setPrefs} />
          </div>

          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-center justify-between">
              <span>{(error as Error)?.message || "Couldn't load extra charges."}</span>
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
            rowKey={(r) => r.id}
            onRowClick={(r) => setViewRow(r)}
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
                  {search || statusTab !== "all" ? "No matching extra charges" : "No extra charge types yet"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {search || statusTab !== "all"
                    ? "Try clearing your search or switching tabs."
                    : "Create your first extra charge type to make it selectable on bookings."}
                </p>
              </div>
            }
          />
        </div>
      </CrmAppPage>

      {/* Create / Edit Charge Modal */}
      <Dialog open={formOpen} onOpenChange={(o) => { if (!o) setFormOpen(false); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editingId != null ? "Edit Extra Charge" : "New Extra Charge"}</DialogTitle>
            <DialogDescription>
              Suggested amount pre-fills on bookings (staff can adjust it per booking).
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSave} className="space-y-4">
            <GridFormField label="Charge Name" required>
              <input
                className={GRID_INPUT}
                value={form.chargeName}
                onChange={(e) => setForm((p) => ({ ...p, chargeName: e.target.value }))}
                placeholder="e.g. Club Membership Fee"
                required
              />
            </GridFormField>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <GridFormField label="Suggested Amount (₹)" hint="Editable on each booking">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className={cn(GRID_INPUT, NUM)}
                  value={form.defaultAmount}
                  onChange={(e) => setForm((p) => ({ ...p, defaultAmount: e.target.value }))}
                  placeholder="Optional"
                />
              </GridFormField>

              <GridFormField label="Default GST (%)" hint="Fallback rate (0–100%)">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  className={cn(GRID_INPUT, NUM)}
                  value={form.gstRate}
                  onChange={(e) => setForm((p) => ({ ...p, gstRate: e.target.value }))}
                />
              </GridFormField>
            </div>

            {previewTotal != null && (
              <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs flex items-center justify-between">
                <span className="text-muted-foreground">Suggested Total (incl. GST)</span>
                <span className={cn("font-semibold text-foreground", NUM)}>{fmtINR(previewTotal)}</span>
              </div>
            )}

            <label className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm((p) => ({ ...p, isActive: e.target.checked }))}
                className="h-4 w-4 rounded border-input accent-primary"
              />
              <span>Active (offered when adding extra charges to bookings)</span>
            </label>

            <DialogFooter>
              <button type="button" onClick={() => setFormOpen(false)} className={GRID_BTN}>
                Cancel
              </button>
              <button type="submit" disabled={saving} className={GRID_BTN_BRAND}>
                {saving ? "Saving…" : editingId != null ? "Save Changes" : "Create Charge"}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Charge Details & Live Booking Usage Modal */}
      <Dialog open={!!viewRow} onOpenChange={(o) => { if (!o) setViewRow(null); }}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          {viewRow && (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-2.5">
                  <span>{viewRow.chargeName}</span>
                  <GridToneMark
                    tone={viewRow.isActive ? "done" : "draft"}
                    text={viewRow.isActive ? "Active" : "Inactive"}
                  />
                </DialogTitle>
                <DialogDescription>
                  Suggested charge settings and live bookings carrying this charge.
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="text-[11px] text-muted-foreground">Suggested Amount</div>
                  <div className={cn("mt-1 text-base font-bold text-foreground", NUM)}>
                    {fmtINR(viewRow.defaultAmount)}
                  </div>
                  <div className="text-[11px] text-muted-foreground">GST {viewRow.gstRate}%</div>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="text-[11px] text-muted-foreground">Active Bookings</div>
                  <div className={cn("mt-1 text-base font-bold text-primary", NUM)}>{viewRow.activeUseCount}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {viewRow.useCount > 0 ? "Protected from delete" : "Unused"}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="text-[11px] text-muted-foreground">Total Billed</div>
                  <div className={cn("mt-1 text-base font-bold text-emerald-600 dark:text-emerald-400", NUM)}>
                    {fmtINR(viewRow.totalBilledAmount)}
                  </div>
                  <div className="text-[11px] text-muted-foreground">Incl. GST</div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Bookings Using This Charge ({usageRows.length})
                </div>

                {usageLoading ? (
                  <p className="text-xs text-muted-foreground py-3">Loading booking usage…</p>
                ) : usageRows.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    Not added to any active booking or application yet.
                  </div>
                ) : (
                  <div className="rounded-xl border border-border overflow-x-auto max-h-56 overflow-y-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/40 border-b border-border">
                        <tr>
                          <th className="px-3 py-2 text-left font-medium">Booking / App</th>
                          <th className="px-3 py-2 text-left font-medium">Customer / Unit</th>
                          <th className="px-3 py-2 text-right font-medium">Base</th>
                          <th className="px-3 py-2 text-right font-medium">GST</th>
                          <th className="px-3 py-2 text-right font-medium">Total</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {usageRows.map((u) => (
                          <tr key={u.Id} className="hover:bg-muted/20">
                            <td className={cn("px-3 py-2 font-semibold", NUM)}>
                              {u.BookingNo || u.ApplicationNo || `#${u.Id}`}
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-medium">{u.ApplicantName || "—"}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {[u.ProjectName, u.UnitNo].filter(Boolean).join(" · ") || u.Description || "—"}
                              </div>
                            </td>
                            <td className={cn("px-3 py-2 text-right", NUM)}>{fmtINR(u.Amount)}</td>
                            <td className={cn("px-3 py-2 text-right text-muted-foreground", NUM)}>
                              {u.GstRate != null ? `${u.GstRate}%` : "—"}
                            </td>
                            <td className={cn("px-3 py-2 text-right font-semibold", NUM)}>
                              {fmtINR(u.TotalAmount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <DialogFooter>
                <button type="button" onClick={() => setViewRow(null)} className={GRID_BTN}>
                  Close
                </button>
                {rights.canEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = viewRow;
                      setViewRow(null);
                      openEdit(target);
                    }}
                    className={GRID_BTN_BRAND}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit Charge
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

export default ExtraChargeMaster;
