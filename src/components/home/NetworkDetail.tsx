import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, type Variants } from "framer-motion";
import { useQuery } from "@tanstack/react-query";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { Skel, money, fmtInt, share } from "@/components/sheet/Sheet";
import { fmtDate as fmtDateWith } from "@/lib/format";

// The Project network's detail sheet. Clicking a company or project node opens
// it: the sheet unfolds from the clicked point (a growing circular reveal), then
// its content settles in. A company shows its record and every project it
// holds; a project shows its record, blocks, a floor-by-floor layout (or plot
// grid) coloured by sale status, and its unit mix. Data comes from
// /api/home/network/*, which scopes to the caller's projects and only returns
// money the caller could see on its own page.

export type NetworkTarget = { kind: "company" | "project"; id: number; label: string; origin: { x: number; y: number } };

type Tally = { total: number; booked: number; onHold: number; available: number };
type UnitRow = { id: number; name: string; floor: number | null; blockId: number | null; type: string | null; area: number | null; facing: string | null; status: Status };
type PlotRow = { id: number; name: string; blockId: number | null; row: number | null; col: number | null; area: number | null; facing: string | null; corner: boolean; width: number | null; depth: number | null; status: Status };
type Status = "Booked" | "OnHold" | "Available" | "Converted";
type BlockRow = { id: number; name: string; type: string | null; floors: number; topFloor: number | null; parking: { total: number; allotted: number }; units: Tally };
type ProjectDetail = {
  project: {
    id: number; name: string; shortName: string | null; code: string | null; description: string | null; status: string | null;
    active: boolean; priority: string | null; type: string | null; hasFloors: boolean; sellsLand: boolean;
    startDate: string | null; endDate: string | null; teamSize: number | null; address: string | null; pincode: string | null;
    latitude: number | null; longitude: number | null; remarks: string | null; logo: string | null;
    company: { id: number; name: string } | null; jv: string | null; coCompanies: string[]; assignedUsers: number;
  };
  blocks: BlockRow[];
  unitMix: Array<{ type: string; count: number; booked: number; avgAreaSqFt: number | null; avgRatePerSqFt: number | null }>;
  units: UnitRow[];
  plots: PlotRow[];
  totals: { units: Tally; plots: Tally & { converted: number } };
  sales: { applications: number; bookings: number; bookedValue: number } | null;
  purchase: { orders: number; value: number; lastOrder: string | null } | null;
};
type CompanyProject = {
  id: number; name: string; shortName: string | null; status: string | null; active: boolean; type: string | null;
  startDate: string | null; endDate: string | null; teamSize: number | null; coOwned: boolean; blocks: number; plots: number; units: Tally;
};
type CompanyDetail = {
  company: {
    id: number; name: string; legalName: string | null; shortName: string | null; code: string | null; type: string | null;
    industry: string | null; incorporated: string | null; cin: string | null; pan: string | null; gst: string | null;
    address: string | null; phone: string | null; email: string | null; website: string | null; enterprise: string | null;
    logo: string | null; currency: string | null; capital: { authorized: number | null; paidUp: number | null };
  };
  projects: CompanyProject[];
  totals: { projects: number; active: number; blocks: number; plots: number; units: number; booked: number; onHold: number; team: number };
};

const STATUS: Record<Status, { label: string; fill: string; ink: string }> = {
  Booked: { label: "Booked", fill: "var(--blue)", ink: "var(--sheet)" },
  OnHold: { label: "On hold", fill: "var(--blue-mid)", ink: "var(--sheet)" },
  Available: { label: "Available", fill: "var(--blue-wash)", ink: "var(--ink-2)" },
  Converted: { label: "Built on", fill: "var(--hatch)", ink: "var(--ink)" },
};

const fmtDate = (d: string | null) => fmtDateWith(d, { format: { day: "numeric", month: "short", year: "numeric" } });

async function getJson<T>(url: string, what: string): Promise<T> {
  const res = await fetchWithAuth(url);
  if (!res.ok) throw await failure(res, `Couldn't load the ${what}.`);
  return res.json();
}

