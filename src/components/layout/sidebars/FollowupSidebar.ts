import { Category2, TickCircle, CloseCircle, TaskSquare, Award } from "iconsax-react";
import { NavItem } from "./SidebarPrimitives";

export const followupNavItems: NavItem[] = [
  // ── Dashboard (the task board and the task performance figures, one page) ──
  { label: "Dashboard", icon: Category2, path: "/followup", pageKey: "followup-dashboard", isDashboard: true },

  // ── Operational Workflow ───────────────────────────────────────────────────
  { label: "Task Master", icon: TaskSquare, path: "/followup/setup/task-master", pageKey: "task-master" },
  {
    label: "Appraisal",
    icon: Award,
    children: [
      { label: "Recurring Tasks", path: "/followup/recurring-tasks", pageKey: "followup-recurring-tasks" },
      // Everyone's own updates for the recurring tasks given to them: no page right needed.
      { label: "My Updates", path: "/followup/my-updates" },
      { label: "Performance Report", path: "/followup/recurring-report", pageKey: "followup-recurring-report" },
      // Task Master and recurring-task hand-overs.
      { label: "Task Transfer", path: "/followup/task-transfer", pageKey: "followup-task-transfer" },
    ],
  },
  { label: "Close Task", icon: TickCircle, path: "/followup/close-tasks", pageKey: "followup-close-tasks" },
  { label: "Cancelled Tasks", icon: CloseCircle, path: "/followup/cancelled-tasks", pageKey: "followup-cancelled-tasks" },

  // Reports (Task/Tag Performance, Entry Type & Doc) live in the Reports launcher.
];
