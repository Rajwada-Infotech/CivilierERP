"use strict";

const express = require("express");
const request = require("supertest");

// ── In-memory stand-in for the database side ──────────────────────────────────────────────────────────────────────
const mockMem = { library: [], runs: new Map(), nextId: 1 };
const vaultLib = require("../services/scriptVault");

jest.mock("../services/scriptConsoleStore", () => {
  const mockVault = require("../services/scriptVault");
  return {
  listLibrary: async (encKey) => mockMem.library.map((r) => ({ id: r.id, name: r.name, description: r.description, script: mockVault.decrypt(encKey, r.script) ?? "", env: JSON.parse(mockVault.decrypt(encKey, r.env) ?? "[]") })),
  saveLibrary: async (encKey, { id, name, description, script, env }) => {
    const row = { id: id || mockMem.nextId++, name, description, script: mockVault.encrypt(encKey, script), env: mockVault.encrypt(encKey, JSON.stringify(env || [])) };
    mockMem.library = [...mockMem.library.filter((r) => r.id !== row.id), row];
    return row.id;
  },
  deleteLibrary: async (id) => { const n = mockMem.library.length; mockMem.library = mockMem.library.filter((r) => r.id !== id); return mockMem.library.length < n; },
  insertRun: async (encKey, run) => { mockMem.runs.set(run.id, { runId: run.id, script: mockVault.encrypt(encKey, run.script), status: "running", user: run.user }); },
  finishRun: async (encKey, run, output) => { Object.assign(mockMem.runs.get(run.id), { status: run.status, exitCode: run.exitCode, output: mockVault.encrypt(encKey, output) }); },
  markInterrupted: async () => {},
  listRuns: async () => [...mockMem.runs.values()].map((r) => ({ RunId: r.runId, Status: r.status })),
  getRun: async (encKey, id) => { const r = mockMem.runs.get(id); return r ? { runId: id, status: r.status, script: mockVault.decrypt(encKey, r.script), output: mockVault.decrypt(encKey, r.output) ?? "" } : null; },
};
});

// The route reaches db.js through the maintenance gate; db.js needs backend/.env, which GitHub's runner doesn't have.
jest.mock("../db", () => ({ getPool: () => { throw new Error("no database in this test"); }, sql: {} }));
jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/rateLimiter", () => () => (_req, _res, next) => next());

const scriptRoutes = require("../routes/scriptConsole");

const app = express();
app.use(express.json());
// Stand-in for the auth middleware: role and sign-in token come from headers.
app.use((req, _res, next) => {
  req.user = { userId: Number(req.headers["x-uid"] || 1), email: "boss@x.in", role: req.headers["x-role"] || "super_admin" };
  req.token = req.headers["x-token"] || "token-A";
  next();
});
app.use("/api/script-console", scriptRoutes);
const as = (role, token = "token-A", uid = 1) => ({ "x-role": role, "x-token": token, "x-uid": String(uid) });
const api = (method, path, headers = as("super_admin")) => request(app)[method](`/api/script-console${path}`).set(headers);

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";
beforeEach(() => { mockMem.library = []; mockMem.runs.clear(); });

describe("encryption at rest", () => {
  test("AES-256-GCM with the server's key: round trip; another key or a changed byte gives nothing", () => {
    const a = vaultLib.serverEncKey();
    const b = require("crypto").randomBytes(32);
    const blob = vaultLib.encrypt(a, "SELECT * FROM secrets");
    expect(blob).not.toContain("SELECT");
    expect(vaultLib.decrypt(a, blob)).toBe("SELECT * FROM secrets");
    expect(vaultLib.decrypt(b, blob)).toBeNull();
    const tampered = blob.slice(0, -3) + (blob.endsWith("AAA") ? "BBB" : "AAA");
    expect(vaultLib.decrypt(a, tampered)).toBeNull();
    expect(vaultLib.encrypt(a, "x")).not.toBe(vaultLib.encrypt(a, "x")); // fresh IV every time
  });
});

