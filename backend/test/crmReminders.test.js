process.env.NODE_ENV = "test";

/**
 * Unit tests for backend/routes/crmReminders.js upgrades:
 * - GET /rules returns LiveBookings, OpenProblems, NeedsPreview
 * - GET /live supports problemsOnly / escalatedOnly / expanded search
 * - POST /pauses rejects past PausedUntil dates
 * - POST /log/resend-failed retries open failures and records audit
 * - POST /send allows SMS-only without title, while enforcing title for App/Email
 */
let mockRules = [];
let mockLiveRows = [];
let mockFailedLogRows = [];
let mockResendResults = new Map();
let mockAudits = [];
let mockPauseRow = null;
let mockOverlapPause = false;
let mockLastSql = "";
let mockInsertedParams = null;
const mockSendByHand = jest.fn();
const mockSendViaProvider = jest.fn();
const mockRunReminders = jest.fn().mockResolvedValue([]);
const mockComposeForBooking = jest.fn();
const mockEmitNotification = jest.fn().mockResolvedValue();

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = { userId: 1, name: "Super Admin", role: "super_admin" };
  next();
});
jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
  requireAnyPageRight: () => (_req, _res, next) => next(),
}));
jest.mock("../services/projectScope", () => ({
  crmProjectGuards: () => {},
  projectPredicate: () => "",
  assertBookingAllowed: jest.fn().mockResolvedValue(true),
  assertProjectAllowed: jest.fn().mockReturnValue(true),
}));
jest.mock("../services/messageProviders", () => ({
  messagingStatus: jest.fn().mockResolvedValue([]),
  PROVIDER_CHANNEL: { SMS: "sms", WhatsApp: "whatsapp", Email: "email" },
  send: (...args) => mockSendViaProvider(...args),
}));
jest.mock("../services/notify", () => ({
  emitNotification: (...args) => mockEmitNotification(...args),
}));
jest.mock("../services/usersWhatsApp", () => ({
  usersHaveWhatsApp: jest.fn().mockResolvedValue(true),
}));
jest.mock("../services/crmReminderEngine", () => ({
  loadSituations: jest.fn().mockResolvedValue({
    bookingPayment: { key: "bookingPayment", label: "Booking payment not received", starts: ["BookingDate"], fields: ["CustomerName", "BookingNo", "Amount"] },
  }),
  loadSystemConfig: jest.fn().mockResolvedValue(null),
  situationList: jest.fn().mockResolvedValue([]),
  SCHEMA_MIGRATIONS: "700 to 704",
  runReminders: (...args) => mockRunReminders(...args),
  getSchedulerStatus: () => ({
    active: true,
    running: false,
    intervalMs: 3600000,
    startedAt: "2026-12-08T08:00:00Z",
    lastRunAt: "2026-12-08T09:00:00Z",
    lastRunTrigger: "auto",
    lastDurationMs: 120,
    nextRunAt: "2026-12-08T10:00:00Z",
    lastSummary: { rulesEvaluated: 2, pending: 4, due: 1, sent: 1, errors: 0 },
  }),
  checkRule: jest.fn().mockResolvedValue({ pending: 0, due: 0, toSend: 0, alreadySent: 0, bookings: 0, byChannel: {}, withinHours: true, hours: { from: null, until: null }, samples: [] }),
  resendLog: jest.fn(async (id) => mockResendResults.get(id) || { result: { status: "Sent" } }),
  businessOffsetMinutes: () => 330,
  businessDate: () => "2026-12-07",
  schemaReady: jest.fn().mockResolvedValue(true),
  composeForBooking: (...args) => mockComposeForBooking(...args),
  sendByHand: (...args) => mockSendByHand(...args),
  recentCustomerReminders: jest.fn().mockResolvedValue([]),
  HAND_CHANNELS: ["App", "SMS", "WhatsApp", "Email"],
  render: (text, facts) => String(text || "").replace(/\{(\w+)\}/g, (all, k) => (facts[k] != null && facts[k] !== "" ? String(facts[k]) : all)),
}));
jest.mock("../db", () => ({
  sql: require("mssql"),
  getPool: () => {
    const reqFactory = () => {
      const r = {
        inputs: {},
        input(name, _t, v) {
          r.inputs[name] = v;
          return r;
        },
        query: async (text) => {
          mockLastSql = text;
          if (/FROM dbo\.CrmReminderRule r LEFT JOIN/.test(text)) return { recordset: mockRules };
          if (/FROM dbo\.CrmReminderRecipient/.test(text)) return { recordset: [] };
          if (/FROM dbo\.CrmReminderChannel/.test(text)) return { recordset: [] };
          if (/FROM dbo\.CrmReminderRoutine/.test(text)) return { recordset: [] };
          if (/INSERT INTO dbo\.CrmReminderRule/.test(text)) { mockInsertedParams = { ...r.inputs }; return { recordset: [{ Id: 77 }] }; }
          if (/SUM\(CASE WHEN l\.Status = N'Sent' THEN 1 ELSE 0 END\) AS Sent30/.test(text)) {
            return { recordset: [{ RuleId: 10, Sends30: 5, Sent30: 4, LastSentAt: "2026-12-07T08:00:00Z" }] };
          }
          if (/COUNT\(DISTINCT l\.BookingId\) AS LiveBookings/.test(text)) {
            return { recordset: [{ RuleId: 10, LiveBookings: 3, OpenProblems: 2 }] };
          }
          if (/MAX\(CASE WHEN l\.Stage <> N'Escalate' THEN l\.Occurrence END\) AS ReminderNo/.test(text)) {
            return { recordset: mockLiveRows, _sql: text };
          }
          if (/SELECT TOP 100 l\.Id, l\.RuleId, l\.BookingId, l\.Channel/.test(text)) {
            return { recordset: mockFailedLogRows };
          }
          if (/SELECT BookingId, EndedAt FROM dbo\.CrmReminderPause/.test(text)) {
            return { recordset: mockPauseRow ? [mockPauseRow] : [] };
          }
          if (/SELECT TOP 1 p\.Id FROM dbo\.CrmReminderPause p/.test(text)) {
            return { recordset: mockOverlapPause ? [{ Id: 99 }] : [] };
          }
          if (/SELECT id, name, email/.test(text)) {
            return { recordset: [{ id: 1, name: "Super Admin", email: "admin@civiliererp.in", WhatsAppNo: "9876543210" }] };
          }
          if (/SELECT Situation, IsSystem FROM dbo\.CrmReminderSituation/.test(text)) {
            return { recordset: mockLastSql === "system" ? [{ Situation: "bookingPayment", IsSystem: true }] : r.inputs.k === "bookingPayment" ? [{ Situation: "bookingPayment", IsSystem: true }] : [{ Situation: "custom_check", IsSystem: false }] };
          }
          if (/SELECT COUNT\(\*\) AS n FROM dbo\.CrmReminderRule WHERE Situation = @k/.test(text)) {
            return { recordset: [{ n: 0 }] };
          }
          if (/INSERT INTO dbo\.CrmReminderAudit/.test(text)) {
            mockAudits.push({ ...r.inputs });
            return { recordset: [] };
          }
          return { recordset: [] };
        },
      };
      return r;
    };
    return {
      request: reqFactory,
      transaction: () => ({
        begin: async () => {},
        commit: async () => {},
        rollback: async () => {},
        request: reqFactory,
      }),
    };
  },
}));

