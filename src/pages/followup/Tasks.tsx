// Follow-Up › Tasks: one list of the one-off tasks and the ones that repeat (Task Master, with recurring tasks in the
// same list and a Repeats choice on its form). Someone with the Recurring Tasks right but not Task Master's gets the
// recurring tasks' own page. /followup/recurring-tasks redirects here.
import { usePageRights } from "@/hooks/usePageRights";
import TaskMaster from "@/pages/admin/masters/TaskMaster";
import RecurringTasks from "./RecurringTasks";

export default function Tasks() {
  const oneOff = usePageRights("task-master");
  const recurring = usePageRights("followup-recurring-tasks");
  if (oneOff.canView) return <TaskMaster />;
  return recurring.canView ? <RecurringTasks /> : null;
}
