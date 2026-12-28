// Salary Structure formula engine -- shared by the Salary Structure routes
// (validate/calculate/activate), Employee Salary Details, and Payroll Run.
// Backend-authoritative on purpose: the frontend Preview Calculator and the
// real Payroll Run both call through here, so they can never drift apart.
//
// Grammar (recursive descent):
//   expr    := term (('+' | '-') term)*
//   term    := unary (('*' | '/') unary)*
//   unary   := '-' unary | postfix
//   postfix := primary ('%')*          -- N% means N/100, so "BASIC * 40%"
//   primary := NUMBER | IDENT | '(' expr ')'

const RESERVED_KEYWORDS = [
  "CTC",
  "ANNUAL_CTC",
  "MONTHLY_CTC",
  "GROSS",
  "NET",
  "TOTAL_EARNINGS",
  "TOTAL_DEDUCTION",
  "TOTAL_EMPLOYER_CONTRIBUTION",
];
const RESERVED_SET = new Set(RESERVED_KEYWORDS);

const COMPONENT_TYPES = ["Earning", "Deduction", "Employer Contribution", "Informational"];
const CALCULATION_TYPES = ["Fixed", "Percentage", "Formula"];
const ROUNDING_RULES = ["None", "Nearest", "Up", "Down"];

class FormulaError extends Error {}

// ---------------------------------------------------------------------------
// Tokenizer + parser
// ---------------------------------------------------------------------------

function tokenize(text) {
  const tokens = [];
  let i = 0;
  const s = text || "";
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      const raw = s.slice(i, j);
      if (!/^\d+(\.\d+)?$/.test(raw)) throw new FormulaError(`Invalid number "${raw}"`);
      tokens.push({ type: "NUMBER", value: Number(raw) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_]/.test(s[j])) j++;
      tokens.push({ type: "IDENT", value: s.slice(i, j).toUpperCase() });
      i = j;
      continue;
    }
    if ("+-*/()%".includes(c)) {
      tokens.push({ type: c });
      i++;
      continue;
    }
    throw new FormulaError(`Unexpected character "${c}"`);
  }
  return tokens;
}

function parseFormula(text) {
  const tokens = tokenize(text);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parsePrimary() {
    const tok = peek();
    if (!tok) throw new FormulaError("Missing operand");
    if (tok.type === "NUMBER") {
      next();
      return { kind: "number", value: tok.value };
    }
    if (tok.type === "IDENT") {
      next();
      return { kind: "ident", name: tok.value };
    }
    if (tok.type === "(") {
      next();
      const inner = parseExpr();
      if (!peek() || peek().type !== ")") throw new FormulaError("Missing closing parenthesis");
      next();
      return inner;
    }
    throw new FormulaError(`Unexpected token "${tok.type}"`);
  }

  function parsePostfix() {
    let node = parsePrimary();
    while (peek() && peek().type === "%") {
      next();
      node = { kind: "percent", operand: node };
    }
    return node;
  }

  function parseUnary() {
    if (peek() && peek().type === "-") {
      next();
      return { kind: "neg", operand: parseUnary() };
    }
    return parsePostfix();
  }

  function parseTerm() {
    let node = parseUnary();
    while (peek() && (peek().type === "*" || peek().type === "/")) {
      const op = next().type;
      const right = parseUnary();
      node = { kind: "binary", op, left: node, right };
    }
    return node;
  }

  function parseExpr() {
    let node = parseTerm();
    while (peek() && (peek().type === "+" || peek().type === "-")) {
      const op = next().type;
      const right = parseTerm();
      node = { kind: "binary", op, left: node, right };
    }
    return node;
  }

  if (!tokens.length) throw new FormulaError("Formula is empty");
  const ast = parseExpr();
  if (pos !== tokens.length) throw new FormulaError(`Unexpected token near position ${pos}`);
  return ast;
}

function extractIdentifiers(ast, out) {
  const set = out || new Set();
  if (!ast) return set;
  if (ast.kind === "ident") set.add(ast.name);
  else if (ast.kind === "neg" || ast.kind === "percent") extractIdentifiers(ast.operand, set);
  else if (ast.kind === "binary") {
    extractIdentifiers(ast.left, set);
    extractIdentifiers(ast.right, set);
  }
  return set;
}

