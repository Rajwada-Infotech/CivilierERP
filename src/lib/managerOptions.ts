type Option = { value: string; label: string };

/**
 * Choices for an employee's "Reporting To": every active employee except the employee being edited. A saved manager who
 * is no longer active stays in the list, so the form shows who it is instead of an empty box.
 */
export function managerOptions(active: { id: number; label: string; code: string | null }[], editing?: Record<string, unknown>): Option[] {
  const self = editing ? String(editing._id) : "";
  const out = active.filter((e) => String(e.id) !== self).map((e) => ({ value: String(e.id), label: e.code ? `${e.label} (${e.code})` : e.label }));
  const saved = String(editing?.reportingManagerId || "");
  if (saved && !out.some((o) => o.value === saved)) out.unshift({ value: saved, label: String(editing?.reportingManagerName || "Current manager") });
  return out;
}
