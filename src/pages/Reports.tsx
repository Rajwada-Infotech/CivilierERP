import React, { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell } from "@/components/sheet/Sheet";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";
import { getProjects as fetchProjectOptions } from "@/api/grnApi";
import { ChevronRight } from "lucide-react";
import { ReportTable } from "@/pages/reports/ReportTable";
import { ReportTile } from "@/pages/reports/ReportTile";
import { SectionFilters } from "@/pages/reports/SectionFilters";
import { MODULE_SECTIONS, REPORT_MAP } from "@/pages/reports/registry";
import { salesReportDef, useSalesReports } from "@/pages/reports/defs/salesCrm";
import type { ActiveFilter, CompanyOption, FilterState, FinYearOption, ReportDef } from "@/pages/reports/types";

// ── Main page ─────────────────────────────────────────────────────────────────

// Still in code (open decision): marketing_head sees only the Sales Automation and CRM report sections. Their
// page access itself now comes from Role Rights.
const MARKETING_HEAD_SECTION_IDS = new Set(["sales-automation", "crm"]);

const Reports: React.FC = () => {
  usePageRights("reports");
  const navigate = useNavigate();
  const { currentUser, canAccessPage } = useAuth();
  // The sales reports are listed by the server: those this person may open.
  const { data: sales } = useSalesReports();
  const salesDefs = useMemo(() => (sales?.reports ?? []).map(salesReportDef), [sales]);
  const reportOf = (id: string) => REPORT_MAP.get(id) ?? salesDefs.find((r) => r.id === id);
  const visibleSections = (
    currentUser?.role === "marketing_head"
      ? MODULE_SECTIONS.filter((s) => MARKETING_HEAD_SECTION_IDS.has(s.id))
      : MODULE_SECTIONS
  ).filter((s) => !s.pageKey || canAccessPage(s.pageKey as never))
    .map((s) => (s.id === "sales-automation" ? { ...s, reportIds: salesDefs.map((r) => r.id) } : s))
    .filter((s) => s.reportIds.length > 0);

  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [projects, setProjects] = useState<{ id: number; name: string }[]>([]);
  const [finYears, setFinYears] = useState<FinYearOption[]>([]);
  // ?section=<id> opens that module's reports (a module's own "Reports" link, e.g. the Legal dashboard).
  const [openSection, setOpenSection] = useState<string | null>(() => new URLSearchParams(window.location.search).get("section"));
  const [activeReport, setActiveReport] = useState<string | null>(null);
  const [filters, setFilters] = useState<FilterState>({
    companyId: "",
    projectId: "",
    finYearId: "",
    dateMode: "single",
    singleDate: "",
    rangeFrom: "",
    rangeTo: "",
  });

  const panelRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    fetchWithAuth("/api/reports/companies")
      .then((r) => r.json().catch(() => ({})))
      .then((l: CompanyOption[]) => setCompanies(Array.isArray(l) ? l : []))
      .catch(() => {});
    fetchWithAuth("/api/fin-year")
      .then((r) => r.json().catch(() => ({})))
      .then((l: FinYearOption[]) => setFinYears(Array.isArray(l) ? l : []))
      .catch(() => {});
  }, []);

  // Projects re-scope to whichever company is selected (same convention as
  // every other Company→Project cascade in the app) — cleared automatically
  // below whenever the company changes so a stale cross-company project id
  // never lingers in the filter.
  useEffect(() => {
    fetchProjectOptions(filters.companyId || undefined)
      .then((l) => setProjects(Array.isArray(l) ? l : []))
      .catch(() => setProjects([]));
  }, [filters.companyId]);

  const patchFilters = (patch: Partial<FilterState>) =>
    setFilters((prev) => ({
      ...prev,
      ...patch,
      // Changing company invalidates any previously-picked project unless
      // this same patch is also setting a new one.
      ...(("companyId" in patch) && !("projectId" in patch) ? { projectId: "" } : {}),
    }));

  const clearFilters = () =>
    setFilters({
      companyId: "",
      projectId: "",
      finYearId: "",
      dateMode: "single",
      singleDate: "",
      rangeFrom: "",
      rangeTo: "",
    });

  // Build active filter chips
  const activeFilters: ActiveFilter[] = [];
  if (filters.companyId) {
    const c = companies.find((x) => String(x.id) === filters.companyId);
    if (c)
      activeFilters.push({
        label: c.name,
        clear: () => patchFilters({ companyId: "" }),
      });
  }
  if (filters.projectId) {
    const p = projects.find((x) => String(x.id) === filters.projectId);
    if (p)
      activeFilters.push({
        label: p.name,
        clear: () => patchFilters({ projectId: "" }),
      });
  }
  if (filters.finYearId) {
    const fy = finYears.find((f) => String(f.FId) === filters.finYearId);
    if (fy)
      activeFilters.push({
        label: fy.FName,
        clear: () => patchFilters({ finYearId: "" }),
      });
  } else {
    if (filters.singleDate)
      activeFilters.push({
        label: filters.singleDate,
        clear: () => patchFilters({ singleDate: "" }),
      });
    if (filters.rangeFrom && filters.rangeTo)
      activeFilters.push({
        label: `${filters.rangeFrom} → ${filters.rangeTo}`,
        clear: () => patchFilters({ rangeFrom: "", rangeTo: "" }),
      });
  }

  const handleSectionClick = (id: string) => {
    const opening = openSection !== id;
    setOpenSection(opening ? id : null);
    setActiveReport(null);
    if (opening) {
      setTimeout(
        () =>
          sectionRefs.current[id]?.scrollIntoView({
            behavior: "smooth",
            block: "nearest",
          }),
        80,
      );
    }
  };

  const handleTileClick = (reportId: string) => {
    // Launcher tiles (Follow-Up performance reports) open their own page.
    const routeTo = reportOf(reportId)?.route;
    if (routeTo) {
      navigate(routeTo);
      return;
    }
    setActiveReport((prev) => (prev === reportId ? null : reportId));
    setTimeout(
      () =>
        panelRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        }),
      60,
    );
  };

  const openSectionDef = visibleSections.find((s) => s.id === openSection);
  const totalReports = visibleSections.reduce((n, s) => n + s.reportIds.length, 0);

  return (
    <div className="flex flex-col min-h-0">
      <Breadcrumbs items={["Dashboard", "Reports"]} />
      <style>{REPORTS_CSS}</style>

      <SheetShell
        eyebrow="CivilierERP · Reports"
        title="Reports"
        subtitle={
          openSectionDef
            ? `${openSectionDef.label} · ${openSectionDef.reportIds.length} reports available`
            : "Open a module to see its reports, set the filters, then pick a report."
        }
      >
        {/* Figures */}
        <div className="statrow">
          <div>
            <p className="label">Modules</p>
            <p className="rp-figure">{visibleSections.length}</p>
          </div>
          <div>
            <p className="label">Reports</p>
            <p className="rp-figure">{totalReports}</p>
          </div>
          <div>
            <p className="label">Open</p>
            <p className="rp-figure rp-figure-text">{openSectionDef?.label ?? "—"}</p>
          </div>
        </div>

        {/* Module sections: lettered rows, each opening into its filters, tiles and report */}
        <div className="rp-sections">
          {visibleSections.map((section, si) => {
            const isOpen = openSection === section.id;
            const reports = section.reportIds
              .map(reportOf)
              .filter(Boolean) as ReportDef[];
            const activeReportDef = activeReport
              ? reportOf(activeReport)
              : undefined;
            const reportHere =
              !!activeReport && section.reportIds.includes(activeReport);

            return (
              <div
                key={section.id}
                className={`rp-sec ${isOpen ? "open" : ""}`}
                style={{ ["--rp-accent" as string]: section.accent } as React.CSSProperties}
                ref={(el) => {
                  sectionRefs.current[section.id] = el;
                }}
              >
                {/* ── Module: a card in the grid; open, a full-width header row over its body ── */}
                {isOpen ? (
                  <button type="button" onClick={() => handleSectionClick(section.id)} aria-expanded className="rp-sec-head">
                    <span className="tag">{String.fromCharCode(65 + (si % 26))}</span>
                    <span className="rp-mark" style={{ color: section.accent }}>
                      <section.icon size={17} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="rp-sec-name">{section.label}</span>
                      <span className="rp-sec-desc">{section.description}</span>
                    </span>
                    <span className="label shrink-0 hidden sm:inline">{reports.length} reports</span>
                    <ChevronRight size={15} className="shrink-0 text-muted-foreground rotate-90 transition-transform duration-200" />
                  </button>
                ) : (
                  <button type="button" onClick={() => handleSectionClick(section.id)} aria-expanded={false} className="rp-card">
                    <span className="rp-card-top">
                      <span className="tag">{String.fromCharCode(65 + (si % 26))}</span>
                      <span className="rp-mark" style={{ color: section.accent }}>
                        <section.icon size={18} />
                      </span>
                      <span className="rp-count">
                        <span className="rp-count-n">{reports.length}</span>
                        <span className="label">reports</span>
                      </span>
                    </span>
                    <span className="rp-card-name">{section.label}</span>
                    <span className="rp-card-desc">{section.description}</span>
                    <span className="rp-card-foot">
                      <span className="flex items-center gap-1 min-w-0">
                        {reports.slice(0, 6).map((r) => (
                          <span key={r.id} className="rp-mini" style={{ color: r.color }}>
                            <r.icon size={11} />
                          </span>
                        ))}
                        {reports.length > 6 && <span className="label ml-1">+{reports.length - 6}</span>}
                      </span>
                      <span className="rp-open">Open <ChevronRight size={13} /></span>
                    </span>
                  </button>
                )}

                {/* ── Expanded section ── */}
                {isOpen && (
                  <div className="rp-sec-body">
                    {/* Filters */}
                    <SectionFilters
                      companies={companies}
                      projects={projects}
                      finYears={finYears}
                      filters={filters}
                      onChange={patchFilters}
                      activeFilters={activeFilters}
                      onClearAll={clearFilters}
                      datesOnly={section.id === "legal"}
                    />

                    {/* Tiles */}
                    <div className="rp-tiles">
                      {reports.map((report) => (
                        <ReportTile
                          key={report.id}
                          report={report}
                          active={activeReport === report.id}
                          onClick={() => handleTileClick(report.id)}
                        />
                      ))}
                    </div>

                    {/* Report table */}
                    <div ref={reportHere ? panelRef : undefined}>
                      {reportHere && activeReportDef && (
                        <ReportTable
                          key={activeReportDef.id}
                          report={activeReportDef}
                          filters={filters}
                          companies={companies}
                          projects={projects}
                          onClose={() => setActiveReport(null)}
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </SheetShell>
    </div>
  );
};

// The Reports page on the sheet: modules as lettered ruled rows with a square mark in the module's colour; an open
// module shows its filters, its reports as square tiles and the chosen report's table (which draws itself in ink on
// a sheet). Uses the sheet frame's variables (--ink, --rule, --graphite...).
const REPORTS_CSS = `
.sheet-frame .rp-figure { font-family: "Sora", sans-serif; font-weight: 600; font-size: 24px; letter-spacing: -0.02em; line-height: 1; margin-top: 6px; color: var(--ink); }
.sheet-frame .rp-figure-text { font-size: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sheet-frame .rp-sections { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); grid-auto-flow: row dense; gap: 12px; }
.sheet-frame .rp-sec { min-width: 0; display: flex; }
.sheet-frame .rp-sec.open { grid-column: 1 / -1; display: block; border: 1px solid var(--ink); box-shadow: inset 3px 0 0 var(--rp-accent); }
.sheet-frame .rp-card { display: flex; flex-direction: column; width: 100%; text-align: left; padding: 16px 16px 12px;
  border: 1px solid var(--rule); background: hsl(var(--card)); transition: border-color .15s, background-color .15s; }
.sheet-frame .rp-card:hover { border-color: var(--ink); background: var(--blue-wash); }
.sheet-frame .rp-card:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.sheet-frame .rp-card-top { display: flex; align-items: center; gap: 10px; }
.sheet-frame .rp-card .rp-mark { width: 38px; height: 38px; }
.sheet-frame .rp-card:hover .rp-mark { border-color: var(--ink); }
.sheet-frame .rp-count { margin-left: auto; display: flex; flex-direction: column; align-items: flex-end; line-height: 1; }
.sheet-frame .rp-count-n { font-family: "Sora", sans-serif; font-weight: 600; font-size: 26px; letter-spacing: -0.02em; color: var(--ink); font-variant-numeric: tabular-nums; }
.sheet-frame .rp-count .label { margin-top: 4px; }
.sheet-frame .rp-card-name { display: block; margin-top: 14px; font-family: "Sora", sans-serif; font-weight: 700; font-size: 16px; letter-spacing: -0.01em; color: var(--ink); }
.sheet-frame .rp-card-desc { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  margin: 4px 0 14px; font-size: 12px; line-height: 1.5; color: var(--graphite); min-height: 36px; }
.sheet-frame .rp-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: auto;
  padding-top: 12px; border-top: 1px solid var(--rule-soft); }
.sheet-frame .rp-open { display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0; font-family: "Sora", sans-serif;
  font-size: 11px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--graphite); }
.sheet-frame .rp-card:hover .rp-open { color: var(--ink); }
.sheet-frame .rp-sec-head { display: flex; align-items: center; gap: 12px; width: 100%; padding: 12px 16px; text-align: left; transition: background-color .15s; }
.sheet-frame .rp-sec-head:hover { background: var(--blue-wash); }
.sheet-frame .rp-sec.open .rp-sec-head { border-bottom: 1px solid var(--ink); }
.sheet-frame .rp-mark { width: 34px; height: 34px; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--rule); background: hsl(var(--card)); }
.sheet-frame .rp-sec.open .rp-sec-head .rp-mark { border: 1.5px solid var(--ink); }
.sheet-frame .rp-sec-name { display: block; font-family: "Sora", sans-serif; font-weight: 700; font-size: 15px; letter-spacing: -0.01em; color: var(--ink); }
.sheet-frame .rp-sec-desc { display: block; font-size: 12px; color: var(--graphite); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sheet-frame .rp-mini { width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--rule-soft); opacity: 0.75; }
.sheet-frame .rp-sec-head:hover .rp-mini { opacity: 1; }
.sheet-frame .rp-sec-body { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 14px; background: hsl(var(--card) / 0.6); }
.sheet-frame .rp-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 8px; }
.sheet-frame .rp-tile { display: flex; align-items: center; gap: 10px; width: 100%; padding: 10px 12px; text-align: left;
  border: 1px solid var(--rule); background: hsl(var(--card)); transition: background-color .15s, border-color .15s; }
.sheet-frame .rp-tile:hover { border-color: var(--ink); background: var(--blue-wash); }
.sheet-frame .rp-tile.on { border: 1.5px solid var(--ink); box-shadow: inset 0 -3px 0 var(--rp-c); }
.sheet-frame .rp-tile .rp-mark { width: 30px; height: 30px; }
.sheet-frame .rp-tile.on .rp-mark { border-color: var(--ink); }
.sheet-frame .rp-tile-name { display: block; font-size: 13px; font-weight: 600; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sheet-frame .rp-tile-desc { display: block; font-size: 11px; color: var(--graphite); margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (max-width: 640px) {
  .sheet-frame .rp-sections { grid-template-columns: minmax(0, 1fr); }
  .sheet-frame .rp-sec-head { padding: 12px; gap: 10px; }
  .sheet-frame .rp-sec-head .tag { display: none; }
  .sheet-frame .rp-sec-body { padding: 12px; }
  .sheet-frame .rp-tiles { grid-template-columns: minmax(0, 1fr); }
}
`;

export { QueryReportTable } from "@/pages/reports/QueryReportTable";

export default Reports;