// ── Shell ────────────────────────────────────────────────────────────────────
export function NetworkDetail({ target, onClose }: { target: NetworkTarget | null; onClose: () => void }) {
  // A company's project card drills into that project; Back returns to the company.
  const [stack, setStack] = useState<NetworkTarget[]>([]);
  useEffect(() => setStack(target ? [target] : []), [target]);
  const current = stack[stack.length - 1] ?? null;

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [target, onClose]);

  const o = target?.origin ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };

  return createPortal(
    <AnimatePresence>
      {target && current && (
        <motion.div
          key="net-detail"
          style={{ position: "fixed", inset: 0, zIndex: 60 }}
          initial={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.25, delay: 0.15 } }}
        >
          <motion.div
            onClick={onClose}
            style={{ position: "absolute", inset: 0, background: "hsl(var(--foreground) / 0.28)", backdropFilter: "blur(3px)" }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
          />
          {/* The unfold is clipped on a full-screen layer so the circle grows
              from the clicked point in viewport terms; the sheet inside it is
              only as tall as its content (capped to the screen). */}
          <motion.div
            onClick={(e) => {
              if (e.target === e.currentTarget) onClose();
            }}
            style={{
              position: "absolute",
              inset: 0,
              padding: "clamp(8px, 3vw, 36px)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
            initial={{ clipPath: `circle(0px at ${o.x}px ${o.y}px)` }}
            animate={{ clipPath: `circle(150vmax at ${o.x}px ${o.y}px)` }}
            exit={{ clipPath: `circle(0px at ${o.x}px ${o.y}px)` }}
            transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
          >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={current.label}
            className="crm-sheet"
            style={{
              position: "relative",
              width: "100%",
              maxWidth: 1280,
              maxHeight: "100%",
              margin: 0,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              boxShadow: "0 30px 80px -20px hsl(var(--foreground) / 0.45)",
            }}
          >
            <AnimatePresence mode="popLayout">
              <motion.div
                key={`${current.kind}${current.id}`}
                style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}
                initial={{ opacity: 0, x: stack.length > 1 ? 40 : 0, y: stack.length > 1 ? 0 : 18 }}
                animate={{ opacity: 1, x: 0, y: 0 }}
                exit={{ opacity: 0, x: -30 }}
                transition={{ duration: 0.35, delay: stack.length > 1 ? 0 : 0.25, ease: [0.16, 1, 0.3, 1] }}
              >
                {current.kind === "company" ? (
                  <CompanyView
                    target={current}
                    onClose={onClose}
                    onOpenProject={(p, origin) => setStack((s) => [...s, { kind: "project", id: p.id, label: p.name, origin }])}
                  />
                ) : (
                  <ProjectView
                    target={current}
                    onClose={onClose}
                    onBack={stack.length > 1 ? () => setStack((s) => s.slice(0, -1)) : undefined}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

// ── Shared parts ─────────────────────────────────────────────────────────────
// The record's logo, or a monogram of its name when it has none.
function Logo({ src, name }: { src?: string | null; name: string }) {
  const [broken, setBroken] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.5, rotate: -8 }}
      animate={{ opacity: 1, scale: 1, rotate: 0 }}
      transition={{ type: "spring", stiffness: 260, damping: 20, delay: 0.3 }}
      style={{
        width: "clamp(52px, 6vw, 72px)",
        aspectRatio: "1",
        flexShrink: 0,
        border: "1.5px solid var(--ink)",
        background: src && !broken ? "#fff" : "var(--blue-wash)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        padding: src && !broken ? 6 : 0,
      }}
    >
      {src && !broken ? (
        <img src={src} alt={`${name} logo`} onError={() => setBroken(true)} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
      ) : (
        <span className="title" style={{ fontSize: 22, color: "var(--blue)" }}>{initials || "?"}</span>
      )}
    </motion.div>
  );
}

function Header({
  eyebrow, title, sub, badges, logo, onClose, onBack,
}: { eyebrow: string; title: string; sub?: string | null; badges?: React.ReactNode; logo?: string | null; onClose: () => void; onBack?: () => void }) {
  return (
    <header style={{ display: "flex", alignItems: "center", gap: 16, padding: "18px 22px 14px", borderBottom: "1.5px solid var(--ink)" }}>
      <Logo src={logo} name={title} />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
          {onBack && (
            <button className="label" onClick={onBack} style={{ color: "var(--blue)" }}>
              ← Back
            </button>
          )}
          <span className="label">{eyebrow}</span>
          {badges}
        </div>
        <h2 className="title" style={{ fontSize: "clamp(20px, 2.6vw, 30px)", margin: 0, lineHeight: 1.1, overflowWrap: "anywhere" }}>{title}</h2>
        {sub && <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--graphite)" }}>{sub}</p>}
      </div>
      <button
        onClick={onClose}
        aria-label="Close"
        style={{
          width: 34, height: 34, padding: 0, border: "1.5px solid var(--ink)", borderRadius: "50%", flexShrink: 0,
          display: "inline-flex", alignItems: "center", justifyContent: "center", color: "var(--ink)", alignSelf: "flex-start",
        }}
      >
        {/* Drawn, not a "×" glyph: a font's glyph sits off-centre in the circle. */}
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M1 1L11 11M11 1L1 11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
    </header>
  );
}

function Badge({ text, on }: { text: string; on?: boolean }) {
  return (
    <span
      className="label"
      style={{
        padding: "2px 7px",
        border: "1px solid var(--ink)",
        background: on ? "var(--ink)" : "transparent",
        color: on ? "var(--sheet)" : "var(--ink)",
        letterSpacing: "0.08em",
      }}
    >
      {text}
    </span>
  );
}

function Tabs<T extends string>({ tabs, value, onChange }: { tabs: Array<{ key: T; label: string; count?: number }>; value: T; onChange: (t: T) => void }) {
  return (
    <nav style={{ display: "flex", gap: 2, padding: "0 22px", borderBottom: "1px solid var(--rule)", overflowX: "auto" }} className="noscroll">
      {tabs.map((t) => (
        <button
          key={t.key}
          onClick={() => onChange(t.key)}
          style={{ position: "relative", padding: "12px 14px 11px", whiteSpace: "nowrap", color: value === t.key ? "var(--ink)" : "var(--graphite)" }}
          className="label"
        >
          {t.label}
          {t.count != null && <span style={{ marginLeft: 6, color: "var(--blue)" }}>{t.count}</span>}
          {value === t.key && (
            <motion.span
              layoutId="net-tab-ink"
              style={{ position: "absolute", left: 8, right: 8, bottom: -1, height: 2, background: "var(--blue)" }}
              transition={{ type: "spring", stiffness: 500, damping: 38 }}
            />
          )}
        </button>
      ))}
    </nav>
  );
}

function Body({ tab, children }: { tab: string; children: React.ReactNode }) {
  return (
    <div style={{ position: "relative", flex: 1, minHeight: 0, overflowY: "auto", padding: "20px 22px 28px" }}>
      <AnimatePresence mode="popLayout">
        <motion.div
          key={tab}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
        >
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

// Children rise in one after another.
const stagger: Variants = { animate: { transition: { staggerChildren: 0.045 } } };
const rise: Variants = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.16, 1, 0.3, 1] } } };

