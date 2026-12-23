// src/pages/admin/masters/ProjectMaster.tsx
// The page keeps the state, lookups and saves; the pieces it draws live in ./projectMaster/
// (shared types, constants and helpers at the top, the tabs, list and dialogs in components/).
import { useMemo, useState, useRef, type ChangeEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { invalidateProjectCompanyQueries } from "@/lib/invalidateProjectQueries";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell } from "@/components/sheet/Sheet";
import { Plus, Loader2, MapPin, Shield } from "lucide-react";
import { toast } from "sonner";
import type { ExportColumn } from "@/lib/export";
import { getProjects, createProject, updateProject, deleteProject, deleteProjectCascade } from "@/api/projectMasterApi";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { useLookup } from "@/hooks/useLookup";
import { usePageRights } from "@/hooks/usePageRights";
import { useAuth } from "@/contexts/AuthContext";
import { friendlyErrorMessage } from "@/lib/friendlyError";
import { isSuperAdminRole } from "@/contexts/auth.utils";
import type { ProjectTypeOption, Project } from "./projectMaster/types";
import { LBL, RULE, KEY_INK, KEY_LINE, emptyProject } from "./projectMaster/constants";
import { rowToForm } from "./projectMaster/formHelpers";
import { ProjectAvatar } from "./projectMaster/components/ProjectAvatar";
import { ProjectViewModal } from "./projectMaster/components/ProjectViewModal";
import { buildProjectColumns } from "./projectMaster/columns";
import { makeProjectFields } from "./projectMaster/components/ProjectFields";
import { GeneralTab } from "./projectMaster/components/GeneralTab";
import { LocationTab } from "./projectMaster/components/LocationTab";
import { ComplianceTab } from "./projectMaster/components/ComplianceTab";
import { ProjectTypesTab } from "./projectMaster/components/ProjectTypesTab";
import { ProjectFigures } from "./projectMaster/components/ProjectFigures";
import { ProjectList } from "./projectMaster/components/ProjectList";
import { DeleteProjectDialog } from "./projectMaster/components/DeleteProjectDialog";
import { CascadeDeleteDialog } from "./projectMaster/components/CascadeDeleteDialog";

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

  const handleImageChange = (e: ChangeEvent<HTMLInputElement>) => {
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

  // fi / se build the form's inputs (components/ProjectFields.tsx).
  const fields = makeProjectFields(form, setForm);
  const { fi, se } = fields;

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
          <ProjectFigures projects={projects as any[]} isLoading={isLoading} />
        )}
        {!showForm && workspaceTab === "projects" && (
          <ProjectList
            filtered={filtered}
            search={search}
            setSearch={setSearch}
            exportColumns={exportColumns}
            canExport={rights.canExport}
            isLoading={isLoading}
            columns={columns}
          />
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
                <GeneralTab
                  form={form}
                  setForm={setForm}
                  fields={fields}
                  imagePreview={imagePreview}
                  fileInputRef={fileInputRef}
                  handleImageChange={handleImageChange}
                  removeImage={removeImage}
                  enterprises={enterprises as any[]}
                  companies={companies as any[]}
                  filteredCompanies={filteredCompanies}
                  handleCompanyChange={handleCompanyChange}
                  projectTypes={projectTypes}
                  projectTypeOptions={projectTypeOptions}
                  selectedProjectType={selectedProjectType}
                  typeImpact={typeImpact}
                  complianceLoading={complianceLoading}
                  currencies={currencies}
                  onManageTypes={() => {
                    setShowForm(false);
                    setWorkspaceTab("types");
                  }}
                />
              )}

              {/* ── Location & Address ── */}
              {activeTab === "location" && <LocationTab fields={fields} />}

              {/* ── Compliance ── */}
              {activeTab === "compliance" && (
                <ComplianceTab form={form} fields={fields} complianceLoading={complianceLoading} />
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
        {deleteConfirm !== null && (
          <DeleteProjectDialog
            onCancel={() => setDeleteConfirm(null)}
            onConfirm={() => deleteMutation.mutate(deleteConfirm)}
          />
        )}

        {/* Super Admin: Delete Project + ALL Transactions */}
        {cascadeTarget !== null && (
          <CascadeDeleteDialog
            name={cascadeTarget.Name}
            confirmText={cascadeConfirmText}
            setConfirmText={setCascadeConfirmText}
            pending={cascadeDeleteMutation.isPending}
            onCancel={() => {
              setCascadeTarget(null);
              setCascadeConfirmText("");
            }}
            onConfirm={() => cascadeDeleteMutation.mutate()}
          />
        )}

      </SheetShell>
    </>
  );
}
