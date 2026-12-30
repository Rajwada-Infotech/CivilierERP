import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AttendanceMovement, AttendanceRecord } from "@/api/employeeAttendanceApi";
import { DayTimeline, daySteps } from "./DayTimeline";

const T = (hm: string) => `2026-12-30T${hm}:00.000Z`;
const rec = { inTime: T("05:00"), outTime: T("13:00"), breaks: [], inWorkLocation: { id: 1, name: "Phase 2", distanceM: 5 }, outWorkLocation: null } as unknown as AttendanceRecord;
const mv = (o: Partial<AttendanceMovement>) => ({ movementId: 1, start: T("08:00"), end: T("08:10"), reason: null, hasVisit: false, ...o }) as AttendanceMovement;
const day = [
  mv({ movementId: 1, kind: "TrackingLost", start: T("08:11"), end: T("08:15") }),
  mv({ movementId: 2, kind: "Travel", fromPlace: "Phase 2", toPlace: "Head Office", timeUnknown: true, start: T("08:15"), end: T("08:17") }),
  mv({ movementId: 3, kind: "Visit", locationName: "Head Office", start: T("08:17"), end: T("08:19") }),
  mv({ movementId: 4, kind: "Travel", fromPlace: "Head Office", toPlace: "Phase 1", start: T("08:19"), end: T("08:33") }),
  mv({ movementId: 5, kind: "Outside", autoDismissed: true, start: T("10:00"), end: T("10:01") }),
];

describe("DayTimeline", () => {
  it("tells the day in order, with work at the right office in between", () => {
    expect(daySteps(rec, day).steps.map((s) => s.title)).toEqual([
      "At work, Phase 2", "App was closed, no location", "Phase 2 → Head Office", "At Head Office", "Head Office → Phase 1", "At work, Phase 1",
    ]);
  });
  it("shows missing reasons, unknown travel time and ignored drift", () => {
    render(<DayTimeline rec={rec} movements={day} />);
    expect(screen.getByText("1 without a reason")).toBeTruthy();
    expect(screen.getByText("Employee has not given a reason")).toBeTruthy();
    expect(screen.getByText("Not known")).toBeTruthy();
    expect(screen.getByText(/Show 1 very short trip ignored/)).toBeTruthy();
    expect(screen.getByText("Punched out")).toBeTruthy();
  });
  it("a running day ends with work up to now", () => {
    const { steps } = daySteps({ ...rec, outTime: null } as AttendanceRecord, [], Date.parse(T("06:00")));
    expect(steps).toHaveLength(1);
    expect(steps[0].open).toBe(true);
  });
});