function Kpis({ items }: { items: Array<{ l: string; v: React.ReactNode; note?: string }> }) {
  return (
    <motion.div
      variants={stagger}
      initial="initial"
      animate="animate"
      style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", border: "1px solid var(--ink)" }}
    >
      {items.map((k, i) => (
        <motion.div
          key={k.l}
          variants={rise}
          style={{ padding: "14px 16px", borderLeft: i ? "1px solid var(--rule)" : 0, minWidth: 0 }}
        >
          <span className="figure" style={{ fontSize: 24, display: "block" }}>{k.v}</span>
          <span className="label" style={{ display: "block", marginTop: 7 }}>{k.l}</span>
          {k.note && <span style={{ display: "block", marginTop: 3, fontSize: 11.5, color: "var(--graphite)" }}>{k.note}</span>}
        </motion.div>
      ))}
    </motion.div>
  );
}

function Facts({ rows }: { rows: Array<{ l: string; v: React.ReactNode | null | undefined }> }) {
  const shown = rows.filter((r) => r.v != null && r.v !== "");
  if (!shown.length) return null;
  return (
    <motion.dl variants={stagger} initial="initial" animate="animate" style={{ margin: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(220px, 100%), 1fr))", columnGap: 24 }}>
      {shown.map((r) => (
        <motion.div key={r.l} variants={rise} style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, padding: "9px 0", borderBottom: "1px solid var(--rule-soft)", minWidth: 0 }}>
          <dt className="label" style={{ flexShrink: 0 }}>{r.l}</dt>
          <dd style={{ margin: 0, fontSize: 13, fontWeight: 600, textAlign: "right", overflowWrap: "anywhere" }}>{r.v}</dd>
        </motion.div>
      ))}
    </motion.dl>
  );
}

function SectionTitle({ children, note }: { children: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12, margin: "26px 0 12px" }}>
      <h3 className="title" style={{ fontSize: 15, margin: 0 }}>{children}</h3>
      {note && <span style={{ fontSize: 12, color: "var(--graphite)" }}>{note}</span>}
    </div>
  );
}

// A stacked booked / on-hold / available bar.
function SaleBar({ t, height = 8 }: { t: Tally; height?: number }) {
  const parts: Array<[number, string]> = [
    [t.booked, STATUS.Booked.fill],
    [t.onHold, STATUS.OnHold.fill],
    [t.available, STATUS.Available.fill],
  ];
  return (
    <div style={{ display: "flex", height, background: "var(--rule-soft)", overflow: "hidden" }}>
      {t.total > 0 &&
        parts.map(([n, c], i) =>
          n > 0 ? (
            <motion.span
              key={i}
              initial={{ width: 0 }}
              animate={{ width: `${share(n, t.total)}%` }}
              transition={{ duration: 0.8, delay: 0.15 + i * 0.1, ease: [0.16, 1, 0.3, 1] }}
              style={{ display: "block", height, background: c, borderRight: i < 2 ? "1px solid var(--sheet)" : 0 }}
            />
          ) : null,
        )}
    </div>
  );
}

function Legend({ items }: { items: Status[] }) {
  return (
    <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
      {items.map((s) => (
        <span key={s} className="label" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <i style={{ width: 10, height: 10, background: STATUS[s].fill, border: "1px solid var(--rule)", display: "inline-block" }} />
          {STATUS[s].label}
        </span>
      ))}
    </div>
  );
}

function Loading() {
  return (
    <div style={{ padding: 22 }}>
      <Skel h={28} w="40%" />
      <Skel h={70} />
      <Skel h={14} w="80%" />
      <Skel h={14} w="65%" />
      <Skel h={160} />
    </div>
  );
}

function Failed({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <div style={{ padding: 40, textAlign: "center" }}>
      <p style={{ fontSize: 14, marginBottom: 14 }}>{message}</p>
      <button className="label" onClick={onClose} style={{ border: "1px solid var(--ink)", padding: "6px 12px" }}>Close</button>
    </div>
  );
}

// ── Company ──────────────────────────────────────────────────────────────────
type CompanyTab = "overview" | "projects" | "portfolio";