const remindersRouter = require("../routes/crmReminders");

function findHandler(method, path) {
  const layer = remindersRouter.stack.find((l) => l.route && l.route.path === path && l.route.methods[method]);
  const handlers = layer.route.stack;
  return handlers[handlers.length - 1].handle;
}

async function callRoute(method, path, { query = {}, body = {}, params = {} } = {}) {
  const handler = findHandler(method, path);
  const req = {
    query,
    body,
    params,
    user: { userId: 1, name: "Super Admin", role: "super_admin" },
  };
  let statusCode = 200;
  let jsonBody = null;
  const headers = {};
  const res = {
    locals: {},
    setHeader(k, v) {
      headers[k] = v;
      return res;
    },
    status(c) {
      statusCode = c;
      return res;
    },
    json(d) {
      jsonBody = d;
      return res;
    },
  };
  await handler(req, res);
  return { status: statusCode, body: jsonBody, headers };
}

beforeEach(() => {
  mockRules = [
    {
      Id: 10,
      Name: "Booking payment",
      Situation: "bookingPayment",
      IsActive: false,
      CreatedAt: "2026-12-01T10:00:00Z",
      UpdatedAt: "2026-12-07T08:00:00Z",
      LastPreviewedAt: "2026-12-06T08:00:00Z",
    },
  ];
  mockLiveRows = [];
  mockFailedLogRows = [];
  mockPauseRow = null;
  mockOverlapPause = false;
  mockLastSql = "";
  mockResendResults = new Map();
  mockAudits = [];
  jest.clearAllMocks();
});

