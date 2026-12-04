// src/pages/admin/masters/ProjectMaster.tsx
import React, { useMemo, useState, useRef } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ProjectTypesTab } from "./projectMaster/ProjectTypesTab";
import { invalidateProjectCompanyQueries } from "@/lib/invalidateProjectQueries";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell, SheetMark } from "@/components/sheet/Sheet";
import {
  FolderKanban,
  Plus,
  Pencil,
  Trash2,
  Search,
  Loader2,
  ToggleLeft,
  ToggleRight,
  Upload,
  X,
  Eye,
  MapPin,
  Shield,
  Users,
  Printer,
  CalendarDays,
  ChevronDown,
  ShieldAlert,
  Check,
} from "lucide-react";
import { toast } from "sonner";
import { DataTable, type ColumnDef } from "@/components/ui/DataTable";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/export";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  getProjects,
  createProject,
  updateProject,
  deleteProject,
  deleteProjectCascade,
} from "@/api/projectMasterApi";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { printMasterPreview } from "@/utils/masterPreviewPrint";
import { useLookup } from "@/hooks/useLookup";
import { usePageRights } from "@/hooks/usePageRights";
import { useAuth } from "@/contexts/AuthContext";
import { friendlyErrorMessage } from "@/lib/friendlyError";
import { AutoInput, DateInput } from "@/components/ui/date-input";

import { isSuperAdminRole } from "@/contexts/auth.utils";
/** A row of dbo.ProjectTypeMaster (migration 502). The flags are what code
 *  should branch on — never Code or Name. */
interface ProjectTypeOption {
  Id: number;
  Code: string;
  Name: string;
  Description?: string | null;
  HasFloors: boolean;
  SellsLand: boolean;
  SellsConstruction: boolean;
  AllowsMultiUnitSale: boolean;
  SellsResidential?: boolean;
  SellsCommercial?: boolean;
}

interface Project {
  Id?: number;
  code: string;
  name: string;
  shortName: string;
  type: string;
  /** dbo.ProjectTypeMaster.Id — decides floors vs plots, land vs
   *  construction, single vs multi-unit sale. Empty means unset, which
   *  keeps the project on the legacy high-rise behaviour. */
  projectTypeId: string;
  projectTypeName: string; // display-only, from the GET join
  projectTypeCode: string; // display-only
  enterpriseId: string; // id stored, name resolved via JOIN for display
  enterpriseName: string; // display-only, from GET join
  companyId: string;
  companyName: string; // display-only, from GET join
  // address
  addressLine1: string;
  addressLine2: string;
  addressLine3: string;
  zipCode: string;
  latitude: string;
  longitude: string;
  // compliance — auto-fetched from Company Master, never saved on project
  gst: string;
  gstDate: string;
  pan: string;
  tan: string;
  tradeLicenseNo: string;
  // jv
  jvEnabled: boolean;
  jvCompanyName: string;
  // additional companies tagged to this project, beyond the primary one
  multiCompanyEnabled: boolean;
  multiCompanyIds: string[];
  // rest
  teamSize: string;
  startDate: string;
  endDate: string;
  currency: string;
  status: string;
  priority: string;
  description: string;
  remarks: string;
  isActive: boolean;
  projectImage?: string | File | null;
}

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const RULE = "1px solid hsl(var(--foreground))";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const KEY_INK = `${KEY} bg-foreground text-card border border-foreground`;
const KEY_LINE = `${KEY} border border-foreground text-foreground hover:bg-primary/10`;
const ACT = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors";
const ACT_DEL = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-destructive hover:border-destructive transition-colors";
const TAG = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-foreground border border-foreground/40 px-1.5 py-0.5 whitespace-nowrap";
const INPUT = "w-full px-3 py-2 text-sm border border-foreground/40 focus:border-foreground bg-card text-foreground focus:outline-none placeholder:text-muted-foreground/60 disabled:opacity-50 disabled:cursor-not-allowed";
const DIALOG_STYLE = { margin: 0, border: RULE, boxShadow: "8px 8px 0 hsl(var(--foreground) / 0.12)" };

function ProjectAvatar({
  imageUrl,
  name,
  size = "sm",
}: {
  imageUrl?: string | null;
  name: string;
  size?: "sm" | "md";
}) {
  const dim = size === "md" ? "w-10 h-10 text-base" : "w-8 h-8 text-xs";
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={name}
        className={`${dim} object-contain border border-foreground/30 bg-card shrink-0`}
      />
    );
  }
  return (
    <div
      className={`${dim} border border-foreground text-foreground font-heading font-bold flex items-center justify-center shrink-0`}
    >
      {name.charAt(0).toUpperCase()}
    </div>
  );
}

