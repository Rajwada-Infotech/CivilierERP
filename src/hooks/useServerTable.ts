import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import type { ServerPaging } from "@/components/MasterPage";

type Pg = { page: number; search: string; status: "active" | "inactive" | "all"; sortKey: string | null; sortDir: "asc" | "desc" };
export interface ServerPage<T> { rows: T[]; total: number; page: number; pageSize: number; counts?: { active: number; inactive: number; all: number }; facets?: Record<string, number>; all: number }

/**
 * One page of a list route that uses the server's `pageable()` (search / sort / Active-Inactive done there).
 * `queryKey` should start with the list's usual key so existing invalidations refresh it.
 * Returns the page's rows and the `server` prop for MasterPage.
 */
export function useServerTable<T>(queryKey: unknown[], base: string, extra: Record<string, string> = {}, status: Pg["status"] = "all") {
  const [pg, setPg] = useState<Pg>({ page: 1, search: "", status, sortKey: null, sortDir: "asc" });
  const [pageSize, setPageSize] = useState(20);
  const extraKey = JSON.stringify(extra);
  useEffect(() => { setPg((p) => (p.page === 1 ? p : { ...p, page: 1 })); }, [extraKey]);
  const q = useQuery({
    queryKey: [...queryKey, "page", pg, pageSize, extra],
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<ServerPage<T>> => {
      const qs = new URLSearchParams({ ...extra, page: String(pg.page), pageSize: String(pageSize), status: pg.status,
        ...(pg.search ? { q: pg.search } : {}), ...(pg.sortKey ? { sort: pg.sortKey, dir: pg.sortDir } : {}) });
      const res = await fetchWithAuth(`${base}${base.includes("?") ? "&" : "?"}${qs.toString()}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || "Couldn't load the list.");
      return body;
    },
  });
  const d = q.data;
  const server: ServerPaging | undefined = d ? {
    total: d.total, page: d.page, pageSize: d.pageSize, counts: d.counts,
    search: pg.search, status: pg.status, sortKey: pg.sortKey, sortDir: pg.sortDir, loading: q.isFetching,
    onChange: (c) => setPg((p) => ({ ...p, ...c, page: c.page ?? 1 })),
  } : undefined;
  return { rows: d?.rows, page: d, setPage: (page: number) => setPg((p) => ({ ...p, page })), setPageSize: (n: number) => { setPageSize(n); setPg((p) => ({ ...p, page: 1 })); }, isLoading: q.isLoading, error: q.error, server, resetPage: () => setPg((p) => ({ ...p, page: 1 })) };
}
