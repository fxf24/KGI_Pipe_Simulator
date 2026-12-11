// P&ID-AI PoC router: orthogonal A* on a non-uniform rectilinear grid (Hanan-style lines through every port,
// obstacle edges and a 100 mm fill), routing one line at a time; routed pipes become obstacles for later lines.
// Output is a pipe-model graph (../../pipe-model.js) so bom()/iso.html can be reused.
import { SIZES, newModel, addNode, addSeg, addPart, splitSeg, node, seg, segsAt, segLen, sub, add, len, norm, dot, simplify } from '../pipe-model.js';

SIZES['2-1/2'] = SIZES['2-1/2'] || { od: 73.0, fl: 190, ft: 28.6, br: 95, vl: 292.1 };
// Item lengths along the pipe (mm). Globe = PK bellows-seal CL300 face-to-face (data sheet); others nominal.
export const ITEM_LEN = {
  globe: { '3': 317.5, '2-1/2': 292.1 }, check: { '2-1/2': 292.1 }, ball: { '3': 203 }, fcv: { '3': 310 }, tcv3way: { '3': 310 },
  orifice: { '3': 120 }, strainer: { '3': 300, '2-1/2': 260 }, sightglass: { '3': 230 }, bellows: { '2-1/2': 250 },
  reducer: { '3': 89, '2-1/2': 89 }, sep: { '3': 400 }, flange: { '3': 50, '2-1/2': 50 },
};
// Small-bore (stage 2): forged SW gate/globe/check CL600-800 face-to-face, flanged 2" CL300 gate, PSV inlet run,
// PRV/PCV = 1" body + 1/2x1 reducers both sides (P&ID station).
const ITEM_LEN_SB = {
  gate: { '1/2': 79, '3/4': 92, '1': 111, '1-1/2': 120, '2': 216 }, globe: { '1/2': 79, '3/4': 92, '1': 111, '1-1/2': 120, '2': 216 }, check: { '1/2': 79, '3/4': 92 },
  psv: { '3/4': 160, '1-1/2': 220 }, prv: { '1/2': 300 }, pcv: { '1/2': 300 }, strainer: { '3/4': 120 },
  reducer: { '1/2': 38, '3/4': 38, '1': 50, '1-1/2': 64, '2': 76 }, flange: { '1/2': 25, '3/4': 25, '1': 25, '1-1/2': 30, '2': 35 },
};
export function itemLength(it, size0) {
  if (it.len) return it.len;
  // v7.20: a reducer's length is set by its LARGER end (ASME B16.9); before, '1x2' was looked up as 1" (50 mm instead of 76 mm)
  const sz = it.size ? (it.type === 'reducer' ? it.size.split('x').reduce((a, b) => (SIZES[b] && (!SIZES[a] || SIZES[b].od > SIZES[a].od) ? b : a)) : it.size.split('x')[0]) : size0;
  const a = ITEM_LEN[it.type], b = ITEM_LEN_SB[it.type];
  if (a && a[sz]) return a[sz];
  if (b && b[sz]) return b[sz];
  if (a && (sz === '3' || sz === '2-1/2')) return Object.values(a)[0];   // v1/v2 behaviour for the main loop
  return (SIZES[sz] && /gate|globe|check|ball/.test(it.type)) ? SIZES[sz].vl : 150;
}
const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const dirIndex = d => DIRS.findIndex(v => v[0] === Math.sign(Math.round(d[0])) && v[1] === Math.sign(Math.round(d[1])) && v[2] === Math.sign(Math.round(d[2])));

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  push(key, val) { const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val); while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; } k[i] = key; v[i] = val; }
  pop() { const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop(); if (k.length) { let i = 0; const n = k.length; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; } k[i] = lk; v[i] = lv; } return top; }
  get size() { return this.k.length; }
}

