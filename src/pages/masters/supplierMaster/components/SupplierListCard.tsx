import { Search, X } from "lucide-react";
import TreeDropdown from "@/components/common/TreeDropdown";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { DataTable, type ColumnDef } from "@/components/ui/DataTable";
import type { MultiSelectOption } from "@/components/ui/MultiSelectDropdown";
import { ALL_CATEGORY_VALUES, EXPORT_COLUMNS, KEY, LBL, RULE } from "../constants";
import type { Supplier } from "../types";

export interface SupplierFilters {
  search: string;
  category: string;
  status: string;
  itemId: string;
}

interface Props {
  suppliers: Supplier[];
  filtered: Supplier[];
  columns: ColumnDef<Supplier, unknown>[];
  itemOptions: MultiSelectOption[];
  filters: SupplierFilters;
  setFilters: React.Dispatch<React.SetStateAction<SupplierFilters>>;
  isLoading: boolean;
  isError: boolean;
  editingId: number | null;
}

/** The vendor list: search, filters and the table. */
export function SupplierListCard({ suppliers, filtered, columns, itemOptions, filters, setFilters, isLoading, isError, editingId }: Props) {
  const { search, category: filterCategory, status: filterStatus, itemId: filterItemId } = filters;
  const setSearch = (v: string) => setFilters((f) => ({ ...f, search: v }));
  const setFilterCategory = (v: string) => setFilters((f) => ({ ...f, category: v }));
  const setFilterStatus = (v: string) => setFilters((f) => ({ ...f, status: v }));
  const setFilterItemId = (v: string) => setFilters((f) => ({ ...f, itemId: v }));
  return (
    <div className="bg-card" style={{ border: RULE }}>
      {/* Toolbar */}
      <div className="px-4 py-3 flex items-center gap-3 flex-wrap" style={{ borderBottom: RULE }}>
        <div className="relative flex-1 sm:flex-none">
          <Search
            size={13}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, phone, GST, items…"
            className="w-full sm:w-56 h-9 text-sm border border-foreground/40 focus:border-foreground pl-9 pr-3 bg-card text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
          />
        </div>

        <TreeDropdown
          variant="flat"
          value={filterCategory}
          onChange={(v) => setFilterCategory(v)}
          options={ALL_CATEGORY_VALUES.map((c) => ({ value: c, label: c }))}
          placeholder="All Categories"
        />

        <TreeDropdown
          variant="flat"
          value={filterStatus}
          onChange={(v) => setFilterStatus(v)}
          options={[
            { value: "active", label: "Active" },
            { value: "inactive", label: "Inactive" },
          ]}
          placeholder="All Status"
        />

        <div className="w-full sm:w-52">
          <SearchableNativeSelect
            value={filterItemId}
            onChange={(e) => setFilterItemId(e.target.value)}
            className="w-full h-9 px-2.5 text-xs bg-card border border-foreground/40 text-foreground focus:border-foreground focus:outline-none"
          >
            <option value="">All Supplied Items</option>
            {itemOptions.map((item) => (
              <option key={item.id} value={String(item.id)}>
                {item.label}
              </option>
            ))}
          </SearchableNativeSelect>
        </div>

        {(search || filterCategory || filterStatus || filterItemId) && (
          <button
            onClick={() => {
              setFilters({ search: "", category: "", status: "", itemId: "" });
            }}
            className={`${KEY} h-9 px-3 border border-foreground/40 text-muted-foreground hover:text-foreground hover:border-foreground`}
          >
            <X size={11} /> Clear
          </button>
        )}
        <span className={`${LBL} tabular-nums ml-auto`}>
          {search || filterCategory || filterStatus || filterItemId
            ? `${filtered.length} of ${suppliers.length} vendors`
            : `${suppliers.length} vendors`}
        </span>
      </div>

      {/* Table */}
      <div className="[&_th:last-child]:text-left [&_td:last-child]:text-left">
        <DataTable
          key={`${search}|${filterCategory}|${filterStatus}|${filterItemId}`}
          data={filtered}
          columns={columns}
          loading={isLoading}
          searchable={false}
          getRowId={(row) => String(row.LHeadId)}
          emptyMessage={
            isError
              ? "Couldn't load the vendors."
              : suppliers.length === 0
                ? "No vendors yet."
                : "No results match your search."
          }
          exportConfig={{
            title: "Vendor Master",
            filename: "vendor-master",
            columns: EXPORT_COLUMNS,
          }}
          rowClassName={(row) =>
            row.original.LHeadId === editingId ? "shadow-[inset_3px_0_0_hsl(var(--primary))]" : ""
          }
        />
      </div>
    </div>
  );
}
