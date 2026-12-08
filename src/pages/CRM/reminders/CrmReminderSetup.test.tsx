import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import CrmReminderSetup from "../CrmReminderSetup";
import { CheckPanel } from "./CheckPanel";
import {
  audienceContactCheck,
  computeFireDays,
  describeRoutineSchedule,
  fieldFriendlyLabel,
  legacyRuleToRoutines,
  reminderHealth,
  type Meta,
  type Options,
  type Rule,
} from "./types";

vi.mock("@/components/Breadcrumbs", () => ({
  Breadcrumbs: () => null,
}));

vi.mock("@/hooks/usePageRights", () => ({
  usePageRights: () => ({ canView: true, canCreate: true, canEdit: true, canDelete: true, loading: false }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn() },
}));

const apiCalls: { url: string; method: string; body: any }[] = [];

const mockFetchWithAuth = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method || "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  apiCalls.push({ url, method, body });
  return new Response(JSON.stringify(handleMockApi(url, method, body)), {
    status: method === "POST" && url === "/api/crm/reminders/rules" ? 201 : 200,
    headers: { "Content-Type": "application/json" },
  });
});

vi.mock("@/lib/fetchWithAuth", () => ({
  fetchWithAuth: (...args: [string, RequestInit?]) => mockFetchWithAuth(...args),
}));

const MOCK_META: Meta = {
  situations: [
    {
      key: "bookingPayment",
      label: "Booking payment overdue",
      category: "Payments & Billing",
      description: "First booking milestone is still pending.",
      starts: ["BookingDate"],
      startLabels: { BookingDate: "Booking Date" },
      fields: ["CustomerName", "BookingNo", "Amount"],
      sampleFacts: { CustomerName: "Ramesh Kumar", BookingNo: "BK-101", Amount: "Rs. 1,50,000" },
    },
    {
      key: "agreementPending",
      label: "Agreement not executed",
      category: "Legal & Agreements",
      description: "Booking agreement is not signed yet.",
      starts: ["BookingDate"],
      fields: ["CustomerName", "BookingNo"],
    },
  ],
  entities: [],
  channels: {
    Staff: ["Bell", "Email", "SMS", "WhatsApp"],
    Customer: ["App", "Portal", "SMS", "WhatsApp", "Email"],
  },
  channelMeta: {
    Bell: { label: "Staff Bell & Push", audience: "Staff", supportsTitle: true },
    App: { label: "Customer App", audience: "Customer", supportsTitle: true },
    Portal: { label: "Customer Portal", audience: "Customer", supportsTitle: true },
    Email: { label: "E-mail", audience: "Customer", supportsTitle: true, route: "/admin/communicator" },
    SMS: { label: "SMS", audience: "Customer", supportsTitle: false, route: "/admin/communicator" },
    WhatsApp: { label: "WhatsApp", audience: "Customer", supportsTitle: false, route: "/admin/communicator" },
  },
  connectedContacts: [
    { key: "BookingOwner", label: "Assigned Salesperson", description: "Auto-tagged salesperson" },
    { key: "LegalExecutive", label: "Legal Executive", description: "Tagged legal owner" },
  ],
  stages: ["Remind", "Escalate"],
  limits: { offset: 365, repeat: 90, max: 50, escalate: 365 },
  ready: {
    Bell: { ready: true, missing: [], saved: true, active: true },
    App: { ready: true, missing: [], saved: true, active: true },
    Portal: { ready: true, missing: [], saved: true, active: true },
    Email: { ready: false, missing: ["SMTP"], saved: false, active: false },
    SMS: { ready: false, missing: ["Gateway"], saved: false, active: false },
    WhatsApp: { ready: false, missing: ["Token"], saved: false, active: false },
  },
};