describe("who can get in", () => {
  test("anyone but a super admin is refused on every route", async () => {
    for (const role of ["admin", "dba", "director", "user", "Branch Manager"]) {
      for (const [m, p] of [["get", "/status"], ["get", "/library"], ["post", "/library"], ["get", "/history"], ["post", "/run"], ["get", "/runs/abc"]]) {
        expect((await api(m, p, as(role)).send({ script: "console.log(1)" })).status).toBe(403);
      }
    }
  });

  test("a super admin gets straight in, with no key, and saved scripts are kept encrypted", async () => {
    expect((await api("get", "/status")).status).toBe(200);
    const res = await api("post", "/library").send({ name: "JV fix", script: "console.log('db password is hunter2')", env: [{ key: "APPLY", value: "1" }] });
    expect(res.status).toBe(201);
    expect(JSON.stringify(mockMem.library)).not.toContain("hunter2");
    expect((await api("get", "/library")).body[0]).toMatchObject({ name: "JV fix", script: "console.log('db password is hunter2')", env: [{ key: "APPLY", value: "1" }] });
    expect((await api("post", "/library").send({ name: "", script: "x" })).status).toBe(400);
  });
});

describe("running", () => {
  const finish = async (id) => {
    for (let i = 0; i < 100; i++) {
      const r = (await api("get", `/runs/${id}`)).body;
      if (r.status !== "running") return r;
      await new Promise((r2) => setTimeout(r2, 50));
    }
    throw new Error("run did not finish");
  };

  test("a script runs like `node -`, with the given variables, and its output and result are kept encrypted", async () => {
    const res = await api("post", "/run").send({ script: "console.log(6 * 7, process.env.APPLY, require('path').basename(process.cwd()));", env: [{ key: "APPLY", value: "yes" }] });
    expect(res.status).toBe(202);
    const done = await finish(res.body.id);
    expect(done.status).toBe("done");
    expect(done.exitCode).toBe(0);
    expect(done.chunks.map((c) => c.t).join("")).toContain("42 yes backend");
    await new Promise((r) => setTimeout(r, 100));
    expect(JSON.stringify([...mockMem.runs.values()])).not.toContain("process.env.APPLY");           // the script is not stored in the clear
    const saved = (await api("get", `/history/${res.body.id}`)).body;
    expect(saved.script).toContain("process.env.APPLY");
    expect(saved.output).toContain("42 yes");
  });

  test("a failing script is 'failed' with its exit code and stderr; a bad variable name is refused", async () => {
    const res = await api("post", "/run").send({ script: "console.error('boom'); process.exit(3);" });
    const done = await finish(res.body.id);
    expect(done).toMatchObject({ status: "failed", exitCode: 3 });
    expect(done.chunks.some((c) => c.s === "e" && c.t.includes("boom"))).toBe(true);
    expect((await api("post", "/run").send({ script: "1", env: [{ key: "BAD NAME", value: "x" }] })).status).toBe(400);
    expect((await api("post", "/run").send({ script: "   " })).status).toBe(400);
  });

  test("terminal colour codes in the output are removed, so the page never shows [32mINFO[39m", async () => {
    const runner = require("../services/scriptRunner");
    expect(runner.stripAnsi("\u001b[32mINFO\u001b[39m ok \u001b[90m{\"a\":1}\u001b[39m")).toBe("INFO ok {\"a\":1}");
    const res = await api("post", "/run").send({ script: "console.log('\\u001b[32mINFO\\u001b[39m coloured line');" });
    const done = await finish(res.body.id);
    const text = done.chunks.map((c) => c.t).join("");
    expect(text).toContain("INFO coloured line");
    expect(text).not.toMatch(/\u001b|\[32m/);
  });

  test("one run at a time, and a running script can be stopped", async () => {
    const first = await api("post", "/run").send({ script: "setInterval(() => {}, 1000);" });
    expect(first.status).toBe(202);
    expect((await api("post", "/run").send({ script: "console.log(1)" })).status).toBe(409);
    expect((await api("post", `/runs/${first.body.id}/kill`)).status).toBe(200);
    expect((await finish(first.body.id)).status).toBe("killed");
    expect((await api("post", "/run").send({ script: "console.log(2)" })).status).toBe(202);
  });
});