function CompanyView({
  target, onClose, onOpenProject,
}: { target: NetworkTarget; onClose: () => void; onOpenProject: (p: CompanyProject, origin: { x: number; y: number }) => void }) {
  const [tab, setTab] = useState<CompanyTab>("overview");
  const { data, isLoading, error } = useQuery({
    queryKey: ["home-network-company", target.id],
    queryFn: () => getJson<CompanyDetail>(`/api/home/network/company/${target.id}`, "company"),
    staleTime: 2 * 60 * 1000,
  });

  if (isLoading) return <><Header eyebrow="Company" title={target.label} onClose={onClose} /><Loading /></>;
  if (error || !data) return <><Header eyebrow="Company" title={target.label} onClose={onClose} /><Failed message={(error as Error)?.message || "Couldn't load the company."} onClose={onClose} /></>;

  const { company: c, projects, totals } = data;
  const sold = share(totals.booked, totals.units);

  return (
    <>
      <Header
        eyebrow={[c.type, c.industry].filter(Boolean).join(" · ") || "Company"}
        title={c.name}
        sub={c.legalName && c.legalName !== c.name ? c.legalName : c.enterprise ? `Part of ${c.enterprise}` : null}
        badges={c.code ? <Badge text={c.code} /> : null}
        logo={c.logo}
        onClose={onClose}
      />
      <Tabs<CompanyTab>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "overview", label: "Overview" },
          { key: "projects", label: "Projects", count: projects.length },
          { key: "portfolio", label: "Inventory" },
        ]}
      />
      <Body tab={tab}>
        {tab === "overview" && (
          <>
            <Kpis
              items={[
                { l: "Projects", v: fmtInt(totals.projects), note: `${totals.active} active` },
                { l: "Blocks", v: fmtInt(totals.blocks) },
                { l: "Units", v: fmtInt(totals.units), note: totals.plots ? `+ ${fmtInt(totals.plots)} plots` : undefined },
                { l: "Units sold", v: `${sold.toFixed(0)}%`, note: `${fmtInt(totals.booked)} booked · ${fmtInt(totals.onHold)} on hold` },
                ...(totals.team ? [{ l: "Planned team", v: fmtInt(totals.team) }] : []),
              ]}
            />
            <SectionTitle>Company record</SectionTitle>
            <Facts
              rows={[
                { l: "Legal name", v: c.legalName },
                { l: "Short name", v: c.shortName },
                { l: "Enterprise", v: c.enterprise },
                { l: "Incorporated", v: c.incorporated ? fmtDate(c.incorporated) : null },
                { l: "CIN", v: c.cin },
                { l: "PAN", v: c.pan },
                { l: "GSTIN", v: c.gst },
                { l: "Currency", v: c.currency },
                { l: "Authorised capital", v: c.capital.authorized ? money(c.capital.authorized) : null },
                { l: "Paid-up capital", v: c.capital.paidUp ? money(c.capital.paidUp) : null },
                { l: "Phone", v: c.phone },
                { l: "Email", v: c.email },
                { l: "Website", v: c.website },
              ]}
            />
            {c.address && (
              <>
                <SectionTitle>Registered address</SectionTitle>
                <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.5 }}>{c.address}</p>
              </>
            )}
            {projects.length > 0 && (
              <>
                <SectionTitle note="Open one to see its blocks and layout">Projects at a glance</SectionTitle>
                <ProjectCards projects={projects.slice(0, 6)} onOpen={onOpenProject} />
                {projects.length > 6 && (
                  <button className="label" onClick={() => setTab("projects")} style={{ marginTop: 12, color: "var(--blue)" }}>
                    All {projects.length} projects →
                  </button>
                )}
              </>
            )}
          </>
        )}
        {tab === "projects" &&
          (projects.length ? (
            <ProjectCards projects={projects} onOpen={onOpenProject} />
          ) : (
            <p style={{ color: "var(--graphite)", fontSize: 13 }}>No projects you can open belong to this company.</p>
          ))}
        {tab === "portfolio" && <Portfolio projects={projects} />}
      </Body>
    </>
  );
}

function ProjectCards({ projects, onOpen }: { projects: CompanyProject[]; onOpen: (p: CompanyProject, origin: { x: number; y: number }) => void }) {
  return (
    <motion.div variants={stagger} initial="initial" animate="animate" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))", gap: 12 }}>
      {projects.map((p) => (
        <motion.button
          key={p.id}
          variants={rise}
          whileHover={{ y: -3 }}
          onClick={(e) => onOpen(p, { x: e.clientX, y: e.clientY })}
          style={{ textAlign: "left", border: "1px solid var(--ink)", padding: "14px 15px 13px", background: "var(--sheet)", display: "flex", flexDirection: "column", gap: 9 }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: p.active ? "var(--blue)" : "var(--faint)", flexShrink: 0 }} />
            <span className="title" style={{ fontSize: 14.5, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
            {p.coOwned && <Badge text="Co-owned" />}
          </span>
          <span style={{ fontSize: 12, color: "var(--graphite)" }}>
            {[p.type, p.status, p.active ? null : "Dormant"].filter(Boolean).join(" · ") || "—"}
          </span>
          <span style={{ display: "flex", gap: 14, fontSize: 12 }}>
            <span><b>{p.blocks}</b> blocks</span>
            <span><b>{p.units.total}</b> units</span>
            {p.plots > 0 && <span><b>{p.plots}</b> plots</span>}
          </span>
          <SaleBar t={p.units} height={6} />
          <span style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--graphite)" }}>
            <span>{p.units.total ? `${share(p.units.booked, p.units.total).toFixed(0)}% sold` : "No units yet"}</span>
            <span style={{ color: "var(--blue)" }}>Open →</span>
          </span>
        </motion.button>
      ))}
    </motion.div>
  );
}

function Portfolio({ projects }: { projects: CompanyProject[] }) {
  const rows = projects.filter((p) => p.units.total > 0).sort((a, b) => b.units.total - a.units.total);
  const max = Math.max(1, ...rows.map((r) => r.units.total));
  if (!rows.length) return <p style={{ color: "var(--graphite)", fontSize: 13 }}>None of these projects has units yet.</p>;
  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, color: "var(--graphite)" }}>Units per project, by sale status</span>
        <Legend items={["Booked", "OnHold", "Available"]} />
      </div>
      <motion.div variants={stagger} initial="initial" animate="animate">
        {rows.map((p) => (
          <motion.div key={p.id} variants={rise} style={{ display: "grid", gridTemplateColumns: "minmax(110px, 200px) 1fr 60px", alignItems: "center", gap: 14, padding: "9px 0", borderBottom: "1px solid var(--rule-soft)" }}>
            <span style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
            <div style={{ width: `${(p.units.total / max) * 100}%`, minWidth: 30 }}>
              <SaleBar t={p.units} height={14} />
            </div>
            <span className="figure" style={{ fontSize: 15, textAlign: "right" }}>{p.units.total}</span>
          </motion.div>
        ))}
      </motion.div>
    </>
  );
}

// ── Project ──────────────────────────────────────────────────────────────────
type ProjectTab = "overview" | "blocks" | "layout" | "mix";