const MOCK_OPTIONS: Options = {
  roles: [
    { id: 14, name: "Director", users: 1, emailUsers: 1, mobileUsers: 0 },
    { id: 99, name: "EmptyRole", users: 0, emailUsers: 0, mobileUsers: 0 },
  ],
  users: [
    { id: 10, name: "Bikash", role: "Director", email: "bikash@civilier.com", mobile: null },
    { id: 11, name: "Anita", role: "Sales", email: null, mobile: "9876500001" },
  ],
  projects: [{ id: 1, name: "Skyline Towers" }],
  projectScoped: false,
};

let serverRules: Rule[] = [];

function handleMockApi(url: string, method: string, body: any) {
  if (url === "/api/crm/reminders/situations") return MOCK_META;
  if (url === "/api/crm/reminders/options") return MOCK_OPTIONS;
  if (url === "/api/crm/reminders/scheduler") {
    return {
      active: true,
      running: false,
      intervalMs: 3600000,
      startedAt: "2026-12-08T08:00:00Z",
      lastRunAt: "2026-12-08T09:00:00Z",
      lastRunTrigger: "auto",
      lastDurationMs: 120,
      nextRunAt: "2026-12-08T10:00:00Z",
      lastSummary: { rulesEvaluated: 1, pending: 2, due: 1, sent: 1, errors: 0 },
    };
  }
  if (url.startsWith("/api/crm/reminders/compose")) {
    return {
      booking: { id: 42, bookingNo: "BK-0042", customer: "Ramesh Kumar", project: "Skyline Towers", unit: "A-204", status: "Booked" },
      contact: { mobile: "9876543210", email: "ramesh@test.com" },
      facts: { CustomerName: "Ramesh Kumar", BookingNo: "BK-0042" },
      channels: ["App", "SMS", "WhatsApp", "Email"],
      ready: { App: true, SMS: false, WhatsApp: false, Email: false },
      suggestions: [
        {
          ruleId: 10,
          ruleName: "Existing Booking Plan",
          situation: "Booking payment overdue",
          reminderNo: 1,
          overdueDays: null,
          title: "Payment Reminder",
          body: "Dear Ramesh Kumar, pay BK-0042.",
          facts: { CustomerName: "Ramesh Kumar", BookingNo: "BK-0042" },
        },
      ],
      recent: [],
    };
  }
  if (url === "/api/crm/reminders/send" && method === "POST") {
    return { success: true, title: body.title, body: body.body, results: [{ channel: "App", status: "Sent" }] };
  }
  if (url === "/api/crm/reminders/rules" && method === "GET") return { rules: serverRules };
  if (url.startsWith("/api/crm/reminders/daily")) return { today: "2026-12-07", rows: [] };
  if (url.startsWith("/api/crm/reminders/pauses")) return { rows: [] };
  if (url.startsWith("/api/crm/reminders/live")) return { today: "2026-12-07", rows: [], total: 0, pageSize: 50 };
  if (url.startsWith("/api/crm/reminders/log")) return { rows: [], total: 0, page: 1, pageSize: 50 };
  if (url === "/api/crm/reminders/check" && method === "POST") {
    return {
      pending: 2,
      due: 1,
      toSend: 1,
      alreadySent: 0,
      bookings: 1,
      byChannel: { "Customer:App": 1 },
      withinHours: true,
      hours: { from: null, until: null },
      matchedPreview: [
        {
          bookingId: 42,
          bookingNo: "BK-0042",
          customer: "Ramesh Kumar",
          project: "Skyline Towers",
          unit: "A-204",
          amount: "Rs. 2,50,000",
          daysElapsed: 5,
        },
      ],
      samples: [
        {
          bookingNo: "BK-0042",
          customer: "Ramesh Kumar",
          stage: "R1",
          occurrence: 1,
          audience: "Customer",
          channel: "App",
          recipient: "Customer (App)",
          title: "Payment Reminder",
          body: "Ramesh Kumar, Rs. 2,50,000 pending for BK-0042.",
        },
      ],
    };
  }
  if (url === "/api/crm/reminders/rules" && method === "POST") {
    const created: Rule = {
      Id: 501,
      Name: body.Name,
      Situation: body.Situation,
      SituationLabel: "Booking payment overdue",
      ProjectId: body.ProjectId ?? null,
      ProjectName: body.ProjectId ? "Skyline Towers" : null,
      StartFrom: body.StartFrom,
      OffsetDays: body.Routines?.[0]?.OffsetDays ?? 0,
      RepeatEveryDays: body.Routines?.[0]?.RepeatEveryDays ?? null,
      MaxTimes: body.Routines?.[0]?.MaxTimes ?? null,
      EscalateAfterDays: null,
      NotifyBookingOwner: false,
      Notes: body.Notes ?? null,
      IsActive: false,
      SendFrom: body.SendFrom || null,
      SendUntil: body.SendUntil || null,
      Recipients: [],
      Channels: [],
      Routines: body.Routines || [],
      Activity: { Sends30: 0, Sent30: 0, LastSentAt: null },
    };
    serverRules = [...serverRules, created];
    return { success: true, id: 501, requiresPreview: true };
  }
  if (url.startsWith("/api/crm/reminders/rules/") && method === "PUT") {
    const id = Number(url.split("/").pop());
    serverRules = serverRules.map((r) => (r.Id === id ? { ...r, Name: body.Name, Routines: body.Routines } : r));
    return { success: true, id, requiresPreview: true };
  }
  if (url.endsWith("/active") && method === "PATCH") {
    const id = Number(url.split("/")[5]);
    serverRules = serverRules.map((r) => (r.Id === id ? { ...r, IsActive: !!body.IsActive } : r));
    return { success: true };
  }
  return {};
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <CrmReminderSetup />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("CRM Reminder Setup helpers", () => {
  it("computes fire days and stops cleanly for once-only, UpToDays, MaxTimes, and negative offsets", () => {
    expect(computeFireDays(2, null, 14, null)).toMatchObject({ days: [2], truncated: false, stopText: "Sent once" });
    expect(computeFireDays(0, 3, 7, null).days).toEqual([0, 3, 6]);
    expect(computeFireDays(0, 2, 20, 3).days).toEqual([0, 2, 4]);
    expect(computeFireDays(-3, 2, 3, null).days).toEqual([-3, -1, 1, 3]);
    expect(computeFireDays(-7, 2, -1, null)).toMatchObject({ days: [-7, -5, -3, -1] });
    expect(computeFireDays(-7, 2, -1, null).stopText).toMatch(/stops after 1d before/i);
    expect(
      describeRoutineSchedule({
        StartFrom: "BookingDate",
        OffsetDays: -7,
        RepeatEveryDays: 2,
        MaxTimes: null,
        UpToDays: -1,
      }),
    ).toMatch(/stops after 1d before/i);
    expect(fieldFriendlyLabel("CustomerName")).toBe("Customer Name");
  });

  it("converts legacy flat rules into Customer + Team + Escalate routines", () => {
    const legacy: Rule = {
      Id: 1,
      Name: "Legacy plan",
      Situation: "bookingPayment",
      SituationLabel: "Booking payment overdue",
      ProjectId: null,
      ProjectName: null,
      StartFrom: "BookingDate",
      OffsetDays: 0,
      RepeatEveryDays: 3,
      MaxTimes: null,
      EscalateAfterDays: 7,
      NotifyBookingOwner: true,
      ConnectedRoles: ["BookingOwner"],
      Notes: null,
      IsActive: true,
      SendFrom: null,
      SendUntil: null,
      Recipients: [{ Stage: "Escalate", RoleId: 14, UserId: null, RoleName: "Director", ActiveUsers: 1 }],
      Channels: [
        { Audience: "Customer", Channel: "App", Title: "Pay", Body: "{CustomerName}", TemplateName: null, TemplateLanguage: null, IsActive: true },
        { Audience: "Staff", Channel: "Bell", Title: "Alert", Body: "{CustomerName}", TemplateName: null, TemplateLanguage: null, IsActive: true },
      ],
      Activity: { Sends30: 0, Sent30: 0, LastSentAt: null },
    };
    const rts = legacyRuleToRoutines(legacy);
    expect(rts.map((x) => [x.TargetType, x.OffsetDays])).toEqual([
      ["Customer", 0],
      ["UsersRoles", 0],
      ["UsersRoles", 7],
    ]);
  });

  it("flags missing user email/mobile & zero-user roles in audienceContactCheck while omitting Communicator spam in reminderHealth", () => {
    const notes = audienceContactCheck(
      {
        Label: "Director Email & SMS",
        TargetType: "UsersRoles",
        ConnectedRoles: [],
        RoleIds: [99],
        UserIds: [10],
        StartFrom: "BookingDate",
        OffsetDays: 0,
        RepeatEveryDays: 1,
        MaxTimes: null,
        UpToDays: null,
        IsActive: true,
        Channels: [
          { Audience: "Staff", Channel: "SMS", Title: null, Body: "Hi", TemplateName: null, TemplateLanguage: null, IsActive: true },
        ],
      },
      MOCK_OPTIONS,
      MOCK_META.ready,
      MOCK_META,
    );
    expect(notes.some((n) => /EmptyRole.*0 active users/i.test(n))).toBe(true);
    expect(notes.some((n) => /Bikash has no mobile number/i.test(n))).toBe(true);
    expect(notes.some((n) => /SMS provider is not configured/i.test(n))).toBe(true);

    const cpNotes = audienceContactCheck(
      {
        Label: "CP Bell Only",
        TargetType: "UsersRoles",
        ConnectedRoles: ["ChannelPartner"],
        RoleIds: [],
        UserIds: [],
        StartFrom: "BookingDate",
        OffsetDays: 0,
        RepeatEveryDays: null,
        MaxTimes: null,
        UpToDays: null,
        IsActive: true,
        Channels: [
          { Audience: "Staff", Channel: "Bell", Title: "Alert", Body: "Hi", TemplateName: null, TemplateLanguage: null, IsActive: true },
        ],
      },
      MOCK_OPTIONS,
      MOCK_META.ready,
      MOCK_META,
    );
    expect(cpNotes.some((n) => /Channel Partner is notified via Team E-mail, SMS, or WhatsApp only/i.test(n))).toBe(true);

    const health = reminderHealth(
      {
        Id: 1,
        Name: "Healthy structure",
        Situation: "bookingPayment",
        SituationLabel: "Booking payment overdue",
        ProjectId: null,
        ProjectName: null,
        StartFrom: "BookingDate",
        OffsetDays: 0,
        RepeatEveryDays: 1,
        MaxTimes: null,
        EscalateAfterDays: null,
        NotifyBookingOwner: false,
        Notes: null,
        IsActive: true,
        SendFrom: null,
        SendUntil: null,
        Recipients: [],
        Channels: [{ Audience: "Customer", Channel: "SMS", Title: null, Body: "Hi", TemplateName: null, TemplateLanguage: null, IsActive: true }],
        Activity: { Sends30: 0, Sent30: 0, LastSentAt: null },
      },
      MOCK_META.ready,
      MOCK_META,
    );
    expect(health).toEqual([]);
  });
});

describe("CRM Reminder Setup UI end-to-end flows", () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    apiCalls.length = 0;
    serverRules = [
      {
        Id: 10,
        Name: "Existing Booking Plan",
        Situation: "bookingPayment",
        SituationLabel: "Booking payment overdue",
        ProjectId: null,
        ProjectName: null,
        StartFrom: "BookingDate",
        OffsetDays: 0,
        RepeatEveryDays: 3,
        MaxTimes: null,
        EscalateAfterDays: null,
        NotifyBookingOwner: false,
        Notes: null,
        IsActive: true,
        SendFrom: null,
        SendUntil: null,
        Recipients: [],
        Channels: [{ Audience: "Customer", Channel: "SMS", Title: null, Body: "Hi {CustomerName}", TemplateName: null, TemplateLanguage: null, IsActive: true }],
        Routines: [
          {
            SortOrder: 1,
            Label: "Customer Follow-up",
            TargetType: "Customer",
            ConnectedRoles: [],
            RoleIds: [],
            UserIds: [],
            StartFrom: "BookingDate",
            OffsetDays: 0,
            RepeatEveryDays: 3,
            MaxTimes: null,
            UpToDays: 14,
            Channels: [{ Audience: "Customer", Channel: "SMS", Title: null, Body: "Hi {CustomerName}", TemplateName: null, TemplateLanguage: null, IsActive: true }],
            IsActive: true,
          },
        ],
        Activity: { Sends30: 4, Sent30: 4, LastSentAt: "2026-12-07T08:00:00Z" },
      },
    ];
  });

  it("renders clean rule rows without inline Communicator banner and shows deduplicated Channels popover", async () => {
    renderPage();

    expect(await screen.findByText("Existing Booking Plan")).toBeInTheDocument();
    expect(screen.queryByText(/SMS isn't configured in Communicator/i)).not.toBeInTheDocument();

    const chBtn = screen.getByRole("button", { name: /Channels/i });
    expect(chBtn).toHaveTextContent("3/6");
    fireEvent.click(chBtn);

    expect(await screen.findByText("Built-in Channels")).toBeInTheDocument();
    const popover = screen.getByText("Delivery Channels").closest("[role='dialog']") as HTMLElement;
    expect(within(popover).getByText("External Gateways (Communicator)")).toBeInTheDocument();
    expect(within(popover).getAllByText("SMS")).toHaveLength(1);
    expect(within(popover).getAllByText("WhatsApp")).toHaveLength(1);
    expect(within(popover).getAllByText("E-mail")).toHaveLength(1);
  });

  it("guides user through step-by-step plain-English setup and executes Save & Turn On", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /New Reminder Plan/i }));

    expect(screen.queryByRole("button", { name: /Channels/i })).not.toBeInTheDocument();
    expect(await screen.findByText(/Inspect 2 matching bookings/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Inspect 2 matching bookings/i }));
    expect(await screen.findByText("BK-0042")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/Overdue Payment Reminder/i), {
      target: { value: "First Instalment Plan" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Add another person or team schedule/i }));
    expect(await screen.findByText("Setting up Schedule #2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Tagged Team, Roles & Users/i }));
    fireEvent.click(screen.getByLabelText(/Assigned Salesperson/i));
    fireEvent.click(screen.getByLabelText(/Bikash/i));

    // Beginner plain-English timing builder: "Before X days" + "3" -> OffsetDays = -3, Repeat = 2, Stop Day = 5
    fireEvent.click(screen.getByRole("button", { name: /Before X days/i }));
    fireEvent.change(screen.getByLabelText(/Number of days/i), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: /Repeat every few days/i }));
    fireEvent.change(screen.getByLabelText(/Repeat every days/i), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: /Stop after a specific day/i }));
    fireEvent.change(screen.getByLabelText(/Stop after day/i), { target: { value: "5" } });
    expect(screen.getByText(/3 days before Booking Date, repeated every 2 days, stopping after Day 5/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^Done$/i }));
    expect(await screen.findByText("Schedule 2")).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: /Save & Turn On/i }));

    await waitFor(() => {
      const postCall = apiCalls.find((c) => c.url === "/api/crm/reminders/rules" && c.method === "POST");
      expect(postCall).toBeTruthy();
      expect(postCall!.body.Routines).toHaveLength(2);
      expect(postCall!.body.Routines[0].TargetType).toBe("Customer");
      expect(postCall!.body.Routines[1].TargetType).toBe("UsersRoles");
      expect(postCall!.body.Routines[1].OffsetDays).toBe(-3);
      expect(postCall!.body.Routines[1].RepeatEveryDays).toBe(2);
      expect(postCall!.body.Routines[1].UpToDays).toBe(5);
      expect(postCall!.body.Routines[1].ConnectedRoles).toContain("BookingOwner");
      expect(postCall!.body.Routines[1].UserIds).toContain(10);
      expect(apiCalls.some((c) => c.url === "/api/crm/reminders/check" && c.body?.ruleId === 501 && c.body?.authorize === true)).toBe(true);
      expect(apiCalls.some((c) => c.url === "/api/crm/reminders/rules/501/active" && c.method === "PATCH")).toBe(true);
    });
  });

  it("edits an existing plan and activates via PUT returned id without creating duplicates", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit$/i }));

    expect(await screen.findByText("Edit reminder plan: Existing Booking Plan")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Save & Turn On/i }));

    await waitFor(() => {
      expect(apiCalls.some((c) => c.url === "/api/crm/reminders/rules/10" && c.method === "PUT")).toBe(true);
      expect(apiCalls.some((c) => c.url === "/api/crm/reminders/check" && c.body?.ruleId === 10 && c.body?.authorize === true)).toBe(true);
      expect(apiCalls.some((c) => c.url === "/api/crm/reminders/rules/10/active" && c.method === "PATCH")).toBe(true);
    });
  });

  it("renders clickable matched booking links inside CheckPanel", () => {
    render(
      <MemoryRouter>
        <CheckPanel
          meta={MOCK_META}
          c={{
            pending: 1,
            due: 0,
            toSend: 0,
            alreadySent: 0,
            bookings: 0,
            byChannel: {},
            withinHours: true,
            hours: { from: null, until: null },
            matchedPreview: [{ bookingId: 42, bookingNo: "BK-0042", customer: "Ramesh Kumar", amount: "Rs. 2,50,000", daysElapsed: 3 }],
            samples: [],
          }}
        />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "BK-0042" });
    expect(link).toHaveAttribute("href", "/crm/bookings?view=42");
  });

  it("refreshes unmodified templates cleanly when switching condition and allows toggling individual routines", async () => {
    serverRules = [
      {
        ...serverRules[0],
        Routines: [
          ...serverRules[0].Routines!,
          {
            SortOrder: 2,
            Label: "Team Follow-up",
            TargetType: "UsersRoles",
            ConnectedRoles: ["BookingOwner"],
            RoleIds: [],
            UserIds: [],
            StartFrom: "BookingDate",
            OffsetDays: 1,
            RepeatEveryDays: 1,
            MaxTimes: null,
            UpToDays: null,
            Channels: [{ Audience: "Staff", Channel: "Bell", Title: "Follow up", Body: "Check {BookingNo}", TemplateName: null, TemplateLanguage: null, IsActive: true }],
            IsActive: true,
          },
        ],
      },
    ];

    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit$/i }));
    expect(await screen.findByText("Team Follow-up")).toBeInTheDocument();

    // Pause Routine #2 inside RuleStudio while keeping Routine #1 On
    const pauseBtn = screen.getAllByTitle("Pause this schedule")[1];
    fireEvent.click(pauseBtn);
    expect(screen.getByText(/This schedule is currently paused/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Save as Draft \(Off\)/i }));
    await waitFor(() => {
      const putCall = apiCalls.find((c) => c.url === "/api/crm/reminders/rules/10" && c.method === "PUT");
      expect(putCall).toBeTruthy();
      expect(putCall!.body.Routines.map((r: any) => r.IsActive)).toEqual([true, false]);
    });
  });

  it("deduplicates Sent History channel dropdown options across Staff and Customer audiences", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /Sent History/i }));
    const selects = await screen.findAllByRole("combobox");
    const channelSelect = selects.find((el) => Array.from((el as HTMLSelectElement).options).some((o) => o.textContent === "All channels")) as HTMLSelectElement;
    expect(channelSelect).toBeTruthy();
    const vals = Array.from(channelSelect.options).map((o) => o.value).filter(Boolean);
    expect(new Set(vals).size).toBe(vals.length);
  });

  it("displays Auto-Scheduler telemetry and allows sending manually directly from a Setup Plan card", async () => {
    renderPage();

    expect(await screen.findByText(/Auto-Scheduler Active/i)).toBeInTheDocument();
    const lastRunEl = await screen.findByText(/Last run:/i);
    expect(lastRunEl.textContent).toMatch(/1 sent/i);

    fireEvent.click(await screen.findByRole("button", { name: /^Send Manually$/i }));
    expect(await screen.findByText(/Send Manually · Existing Booking Plan/i)).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: /Compose & Send/i }));
    expect(await screen.findByText(/Send a reminder · BK-0042/i)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /^Send Reminder$/i }));

    await waitFor(() => {
      const sendCall = apiCalls.find((c) => c.url === "/api/crm/reminders/send" && c.method === "POST");
      expect(sendCall).toBeTruthy();
      expect(sendCall!.body).toMatchObject({ bookingId: 42, ruleId: 10, channels: ["App"] });
    });
  });

  it("uses beginner-friendly placeholder labels and consistent schedule/singular wording", () => {
    expect(fieldFriendlyLabel("ReferenceNo")).toBe("Document / Ref No");
    expect(fieldFriendlyLabel("ItemLabel")).toBe("Item / Subject");

    const testRule: Rule = {
      Id: 1,
      Name: "Test Plan",
      Situation: "bookingPaymentDue",
      SituationLabel: "Booking payment overdue",
      ProjectId: null,
      ProjectName: null,
      StartFrom: "BookingDate",
      OffsetDays: 0,
      RepeatEveryDays: null,
      MaxTimes: null,
      EscalateAfterDays: null,
      NotifyBookingOwner: false,
      Notes: null,
      IsActive: false,
      SendFrom: null,
      SendUntil: null,
      Recipients: [],
      Channels: [],
      Routines: [
        {
          SortOrder: 1,
          Label: "Schedule 1",
          TargetType: "Customer",
          ConnectedRoles: [],
          RoleIds: [],
          UserIds: [],
          StartFrom: "BookingDate",
          OffsetDays: 0,
          RepeatEveryDays: null,
          MaxTimes: 1,
          UpToDays: null,
          Channels: [],
          IsActive: false,
        },
      ],
      Activity: { Sends30: 0, Sent30: 0, LastSentAt: null },
    };
    const allOff = reminderHealth(testRule);
    expect(allOff).toContain("Every schedule in this plan is switched off.");

    render(
      <MemoryRouter>
        <CheckPanel
          meta={MOCK_META}
          c={{
            pending: 1,
            due: 1,
            toSend: 1,
            alreadySent: 0,
            bookings: 1,
            byChannel: {},
            withinHours: true,
            hours: { from: null, until: null },
            samples: [
              {
                bookingNo: "BK-0042",
                customer: "Riya",
                stage: "R1",
                occurrence: 2,
                audience: "Customer",
                channel: "App",
                recipient: "Customer (App)",
                title: "Reminder",
                body: "Reminder body",
              },
            ],
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Schedule 1 · #2/i)).toBeInTheDocument();
  });

  it("allows authorizing and turning on an inactive plan directly from Preview Matches", async () => {
    serverRules = serverRules.map((r) => ({ ...r, IsActive: false, NeedsPreview: true }));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Preview Matches$/i }));
    const btn = await screen.findByRole("button", { name: /Authorize & Turn On/i });
    await waitFor(() => expect(btn).toBeEnabled());
    const previewCall = mockFetchWithAuth.mock.calls.find(
      ([u, init]) => u === "/api/crm/reminders/check" && !JSON.parse(String(init?.body || "{}")).authorize,
    );
    expect(previewCall?.[1]).toMatchObject({ skipRefresh: true, skipActivityLog: true });
    fireEvent.click(btn);
    await waitFor(() => {
      const authCheck = apiCalls.find((c) => c.url === "/api/crm/reminders/check" && c.body?.authorize === true);
      const actCall = apiCalls.find((c) => c.url === "/api/crm/reminders/rules/10/active" && c.body?.IsActive === true);
      expect(authCheck).toBeTruthy();
      expect(actCall).toBeTruthy();
    });
  });
});
