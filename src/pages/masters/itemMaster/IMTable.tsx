import { Search, Trash2, Check, Loader2, X } from "lucide-react";
import { DataTable } from "@/components/ui/DataTable";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import type { ItemMasterState } from "./useItemMaster";

// The item list.
export function IMTable({ m }: { m: ItemMasterState }) {
  const {
    rights,
    data,
    search,
    filterSupplierId,
    filterGroupId,
    itemGroups,
    supplierOptions,
    deleteConfirmId,
    selectedIds,
    setSelectedIds,
    confirmingBulkDelete,
    setConfirmingBulkDelete,
    bulkDeleting,
    handleSearchChange,
    handleFilterSupplierChange,
    handleFilterGroupChange,
    clearFilters,
    handleBulkDelete,
    filtered,
    ITEM_COLUMNS,
  } = m;
  const hasActiveFilters = Boolean(search || filterSupplierId || filterGroupId);
  return (
    <>
      {/* ── Table ── */}
      <div className="border border-foreground bg-card p-4">
        <div className="flex flex-wrap items-center gap-2.5 mb-4">
          <div className="relative flex-1 min-w-[220px]">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="text"
              placeholder="Search items, codes, or suppliers..."
              value={search}
              onChange={(e) => handleSearchChange(e.target.value)}
              className="w-full h-9 pl-9 pr-3 text-sm font-body bg-card border border-foreground/30 text-foreground focus:outline-none focus:border-foreground"
            />
          </div>
          <div className="w-full sm:w-52">
            <SearchableNativeSelect
              value={filterGroupId}
              onChange={(e) => handleFilterGroupChange(e.target.value)}
              className="w-full h-9 px-2.5 text-xs font-body bg-card border border-foreground/30 text-foreground focus:outline-none focus:border-foreground"
            >
              <option value="">All Item Groups</option>
              {itemGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.description}
                </option>
              ))}
            </SearchableNativeSelect>
          </div>
          <div className="w-full sm:w-56">
            <SearchableNativeSelect
              value={filterSupplierId}
              onChange={(e) => handleFilterSupplierChange(e.target.value)}
              className="w-full h-9 px-2.5 text-xs font-body bg-card border border-foreground/30 text-foreground focus:outline-none focus:border-foreground"
            >
              <option value="">All Suppliers</option>
              {supplierOptions.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </SearchableNativeSelect>
          </div>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="h-9 px-3 text-xs font-heading uppercase tracking-wider border border-foreground/30 text-muted-foreground hover:text-foreground hover:border-foreground flex items-center gap-1 transition-colors"
            >
              <X size={12} /> Clear
            </button>
          )}
          <span className="text-[0.6875rem] font-heading tabular-nums text-muted-foreground ml-auto">
            {hasActiveFilters
              ? `${filtered.length} of ${data.length} items`
              : `${data.length} items`}
          </span>
        </div>

        {/* Bulk actions — only appears once something's checked */}
        {rights.canDelete && selectedIds.size > 0 && (
          <div className="flex items-center gap-3 mb-4 px-3 py-2 border border-destructive/30 bg-destructive/5">
            <span className="text-xs font-heading font-medium text-foreground">
              {selectedIds.size} item{selectedIds.size === 1 ? "" : "s"} selected
            </span>
            <div className="flex items-center gap-2 ml-auto">
              {confirmingBulkDelete ? (
                <>
                  <span className="text-xs text-destructive">
                    Delete {selectedIds.size} item{selectedIds.size === 1 ? "" : "s"}?
                  </span>
                  <button
                    onClick={handleBulkDelete}
                    disabled={bulkDeleting}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-heading font-semibold bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors disabled:opacity-50"
                  >
                    {bulkDeleting ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Check size={12} />
                    )}
                    Confirm
                  </button>
                  <button
                    onClick={() => setConfirmingBulkDelete(false)}
                    disabled={bulkDeleting}
                    className="px-3 py-1.5 text-xs font-heading text-muted-foreground hover:text-foreground hover:bg-primary/5 transition-colors"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={() => setSelectedIds(new Set())}
                    className="px-3 py-1.5 text-xs font-heading text-muted-foreground hover:text-foreground hover:bg-primary/5 transition-colors"
                  >
                    Clear
                  </button>
                  <button
                    onClick={() => setConfirmingBulkDelete(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-heading font-semibold border border-destructive/40 text-destructive hover:bg-destructive/10 transition-colors"
                  >
                    <Trash2 size={12} /> Delete Selected
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        <DataTable
          data={filtered}
          columns={ITEM_COLUMNS}
          loading={false}
          searchable={false}
          paginated={true}
          defaultPageSize={10}
          emptyMessage={
            search
              ? "No items match your search."
              : "No items yet. Add one above."
          }
          rowClassName={(row) =>
            row.original._id === deleteConfirmId ? "bg-destructive/5" : ""
          }
        />
      </div>
    </>
  );
}
