import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

export interface DepartmentOption {
  Id: number;
  DepartmentName: string;
  IsActive: boolean;
}

export const getDepartmentOptions = async (): Promise<DepartmentOption[]> => {
  const res = await fetchWithAuth("/api/department-master");
  if (!res.ok) throw await failure(res, "Couldn't load the departments.");
  return res.json().catch((): never[] => []);
};
