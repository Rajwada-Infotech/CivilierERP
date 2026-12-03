import React, { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Clock,
  Download,
  IndianRupee,
  Landmark,
  Loader2,
  Pencil,
  Percent,
  Plus,
  Power,
  Printer,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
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
  GRID_KEY,
  GRID_PAGE_SIZES,
  GridBulkBar,
  GridColumnChooser,
  GridFormField,
  GridSavedViews,
  GridSearch,
  GridTabs,
  GridToneMark,
  gridListMeta,
  useGridPrefs,
  type GridCol,
  type GridSavedView,
} from "@/components/crm/CrmDataTable";
import type { CrmSort } from "@/hooks/useCrmListState";
import { useLiveData } from "@/hooks/useLiveData";
import { usePageRights } from "@/hooks/usePageRights";
import { cn, naturalCompare } from "@/lib/utils";
import {
  bulkTogglePaymentTermStatus,
  createPaymentTerm,
  deletePaymentTerm,
  fetchPaymentTerms,
  formatTermValue,
  normalizeTerms,
  printPaymentTermCard,
  togglePaymentTermStatus,
  updatePaymentTerm,
  type PaymentTermRow,
  type TermStatusTab,
  type ValueType,
} from "./paymentPlanMaster/config";

const COLS_KEY = "crm-payment-term-master-cols-v2";
const VIEWS_KEY = "crm-payment-term-master-views-v2";
const NUM = "tabular-nums";

