import { FolderKanban, Loader2, ToggleLeft, ToggleRight, Upload, X, ChevronDown } from "lucide-react";
import type { ChangeEvent, Dispatch, SetStateAction, RefObject } from "react";
import type { ProjectTypeOption, Project } from "../types";
import { LBL, KEY_LINE, TAG, INPUT } from "../constants";
import { CompanyTagPicker } from "./CompanyTagPicker";
import type { ProjectFields } from "./ProjectFields";

interface GeneralTabProps {
  form: Project;
  setForm: Dispatch<SetStateAction<Project>>;
  fields: ProjectFields;
  imagePreview: string;
  fileInputRef: RefObject<HTMLInputElement | null>;
  handleImageChange: (e: ChangeEvent<HTMLInputElement>) => void;
  removeImage: () => void;
  enterprises: any[];
  companies: any[];
  filteredCompanies: any[];
  handleCompanyChange: (companyId: string, companyName: string) => void;
  projectTypes: string[];
  projectTypeOptions: ProjectTypeOption[];
  selectedProjectType: ProjectTypeOption | undefined;
  typeImpact: { blocked: { reason: string; units: number }[]; total: number } | undefined;
  complianceLoading: boolean;
  currencies: string[];
  /** Leaves the form for the Project Types tab. */
  onManageTypes: () => void;
}

/** Form, General tab: image, names, project type, enterprise / company, JV and tagged companies. */
export function GeneralTab({ form, setForm, fields, imagePreview, fileInputRef, handleImageChange, removeImage, enterprises, companies, filteredCompanies, handleCompanyChange, projectTypes, projectTypeOptions, selectedProjectType, typeImpact, complianceLoading, currencies, onManageTypes }: GeneralTabProps) {
  const { fi, se } = fields;
  return (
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
            onClick={onManageTypes}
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
  );
}
