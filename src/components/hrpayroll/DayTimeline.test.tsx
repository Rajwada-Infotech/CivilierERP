import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AttendanceMovement, AttendanceRecord, LocationPointAudit } from "@/api/employeeAttendanceApi";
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
  it("follows a move between the employee's own offices, not a single stray or rough reading", () => {
    const p = (hm: string, locationName: string, accuracyM = 10) => ({ at: T(hm), locationName, accuracyM, result: "Inside" }) as LocationPointAudit;
    const pts = [p("05:30", "Phase 2"), p("06:00", "Phase 1"), p("06:20", "Phase 2"), p("07:00", "Phase 1", 100), p("07:10", "Phase 1", 100), p("09:00", "Phase 1"), p("09:20", "Phase 1")];
    expect(daySteps(rec, [], pts).steps.map((s) => [s.title, new Date(s.start).toISOString()])).toEqual([["At work, Phase 2", T("05:00")], ["At work, Phase 1", T("09:00")]]);
  });
  it("says so when the leaving time is only the last time they were seen", () => {
    render(<DayTimeline rec={rec} movements={[mv({ kind: "Travel", fromPlace: "Phase 2", toPlace: "Head Office", leftAfter: true })]} />);
    expect(screen.getByText(/last seen at Phase 2 at 01:30 pm/)).toBeTruthy();
  });
  it("a running day ends with work up to now", () => {
    const { steps } = daySteps({ ...rec, outTime: null } as AttendanceRecord, [], [], Date.parse(T("06:00")));
    expect(steps).toHaveLength(1);
    expect(steps[0].open).toBe(true);
  });
});
