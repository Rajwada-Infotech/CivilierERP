import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

const BASE = "/api/tenants";

export const getTenants = async () => {
  const res = await fetchWithAuth(BASE);
  if (!res.ok) throw await failure(res, "Couldn't load the tenants.");
  return res.json().catch(() => ({}));
};

export const getTenant = async (id: string) => {
  const res = await fetchWithAuth(`${BASE}/${id}`);
  if (!res.ok) throw await failure(res, "Tenant not found");
  return res.json().catch(() => ({}));
};

export const createTenant = async (data: {
  tenant_id: string;
  name: string;
  domain?: string;
  admin_email?: string;
  plan?: string;
  max_users?: number;
  db_name?: string;
  server?: string;
}) => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw await failure(res, "Couldn't create the tenant.");
  return res.json().catch(() => ({}));
};

export const updateTenant = async (id: string, data: Partial<{
  tenant_id: string;
  name: string;
  domain: string;
  admin_email: string;
  plan: string;
  max_users: number;
  db_name: string;
  server: string;
  status: string;
}>) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw await failure(res, "Couldn't update the tenant.");
  return res.json().catch(() => ({}));
};

export const patchTenantStatus = async (id: string, status: "active" | "suspended") => {
  const res = await fetchWithAuth(`${BASE}/${id}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  if (!res.ok) throw await failure(res, "Couldn't update the tenant status.");
  return res.json().catch(() => ({}));
};

export const deleteTenant = async (id: string) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  if (!res.ok) throw await failure(res, "Couldn't delete the tenant.");
  return res.json().catch(() => ({}));
};