function evalAst(ast, scope) {
  switch (ast.kind) {
    case "number":
      return ast.value;
    case "ident": {
      if (!(ast.name in scope)) throw new FormulaError(`Unknown identifier "${ast.name}"`);
      return scope[ast.name];
    }
    case "neg":
      return -evalAst(ast.operand, scope);
    case "percent":
      return evalAst(ast.operand, scope) / 100;
    case "binary": {
      const l = evalAst(ast.left, scope);
      const r = evalAst(ast.right, scope);
      if (ast.op === "+") return l + r;
      if (ast.op === "-") return l - r;
      if (ast.op === "*") return l * r;
      if (ast.op === "/") {
        if (r === 0) throw new FormulaError("Division by zero");
        return l / r;
      }
      throw new FormulaError(`Unknown operator "${ast.op}"`);
    }
    default:
      throw new FormulaError("Malformed formula");
  }
}

// ---------------------------------------------------------------------------
// Structure-level formula derivation
// ---------------------------------------------------------------------------

// Every line, regardless of CalculationType, reduces to a formula string so
// the rest of the engine (dependency graph, evaluator) only has one code
// path. Percentage lines auto-generate "BASE * PCT %" so the user never
// types the underlying arithmetic (spec 3B).
function lineFormulaText(line) {
  if (line.CalculationType === "Fixed") return null; // literal, no identifiers
  if (line.CalculationType === "Percentage") {
    const base = (line.CalculationBase || "").trim();
    if (!base) return null;
    return `${base} * ${line.Percentage} %`;
  }
  if (line.CalculationType === "Formula") return (line.Formula || "").trim() || null;
  return null;
}

function round(value, rule) {
  if (rule === "Nearest") return Math.round(value);
  if (rule === "Up") return Math.ceil(value);
  if (rule === "Down") return Math.floor(value);
  return value;
}