function ProjectView({ target, onClose, onBack }: { target: NetworkTarget; onClose: () => void; onBack?: () => void }) {
  const [tab, setTab] = useState<ProjectTab>("overview");
  const [blockId, setBlockId] = useState<number | "plots" | null>(null);
  const { data, isLoading, error } = useQuery({
    queryKey: ["home-network-project", target.id],
    queryFn: () => getJson<ProjectDetail>(`/api/home/network/project/${target.id}`, "project"),
    staleTime: 2 * 60 * 1000,
  });

  if (isLoading) return <><Header eyebrow="Project" title={target.label} onClose={onClose} onBack={onBack} /><Loading /></>;
  if (error || !data) return <><Header eyebrow="Project" title={target.label} onClose={onClose} onBack={onBack} /><Failed message={(error as Error)?.message || "Couldn't load the project."} onClose={onClose} /></>;

  const { project: p, blocks, totals, unitMix } = data;
  const hasLayout = data.units.length > 0 || data.plots.length > 0;
  const openBlock = (id: number | "plots") => {
    setBlockId(id);
    setTab("layout");
  };

  return (
    <>
      <Header
        eyebrow={[p.type, p.company?.name].filter(Boolean).join(" · ") || "Project"}
        title={p.name}
        sub={p.address ? `${p.address}${p.pincode ? ` – ${p.pincode}` : ""}` : p.description}
        badges={
          <>
            {p.code && <Badge text={p.code} />}
            <Badge text={p.active ? p.status || "Active" : "Dormant"} on={p.active} />
            {(p.jv || p.coCompanies.length > 0) && <Badge text="JV" />}
          </>
        }
        logo={p.logo}
        onClose={onClose}
        onBack={onBack}
      />
      <Tabs<ProjectTab>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "overview", label: "Overview" },
          { key: "blocks", label: "Blocks", count: blocks.length },
          ...(hasLayout ? [{ key: "layout" as const, label: "Layout" }] : []),
          ...(unitMix.length ? [{ key: "mix" as const, label: "Unit mix", count: unitMix.length }] : []),
        ]}
      />
      <Body tab={tab}>
        {tab === "overview" && <ProjectOverview d={data} onOpenBlock={openBlock} />}
        {tab === "blocks" && <Blocks d={data} onOpen={openBlock} />}
        {tab === "layout" && <Layout d={data} blockId={blockId} setBlockId={setBlockId} />}
        {tab === "mix" && <UnitMix rows={unitMix} total={totals.units.total} />}
      </Body>
    </>
  );
}

function Timeline({ start, end }: { start: string | null; end: string | null }) {
  if (!start) return null;
  const s = new Date(start).getTime();
  const e = end ? new Date(end).getTime() : null;
  const now = Date.now();
  const pct = e && e > s ? Math.min(100, Math.max(0, ((now - s) / (e - s)) * 100)) : null;
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 8 }}>
        <span><span className="label">Start </span><b>{fmtDate(start)}</b></span>
        {pct != null && <span style={{ color: "var(--blue)", fontWeight: 600 }}>{pct.toFixed(0)}% of schedule elapsed</span>}
        <span><span className="label">Finish </span><b>{fmtDate(end)}</b></span>
      </div>
      <div style={{ position: "relative", height: 10, background: "var(--rule-soft)", border: "1px solid var(--rule)" }}>
        {pct != null && (
          <motion.div
            initial={{ width: 0 }}
            animate={{ width: `${pct}%` }}
            transition={{ duration: 1, delay: 0.2, ease: [0.16, 1, 0.3, 1] }}
            style={{ height: "100%", background: "var(--blue)" }}
            className="hatch"
          />
        )}
      </div>
    </div>
  );
}

