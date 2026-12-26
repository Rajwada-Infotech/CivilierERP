import { Search, Loader2 } from "lucide-react";
import { DataTable, type ColumnDef } from "@/components/ui/DataTable";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/export";
import { HEAD, RULE, INPUT } from "../constants";

interface ProjectListProps {
  filtered: any[];
  search: string;
  setSearch: (v: string) => void;
  exportColumns: ExportColumn[];
  canExport: boolean;
  isLoading: boolean;
  columns: ColumnDef<any, unknown>[];
}

/** The project list: search, export and the table. */
export function ProjectList({ filtered, search, setSearch, exportColumns, canExport, isLoading, columns }: ProjectListProps) {
  return (
    <div className="bg-card overflow-hidden" style={{ border: RULE }}>
      <div className="px-4 py-3 flex flex-wrap items-center gap-3" style={{ borderBottom: RULE }}>
        <p className="flex items-baseline gap-2.5 mr-auto">
          <span className={HEAD}>Projects</span>
          <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">{filtered.length}</span>
        </p>
        <div className="relative w-full sm:w-72">
          <Search
            size={13}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or code…"
            className={`${INPUT} h-9 pl-9`}
          />
        </div>
        <ExportMenu
          data={filtered as unknown as Record<string, unknown>[]}
          columns={exportColumns}
          title="Project Master"
          filename="project-master"
          disabled={!canExport || filtered.length === 0}
        />
      </div>
      {isLoading ? (
        <div className="flex justify-center py-16">
          <Loader2
            size={24}
            className="animate-spin text-muted-foreground"
          />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <DataTable
            data={filtered}
            columns={columns}
            searchable={false}
            paginated={true}
            defaultPageSize={10}
            emptyMessage="No projects found."
          />
        </div>
      )}
    </div>
  );
}
