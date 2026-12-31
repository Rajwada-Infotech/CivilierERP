import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { getNoPunchDays } from "@/api/employeeAttendanceApi";
import { clearBackMemory } from "@/hooks/useBackMemory";
import { NotMarkedDays } from "./NotMarkedDays";

const row = (date: string, employeeId: number, employeeName: string, o = {}) => ({ date, employeeId, employeeName, employeeCode: `E${employeeId}`, companyName: "Co", department: "Site", state: "Absent", note: "No punch", marked: null, needsAction: false, ...o });
vi.mock("@/api/employeeAttendanceApi", async (real) => ({ ...(await real<object>()), getNoPunchDays: vi.fn(async () => [
  row("2026-12-29", 1, "Asha", { needsAction: true }), row("2026-12-28", 1, "Asha", { marked: "Absent", note: "Marked by HR" }), row("2026-12-28", 2, "Bimal", { state: "Leave", note: "Sick leave" }), row("2026-12-27", 2, "Bimal", { state: "Week off", note: null })]) }));

const onAdd = vi.fn();
const ui = (o = {}) => <QueryClientProvider client={client}><MemoryRouter><NotMarkedDays from="2026-12-01" to="2026-12-29" search="" canEdit onAdd={onAdd} {...o} /></MemoryRouter></QueryClientProvider>;
let client = new QueryClient();
beforeEach(clearBackMemory);

it("opens on what needs action; HR's status shows in the other groups; Add uses that row's day", async () => {
  client = new QueryClient();
  render(ui());
  await screen.findByText("Asha");
  expect(screen.queryByText("Bimal")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(onAdd).toHaveBeenCalledWith("2026-12-29", 1);
  fireEvent.click(screen.getByRole("button", { name: /^All/ }));
  expect(screen.getByText("Absent")).toBeTruthy();
  expect(screen.getByText("Sick leave")).toBeTruthy();
});

it("asks again when the period changes, and has no Add without the edit right", async () => {
  client = new QueryClient();
  const { rerender } = render(ui({ canEdit: false }));
  await screen.findByText("Asha");
  expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  rerender(ui({ from: "2026-12-29" }));
  expect(getNoPunchDays).toHaveBeenLastCalledWith(expect.objectContaining({ from: "2026-12-29", to: "2026-12-29" }));
});
