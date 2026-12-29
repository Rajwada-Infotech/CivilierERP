// Same rules as backend/utils/nameCase.js (the server applies them again on save); see there for the examples.
const SHORT = new Set(("HR IT MD CEO CFO COO CTO GM DGM AGM QA QC MEP HVAC BLRO BLLRO DLRO LRO ADSR DSR ARA SDO SDLRO KMC HMC NKDA HIDCO WBSEDCL " +
  "SBI HDFC ICICI PNB UCO IDBI IDFC RBI BOI BOB HSBC RBL LIC HUF LLP II III IV VI VII VIII IX").split(" "));
const ROMAN = new Set(["II", "III", "IV", "VI", "VII", "VIII"]);
const SMALL = new Set(["of", "and", "the", "in", "at", "for", "to", "by"]);
const COMPANY = /\b(ltd|limited|pvt|private|llp|bank|company|corporation|enterprises?|infotech|realtech|developers?|builders?|group|trust|society|authority|govt|government)\b/i;
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’]*/gu;

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
const isUpper = (w: string) => w === w.toUpperCase() && w !== w.toLowerCase();
const isLower = (w: string) => w === w.toLowerCase() && w !== w.toUpperCase();
/** Sumit, O'Brien, D'Souza, McDonald; "owner's" keeps its small s. */
function word(w: string) {
  if (/^Ma?c[A-Z][a-z]+$/.test(w)) return w;
  return w.split(/(['’])/).map((p, i) => (i && p.length < 2 ? p.toLowerCase() : cap(p))).join("");
}
const relation = (s: string) => s.replace(/\b([sdwc])\/o\b/gi, (_, a: string) => `${a.toUpperCase()}/o`);

export function titleName(v: string): string {
  if (typeof v !== "string" || !v.trim()) return v;
  const s = v.trim().replace(/\s+/g, " ");
  const shout = isUpper(s) && /\s/.test(s);
  const company = COMPANY.test(s);
  return relation(s.replace(WORD, (w, at) => {
    const up = w.toUpperCase();
    if (SHORT.has(up)) return up;
    if (at > 0 && SMALL.has(w.toLowerCase()) && (shout || isLower(w))) return w.toLowerCase();
    if (/^(pvt|ltd)$/i.test(w)) return cap(w);
    if (isLower(w)) return word(w);
    if (!isUpper(w) || w.length < 2 || /\d/.test(w)) return w;
    if (company && w.length <= 3) return w;
    return shout || w.length > 4 ? word(w) : w;
  }));
}

export function personName(v: string): string {
  if (typeof v !== "string" || !v.trim()) return v;
  return v.trim().replace(/\s+/g, " ").split(/(,\s*)/).map((part) => (
    COMPANY.test(part) ? titleName(part) : relation(part.replace(WORD, (w) => (ROMAN.has(w) ? w : word(w))))
  )).join("");
}

