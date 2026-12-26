import { RULE } from "../constants";

interface ProjectFiguresProps {
  projects: any[];
  isLoading: boolean;
}

/** The four figures above the project list. */
export function ProjectFigures({ projects, isLoading }: ProjectFiguresProps) {
  return (
    <div className="bg-card" style={{ border: RULE }}>
      <div className="statrow four" style={{ padding: "16px 16px 18px" }}>
        {[
          { label: "Projects", value: projects.length, note: "on record" },
          { label: "Active", value: projects.filter((r) => r.IsActive).length, note: "open for work" },
          { label: "Joint ventures", value: projects.filter((r) => r.JvEnabled).length, note: "run with a partner" },
          { label: "Completed", value: projects.filter((r) => r.Status === "Completed").length, note: "by status" },
        ].map((x) => (
          <div key={x.label}>
            <p className="label">{x.label}</p>
            <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9 }}>{isLoading ? "…" : x.value.toLocaleString("en-IN")}</p>
            <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
