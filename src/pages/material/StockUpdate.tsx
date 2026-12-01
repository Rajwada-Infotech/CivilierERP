import React, { useEffect, useMemo, useRef, useState } from "react";
import { projectBelongsToCompany, projectCompanyIds } from "@/lib/projectBelongsTo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Plus, Trash2, Eye, Pencil, Loader2 } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell } from "@/components/sheet/Sheet";
import { usePageRights } from "@/hooks/usePageRights";
import { useAuth } from "@/contexts/AuthContext";
import { SearchableSelect } from "@/components/SearchableSelect";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getCompanies, getProjects, getGodowns, getItemOptions } from "@/api/issuesApi";
import { getUomList } from "@/api/uomApi";
import {
  createStockUpdate,
  updateStockUpdate,
  deleteStockUpdate,
  getStockUpdate,
  getStockUpdates,
  type StockUpdateDetail,
} from "@/api/stockUpdateApi";
import { DateInput } from "@/components/ui/date-input";

import { isSuperAdminRole } from "@/contexts/auth.utils";
type Line = { key: number; itemId: string; uom: string; qty: string };

const todayStr = () => new Date().toISOString().slice(0, 10);
const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const RULE = "1px solid hsl(var(--foreground))";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const KEY_INK = `${KEY} bg-foreground text-card border border-foreground`;
const KEY_LINE = `${KEY} border border-foreground text-foreground hover:bg-primary/10`;
const ACT = "w-7 h-7 inline-flex items-center justify-center border border-transparent text-muted-foreground transition-colors disabled:opacity-30";
const TH_ROW = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const inp =
  "w-full px-3 py-2 text-sm font-body bg-card border border-foreground/40 text-foreground transition-colors focus:outline-none focus:border-foreground disabled:opacity-50";
const fmtNum = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(n ?? 0);
const fmtDate = (d: string) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");

// The Stock page's figures and item movements, refreshed after any change here.
const invalidateStock = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ["inventory-master"] });
  qc.invalidateQueries({ queryKey: ["item-stock-ledger"] });
};

let lineKey = 0;
const newLine = (): Line => ({ key: ++lineKey, itemId: "", uom: "", qty: "" });

function Label({ children }: { children: React.ReactNode }) {
  return <label className={`block ${LBL} mb-1.5`}>{children}</label>;
}

