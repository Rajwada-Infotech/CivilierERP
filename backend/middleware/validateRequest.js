// ── Plain-language form checks ───────────────────────────────────────────────
// A failed body check used to answer "Validation failed" (or "poId: Too small: expected number to be >0"), and most
// screens show the server's `error` as-is. Each problem is now written as one sentence naming the field the way the
// form names it, and saying what to do: "Select a Purchase Order.", "Item 2: Received Quantity is required."
const WORDS = {
  po: "Purchase Order", grn: "GRN", mr: "Material Request", uom: "Unit", gst: "GST", gstin: "GSTIN", pan: "PAN",
  tds: "TDS", hsn: "HSN", sac: "SAC", ifsc: "IFSC", qty: "Quantity", amt: "Amount", no: "Number", jv: "Journal Voucher", doc: "Document",
  fin: "Financial", crm: "CRM", cert: "Certificate", qty2: "Quantity", emi: "EMI", noc: "NOC", rera: "RERA", url: "URL", dob: "Date of Birth",
};
const IDS_PICKED = /Id$|ID$/; // a field ending in Id is chosen from a list, so the person "selects" it
// "Select a supplier.", "Select an item." — the article follows the sound; acronyms (GRN, PO) keep their capitals.
const selectText = (label) => {
  const words = label.split(" ").map((w) => (/^[A-Z0-9.]{2,}$/.test(w) ? w : w.toLowerCase())).join(" ");
  return `Select ${/^[aeiou]/i.test(words) && !/^(u[a-z]|eu)/i.test(words) ? "an" : "a"} ${words}`;
};
const labelOf = (key) => {
  // a one-letter module prefix (ECompanyId, EDocDate in expense booking) is not part of the field's name
  const raw = String(key).replace(/^[A-Z](?=[A-Z][a-z])/, "");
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
        ? (picked ? selectText(label) : `${label} is required`)
        : issue.expected === "number" ? `${label} must be a number`
        : issue.expected === "array" ? `${label} must be a list`
        : issue.expected === "boolean" ? `${label} must be Yes or No`
        : `${label} is not in the right format`;
      break;
    case "too_small":
      if (issue.origin === "array") s = issue.minimum <= 1 ? `Add at least one ${label.replace(/s$/, "")}` : `Add at least ${issue.minimum} ${label}`;
      else if (issue.origin === "string") s = issue.minimum <= 1 ? `${label} is required` : `${label} must be at least ${issue.minimum} characters`;
      else if (picked && Number(issue.minimum) === 0) s = selectText(label);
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
// Terse refusals written for developers ("Invalid id", "Not found", "projectId is required", "Forbidden") are
// rephrased the same way; a refusal that already explains itself is left exactly as written.
const named = (raw) => labelOf(String(raw).replace(/\s+/g, "")).replace(/\bID\b/g, "").trim();
const sayRefusal = (status, said, w) => {
  const s = said.trim().replace(/\.$/, "");
  if (status === 401 && /^invalid credentials$/i.test(s))
    return "Incorrect e-mail or password. Please try again.";
  if (status === 401 && /^(user context missing|unauthori[sz]ed|no token|invalid token|token expired)$/i.test(s))
    return "Your session has ended. Sign in again to continue.";
  if (status === 403 && /^(forbidden|access denied|not allowed|permission denied)$/i.test(s))
    return `You don't have permission to ${w.verb} ${w.the}. Ask your admin for access if you need it.`;
  let m;
  if ((m = s.match(/^invalid ([a-z]+)?\s?_?id$/i)))
    return `This link points to a ${m[1] ? named(m[1]).toLowerCase() : w.thing} that doesn't exist. Go back to the list and open it again.`;
  if (/^not found$/i.test(s)) return `This ${w.thing} no longer exists — it may have been deleted. Refresh the list.`;
  if ((m = s.match(/^([A-Za-z][A-Za-z /-]{0,40}) not found$/)))
    return `This ${m[1].split(" ").map((w) => (/^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase())).join(" ")} no longer exists — it may have been deleted. Refresh the list.`;
  if ((m = s.match(/^([a-zA-Z]+(?:Id|ID))s? (?:is|are) required$/)))
    return `${selectText(named(m[1]))}.`;
  // "BankName is required", "ActualHandoverDate is required to complete a handover" → "Enter the bank name.",
  // "Pick the actual handover date to complete a handover."
  if ((m = s.match(/^((?:[a-z]+|[A-Z][a-z]+|[A-Z]{2,}(?=[A-Z][a-z]))(?:[A-Z][a-z0-9]*)+) (?:is|are) required( to .+)?$/))) {
    const label = named(m[1]).split(" ").map((x) => (/^[A-Z0-9.]{2,}$/.test(x) ? x : x.toLowerCase())).join(" ");
    return `${/date$/i.test(m[1]) ? "Pick" : "Enter"} the ${label}${m[2] || ""}.`;
  }
  if (/^no file (uploaded|provided|attached)$/i.test(s)) return "Choose a file to upload.";
  if (/^(invalid request|bad request|invalid input|invalid payload|invalid data)$/i.test(s) || /\bmust be (a )?booleans?$/i.test(s))
    return `This request to ${w.verb} ${w.the} was incomplete. Refresh the page and try again.`;
  // a workflow step asked of a record at the wrong stage: say its stage and what to do
  if ((m = s.match(/^Cannot [a-z -]+? (?:from|in) status '?([A-Za-z ]+?)'?$/i)) || (m = s.match(/^Cannot [a-z -]+? a [a-z ]+ in status '?([A-Za-z ]+?)'?$/i)))
    return `This ${w.thing}'s status is ${m[1].trim()}, so this step isn't available now. Refresh to see where it stands.`;
  if ((m = s.match(/^Already (approved|completed|confirmed|submitted|sent|paid|cancelled|closed|registered|executed)$/i)))
    return `This ${w.thing} is already ${m[1].toLowerCase()}. Refresh to see its latest state.`;
  if (/^admin access required$/i.test(s)) return "Only an admin can do this. Ask your admin if it needs doing.";
  if (/^invalid token\b/i.test(s)) return "Your session has ended. Sign in again to continue.";
  // dates and months sent in the wrong shape, or missing
  if (/^(date|from and to dates|from date and to date) (is|are) required$/i.test(s)) return /from/i.test(s) ? "Pick both the from and to dates." : "Pick the date.";
  if (/^date must be YYYY-MM-DD$/i.test(s)) return "The date isn't valid. Pick it again from the calendar.";
  if (/^month must be in YYYY-MM format$/i.test(s)) return "The month isn't valid. Pick it again.";
  // "Invalid employee", "Unknown party": the chosen record isn't there any more
  if ((m = s.match(/^(?:Invalid|Unknown) ([a-z][a-z ]{2,30})$/i)) && !/\b(id|token|request|input|data|payload|credentials)\b/i.test(m[1]))
    return /\b(mode|type|status|format|kind|option|value|term)$/i.test(m[1])
      ? `Choose a valid ${m[1].toLowerCase()}.` // a fixed choice, not a record that can disappear
      : `That ${m[1].toLowerCase()} isn't available any more. Refresh the page and choose it again.`;
  // lower-case field names and shapes come from the code, never from what the person typed
  if (/^[a-z]+(?: and [a-z]+)? (?:must be an? (?:array|object|list|number|string)|(?:is|are) required)$/.test(s) || /^Unknown action\b/i.test(s) || /^Invalid [a-z]+[A-Z]\w*(?:\/[a-z]+[A-Z]\w*)+$/.test(s))
    return `This request to ${w.verb} ${w.the} was incomplete. Refresh the page and try again.`;
  // a setup gap in Finance: name the ledger and who fixes it
  if ((m = s.match(/^(?:The )?(.+?) system ledger not configured(?: for (.+?))?$/i)))
    return `The ${m[1]} ledger${m[2] ? ` for ${m[2]}` : ""} isn't set up yet. Ask your accounts admin to set it in System Ledgers, then try again.`;
  if ((m = s.match(/^One or more required system ledgers \((.+)\) are not configured$/i)))
    return `These ledgers aren't set up yet: ${m[1]}. Ask your accounts admin to set them in System Ledgers, then try again.`;
  // only a broken request can trip these — code names, internal codes, several ids at once
  if (/^[a-z]+(?:[A-Z_][a-zA-Z]*)+ must be a number$/.test(s) || /^[a-z][a-zA-Z]* must be [A-Za-z]{2,4} or [A-Za-z]{2,4}\b/.test(s)
    || /^(?:Either )?[a-z]+[A-Z_][\w+]*(?:,| and| or) [\w+, ]*(?:is|are) required$/.test(s) || /^Valid [a-z]+[A-Z]\w* is required$/.test(s)
    || /^[A-Z]_[A-Za-z]+ is required$/.test(s) || /^(method not allowed|invalid no)$/i.test(s))
    return `This request to ${w.verb} ${w.the} was incomplete. Refresh the page and try again.`;
  // a message that opens with a code name ("ComputedAmount must be greater than 0") gets the field's own name
  if ((m = s.match(/^((?:[a-z]+|[A-Z][a-z]+)(?:[A-Z][a-z0-9]*)+)\b(.*)$/)) && !/\s/.test(m[1]))
    return `${named(m[1])}${m[2]}${/[.!?]$/.test(m[2]) ? "" : "."}`;
  return null;
};

const plainServerErrors = (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 400 && res.statusCode < 500 && body && typeof body === "object" && !Array.isArray(body)) {
      const key = typeof body.error === "string" ? "error" : typeof body.message === "string" ? "message" : null;
      const text = key ? sayRefusal(res.statusCode, body[key], situationOf(req)) : null;
      if (text) body = { ...body, [key]: text };
    }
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
