import React, { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Download, ExternalLink, Loader2, Plus, RefreshCw, ScrollText } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { useUrlParam } from "@/hooks/useUrlParam";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { translateError } from "@/lib/translateError";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CrmGrid,
  CrmRowMenu,
  GridColumnChooser,
  GridSearch,
  GridStatusPill,
  GridTabs,
  exportGrid,
  useGridPrefs,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GRID_LABEL,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import type { CrmSort } from "@/hooks/useCrmListState";
import { BAND_DOT, CollectionBar, MoneyBand } from "./payments/parts";
import { TransferDeedDetail } from "./CrmTransferDeed";

// Transfer Deeds — the legal chain of every resale (deed of assignment) and
// buy-back (cancellation deed), aligned with the standard CRM list + detail
// workspace layout (MoneyBand + CrmGrid -> full-width TransferDeedDetail).

const STATUS_LABEL: Record<string, string> = {
  Draft: "Papers",
  UnderReview: "Legal Head",
  LegalApproved: "To the parties",
  WithParties: "With the parties",
  PartiesApproved: "Signing date",
  DateApproved: "Stamp duty",
  Executed: "Registry",
  Registered: "Registered",
  Cancelled: "Cancelled",
};

function DeedStatusPill({ status }: { status: string }) {
  const label = STATUS_LABEL[status] || status;
  if (status === "Registered") return <GridStatusPill status="Completed" label={label} />;
  if (status === "Cancelled") return <GridStatusPill status="Cancelled" label={label} />;
  if (["LegalApproved", "PartiesApproved", "DateApproved", "Executed"].includes(status)) {
    return <GridStatusPill status="Approved" label={label} />;
  }
  return <GridStatusPill status="Pending" label={label} />;
}

type Filter = "all" | "open" | "registered" | "cancelled";

interface TransferDeedRow {
  Id: number;
  ResaleId: number;
  DeedNo: string;
  DeedType: "Assignment" | "Cancellation" | string;
  Status: string;
  VersionNo?: number;
  Property?: string;
  BookingNo?: string;
  SellerName?: string;
  BuyerName?: string;
  DocsVerified: number;
  DocsRequired: number;
  LegalExecutiveId?: number | null;
  LegalExecutiveName?: string | null;
}

