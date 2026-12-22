"use strict";
/**
 * Server-side paging for list APIs. A request without `page` gets the whole list as before (exports, older screens);
 * with `?page=1&pageSize=20&q=…&sort=…&dir=asc|desc` it gets { rows, total, page, pageSize }.
 *
 *   pageOf(query)                 → null (no paging asked) | { page, pageSize, offset, q, sort, dir }
 *   sliceRows(rows, p, opts)      → page a list already built in JS (search over `searchKeys`, sort by p.sort)
 *   sqlPage(p, sortMap, def)      → { order, offset, fetch } pieces for an OFFSET / FETCH query (sort column whitelisted)
 */
const SIZES = [10, 20, 50, 100, 200];

function pageOf(query = {}) {
  if (query.page === undefined || query.page === "") return null;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const size = parseInt(query.pageSize, 10);
  const pageSize = SIZES.includes(size) ? size : 20;
  const dir = String(query.dir || "").toLowerCase() === "desc" ? "desc" : "asc";
  return { page, pageSize, offset: (page - 1) * pageSize, q: String(query.q || "").trim().toLowerCase().slice(0, 100), sort: query.sort ? String(query.sort).slice(0, 60) : null, dir };
}

/** Search, sort and cut one page out of rows built in JS. `searchKeys`: fields searched; `sortable`: allowed sort fields. */
function sliceRows(rows, p, { searchKeys = [], sortable = null } = {}) {
  let list = rows;
  if (p.q) list = list.filter((r) => searchKeys.some((k) => String(r[k] ?? "").toLowerCase().includes(p.q)));
  if (p.sort && (!sortable || sortable.includes(p.sort))) {
    const k = p.sort, m = p.dir === "desc" ? -1 : 1;
    list = [...list].sort((a, b) => {
      const x = a[k], y = b[k];
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * m;
    });
  }
  return { rows: list.slice(p.offset, p.offset + p.pageSize), total: list.length, page: p.page, pageSize: p.pageSize };
}

/** ORDER BY / OFFSET / FETCH for SQL. `sortMap` maps API sort keys to SQL expressions (whitelist). */
function sqlPage(p, sortMap, defaultOrder) {
  const col = p.sort && sortMap[p.sort];
  return { order: col ? `${col} ${p.dir === "desc" ? "DESC" : "ASC"}` : defaultOrder, offset: p.offset, fetch: p.pageSize };
}

/**
 * Middleware for list routes that build the whole list: with ?page it sends one page instead
 * ({ rows, total, page, pageSize, counts }). Search covers every text / number field; sort keys match field names
 * ignoring case (camelCase from the screen, PascalCase from SQL); ?status=active|inactive filters on IsActive.
 * Put it BEFORE cache(): the cache keeps the full list and each page is cut from it.
 */
function pageable({ arrays = null, summary = null } = {}) {
  return (req, res, next) => {
    const p = pageOf(req.query);
    if (!p) return next();
    const send = res.json.bind(res);
    res.json = (body) => {
      // An object holding lists (e.g. { profile: [], claims: [] }): page the one named by ?kind, send every list's size
      // in `totals`, and the others empty. `summary(list)` adds figures counted over the whole chosen list.
      if (arrays && body && !Array.isArray(body) && res.statusCode < 400) {
        const kind = arrays.includes(String(req.query.kind)) ? String(req.query.kind) : arrays[0];
        const totals = Object.fromEntries(arrays.map((k) => [k, Array.isArray(body[k]) ? body[k].length : 0]));
        const list = Array.isArray(body[kind]) ? body[kind] : [];
        const searched = p.q ? list.filter((r) => JSON.stringify(Object.values(r)).toLowerCase().includes(p.q)) : list;
        const out = sliceRows(searched, p);
        const rest = Object.fromEntries(arrays.filter((k) => k !== kind).map((k) => [k, []]));
        return send({ ...body, ...rest, [kind]: out.rows, kind, totals, total: out.total, page: out.page, pageSize: out.pageSize, ...(summary ? { summary: summary(list) } : {}) });
      }
      if (!Array.isArray(body) || res.statusCode >= 400) return send(body);
      const keyOf = (row, k) => (k in row ? k : Object.keys(row).find((x) => x.toLowerCase() === k.toLowerCase()));
      const actKey = body.length ? keyOf(body[0], "isActive") : null;
      const isAct = (r) => r[actKey] === true || r[actKey] === 1;
      let list = p.q ? body.filter((r) => Object.values(r).some((v) => (typeof v === "string" || typeof v === "number") && String(v).toLowerCase().includes(p.q))) : body;
      // ?facet=Status → { value: count } over the searched list (before the f.* filters), for stage chips / stats.
      const facetKey = req.query.facet && list.length ? keyOf(list[0], String(req.query.facet)) : null;
      const facets = facetKey ? list.reduce((m, r) => { const v = String(r[facetKey] ?? ""); m[v] = (m[v] || 0) + 1; return m; }, {}) : undefined;
      // ?f.Field=value → exact match on that field (value compared as text).
      for (const [k, v] of Object.entries(req.query)) {
        if (!k.startsWith("f.") || !list.length) continue;
        const fk = keyOf(list[0], k.slice(2));
        if (fk) list = list.filter((r) => String(r[fk] ?? "") === String(v));
      }
      const counts = actKey ? { all: list.length, active: list.filter(isAct).length, inactive: list.filter((r) => !isAct(r)).length } : undefined;
      const st = String(req.query.status || "all");
      if (actKey && st === "active") list = list.filter(isAct);
      else if (actKey && st === "inactive") list = list.filter((r) => !isAct(r));
      const sortKey = p.sort && list.length ? keyOf(list[0], p.sort) : null;
      return send({ ...sliceRows(list, { ...p, sort: sortKey }), counts, facets, all: body.length });
    };
    next();
  };
}

module.exports = { pageOf, sliceRows, sqlPage, pageable, SIZES };