export class Router {
  constructor(layout, rules) {
    this.L = layout; this.R = rules; this.boxes = []; this.routes = {}; this.log = [];
    for (const o of layout.obstacles) this.boxes.push({ id: o.id, min: o.min, max: o.max, kind: 'equipment' });
  }
  buildGrid(extra = []) {
    const R = this.R, axes = [new Set(), new Set(), new Set()];
    const B = { min: R.bounds.min, max: R.bounds.max };
    for (let k = 0; k < 3; k++) for (let v = B.min[k]; v <= B.max[k]; v += R.fill) axes[k].add(v);
    const exact = [[], [], []];
    for (const p of Object.values(this.L.ports)) for (let k = 0; k < 3; k++) { exact[k].push(p.p[k]); exact[k].push(p.p[k] + p.d[k] * R.stub); }
    for (const p of extra) for (let k = 0; k < 3; k++) exact[k].push(p[k]);
    for (let k = 0; k < 3; k++) {
      for (const e of exact[k]) for (const v of [...axes[k]]) if (Math.abs(v - e) < R.fill * 0.3) axes[k].delete(v);
      for (const e of exact[k]) axes[k].add(Math.round(e * 10) / 10);
    }
    this.ax = axes.map(s => [...s].sort((a, b) => a - b));
    this.nx = this.ax[0].length; this.ny = this.ax[1].length; this.nz = this.ax[2].length;
  }
  id(i, j, k) { return (k * this.ny + j) * this.nx + i; }
  coord(c) { const k = Math.floor(c / (this.nx * this.ny)), j = Math.floor(c / this.nx) % this.ny, i = c % this.nx; return [i, j, k]; }
  pos(c) { const [i, j, k] = this.coord(c); return [this.ax[0][i], this.ax[1][j], this.ax[2][k]]; }
  cellOf(p) { const idx = p.map((v, k) => { const a = this.ax[k]; let b = 0, bd = 1e9; for (let t = 0; t < a.length; t++) { const d = Math.abs(a[t] - v); if (d < bd) { bd = d; b = t; } } return b; }); return this.id(...idx); }
  // v7: the whole straight piece between two grid points must be clear, not only the grid points (thin pipes used to
  // cross between points). Axis-aligned piece vs inflated box = interval test.
  segBlocked(p1, p2, r, ignore, rEq = r) {
    const lo = [0, 1, 2].map(k => Math.min(p1[k], p2[k])), hi = [0, 1, 2].map(k => Math.max(p1[k], p2[k])), mid = lo.map((v, k) => (v + hi[k]) / 2);
    for (const b of this.boxes) {
      if (ignore && ignore(b, mid)) continue;
      const m = b.kind === 'pipe' ? r + b.r : rEq;
      if (lo[0] < b.max[0] + m && hi[0] > b.min[0] - m && lo[1] < b.max[1] + m && hi[1] > b.min[1] - m && lo[2] < b.max[2] + m && hi[2] > b.min[2] - m) return b;
    }
    return null;
  }
  blockedAt(p, r, ignore, rEq = r) {   // r = pipe radius + pipe-to-pipe clearance, rEq = pipe radius + clearance to equipment / frame
    for (const b of this.boxes) {
      if (ignore && ignore(b, p)) continue;
      const m = b.kind === "pipe" ? r + b.r : rEq;
      if (p[0] > b.min[0] - m && p[0] < b.max[0] + m && p[1] > b.min[1] - m && p[1] < b.max[1] + m && p[2] > b.min[2] - m && p[2] < b.max[2] + m) return b;
    }
    const lim = this.R.bounds;
    return p.some((v, k) => v < lim.min[k] || v > lim.max[k]) ? { id: 'bounds' } : null;
  }
  // A* from a set of start states to a goal predicate. Start/goal sets are lists of { c, d (dir index | -1), cost }.
  search(starts, goals, opt) {
    // v7.5 opt.needLevel (mm): the path must hold one level straight at least this long (a horizontal separator / control-valve
    // station goes there). The state carries a flag 'level run done'; a goal counts only once it is set.
    const N = this.nx * this.ny * this.nz, L6 = N * 6, need = opt.needLevel || 0, S = L6 * (need ? 2 : 1), R = this.R;
    const g = new Float64Array(S).fill(Infinity), prev = new Int32Array(S).fill(-1);
    // straight length behind each state: two elbows need >= 2 x bend radius of pipe between them
    const run = new Float64Array(S), straight = new Float64Array(S), arc = new Float64Array(S), after = opt.levelAfter || 0;   // arc: pipe length from the start (v7.5)
    const mrf = opt.minRunFactor != null ? opt.minRunFactor : R.minRunFactor, minRun = mrf ? mrf * SIZES[opt.size].br : 0;
    const clr = opt.clear != null ? opt.clear : R.clear;
    const r = SIZES[opt.size].od / 2 + clr, rEq = SIZES[opt.size].od / 2 + (R.clearEq != null ? R.clearEq : clr);
    const freeCache = new Int8Array(N);   // 0 unknown, 1 free, 2 blocked
    const isFree = c => { if (!freeCache[c]) freeCache[c] = this.blockedAt(this.pos(c), r, opt.ignore, rEq) ? 2 : 1; return freeCache[c] === 1; };
    const edgeCache = new Map();          // v7: straight piece between neighbours (key = lower cell * 3 + axis)
    const edgeFree = (c, nc, nd, toGoal) => { const key = Math.min(c, nc) * 3 + (nd >> 1); if (!toGoal && edgeCache.has(key)) return edgeCache.get(key);
      let p1 = this.pos(c), p2 = this.pos(nc);
      if (toGoal) { const d = sub(p2, p1), L = len(d); if (L <= r) return true; p2 = add(p1, norm(d), L - r); }   // the goal cell itself may sit on the parent / stub
      const ok = !this.segBlocked(p1, p2, r, opt.ignore, rEq); if (!toGoal) edgeCache.set(key, ok); return ok; };
    // v7.23 opt.levelHead (mm): the level straight must also have this much free height above it (the upright actuator of a
    // control valve). Before, the height was only checked after the path was fixed, and TCV-100 ended up under a frame beam.
    const head = need ? (opt.levelHead || 0) : 0, headR = opt.levelHeadR || 130, headCache = head ? new Int8Array(N) : null, lv = head ? new Float64Array(S) : null;
    const headOk = c => { if (!headCache[c]) { const p = this.pos(c); let ok = true; for (let z = 150; ok && z <= head; z += 100) if (this.blockedAt([p[0], p[1], p[2] + z], headR, opt.ignore, headR)) ok = false; headCache[c] = ok ? 1 : 2; } return headCache[c] === 1; };
    const goalMap = new Map(goals.map(t => [t.c, t]));
    const gp = goals.map(t => this.pos(t.c));
    // opt.goalFn(c, d, run): extra goal predicate (e.g. "rising with >= N mm straight") - plain Dijkstra then
    const h = opt.goalFn ? () => 0 : c => { const p = this.pos(c); let best = Infinity; for (const q of gp) { const d = Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]); if (d < best) best = d; } return best; };
    const heap = new MinHeap();
    for (const s of starts) for (let d = 0; d < 6; d++) {
      if (s.d >= 0 && d !== s.d) continue;
      const st = s.c * 6 + d; const c0 = (s.cost || 0) + (s.d < 0 && s.prefer >= 0 && d !== s.prefer ? R.bend : 0);
      if (c0 < g[st]) { g[st] = c0; run[st] = s.run != null ? s.run : 1e9; straight[st] = s.d === d && s.straight0 ? s.straight0 : 0; heap.push(c0 + h(s.c), st); }
    }
    let found = -1, foundCost = Infinity, pops = 0;
    while (heap.size) {
      const st = heap.pop(); const c = Math.floor((st % L6) / 6), d = st % 6, fl = st >= L6, gc = g[st];
      if (gc >= foundCost) break;
      if (++pops > (opt.maxPops || 1.5e6)) break;
      if (opt.goalFn && opt.goalFn(c, d, straight[st])) { found = st; foundCost = gc; break; }
      const goal = !need || fl ? goalMap.get(c) : null;
      if (goal && !(goal.perp != null && DIRS[d][goal.perp] !== 0) && !(goal.d >= 0 && goal.d !== d && run[st] < minRun) && !(goal.minIn && run[st] < goal.minIn)) { const need = goal.d; const extra = need >= 0 && need !== d ? (DIRS[need][0] === -DIRS[d][0] && DIRS[need][1] === -DIRS[d][1] && DIRS[need][2] === -DIRS[d][2] ? Infinity : R.bend) : 0; if (gc + extra < foundCost) { foundCost = gc + extra; found = st; } }
      const [i, j, k] = this.coord(c);
      for (let nd = 0; nd < 6; nd++) {
        if (DIRS[nd][0] === -DIRS[d][0] && DIRS[nd][1] === -DIRS[d][1] && DIRS[nd][2] === -DIRS[d][2]) continue;   // no U-turn in place
        if (nd !== d && run[st] < minRun) continue;                                                              // elbow too close to the last one
        const ni = i + DIRS[nd][0], nj = j + DIRS[nd][1], nk = k + DIRS[nd][2];
        if (ni < 0 || nj < 0 || nk < 0 || ni >= this.nx || nj >= this.ny || nk >= this.nz) continue;
        const nc = this.id(ni, nj, nk);
        if (!goalMap.has(nc) && !isFree(nc)) continue;
        if (!opt.noEdge && !edgeFree(c, nc, nd, goalMap.has(nc))) continue;
        const p1 = this.pos(c), p2 = this.pos(nc), step = len(sub(p2, p1));
        let cost = step * (1 + (DIRS[nd][2] !== 0 ? (opt.vertFactor || 0) : 0)) + (nd !== d ? R.bend : 0);
        if (opt.upFactor && DIRS[nd][2] > 0) cost += step * opt.upFactor;
        if (opt.noUp && DIRS[nd][2] > 0) continue;
        if (opt.noDown && DIRS[nd][2] < 0) continue;                                                          // PSV inlet climb: never falls
        if (opt.zBands && opt.zBands.length && DIRS[nd][2] === 0) { let bd = Infinity; for (const z of opt.zBands) bd = Math.min(bd, Math.abs(p2[2] - z)); cost += bd * (opt.bandW || 0) * step / 1000; }   // v6: measured elevation bands
        if (opt.zPref != null) cost += Math.abs(p2[2] - opt.zPref) * (R.zPrefWeight || 0) * step / 1000;
        // v7 soft keep-outs (clash spots found by the checker): passing through costs extra, but stays possible
        if (opt.soft && opt.soft.length) { const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, (p1[2] + p2[2]) / 2];
          for (const b of opt.soft) if (mid[0] > b.min[0] - r && mid[0] < b.max[0] + r && mid[1] > b.min[1] - r && mid[1] < b.max[1] + r && mid[2] > b.min[2] - r && mid[2] < b.max[2] + r) cost += step * (opt.softW || 15); }
        const sn = (nd === d ? straight[st] : 0) + step, an = arc[st] + step;
        // the level piece only counts from where the items ahead of it end (levelAfter = their length along the line)
        const lvn = head ? (nd === d && DIRS[nd][2] === 0 && headOk(c) && headOk(nc) ? lv[st] + step : 0) : 0;
        const nfl = fl || (need > 0 && DIRS[nd][2] === 0 && Math.min(head ? lvn : Infinity, an - Math.max(an - sn, after)) >= need);
        const ns = (nfl ? L6 : 0) + nc * 6 + nd, ng = gc + cost;
        if (ng < g[ns]) { g[ns] = ng; prev[ns] = st; run[ns] = (nd === d ? run[st] : 0) + step; straight[ns] = sn; arc[ns] = an; if (head) lv[ns] = lvn; heap.push(ng + h(nc), ns); }
      }
    }
    if (found < 0) return null;
    const cells = []; for (let st = found; st >= 0; st = prev[st]) cells.push(Math.floor((st % L6) / 6));
    cells.reverse();
    return { cells, cost: foundCost, pops };
  }
  // polyline of corner points from grid cells
  static corners(pts) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) { const a = norm(sub(pts[i], out[out.length - 1])), b = norm(sub(pts[i + 1], pts[i])); if (dot(a, b) < 0.999) out.push(pts[i]); }
    out.push(pts[pts.length - 1]);
    return out.filter((p, i, a) => i === 0 || len(sub(p, a[i - 1])) > 0.5);
  }
  addPipeObstacle(poly, size, id) {
    const r = SIZES[size].od / 2;
    for (let i = 0; i + 1 < poly.length; i++) {
      const a = poly[i], b = poly[i + 1];
      this.boxes.push({ id, kind: 'pipe', r, min: a.map((v, k) => Math.min(v, b[k])), max: a.map((v, k) => Math.max(v, b[k])) });
    }
  }
}

