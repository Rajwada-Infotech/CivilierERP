// ── Plain-language form checks ───────────────────────────────────────────────
// A failed body check used to answer "Validation failed" (or "poId: Too small: expected number to be >0"), and most
// screens show the server's `error` as-is. Each problem is now written as one sentence naming the field the way the
// form names it, and saying what to do: "Select a Purchase Order.", "Item 2: Received Quantity is required."
const WORDS = {
  po: "Purchase Order", grn: "GRN", mr: "Material Request", uom: "Unit", gst: "GST", gstin: "GSTIN", pan: "PAN",
  tds: "TDS", hsn: "HSN", sac: "SAC", ifsc: "IFSC", qty: "Quantity", amt: "Amount", no: "No.", doc: "Document",
  fin: "Financial", crm: "CRM", emi: "EMI", noc: "NOC", rera: "RERA", url: "URL", dob: "Date of Birth",
};
const IDS_PICKED = /Id$|ID$/; // a field ending in Id is chosen from a list, so the person "selects" it
const labelOf = (key) => {
  const raw = String(key);
  const base = raw.replace(IDS_PICKED, "") || raw;
  return base
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => WORDS[w.toLowerCase()] || w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
};
const whereOf = (path) => {
  // ["grnItems", 1, "receivedQty"] → { where: "Item 2", field: "receivedQty" }
  const keys = path.filter((p) => typeof p === "string");
  const rowIdx = path.findIndex((p) => typeof p === "number");
  const field = keys.length ? keys[keys.length - 1] : null;
  // a row is named by the list's last word, singular: grnItems → "Item 2", paymentLines → "Line 3"
  const listWord = rowIdx > 0 ? labelOf(String(path[rowIdx - 1])).split(" ").pop().replace(/ies$/, "y").replace(/s$/, "") : "Row";
  const row = rowIdx >= 0 ? `${listWord} ${path[rowIdx] + 1}` : "";
  return { field, row };
};
// zod's own wording starts with these; a schema's custom message ("Supplier is required") is already for people.
const ZOD_DEFAULT = /^(Invalid input|Invalid option|Invalid string|Invalid|Too small|Too big|Expected|Required|Unrecognized)/;
const sentenceFor = (issue) => {
  // "a list OR text" fields fail as a union: report the list branch's own first problem (row and field named).
  if (issue.code === "invalid_union" && Array.isArray(issue.errors)) {
    const inner = issue.errors.find((branch) => branch.some((i) => i.path?.length)) || issue.errors[0] || [];
    if (inner[0]) return sentenceFor({ ...inner[0], path: [...(issue.path || []), ...(inner[0].path || [])] });
  }
  const { field, row } = whereOf(issue.path || []);
  const prefix = row ? `${row}: ` : "";
  if (issue.message && !ZOD_DEFAULT.test(issue.message)) return prefix + issue.message.replace(/\.?$/, ".");
  const label = field ? labelOf(field) : "This form";
  const picked = field && IDS_PICKED.test(field);
  const missing = /received (undefined|null)/.test(issue.message || "");
  let s;
  switch (issue.code) {
    case "invalid_type":
      s = missing
        ? (picked ? `Select a ${label}` : `${label} is required`)
        : issue.expected === "number" ? `${label} must be a number`
        : issue.expected === "array" ? `${label} must be a list`
        : issue.expected === "boolean" ? `${label} must be Yes or No`
        : `${label} is not in the right format`;
      break;
    case "too_small":
      if (issue.origin === "array") s = issue.minimum <= 1 ? `Add at least one ${label.replace(/s$/, "")}` : `Add at least ${issue.minimum} ${label}`;
      else if (issue.origin === "string") s = issue.minimum <= 1 ? `${label} is required` : `${label} must be at least ${issue.minimum} characters`;
      else if (picked && Number(issue.minimum) === 0) s = `Select a ${label}`;
      else s = Number(issue.minimum) === 0 && !issue.inclusive ? `${label} must be more than 0` : `${label} must be at least ${issue.minimum}`;
      break;
    case "too_big":
      if (issue.origin === "string") s = `${label} is too long — keep it within ${issue.maximum} characters`;
      else if (issue.origin === "array") s = `${label} can have at most ${issue.maximum} entries`;
      else s = `${label} cannot be more than ${issue.maximum}`;
      break;
    case "invalid_value":
      s = Array.isArray(issue.values) && issue.values.length <= 6
        ? `${label} must be one of: ${issue.values.join(", ")}`
        : `Choose a valid ${label}`;
      break;
    case "invalid_format":
      s = issue.format === "email" ? `${label} is not a valid email address`
        : /date/i.test(issue.format || "") ? `${label} is not a valid date`
        : `${label} is not in the right format`;
      break;
    case "unrecognized_keys":
      s = `This form sent fields the server does not accept (${(issue.keys || []).join(", ")})`;
      break;
    default:
      s = `${label} is not valid`;
  }
  return `${prefix}${s}.`;
};

