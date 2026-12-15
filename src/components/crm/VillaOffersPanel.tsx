import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { ChevronDown, ChevronUp, Home, MoreHorizontal } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { cn } from "@/lib/utils";
import { GRID_CARD, GRID_KEY, GRID_TD, GRID_TH } from "@/components/crm/CrmDataTable";
import { personName } from "@/pages/CRM/payments/parts";
import { fmtAmount as fmtAmountWith } from "@/lib/format";

interface VillaOffer {
  UnitId: number;
  UnitName: string;
  ProjectId: number;
  BlockId: number | null;
  CompanyId: number | null;
  CustomerId: number;
  ProjectName: string | null;
  VillaTypeCode: string | null;
  VillaTypeName: string | null;
  PlotName: string;
  LandBookingId: number;
  LandBookingNo: string;
  CustomerName: string | null;
  Mobile: string | null;
  LandDue: number;
}

const fmt = (n: number) => fmtAmountWith(n, { emptyAsZero: true });
const villaTypeLabel = (o: VillaOffer) => [o.VillaTypeCode, o.VillaTypeName].filter(Boolean).join(" · ") || "—";

/**
 * "Villa ready — offer to plot owner": villas built on plots a buyer already
 * owns, where every source plot belongs to that owner and neither the villa
 * nor those plots are tied to an open application, booking, hold, cancellation,
 * unit change, or resale. Hidden when there are none.
 */