const CrmTransferDeeds: React.FC = () => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const rights = usePageRights("crm-transfer-deeds");
  const [sp, setSp] = useSearchParams();
  const selected = sp.get("id") ? Number(sp.get("id")) : null;

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useUrlParam<Filter>("filter", "all", ["all", "open", "registered", "cancelled"]);
  const [sort, setSort] = useState<CrmSort>({ key: "DeedNo", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [newOpen, setNewOpen] = useState(false);
  const [resaleId, setResaleId] = useState("");
  const [creating, setCreating] = useState(false);

  const { data: resales = [] } = useQuery<any[]>({
    queryKey: ["crm-resales-for-deed"],
    queryFn: async () => {
      const r = await fetchWithAuth("/api/crm/resales");
      if (!r.ok) return [];
      const j = await r.json().catch(() => []);
      return Array.isArray(j) ? j : j?.rows || [];
    },
    enabled: newOpen,
    staleTime: 60_000,
  });

  const { data = [], isLoading, isError, error, isFetching, refetch } = useQuery<TransferDeedRow[]>({
    queryKey: ["crm-transfer-deeds"],
    queryFn: async () => {
      const r = await fetchWithAuth("/api/crm/transfer-deeds");
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't load transfer deeds");
      return r.json();
    },
    staleTime: 30_000,
  });

  const groups = useMemo(
    () => ({
      all: data,
      open: data.filter((d) => !["Registered", "Cancelled"].includes(d.Status)),
      registered: data.filter((d) => d.Status === "Registered"),
      cancelled: data.filter((d) => d.Status === "Cancelled"),
    }),
    [data],
  );

  const filtered = useMemo(() => {
    const t = search.trim().toLowerCase();
    const rows = groups[filter];
    return t
      ? rows.filter((d) =>
          [d.DeedNo, d.Property, d.BookingNo, d.SellerName, d.BuyerName, d.LegalExecutiveName].some((v) =>
            String(v || "").toLowerCase().includes(t),
          ),
        )
      : rows;
  }, [groups, filter, search]);

  const sorted = useMemo(() => {
    const arr = [...filtered];
    const dir = sort.dir === "asc" ? 1 : -1;
    arr.sort((a: any, b: any) => {
      const av = String(a[sort.key] ?? "").toLowerCase();
      const bv = String(b[sort.key] ?? "").toLowerCase();
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return (b.Id - a.Id) * dir;
    });
    return arr;
  }, [filtered, sort]);

  const paged = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, page, pageSize]);

  const pick = (id: number) =>
    setSp(
      (p) => {
        p.set("id", String(id));
        p.delete("tab");
        return p;
      },
      { replace: false },
    );

  const clearSelection = () =>
    setSp(
      (p) => {
        p.delete("id");
        p.delete("tab");
        return p;
      },
      { replace: true },
    );

  const toggleSort = (key: string) => {
    setPage(1);
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const columns: GridCol<TransferDeedRow>[] = useMemo(
    () => [
      {
        id: "deed",
        label: "Deed",
        sortKey: "DeedNo",
        csv: (d) => `${d.DeedNo} (${d.DeedType})`,
        cell: (d) => (
          <div className="py-0.5 space-y-0.5">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-xs font-semibold text-primary">{d.DeedNo}</span>
              {(d.VersionNo ?? 1) > 1 && (
                <span className="inline-flex items-center h-4 px-1.5 rounded bg-muted text-[0.625rem] font-medium text-muted-foreground">
                  v{d.VersionNo}
                </span>
              )}
            </div>
            <div className="text-[0.6875rem] text-muted-foreground">
              {d.DeedType === "Assignment" ? "Deed of assignment" : "Cancellation deed"}
            </div>
          </div>
        ),
      },
      {
        id: "parties",
        label: "Parties",
        sortKey: "SellerName",
        csv: (d) => `${d.SellerName || ""} -> ${d.DeedType === "Assignment" ? d.BuyerName || "" : "Us (buy-back)"}`,
        cell: (d) => (
          <div className="py-0.5 space-y-0.5">
            <div className="text-xs font-medium text-foreground">
              {d.SellerName || "—"}
              <span className="text-muted-foreground font-normal">
                {" "}
                → {d.DeedType === "Assignment" ? d.BuyerName || "—" : "Us (buy-back)"}
              </span>
            </div>
            <div className="text-[0.6875rem] text-muted-foreground">Case #{d.ResaleId}</div>
          </div>
        ),
      },
      {
        id: "property",
        label: "Property · Booking",
        sortKey: "Property",
        csv: (d) => [d.Property, d.BookingNo].filter(Boolean).join(" · "),
        cell: (d) => (
          <div className="py-0.5 space-y-0.5">
            <div className="text-xs font-medium text-foreground">{d.Property || "—"}</div>
            {d.BookingNo && <div className="font-mono text-[0.6875rem] text-muted-foreground">{d.BookingNo}</div>}
          </div>
        ),
      },
      {
        id: "papers",
        label: "Papers",
        csv: (d) => `${d.DocsVerified}/${d.DocsRequired}`,
        cell: (d) => {
          const allOk = d.DocsRequired > 0 && d.DocsVerified >= d.DocsRequired;
          return (
            <div className="tabular-nums text-xs">
              <span className={allOk ? "font-semibold text-emerald-600 dark:text-emerald-400" : "font-medium text-foreground"}>
                {d.DocsVerified}/{d.DocsRequired}
              </span>
              <span className="text-[0.6875rem] text-muted-foreground ml-1">verified</span>
            </div>
          );
        },
      },
      {
        id: "executive",
        label: "Legal Executive",
        sortKey: "LegalExecutiveName",
        csv: (d) => d.LegalExecutiveName || "Unassigned",
        cell: (d) =>
          d.LegalExecutiveName ? (
            <span className="text-xs font-medium text-foreground">{d.LegalExecutiveName}</span>
          ) : (
            <span className="text-xs text-muted-foreground">Unassigned</span>
          ),
      },
      {
        id: "stage",
        label: "Stage",
        sortKey: "Status",
        csv: (d) => STATUS_LABEL[d.Status] || d.Status,
        cell: (d) => <DeedStatusPill status={d.Status} />,
      },
      {
        id: "actions",
        label: "",
        locked: true,
        align: "right",
        cell: (d) => (
          <div className="inline-flex items-center gap-1.5 justify-end" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => pick(d.Id)} className={GRID_BTN}>
              Open <ArrowRight size={12} />
            </button>
            <CrmRowMenu
              items={[
                { label: "Open deed workspace", icon: ScrollText, onClick: () => pick(d.Id) },
                { label: `Open Resale Case #${d.ResaleId}`, icon: ExternalLink, onClick: () => navigate(`/crm/resales/${d.ResaleId}`) },
              ]}
            />
          </div>
        ),
      },
    ],
    [navigate],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-transfer-deeds", columns);

  const handleOpenForCase = async () => {
    if (!resaleId) {
      toast.warning("Select a resale or buy-back case");
      return;
    }
    setCreating(true);
    try {
      const r = await fetchWithAuth(`/api/crm/transfer-deeds/for-case/${encodeURIComponent(resaleId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || "Couldn't open transfer deed");
      toast.success(`Opened ${out.deed?.DeedNo || "transfer deed"}`);
      setNewOpen(false);
      setResaleId("");
      qc.invalidateQueries({ queryKey: ["crm-transfer-deeds"] });
      if (out.deed?.Id) pick(out.deed.Id);
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setCreating(false);
    }
  };

  if (selected) {
    return (
      <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
        <Breadcrumbs items={[{ label: "CRM" }, { label: "Resale" }, { label: "Transfer Deeds", path: "/crm/transfer-deeds" }]} />
        <TransferDeedDetail
          key={selected}
          id={selected}
          canEdit={rights.canEdit}
          initialTab={(sp.get("tab") as any) || undefined}
          onBack={clearSelection}
        />
      </div>
    );
  }

  const totalCount = groups.all.length;
  const regPct = totalCount > 0 ? Math.round((groups.registered.length / totalCount) * 100) : 0;

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Resale" }, { label: "Transfer Deeds" }]} />

      <MoneyBand
        eyebrow="CRM · Resale"
        title="Transfer Deeds"
        sub="Deeds of assignment (resale: seller, buyer and us) and cancellation deeds (buy-back: seller and us), from papers through legal approval, parties, signing date, stamp duty, and registration."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => refetch()} disabled={isFetching} className={GRID_BTN} aria-label="Refresh transfer deeds">
              <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /> Refresh
            </button>
            {rights.canCreate && (
              <button type="button" onClick={() => setNewOpen(true)} className={GRID_BTN_BRAND}>
                <Plus size={13} /> Open Transfer Deed
              </button>
            )}
          </div>
        }
        lead={totalCount > 0 ? `${regPct}%` : "0"}
        leadNote={
          totalCount > 0
            ? `${groups.registered.length} registered out of ${totalCount} transfer deed${totalCount === 1 ? "" : "s"}`
            : "No transfer deeds yet"
        }
        bar={
          <CollectionBar
            onDark
            due={totalCount || 1}
            collected={groups.registered.length}
            finance={groups.open.length}
            recorded={0}
          />
        }
        figures={[
          {
            label: "Transfer deeds",
            value: isLoading ? "…" : String(groups.all.length),
            note: "Assignment and cancellation",
            dot: BAND_DOT.recorded,
          },
          {
            label: "In progress",
            value: isLoading ? "…" : String(groups.open.length),
            note: "Papers to registry",
            dot: BAND_DOT.finance,
          },
          {
            label: "Registered",
            value: isLoading ? "…" : String(groups.registered.length),
            note: "At the Sub-Registrar",
            dot: BAND_DOT.collected,
          },
          {
            label: "Cancelled",
            value: isLoading ? "…" : String(groups.cancelled.length),
            note: "Stopped with their case",
            dot: BAND_DOT.notDue,
          },
        ]}
      />

      <div className={GRID_CARD}>
        <GridTabs
          label="Transfer deed stage"
          active={filter}
          onChange={(k) => {
            setFilter(k as Filter);
            setPage(1);
          }}
          tabs={[
            { key: "all", label: "All deeds", count: groups.all.length },
            { key: "open", label: "In progress", count: groups.open.length },
            { key: "registered", label: "Registered", count: groups.registered.length },
            { key: "cancelled", label: "Cancelled", count: groups.cancelled.length },
          ]}
        />

        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2.5">
          <GridSearch
            value={search}
            onChange={(v) => {
              setSearch(v);
              setPage(1);
            }}
            placeholder="Search deed, property, booking, party…"
          />
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={columns} prefs={prefs} onChange={setPrefs} />
            <button
              type="button"
              onClick={() => exportGrid(sorted, columns, "crm-transfer-deeds.csv")}
              disabled={!sorted.length}
              className={GRID_BTN}
            >
              <Download size={13} /> Export
            </button>
          </div>
        </div>

        <CrmGrid
          cols={columns}
          prefs={prefs}
          onPrefs={setPrefs}
          rows={paged}
          rowKey={(d) => d.Id}
          loading={isLoading}
          fetching={isFetching}
          error={isError ? (error as Error)?.message || "Couldn't load transfer deeds" : null}
          onRetry={() => refetch()}
          sort={sort}
          onSort={toggleSort}
          onRowClick={(d) => pick(d.Id)}
          page={page}
          pageSize={pageSize}
          total={sorted.length}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty={
            data.length
              ? "No transfer deed matches."
              : "No transfer deeds yet — a resale or buy-back case opens one at its deed step."
          }
          mobileCardRenderer={(d) => (
            <div
              onClick={() => pick(d.Id)}
              className="rounded-xl border border-border bg-card p-4 space-y-2.5 cursor-pointer hover:border-primary/40 transition-colors"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs font-semibold text-primary">{d.DeedNo}</div>
                  <div className="text-sm font-medium text-foreground mt-0.5">
                    {d.SellerName || "—"} → {d.DeedType === "Assignment" ? d.BuyerName || "—" : "Us (buy-back)"}
                  </div>
                </div>
                <DeedStatusPill status={d.Status} />
              </div>
              <div className="text-xs text-muted-foreground">
                {d.Property || "—"} · {d.DeedType === "Assignment" ? "Deed of assignment" : "Cancellation deed"}
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-border text-xs tabular-nums">
                <span className="text-muted-foreground">
                  Papers {d.DocsVerified}/{d.DocsRequired}
                </span>
                <span className="text-muted-foreground">{d.LegalExecutiveName || "Unassigned"}</span>
              </div>
            </div>
          )}
        />
      </div>

      <Dialog open={newOpen} onOpenChange={(o) => { if (!o) { setNewOpen(false); setResaleId(""); } }}>
        <DialogContent className="max-w-md rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">Open Transfer Deed</DialogTitle>
            <DialogDescription className="text-xs">
              Select a resale or buy-back case to open or create its transfer deed workspace.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className={`block mb-1 ${GRID_LABEL}`}>Resale / Buy-back Case *</label>
              <SearchableNativeSelect
                value={resaleId}
                searchPlaceholder="Search case, booking, party…"
                onChange={(e) => setResaleId(e.target.value)}
                className={`${GRID_INPUT} h-9`}
              >
                <option value="">Select case</option>
                {resales
                  .filter((r: any) => !["Cancelled", "Rejected"].includes(r.Status))
                  .map((r: any) => (
                    <option key={r.Id} value={String(r.Id)}>
                      {`#${r.Id} · ${r.Kind || "Resale"} · ${r.FromCustomerName || ""}${r.ToCustomerName ? ` → ${r.ToCustomerName}` : ""} (${r.Property || r.UnitName || r.PlotNo || r.FromBookingNo || ""})`}
                    </option>
                  ))}
              </SearchableNativeSelect>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
            <button type="button" onClick={() => setNewOpen(false)} className={GRID_BTN}>Cancel</button>
            <button type="button" onClick={handleOpenForCase} disabled={creating || !resaleId} className={GRID_BTN_BRAND}>
              {creating && <Loader2 size={13} className="animate-spin" />}
              {creating ? "Opening…" : "Open Deed"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CrmTransferDeeds;