function ProjectOverview({ d, onOpenBlock }: { d: ProjectDetail; onOpenBlock: (id: number | "plots") => void }) {
  const { project: p, totals, sales, purchase, blocks } = d;
  const u = totals.units;
  const pl = totals.plots;
  const floors = Math.max(0, ...blocks.map((b) => b.topFloor ?? 0));
  const parking = blocks.reduce((s, b) => ({ total: s.total + b.parking.total, allotted: s.allotted + b.parking.allotted }), { total: 0, allotted: 0 });
  return (
    <>
      <Kpis
        items={[
          { l: "Blocks", v: fmtInt(blocks.length), note: floors ? `Up to G+${floors}` : undefined },
          { l: "Units", v: fmtInt(u.total), note: u.total ? `${fmtInt(u.available)} available` : undefined },
          ...(pl.total ? [{ l: "Plots", v: fmtInt(pl.total), note: `${fmtInt(pl.available)} available` }] : []),
          { l: "Sold", v: `${share(u.booked + pl.booked, u.total + pl.total).toFixed(0)}%`, note: `${fmtInt(u.booked + pl.booked)} booked · ${fmtInt(u.onHold + pl.onHold)} on hold` },
          ...(parking.total ? [{ l: "Parking", v: fmtInt(parking.total), note: `${fmtInt(parking.allotted)} allotted` }] : []),
          ...(sales ? [{ l: "Booked value", v: money(sales.bookedValue), note: `${fmtInt(sales.bookings)} bookings` }] : []),
          ...(purchase ? [{ l: "Purchases", v: money(purchase.value), note: `${fmtInt(purchase.orders)} orders` }] : []),
        ]}
      />

      {(u.total > 0 || pl.total > 0) && (
        <>
          <SectionTitle note={<Legend items={["Booked", "OnHold", "Available"]} />}>Sales position</SectionTitle>
          {u.total > 0 && (
            <div style={{ marginBottom: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 5 }}>
                <span className="label">Units</span>
                <span>{fmtInt(u.booked)} / {fmtInt(u.total)}</span>
              </div>
              <SaleBar t={u} height={16} />
            </div>
          )}
          {pl.total > 0 && (
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 5 }}>
                <span className="label">Plots</span>
                <span>{fmtInt(pl.booked)} / {fmtInt(pl.total)}{pl.converted ? ` · ${pl.converted} built on` : ""}</span>
              </div>
              <SaleBar t={pl} height={16} />
            </div>
          )}
        </>
      )}

      {p.startDate && (
        <>
          <SectionTitle>Schedule</SectionTitle>
          <Timeline start={p.startDate} end={p.endDate} />
        </>
      )}

      {blocks.length > 0 && (
        <>
          <SectionTitle note="Select a tower to open its layout">Skyline</SectionTitle>
          <Skyline blocks={blocks} onOpen={onOpenBlock} />
        </>
      )}

      <SectionTitle>Project record</SectionTitle>
      <Facts
        rows={[
          { l: "Company", v: p.company?.name },
          { l: "Joint venture", v: p.jv },
          { l: "Co-owners", v: p.coCompanies.length ? p.coCompanies.join(", ") : null },
          { l: "Type", v: p.type },
          { l: "Status", v: p.status },
          { l: "Short name", v: p.shortName },
          { l: "Priority", v: p.priority },
          { l: "Planned team", v: p.teamSize || null },
          { l: "People assigned", v: p.assignedUsers || null },
          ...(sales ? [{ l: "Live applications", v: fmtInt(sales.applications) }] : []),
          ...(purchase?.lastOrder ? [{ l: "Last purchase order", v: fmtDate(purchase.lastOrder) }] : []),
          {
            l: "Location",
            v:
              p.latitude != null && p.longitude != null ? (
                <a
                  href={`https://www.google.com/maps?q=${p.latitude},${p.longitude}`}
                  target="_blank"
                  rel="noreferrer"
                  className="link"
                >
                  {p.latitude.toFixed(4)}, {p.longitude.toFixed(4)} ↗
                </a>
              ) : null,
          },
        ]}
      />
      {(p.description || p.remarks) && (
        <>
          <SectionTitle>Notes</SectionTitle>
          {p.description && <p style={{ margin: "0 0 8px", fontSize: 13.5, lineHeight: 1.55 }}>{p.description}</p>}
          {p.remarks && <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: "var(--graphite)" }}>{p.remarks}</p>}
        </>
      )}
    </>
  );
}

// Every block drawn as a tower whose height follows its floor count; the
// filled share is what's sold.
function Skyline({ blocks, onOpen }: { blocks: BlockRow[]; onOpen: (id: number) => void }) {
  const maxF = Math.max(1, ...blocks.map((b) => b.topFloor ?? 1));
  const H = 150;
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 10, overflowX: "auto", padding: "6px 2px 0", borderBottom: "2px solid var(--ink)" }} className="noscroll">
      {blocks.map((b, i) => {
        const h = Math.max(26, ((b.topFloor ?? 1) / maxF) * H);
        const sold = share(b.units.booked, b.units.total);
        return (
          <button key={b.id} onClick={() => onOpen(b.id)} title={`${b.name}: ${b.units.total} units, ${b.floors} floors`} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, flex: "0 0 auto", width: 58 }}>
            <span className="figure" style={{ fontSize: 11 }}>{b.units.total}</span>
            <motion.span
              initial={{ height: 0 }}
              animate={{ height: h }}
              transition={{ duration: 0.8, delay: 0.1 + i * 0.06, ease: [0.16, 1, 0.3, 1] }}
              whileHover={{ scaleY: 1.04 }}
              style={{
                position: "relative",
                display: "block",
                width: 44,
                border: "1.5px solid var(--ink)",
                borderBottom: 0,
                transformOrigin: "bottom",
                background:
                  "repeating-linear-gradient(0deg, var(--rule) 0 1px, transparent 1px 9px), repeating-linear-gradient(90deg, transparent 0 9px, var(--rule-soft) 9px 10px)",
                overflow: "hidden",
              }}
            >
              <span style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: `${sold}%`, background: "var(--blue)", opacity: 0.85 }} />
            </motion.span>
            <span className="label" style={{ fontSize: 9.5, maxWidth: 58, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--ink)" }}>{b.name}</span>
          </button>
        );
      })}
    </div>
  );
}

function Blocks({ d, onOpen }: { d: ProjectDetail; onOpen: (id: number | "plots") => void }) {
  if (!d.blocks.length) return <p style={{ color: "var(--graphite)", fontSize: 13 }}>No blocks have been set up for this project yet.</p>;
  const plotsByBlock = new Map<number, number>();
  d.plots.forEach((pl) => pl.blockId != null && plotsByBlock.set(pl.blockId, (plotsByBlock.get(pl.blockId) ?? 0) + 1));
  return (
    <motion.div variants={stagger} initial="initial" animate="animate" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))", gap: 12 }}>
      {d.blocks.map((b) => {
        const plots = plotsByBlock.get(b.id) ?? 0;
        return (
          <motion.button
            key={b.id}
            variants={rise}
            whileHover={{ y: -3 }}
            onClick={() => onOpen(b.id)}
            style={{ textAlign: "left", border: "1px solid var(--ink)", background: "var(--sheet)", padding: 0, display: "flex", flexDirection: "column" }}
          >
            <span style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, padding: "12px 14px 10px", borderBottom: "1px solid var(--rule)" }}>
              <span className="title" style={{ fontSize: 17 }}>Block {b.name}</span>
              <span style={{ fontSize: 11.5, color: "var(--graphite)" }}>{b.type || ""}</span>
            </span>
            <span style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", padding: "10px 14px", gap: 6 }}>
              {[
                { l: "Floors", v: b.topFloor != null ? `G+${b.topFloor}` : "—" },
                { l: "Units", v: b.units.total },
                { l: plots ? "Plots" : "Parking", v: plots || (b.parking.total ? `${b.parking.allotted}/${b.parking.total}` : "—") },
              ].map((x) => (
                <span key={x.l}>
                  <span className="figure" style={{ fontSize: 17, display: "block" }}>{x.v}</span>
                  <span className="label" style={{ fontSize: 9 }}>{x.l}</span>
                </span>
              ))}
            </span>
            <span style={{ padding: "0 14px 12px", display: "flex", flexDirection: "column", gap: 6 }}>
              <SaleBar t={b.units} height={7} />
              <span style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--graphite)" }}>
                <span>{b.units.booked} booked · {b.units.onHold} on hold · {b.units.available} free</span>
                <span style={{ color: "var(--blue)" }}>Layout →</span>
              </span>
            </span>
          </motion.button>
        );
      })}
    </motion.div>
  );
}

