// Direct port of src/hooks/usePageRights.ts (web) — identical contract, so
// a screen gated by pageKey behaves the same on mobile and web.
import { useAuth } from "@/auth/AuthContext";
import { PRIVILEGED_ROLES } from "@/auth/permissions";

export function usePageRights(pageKey: string) {
  const { canDoAction, currentUser } = useAuth();

  const privileged = PRIVILEGED_ROLES.includes((currentUser?.role ?? "user") as never);

  const check = (action: string): boolean => {
    if (privileged) return true;
    return canDoAction(pageKey, action as never);
  };

  const canEdit = check("edit");
  // Only the super admin has this without it being given (Admin > Post-approval rights); admins and DBAs do not.
  const canPostApprove =
    currentUser?.role === "super_admin" ||
    (currentUser?.pagePermissions ?? []).some((p) => p.page === pageKey && p.actions.includes("post-approval" as never));

  return {
    canView: check("view"),
    canCreate: check("create"),
    canEdit,
    /** May edit a record of this page after it has been approved. */
    canPostApprove,
    canEditStatus: (status: string | null | undefined) => canEdit && (status !== "Approved" || canPostApprove),
    canDelete: check("delete"),
    canPrint: check("print"),
    canExport: check("export"),
    hasAnyAccess:
      privileged ||
      (currentUser?.pagePermissions ?? []).some(
        (p) => p.page === pageKey && p.actions.length > 0,
      ),
  };
}
