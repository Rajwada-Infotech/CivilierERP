// Follow-up recurring tasks: India-time periods, the period generator, the update and correction rules.
jest.mock("../services/notify", () => ({ emitNotification: jest.fn(async () => {}) }));
jest.mock("../db", () => ({ sql: require("mssql") }));

const fr = require("../services/followupRecurring");
const { emitNotification } = require("../services/notify");

// A pool whose queries are answered by `answer(text, inputs)`; every call is recorded.
function fakePool(answer) {
  const calls = [];
  return {
    calls,
    request() {
      const inputs = {};
      const req = {
        input: (k, _t, v) => { inputs[k] = v; return req; },
        query: async (text) => { calls.push({ text, inputs: { ...inputs } }); return answer(text, inputs) || { recordset: [], rowsAffected: [0] }; },
      };
      return req;
    },
  };
}
// 2026-12-04 is a Friday; 10:00 India time is 04:30 UTC.
const at = (ymd, hh = 10, mm = 0) => new Date(Date.UTC(...ymd.split("-").map((n, i) => (i === 1 ? n - 1 : +n)), hh, mm) - 330 * 60000);

describe("periods in India time", () => {
  test("a day, a Monday-to-Sunday week, a calendar month", () => {
    expect(fr.periodFor("Daily", "2026-12-04")).toEqual({ start: "2026-12-04", end: "2026-12-04" });
    expect(fr.periodFor("Weekly", "2026-12-04")).toEqual({ start: "2026-11-30", end: "2026-12-06" });
    expect(fr.periodFor("Weekly", "2026-12-06")).toEqual({ start: "2026-11-30", end: "2026-12-06" }); // a Sunday ends its week
    expect(fr.periodFor("Weekly", "2026-11-30")).toEqual({ start: "2026-11-30", end: "2026-12-06" });
    expect(fr.periodFor("Monthly", "2026-12-04")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(fr.periodFor("Monthly", "2028-02-10")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
  });

  test("today is India's date: 11 pm UTC on the 3rd is already the 4th in India", () => {
    expect(fr.istToday(new Date(Date.UTC(2026, 11, 3, 23, 0)))).toBe("2026-12-04");
    expect(fr.istToday(new Date(Date.UTC(2026, 11, 3, 18, 0)))).toBe("2026-12-03");
  });

  test("labels", () => {
    expect(fr.periodLabel("Daily", "2026-12-04", "2026-12-04")).toBe("4 Dec");
    expect(fr.periodLabel("Weekly", "2026-11-30", "2026-12-06")).toBe("30 Nov – 6 Dec");
    expect(fr.periodLabel("Monthly", "2026-12-01", "2026-12-31")).toBe("Dec 2026");
  });

  test("the ends-soon reminder: a day at 5 pm, a week on Saturday, a month two days before its end", () => {
    expect(fr.dueReminderAt("Daily", { start: "2026-12-04", end: "2026-12-04" })).toEqual(at("2026-12-04", 17));
    expect(fr.dueReminderAt("Weekly", { start: "2026-11-30", end: "2026-12-06" })).toEqual(at("2026-12-05", 10));
    expect(fr.dueReminderAt("Monthly", { start: "2026-12-01", end: "2026-12-31" })).toEqual(at("2026-12-29", 10));
  });
});

describe("period generator", () => {
  const task = (over) => ({ Id: 7, Frequency: "Daily", AssigneeId: 3, StartDate: new Date("2026-12-01T00:00:00Z"), EndDate: null,
    CreatedAt: at("2026-12-04", 9), LastStart: null, ...over });
  const run = async (t, now) => {
    const pool = fakePool((text) => (/FROM dbo\.FollowUpRecurringTask t/.test(text) ? { recordset: [t] } : { recordset: [], rowsAffected: [1] }));
    await fr.generateEntries(pool, { now });
    return pool.calls.filter((c) => /INSERT INTO dbo\.FollowUpRecurringEntry/.test(c.text)).map((c) => `${c.inputs.PeriodStart}..${c.inputs.PeriodEnd}`);
  };

  test("a task set up with a past start opens the current period, not a run of missed ones", async () => {
    expect(await run(task(), at("2026-12-04", 11))).toEqual(["2026-12-04..2026-12-04"]);
  });

  test("catches up the days after the last one opened (server was down)", async () => {
    expect(await run(task({ LastStart: new Date("2026-12-04T00:00:00Z") }), at("2026-12-07", 1)))
      .toEqual(["2026-12-05..2026-12-05", "2026-12-06..2026-12-06", "2026-12-07..2026-12-07"]);
  });

  test("a future start opens nothing until it comes", async () => {
    expect(await run(task({ StartDate: new Date("2026-12-10T00:00:00Z") }), at("2026-12-04"))).toEqual([]);
    expect(await run(task({ StartDate: new Date("2026-12-10T00:00:00Z") }), at("2026-12-10"))).toEqual(["2026-12-10..2026-12-10"]);
  });

  test("weekly and monthly open their calendar period; nothing past the end date", async () => {
    expect(await run(task({ Frequency: "Weekly" }), at("2026-12-04"))).toEqual(["2026-11-30..2026-12-06"]);
    expect(await run(task({ Frequency: "Monthly" }), at("2026-12-04"))).toEqual(["2026-12-01..2026-12-31"]);
    expect(await run(task({ LastStart: new Date("2026-12-04T00:00:00Z"), EndDate: new Date("2026-12-05T00:00:00Z") }), at("2026-12-07")))
      .toEqual(["2026-12-05..2026-12-05"]);
  });
});

describe("the update", () => {
  const PHOTO = "data:image/jpeg;base64,/9j/AAAA";
  const entry = (over) => ({ Id: 5, AssigneeId: 3, Status: "Pending", PeriodStart: new Date("2026-12-04T00:00:00Z"), PeriodEnd: new Date("2026-12-04T00:00:00Z"), ...over });
  const poolFor = (e) => fakePool((text) => (/^\s*SELECT Id, AssigneeId, Status/.test(text) ? { recordset: [e] } : { recordset: [], rowsAffected: [1] }));
  const submit = (pool, over = {}) => fr.submitUpdate(pool, { entryId: 5, userId: 3, text: "Slab poured", photo: PHOTO, now: at("2026-12-04", 15), ...over });

  test("the assignee posts it with a live photo inside the period; the bell's reminders are marked read", async () => {
    const pool = poolFor(entry());
    await submit(pool);
    expect(pool.calls.some((c) => /SET Status = @Status/.test(c.text) && c.inputs.Status === "Updated")).toBe(true);
    expect(pool.calls.some((c) => /UPDATE dbo\.SaNotification SET IsRead = 1/.test(c.text))).toBe(true);
  });

  test("refused without a photo, from someone else, after the period, twice", async () => {
    await expect(submit(poolFor(entry()), { photo: null })).rejects.toThrow(/live photo/);
    await expect(submit(poolFor(entry()), { photo: "https://x/y.jpg" })).rejects.toThrow(/live photo/);
    await expect(submit(poolFor(entry()), { text: "  " })).rejects.toThrow(/Write the update/);
    await expect(submit(poolFor(entry()), { userId: 9 })).rejects.toMatchObject({ status: 403 });
    await expect(submit(poolFor(entry()), { now: at("2026-12-05", 0, 30) })).rejects.toThrow(/ended/);
    await expect(submit(poolFor(entry({ Status: "Missing" })))).rejects.toThrow(/Missing/);
    await expect(submit(poolFor(entry({ Status: "Updated" })))).rejects.toMatchObject({ status: 409 });
  });
});

describe("closing and correcting", () => {
  test("ended Pending entries become Missing as of India's date", async () => {
    const pool = fakePool(() => ({ recordset: [], rowsAffected: [2] }));
    expect(await fr.closeEndedEntries(pool, { now: at("2026-12-05", 0, 10) })).toBe(2);
    expect(pool.calls[0].text).toMatch(/SET Status = N'Missing', MissedMarkedAt = @Now\s+WHERE Status = N'Pending' AND PeriodEnd < @Today/);
    expect(pool.calls[0].inputs.Today).toBe("2026-12-05");
  });

  test("a Missing entry is corrected with a reason, never removed", async () => {
    const pool = fakePool(() => ({ recordset: [], rowsAffected: [1] }));
    await expect(fr.correctMissing(pool, { entryId: 5, userId: 1, note: "" })).rejects.toThrow(/reason/);
    await fr.correctMissing(pool, { entryId: 5, userId: 1, note: "Site closed for the holiday" });
    const q = pool.calls[pool.calls.length - 1].text;
    expect(q).toMatch(/UPDATE dbo\.FollowUpRecurringEntry/);
    expect(q).toMatch(/WHERE Id = @Id AND Status = N'Missing' AND CorrectedAt IS NULL/);
    expect(q).not.toMatch(/DELETE/);
  });
});

describe("reminders", () => {
  const row = (over) => ({ Id: 5, AssigneeId: 3, PeriodStart: new Date("2026-12-04T00:00:00Z"), PeriodEnd: new Date("2026-12-04T00:00:00Z"),
    Status: "Pending", OpenReminderAt: null, DueReminderAt: null, MissedNoticeAt: null, Title: "Site photo", Frequency: "Daily", ...over });
  const remind = async (r, now) => {
    emitNotification.mockClear();
    const pool = fakePool((text) => (/FROM dbo\.FollowUpRecurringEntry e\s+JOIN/.test(text) ? { recordset: [r] } : { recordset: [], rowsAffected: [1] }));
    await fr.sendReminders(pool, { now });
    return emitNotification.mock.calls.map((c) => c[3]);
  };

  test("the opening reminder from 9 am, to the bell and the Follow-up app", async () => {
    expect(await remind(row(), at("2026-12-04", 8))).toEqual([]);
    expect(await remind(row(), at("2026-12-04", 9, 5))).toEqual(["Update due: Site photo"]);
    expect(emitNotification.mock.calls[0][6]).toBe("followup_entry");
    expect(emitNotification.mock.calls[0][7]).toEqual({ push: true, apps: ["follow-up"] });
  });

  test("again before the period ends if still pending, then a note once it is Missing", async () => {
    expect(await remind(row({ OpenReminderAt: at("2026-12-04", 9) }), at("2026-12-04", 16))).toEqual([]);
    expect(await remind(row({ OpenReminderAt: at("2026-12-04", 9) }), at("2026-12-04", 17, 1))).toEqual(["Still pending: Site photo"]);
    expect(await remind(row({ Status: "Missing" }), at("2026-12-05", 0, 10))).toEqual(["Missed: Site photo"]);
  });
});
