import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearBackMemory } from "@/hooks/useBackMemory";
import { DayRoll } from "./DayRoll";
import { TodayAttendance } from "@/pages/hrpayroll/HrPayrollDashboard";

const row = (employeeId: number, employeeName: string, state: string, o = {}) => ({ employeeId, employeeName, employeeCode: `E${employeeId}`, companyName: "Co", department: "Site", state, note: null, attendanceId: null, inTime: null, outTime: null, ...o });
const roll = { date: "2026-12-28", total: 4, counts: { Present: 1, Absent: 2, Leave: 1, "Week off": 0, Holiday: 0 }, rows: [
  row(1, "Asha", "Present", { attendanceId: 70, inTime: "2026-12-28T04:30:00Z" }), row(2, "Bimal", "Absent", { note: "Not punched in yet" }), row(3, "Chitra", "Absent"), row(4, "Dev", "Leave", { note: "Sick leave" })] };
vi.mock("@/api/employeeAttendanceApi", async (real) => ({ ...(await real<object>()), getDayRoll: vi.fn(async () => roll) }));

const Where = () => <p data-testid="at">{useLocation().pathname + useLocation().search}</p>;
const show = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{ui}<Where /></MemoryRouter></QueryClientProvider>);
const onAdd = vi.fn(), onOpenDay = vi.fn();
const list = (o = {}) => show(<DayRoll start="Absent" search="" canEdit onAdd={onAdd} onOpenDay={onOpenDay} {...o} />);
beforeEach(() => { vi.clearAllMocks(); clearBackMemory(); });

describe("today's attendance on the dashboard", () => {
  it.each([["Present today", "present"], ["Absent today", "absent"]])("%s opens that list", async (label, day) => {
    show(<TodayAttendance />);
    fireEvent.click(await screen.findByText(label));
    expect(screen.getByTestId("at").textContent).toBe(`/hr-payroll/attendance-leave-overtime?day=${day}`);
  });
  it("shows the figures and who is away", async () => {
    show(<TodayAttendance />);
    expect(await screen.findByText("Bimal, Chitra")).toBeTruthy();
    expect(screen.getByText(/1 on leave\./)).toBeTruthy();
  });
});

describe("Present / Absent list", () => {
  it("absent: names, and Add for that person", async () => {
    list();
    await screen.findByText("Bimal");
    expect(screen.queryByText("Asha")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Add" })[0]);
    expect(onAdd).toHaveBeenCalledWith(expect.any(String), 2);
  });
  it("present: opens that day's punches", async () => {
    list({ start: "Present" });
    fireEvent.click(await screen.findByText("Asha"));
    expect(onOpenDay).toHaveBeenCalledTimes(1);
    expect(onOpenDay).toHaveBeenCalledWith(70);
  });
  it("search, and no Add without the edit right", async () => {
    list({ search: "chi", canEdit: false });
    await screen.findByText("Chitra");
    expect(screen.queryByText("Bimal")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });
});