// Company/Project/Godown are locked once saved (see stockUpdates.js's own
// PUT /:id comment for why) — only the date, remarks and item list/
// quantities can change here. Backend still blocks reducing an item below
// what's already been consumed elsewhere.
function EditStockUpdateDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<StockUpdateDetail>({
    queryKey: ["stock-update", id],
    queryFn: () => getStockUpdate(id),
  });
  const [updateDate, setUpdateDate] = useState("");
  const [remarks, setRemarks] = useState("");
  const [lines, setLines] = useState<Line[]>([]);

  const { data: uoms = [] } = useQuery({ queryKey: ["su-uoms"], queryFn: getUomList, staleTime: 5 * 60_000 });
  const { data: godownItems = [] } = useQuery({
    queryKey: ["su-items", data?.GodownId],
    queryFn: () => getItemOptions(data?.GodownId ?? null),
    enabled: !!data?.GodownId,
  });

  useEffect(() => {
    if (!data) return;
    setUpdateDate(data.UpdateDate.slice(0, 10));
    setRemarks(data.Remarks || "");
    setLines(data.items.map((i) => ({ key: ++lineKey, itemId: i.ItemId, uom: i.UOM || "", qty: String(i.Qty) })));
  }, [data]);

  // The godown's current item list, plus whatever this update's own lines
  // already reference — an item that's since gone inactive (or otherwise
  // dropped from the godown's list) must still show its name here rather
  // than looking blank.
  const itemOptions = useMemo(() => {
    const byId = new Map((godownItems as any[]).filter((i) => i.M_IsActive !== false).map((i) => [String(i.M_Id), { value: String(i.M_Id), label: String(i.M_Name) }]));
    for (const i of data?.items ?? []) {
      if (!byId.has(i.ItemId)) byId.set(i.ItemId, { value: i.ItemId, label: i.ItemName || i.ItemId });
    }
    return Array.from(byId.values());
  }, [godownItems, data?.items]);
  const itemById = useMemo(() => {
    const m = new Map<string, any>();
    (godownItems as any[]).forEach((i) => m.set(String(i.M_Id), i));
    return m;
  }, [godownItems]);

  const setLine = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const pickItem = (key: number, itemId: string) => {
    const it = itemById.get(itemId);
    setLine(key, { itemId, uom: it?.DefaultUOM || "" });
  };
  const usedIds = new Set(lines.map((l) => l.itemId).filter(Boolean));

  // "Add Item" appends a row below the fold with no visual change to what's
  // on screen — it looked like the dialog's scrollbar had frozen, when
  // really the new row was just off-screen. Scroll it into view instead of
  // leaving the user to find it themselves.
  const lastRowRef = useRef<HTMLTableRowElement>(null);
  const prevLineCount = useRef(lines.length);
  useEffect(() => {
    if (lines.length > prevLineCount.current) {
      lastRowRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    prevLineCount.current = lines.length;
  }, [lines.length]);

  const save = useMutation({
    mutationFn: () =>
      updateStockUpdate(id, {
        UpdateDate: updateDate,
        Remarks: remarks.trim() || undefined,
        items: lines.map((l) => ({ ItemId: l.itemId, UOM: l.uom || null, Qty: Number(l.qty) })),
      }),
    onSuccess: () => {
      toast.success("Stock update saved");
      qc.invalidateQueries({ queryKey: ["stock-updates"] });
      qc.invalidateQueries({ queryKey: ["stock-update", id] });
      qc.invalidateQueries({ queryKey: ["su-items"] });
      invalidateStock(qc);
      onClose();
    },
    onError: (e: any) => toast.error(e?.message || "Couldn't save the stock update."),
  });

  const handleSave = () => {
    if (!updateDate) return toast.warning("Pick the date of the update.");
    if (lines.some((l) => !l.itemId)) return toast.warning("Choose an item on every row.");
    if (lines.some((l) => !(Number(l.qty) > 0))) return toast.warning("Every quantity must be greater than zero.");
    const ids = lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) return toast.warning("An item is listed twice. Combine it into one row.");
    save.mutate();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sheet-frame max-w-2xl max-h-[90vh] overflow-y-auto p-0 gap-0" style={{ margin: 0 }}>
        <DialogHeader className="px-5 pt-5 pb-4" style={{ borderBottom: RULE }}>
          <DialogTitle className="font-heading text-lg font-bold tracking-tight">Edit Stock Update {data?.DocNo ? `— ${data.DocNo}` : ""}</DialogTitle>
        </DialogHeader>
        {isLoading || !data ? (
          <p className="text-sm text-muted-foreground py-10 text-center">Loading…</p>
        ) : (
          <div className="space-y-4 p-5">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              {[
                ["Company", data.CompanyName || "—"],
                ["Project", data.ProjectName || "—"],
                ["Godown", data.GodownName || "—"],
              ].map(([k, v]) => (
                <div key={k} className="px-3 py-2 border border-foreground/40">
                  <p className={LBL}>{k} (locked)</p>
                  <p className="font-semibold text-foreground">{v}</p>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label>Date of update</Label>
                <DateInput className={inp} value={updateDate} max={todayStr()} onChange={(e) => setUpdateDate(e.target.value)} />
              </div>
              <div>
                <Label>Remarks</Label>
                <input className={inp} value={remarks} maxLength={500} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional note" />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <Label>Items</Label>
                <button
                  type="button"
                  onClick={() => setLines((ls) => [...ls, newLine()])}
                  className={`${KEY_LINE} h-8 px-3`}
                >
                  <Plus size={12} /> Add Item
                </button>
              </div>
              <div className="overflow-x-auto" style={{ border: RULE }}>
                <table className="w-full text-sm">
                  <thead className={TH_ROW} style={{ borderBottom: RULE }}>
                    <tr>
                      <th className="px-3 py-2 text-left">Item</th>
                      <th className="px-3 py-2 text-left w-40">UOM</th>
                      <th className="px-3 py-2 text-right w-36">Qty</th>
                      <th className="w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-foreground/10">
                    {lines.map((l, i) => (
                      <tr key={l.key} ref={i === lines.length - 1 ? lastRowRef : undefined}>
                        <td className="px-3 py-2">
                          <SearchableSelect
                            value={l.itemId}
                            onChange={(v) => pickItem(l.key, v)}
                            placeholder="— Select Item —"
                            searchPlaceholder="Search items…"
                            options={itemOptions.map((o) => ({
                              ...o,
                              disabled: usedIds.has(o.value) && o.value !== l.itemId,
                            }))}
                          />
                        </td>
                        <td className="px-3 py-2">
                          <select className={inp} value={l.uom} disabled={!l.itemId} onChange={(e) => setLine(l.key, { uom: e.target.value })}>
                            <option value="">— UOM —</option>
                            {(uoms as any[]).map((u) => (
                              <option key={u.UOMCode} value={u.UOMCode}>{u.UOMName ?? u.UOMCode}</option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="0"
                            step="any"
                            className={`${inp} text-right`}
                            value={l.qty}
                            disabled={!l.itemId}
                            onChange={(e) => setLine(l.key, { qty: e.target.value })}
                          />
                        </td>
                        <td className="px-2 py-2 text-center">
                          <button
                            type="button"
                            disabled={lines.length === 1}
                            onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                            className={`${ACT} hover:text-destructive hover:border-destructive`}
                            title="Remove row"
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={onClose} className={`${KEY_LINE} h-9 px-4`}>
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={save.isPending}
                className={`${KEY_INK} h-9 px-5`}
              >
                {save.isPending && <Loader2 size={14} className="animate-spin" />}
                Save Changes
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Material → Stock Update, and the same page under Sales → Setup (its own page right, same stock ledger). */
export default function StockUpdate({ module = "Material", pageKey = "stock-update" }: { module?: "Material" | "Sales"; pageKey?: string } = {}) {
  const rights = usePageRights(pageKey);
  const { currentUser } = useAuth();
  const isSuperAdmin = isSuperAdminRole(currentUser?.role);
  const qc = useQueryClient();

  const [updateDate, setUpdateDate] = useState(todayStr());
  const [companyId, setCompanyId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [godownId, setGodownId] = useState("");
  const [remarks, setRemarks] = useState("");
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const [viewId, setViewId] = useState<number | null>(null);
  const [editId, setEditId] = useState<number | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);

  // Deep-link support — Find a document (Alt+Shift+D) opens /material/stock-update?view=<id>.
  // The param is cleared immediately so a refresh or back-navigation can't reopen it.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const raw = searchParams.get("view");
    if (!raw) return;
    searchParams.delete("view");
    setSearchParams(searchParams, { replace: true });
    const id = Number(raw);
    if (Number.isInteger(id) && id > 0) setViewId(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.get("view")]);

  const { data: companies = [] } = useQuery({ queryKey: ["su-companies"], queryFn: getCompanies, staleTime: 5 * 60_000 });
  const { data: projects = [] } = useQuery({ queryKey: ["su-projects"], queryFn: getProjects, staleTime: 5 * 60_000 });
  const { data: godowns = [] } = useQuery({ queryKey: ["su-godowns"], queryFn: getGodowns, staleTime: 5 * 60_000 });
  const { data: uoms = [] } = useQuery({ queryKey: ["su-uoms"], queryFn: getUomList, staleTime: 5 * 60_000 });
  const { data: items = [] } = useQuery({
    queryKey: ["su-items", godownId],
    queryFn: () => getItemOptions(godownId ? Number(godownId) : null),
    enabled: !!godownId,
  });
  const { data: history = [], isLoading: historyLoading } = useQuery({
    queryKey: ["stock-updates"],
    queryFn: getStockUpdates,
    enabled: rights.canView,
  });
  const { data: viewing, isLoading: viewLoading } = useQuery<StockUpdateDetail>({
    queryKey: ["stock-update", viewId],
    queryFn: () => getStockUpdate(viewId as number),
    enabled: viewId != null,
  });

  const companyProjects = useMemo(
    () => (projects as any[]).filter((p) => projectBelongsToCompany(p, companyId)),
    [projects, companyId],
  );
  // A project can be tagged to more than one company (dbo.ProjectCompanies
  // multi-company tagging) — surfaced here so picking it under one company
  // doesn't hide that it's shared with others.
  const companyById = useMemo(() => {
    const m = new Map<string, any>();
    (companies as any[]).forEach((c) => m.set(String(c.id), c));
    return m;
  }, [companies]);
  const otherCompanyNames = (project: any): string[] =>
    projectCompanyIds(project)
      .filter((id) => id !== String(companyId))
      .map((id) => companyById.get(id)?.label ?? companyById.get(id)?.name)
      .filter(Boolean);
  // The project's godowns for this company — a project shared with other companies
  // has their godowns too, which aren't this company's to stock.
  const projectGodowns = useMemo(
    () => (godowns as any[]).filter((g) => String(g.projectId) === projectId && (g.companyId == null || String(g.companyId) === companyId)),
    [godowns, projectId, companyId],
  );
  const itemById = useMemo(() => {
    const m = new Map<string, any>();
    (items as any[]).forEach((i) => m.set(String(i.M_Id), i));
    return m;
  }, [items]);

  const itemOptions = useMemo(
    () =>
      (items as any[])
        .filter((i) => i.M_IsActive !== false || lines.some((l) => l.itemId === String(i.M_Id)))
        .map((i) => ({ value: String(i.M_Id), label: String(i.M_Name) })),
    [items, lines],
  );

  const setLine = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const pickItem = (key: number, itemId: string) => {
    const it = itemById.get(itemId);
    setLine(key, { itemId, uom: it?.DefaultUOM || "" });
  };

  const reset = () => {
    setUpdateDate(todayStr());
    setCompanyId("");
    setProjectId("");
    setGodownId("");
    setRemarks("");
    setLines([newLine()]);
  };

  const save = useMutation({
    mutationFn: () =>
      createStockUpdate({
        UpdateDate: updateDate,
        CompanyId: Number(companyId),
        ProjectId: Number(projectId),
        GodownId: Number(godownId),
        Remarks: remarks.trim() || undefined,
        items: lines.map((l) => ({ ItemId: l.itemId, UOM: l.uom || null, Qty: Number(l.qty) })),
      }),
    onSuccess: (r) => {
      toast.success(`Stock updated (${r.DocNo})`);
      reset();
      qc.invalidateQueries({ queryKey: ["stock-updates"] });
      qc.invalidateQueries({ queryKey: ["su-items"] });
      invalidateStock(qc);
    },
    onError: (e: any) => toast.error(e?.message || "Couldn't save the stock update."),
  });

  const removeUpdate = useMutation({
    mutationFn: (id: number) => deleteStockUpdate(id),
    onSuccess: () => {
      toast.success("Stock update deleted");
      setDeleteConfirmId(null);
      qc.invalidateQueries({ queryKey: ["stock-updates"] });
      qc.invalidateQueries({ queryKey: ["su-items"] });
      invalidateStock(qc);
    },
    onError: (e: any) => toast.error(e?.message || "Couldn't delete the stock update."),
  });

  const handleSave = () => {
    if (!updateDate) return toast.warning("Pick the date of the update.");
    if (!companyId) return toast.warning("Select a company.");
    if (!projectId) return toast.warning("Select a project.");
    if (!godownId) return toast.warning("Select a godown.");
    if (lines.some((l) => !l.itemId)) return toast.warning("Choose an item on every row.");
    if (lines.some((l) => !(Number(l.qty) > 0))) return toast.warning("Every quantity must be greater than zero.");
    const ids = lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) return toast.warning("An item is listed twice. Combine it into one row.");
    save.mutate();
  };

  const usedIds = new Set(lines.map((l) => l.itemId).filter(Boolean));

  return (
    <>
      <Breadcrumbs items={["Dashboard", module, "Stock Update"]} />
      <SheetShell eyebrow={`CivilierERP · ${module}`} title="Stock update" subtitle="Add items to a project godown and raise its stock, for opening counts and corrections.">
        {rights.canCreate && (
          <div className="bg-card mb-6" style={{ border: RULE }}>
            <div className="px-5 py-3" style={{ borderBottom: RULE }}>
              <h3 className={HEAD}>New stock update</h3>
            </div>
            <div className="p-5 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <Label>Date of update</Label>
                  <DateInput className={inp} value={updateDate} max={todayStr()} onChange={(e) => setUpdateDate(e.target.value)} />
                </div>
                <div>
                  <Label>Company</Label>
                  <select
                    className={inp}
                    value={companyId}
                    onChange={(e) => {
                      setCompanyId(e.target.value);
                      setProjectId("");
                      setGodownId("");
                      setLines([newLine()]);
                    }}
                  >
                    <option value="">— Select Company —</option>
                    {(companies as any[]).map((c) => (
                      <option key={c.id} value={c.id}>{c.label ?? c.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label>Project / Site</Label>
                  <select
                    className={inp}
                    value={projectId}
                    disabled={!companyId}
                    onChange={(e) => {
                      setProjectId(e.target.value);
                      setGodownId("");
                      setLines([newLine()]);
                    }}
                  >
                    <option value="">{companyId ? "— Select Project —" : "Select a company first"}</option>
                    {companyProjects.map((p) => {
                      const others = otherCompanyNames(p);
                      return (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {others.length > 0 ? ` (also: ${others.join(", ")})` : ""}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div>
                  <Label>Godown</Label>
                  <select
                    className={inp}
                    value={godownId}
                    disabled={!projectId}
                    onChange={(e) => {
                      setGodownId(e.target.value);
                      setLines([newLine()]);
                    }}
                  >
                    <option value="">{projectId ? "— Select Godown —" : "Select a project first"}</option>
                    {projectGodowns.map((g) => (
                      <option key={g.id} value={g.id}>{g.name}{g.code ? ` (${g.code})` : ""}</option>
                    ))}
                  </select>
                  {projectId && projectGodowns.length === 0 && (
                    <p className="text-[0.6875rem] text-destructive mt-1">This company has no godown on this project yet. Add one in Godown Master.</p>
                  )}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <Label>Items</Label>
                  <button
                    type="button"
                    disabled={!godownId}
                    onClick={() => setLines((ls) => [...ls, newLine()])}
                    className={`${KEY_LINE} h-8 px-3`}
                  >
                    <Plus size={12} /> Add Item
                  </button>
                </div>
                <div className="overflow-x-auto" style={{ border: RULE }}>
                  <table className="w-full text-sm">
                    <thead className={TH_ROW} style={{ borderBottom: RULE }}>
                      <tr>
                        <th className="px-3 py-2 text-left">Item</th>
                        <th className="px-3 py-2 text-left w-40">UOM</th>
                        <th className="px-3 py-2 text-right w-32">Current Stock</th>
                        <th className="px-3 py-2 text-right w-36">Qty to Add</th>
                        <th className="w-10" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-foreground/10">
                      {lines.map((l) => {
                        const it = itemById.get(l.itemId);
                        return (
                          <tr key={l.key}>
                            <td className="px-3 py-2">
                              <SearchableSelect
                                value={l.itemId}
                                disabled={!godownId}
                                onChange={(v) => pickItem(l.key, v)}
                                placeholder={godownId ? "— Select Item —" : "Select a godown first"}
                                searchPlaceholder="Search items…"
                                options={itemOptions.map((o) => ({
                                  ...o,
                                  disabled: usedIds.has(o.value) && o.value !== l.itemId,
                                }))}
                              />
                            </td>
                            <td className="px-3 py-2">
                              <select className={inp} value={l.uom} disabled={!l.itemId} onChange={(e) => setLine(l.key, { uom: e.target.value })}>
                                <option value="">— UOM —</option>
                                {(uoms as any[]).map((u) => (
                                  <option key={u.UOMCode} value={u.UOMCode}>{u.UOMName ?? u.UOMCode}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-3 py-2 text-right text-muted-foreground tabular-nums">
                              {it ? fmtNum(Number(it.AvailableStock) || 0) : "—"}
                            </td>
                            <td className="px-3 py-2">
                              <input
                                type="number"
                                min="0"
                                step="any"
                                className={`${inp} text-right`}
                                value={l.qty}
                                disabled={!l.itemId}
                                onChange={(e) => setLine(l.key, { qty: e.target.value })}
                              />
                            </td>
                            <td className="px-2 py-2 text-center">
                              <button
                                type="button"
                                disabled={lines.length === 1}
                                onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                                className={`${ACT} hover:text-destructive hover:border-destructive`}
                                title="Remove row"
                              >
                                <Trash2 size={13} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <Label>Remarks</Label>
                <input className={inp} value={remarks} maxLength={500} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional note, e.g. opening stock count" />
              </div>

              <div className="flex justify-end gap-2">
                <button type="button" onClick={reset} className={`${KEY_LINE} h-9 px-4`}>
                  Reset
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={save.isPending}
                  className={`${KEY_INK} h-9 px-5`}
                >
                  {save.isPending && <Loader2 size={14} className="animate-spin" />}
                  Save &amp; Update Stock
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="bg-card" style={{ border: RULE }}>
          <div className="px-5 py-3 flex items-center justify-between" style={{ borderBottom: RULE }}>
            <h3 className={HEAD}>Previous stock updates</h3>
            <span className={`${LBL} tabular-nums`}>{history.length} record{history.length === 1 ? "" : "s"}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className={TH_ROW} style={{ borderBottom: RULE }}>
                <tr>
                  <th className="px-4 py-2 text-left">Doc No</th>
                  <th className="px-4 py-2 text-left">Date</th>
                  <th className="px-4 py-2 text-left">Company</th>
                  <th className="px-4 py-2 text-left">Project</th>
                  <th className="px-4 py-2 text-left">Godown</th>
                  <th className="px-4 py-2 text-right">Items</th>
                  <th className="px-4 py-2 text-left">Created By</th>
                  <th className="w-20" />
                </tr>
              </thead>
              <tbody className="divide-y divide-foreground/10">
                {historyLoading ? (
                  <tr><td colSpan={8} className="px-4 py-8 text-center text-muted-foreground">Loading…</td></tr>
                ) : history.length === 0 ? (
                  <tr><td colSpan={8} className="px-4 py-8 text-center text-muted-foreground">No stock updates yet.</td></tr>
                ) : (
                  history.map((h) => (
                    <tr key={h.StockUpdateId} className="hover:bg-primary/5">
                      <td className="px-4 py-2.5 font-heading text-xs text-foreground">{h.DocNo || `#${h.StockUpdateId}`}</td>
                      <td className="px-4 py-2.5">{fmtDate(h.UpdateDate)}</td>
                      <td className="px-4 py-2.5">{h.CompanyName || "—"}</td>
                      <td className="px-4 py-2.5">{h.ProjectName || "—"}</td>
                      <td className="px-4 py-2.5">{h.GodownName || "—"}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{h.ItemCount}</td>
                      <td className="px-4 py-2.5 text-muted-foreground">{h.CreatedByName || h.CreatedBy || "—"}</td>
                      <td className="px-2 py-2.5 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button data-row-view onClick={() => setViewId(h.StockUpdateId)} className={`${ACT} hover:text-foreground hover:border-foreground`} title="View">
                            <Eye size={13} />
                          </button>
                          {rights.canEdit && (
                            <button onClick={() => setEditId(h.StockUpdateId)} className={`${ACT} hover:text-foreground hover:border-foreground`} title="Edit">
                              <Pencil size={13} />
                            </button>
                          )}
                          {isSuperAdmin && (
                            <button
                              onClick={() => setDeleteConfirmId(h.StockUpdateId)}
                              className={`${ACT} hover:text-destructive hover:border-destructive`}
                              title="Delete (super admin only)"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </SheetShell>

      <Dialog open={viewId != null} onOpenChange={(o) => !o && setViewId(null)}>
        <DialogContent className="sheet-frame max-w-2xl max-h-[90vh] overflow-y-auto p-0 gap-0" style={{ margin: 0 }}>
          <DialogHeader className="px-5 pt-5 pb-4" style={{ borderBottom: RULE }}>
            <DialogTitle className="font-heading text-lg font-bold tracking-tight">Stock Update {viewing?.DocNo ? `— ${viewing.DocNo}` : ""}</DialogTitle>
          </DialogHeader>
          {viewLoading || !viewing ? (
            <p className="text-sm text-muted-foreground py-10 text-center">Loading…</p>
          ) : (
            <div className="space-y-4 p-5">
              <div className="grid grid-cols-2 gap-3 text-xs">
                {[
                  ["Date", fmtDate(viewing.UpdateDate)],
                  ["Company", viewing.CompanyName || "—"],
                  ["Project", viewing.ProjectName || "—"],
                  ["Godown", viewing.GodownName || "—"],
                  ["Created By", viewing.CreatedByName || viewing.CreatedBy || "—"],
                  ["Remarks", viewing.Remarks || "—"],
                ].map(([k, v]) => (
                  <div key={k} className="px-3 py-2 border border-foreground/40">
                    <p className={LBL}>{k}</p>
                    <p className="font-semibold text-foreground">{v}</p>
                  </div>
                ))}
              </div>
              <div className="overflow-x-auto" style={{ border: RULE }}>
                <table className="w-full text-xs">
                  <thead className={TH_ROW} style={{ borderBottom: RULE }}>
                    <tr>
                      <th className="px-3 py-2 text-left">Item</th>
                      <th className="px-3 py-2 text-left">UOM</th>
                      <th className="px-3 py-2 text-right">Qty Added</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-foreground/10">
                    {viewing.items.map((i) => (
                      <tr key={i.StockUpdateItemId}>
                        <td className="px-3 py-2 font-medium">{i.ItemName || i.ItemId}</td>
                        <td className="px-3 py-2 text-muted-foreground">{i.UOM || "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{fmtNum(i.Qty)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {editId != null && <EditStockUpdateDialog id={editId} onClose={() => setEditId(null)} />}

      <Dialog open={deleteConfirmId != null} onOpenChange={(o) => !o && setDeleteConfirmId(null)}>
        <DialogContent className="sheet-frame max-w-sm p-0 gap-0" style={{ margin: 0 }}>
          <DialogHeader className="px-5 pt-5 pb-4" style={{ borderBottom: RULE }}>
            <DialogTitle className="font-heading text-lg font-bold tracking-tight">Delete this stock update?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground px-5 pt-4">
            This removes the stock it added from the godown's balance. If any of that quantity has since been used elsewhere, the delete will be blocked.
          </p>
          <div className="flex justify-end gap-2 px-5 py-4">
            <button
              type="button"
              onClick={() => setDeleteConfirmId(null)}
              className={`${KEY_LINE} h-9 px-4`}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={removeUpdate.isPending}
              onClick={() => deleteConfirmId != null && removeUpdate.mutate(deleteConfirmId)}
              className={`${KEY} h-9 px-4 bg-destructive text-destructive-foreground border border-destructive`}
            >
              {removeUpdate.isPending && <Loader2 size={14} className="animate-spin" />}
              Delete
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