describe("CRM Reminder Setup routes", () => {
  it("GET /rules computes LiveBookings, OpenProblems, and NeedsPreview", async () => {
    const res = await callRoute("get", "/rules");
    expect(res.status).toBe(200);
    expect(res.body.rules).toHaveLength(1);
    expect(res.body.rules[0]).toMatchObject({
      Id: 10,
      LiveBookings: 3,
      OpenProblems: 2,
      NeedsPreview: true,
      SituationLabel: "Booking payment not received",
    });
  });

  it("POST /pauses rejects past PausedUntil dates", async () => {
    const res = await callRoute("post", "/pauses", {
      body: { BookingId: 42, Reason: "Customer requested hold", PausedUntil: "2026-12-06" },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/past/i);
  });

  it("POST /log/resend-failed retries open failed/not-sent rows and writes audit", async () => {
    mockFailedLogRows = [
      { Id: 101, RuleId: 10, BookingId: 42, Channel: "SMS" },
      { Id: 102, RuleId: 10, BookingId: 43, Channel: "WhatsApp" },
      { Id: 103, RuleId: 10, BookingId: 44, Channel: "Email" },
    ];
    mockResendResults.set(101, { result: { status: "Sent" } });
    mockResendResults.set(102, { status: 400, error: "Template cannot be resent" });
    mockResendResults.set(103, { result: { status: "Failed", detail: "SMTP timeout" } });

    const res = await callRoute("post", "/log/resend-failed", { body: { ruleId: 10 } });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, attempted: 3, sent: 1, failed: 1, skipped: 1 });
    expect(mockAudits).toHaveLength(1);
    expect(mockAudits[0].action).toBe("Resent batch");
  });

  it("POST /send allows SMS-only without a title, while requiring title for App/Email", async () => {
    mockSendByHand.mockResolvedValue({ result: { title: "Payment reminder", body: "Pay now", results: [{ channel: "SMS", status: "Sent" }] } });

    const smsRes = await callRoute("post", "/send", {
      body: { bookingId: 42, channels: ["SMS"], title: "", body: "Please pay booking amount" },
    });
    expect(smsRes.status).toBe(200);
    expect(mockSendByHand).toHaveBeenCalledWith(expect.objectContaining({ bookingId: 42, channels: ["SMS"], title: "Payment reminder" }));

    const appRes = await callRoute("post", "/send", {
      body: { bookingId: 42, channels: ["App"], title: "", body: "Please pay booking amount" },
    });
    expect(appRes.status).toBe(400);
    expect(appRes.body.error).toMatch(/title/i);
  });

  it("POST /test-send delivers test bell & email to signed-in user without writing to CrmReminderLog", async () => {
    mockSendViaProvider.mockResolvedValue({ ok: true });
    const res = await callRoute("post", "/test-send", {
      body: {
        name: "Booking payment",
        channels: [
          { Audience: "Staff", Channel: "Bell", Title: "Test {BookingNo}", Body: "Pay {Amount}", IsActive: true },
          { Audience: "Customer", Channel: "Email", Title: "Email {BookingNo}", Body: "Hello {CustomerName}", IsActive: true },
        ],
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(2);
    expect(res.body.results[0].status).toBe("Sent");
    expect(res.body.results[1].status).toBe("Sent");
    expect(mockEmitNotification).toHaveBeenCalledTimes(1);
    expect(mockSendViaProvider).toHaveBeenCalledWith("email", expect.objectContaining({ to: "admin@civiliererp.in" }));
  });

  it("POST /rules enforces Remind-stage recipients for Staff channel and requires Staff channel for escalation", async () => {
    const escalateOnlyStaff = await callRoute("post", "/rules", {
      body: {
        Name: "Escalate-only test",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        OffsetDays: 0,
        EscalateAfterDays: 7,
        NotifyBookingOwner: false,
        Recipients: [{ Stage: "Escalate", UserId: 1 }],
        Channels: [{ Audience: "Staff", Channel: "Bell", Title: "Pending", Body: "{CustomerName}", IsActive: true }],
      },
    });
    expect(escalateOnlyStaff.status).toBe(400);
    expect(escalateOnlyStaff.body.error).toMatch(/someone to tell/i);

    const escalateWithoutStaffChannel = await callRoute("post", "/rules", {
      body: {
        Name: "No staff channel escalation",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        OffsetDays: 0,
        EscalateAfterDays: 7,
        NotifyBookingOwner: true,
        Recipients: [{ Stage: "Escalate", UserId: 1 }],
        Channels: [{ Audience: "Customer", Channel: "SMS", Body: "Pay {Amount}", IsActive: true }],
      },
    });
    expect(escalateWithoutStaffChannel.status).toBe(400);
    expect(escalateWithoutStaffChannel.body.error).toMatch(/Staff Bell/i);
  });

  it("PUT /pauses/:id validates live state and future date, updating active pauses", async () => {
    mockPauseRow = { BookingId: 42, EndedAt: "2026-12-01T10:00:00Z" };
    const endedRes = await callRoute("put", "/pauses/:id", {
      params: { id: "5" },
      body: { Reason: "Extended hold", PausedUntil: "2026-12-20" },
    });
    expect(endedRes.status).toBe(400);

    mockPauseRow = { BookingId: 42, EndedAt: null };
    const pastRes = await callRoute("put", "/pauses/:id", {
      params: { id: "5" },
      body: { Reason: "Extended hold", PausedUntil: "2026-12-05" },
    });
    expect(pastRes.status).toBe(400);

    const okRes = await callRoute("put", "/pauses/:id", {
      params: { id: "5" },
      body: { Reason: "Confirmed payment on 20th", PausedUntil: "2026-12-20" },
    });
    expect(okRes.status).toBe(200);
    expect(mockAudits.some((a) => a.action === "Pause updated")).toBe(true);
  });

  it("POST /run forwards optional bypassHours flag to runReminders", async () => {
    const res = await callRoute("post", "/run", { body: { bypassHours: true } });
    expect(res.status).toBe(200);
    expect(mockRunReminders).toHaveBeenCalledWith({ ruleId: null, bypassHours: true });
  });

  it("GET /live and GET /log reject malformed IDs or dates with clean 400", async () => {
    const badLive = await callRoute("get", "/live", { query: { bookingId: "abc" } });
    expect(badLive.status).toBe(400);
    expect(badLive.body.error).toMatch(/Invalid booking/i);

    const badLog = await callRoute("get", "/log", { query: { from: "not-a-date" } });
    expect(badLog.status).toBe(400);
    expect(badLog.body.error).toMatch(/Invalid from date/i);
  });

  it("POST /pauses rejects duplicate overlapping live pauses with 409", async () => {
    mockOverlapPause = true;
    const res = await callRoute("post", "/pauses", {
      body: { BookingId: 42, Reason: "Already paused" },
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already has an active pause/i);
  });

  it("POST /test-send catches provider exceptions per channel instead of returning 500", async () => {
    mockSendViaProvider.mockRejectedValueOnce(new Error("SMTP connection refused"));
    const res = await callRoute("post", "/test-send", {
      body: {
        name: "Test",
        channels: [{ Audience: "Customer", Channel: "Email", Title: "Hello", Body: "Test body", IsActive: true }],
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toMatchObject({ channel: "Email", status: "Failed", detail: "SMTP connection refused" });
  });

  it("GET /log supports status=Problems filter and GET /options exposes projectScoped", async () => {
    const logRes = await callRoute("get", "/log", { query: { status: "Problems", projectId: "2" } });
    expect(logRes.status).toBe(200);
    expect(mockLastSql).toContain("l.Status IN (N'Failed', N'NotSent')");
    expect(mockLastSql).toContain("b.ProjectId = @pid");

    const optRes = await callRoute("get", "/options");
    expect(optRes.status).toBe(200);
    expect(optRes.body.projectScoped).toBe(false);
  });

  it("DELETE /situations/:key protects system conditions and deletes custom conditions", async () => {
    const sysRes = await callRoute("delete", "/situations/:key", { params: { key: "bookingPayment" } });
    expect(sysRes.status).toBe(409);

    const customRes = await callRoute("delete", "/situations/:key", { params: { key: "custom_check" } });
    expect(customRes.status).toBe(200);
    expect(customRes.body.success).toBe(true);
  });

  it("POST /rules validates and saves multi-routine user-wise schedules with UpToDays", async () => {
    const badUpTo = await callRoute("post", "/rules", {
      body: {
        Name: "Booking payment routines",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        Routines: [
          {
            Label: "Customer follow-up",
            TargetType: "Customer",
            OffsetDays: 5,
            RepeatEveryDays: 2,
            UpToDays: 3,
            Channels: [{ Audience: "Customer", Channel: "SMS", Body: "Dear {CustomerName}, pay {Amount}", IsActive: true }],
          },
        ],
      },
    });
    expect(badUpTo.status).toBe(400);
    expect(badUpTo.body.error).toMatch(/Up to day.*earlier than start day/i);

    const okRes = await callRoute("post", "/rules", {
      body: {
        Name: "Booking payment multi-routine",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        Routines: [
          {
            Label: "Customer every 3d",
            TargetType: "Customer",
            OffsetDays: 0,
            RepeatEveryDays: 3,
            UpToDays: 14,
            Channels: [{ Audience: "Customer", Channel: "App", Title: "Payment pending", Body: "Pay {Amount} for {BookingNo}", IsActive: true }],
          },
          {
            Label: "Tagged team daily",
            TargetType: "UsersRoles",
            ConnectedRoles: ["BookingOwner"],
            UserIds: [1],
            OffsetDays: 1,
            RepeatEveryDays: 1,
            UpToDays: 30,
            Channels: [{ Audience: "Staff", Channel: "Bell", Title: "Follow up {BookingNo}", Body: "{CustomerName} owes {Amount}", IsActive: true }],
          },
        ],
      },
    });
    expect(okRes.status).toBe(201);
    expect(okRes.body.id).toBe(77);
  });

  it("POST /rules rejects invalid routine edge cases (all disabled, missing staff target, unknown placeholder, WhatsApp lang)", async () => {
    const allOff = await callRoute("post", "/rules", {
      body: {
        Name: "Disabled routines",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        Routines: [
          {
            Label: "Off",
            TargetType: "Customer",
            IsActive: false,
            Channels: [{ Audience: "Customer", Channel: "SMS", Body: "Pay {Amount}", IsActive: true }],
          },
        ],
      },
    });
    expect(allOff.status).toBe(400);
    expect(allOff.body.error).toMatch(/Enable at least one reminder routine/i);

    const noStaffTarget = await callRoute("post", "/rules", {
      body: {
        Name: "No staff recipient",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        Routines: [
          {
            Label: "Team alert",
            TargetType: "UsersRoles",
            Channels: [{ Audience: "Staff", Channel: "Bell", Title: "Pay", Body: "{CustomerName}", IsActive: true }],
          },
        ],
      },
    });
    expect(noStaffTarget.status).toBe(400);
    expect(noStaffTarget.body.error).toMatch(/role, user, or record contact/i);

    const badField = await callRoute("post", "/rules", {
      body: {
        Name: "Bad field",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        Routines: [
          {
            Label: "Cust",
            TargetType: "Customer",
            Channels: [{ Audience: "Customer", Channel: "SMS", Body: "Hello {NonExistentTag}", IsActive: true }],
          },
        ],
      },
    });
    expect(badField.status).toBe(400);
    expect(badField.body.error).toContain("{NonExistentTag}");

    const waMissingLang = await callRoute("post", "/rules", {
      body: {
        Name: "WA lang",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        Routines: [
          {
            Label: "Cust WA",
            TargetType: "Customer",
            Channels: [{ Audience: "Customer", Channel: "WhatsApp", Body: "Pay {Amount}", TemplateName: "pay_tpl", IsActive: true }],
          },
        ],
      },
    });
    expect(waMissingLang.status).toBe(400);
    expect(waMissingLang.body.error).toMatch(/language code/i);
  });

  it("GET /live aggregates non-Escalation stages (R1/R2) for multi-routine rules", async () => {
    mockLiveRows = [{ RuleId: 10, BookingId: 5, ReminderNo: 4, RemindersSent: 3 }];
    const res = await callRoute("get", "/live", { query: { ruleId: "10" } });
    expect(res.status).toBe(200);
    expect(mockLastSql).toContain("l.Stage <> N'Escalate'");
    expect(res.body.rows[0].ReminderNo).toBe(4);
  });

  it("POST /rules accepts pre-due-date negative UpToDays when UpToDays >= OffsetDays and supports per-routine On/Off", async () => {
    const res = await callRoute("post", "/rules", {
      body: {
        Name: "Pre-due reminder",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        Routines: [
          {
            Label: "Early nudge",
            TargetType: "Customer",
            OffsetDays: -7,
            RepeatEveryDays: 2,
            UpToDays: -1,
            IsActive: true,
            Channels: [{ Audience: "Customer", Channel: "SMS", Body: "Due soon: {Amount} for {BookingNo}", IsActive: true }],
          },
          {
            Label: "Paused escalation",
            TargetType: "UsersRoles",
            ConnectedRoles: ["BookingOwner"],
            OffsetDays: 3,
            RepeatEveryDays: 1,
            IsActive: false,
            Channels: [{ Audience: "Staff", Channel: "Bell", Title: "Pending", Body: "{CustomerName}", IsActive: true }],
          },
        ],
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.id).toBe(77);
  });

  it("GET /scheduler exposes auto-scheduler telemetry and GET /compose passes optional ruleId", async () => {
    const sched = await callRoute("get", "/scheduler");
    expect(sched.status).toBe(200);
    expect(sched.body).toMatchObject({ active: true, intervalMs: 3600000, lastRunTrigger: "auto" });

    mockComposeForBooking.mockResolvedValueOnce({
      booking: { id: 42, bookingNo: "BK-0042", customer: "Ramesh Kumar", project: "Skyline", unit: "A-204", status: "Booked" },
      contact: { mobile: "9876543210", email: "ramesh@test.com" },
      facts: {},
      channels: ["App", "SMS", "WhatsApp", "Email"],
      suggestions: [],
      recent: [],
    });
    const comp = await callRoute("get", "/compose", { query: { bookingId: "42", ruleId: "10" } });
    expect(comp.status).toBe(200);
    expect(mockComposeForBooking).toHaveBeenCalledWith(42, { includeRuleId: 10 });
  });

  it("POST /rules keeps EscalateAfterDays null when Routine 2 uses negative pre-due offset", async () => {
    const res = await callRoute("post", "/rules", {
      body: {
        Name: "Negative R2 offset",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        Routines: [
          {
            Label: "Cust",
            TargetType: "Customer",
            OffsetDays: 0,
            Channels: [{ Audience: "Customer", Channel: "App", Title: "Pay", Body: "Hi {CustomerName}" }],
          },
          {
            Label: "Pre-due Staff",
            TargetType: "UsersRoles",
            ConnectedRoles: ["BookingOwner"],
            OffsetDays: -3,
            Channels: [{ Audience: "Staff", Channel: "Bell", Title: "Pre", Body: "{BookingNo}" }],
          },
        ],
      },
    });
    expect(res.status).toBe(201);
    expect(mockInsertedParams.esc).toBeNull();
  });

  it("POST /check and POST /test-send mark non-mutating responses with X-Changes-Nothing: 1", async () => {
    const previewRes = await callRoute("post", "/check", {
      body: {
        Name: "Dry preview",
        Situation: "bookingPayment",
        StartFrom: "BookingDate",
        Routines: [
          { Label: "Cust", TargetType: "Customer", OffsetDays: 0, Channels: [{ Audience: "Customer", Channel: "App", Title: "Pay", Body: "{CustomerName}" }] },
        ],
      },
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers["X-Changes-Nothing"]).toBe("1");

    const { isLookup } = require("../middleware/activityAudit");
    expect(isLookup({ originalUrl: "/api/crm/reminders/check", body: {} })).toBe(true);
    expect(isLookup({ originalUrl: "/api/crm/reminders/check", body: { authorize: true } })).toBe(false);
    expect(isLookup({ originalUrl: "/api/crm/reminders/situations/test", body: {} })).toBe(true);
  });
});
