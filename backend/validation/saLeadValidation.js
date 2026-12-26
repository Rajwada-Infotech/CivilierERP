const { normalizePhone } = require("./phone");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function blankToNull(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed === "" ? null : trimmed;
}

// Indian mobiles as 10 digits; numbers from outside India with their country code — see validation/phone.js.
const normalizeMobile = (value, fieldName = "Mobile") => normalizePhone(value, fieldName);

function normalizeEmail(value) {
  const raw = blankToNull(value);
  if (!raw) return { value: null };
  const email = raw.toLowerCase();
  if (email.length > 200 || !EMAIL_RE.test(email)) {
    return { error: "Email must be a valid email address" };
  }
  return { value: email };
}

const budgetError = (min, max) =>
  (min && max && Number(min) > Number(max) ? "Budget From can't be more than Budget To" : null);

function normalizeSaLeadContactFields(input = {}) {
  const errors = [];
  const mobile = normalizeMobile(input.Mobile);
  const altMobile = normalizeMobile(input.AltMobile, "AltMobile");
  const email = normalizeEmail(input.Email);

  if (mobile.error) errors.push(mobile.error);
  if (altMobile.error) errors.push(altMobile.error);
  if (email.error) errors.push(email.error);
  const budget = budgetError(input.BudgetMin, input.BudgetMax);
  if (budget) errors.push(budget);

  return {
    value: {
      ...input,
      CustomerName: blankToNull(input.CustomerName),
      Mobile: mobile.value,
      AltMobile: altMobile.value,
      Email: email.value,
    },
    errors,
  };
}

/**
 * For an edit that keeps whatever isn't sent: a field in `clearable` sent blank is emptied.
 * set("Email", "@em") gives its part of the UPDATE; cleared holds the fields being emptied.
 */
function columnSetter(body, clearable) {
  const cleared = new Set(clearable.filter((key) => body[key] === null || body[key] === ""));
  return { cleared, set: (column, value) => (cleared.has(column) ? `${column} = NULL` : `${column} = ISNULL(${value}, ${column})`) };
}

module.exports = {
  budgetError,
  columnSetter,
  normalizeMobile,
  normalizeEmail,
  normalizeSaLeadContactFields,
};