// Places items in order along a polyline: each goes on the first straight run (after the previous item)
// that holds it clear of elbow trims. Returns [{ item, segIndex, at, s (arc pos of centre) }].
export function placeItems(poly, items, size0, sizeAt, ends = {}) {   // ends.startClear / endClear: keep items off a branch tee at the ends (v7)
  const segs = []; let acc = 0;
  for (let i = 0; i + 1 < poly.length; i++) { const L = len(sub(poly[i + 1], poly[i])); segs.push({ i, s0: acc, L }); acc += L; }
  const out = []; let cursor = 0; const warn = [];
  for (const it of items) {
    const need = itemLength(it, sizeAt(cursor) || size0);
    let placed = null;
    if (it.pin != null) {   // pinned by the router (PSV on top of its forced inlet riser)
      const sg = segs.find(x => it.pin >= x.s0 && it.pin <= x.s0 + x.L + 1) || segs[segs.length - 1];
      placed = { item: it, segIndex: sg.i, s: it.pin, len: need };
      if (it.pin - need / 2 < cursor - 31) { placed.squeezed = true; warn.push(`${it.type} ${it.tag || ''} squeezed (pinned)`); }
    }
    if (!placed) for (const sg of segs) {
      if (it.horizontal && Math.abs(poly[sg.i + 1][2] - poly[sg.i][2]) > 1) continue;   // station valves only on level runs
      if (it.up && !(poly[sg.i + 1][2] - poly[sg.i][2] > 1)) continue;                  // PSV inlet riser: only on rising runs
      const trimA = sg.i > 0 ? SIZES[sizeAt(sg.s0) || size0].br + 20 : (ends.startClear || 0), trimB = sg.i < segs.length - 1 ? SIZES[sizeAt(sg.s0) || size0].br + 20 : (ends.endClear || 0);
      const lo = Math.max(sg.s0 + trimA, cursor + (it.pad || 0)), hi = Math.min(sg.s0 + sg.L - trimB, ends.limit != null ? ends.limit : Infinity);   // v7 pad: handwheel wider than the body; limit: tail items own the end
      if (hi - lo >= need) { placed = { item: it, segIndex: sg.i, s: lo + need / 2, len: need }; break; }
    }
    if (!placed && it.horizontal) for (const sg of segs) {   // v7: no level run long enough - a vertical station beats a valve on an elbow
      const trimA = sg.i > 0 ? SIZES[sizeAt(sg.s0) || size0].br + 20 : (ends.startClear || 0), trimB = sg.i < segs.length - 1 ? SIZES[sizeAt(sg.s0) || size0].br + 20 : (ends.endClear || 0);
      const lo = Math.max(sg.s0 + trimA, cursor + (it.pad || 0)), hi = sg.s0 + sg.L - trimB;
      if (hi - lo >= need) { placed = { item: it, segIndex: sg.i, s: lo + need / 2, len: need, vertical: true }; warn.push(`${it.type} ${it.tag || ''} on a vertical run`); break; }
    }
    if (!placed) { const sg = segs.reduce((a, b) => (b.s0 + b.L > cursor && b.L > (a ? a.L : 0) ? b : a), null) || segs[segs.length - 1]; placed = { item: it, segIndex: sg.i, s: Math.max(cursor, sg.s0) + Math.min(need, sg.L) / 2, len: need, squeezed: true }; warn.push(`${it.type} ${it.tag || ''} squeezed`); }
    out.push(placed); cursor = placed.s + need / 2 + (it.pad || 0) + 30;
  }
  return { placed: out, warn, total: acc };
}
export const pointAt = (poly, s) => { let acc = 0; for (let i = 0; i + 1 < poly.length; i++) { const L = len(sub(poly[i + 1], poly[i])); if (s <= acc + L) return add(poly[i], norm(sub(poly[i + 1], poly[i])), s - acc); acc += L; } return poly[poly.length - 1]; };
export { DIRS, dirIndex };