const validateBody = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);

  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.length ? issue.path.join(".") : "body",
      message: sentenceFor(issue),
    }));
    const unique = [...new Set(details.map((d) => d.message))];
    const summary = unique.length === 1
      ? unique[0]
      : `${unique.length} things to correct: ${unique.slice(0, 4).join(" ")}${unique.length > 4 ? ` …and ${unique.length - 4} more.` : ""}`;

    return res.status(400).json({
      error: summary,
      message: summary,
      details,
    });
  }

  req.body = result.data;
  next();
};

/**
 * Safely parse a URL param or query string value to a non-negative integer.
 * Returns null for NaN, negative numbers, and non-numeric strings.
 *
 * 0 is accepted as valid — a handful of tables in this database (CrmBooking,
 * CrmCustomer, ParkingMaster, and others — see migrations 441/449/450) have
 * a real row at Id 0 from a historical identity-seed corruption, so
 * rejecting 0 here made those rows permanently unreachable through any
 * route using this helper, no matter what downstream code assumed. Callers
 * must check the result with `=== null` / `== null`, NOT `!id` — a valid
 * parsed id of 0 is falsy in JS and `!id` would reject it exactly the same
 * bug this fixes.
 *
 * @example
 *   const id = parseId(req.params.id);
 *   if (id === null) return res.status(400).json({ error: "Invalid id" });
 */
const parseId = (value) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/**
 * Express middleware factory that validates req.params[paramName] (default "id")
 * is a positive integer and attaches the parsed value to req.parsedId.
 * Rejects with 400 before the route handler runs.
 *
 * @example
 *   router.get("/:id", requireId(), async (req, res) => {
 *     const id = req.parsedId; // guaranteed positive integer
 *   });
 *
 *   router.delete("/:attachId", requireId("attachId"), async (req, res) => {
 *     const id = req.parsedId;
 *   });
 */
const requireId = (paramName = "id") => (req, res, next) => {
  const id = parseId(req.params[paramName]);
  if (id === null) {
    return res.status(400).json({ error: `Invalid ${paramName}: must be a non-negative integer` });
  }
  req.parsedId = id;
  next();
};

