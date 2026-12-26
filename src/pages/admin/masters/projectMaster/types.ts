

/** A row of dbo.ProjectTypeMaster (migration 502). The flags are what code
 *  should branch on — never Code or Name. */
export interface ProjectTypeOption {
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

export interface Project {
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
