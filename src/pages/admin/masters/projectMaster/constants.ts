import type { Project } from "./types";

export const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
export const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
export const RULE = "1px solid hsl(var(--foreground))";
export const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
export const KEY_INK = `${KEY} bg-foreground text-card border border-foreground`;
export const KEY_LINE = `${KEY} border border-foreground text-foreground hover:bg-primary/10`;
export const ACT = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors";
export const ACT_DEL = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-destructive hover:border-destructive transition-colors";
export const TAG = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-foreground border border-foreground/40 px-1.5 py-0.5 whitespace-nowrap";
export const INPUT = "w-full px-3 py-2 text-sm border border-foreground/40 focus:border-foreground bg-card text-foreground focus:outline-none placeholder:text-muted-foreground/60 disabled:opacity-50 disabled:cursor-not-allowed";
export const DIALOG_STYLE = { margin: 0, border: RULE, boxShadow: "8px 8px 0 hsl(var(--foreground) / 0.12)" };

export const emptyProject: Project = {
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