function clamp(value, min, max) {
  let v = value;
  if (min != null && v < min) v = min;
  if (max != null && v > max) v = max;
  return v;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

// A deduction is money taken out of the employee's pay: it always reduces the net salary, and it is never part of
// gross or CTC, whatever the In Gross / In CTC / In Net flags on the line say (a line saved with the wrong flags
// used to add the deduction to gross and leave net unchanged).
const isDeduction = (l) => l.HeadType === "Deduction";
const inGross = (l) => l.IncludeInGross && !isDeduction(l);

// The totals a formula may use, and the lines each one adds up.
const TOTALS = {
  GROSS: inGross,
  NET: (l) => inGross(l) || isDeduction(l), // deductions count as minus
  TOTAL_EARNINGS: (l) => l.HeadType === "Earning",
  TOTAL_DEDUCTION: isDeduction,
  TOTAL_EMPLOYER_CONTRIBUTION: (l) => l.HeadType === "Employer Contribution" && l.IncludeInCTC,
};

// lines: array of { DeductionAdditionId, HeadCode, HeadName, HeadType, HeadActive,
//   CalculationType, CalculationBase, Percentage, Amount, Formula, MinAmount,
//   MaxAmount, RoundingRule, IsBalancing, IsActive }
function validateStructure(lines) {
  const errors = [];
  const codeToLine = new Map();
  const seenHeads = new Set();
  let balancingCount = 0;

  for (const line of lines) {
    if (seenHeads.has(line.DeductionAdditionId)) {
      errors.push({ message: `Duplicate Salary Head: ${line.HeadName}` });
    }
    seenHeads.add(line.DeductionAdditionId);
    if (line.HeadCode) codeToLine.set(line.HeadCode.toUpperCase(), line);
    if (line.IsBalancing) balancingCount++;

    if (!CALCULATION_TYPES.includes(line.CalculationType)) {
      errors.push({ message: `${line.HeadName}: invalid Calculation Type "${line.CalculationType}"` });
      continue;
    }
    if (line.RoundingRule && !ROUNDING_RULES.includes(line.RoundingRule)) {
      errors.push({ message: `${line.HeadName}: invalid Rounding Rule "${line.RoundingRule}"` });
    }
    if (!line.HeadActive) {
      errors.push({ message: `${line.HeadName} is inactive and cannot be used in a Salary Structure` });
    }

    if (line.CalculationType === "Fixed") {
      if (line.Amount == null || !Number.isFinite(Number(line.Amount))) {
        errors.push({ message: `${line.HeadName}: Fixed Amount is required` });
      }
    }
    if (line.CalculationType === "Percentage") {
      const pct = Number(line.Percentage);
      if (line.Percentage == null || !Number.isFinite(pct) || pct < 0) {
        errors.push({ message: `${line.HeadName}: invalid percentage` });
      }
      if (!line.CalculationBase) {
        errors.push({ message: `${line.HeadName}: Calculation Base is required for Percentage type` });
      }
    }
    if (line.CalculationType === "Formula" && !(line.Formula || "").trim()) {
      errors.push({ message: `${line.HeadName}: Formula is required` });
    }
  }

  if (balancingCount > 1) {
    errors.push({ message: "Only one Salary Head can be configured as the balancing component" });
  }

  // Parse formulas + collect identifier references
  const lineRefs = new Map(); // line -> Set<head codes referenced>
  const lineTotals = new Map(); // line -> totals (GROSS, NET, …) referenced
  for (const line of lines) {
    const formulaText = lineFormulaText(line);
    if (!formulaText) continue;
    let ast;
    try {
      ast = parseFormula(formulaText);
    } catch (err) {
      errors.push({ message: `${line.HeadName}: ${err.message}` });
      continue;
    }
    const idents = extractIdentifiers(ast);
    const refs = new Set();
    lineTotals.set(line, [...idents].filter((i) => TOTALS[i]));
    for (const ident of idents) {
      if (RESERVED_SET.has(ident)) continue;
      const target = codeToLine.get(ident);
      if (!target) {
        errors.push({ message: `${line.HeadName}: formula references unknown Salary Head "${ident}"` });
        continue;
      }
      if (!target.HeadActive) {
        errors.push({ message: `${line.HeadName}: formula references inactive Salary Head "${ident}"` });
      }
      if (target.IsBalancing) {
        errors.push({ message: `${line.HeadName}: cannot reference the balancing component "${ident}" -- it is computed last` });
        continue;
      }
      refs.add(ident);
    }
    lineRefs.set(line, refs);
  }

  // Also validate Percentage CalculationBase references.
  for (const line of lines) {
    if (line.CalculationType !== "Percentage" || !line.CalculationBase) continue;
    const base = line.CalculationBase.toUpperCase();
    if (RESERVED_SET.has(base)) continue;
    const target = codeToLine.get(base);
    if (!target) {
      errors.push({ message: `${line.HeadName}: invalid Calculation Base "${line.CalculationBase}"` });
    } else if (!target.HeadActive) {
      errors.push({ message: `${line.HeadName}: Calculation Base "${line.CalculationBase}" is inactive` });
    } else if (target.IsBalancing) {
      errors.push({ message: `${line.HeadName}: cannot use balancing component "${line.CalculationBase}" as a Calculation Base` });
    }
  }

  // Dependency graph + cycle detection (DFS). A total (GROSS, NET, …) depends on every line it adds up, and the
  // balancing line on every other CTC line, so each line is computed only after the figures it reads.
  const deps = new Map();
  const reported = new Set();
  for (const line of lines) {
    const set = new Set();
    if (line.IsBalancing) {
      for (const l of lines) if (l !== line && l.IsActive && l.IncludeInCTC && !isDeduction(l)) set.add(l);
    } else {
      for (const code of lineRefs.get(line) || []) set.add(codeToLine.get(code));
      for (const word of lineTotals.get(line) || []) {
        const parts = lines.filter((l) => l.IsActive && TOTALS[word](l));
        if (parts.includes(line)) {
          errors.push({ message: `${line.HeadName}: can't be calculated from ${word}, because ${word} already includes it. Use CTC or other heads instead.` });
          reported.add(line);
        }
        for (const l of parts) if (l !== line) set.add(l);
      }
    }
    deps.set(line, set);
  }

  const order = [];
  const graphErrors = new Set();
  const state = new Map(); // line -> 1 visiting, 2 done
  function visit(line) {
    state.set(line, 1);
    for (const target of deps.get(line)) {
      if (state.get(target) === 1) {
        if (!reported.has(line) && !reported.has(target)) graphErrors.add(`Circular dependency detected between ${line.HeadName} and ${target.HeadName}.`);
      } else if (!state.has(target)) visit(target);
    }
    state.set(line, 2);
    order.push(line);
  }
  for (const line of lines) if (line.IsActive && !state.has(line)) visit(line);
  for (const msg of graphErrors) errors.push({ message: msg });

  return { errors, valid: errors.length === 0, order };
}

// ---------------------------------------------------------------------------
// Calculation
// ---------------------------------------------------------------------------

function describeCalculation(line) {
  if (line.IsBalancing) return "Balance";
  if (line.CalculationType === "Fixed") return `Fixed ₹${Number(line.Amount || 0).toLocaleString("en-IN")}`;
  if (line.CalculationType === "Percentage") return `${line.Percentage}% of ${line.CalculationBase}`;
  if (line.CalculationType === "Formula") return line.Formula || "";
  return "";
}

// testCtc + ctcFrequency describe the CTC being tested (Preview) or the
// employee's actual CTC (real calculation) -- same function either way.
//
// proration (0–1): the part of the month the person was employed. Earnings are worked out for the full month and then
// scaled; percentage / formula deductions and contributions follow the scaled earnings; fixed ones stay as they are.
// totals.FullMonthGross / CTCVariance are always the full-month figures.
function calculateStructure(lines, testCtc, ctcFrequency, structureFrequency, { proration = 1 } = {}) {
  const validation = validateStructure(lines);
  if (!validation.valid) {
    return { errors: validation.errors, valid: false, lines: [], totals: null };
  }

  const annualCtc = ctcFrequency === "Annual" ? Number(testCtc) : Number(testCtc) * 12;
  const monthlyCtc = ctcFrequency === "Annual" ? Number(testCtc) / 12 : Number(testCtc);
  // CTC keyword follows the *structure's* configured frequency, matching
  // both the generic "BASIC = CTC * 40 / 100" examples (spec 8) and the
  // explicit MONTHLY_CTC form used in the spec 5 worked example.
  const targetCtc = structureFrequency === "Annual" ? annualCtc : monthlyCtc;

  const active = lines.filter((l) => l.IsActive);
  const sum = (results, pred) => active.filter(pred).reduce((acc, l) => acc + (results.get(l) || 0), 0);
  const total = (results, word) => (word === "NET" ? sum(results, inGross) - sum(results, isDeduction) : sum(results, TOTALS[word]));

  // One pass over the lines in dependency order. full = the full-month results when prorating.
  function compute(factor, full) {
    const results = new Map(); // line -> amount
    const errors = [];
    const scope = { CTC: targetCtc * factor, ANNUAL_CTC: annualCtc * factor, MONTHLY_CTC: monthlyCtc * factor };
    for (const line of validation.order) {
      if (line.IsBalancing && !line.IsActive) continue;
      let amount = 0;
      try {
        if (full && (line.HeadType === "Earning" || line.IsBalancing)) {
          amount = round(full.get(line) * factor, line.RoundingRule);
        } else {
          if (line.IsBalancing) amount = targetCtc - sum(results, (l) => l !== line && l.IncludeInCTC && !isDeduction(l));
          else if (line.CalculationType === "Fixed") amount = Number(line.Amount || 0);
          else {
            const ast = parseFormula(lineFormulaText(line));
            const totals = {};
            for (const i of extractIdentifiers(ast)) if (TOTALS[i]) totals[i] = total(results, i);
            amount = evalAst(ast, { ...scope, ...totals });
          }
          amount = clamp(amount, line.MinAmount != null ? Number(line.MinAmount) : null, line.MaxAmount != null ? Number(line.MaxAmount) : null);
          amount = round(amount, line.RoundingRule);
        }
      } catch (err) {
        errors.push({ message: `${line.HeadName}: ${err.message}` });
      }
      results.set(line, amount);
      const code = (line.HeadCode || "").toUpperCase();
      if (!RESERVED_SET.has(code)) scope[code] = amount;
    }
    return { results, errors };
  }

  const fullRun = compute(1, null);
  if (fullRun.errors.length) return { errors: fullRun.errors, valid: false, lines: [], totals: null };
  const partial = proration < 1 ? compute(Math.max(0, proration), fullRun.results) : fullRun;
  if (partial.errors.length) return { errors: partial.errors, valid: false, lines: [], totals: null };
  const { results } = partial;

  const isCtc = (l) => l.IncludeInCTC && !isDeduction(l);
  const gross = total(results, "GROSS");
  const totalEmployeeDeduction = total(results, "TOTAL_DEDUCTION");
  const totalEmployerContribution = total(results, "TOTAL_EMPLOYER_CONTRIBUTION");
  const totalCtc = sum(results, isCtc);
  const netSalary = gross - totalEmployeeDeduction;
  const fullMonthGross = total(fullRun.results, "GROSS");
  const ctcVariance = sum(fullRun.results, isCtc) - targetCtc;

  const computedLines = lines
    .filter((l) => l.IsActive)
    .sort((a, b) => (a.Sequence || 0) - (b.Sequence || 0))
    .map((l) => ({
      DeductionAdditionId: l.DeductionAdditionId,
      HeadCode: l.HeadCode,
      HeadName: l.HeadName,
      HeadType: l.HeadType,
      Calculation: describeCalculation(l),
      Amount: Math.round((results.get(l) || 0) * 100) / 100,
    }));

  return {
    valid: true,
    errors: [],
    lines: computedLines,
    totals: {
      AnnualCTC: Math.round(annualCtc * 100) / 100,
      MonthlyCTC: Math.round(monthlyCtc * 100) / 100,
      GrossSalary: Math.round(gross * 100) / 100,
      TotalEmployeeDeduction: Math.round(totalEmployeeDeduction * 100) / 100,
      NetSalary: Math.round(netSalary * 100) / 100,
      TotalEmployerContribution: Math.round(totalEmployerContribution * 100) / 100,
      TotalCTC: Math.round(totalCtc * 100) / 100,
      FullMonthGross: Math.round(fullMonthGross * 100) / 100,
      // What the structure adds up to minus the employee's CTC, for a full period (0 = they match).
      CTCVariance: Math.round(ctcVariance * 100) / 100,
    },
  };
}

// Does the structure add up to the employee's CTC? Up to ₹1 a line is rounding. null = yes; else { over, message }.
function ctcMismatch(result, structureFrequency) {
  if (!result.valid) return null;
  const diff = result.totals.CTCVariance;
  if (Math.abs(diff) <= Math.max(1, result.lines.length)) return null;
  const inr = (n) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const ctc = structureFrequency === "Annual" ? result.totals.AnnualCTC : result.totals.MonthlyCTC;
  return { over: diff > 0, message: `The salary structure adds up to ${inr(ctc + diff)} but the CTC is ${inr(ctc)} (${inr(Math.abs(diff))} ${diff > 0 ? "more" : "less"}).` };
}

// Picks the SalaryStructure row for `code` whose EffectiveFrom..EffectiveTo
// window covers `asOfDate`, among Active rows -- shared by Employee Salary
// Details and Payroll Run so both resolve the same way (spec 16).
function pickStructureVersion(rows, asOfDate) {
  const date = asOfDate instanceof Date ? asOfDate : new Date(asOfDate);
  const candidates = rows.filter((r) => {
    if (!r.IsActive) return false;
    const from = r.EffectiveFrom ? new Date(r.EffectiveFrom) : null;
    const to = r.EffectiveTo ? new Date(r.EffectiveTo) : null;
    if (from && date < from) return false;
    if (to && date > to) return false;
    return true;
  });
  if (!candidates.length) return null;
  candidates.sort((a, b) => (b.Version || 0) - (a.Version || 0));
  return candidates[0];
}

module.exports = {
  RESERVED_KEYWORDS,
  RESERVED_SET,
  COMPONENT_TYPES,
  CALCULATION_TYPES,
  ROUNDING_RULES,
  FormulaError,
  parseFormula,
  evalAst,
  lineFormulaText,
  validateStructure,
  ctcMismatch,
  calculateStructure,
  pickStructureVersion,
};