// The layout: a stacking plan for a tower (top floor at the top, one cell per
// unit) or, for plotted land, the plot grid as drawn in Plot Master.
function Layout({ d, blockId, setBlockId }: { d: ProjectDetail; blockId: number | "plots" | null; setBlockId: (b: number | "plots") => void }) {
  const choices = useMemo(() => {
    const out: Array<{ key: number | "plots"; label: string }> = d.blocks
      .filter((b) => d.units.some((u) => u.blockId === b.id))
      .map((b) => ({ key: b.id, label: `Block ${b.name}` }));
    const loose = d.units.some((u) => u.blockId == null || !d.blocks.some((b) => b.id === u.blockId));
    if (loose) out.push({ key: -1, label: "Other units" });
    if (d.plots.length) out.push({ key: "plots", label: "Plot layout" });
    return out;
  }, [d]);
  const active = choices.some((c) => c.key === blockId) ? blockId : choices[0]?.key ?? null;
  const [hover, setHover] = useState<UnitRow | PlotRow | null>(null);

  if (!choices.length) return <p style={{ color: "var(--graphite)", fontSize: 13 }}>No layout has been set up yet.</p>;

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
        <div className="seg" style={{ flexWrap: "wrap" }}>
          {choices.map((c) => (
            <button key={String(c.key)} className={c.key === active ? "on" : undefined} onClick={() => setBlockId(c.key)}>
              {c.label}
            </button>
          ))}
        </div>
        <div style={{ marginLeft: "auto" }}>
          <Legend items={active === "plots" ? ["Booked", "OnHold", "Available", "Converted"] : ["Booked", "OnHold", "Available"]} />
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(200px, 260px)", gap: 18, alignItems: "start" }} className="net-layout">
        <style>{`@media (max-width: 760px) { .net-layout { grid-template-columns: minmax(0, 1fr) !important; } }`}</style>
        <AnimatePresence mode="wait">
          <motion.div key={String(active)} initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} style={{ minWidth: 0 }}>
            {active === "plots" ? (
              <PlotGrid plots={d.plots} onHover={setHover} />
            ) : (
              <StackingPlan
                units={d.units.filter((u) =>
                  active === -1 ? u.blockId == null || !d.blocks.some((b) => b.id === u.blockId) : u.blockId === active,
                )}
                onHover={setHover}
              />
            )}
          </motion.div>
        </AnimatePresence>
        <aside style={{ border: "1px solid var(--ink)", padding: "12px 14px", position: "sticky", top: 0, minWidth: 0 }}>
          {hover ? (
            <>
              <p className="label">{"floor" in hover ? (hover.floor != null ? `Floor ${hover.floor}` : "Unit") : "Plot"}</p>
              <p className="title" style={{ fontSize: 16, margin: "4px 0 10px", overflowWrap: "anywhere" }}>{hover.name}</p>
              <Facts
                rows={[
                  { l: "Status", v: STATUS[hover.status].label },
                  { l: "Type", v: "type" in hover ? hover.type : null },
                  { l: "Area", v: hover.area ? `${fmtInt(Math.round(hover.area))} sq ft` : null },
                  { l: "Facing", v: hover.facing },
                  ...("corner" in hover
                    ? [
                        { l: "Corner", v: hover.corner ? "Yes" : null },
                        { l: "Size", v: hover.width && hover.depth ? `${hover.width} × ${hover.depth} ft` : null },
                      ]
                    : []),
                ]}
              />
            </>
          ) : (
            <p style={{ fontSize: 12.5, color: "var(--graphite)", margin: 0 }}>Point at a unit to see its details.</p>
          )}
        </aside>
      </div>
    </>
  );
}

// `fill`: stretch to the grid slot it sits in (the stacking plan and the plot grid) instead of sizing to its label.
function Cell({ status, label, onEnter, i, fill = false }: { status: Status; label: string; onEnter: () => void; i: number; fill?: boolean }) {
  const s = STATUS[status];
  return (
    <motion.span
      initial={{ opacity: 0, scale: 0.6 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.3, delay: Math.min(i * 0.006, 0.6) }}
      whileHover={{ scale: 1.12, zIndex: 2 }}
      onMouseEnter={onEnter}
      onFocus={onEnter}
      tabIndex={0}
      title={`${label} · ${s.label}`}
      className={status === "Converted" ? "hatch" : undefined}
      style={{
        position: "relative",
        minWidth: fill ? 0 : 44,
        width: fill ? "100%" : undefined,
        height: 26,
        padding: "0 6px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 10.5,
        fontWeight: 600,
        background: s.fill,
        color: s.ink,
        border: "1px solid var(--rule)",
        cursor: "default",
        whiteSpace: "nowrap",
        overflow: "hidden",
      }}
    >
      <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{label}</span>
    </motion.span>
  );
}

