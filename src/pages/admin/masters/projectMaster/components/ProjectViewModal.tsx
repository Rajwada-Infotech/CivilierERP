import { createPortal } from "react-dom";
import { SheetMark } from "@/components/sheet/Sheet";
import { X, MapPin, Shield, Users, Printer } from "lucide-react";
import { printMasterPreview } from "@/utils/masterPreviewPrint";
import type { Project } from "../types";
import { LBL, HEAD, RULE, KEY_LINE, ACT, TAG, DIALOG_STYLE } from "../constants";
import { ProjectAvatar } from "./ProjectAvatar";

// ── View Modal ────────────────────────────────────────────────────────────────
export function ProjectViewModal({
  project,
  onClose,
}: {
  project: Project;
  onClose: () => void;
}) {
  const Row = ({ label, value }: { label: string; value?: string | null }) => (
    <div className="flex flex-col gap-0.5">
      <span className={LBL}>
        {label}
      </span>
      <span className="text-sm text-foreground break-words">
        {value || "—"}
      </span>
    </div>
  );

  const Section = ({
    title,
    icon,
  }: {
    title: string;
    icon?: React.ReactNode;
  }) => (
    <div className="col-span-full pt-2">
      <div className="flex items-center gap-3 mb-1">
        <p className={`${HEAD} shrink-0 flex items-center gap-1.5`}>
          {icon}
          {title}
        </p>
        <span className="flex-1 h-px bg-foreground" />
      </div>
    </div>
  );

  const fullAddress = [
    project.addressLine1,
    project.addressLine2,
    project.addressLine3,
    project.zipCode,
  ]
    .filter(Boolean)
    .join(", ");

  const projectLogo =
    typeof project.projectImage === "string" ? project.projectImage : null;

  const printPreview = () =>
    printMasterPreview({
      title: project.name || "Project",
      subtitle: "Project Master Preview",
      code: project.code,
      status: project.status || (project.isActive ? "Active" : "Inactive"),
      logo: projectLogo,
      sections: [
        {
          title: "General",
          fields: [
            { label: "Project Code", value: project.code },
            { label: "Project Name", value: project.name },
            { label: "Short Name", value: project.shortName },
            { label: "Type", value: project.type },
            { label: "Enterprise", value: project.enterpriseName },
            { label: "Company", value: project.companyName },
            { label: "Status", value: project.status },
            { label: "Priority", value: project.priority },
            { label: "Active", value: project.isActive },
            { label: "Description", value: project.description },
            { label: "Remarks", value: project.remarks },
          ],
        },
        {
          title: "Location & Address",
          fields: [
            { label: "Address Line 1", value: project.addressLine1 },
            { label: "Address Line 2", value: project.addressLine2 },
            { label: "City/District", value: project.addressLine3 },
            { label: "ZIP Code", value: project.zipCode },
            { label: "Full Address", value: fullAddress },
            { label: "Latitude", value: project.latitude },
            { label: "Longitude", value: project.longitude },
          ],
        },
        {
          title: "Compliance",
          fields: [
            { label: "GSTIN (GST Identification Number)", value: project.gst },
            { label: "GST Registration Date", value: project.gstDate },
            { label: "PAN (Permanent Account Number)", value: project.pan },
            { label: "TAN (Tax Deduction and Collection Account Number)", value: project.tan },
            { label: "Trade License Number", value: project.tradeLicenseNo },
          ],
        },
        {
          title: "Timeline & Financial",
          fields: [
            { label: "Start Date", value: project.startDate },
            { label: "End Date", value: project.endDate },
            { label: "Team Size", value: project.teamSize },
            { label: "Currency", value: project.currency },
          ],
        },
        {
          title: "Joint Venture",
          fields: [
            { label: "JV Enabled", value: project.jvEnabled },
            { label: "JV Partner / Company", value: project.jvCompanyName },
          ],
        },
      ],
    });

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="sheet-frame bg-card w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden" style={DIALOG_STYLE}>
        <div className="p-5 flex items-center justify-between flex-shrink-0" style={{ borderBottom: RULE }}>
          <div className="flex items-center gap-3">
            <ProjectAvatar
              imageUrl={projectLogo}
              name={project.name || "?"}
              size="md"
            />
            <div>
              <p className={LBL}>Project</p>
              <h2 className="font-heading font-bold tracking-tight text-foreground text-lg">
                {project.name}
              </h2>
              <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                {project.code && (
                  <span className="font-heading text-xs font-semibold tabular-nums text-foreground">
                    {project.code}
                  </span>
                )}
                {project.status && (
                  <SheetMark text={project.status} tone={project.status === "Completed" || project.status === "Active" ? "done" : project.status === "Cancelled" ? "none" : "waiting"} />
                )}
                {project.jvEnabled && (
                  <span className={TAG}>JV</span>
                )}
                {!project.isActive && <span className={LBL}>Inactive</span>}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={printPreview}
              className={`${KEY_LINE} h-8 px-3`}
              title="Print"
            >
              <Printer size={13} /> Print
            </button>
            <button
              onClick={onClose}
              className={ACT}
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto p-5 flex-1">
          <div className="grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-4">
            <Section title="General" />
            <Row label="Short Name" value={project.shortName} />
            <Row label="Type" value={project.type} />
            <Row
              label="Project Type"
              value={project.projectTypeName || "Not set (high-rise)"}
            />
            <Row label="Enterprise" value={project.enterpriseName} />
            <Row label="Company" value={project.companyName} />
            <Row label="Description" value={project.description} />
            <Row label="Remarks" value={project.remarks} />

            <Section title="Location & Address" icon={<MapPin size={11} />} />
            <div className="col-span-full">
              <Row label="Address" value={fullAddress || undefined} />
            </div>
            <Row label="Latitude" value={project.latitude} />
            <Row label="Longitude" value={project.longitude} />

            <Section title="Timeline" />
            <Row label="Start Date" value={project.startDate} />
            <Row label="End Date" value={project.endDate} />
            <Row label="Team Size" value={project.teamSize} />

            <Section title="Financial" />
            <Row label="Currency" value={project.currency} />
            <Row label="Priority" value={project.priority} />

            <Section title="Compliance" icon={<Shield size={11} />} />
            <Row label="GSTIN (GST Identification Number)" value={project.gst} />
            <Row label="GST Registration Date" value={project.gstDate} />
            <Row label="PAN (Permanent Account Number)" value={project.pan} />
            <Row label="TAN (Tax Deduction and Collection Account Number)" value={project.tan} />
            <Row label="Trade License Number" value={project.tradeLicenseNo} />

            {project.jvEnabled && (
              <>
                <Section title="Joint Venture" icon={<Users size={11} />} />
                <Row
                  label="JV Partner / Company"
                  value={project.jvCompanyName}
                />
              </>
            )}
          </div>
        </div>

        <div className="p-4 flex justify-end flex-shrink-0" style={{ borderTop: RULE }}>
          <button
            onClick={onClose}
            className={`${KEY_LINE} h-9 px-5`}
          >
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