const PaymentPlanMaster: React.FC = () => {
  const rights = usePageRights("payment-plan-master");
  const ask = useSheetAsk();
  const qc = useQueryClient();

  const [statusTab, setStatusTab] = useState<TermStatusTab>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CrmSort>({ key: "TermName", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(GRID_PAGE_SIZES[0]);
  const [selected, setSelected] = useState<Map<string | number, PaymentTermRow>>(new Map());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<PaymentTermRow | null>(null);
  const [termName, setTermName] = useState("");
  const [valueType, setValueType] = useState<ValueType>("percent");
  const [termValue, setTermValue] = useState("");
  const [creditDays, setCreditDays] = useState("");
  const [saving, setSaving] = useState(false);

  const {
    data: rawTerms = [],
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ["payment-plan-master"],
    queryFn: fetchPaymentTerms,
    staleTime: 30_000,
  });

  useLiveData("any", () => {
    void qc.invalidateQueries({ queryKey: ["payment-plan-master"] });
  });

  const terms = useMemo(() => normalizeTerms(rawTerms), [rawTerms]);

  const stats = useMemo(() => {
    let active = 0;
    let inactive = 0;
    let percentCount = 0;
    let fixedCount = 0;
    let withCreditDays = 0;
    for (const t of terms) {
      if (t.isActive) active++;
      else inactive++;
      if (t.valueType === "percent") percentCount++;
      else fixedCount++;
      if (t.creditDays != null && t.creditDays > 0) withCreditDays++;
    }
    return { total: terms.length, active, inactive, percentCount, fixedCount, withCreditDays };
  }, [terms]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return terms.filter((t) => {
      if (statusTab === "active" && !t.isActive) return false;
      if (statusTab === "inactive" && t.isActive) return false;
      if (statusTab === "percent" && t.valueType !== "percent") return false;
      if (statusTab === "fixed" && t.valueType !== "fixed") return false;
      if (q) {
        const hay = [t.termName, formatTermValue(t), t.creditDays != null ? String(t.creditDays) : ""];
        if (!hay.some((v) => v.toLowerCase().includes(q))) return false;
      }
      return true;
    });
  }, [terms, statusTab, search]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    const dir = sort.dir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      switch (sort.key) {
        case "TermName":
          return dir * naturalCompare(a.termName, b.termName);
        case "ValueType":
          return dir * naturalCompare(a.valueType, b.valueType);
        case "TermValue":
          return dir * (a.termValue - b.termValue);
        case "CreditDays":
          return dir * ((a.creditDays ?? -1) - (b.creditDays ?? -1));
        case "IsActive":
          return dir * (Number(a.isActive) - Number(b.isActive));
        default:
          return 0;
      }
    });
    return list;
  }, [filtered, sort]);

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, page, pageSize]);

  const invalidate = useCallback(async () => {
    await qc.invalidateQueries({ queryKey: ["payment-plan-master"] });
  }, [qc]);

  const openCreate = () => {
    setEditingRow(null);
    setTermName("");
    setValueType("percent");
    setTermValue("");
    setCreditDays("");
    setModalOpen(true);
  };

  const openEdit = useCallback((row: PaymentTermRow) => {
    setEditingRow(row);
    setTermName(row.termName);
    setValueType(row.valueType);
    setTermValue(String(row.termValue));
    setCreditDays(row.creditDays != null ? String(row.creditDays) : "");
    setModalOpen(true);
  }, []);

  const handleSave = async () => {
    const clean = termName.trim();
    if (!clean) {
      toast.warning("Term name is required");
      return;
    }
    const val = parseFloat(termValue);
    if (!Number.isFinite(val) || val < 0) {
      toast.warning("Value must be zero or more");
      return;
    }
    if (valueType === "percent" && val > 100) {
      toast.warning("Percentage cannot exceed 100%");
      return;
    }
    let parsedDays: number | null = null;
    if (creditDays.trim() !== "") {
      parsedDays = parseInt(creditDays, 10);
      if (!Number.isFinite(parsedDays) || parsedDays < 0) {
        toast.warning("Credit days must be zero or more");
        return;
      }
    }

    setSaving(true);
    try {
      const payload = { TermName: clean, ValueType: valueType, TermValue: val, CreditDays: parsedDays };
      if (editingRow) {
        await updatePaymentTerm(editingRow.id, payload);
        toast.success("Payment term updated");
      } else {
        await createPaymentTerm(payload);
        toast.success("Payment term added");
      }
      setModalOpen(false);
      await invalidate();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Failed to save payment term");
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = useCallback(
    async (row: PaymentTermRow) => {
      const next = !row.isActive;
      try {
        await togglePaymentTermStatus(row.id, next);
        toast.success(`${row.termName} ${next ? "activated" : "deactivated"}`);
        await invalidate();
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Status update failed");
      }
    },
    [invalidate],
  );

  const handleDelete = useCallback(
    async (row: PaymentTermRow) => {
      const ok = await ask.confirm(`Permanently delete payment term "${row.termName}"?`, {
        okLabel: "Delete term",
        danger: true,
      });
      if (!ok) return;
      try {
        const res = await deletePaymentTerm(row.id);
        toast.success(res.softDeleted ? "Term is in use — deactivated instead" : `Term "${row.termName}" deleted`);
        setSelected((prev) => {
          if (!prev.has(row.id)) return prev;
          const next = new Map(prev);
          next.delete(row.id);
          return next;
        });
        await invalidate();
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Delete failed");
      }
    },
    [ask, invalidate],
  );

  const handleBulkStatus = async (targetActive: boolean) => {
    const candidates = Array.from(selected.values()).filter((r) => r.isActive !== targetActive);
    if (!candidates.length) {
      toast.info(`Selected terms are already ${targetActive ? "active" : "inactive"}.`);
      return;
    }
    const ok = await ask.confirm(
      `${targetActive ? "Activate" : "Deactivate"} ${candidates.length} selected term${candidates.length === 1 ? "" : "s"}?`,
      { okLabel: targetActive ? "Activate" : "Deactivate" },
    );
    if (!ok) return;
    setBulkBusy(true);
    try {
      const res = await bulkTogglePaymentTermStatus(
        candidates.map((r) => r.id),
        targetActive,
      );
      toast.success(res.message || "Terms updated");
      setSelected(new Map());
      await invalidate();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Bulk update failed");
    } finally {
      setBulkBusy(false);
    }
  };

  const cols: GridCol<PaymentTermRow>[] = useMemo(
    () => [
      {
        id: "termName",
        label: "Term Name",
        sortKey: "TermName",
        locked: true,
        csv: (r) => r.termName,
        cell: (r) => <span className="font-semibold text-foreground">{r.termName}</span>,
      },
      {
        id: "valueType",
        label: "Type",
        sortKey: "ValueType",
        csv: (r) => (r.valueType === "percent" ? "Percentage" : "Fixed ₹"),
        cell: (r) => (
          <GridToneMark
            text={r.valueType === "percent" ? "Percent (%)" : "Fixed (₹)"}
            tone={r.valueType === "percent" ? "moving" : "done"}
          />
        ),
      },
      {
        id: "termValue",
        label: "Value",
        sortKey: "TermValue",
        align: "right",
        csv: (r) => formatTermValue(r),
        cell: (r) => <span className={cn(NUM, "font-semibold text-foreground")}>{formatTermValue(r)}</span>,
      },
      {
        id: "creditDays",
        label: "Credit Days",
        sortKey: "CreditDays",
        align: "right",
        csv: (r) => (r.creditDays != null ? r.creditDays : ""),
        cell: (r) => (
          <span className={cn(NUM, "text-muted-foreground")}>
            {r.creditDays != null ? `${r.creditDays} d` : "—"}
          </span>
        ),
      },
      {
        id: "status",
        label: "Status",
        sortKey: "IsActive",
        csv: (r) => (r.isActive ? "Active" : "Inactive"),
        cell: (r) => <GridToneMark text={r.isActive ? "Active" : "Inactive"} tone={r.isActive ? "done" : "draft"} />,
      },
      {
        id: "actions",
        label: "Actions",
        locked: true,
        cell: (r) => (
          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
            {rights.canEdit && (
              <button
                type="button"
                onClick={() => openEdit(r)}
                className={cn(GRID_KEY, "h-7 w-7 p-0")}
                title={`Edit ${r.termName}`}
                aria-label={`Edit ${r.termName}`}
              >
                <Pencil size={12} />
              </button>
            )}
            <CrmRowMenu
              items={[
                { label: "Edit Term", icon: Pencil, hidden: !rights.canEdit, onClick: () => openEdit(r) },
                { label: "Print Term Card", icon: Printer, onClick: () => printPaymentTermCard(r) },
                {
                  label: r.isActive ? "Deactivate" : "Activate",
                  icon: Power,
                  hidden: !rights.canEdit,
                  onClick: () => { void handleToggle(r); },
                },
                {
                  label: "Delete Term",
                  icon: Trash2,
                  danger: true,
                  hidden: !rights.canDelete,
                  onClick: () => { void handleDelete(r); },
                },
              ]}
            />
          </div>
        ),
      },
    ],
    [rights.canEdit, rights.canDelete, openEdit, handleToggle, handleDelete],
  );

  const [prefs, setPrefs] = useGridPrefs(COLS_KEY, cols);
  const hasFilters = statusTab !== "all" || search.trim().length > 0;
  const clearFilters = () => {
    setStatusTab("all");
    setSearch("");
    setPage(1);
  };
  const handleSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };
  const applySavedView = (v: GridSavedView) => {
    setStatusTab((v.status as TermStatusTab) || "all");
    setSearch(v.search || "");
    setSort(v.sort || { key: "TermName", dir: "asc" });
    setPageSize(v.pageSize || GRID_PAGE_SIZES[0]);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <Breadcrumbs items={["Dashboard", "Follow-Up", "Setup", "Payment Term Master"]} />

      <CrmAppPage
        icon={Landmark}
        section="CRM · Setup"
        title="Payment Term Master"
        subtitle="Manage reusable percentage and fixed-rupee payment terms with credit day rules."
        actions={
          <>
            <button type="button" onClick={() => refetch()} disabled={isFetching} className={GRID_BTN} title="Refresh terms">
              <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            {rights.canExport && sorted.length > 0 && (
              <button type="button" onClick={() => exportGrid(sorted, cols, "payment-term-master")} className={GRID_BTN}>
                <Download size={13} /> Export CSV
              </button>
            )}
            {rights.canCreate && (
              <button type="button" onClick={openCreate} className={GRID_BTN_BRAND}>
                <Plus size={14} /> New Term
              </button>
            )}
          </>
        }
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => { setStatusTab("all"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50",
              statusTab === "all" ? "border-primary ring-1 ring-primary/25" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Total Terms</span>
              <span className="h-7 w-7 rounded-lg bg-muted flex items-center justify-center text-foreground/80">
                <Landmark size={14} />
              </span>
            </div>
            <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
              {isLoading ? "…" : stats.total}
            </div>
          </button>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "active" ? "all" : "active"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-emerald-500/50",
              statusTab === "active" ? "border-emerald-500 ring-1 ring-emerald-500/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Active</span>
              <span className="h-7 w-7 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 size={14} />
              </span>
            </div>
            <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
              {isLoading ? "…" : stats.active}
            </div>
          </button>

          <button
            type="button"
            onClick={() => { setStatusTab(statusTab === "percent" ? "all" : "percent"); setPage(1); }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-sky-500/50",
              statusTab === "percent" ? "border-sky-500 ring-1 ring-sky-500/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Percent vs Fixed</span>
              <span className="h-7 w-7 rounded-lg bg-sky-500/10 flex items-center justify-center text-sky-600 dark:text-sky-400">
                <Percent size={14} />
              </span>
            </div>
            <div className={cn("text-sm font-bold text-foreground", NUM)}>
              {stats.percentCount}% · {stats.fixedCount} fixed
            </div>
          </button>

          <div className="rounded-xl border border-border bg-card p-4 shadow-sm flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">With Credit Window</span>
              <span className="h-7 w-7 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Clock size={14} />
              </span>
            </div>
            <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
              {isLoading ? "…" : stats.withCreditDays}
            </div>
          </div>
        </div>

        <section className={cn(GRID_CARD, "overflow-hidden")}>
          <GridTabs
            label="Filter payment terms"
            active={statusTab}
            onChange={(next) => { setStatusTab(next); setPage(1); }}
            tabs={[
              { key: "all", label: "All Terms", count: stats.total },
              { key: "active", label: "Active", count: stats.active },
              { key: "inactive", label: "Inactive", count: stats.inactive },
              { key: "percent", label: "Percent (%)", count: stats.percentCount },
              { key: "fixed", label: "Fixed (₹)", count: stats.fixedCount },
            ]}
          />

          <div className="p-3 border-b border-border flex flex-wrap items-center gap-2">
            <GridSearch value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Search term name, value, credit days…" />
            {hasFilters && (
              <button type="button" onClick={clearFilters} className={GRID_BTN}>Reset filters</button>
            )}
            <div className="ml-auto flex items-center gap-2">
              <span className="hidden lg:inline text-xs text-muted-foreground">
                {gridListMeta(sorted.length, cols, sort, hasFilters)}
              </span>
              <GridSavedViews
                storageKey={VIEWS_KEY}
                current={{ status: statusTab, search, cpb: { companyId: "", projectId: "", blockId: "" }, sort, pageSize }}
                onApply={applySavedView}
              />
              <GridColumnChooser cols={cols} prefs={prefs} onChange={setPrefs} />
            </div>
          </div>

          {selected.size > 0 && (
            <GridBulkBar count={selected.size} onClear={() => setSelected(new Map())}>
              {rights.canEdit && (
                <>
                  <button type="button" disabled={bulkBusy} onClick={() => { void handleBulkStatus(true); }} className={cn(GRID_KEY, "h-7 px-2.5")}>
                    <Power size={12} /> Activate
                  </button>
                  <button type="button" disabled={bulkBusy} onClick={() => { void handleBulkStatus(false); }} className={cn(GRID_KEY, "h-7 px-2.5")}>
                    <Power size={12} /> Deactivate
                  </button>
                </>
              )}
              {rights.canExport && (
                <button type="button" onClick={() => exportGrid(Array.from(selected.values()), cols, "payment-term-master-selected")} className={cn(GRID_KEY, "h-7 px-2.5")}>
                  <Download size={12} /> Export selected
                </button>
              )}
            </GridBulkBar>
          )}

          <CrmGrid
            cols={cols}
            prefs={prefs}
            onPrefs={setPrefs}
            rows={pagedRows}
            rowKey={(r) => r.id}
            loading={isLoading}
            fetching={isFetching}
            error={error ? (error as Error).message : null}
            onRetry={() => refetch()}
            sort={sort}
            onSort={handleSort}
            onRowClick={rights.canEdit ? openEdit : undefined}
            selected={rights.canEdit || rights.canExport ? selected : undefined}
            onSelect={rights.canEdit || rights.canExport ? setSelected : undefined}
            page={page}
            pageSize={pageSize}
            total={sorted.length}
            onPage={setPage}
            onPageSize={(n) => { setPageSize(n); setPage(1); }}
            empty={
              <div className="space-y-2">
                <p className="text-sm font-medium text-foreground">
                  {hasFilters ? "No terms match your filters" : "No payment terms created yet"}
                </p>
                {rights.canCreate && !hasFilters && (
                  <button type="button" onClick={openCreate} className={GRID_BTN_BRAND}>
                    <Plus size={13} /> New Term
                  </button>
                )}
              </div>
            }
          />
        </section>
      </CrmAppPage>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-lg p-0 gap-0 overflow-hidden">
          <DialogHeader className="px-5 pt-4 pb-3 border-b border-border bg-card">
            <DialogTitle className="text-base font-bold">
              {editingRow ? `Edit ${editingRow.termName}` : "New Payment Term"}
            </DialogTitle>
            <DialogDescription className="sr-only">
              Configure payment term name, calculation type, value, and credit days.
            </DialogDescription>
          </DialogHeader>
          <div className="p-5 space-y-4">
            <GridFormField label="Term Name" required>
              <input
                value={termName}
                onChange={(e) => setTermName(e.target.value)}
                placeholder="e.g. Booking 10%, Net 30 Days"
                className={GRID_INPUT}
              />
            </GridFormField>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <GridFormField label="Calculation Type" required>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setValueType("percent")}
                    className={cn(
                      "h-9 px-3 rounded-md border text-xs font-medium inline-flex items-center justify-center gap-1.5",
                      valueType === "percent" ? "bg-primary text-primary-foreground border-primary" : "bg-card border-border",
                    )}
                  >
                    <Percent size={12} /> Percent
                  </button>
                  <button
                    type="button"
                    onClick={() => setValueType("fixed")}
                    className={cn(
                      "h-9 px-3 rounded-md border text-xs font-medium inline-flex items-center justify-center gap-1.5",
                      valueType === "fixed" ? "bg-primary text-primary-foreground border-primary" : "bg-card border-border",
                    )}
                  >
                    <IndianRupee size={12} /> Fixed ₹
                  </button>
                </div>
              </GridFormField>

              <GridFormField label={valueType === "percent" ? "Percentage (%)" : "Fixed Amount (₹)"} required>
                <input
                  type="number"
                  min={0}
                  max={valueType === "percent" ? 100 : undefined}
                  step="0.01"
                  value={termValue}
                  onChange={(e) => setTermValue(e.target.value)}
                  placeholder={valueType === "percent" ? "e.g. 10" : "e.g. 50000"}
                  className={cn(GRID_INPUT, "text-right tabular-nums")}
                />
              </GridFormField>
            </div>

            <GridFormField label="Credit Days" hint="Optional grace/due window in days">
              <input
                type="number"
                min={0}
                step={1}
                value={creditDays}
                onChange={(e) => setCreditDays(e.target.value)}
                placeholder="e.g. 15"
                className={cn(GRID_INPUT, "text-right tabular-nums")}
              />
            </GridFormField>
          </div>
          <DialogFooter className="px-5 py-3 border-t border-border bg-card flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className={GRID_BTN}>Cancel</button>
            <button type="button" onClick={() => { void handleSave(); }} disabled={saving} className={GRID_BTN_BRAND}>
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
              {editingRow ? "Save changes" : "Create term"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default PaymentPlanMaster;