// "TSTRSD/A/101" → "101": the tail is what tells units apart on one floor.
const shortUnit = (name: string) => name.split(/[\\/]/).pop() || name;

function StackingPlan({ units, onHover }: { units: UnitRow[]; onHover: (u: UnitRow) => void }) {
  const floors = useMemo(() => {
    const m = new Map<string, UnitRow[]>();
    units.forEach((u) => {
      const k = u.floor == null ? "—" : String(u.floor);
      m.set(k, [...(m.get(k) ?? []), u]);
    });
    return [...m.entries()].sort((a, b) => (b[0] === "—" ? -1 : a[0] === "—" ? 1 : Number(b[0]) - Number(a[0])));
  }, [units]);
  // Every floor is laid out on the same columns (the widest floor's unit count), so units line up floor to floor.
  // Each column grows with the space there is (up to 96px, so a short floor doesn't turn into a few long bars) and
  // shrinks to 40px; below that the plan scrolls sideways, with a scrollbar you can see.
  const cols = Math.max(1, ...floors.map(([, rows]) => rows.length));
  let i = 0;
  return (
    <div style={{ border: "1.5px solid var(--ink)", borderBottomWidth: 3, overflowX: "auto" }} className="thin-scroll">
      {floors.map(([floor, rows]) => (
        <div key={floor} style={{ display: "flex", alignItems: "stretch", borderBottom: "1px solid var(--rule-soft)", minWidth: 52 + 8 + cols * 44 }}>
          <span className="label" style={{ width: 52, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", borderRight: "1px solid var(--rule)", color: "var(--ink)" }}>
            {floor === "—" ? "—" : Number(floor) === 0 ? "G" : `F${floor}`}
          </span>
          <div style={{ flex: 1, minWidth: 0, display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(40px, 96px))`, gap: 4, padding: 4 }}>
            {rows.map((u) => (
              <Cell key={u.id} status={u.status} label={shortUnit(u.name)} onEnter={() => onHover(u)} i={i++} fill />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function PlotGrid({ plots, onHover }: { plots: PlotRow[]; onHover: (p: PlotRow) => void }) {
  const gridded = plots.filter((p) => p.row != null && p.col != null);
  if (gridded.length < plots.length / 2) {
    // Most plots have no grid position yet — show them as a simple tile wall.
    return (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {plots.map((p, i) => (
          <Cell key={p.id} status={p.status} label={p.name} onEnter={() => onHover(p)} i={i} />
        ))}
      </div>
    );
  }
  const rows = Math.max(...gridded.map((p) => p.row!)) + 1;
  const cols = Math.max(...gridded.map((p) => p.col!)) + 1;
  return (
    <div style={{ overflow: "auto", border: "1.5px solid var(--ink)", padding: 8 }} className="thin-scroll">
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(44px, 1fr))`, gridTemplateRows: `repeat(${rows}, 34px)`, gap: 3 }}>
        {gridded.map((p, i) => (
          <div key={p.id} style={{ gridRow: p.row! + 1, gridColumn: p.col! + 1, display: "flex" }}>
            <Cell status={p.status} label={p.name} onEnter={() => onHover(p)} i={i} fill />
          </div>
        ))}
      </div>
    </div>
  );
}

function UnitMix({ rows, total }: { rows: ProjectDetail["unitMix"]; total: number }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(90px, 1.3fr) 2fr 70px 90px 90px", gap: 12, padding: "0 0 8px", borderBottom: "1px solid var(--ink)" }} className="label">
        <span>Type</span>
        <span>Units · sold</span>
        <span style={{ textAlign: "right" }}>Share</span>
        <span style={{ textAlign: "right" }}>Avg area</span>
        <span style={{ textAlign: "right" }}>Avg rate</span>
      </div>
      <motion.div variants={stagger} initial="initial" animate="animate">
        {rows.map((r) => (
          <motion.div key={r.type} variants={rise} style={{ display: "grid", gridTemplateColumns: "minmax(90px, 1.3fr) 2fr 70px 90px 90px", gap: 12, alignItems: "center", padding: "10px 0", borderBottom: "1px solid var(--rule-soft)", fontSize: 13 }}>
            <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.type}</span>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ flex: 1, height: 12, background: "var(--rule-soft)", position: "relative" }}>
                <motion.span initial={{ width: 0 }} animate={{ width: `${(r.count / max) * 100}%` }} transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }} style={{ position: "absolute", inset: 0, right: "auto", background: "var(--blue-tint)" }} />
                <motion.span initial={{ width: 0 }} animate={{ width: `${(r.booked / max) * 100}%` }} transition={{ duration: 0.7, delay: 0.15, ease: [0.16, 1, 0.3, 1] }} style={{ position: "absolute", inset: 0, right: "auto", background: "var(--blue)" }} />
              </span>
              <span style={{ width: 62, textAlign: "right", fontSize: 12 }}>{r.count} · {r.booked}</span>
            </span>
            <span style={{ textAlign: "right" }}>{share(r.count, total).toFixed(0)}%</span>
            <span style={{ textAlign: "right" }}>{r.avgAreaSqFt ? `${fmtInt(r.avgAreaSqFt)} ft²` : "—"}</span>
            <span style={{ textAlign: "right" }}>{r.avgRatePerSqFt ? `₹${fmtInt(r.avgRatePerSqFt)}` : "—"}</span>
          </motion.div>
        ))}
      </motion.div>
    </>
  );
}
