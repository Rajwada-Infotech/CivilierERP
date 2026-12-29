import { ArrowSwapHorizontal, Activity, Call, CalendarTick, Category2, Chart2, Element3, Gallery, Hierarchy, Layer, Location, Profile2User, TaskSquare, VolumeHigh } from "iconsax-react";
import { NavItem } from "./SidebarPrimitives";

// Every page is listed openly under what it is for: the day's work first, then the leads, then the advertising that
// brings them. Setup pages (Social Media, Distribution Rules, Teams, Channel Partners) are in the Setup dropdown
// (setupMenus.ts → salesAutomationSetupItems).
export const salesAutomationNavItems: NavItem[] = [
  { heading: "Overview", label: "Dashboard", icon: Category2, path: "/sales-automation", pageKey: "sa-leads", isDashboard: true },
  { heading: "Overview", label: "Reports", icon: Chart2, path: "/sales-automation/reports", pageKey: "sa-reports" },

  // What this person has to do today; a salesperson's module opens on My Day (SaDashboard.tsx).
  { heading: "Daily Work", label: "My Day", icon: CalendarTick, path: "/sales-automation/my-day", pageKey: "sa-leads" },
  { heading: "Daily Work", label: "Calls", icon: Call, path: "/sales-automation/calls", pageKey: "sa-inquiry", pageKeys: ["sa-inquiry", "sa-followups"] },
  { heading: "Daily Work", label: "Site Visits", icon: Location, path: "/sales-automation/site-visits", pageKey: "sa-site-visits" },
  { heading: "Daily Work", label: "Tasks", icon: TaskSquare, path: "/sales-automation/lead-tasks", pageKey: "sa-lead-tasks" },
  { heading: "Daily Work", label: "Activities", icon: Activity, path: "/sales-automation/lead-activities", pageKey: "sa-lead-activities" },

  { heading: "Leads", label: "All Leads", icon: Profile2User, path: "/sales-automation/leads", pageKey: "sa-leads" },
  { heading: "Leads", label: "Stage Board", icon: Element3, path: "/sales-automation/pipeline", pageKey: "sa-leads" },
  { heading: "Leads", label: "Distribution", icon: Hierarchy, path: "/sales-automation/distribution", pageKey: "sa-lead-distribution" },
  { heading: "Leads", label: "Transfers", icon: ArrowSwapHorizontal, path: "/sales-automation/lead-transfers", pageKey: "sa-lead-transfers" },

  { heading: "Marketing", label: "Campaigns", icon: VolumeHigh, path: "/sales-automation/campaigns", pageKey: "sa-campaigns" },
  { heading: "Marketing", label: "Ad Sets", icon: Layer, path: "/sales-automation/ad-sets", pageKey: "sa-ads" },
  { heading: "Marketing", label: "Ads", icon: Gallery, path: "/sales-automation/ads", pageKey: "sa-ads" },
];

// Which waiting count (GET /api/sa/dashboard/attention) each page shows, and what it counts.
const WAITING: Record<string, [key: string, note: string]> = {
  "/sales-automation/calls": ["followupsOverdue", "overdue"],
  "/sales-automation/site-visits": ["visitsToday", "today"],
  "/sales-automation/lead-tasks": ["tasksOverdue", "overdue"],
  "/sales-automation/distribution": ["toDistribute", "to distribute"],
  "/sales-automation/lead-transfers": ["transfersPending", "awaiting approval"],
};

export const withWaitingBadges = (items: NavItem[], waiting?: Record<string, number | null> | null): NavItem[] =>
  items.map((it) => {
    const [key, note] = WAITING[it.path ?? ""] ?? [];
    return key && waiting?.[key] ? { ...it, badge: Number(waiting[key]), badgeNote: note } : it;
  });
