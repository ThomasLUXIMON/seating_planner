/*
 * SeatEngine — the Symbolic AI core of the classroom seating planner.
 *
 *  1. KNOWLEDGE REPRESENTATION
 *     - Facts   : students (name, behaviour level 1-4), seats (row, col, active?)
 *     - Relations: contact(a, b)  -> seats a and b are direct neighbours
 *                  gap(a, m, b)   -> a and b are aligned with exactly one seat m between them
 *     - Rules   : R1  contact(a,b) ∧ level(a)≥3 ∧ level(b)≥3            ⇒ +100 (catastrophe)
 *                 R2  gap(a,m,b) ∧ level(a)=4 ∧ level(b)=4 ∧ occupied(m) ⇒ +15  (risky)
 *                 R3  student on the bench (SAS)                       ⇒ ignored
 *                 R4  apart(a,b) ∧ contact(a,b)                        ⇒ +100 (teacher's rule:
 *                     "these two students must be separated", any level)
 *
 *  2. REASONING / SEARCH
 *     - Phase 1 : Constraint Satisfaction (backtracking + forward checking,
 *                 MRV variable ordering, least-constraining-value ordering).
 *                 "strict" mode forbids R1 and R2 patterns -> any solution has score 0.
 *     - Phase 2 : if strict fails, "relaxed" CSP (forbid R1 only).
 *     - Phase 3 : local search (simulated annealing over swaps/moves) to minimise
 *                 the remaining penalties when no perfect plan exists.
 *     - Every inference step is written to a trace so the result can be explained.
 *
 * Works in the browser (window.SeatEngine) and in Node (module.exports) for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SeatEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RULES = {
    contact: { id: 'R1', points: 100 },
    gap: { id: 'R2', points: 15 },
    apart: { id: 'R4', points: 100 },
  };
  const isDisruptive = (s) => !!s && s.level >= 3;

  /** Teacher rule "keep apart": list of [idA, idB] -> Map id -> Set(ids). */
  function makeApart(pairs) {
    const m = new Map();
    (pairs || []).forEach(([a, b]) => {
      if (!a || !b || a === b) return;
      if (!m.has(a)) m.set(a, new Set());
      if (!m.has(b)) m.set(b, new Set());
      m.get(a).add(b);
      m.get(b).add(a);
    });
    return m;
  }
  const mustApart = (apart, a, b) => !!(apart && a && b && apart.has(a.id) && apart.get(a.id).has(b.id));

  /* ---------- deterministic RNG (so tests are reproducible) ---------- */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /* ---------- knowledge base: room topology ---------- */
  function directions(diagonal) {
    const d = [[0, 1], [1, 0], [0, -1], [-1, 0]];
    if (diagonal) d.push([1, 1], [1, -1], [-1, 1], [-1, -1]);
    return d;
  }

  /**
   * Derive the relations contact(a,b) and gap(a,m,b) from the room layout.
   * An inactive cell (aisle / no table) breaks both relations.
   */
  function buildTopology(rows, cols, active, diagonal) {
    const n = rows * cols;
    const neighbors = Array.from({ length: n }, () => []);
    const gaps = Array.from({ length: n }, () => []);
    const inside = (r, c) => r >= 0 && r < rows && c >= 0 && c < cols;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (!active[i]) continue;
        for (const [dr, dc] of directions(diagonal)) {
          const r1 = r + dr, c1 = c + dc;
          if (!inside(r1, c1)) continue;
          const j = r1 * cols + c1;
          if (!active[j]) continue;
          neighbors[i].push(j);
          const r2 = r + 2 * dr, c2 = c + 2 * dc;
          if (!inside(r2, c2)) continue;
          const k = r2 * cols + c2;
          if (active[k]) gaps[i].push({ other: k, middle: j });
        }
      }
    }
    return { rows, cols, active, diagonal, neighbors, gaps };
  }

  /* ---------- inference: apply the scoring rules ---------- */
  /**
   * @param topo      result of buildTopology
   * @param occupant  array cell -> {id, name, level} | null  (bench students are simply absent)
   * @returns {score, violations:[{rule, a, b, middle?, points}], counts}
   */
  function evaluate(topo, occupant) {
    const violations = [];
    let score = 0;
    const counts = { contact: 0, gap: 0, apart: 0 };
    const apart = topo.apart;
    for (let i = 0; i < occupant.length; i++) {
      const s = occupant[i];
      if (s && apart && apart.has(s.id)) {
        for (const j of topo.neighbors[i]) {
          if (j > i && mustApart(apart, s, occupant[j])) {
            violations.push({ rule: 'apart', a: i, b: j, points: RULES.apart.points });
            score += RULES.apart.points;
            counts.apart++;
          }
        }
      }
      if (!isDisruptive(s)) continue;
      for (const j of topo.neighbors[i]) {
        if (j <= i) continue;
        const t = occupant[j];
        if (isDisruptive(t)) {
          violations.push({ rule: 'contact', a: i, b: j, points: RULES.contact.points });
          score += RULES.contact.points;
          counts.contact++;
        }
      }
      if (s.level === 4) {
        for (const { other, middle } of topo.gaps[i]) {
          if (other <= i) continue;
          const t = occupant[other];
          if (t && t.level === 4 && occupant[middle]) {
            violations.push({ rule: 'gap', a: i, b: other, middle, points: RULES.gap.points });
            score += RULES.gap.points;
            counts.gap++;
          }
        }
      }
    }
    return { score, violations, counts };
  }

  /** Lean version used inside local search (no allocation). */
  function quickScore(topo, occ) {
    let score = 0;
    const apart = topo.apart;
    for (let i = 0; i < occ.length; i++) {
      const s = occ[i];
      if (s && apart && apart.has(s.id)) {
        const nb = topo.neighbors[i];
        for (let x = 0; x < nb.length; x++) if (nb[x] > i && mustApart(apart, s, occ[nb[x]])) score += 100;
      }
      if (!s || s.level < 3) continue;
      const nb = topo.neighbors[i];
      for (let x = 0; x < nb.length; x++) {
        const j = nb[x];
        if (j > i && occ[j] && occ[j].level >= 3) score += 100;
      }
      if (s.level === 4) {
        const g = topo.gaps[i];
        for (let x = 0; x < g.length; x++) {
          const k = g[x].other;
          if (k > i && occ[k] && occ[k].level === 4 && occ[g[x].middle]) score += 15;
        }
      }
    }
    return score;
  }

  /* ---------- search: CSP with backtracking + forward checking ---------- */
  function cspPlace(opts) {
    const { vars, freeSeats, topo, occupant, strict, rng, nodeLimit, trace, frontPref } = opts;
    const cols = topo.cols;

    // Initial domains, already pruned by locked (fixed) disruptive students.
    const apart = topo.apart;
    const domains = vars.map((v) => {
      const blocked = new Set();
      occupant.forEach((s, cell) => {
        if (!s) return;
        if ((isDisruptive(s) && isDisruptive(v)) || mustApart(apart, v, s)) topo.neighbors[cell].forEach((j) => blocked.add(j));
        if (strict && s.level === 4 && v.level === 4) topo.gaps[cell].forEach((g) => blocked.add(g.other));
      });
      return new Set(freeSeats.filter((c) => !blocked.has(c)));
    });

    // Least-constraining-value: seats with fewer neighbours remove fewer options.
    const order = shuffle(freeSeats.slice(), rng);
    const rank = new Map();
    order
      .map((c, idx) => ({ c, idx, deg: topo.neighbors[c].length + (strict ? topo.gaps[c].length * 0.5 : 0), row: Math.floor(c / cols) }))
      .sort((a, b) => (frontPref ? a.row - b.row : 0) || a.deg - b.deg || a.idx - b.idx)
      .forEach((o, k) => rank.set(o.c, k));

    const stats = { nodes: 0, backtracks: 0, limitHit: false };
    const assignment = new Array(vars.length).fill(-1);

    function forward(vi, cell, doms) {
      const v = vars[vi];
      const nb = topo.neighbors[cell];
      const remove4 = strict && v.level === 4 ? topo.gaps[cell].map((g) => g.other) : [];
      const next = doms.slice();
      for (let u = 0; u < vars.length; u++) {
        if (u === vi || assignment[u] !== -1) continue;
        const d = new Set(doms[u]);
        // propagate R1 (both at risk) and R4 (teacher's "keep apart" rule)
        if ((isDisruptive(v) && isDisruptive(vars[u])) || mustApart(apart, v, vars[u])) nb.forEach((c) => d.delete(c));
        if (vars[u].level === 4) remove4.forEach((c) => d.delete(c));
        // capacity rule: other students can never take this very seat
        d.delete(cell);
        next[u] = d;
        if (d.size === 0) return { next, failed: u };
      }
      return { next, failed: -1 };
    }

    function pickVar(doms) {
      let best = -1;
      for (let u = 0; u < vars.length; u++) {
        if (assignment[u] !== -1) continue;
        if (best === -1) { best = u; continue; }
        const du = doms[u].size, db = doms[best].size;
        if (du < db || (du === db && vars[u].level > vars[best].level)) best = u;
      }
      return best;
    }

    function bt(doms, depth) {
      const vi = pickVar(doms);
      if (vi === -1) return true;
      stats.nodes++;
      if (stats.nodes > nodeLimit) { stats.limitHit = true; return false; }
      const v = vars[vi];
      const values = [...doms[vi]].sort((a, b) => rank.get(a) - rank.get(b));
      for (const cell of values) {
        assignment[vi] = cell;
        trace.push({ t: 'assign', student: v.id, cell, domain: doms[vi].size, depth });
        const { next, failed } = forward(vi, cell, doms);
        if (failed === -1) {
          if (bt(next, depth + 1)) return true;
          if (stats.limitHit) return false;
        } else {
          trace.push({ t: 'deadend', student: vars[failed].id, depth });
        }
        assignment[vi] = -1;
        stats.backtracks++;
        trace.push({ t: 'backtrack', student: v.id, cell, depth });
      }
      return false;
    }

    const ok = domains.every((d) => d.size > 0) || vars.length === 0 ? bt(domains, 0) : false;
    if (!ok && !domains.every((d) => d.size > 0)) {
      const empty = domains.findIndex((d) => d.size === 0);
      trace.push({ t: 'deadend', student: vars[empty].id, depth: 0 });
    }
    return { ok, assignment, stats, exhausted: !ok && !stats.limitHit };
  }

  /* ---------- search: local search (simulated annealing) ---------- */
  function anneal(topo, occ, movable, freeCells, rng, iterations) {
    // movable: Set of cells whose occupant may move (non-locked) ; freeCells: active cells without locked student
    const cells = freeCells.slice();
    let cur = quickScore(topo, occ);
    let best = cur;
    let bestOcc = occ.slice();
    if (cur === 0 || cells.length < 2) return { occ: bestOcc, score: best, moves: 0 };
    let T = 60;
    const cool = Math.pow(0.05 / T, 1 / iterations);
    let moves = 0;
    for (let it = 0; it < iterations && best > 0; it++) {
      const a = cells[Math.floor(rng() * cells.length)];
      const b = cells[Math.floor(rng() * cells.length)];
      if (a === b || (!occ[a] && !occ[b])) continue;
      const tmp = occ[a]; occ[a] = occ[b]; occ[b] = tmp;
      const next = quickScore(topo, occ);
      const delta = next - cur;
      if (delta <= 0 || rng() < Math.exp(-delta / T)) {
        cur = next; moves++;
        if (cur < best) { best = cur; bestOcc = occ.slice(); }
      } else {
        occ[b] = occ[a]; occ[a] = tmp;
      }
      T *= cool;
    }
    return { occ: bestOcc, score: best, moves };
  }

  /* ---------- the planner (orchestrates all phases) ---------- */
  /**
   * @param input {
   *   rows, cols, active:boolean[], diagonal:boolean, frontPref:boolean,
   *   students: [{id, name, level}]   // students to place (NOT on the bench, NOT locked)
   *   locked:   [{cell, student}]     // students pinned to a seat by the teacher
   *   seed?, nodeLimit?, iterations?
   * }
   * @returns { placement: Array<cell -> id|null>, unplaced:[ids], score, violations, status, proof, stats, trace }
   */
  function plan(input) {
    const t0 = Date.now();
    const rng = mulberry32(input.seed != null ? input.seed : (Date.now() ^ 0x9e3779b9));
    const nodeLimit = input.nodeLimit || 40000;
    const iterations = input.iterations || 25000;
    const topo = buildTopology(input.rows, input.cols, input.active, !!input.diagonal);
    topo.apart = makeApart(input.apart);
    const TRACE_MAX = input.traceLimit || 1500;
    const trace = [];
    trace.omitted = 0;
    const rawPush = trace.push.bind(trace);
    let steps = 0; // search steps are capped, milestone events are always kept
    trace.push = (e) => {
      const isStep = e.t === 'assign' || e.t === 'deadend' || e.t === 'backtrack';
      if (isStep && ++steps > TRACE_MAX) { trace.omitted++; return; }
      rawPush(e);
    };
    const n = input.rows * input.cols;

    const occupant = new Array(n).fill(null);
    (input.locked || []).forEach(({ cell, student }) => { if (input.active[cell]) occupant[cell] = student; });

    const freeSeats = [];
    for (let i = 0; i < n; i++) if (input.active[i] && !occupant[i]) freeSeats.push(i);

    // Capacity: if more students than seats, disruptive students are seated first.
    let toPlace = shuffle(input.students.slice(), rng).sort((a, b) => b.level - a.level);
    const unplaced = [];
    if (toPlace.length > freeSeats.length) {
      unplaced.push(...toPlace.slice(freeSeats.length).map((s) => s.id));
      toPlace = toPlace.slice(0, freeSeats.length);
      trace.push({ t: 'capacity', missing: unplaced.length });
    }
    // CSP variables: at-risk students + every student concerned by a "keep apart" rule
    const inRule = (s) => isDisruptive(s) || topo.apart.has(s.id);
    const vars = toPlace.filter(inRule);
    const calm = toPlace.filter((s) => !inRule(s));
    const nRules = [...topo.apart.values()].reduce((a, set) => a + set.size, 0) / 2;
    trace.push({ t: 'kb', seats: freeSeats.length, disruptive: toPlace.filter(isDisruptive).length, calm: toPlace.length - toPlace.filter(isDisruptive).length, locked: (input.locked || []).length, rules: nRules });

    let status = 'best';
    let proof = null;
    let phaseStats = [];
    let csp = null;
    let mode = null;

    for (const strict of [true, false]) {
      trace.push({ t: 'phase', phase: strict ? 'strict' : 'relaxed', vars: vars.length, seats: freeSeats.length });
      const res = cspPlace({ vars, freeSeats, topo, occupant, strict, rng, nodeLimit, trace, frontPref: !!input.frontPref });
      phaseStats.push({ phase: strict ? 'strict' : 'relaxed', ...res.stats });
      if (res.ok) {
        trace.push({ t: 'solved', phase: strict ? 'strict' : 'relaxed', nodes: res.stats.nodes });
        csp = res; mode = strict ? 'strict' : 'relaxed';
        break;
      }
      trace.push({ t: res.exhausted ? 'exhausted' : 'limit', phase: strict ? 'strict' : 'relaxed', nodes: res.stats.nodes });
      if (!strict && res.exhausted) proof = 'contactUnavoidable';
    }

    const occ = occupant.slice();
    let used = new Set();
    if (csp) {
      csp.assignment.forEach((cell, vi) => { occ[cell] = vars[vi]; used.add(cell); });
    } else {
      // Greedy start: disruptive students spread over seats ordered by fewest neighbours.
      const bySpread = freeSeats.slice().sort((a, b) => topo.neighbors[a].length - topo.neighbors[b].length);
      vars.forEach((v, idx) => { occ[bySpread[idx]] = v; used.add(bySpread[idx]); });
      trace.push({ t: 'greedy', count: vars.length });
    }
    // Fill calm students, front rows first so empty seats end up at the back.
    const rest = freeSeats.filter((c) => !used.has(c)).sort((a, b) => a - b);
    shuffle(calm, rng).forEach((s, idx) => { occ[rest[idx]] = s; });
    if (calm.length) trace.push({ t: 'fill', count: calm.length });

    let finalOcc = occ;
    let score = quickScore(topo, occ);
    if (score > 0) {
      const before = score;
      let best = { occ, score };
      for (let restart = 0; restart < 3 && best.score > 0; restart++) {
        const r = anneal(topo, best.occ.slice(), null, freeSeats, rng, iterations);
        if (r.score < best.score) best = r;
        trace.push({ t: 'local', from: before, to: best.score, moves: r.moves, restart: restart + 1 });
      }
      finalOcc = best.occ;
      score = best.score;
    }

    if (score === 0) status = 'optimal';
    if (mode === 'strict') proof = 'strictSolution';
    else if (score === 0) proof = 'zeroFound';

    const ev = evaluate(topo, finalOcc);
    const placement = finalOcc.map((s) => (s ? s.id : null));
    return {
      placement,
      unplaced,
      score: ev.score,
      violations: ev.violations,
      counts: ev.counts,
      status,
      proof,
      stats: {
        ms: Date.now() - t0,
        nodes: phaseStats.reduce((a, p) => a + p.nodes, 0),
        backtracks: phaseStats.reduce((a, p) => a + p.backtracks, 0),
        phases: phaseStats,
        mode: mode || 'local',
      },
      trace: trace.slice(),
      traceOmitted: trace.omitted,
    };
  }

  return { RULES, buildTopology, makeApart, evaluate, quickScore, plan, mulberry32 };
});