// Assignee-stack style picker: collapses to overlapping avatar circles (or
// a bare "Add companies" affordance when empty) and expands into a
// searchable list on click — the same interaction Linear/Notion use for
// assigning multiple people, applied here to companies instead of a wall
// of toggle chips.
function CompanyTagPicker({
  companies,
  excludeId,
  selectedIds,
  onChange,
}: {
  companies: any[];
  excludeId: string;
  selectedIds: string[];
  onChange: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const options = (companies as any[]).filter((c) => String(c.Id ?? c.id) !== excludeId);
  const selected = options.filter((c) => selectedIds.includes(String(c.Id ?? c.id)));
  const MAX_SHOWN = 5;
  const shownAvatars = selected.slice(0, MAX_SHOWN);
  const extra = selected.length - shownAvatars.length;

  const toggle = (id: string) => {
    onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="group flex items-center gap-2.5 py-1">
          {selected.length === 0 ? (
            <span className={`${KEY} h-8 px-3 border border-dashed border-foreground/50 text-muted-foreground group-hover:text-foreground group-hover:border-foreground`}>
              <Plus size={12} /> Add companies
            </span>
          ) : (
            <>
              <div className="flex items-center -space-x-2.5">
                {shownAvatars.map((c) => {
                  const id = String(c.Id ?? c.id);
                  const name = c.Name ?? c.name ?? "";
                  return (
                    <Avatar key={id} className="h-8 w-8 rounded-none border-2 border-card ring-1 ring-foreground">
                      <AvatarFallback className="rounded-none text-[0.6875rem] font-heading font-bold bg-card text-foreground">
                        {name.charAt(0).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                  );
                })}
                {extra > 0 && (
                  <Avatar className="h-8 w-8 rounded-none border-2 border-card ring-1 ring-foreground">
                    <AvatarFallback className="rounded-none text-[0.625rem] font-heading font-bold bg-foreground text-card">
                      +{extra}
                    </AvatarFallback>
                  </Avatar>
                )}
              </div>
              <span className="text-xs text-muted-foreground group-hover:text-foreground transition-colors">
                {selected.length} tagged
              </span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0 rounded-none border-foreground" align="start">
        <Command>
          <CommandInput placeholder="Search companies…" />
          <CommandList>
            <CommandEmpty>No companies found.</CommandEmpty>
            <CommandGroup>
              {options.map((c) => {
                const id = String(c.Id ?? c.id);
                const name = c.Name ?? c.name ?? "";
                const checked = selectedIds.includes(id);
                return (
                  <CommandItem key={id} value={name} onSelect={() => toggle(id)} className="gap-2">
                    <Avatar className="h-6 w-6 rounded-none">
                      <AvatarFallback className="rounded-none text-[0.625rem] font-heading font-bold border border-foreground bg-card text-foreground">
                        {name.charAt(0).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                    <span className="flex-1 truncate">{name}</span>
                    <Check size={14} className={checked ? "opacity-100 text-foreground" : "opacity-0"} />
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

const emptyProject: Project = {
  code: "",
  name: "",
  shortName: "",
  type: "Construction",
  projectTypeId: "",
  projectTypeName: "",
  projectTypeCode: "",
  enterpriseId: "",
  enterpriseName: "",
  companyId: "",
  companyName: "",
  addressLine1: "",
  addressLine2: "",
  addressLine3: "",
  zipCode: "",
  latitude: "",
  longitude: "",
  gst: "",
  gstDate: "",
  pan: "",
  tan: "",
  tradeLicenseNo: "",
  jvEnabled: false,
  jvCompanyName: "",
  multiCompanyEnabled: false,
  multiCompanyIds: [],
  teamSize: "",
  startDate: "",
  endDate: "",
  currency: "INR",
  status: "Planning",
  priority: "Medium",
  description: "",
  remarks: "",
  isActive: true,
  projectImage: null,
};

function rowToForm(row: any): Project {
  return {
    Id: row.Id,
    code: row.Code ?? "",
    name: row.Name ?? "",
    shortName: row.ShortName ?? "",
    type: row.Type ?? "Construction",
    projectTypeId: row.ProjectTypeId != null ? String(row.ProjectTypeId) : "",
    projectTypeName: row.ProjectTypeName ?? "",
    projectTypeCode: row.ProjectTypeCode ?? "",
    enterpriseId: row.EnterpriseId != null ? String(row.EnterpriseId) : "",
    enterpriseName: row.EnterpriseName ?? "",
    companyId: row.CompanyId != null ? String(row.CompanyId) : "",
    companyName: row.CompanyName ?? "",
    addressLine1: row.AddressLine1 ?? "",
    addressLine2: row.AddressLine2 ?? "",
    addressLine3: row.AddressLine3 ?? "",
    zipCode: row.ZipCode ?? "",
    latitude: row.Latitude != null ? String(row.Latitude) : "",
    longitude: row.Longitude != null ? String(row.Longitude) : "",
    // compliance — display-only when editing; refetched on company change
    gst: row.CompanyGST ?? "",
    gstDate: row.CompanyGSTDate ? row.CompanyGSTDate.slice(0, 10) : "",
    pan: row.CompanyPAN ?? "",
    tan: row.CompanyTAN ?? "",
    tradeLicenseNo: row.CompanyTradeLicenseNo ?? "",
    jvEnabled: !!row.JvEnabled,
    jvCompanyName: row.JvCompanyName ?? "",
    multiCompanyEnabled: !!row.MultiCompanyEnabled,
    multiCompanyIds: row.MultiCompanyIds
      ? String(row.MultiCompanyIds).split(",").filter(Boolean)
      : [],
    teamSize: row.TeamSize != null ? String(row.TeamSize) : "",
    startDate: row.StartDate ? row.StartDate.slice(0, 10) : "",
    endDate: row.EndDate ? row.EndDate.slice(0, 10) : "",
    currency: row.Currency ?? "INR",
    status: row.Status ?? "Planning",
    priority: row.Priority ?? "Medium",
    description: row.Description ?? "",
    remarks: row.Remarks ?? "",
    isActive: row.IsActive !== 0,
    projectImage: row.ProjectImage || null,
  };
}

// ── View Modal ────────────────────────────────────────────────────────────────
function ProjectViewModal({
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

// ── Table columns ─────────────────────────────────────────────────────────────
function buildProjectColumns(
  openView: (row: any) => void,
  openEdit: (row: any) => void,
  setDeleteConfirm: (id: number) => void,
  rights: { canEdit: boolean; canDelete: boolean },
  isSuperAdmin: boolean,
  setCascadeTarget: (row: { Id: number; Name: string }) => void,
): ColumnDef<any, unknown>[] {
  return [
    {
      accessorKey: "Code",
      header: "Code",
      cell: ({ getValue }) => (
        <span className="font-heading text-xs font-semibold tabular-nums text-foreground">
          {getValue() as string}
        </span>
      ),
    },
    {
      accessorKey: "Name",
      header: "Project Name",
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <ProjectAvatar
            imageUrl={row.original.ProjectImage}
            name={row.original.Name || "?"}
          />
          <span className="font-semibold text-foreground max-w-[160px] truncate">
            {row.original.Name}
          </span>
        </div>
      ),
    },
    {
      id: "belongs_to_combined",
      header: "Enterprise / Company",
      cell: ({ row }) => {
        const enterprise = row.original.EnterpriseName || "";
        const company = row.original.CompanyName || "";
        const display =
          [enterprise, company].filter(Boolean).join(" / ") || "—";
        return (
          <span className="text-xs text-muted-foreground max-w-[160px] truncate block">
            {display}
          </span>
        );
      },
    },
    {
      id: "project_type",
      header: "Project Type",
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {row.original.ProjectTypeName || "—"}
        </span>
      ),
    },
    {
      accessorKey: "Type",
      header: "Type",
      cell: ({ getValue }) => (
        <span className="text-xs text-muted-foreground">
          {getValue() as string}
        </span>
      ),
    },
    {
      accessorKey: "Status",
      header: "Status",
      cell: ({ getValue }) => {
        const v = getValue() as string;
        return (
          v ? <SheetMark text={v} tone={v === "Completed" || v === "Active" ? "done" : v === "Cancelled" ? "none" : "waiting"} /> : <span className="text-muted-foreground">—</span>
        );
      },
    },
    {
      accessorKey: "JvEnabled",
      header: "JV",
      cell: ({ getValue }) =>
        getValue() ? (
          <span className={TAG}>JV</span>
        ) : (
          <span className="text-muted-foreground/40 text-xs">—</span>
        ),
    },
    {
      accessorKey: "IsActive",
      header: "Active",
      cell: ({ getValue }) => {
        const active = getValue() as boolean;
        return (
          <span
            className={`w-2.5 h-2.5 inline-block border border-foreground ${active ? "bg-foreground" : ""}`}
            title={active ? "Active" : "Inactive"}
          />
        );
      },
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-1">
          <button data-row-view
            onClick={() => openView(row.original)}
            className={ACT} aria-label="View details"
            title="View details"
          >
            <Eye size={13} />
          </button>
          {rights.canEdit && (
            <button
              onClick={() => openEdit(row.original)}
              className={ACT} aria-label="Edit"
              title="Edit"
            >
              <Pencil size={13} />
            </button>
          )}
          {rights.canDelete && (
            <button
              onClick={() => setDeleteConfirm(row.original.Id)}
              className={ACT_DEL} aria-label="Delete"
              title="Delete"
            >
              <Trash2 size={13} />
            </button>
          )}
          {isSuperAdmin && (
            <button
              onClick={() =>
                setCascadeTarget({ Id: row.original.Id, Name: row.original.Name })
              }
              className={ACT_DEL} aria-label="Delete project and all its transactions"
              title="Super Admin: delete project and ALL its transactions"
            >
              <ShieldAlert size={13} />
            </button>
          )}
        </div>
      ),
    },
  ];
}

// ── Main Component ─────────────────────────────────────────────────────────────
export default function ProjectMaster() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const workspaceTab = searchParams.get("tab") === "types" ? "types" : "projects";
  const setWorkspaceTab = (tab: "projects" | "types") => {
    const next = new URLSearchParams(searchParams);
    if (tab === "projects") next.delete("tab");
    else next.set("tab", "types");
    setSearchParams(next, { replace: true });
  };
  const rights = usePageRights("project-master");
  const typeRights = usePageRights("project-type-master");
  const [form, setForm] = useState<Project>(emptyProject);
  const [editId, setEditId] = useState<number | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [viewTarget, setViewTarget] = useState<Project | null>(null);
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState<
    "general" | "location" | "compliance" | "timeline"
  >("general");
  const [deleteConfirm, setDeleteConfirm] = useState<number | null>(null);
  const [cascadeTarget, setCascadeTarget] = useState<{ Id: number; Name: string } | null>(null);
  const [cascadeConfirmText, setCascadeConfirmText] = useState("");
  const [imagePreview, setImagePreview] = useState<string>("");
  const { currentUser } = useAuth();
  const isSuperAdmin = isSuperAdminRole(currentUser?.role);
  const [complianceLoading, setComplianceLoading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const projectTypes = useLookup("PROJECT_TYPE", [
    "UnderConstruction",
    "ReadyToMove",
    "Construction",
    "IT",
    "Infrastructure",
    "Manufacturing",
    "Consulting",
    "Research",
    "Maintenance",
  ]);
  const statuses = useLookup("PROJECT_STATUS", [
    "Planning",
    "Active",
    "On Hold",
    "Completed",
    "Cancelled",
  ]);
  const priorities = useLookup("PROJECT_PRIORITY", [
    "Low",
    "Medium",
    "High",
    "Critical",
  ]);
  const currencies = useLookup("CURRENCY", ["INR", "USD", "EUR", "GBP", "AED"]);

  const { data: projects = [], isLoading } = useQuery({
    queryKey: ["project-master"],
    queryFn: getProjects,
    staleTime: 5 * 60 * 1000,
  });

  const { data: enterprises = [] } = useQuery({
    queryKey: ["enterprises-list"],
    queryFn: async () => {
      const res = await fetchWithAuth("/api/enterprises");
      if (!res.ok) throw await failure(res, "Couldn't load the enterprises.");
      const data = await res.json().catch(() => ({}));
      return Array.isArray(data) ? data.filter((e: any) => !e.discontinue) : [];
    },
    staleTime: 5 * 60 * 1000,
  });

  // Project types come from dbo.ProjectTypeMaster with their behaviour flags
  // attached, so the form can describe a choice without a hardcoded map of
  // which code means what — a type added to the master explains itself.
  const { data: projectTypeOptions = [] } = useQuery<ProjectTypeOption[]>({
    queryKey: ["project-type-master"],
    queryFn: async () => {
      const res = await fetchWithAuth("/api/project-master/types");
      if (!res.ok) throw await failure(res, "Couldn't load the project types.");
      const data = await res.json().catch(() => []);
      return Array.isArray(data) ? data : [];
    },
    staleTime: 5 * 60 * 1000,
  });

  const { data: companies = [] } = useQuery({
    queryKey: ["companies-list"],
    queryFn: async () => {
      const res = await fetchWithAuth("/api/company-master");
      if (!res.ok) throw await failure(res, "Couldn't load the companies.");
      const data = await res.json().catch(() => ({}));
      return Array.isArray(data)
        ? data.filter((c: any) => c.IsActive !== 0)
        : [];
    },
    staleTime: 5 * 60 * 1000,
  });

  const selectedProjectType = projectTypeOptions.find(
    (t) => String(t.Id) === form.projectTypeId,
  );

  // What this type would make unbookable for an existing project — unsold
  // units / plots whose kind the type doesn't sell (same rule the booking
  // check enforces), so a wrong type is caught here, not at a sale.
  const { data: typeImpact } = useQuery<{ blocked: { reason: string; units: number }[]; total: number }>({
    queryKey: ["project-type-impact", editId, form.projectTypeId],
    enabled: editId != null && !!form.projectTypeId,
    queryFn: async () => {
      const res = await fetchWithAuth(
        `/api/project-type-master/impact?projectId=${editId}&typeId=${form.projectTypeId}`,
      );
      if (!res.ok) throw await failure(res, "Couldn't check the project type.");
      return res.json();
    },
    staleTime: 30 * 1000,
  });

  // Companies filtered to those belonging to the selected enterprise
  const filteredCompanies = useMemo(() => {
    if (!form.enterpriseId) return companies as any[];
    return (companies as any[]).filter(
      (c) =>
        String(c.EnterpriseId ?? c.enterprise_id ?? "") === form.enterpriseId,
    );
  }, [companies, form.enterpriseId]);

  // Auto-fetch compliance fields when company selection changes
  const handleCompanyChange = async (
    companyId: string,
    companyName: string,
  ) => {
    setForm((p) => ({
      ...p,
      companyId,
      companyName,
      // reset compliance while fetching
      gst: "",
      gstDate: "",
      pan: "",
      tan: "",
      tradeLicenseNo: "",
    }));
    if (!companyId) return;
    setComplianceLoading(true);
    try {
      const res = await fetchWithAuth(
        `/api/project-master/company/${companyId}`,
      );
      if (!res.ok) throw new Error();
      const d = await res.json();
      setForm((p) => ({
        ...p,
        gst: d.GST ?? "",
        gstDate: d.GSTDate ? d.GSTDate.slice(0, 10) : "",
        pan: d.PAN ?? "",
        tan: d.TAN ?? "",
        tradeLicenseNo: d.TradeLicenseNo ?? "",
      }));
    } catch (err) {
      toast.error(
        friendlyErrorMessage(err, "Couldn't fetch compliance details for this company."),
      );
    } finally {
      setComplianceLoading(false);
    }
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload: Record<string, any> = {
        code: form.code,
        name: form.name,
        shortName: form.shortName,
        type: form.type,
        projectTypeId: form.projectTypeId !== "" ? parseInt(form.projectTypeId, 10) : null,
        enterpriseId: form.enterpriseId ? parseInt(form.enterpriseId) : null,
        companyId: form.companyId ? parseInt(form.companyId) : null,
        // address
        addressLine1: form.addressLine1 || null,
        addressLine2: form.addressLine2 || null,
        addressLine3: form.addressLine3 || null,
        zipCode: form.zipCode || null,
        latitude: form.latitude || null,
        longitude: form.longitude || null,
        // jv
        jvEnabled: form.jvEnabled,
        jvCompanyName: form.jvEnabled ? form.jvCompanyName || null : null,
        // additional tagged companies
        multiCompanyEnabled: form.multiCompanyEnabled,
        multiCompanyIds: form.multiCompanyEnabled
          ? form.multiCompanyIds.map((id) => parseInt(id, 10))
          : [],
        // rest
        teamSize: form.teamSize,
        startDate: form.startDate || null,
        endDate: form.endDate || null,
        currency: form.currency,
        status: form.status,
        priority: form.priority,
        description: form.description,
        remarks: form.remarks,
        isActive: form.isActive,
      };

      if (form.projectImage instanceof File) {
        const base64 = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.readAsDataURL(form.projectImage as File);
        });
        payload.projectImage = base64;
      } else if (typeof form.projectImage === "string") {
        payload.projectImage = form.projectImage;
      }

      return editId != null ? updateProject(editId, payload) : createProject(payload);
    },
    onSuccess: (result: any) => {
      toast.success(
        editId
          ? "Project updated successfully"
          : "Project created successfully",
      );
      if (result?.warning) toast.warning(result.warning);
      invalidateProjectCompanyQueries(qc);
      resetForm();
    },
    onError: (e: any) =>
      toast.error(
        friendlyErrorMessage(e, "Couldn't save this project. Please check the details and try again."),
      ),
  });

  const deleteMutation = useMutation({
    mutationFn: deleteProject,
    onSuccess: () => {
      toast.success("Project deleted");
      invalidateProjectCompanyQueries(qc);
      setDeleteConfirm(null);
    },
    onError: (e: any) =>
      toast.error(
        friendlyErrorMessage(e, "Couldn't delete this project. It may still be in use elsewhere."),
      ),
  });

  const cascadeDeleteMutation = useMutation({
    mutationFn: () => deleteProjectCascade(cascadeTarget!.Id, cascadeConfirmText),
    onSuccess: (res: any) => {
      const tableCount = Object.keys(res?.deleted || {}).length;
      toast.success(
        tableCount
          ? `Project and its transactions deleted (${tableCount} table${tableCount > 1 ? "s" : ""} affected).`
          : "Project deleted — it had no linked transactions.",
      );
      invalidateProjectCompanyQueries(qc);
      setCascadeTarget(null);
      setCascadeConfirmText("");
    },
    onError: (e: any) =>
      toast.error(
        friendlyErrorMessage(e, "Couldn't delete this project and its linked data."),
      ),
  });

  const resetForm = () => {
    setForm({ ...emptyProject });
    setImagePreview("");
    setEditId(null);
    setShowForm(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/"))
      return toast.warning("Please select an image file (PNG, JPG, etc.).");
    if (file.size > 5 * 1024 * 1024)
      return toast.error("That image is too large — please use a file under 5 MB.");
    const reader = new FileReader();
    reader.onload = () => {
      setImagePreview(reader.result as string);
      setForm((prev) => ({ ...prev, projectImage: file }));
    };
    reader.readAsDataURL(file);
  };

  const removeImage = () => {
    setImagePreview("");
    setForm((prev) => ({ ...prev, projectImage: null }));
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const filtered = projects.filter(
    (p: any) =>
      (p.Name ?? "").toLowerCase().includes(search.toLowerCase()) ||
      (p.Code ?? "").toLowerCase().includes(search.toLowerCase()),
  );

  const exportColumns: ExportColumn[] = useMemo(
    () => [
      { header: "Code", accessor: "Code" },
      { header: "Project Name", accessor: "Name" },
      { header: "Enterprise", accessor: "EnterpriseName" },
      { header: "Company", accessor: "CompanyName" },
      { header: "Type", accessor: "Type" },
      { header: "Status", accessor: "Status" },
      { header: "JV Enabled", accessor: (r: any) => (r.JvEnabled ? "Yes" : "No") },
      { header: "Active", accessor: (r: any) => (r.IsActive ? "Active" : "Inactive") },
    ],
    [],
  );

  const openNew = () => {
    setForm({ ...emptyProject });
    setImagePreview("");
    setEditId(null);
    setShowForm(true);
    setActiveTab("general");
  };

  const openEdit = (row: any) => {
    const f = rowToForm(row);
    setForm(f);
    setImagePreview(typeof f.projectImage === "string" ? f.projectImage : "");
    setEditId(row.Id);
    setShowForm(true);
    setActiveTab("general");
  };

  const openView = (row: any) => setViewTarget(rowToForm(row));

  const columns = useMemo(
    () =>
      buildProjectColumns(
        openView,
        openEdit,
        setDeleteConfirm,
        rights,
        isSuperAdmin,
        setCascadeTarget,
      ),
    [rights, isSuperAdmin],
  );

  // Reusable text input
  const fi = (
    label: string,
    key: keyof Project,
    type = "text",
    ph = "",
    readOnly = false,
    required = false,
  ) => (
    <div key={key}>
      <label className={`${LBL} block mb-1.5`}>
        {label}
        {required && <span className="text-destructive ml-0.5">*</span>}
      </label>
      {type === "date" ? (
        <div className="relative">
          <CalendarDays
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
          />
          <DateInput
            value={(form[key] as string) || ""}
            onChange={(e) =>
              !readOnly && setForm((p) => ({ ...p, [key]: e.target.value }))
            }
            readOnly={readOnly}
            className={`${INPUT} pl-8 ${readOnly ? "opacity-60 cursor-not-allowed border-dashed" : ""}`}
          />
        </div>
      ) : (
        <AutoInput
          type={type}
          value={(form[key] as string) || ""}
          onChange={(e) =>
            !readOnly && setForm((p) => ({ ...p, [key]: e.target.value }))
          }
          placeholder={ph || label}
          readOnly={readOnly}
          className={`${INPUT} ${readOnly ? "opacity-60 cursor-not-allowed border-dashed" : ""}`}
        />
      )}
    </div>
  );

  const se = (label: string, key: keyof Project, options: string[]) => (
    <div key={key}>
      <label className={`${LBL} block mb-1.5`}>
        {label}
      </label>
      <div className="relative">
        <select
          value={(form[key] as string) || ""}
          onChange={(e) => setForm((p) => ({ ...p, [key]: e.target.value }))}
          className={`${INPUT} pr-8 appearance-none`}
        >
          <option value="">— Select —</option>
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        <ChevronDown
          size={13}
          className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
        />
      </div>
    </div>
  );

  const TABS = ["general", "location", "compliance", "timeline"] as const;

  return (
    <>
      <Breadcrumbs items={["Admin", "Masters", "Project Master"]} />

      <SheetShell
        eyebrow="CivilierERP · Admin"
        title="Projects"
        subtitle="Every project, the company and enterprise it belongs to, where it is, and its timeline."
        action={
          !showForm &&
          workspaceTab === "projects" &&
          rights.canCreate && (
            <button onClick={openNew} className={`${KEY_INK} h-9 px-4 shrink-0`}>
              <Plus size={13} /> New project
            </button>
          )
        }
      >
        {!showForm && (
          <div className="inline-flex items-stretch bg-card" style={{ border: RULE }}>
            <button
              type="button"
              onClick={() => setWorkspaceTab("projects")}
              className={`inline-flex items-center gap-2 px-4 h-9 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${
                workspaceTab === "projects"
                  ? "bg-foreground text-card"
                  : "text-muted-foreground hover:text-foreground hover:bg-primary/5"
              }`}
              style={{ borderRight: RULE }}
            >
              Projects <span className="tabular-nums">({projects.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceTab("types")}
              className={`inline-flex items-center gap-2 px-4 h-9 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${
                workspaceTab === "types"
                  ? "bg-foreground text-card"
                  : "text-muted-foreground hover:text-foreground hover:bg-primary/5"
              }`}
            >
              Project Types <span className="tabular-nums">({projectTypeOptions.length})</span>
            </button>
          </div>
        )}

        {!showForm && workspaceTab === "types" && (
          <ProjectTypesTab
            canCreate={rights.canCreate || typeRights.canCreate}
            canEdit={rights.canEdit || typeRights.canEdit}
            canDelete={rights.canDelete || typeRights.canDelete}
          />
        )}

        {/* Table */}
        {!showForm && workspaceTab === "projects" && (
          <div className="bg-card" style={{ border: RULE }}>
            <div className="statrow four" style={{ padding: "16px 16px 18px" }}>
              {[
                { label: "Projects", value: projects.length, note: "on record" },
                { label: "Active", value: (projects as any[]).filter((r) => r.IsActive).length, note: "open for work" },
                { label: "Joint ventures", value: (projects as any[]).filter((r) => r.JvEnabled).length, note: "run with a partner" },
                { label: "Completed", value: (projects as any[]).filter((r) => r.Status === "Completed").length, note: "by status" },
              ].map((x) => (
                <div key={x.label}>
                  <p className="label">{x.label}</p>
                  <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9 }}>{isLoading ? "…" : x.value.toLocaleString("en-IN")}</p>
                  <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</p>
                </div>
              ))}
            </div>
          </div>
        )}
        {!showForm && workspaceTab === "projects" && (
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
                disabled={!rights.canExport || filtered.length === 0}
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
        )}

        {/* Form */}
        {showForm && (
          <div className="bg-card overflow-hidden" style={{ border: RULE }}>
            {/* Form header */}
            <div className="p-4 flex items-center justify-between" style={{ borderBottom: RULE }}>
              <div className="flex items-center gap-3">
                <ProjectAvatar
                  imageUrl={imagePreview || null}
                  name={form.name || "?"}
                  size="md"
                />
                <div>
                  <p className={LBL}>Project</p>
                  <h2 className="font-heading text-base font-bold tracking-tight text-foreground">
                    {editId != null ? `Edit ${form.name || "project"}` : "New project"}
                  </h2>
                </div>
              </div>
              <button
                onClick={resetForm}
                className={`${KEY_LINE} h-8 px-3`}
              >
                Cancel
              </button>
            </div>

            {/* Tabs */}
            <div className="flex gap-0 px-4 overflow-x-auto" style={{ borderBottom: RULE }}>
              {TABS.map((tab) => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`px-4 py-3 -mb-px border-b-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] whitespace-nowrap transition-colors ${
                    activeTab === tab
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {tab === "compliance" ? (
                    <span className="flex items-center gap-1">
                      <Shield size={11} /> Compliance
                    </span>
                  ) : tab === "location" ? (
                    <span className="flex items-center gap-1">
                      <MapPin size={11} /> Location
                    </span>
                  ) : (
                    tab
                  )}
                </button>
              ))}
            </div>

            <div className="p-6">
              {/* ── General ── */}
              {activeTab === "general" && (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                  {/* Image */}
                  <div className="col-span-full">
                    <label className={`${LBL} block mb-2`}>
                      Project Image
                    </label>
                    <div className="flex items-center gap-4">
                      {imagePreview ? (
                        <div className="relative group">
                          <img
                            src={imagePreview}
                            alt="Preview"
                            className="w-16 h-16 object-contain border border-foreground/40 bg-card"
                          />
                          <button
                            onClick={removeImage}
                            aria-label="Remove image" className="absolute -top-2 -right-2 w-5 h-5 bg-destructive text-destructive-foreground flex items-center justify-center opacity-0 group-hover:opacity-100"
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ) : (
                        <div className="w-16 h-16 border border-dashed border-foreground/50 flex items-center justify-center">
                          <FolderKanban
                            size={20}
                            className="text-muted-foreground/40"
                          />
                        </div>
                      )}
                      <div>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/*"
                          onChange={handleImageChange}
                          className="hidden"
                          id="project-image-input"
                        />
                        <label
                          htmlFor="project-image-input"
                          className={`${KEY_LINE} h-8 px-3 cursor-pointer`}
                        >
                          <Upload size={13} />
                          {imagePreview ? "Change Image" : "Upload Image"}
                        </label>
                        <p className="text-xs text-muted-foreground mt-1">
                          PNG, JPG • Max 5 MB
                        </p>
                      </div>
                    </div>
                  </div>

                  {fi("Project Code", "code", "text", "e.g. PRJ-001", false, true)}
                  {fi("Project Name", "name", "text", "", false, true)}
                  {fi("Short Name", "shortName")}
                  {se("Type", "type", projectTypes)}

                  {/* Project Type — what the project SELLS, which is a different
                      question from "Type" above (Construction / Renovation …).
                      It decides whether units stack on floors or sit on a site
                      map, whether land is sold (outside GST) or construction is
                      (taxable), and whether several units can go on one booking.
                      Leaving it unset keeps the existing high-rise behaviour. */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className={LBL}>
                        Project Type
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setShowForm(false);
                          setWorkspaceTab("types");
                        }}
                        className="text-[11px] font-medium text-muted-foreground hover:text-foreground underline underline-offset-2"
                      >
                        Manage Types →
                      </button>
                    </div>
                    <div className="relative">
                      <select
                        value={form.projectTypeId}
                        onChange={(e) => {
                          const sel = projectTypeOptions.find(
                            (t) => String(t.Id) === e.target.value,
                          );
                          setForm((p) => ({
                            ...p,
                            projectTypeId: e.target.value,
                            projectTypeName: sel?.Name ?? "",
                            projectTypeCode: sel?.Code ?? "",
                          }));
                        }}
                        className={`${INPUT} pr-8 appearance-none`}
                      >
                        <option value="">
                          {projectTypeOptions[0] ? `— Default: ${projectTypeOptions[0].Name} —` : "— Default type —"}
                        </option>
                        {projectTypeOptions.map((t) => (
                          <option key={t.Id} value={String(t.Id)}>
                            {t.Name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        size={13}
                        className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                      />
                    </div>
                    {/* Describe the choice from the master's own flags rather
                        than a hardcoded lookup, so a type added later explains
                        itself without a code change. */}
                    {selectedProjectType && (
                      <p className="mt-1 text-[0.6875rem] text-muted-foreground">
                        {[
                          selectedProjectType.HasFloors ? "Floors" : "Site layout (no floors)",
                          selectedProjectType.SellsLand ? "sells land (outside GST)" : null,
                          selectedProjectType.SellsConstruction ? "sells construction (taxable)" : null,
                          selectedProjectType.AllowsMultiUnitSale ? "several units per booking" : null,
                          selectedProjectType.SellsResidential ? "residential" : null,
                          selectedProjectType.SellsCommercial ? "commercial" : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    )}
                    {typeImpact && typeImpact.total > 0 && (
                      <p className="mt-1 text-[0.6875rem] text-foreground font-medium">
                        ⚠ With this type, {typeImpact.total} unsold unit(s) could not be booked:{" "}
                        {typeImpact.blocked.map((b) => `${b.units} ${b.reason}`).join(", ")}.
                        Pick a type that sells them, or fix the units' kind.
                      </p>
                    )}
                  </div>
                  {se("Currency", "currency", currencies)}

                  {/* Enterprise Dropdown */}
                  <div>
                    <label className={`${LBL} block mb-1.5`}>
                      Enterprise
                    </label>
                    <div className="relative">
                      <select
                        value={form.enterpriseId}
                        onChange={(e) => {
                          const selected = enterprises.find(
                            (en: any) =>
                              String(en.id ?? en.Id) === e.target.value,
                          );
                          setForm((p) => ({
                            ...p,
                            enterpriseId: e.target.value,
                            enterpriseName: selected
                              ? (selected.name ?? selected.Name ?? "")
                              : "",
                            // Clear company when enterprise changes
                            companyId: "",
                            companyName: "",
                            gst: "",
                            gstDate: "",
                            pan: "",
                            tan: "",
                            tradeLicenseNo: "",
                          }));
                        }}
                        className={`${INPUT} pr-8 appearance-none`}
                      >
                        <option value="">— Select Enterprise —</option>
                        {enterprises.map((e: any) => {
                          const name = e.name ?? e.Name ?? "";
                          const id = String(e.id ?? e.Id);
                          return (
                            <option key={id} value={id}>
                              {name}
                            </option>
                          );
                        })}
                      </select>
                      <ChevronDown
                        size={13}
                        className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                      />
                    </div>
                  </div>

                  {/* Company Dropdown — filtered by selected enterprise */}
                  <div>
                    <label className={`${LBL} block mb-1.5`}>
                      Company
                    </label>
                    <div className="relative">
                      <select
                        value={form.companyId}
                        onChange={(e) => {
                          const selected = filteredCompanies.find(
                            (c: any) => String(c.Id ?? c.id) === e.target.value,
                          );
                          handleCompanyChange(
                            e.target.value,
                            selected
                              ? (selected.Name ?? selected.name ?? "")
                              : "",
                          );
                        }}
                        disabled={!form.enterpriseId}
                        className={`${INPUT} pr-8 appearance-none`}
                      >
                        <option value="">
                          {form.enterpriseId
                            ? "— Select Company —"
                            : "— Select Enterprise first —"}
                        </option>
                        {filteredCompanies.map((c: any) => {
                          const name = c.Name ?? c.name ?? "";
                          const id = String(c.Id ?? c.id ?? "");
                          return (
                            <option key={id} value={id}>
                              {name}
                            </option>
                          );
                        })}
                      </select>
                      <ChevronDown
                        size={13}
                        className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                      />
                    </div>
                    {complianceLoading && (
                      <p className="text-[0.625rem] text-muted-foreground mt-1 flex items-center gap-1">
                        <Loader2 size={10} className="animate-spin" />
                        Fetching compliance data…
                      </p>
                    )}
                    {form.companyId && !complianceLoading && form.gst && (
                      <p className="text-[0.625rem] text-foreground mt-1">
                        ✓ Compliance data loaded from Company Master
                      </p>
                    )}
                  </div>

                  {/* Active toggle */}
                  <div className="flex items-center gap-3 pt-5 col-span-full">
                    <button
                      onClick={() =>
                        setForm((p) => ({ ...p, isActive: !p.isActive }))
                      }
                      className="flex items-center gap-2 text-sm"
                    >
                      {form.isActive ? (
                        <ToggleRight size={24} className="text-foreground" />
                      ) : (
                        <ToggleLeft
                          size={24}
                          className="text-muted-foreground"
                        />
                      )}
                      <span
                        className={
                          form.isActive
                            ? "text-foreground font-medium"
                            : "text-muted-foreground"
                        }
                      >
                        {form.isActive ? "Active" : "Inactive"}
                      </span>
                    </button>
                  </div>

                  {/* Joint Venture toggle */}
                  <div className="col-span-full border border-foreground/30 p-4 space-y-3">
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() =>
                          setForm((p) => ({
                            ...p,
                            jvEnabled: !p.jvEnabled,
                            jvCompanyName: !p.jvEnabled ? p.jvCompanyName : "",
                          }))
                        }
                        className="flex items-center gap-2 text-sm"
                      >
                        {form.jvEnabled ? (
                          <ToggleRight size={24} className="text-foreground" />
                        ) : (
                          <ToggleLeft
                            size={24}
                            className="text-muted-foreground"
                          />
                        )}
                        <span
                          className={
                            form.jvEnabled
                              ? "text-foreground font-medium"
                              : "text-muted-foreground"
                          }
                        >
                          Joint Venture (JV)
                        </span>
                      </button>
                      {form.jvEnabled && (
                        <span className={TAG}>Enabled</span>
                      )}
                    </div>

                    {form.jvEnabled && (
                      <div>
                        <label className={`${LBL} block mb-1.5`}>
                          JV Partner / Company Name
                        </label>
                        <input
                          type="text"
                          value={form.jvCompanyName}
                          onChange={(e) =>
                            setForm((p) => ({
                              ...p,
                              jvCompanyName: e.target.value,
                            }))
                          }
                          placeholder="Enter JV partner or company name"
                          className={INPUT}
                        />
                      </div>
                    )}
                  </div>

                  {/* Multi-Company tagging toggle */}
                  <div className="col-span-full border border-foreground/30 p-4 space-y-3">
                    <button
                      onClick={() =>
                        setForm((p) => ({
                          ...p,
                          multiCompanyEnabled: !p.multiCompanyEnabled,
                          multiCompanyIds: !p.multiCompanyEnabled
                            ? p.multiCompanyIds
                            : [],
                        }))
                      }
                      className="flex items-center gap-2 text-sm"
                    >
                      {form.multiCompanyEnabled ? (
                        <ToggleRight size={24} className="text-foreground" />
                      ) : (
                        <ToggleLeft size={24} className="text-muted-foreground" />
                      )}
                      <span
                        className={
                          form.multiCompanyEnabled
                            ? "text-foreground font-medium"
                            : "text-muted-foreground"
                        }
                      >
                        Tag Additional Companies
                      </span>
                    </button>

                    {form.multiCompanyEnabled && (
                      <div>
                        <label className={`${LBL} block mb-2`}>
                          Companies (besides the primary Company above)
                        </label>
                        <CompanyTagPicker
                          companies={companies}
                          excludeId={form.companyId}
                          selectedIds={form.multiCompanyIds}
                          onChange={(ids) =>
                            setForm((p) => ({ ...p, multiCompanyIds: ids }))
                          }
                        />
                      </div>
                    )}
                  </div>

                  <div className="col-span-full">
                    {fi("Description", "description")}
                  </div>
                  <div className="col-span-full">
                    {fi("Remarks", "remarks")}
                  </div>
                </div>
              )}

              {/* ── Location & Address ── */}
              {activeTab === "location" && (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                  <div className="col-span-full">
                    <p className="text-xs text-muted-foreground mb-3">
                      Enter the project's structured address and optional GPS
                      coordinates.
                    </p>
                  </div>
                  <div className="col-span-full md:col-span-2">
                    {fi(
                      "Address Line 1",
                      "addressLine1",
                      "text",
                      "Street / Building / Plot",
                    )}
                  </div>
                  <div className="col-span-full md:col-span-2">
                    {fi(
                      "Address Line 2",
                      "addressLine2",
                      "text",
                      "Area / Locality",
                    )}
                  </div>
                  <div className="col-span-full md:col-span-2">
                    {fi(
                      "City/District",
                      "addressLine3",
                      "text",
                      "City / District",
                    )}
                  </div>
                  {fi("ZIP Code", "zipCode", "text", "e.g. 400001")}
                  {fi("Latitude", "latitude", "text", "e.g. 19.0760")}
                  {fi("Longitude", "longitude", "text", "e.g. 72.8777")}
                </div>
              )}

              {/* ── Compliance ── */}
              {activeTab === "compliance" && (
                <div className="space-y-4">
                  <div className="flex items-start gap-3 p-3 border border-dashed border-foreground/50">
                    <Shield
                      size={15}
                      className="text-foreground mt-0.5 shrink-0"
                    />
                    <p className="text-xs text-muted-foreground">
                      These fields are automatically fetched from the linked{" "}
                      <strong>Company Master</strong> when you select a company
                      on the General tab. They are <em>read-only</em> here —
                      update them in Company Master to reflect changes.
                    </p>
                  </div>

                  {!form.companyId ? (
                    <div className="py-10 text-center text-sm text-muted-foreground">
                      Select a Company on the <strong>General</strong> tab to
                      auto-populate compliance data.
                    </div>
                  ) : complianceLoading ? (
                    <div className="py-10 flex justify-center">
                      <Loader2
                        size={20}
                        className="animate-spin text-muted-foreground"
                      />
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                      {fi("GSTIN (GST Identification Number)", "gst", "text", "", true)}
                      {fi("GST Registration Date", "gstDate", "date", "", true)}
                      {fi("PAN (Permanent Account Number)", "pan", "text", "", true)}
                      {fi("TAN (Tax Deduction and Collection Account Number)", "tan", "text", "", true)}
                      {fi(
                        "Trade License Number",
                        "tradeLicenseNo",
                        "text",
                        "",
                        true,
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* ── Timeline ── */}
              {activeTab === "timeline" && (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                  {fi("Start Date", "startDate", "date")}
                  {fi("End Date", "endDate", "date")}
                  {se("Status", "status", statuses)}
                  {se("Priority", "priority", priorities)}
                  {fi("Team Size", "teamSize", "number")}
                </div>
              )}
            </div>

            {/* Save / Cancel */}
            <div className="px-4 py-3 flex justify-end gap-2" style={{ borderTop: RULE }}>
              <button
                onClick={resetForm}
                className={`${KEY_LINE} h-9 px-4`}
              >
                Cancel
              </button>
              <button
                onClick={() => saveMutation.mutate()}
                disabled={!form.code || !form.name || saveMutation.isPending}
                className={`${KEY_INK} h-9 px-5`}
              >
                {saveMutation.isPending && (
                  <Loader2 size={13} className="animate-spin" />
                )}
                {editId != null ? "Update Project" : "Create Project"}
              </button>
            </div>
          </div>
        )}

        {/* View Modal */}
        {viewTarget && (
          <ProjectViewModal
            project={viewTarget}
            onClose={() => setViewTarget(null)}
          />
        )}

        {/* Delete Confirmation */}
        {deleteConfirm !== null && createPortal(
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm">
            <div className="sheet-frame bg-card p-6 w-80" style={DIALOG_STYLE}>
              <div className="pb-3 mb-4" style={{ borderBottom: RULE }}>
                <div>
                  <p className={LBL}>Project</p>
                  <p className="font-heading text-lg font-bold tracking-tight text-foreground mt-1">
                    Delete project
                  </p>
                  <p className="text-xs text-muted-foreground">
                    This action cannot be undone.
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setDeleteConfirm(null)}
                  className={`${KEY_LINE} flex-1 h-9`}
                >
                  Cancel
                </button>
                <button
                  onClick={() => deleteMutation.mutate(deleteConfirm)}
                  className={`${KEY} flex-1 h-9 bg-destructive text-destructive-foreground border border-destructive`}
                >
                  Delete
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

        {/* Super Admin: Delete Project + ALL Transactions */}
        {cascadeTarget !== null && createPortal(
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm">
            <div className="sheet-frame bg-card p-6 w-[26rem]" style={{ ...DIALOG_STYLE, border: "1px solid hsl(var(--destructive))" }}>
              <div className="pb-3 mb-4" style={{ borderBottom: "1px solid hsl(var(--destructive))" }}>
                <div>
                  <p className={`${LBL} !text-destructive flex items-center gap-1.5`}><ShieldAlert size={11} /> Super admin</p>
                  <p className="font-heading text-base font-bold tracking-tight text-foreground mt-1">
                    Delete "{cascadeTarget.Name}" and ALL its transactions?
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Every purchase order, GRN, invoice, payment, journal
                    voucher, stock ledger entry, follow-up record and more
                    under this project will be permanently deleted. This
                    cannot be undone.
                  </p>
                </div>
              </div>
              <label className={`${LBL} block mb-1.5`}>
                Type the project name to confirm: <span className="font-heading normal-case tracking-normal text-foreground">{cascadeTarget.Name}</span>
              </label>
              <input
                autoFocus
                value={cascadeConfirmText}
                onChange={(e) => setCascadeConfirmText(e.target.value)}
                placeholder="Type project name exactly"
                className={`${INPUT} mb-4 focus:!border-destructive`}
              />
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setCascadeTarget(null);
                    setCascadeConfirmText("");
                  }}
                  className={`${KEY_LINE} flex-1 h-9`}
                >
                  Cancel
                </button>
                <button
                  disabled={
                    cascadeConfirmText.trim() !== cascadeTarget.Name ||
                    cascadeDeleteMutation.isPending
                  }
                  onClick={() => cascadeDeleteMutation.mutate()}
                  className={`${KEY} flex-1 h-9 bg-destructive text-destructive-foreground border border-destructive`}
                >
                  {cascadeDeleteMutation.isPending ? "Deleting…" : "Delete everything"}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      </SheetShell>
    </>
  );
}
