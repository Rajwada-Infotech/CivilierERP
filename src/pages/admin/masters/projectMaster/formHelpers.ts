import type { Project } from "./types";

/** A row from GET /api/project-master as the form's state. */
export function rowToForm(row: any): Project {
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