export function VillaOffersPanel() {
  const navigate = useNavigate();
  const { canDoAction } = useAuth();
  const canStartCase = canDoAction("crm-resales", "create");
  const canCreateApp = canDoAction("crm-applications", "create");
  const [collapsed, setCollapsed] = useState(false);

  const { data = [], isLoading, isError } = useQuery<VillaOffer[]>({
    queryKey: ["crm-villa-offers"],
    queryFn: async () => {
      const r = await fetchWithAuth("/api/crm/bookings/villa-offers");
      if (!r.ok) throw await failure(r, "Couldn't load the villa offers.");
      return r.json();
    },
  });

  // Hide while loading (no layout jump) and on error (notification panel should
  // stay unobtrusive rather than block the main Bookings table).
  if (isLoading || isError || !data.length) return null;

  // Group villas built on plots of the same plot booking together so owner,
  // plot balance, and plot booking appear cleanly once per group.
  const order = new Map<number, number>();
  data.forEach((o, i) => { if (!order.has(o.LandBookingId)) order.set(o.LandBookingId, i); });
  const rows = [...data].sort((a, b) => order.get(a.LandBookingId)! - order.get(b.LandBookingId)!);
  const spans = rows.map((o, i) => {
    if (i > 0 && rows[i - 1].LandBookingId === o.LandBookingId) return 0;
    let k = i;
    while (k < rows.length && rows[k].LandBookingId === o.LandBookingId) k++;
    return k - i;
  });

  const villaAppHref = (o: VillaOffer) =>
    `/crm/applications?newVilla=${o.UnitId}&customer=${o.CustomerId}&project=${o.ProjectId}&company=${o.CompanyId ?? ""}&block=${o.BlockId ?? ""}`;

  const renderCaseMenu = (o: VillaOffer, align: "end" | "start" = "end") =>
    canStartCase ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-transparent text-muted-foreground hover:text-foreground hover:bg-muted hover:border-border"
            title={`Resale or buy-back options for ${o.LandBookingNo}`}
            aria-label={`More actions for ${o.LandBookingNo}`}
          >
            <MoreHorizontal size={14} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align} className="w-64">
          <DropdownMenuItem onClick={() => navigate(`/crm/resales?newCase=Resale&fromBooking=${o.LandBookingId}`)}>
            Resale — sell plot(s) to another buyer
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => navigate(`/crm/resales?newCase=BuyBack&fromBooking=${o.LandBookingId}`)}>
            Buy-back — bought back by us
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;

  return (
    <section className={cn(GRID_CARD, "rounded-xl overflow-hidden")} aria-label="Villas ready to offer to plot owners">
      <div className="px-4 py-3 flex items-start justify-between gap-3 border-b border-border bg-card">
        <div className="flex items-start gap-3 min-w-0">
          <span className="mt-0.5 h-8 w-8 shrink-0 rounded-lg bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 inline-flex items-center justify-center">
            <Home size={15} />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground flex items-center gap-1.5 flex-wrap">
              <span>Villa ready — offer to plot owner</span>
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-100 px-1.5 text-[0.6875rem] font-semibold tabular-nums text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                {data.length}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              The owner can buy the villa (new application for this customer at its extended price — any plot balance is settled first), sell the plot back to us, or resell it.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="h-7 w-7 shrink-0 inline-flex items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Expand villa offers" : "Collapse villa offers"}
          title={collapsed ? "Expand" : "Collapse"}
        >
          {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
      </div>

      {!collapsed && (
        <>
          {/* Mobile / small viewport cards */}
          <div className="md:hidden divide-y divide-border">
            {rows.map((o) => (
              <div key={`${o.UnitId}-${o.LandBookingId}`} className="p-3.5 space-y-2.5 text-xs bg-card">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground truncate">
                      {o.UnitName}
                      {o.ProjectName ? <span className="font-normal text-muted-foreground"> · {o.ProjectName}</span> : null}
                    </p>
                    <p className="text-[0.6875rem] text-muted-foreground">
                      {[o.PlotName ? `${o.PlotName.includes(",") ? "Plots" : "Plot"}: ${o.PlotName}` : null, villaTypeLabel(o) !== "—" ? villaTypeLabel(o) : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  {renderCaseMenu(o)}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2">
                  <div className="min-w-0">
                    <p className="font-medium text-foreground truncate">{personName(o.CustomerName) || "—"}</p>
                    <p className="text-[0.6875rem] text-muted-foreground tabular-nums">
                      {[o.Mobile, o.LandBookingNo].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <div className="text-right tabular-nums">
                    {o.LandDue > 0 ? (
                      <>
                        <p className="font-semibold text-amber-700 dark:text-amber-400">{fmt(o.LandDue)}</p>
                        <p className="text-[0.625rem] text-muted-foreground">plot balance due</p>
                      </>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-emerald-500/10 px-2 py-0.5 text-[0.6875rem] font-medium text-emerald-700 dark:text-emerald-400">
                        Plot paid
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <Link to={`/crm/bookings?view=${o.LandBookingId}`} className="text-primary font-medium hover:underline underline-offset-2 tabular-nums">
                    View {o.LandBookingNo}
                  </Link>
                  {canCreateApp && (
                    <Link to={villaAppHref(o)} className={cn(GRID_KEY, "h-7 px-3")}>
                      Start villa application
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Desktop table */}
          <div className="hidden md:block overflow-x-auto max-h-60 overflow-y-auto [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border hover:[&::-webkit-scrollbar-thumb]:bg-muted-foreground/40">
            <table className="w-full text-xs tabular-nums border-collapse">
              <thead className="sticky top-0 z-10">
                <tr className="text-left">
                  <th className={cn(GRID_TH, "pl-4")}>Villa</th>
                  <th className={GRID_TH}>Type</th>
                  <th className={cn(GRID_TH, "border-l border-border/60 pl-4")}>Plot owner</th>
                  <th className={cn(GRID_TH, "text-right pr-5")}>Plot balance</th>
                  <th className={cn(GRID_TH, "border-l border-border/60 pl-5")}>Plot booking</th>
                  <th className={cn(GRID_TH, "border-l border-border/60 pr-4 text-right")}><span className="sr-only">Action</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o, i) => {
                  const n = spans[i];
                  const isNewGroup = i > 0 && rows[i - 1].LandBookingId !== o.LandBookingId;
                  return (
                    <tr
                      key={`${o.UnitId}-${o.LandBookingId}`}
                      className={cn(
                        "hover:bg-muted/40 transition-colors",
                        isNewGroup && "border-t border-border",
                      )}
                    >
                      <td className={cn(GRID_TD, "pl-4 py-2")}>
                        <span className="font-semibold text-foreground">{o.UnitName}</span>
                        {o.ProjectName && <span className="text-muted-foreground"> · {o.ProjectName}</span>}
                        {o.PlotName ? (
                          <span className="block text-[0.6875rem] text-muted-foreground mt-0.5">
                            {o.PlotName.includes(",") ? "Plots" : "Plot"}: {o.PlotName}
                          </span>
                        ) : null}
                      </td>
                      <td className={cn(GRID_TD, "text-muted-foreground")}>{villaTypeLabel(o)}</td>
                      {n > 0 && (
                        <>
                          <td rowSpan={n} className={cn(GRID_TD, "align-middle border-l border-border/60 pl-4 bg-card/50")}>
                            <div className="font-medium text-foreground">{personName(o.CustomerName) || "—"}</div>
                            {o.Mobile && <div className="text-[0.6875rem] text-muted-foreground mt-0.5">{o.Mobile}</div>}
                          </td>
                          <td rowSpan={n} className={cn(GRID_TD, "align-middle text-right pr-5 bg-card/50")}>
                            {o.LandDue > 0 ? (
                              <div>
                                <span className="font-semibold text-amber-700 dark:text-amber-400">{fmt(o.LandDue)}</span>
                                <span className="block text-[0.625rem] text-muted-foreground">due before settlement</span>
                              </div>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-emerald-500/10 px-2 py-0.5 text-[0.6875rem] font-medium text-emerald-700 dark:text-emerald-400">
                                Plot paid
                              </span>
                            )}
                          </td>
                          <td rowSpan={n} className={cn(GRID_TD, "align-middle border-l border-border/60 pl-5 bg-card/50")}>
                            <span className="inline-flex items-center gap-1.5">
                              <Link to={`/crm/bookings?view=${o.LandBookingId}`} className="font-medium text-primary underline-offset-2 hover:underline">
                                {o.LandBookingNo}
                              </Link>
                              {renderCaseMenu(o)}
                            </span>
                          </td>
                        </>
                      )}
                      <td className={cn(GRID_TD, "border-l border-border/60 pr-4 text-right whitespace-nowrap")}>
                        {canCreateApp ? (
                          <Link to={villaAppHref(o)} className={cn(GRID_KEY, "h-7 px-3")}>
                            Start villa application
                          </Link>
                        ) : (
                          <Link to={`/crm/bookings?view=${o.LandBookingId}`} className={cn(GRID_KEY, "h-7 px-3")}>
                            View plot booking
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