// ── Plain-language server failures ───────────────────────────────────────────
// Route catch blocks answer 500 with a catch-all ("An internal error occurred. Please try again later.") or with the
// raw technical text (a SQL Server message, "Cannot read properties of undefined…"), and screens show `error` as-is.
// Every 5xx reply passes through here once: a deliberate message (a business rule thrown on purpose) is kept; a
// catch-all or technical one is rewritten to say what failed — from the request's own action and record — and what
// the person can do. The original text stays in the server log (and, outside production, in `detail`).
const CATCH_ALL = /^(an internal error occurred|internal server error|server error|something went wrong|request failed|unexpected error|error|failed|permission check error)\b/i;
const TECHNICAL = /(RequestError|ConnectionError|TransactionError|PreparedStatementError|Invalid (object|column) name|Must declare the scalar|Incorrect syntax|Conversion failed|Error converting|Operand type clash|Ambiguous column|multi-part identifier|Arithmetic overflow|String or binary data would be truncated|Cannot insert (the value NULL|duplicate key)|Violation of (PRIMARY|UNIQUE) KEY|conflicted with the (FOREIGN KEY|REFERENCE|CHECK) constraint|deadlock|Timeout|ETIMEOUT|ECONN|ESOCKET|ELOGIN|Cannot read propert|is not a function|is not defined|is not iterable|Unexpected token|undefined|null value|SQL|sql|stack|at .+\.js:\d+)/;
const SPECIFIC = [
  [/Violation of (PRIMARY|UNIQUE) KEY|Cannot insert duplicate key/i, (w) => `This ${w.thing} already exists — another record has the same details. Change the repeated value and save again.`],
  [/conflicted with the (REFERENCE|FOREIGN KEY) constraint/i, (w) => w.method === "DELETE"
    ? `This ${w.thing} is still used by other records, so it can't be deleted. Remove or change those records first.`
    : `One of the chosen entries no longer exists or is inactive. Reopen the form, choose it again, and save.`],
  [/conflicted with the CHECK constraint/i, (w) => `One of the values for this ${w.thing} is outside what's allowed. Check the amounts and dates, then save again.`],
  [/Cannot insert the value NULL/i, (w) => `A required detail of this ${w.thing} is missing. Fill every required field and save again.`],
  [/String or binary data would be truncated/i, (w) => `One of the texts for this ${w.thing} is too long. Shorten it and save again.`],
  [/Arithmetic overflow|Conversion failed|Error converting/i, (w) => `A number or date for this ${w.thing} is not in a form the system can store. Check the amounts and dates and save again.`],
  [/deadlock/i, (w) => `Someone else was changing this ${w.thing} at the same moment. Nothing was saved — please ${w.verb === "load" ? "refresh" : "save again"}.`],
  [/Timeout|ETIMEOUT/i, (w) => `The server took too long to ${w.verb} ${w.the}. Please try again in a minute.`],
  [/ECONN|ESOCKET|ELOGIN|ConnectionError/i, () => `The server can't reach the database right now. Please try again in a minute; if it keeps happening, tell your admin.`],
];
const ACTION_WORDS = new Set(["approve", "reject", "submit", "cancel", "send", "verify", "confirm", "post", "close", "reopen", "freeze", "unfreeze", "withdraw", "execute", "register", "upload", "import", "export", "generate", "issue", "complete", "assign", "restore", "archive", "publish", "resend", "regenerate", "recalculate", "sync", "allocate", "settle", "refund", "transfer", "convert", "duplicate", "release", "hold", "lock", "unlock"]);
const ACRONYMS = new Set(["grn", "grns", "po", "pos", "mr", "mrs", "noc", "nocs", "gst", "tds", "emi", "emis", "rera", "boq", "boqs", "dpr", "dprs", "oc", "cc", "kyc", "pan", "gl", "hr", "sla", "url"]);
const words = (slug) => String(slug || "").replace(/^crm-|^afs-/i, "").replace(/[-_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()
  .replace(/\s+(master|masters|list|register)$/, "").trim()
  .split(/\s+/).map((t) => (ACRONYMS.has(t) ? t.replace(/s$/, "").toUpperCase() + (t.endsWith("s") && t.length > 2 && !["gst", "tds"].includes(t) ? "s" : "") : t)).join(" ");
const singular = (w) => /[A-Z]s$/.test(w) ? w.slice(0, -1) : w.replace(/ies$/, "y").replace(/(ss|sh|ch|x)es$/, "$1").replace(/([^s])s$/, "$1");
const situationOf = (req) => {
  const base = words(String(req.baseUrl || "").replace(/^\/api\/?/, "").split("/").pop()) || "record";
  const parts = String(req.path || "").split("/").filter(Boolean);
  const byId = parts.some((p) => /^\d+$/.test(p));
  const last = parts[parts.length - 1] || "";
  const action = ACTION_WORDS.has(last.toLowerCase()) ? last.toLowerCase() : null;
  const sub = !action && last && !/^\d+$/.test(last) ? words(last) : null;
  const one = singular(base);
  const method = req.method;
  const verb = action || (method === "GET" ? (byId && !sub ? "open" : "load") : method === "DELETE" ? "delete" : "save");
  const the = sub ? `the ${sub}${byId ? ` of this ${one}` : ""}` : method === "GET" && !byId ? `the ${base}` : `this ${one}`;
  return { method, verb, the, thing: sub && method !== "GET" ? sub : one };
};
const sayFailure = (w) => {
  const step = w.verb === "load" || w.verb === "open" ? "Refresh the page and try again" : "Try again in a moment";
  const verbText = { load: "load", open: "open", save: "save", delete: "delete" }[w.verb] || w.verb;
  return `Couldn't ${verbText} ${w.the} — the server hit a problem. ${step}; if it keeps happening, tell your admin.`;
};
const plainServerErrors = (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 500 && body && typeof body === "object" && !Array.isArray(body)) {
      const key = typeof body.error === "string" ? "error" : typeof body.message === "string" ? "message" : null;
      const said = key ? body[key].trim() : "";
      if (!said || CATCH_ALL.test(said) || TECHNICAL.test(said)) {
        const w = situationOf(req);
        const hit = SPECIFIC.find(([re]) => re.test(said));
        const text = hit ? hit[1](w) : sayFailure(w);
        body = { ...body, error: text, ...(key === "message" || body.message ? { message: text } : {}), ...(process.env.NODE_ENV !== "production" && said ? { detail: said } : {}) };
      }
    }
    return json(body);
  };
  next();
};

module.exports = { validateBody, parseId, requireId, plainServerErrors, situationOf, sayFailure };
