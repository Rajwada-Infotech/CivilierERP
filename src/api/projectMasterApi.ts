import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

const BASE = "/api/project-master";

export interface ProjectMasterPayload {
  company_id: number;
  project_name: string;
  project_initial: string;
  project_code?: string;
  financial_year?: string;
  status?: string;
}

export const getProjects = async () => {
  const res = await fetchWithAuth(BASE);
  if (!res.ok) throw await failure(res, "Couldn't load the projects.");
  return res.json().catch(() => ({}));
};

export const createProject = async (data: Partial<ProjectMasterPayload>) => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Couldn't create the project.");
  }
  return res.json().catch(() => ({}));
};

export const updateProject = async (
  id: number,
  data: Partial<ProjectMasterPayload>,
) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Couldn't update the project.");
  }
  return res.json().catch(() => ({}));
};

export const deleteProject = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.reason || err.error || "Couldn't delete the project.");
  }
  return res.json().catch(() => ({}));
};

// Super-admin-only: deletes the project and every transactional record
// under it (see backend/services/projectCascadeDelete.js for exact scope).
// Irreversible — the caller must re-type the exact project name.
export const deleteProjectCascade = async (id: number, confirmName: string) => {
  const res = await fetchWithAuth(`${BASE}/${id}/cascade`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmName }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Couldn't delete the project and its transactions.");
  }
  return res.json().catch(() => ({}));
};
