// v7 constructability checker: finds geometry that cannot be fabricated or installed.
// Pipes = capsules of the real OD along the centre line, elbows = LR arcs (radius br), valves = oriented boxes of the real
// STEP valve shape incl. handwheel / actuator (out/valve-env.json), equipment = boxes of the real STEP equipment meshes.
// Hard codes:  H1 pipe-pipe  H2 pipe-equipment/frame  H3 valve clash  H4 elbows overlap  H5 item on an elbow / items overlap
//              H6 branch tee on an elbow / inside a valve / too close to another branch
import './router.js';   // adds SIZES['2-1/2']
import { SIZES } from '../pipe-model.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, d, s = 1) => [a[0] + d[0] * s, a[1] + d[1] * s, a[2] + d[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const od = s => (SIZES[s] || SIZES['3']).od, br = s => (SIZES[s] || SIZES['3']).br;

// closest points between segments p1q1, p2q2 (Ericson 5.1.9)
export function segSeg(p1, q1, p2, q2) {
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2), a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s, t;
  if (a < 1e-9 && e < 1e-9) { s = t = 0; }
  else if (a < 1e-9) { s = 0; t = clamp(f / e, 0, 1); }
  else { const c = dot(d1, r); if (e < 1e-9) { t = 0; s = clamp(-c / a, 0, 1); }
    else { const b = dot(d1, d2), den = a * e - b * b; s = den > 1e-9 ? clamp((b * f - c * e) / den, 0, 1) : 0; t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); } else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); } } }
  const P = add(p1, d1, s), Q = add(p2, d2, t); return { d: len(sub(P, Q)), P, Q };
}
// signed distance point -> box (negative = depth inside)
const ptBox = (p, mn, mx) => { let o = 0, ins = Infinity;
  for (let k = 0; k < 3; k++) { if (p[k] < mn[k]) o += (mn[k] - p[k]) ** 2; else if (p[k] > mx[k]) o += (p[k] - mx[k]) ** 2; else ins = Math.min(ins, p[k] - mn[k], mx[k] - p[k]); }
  return o > 0 ? Math.sqrt(o) : -ins; };
// min signed distance segment -> box by sampling (skip samples near `excl` points)
function segBox(a, b, mn, mx, step, excl) {
  const L = len(sub(b, a)), n = Math.max(1, Math.ceil(L / step)); let best = { d: Infinity, p: null };
  for (let i = 0; i <= n; i++) { const p = add(a, sub(b, a), i / n);
    if (excl && excl.some(e => len(sub(p, e.p)) < e.r)) continue;
    const d = ptBox(p, mn, mx); if (d < best.d) best = { d, p }; }
  return best;
}
const aabbHit = (a, b, m = 0) => a.min.every((v, k) => v - m < b.max[k] && a.max[k] + m > b.min[k]);
const boxOf = (pts, r) => ({ min: [0, 1, 2].map(k => Math.min(...pts.map(p => p[k])) - r), max: [0, 1, 2].map(k => Math.max(...pts.map(p => p[k])) + r) });

// ---------- oriented boxes ----------
// obb = { c, X, Y, Z, min, max } local extents relative to c in the X/Y/Z frame
export function obbWorld(o) { const lc = [0, 1, 2].map(k => (o.min[k] + o.max[k]) / 2), h = [0, 1, 2].map(k => (o.max[k] - o.min[k]) / 2);
  return { c: add(add(add(o.c, o.X, lc[0]), o.Y, lc[1]), o.Z, lc[2]), u: [o.X, o.Y, o.Z], h }; }
export function obbAabb(o) { const w = obbWorld(o); const e = [0, 1, 2].map(k => w.u.reduce((t, u, i) => t + Math.abs(u[k]) * w.h[i], 0));
  return { min: w.c.map((v, k) => v - e[k]), max: w.c.map((v, k) => v + e[k]) }; }
// SAT overlap depth > tol
function obbObb(A, B, tol) {
  const a = obbWorld(A), b = obbWorld(B), T = sub(b.c, a.c), axes = [...a.u, ...b.u];
  for (const u of a.u) for (const v of b.u) { const c = cross(u, v); if (len(c) > 1e-6) axes.push(norm(c)); }
  for (const L of axes) { const ra = a.u.reduce((t, u, i) => t + Math.abs(dot(u, L)) * a.h[i], 0), rb = b.u.reduce((t, u, i) => t + Math.abs(dot(u, L)) * b.h[i], 0);
    if (Math.abs(dot(T, L)) > ra + rb - tol) return false; }
  return true;
}
const boxAsObb = b => ({ c: [0, 0, 0], X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1], min: b.min, max: b.max });
const toLocal = (o, p) => { const q = sub(p, o.c); return [dot(q, o.X), dot(q, o.Y), dot(q, o.Z)]; };

// ---------- valve envelopes ----------
// non-template kinds: bellows / separator / reducer / flange drawn as plain cylinders (compare.html), no handwheel
const PLAIN = { bellows: [1.45, 1], sep: [2.4, 1], reducer: [1.0, 1], flange: [0, 1], orifice: [0, 1] };
export const ALIAS = { pcv: 'prv', ball: 'gate' };
export function envelope(ENV, kind, size, itemLen) {
  const o = od(size), k = ALIAS[kind] || kind;
  if (kind === 'ball') {   // no ball valve in the STEP model: flanged ball body + lever (drawn the same way in compare.html)
    const S = SIZES[size] || SIZES['3'], L = (itemLen || S.vl) / 2, R = S.fl / 2;
    return { min: [-L, -R, -R], max: [L, R, R + 1.2 * o], tpl: 'ball (body + lever)' }; }
  let cand = (ENV || []).filter(t => t.kind === k);
  // v7.13: 2" and smaller globes (PMS A6C: forged SW / small flanged bodies) use the gate body of the same size - no catalogue
  // dimensions for bellows seal globes among the inputs, and the scaled 1/2" / 1" globe templates come out far too large
  if (k === 'globe' && o < 65 && (ENV || []).some(t => t.kind === 'gate')) cand = (ENV || []).filter(t => t.kind === 'gate');
  if (cand.length) { const t = cand.reduce((a, b) => (Math.abs(Math.log(b.od / o)) < Math.abs(Math.log(a.od / o)) ? b : a)), s = o / t.od;
    return { min: t.min.map(v => v * s), max: t.max.map(v => v * s), tpl: `${t.kind} ${t.size}`, scale: s }; }
  const p = PLAIN[kind]; const r = p ? (kind === 'flange' || kind === 'orifice' ? (SIZES[size] || SIZES['3']).fl / 2 : o / 2 * p[0]) : o;
  const L = (itemLen || 100) / 2; return { min: [-L, -r, -r], max: [L, r, r], tpl: 'plain' };
}
// bodies that have a branch port by design: 3-way TCV (3rd port), Y-strainer (blow-down), air separator (top / vent)
const BYDESIGN = /^(tcv3way|strainer|sep)$/;
export const defaultStem =d => (Math.abs(d[2]) > 0.7 ? [0, 1, 0] : [0, 0, 1]);
export function valveObb(env, c, d, stem) {
  let Z = sub(stem, d.map(v => v * dot(stem, d))); if (len(Z) < 1e-6) Z = defaultStem(d); Z = norm(Z);
  return { c, X: d, Y: cross(Z, d), Z, min: env.min, max: env.max };
}

// ---------- pipe pieces (straights + elbow arcs) ----------
// run = { id, size, pts, startClear?, endClear?, ports?: [points that are nozzle faces], elbows?: false }
function pieces(run, out, viol) {
  const P = run.pts, r = od(run.size) / 2, R = run.elbows === false ? 0 : br(run.size);
  const T = i => { if (i <= 0 || i >= P.length - 1) return 0; const d1 = norm(sub(P[i], P[i - 1])), d2 = norm(sub(P[i + 1], P[i])); const c = clamp(dot(d1, d2), -1, 1); return c > 0.9999 ? 0 : R * Math.tan(Math.acos(c) / 2); };
  let k = 0, s = 0;
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i], b = P[i + 1], d = norm(sub(b, a)), L = len(sub(b, a)); const s0 = s; s += L;
    const tA = i === 0 ? (run.startClear || 0) : T(i), tB = i + 2 === P.length ? (run.endClear || 0) : T(i + 1);
    if (L < tA + tB - 1) viol.push({ code: 'H4', runs: [run.id], p: add(a, d, L / 2), msg: `${run.id}: 직관 ${Math.round(L)} mm < 필요 ${Math.round(tA + tB)} mm (${i === 0 || i + 2 === P.length ? '분기·노즐과 엘보' : '엘보와 엘보'}가 겹침)` });
    const sa = i === 0 ? 0 : Math.min(T(i), L / 2), sb = i + 2 === P.length ? 0 : Math.min(T(i + 1), L / 2);
    if (L - sa - sb > 0.5) out.push({ run: run.id, k: k++, a: add(a, d, sa), b: add(b, d, -sb), r, size: run.size, s0: s0 + sa, s1: s - sb });
    if (i + 2 < P.length && T(i + 1) > 0) {   // elbow arc at corner i+1, as two chords (+ tube radius) - slightly inside the arc
      const c = P[i + 1], d1 = d, d2 = norm(sub(P[i + 2], c)), cs = clamp(dot(d1, d2), -1, 1), th = Math.acos(cs), Tt = T(i + 1);
      const A = add(c, d1, -Tt), nr = norm(sub(d2, d1.map(v => v * cs))), ctr = add(A, nr, R);
      const at = t => add(add(ctr, nr, -R * Math.cos(t)), d1, R * Math.sin(t));
      out.push({ run: run.id, k: k++, a: at(0), b: at(th / 2), r, size: run.size, arc: true, s0: s - Tt, s1: s });
      out.push({ run: run.id, k: k++, a: at(th / 2), b: at(th), r, size: run.size, arc: true, s0: s, s1: s + Tt });
    }
  }
}

// ---------- main ----------
// input: { runs, valves: [{ id, run, obb, kind, tag }], equip: [{ id, min, max }], joins: [{ child, parent, p }], items: [{ run, list: [{ s, len, type, tag }] }] (AI only),
//          skipPair(pieceA, pieceB) (optional, real model), gap (pipe-pipe minimum surface gap, mm) }
export function check(I) {
  const gap = I.gap != null ? I.gap : 10, tol = I.tol != null ? I.tol : 3;
  const viol = [], P = [];
  for (const r of I.runs) pieces(r, P, viol);
  for (const p of P) p.box = boxOf([p.a, p.b], p.r);
  const runById = new Map(I.runs.map(r => [r.id, r]));
  // join zones: near a branch point, child and parent (and anything else joined there) may touch
  const zones = (I.joins || []).map(j => { const rc = runById.get(j.child), rp = runById.get(j.parent);
    return { p: j.p, r: od(rp ? rp.size : '3') / 2 + br(rc ? rc.size : '3') + od(rc ? rc.size : '3') + 40, runs: new Set([j.child, j.parent]) }; });
  const inZone = (p, a, b) => zones.some(z => z.runs.has(a) && z.runs.has(b) && len(sub(p, z.p)) < z.r);
  const add1 = v => viol.push(v);
  // H1 pipe-pipe
  for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
    const A = P[i], B = P[j]; if (!aabbHit(A.box, B.box, gap)) continue;
    if (A.run === B.run && (Math.abs(A.k - B.k) <= 2 || Math.max(A.s0, B.s0) - Math.min(A.s1, B.s1) < 3 * (A.r + B.r) + 2 * br(A.size))) continue;   // a pipe cannot fold back onto itself within ~ an elbow
    if (I.skipPair && I.skipPair(A, B)) continue;
    const s = segSeg(A.a, A.b, B.a, B.b), g = s.d - A.r - B.r; if (g >= gap) continue;
    const mid = add(s.P, sub(s.Q, s.P), 0.5);
    if (A.run !== B.run && inZone(mid, A.run, B.run)) continue;
    if (A.run === B.run && inZone(mid, A.run, A.run)) continue;
    add1({ code: 'H1', runs: [A.run, B.run], p: mid, depth: -g, msg: `${A.run} ↔ ${B.run}: 배관 ${g < 0 ? '관통 ' + Math.round(-g) + ' mm' : '간격 ' + Math.round(g) + ' mm'}` });
  }
  // H2 pipe-equipment / frame (nozzle faces excluded)
  for (const A of P) for (const e of I.equip) {
    if (!aabbHit(A.box, e, 0)) continue;
    // nozzle faces: the run's own ends, plus every layout nozzle (equipment meshes are boxes; a nozzle sits inside its box)
    const run = runById.get(A.run), excl = [...(run.ports || []).map(p => ({ p, r: A.r + 40 })), ...(I.nozzles || []).map(p => ({ p, r: 150 }))];
    const h = segBox(A.a, A.b, e.min, e.max, Math.min(20, A.r), excl);
    if (h.d < A.r - tol) add1({ code: 'H2', runs: [A.run], other: e.id, p: h.p, depth: A.r - h.d, msg: `${A.run} → ${e.id}: 배관이 ${Math.round(A.r - h.d)} mm 파고듦` });
  }
  // H3 valves: vs pipes, vs valves, vs equipment
  const V = (I.valves || []).map(v => ({ ...v, aabb: obbAabb(v.obb) }));
  for (const v of V) {
    for (const A of P) {
      if (!aabbHit(v.aabb, A.box, 0)) continue;
      const la = toLocal(v.obb, A.a), lb = toLocal(v.obb, A.b), host = A.run === v.run;
      if (host && !A.arc && Math.hypot(la[1], la[2]) < 1 && Math.hypot(lb[1], lb[2]) < 1) continue;   // host pipe through the body
      // PSV = angle valve: inlet along X, outlet along Z, the turn inside the body
      if (host && v.kind === 'psv' && Math.abs(la[1]) < 1 && Math.abs(lb[1]) < 1 && ((Math.abs(la[0]) < 1 && Math.abs(lb[0]) < 1) || A.arc)) continue;
      if (v.ports && v.ports.includes(A.run)) continue;   // branch taken off this body by design (3-way TCV, strainer drain, separator top)
      if (I.skipValvePipe && I.skipValvePipe(v, A)) continue;
      // the host tube may run on beyond the end faces: shrink the box along the pipe axis by the tube radius for it
      const bmn = host ? [v.obb.min[0] + A.r, v.obb.min[1], v.obb.min[2]] : v.obb.min, bmx = host ? [v.obb.max[0] - A.r, v.obb.max[1], v.obb.max[2]] : v.obb.max;
      const h = segBox(la, lb, bmn, bmx, Math.min(15, A.r));
      if (h.d >= A.r - tol) continue;
      const wp = add(add(add(v.obb.c, v.obb.X, h.p[0]), v.obb.Y, h.p[1]), v.obb.Z, h.p[2]);
      if (A.run !== v.run && inZone(wp, A.run, v.run)) continue;
      add1({ code: 'H3', runs: [v.run, A.run], p: wp, depth: A.r - h.d, msg: `${v.tag || v.kind} (${v.run}) ↔ 배관 ${A.run}: ${Math.round(A.r - h.d)} mm 겹침` });
    }
    for (const e of I.equip) { if (!aabbHit(v.aabb, e, 0)) continue; if (obbObb(v.obb, boxAsObb(e), tol)) add1({ code: 'H3', runs: [v.run], other: e.id, p: v.obb.c, msg: `${v.tag || v.kind} (${v.run}) ↔ ${e.id}: 밸브가 기기·프레임과 겹침` }); }
  }
  for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) {
    const a = V[i], b = V[j]; if (!aabbHit(a.aabb, b.aabb, 0)) continue;
    if (I.skipValveValve && I.skipValveValve(a, b)) continue;
    if (obbObb(a.obb, b.obb, tol)) add1({ code: 'H3', runs: [a.run, b.run], p: add(a.obb.c, sub(b.obb.c, a.obb.c), 0.5), msg: `${a.tag || a.kind} (${a.run}) ↔ ${b.tag || b.kind} (${b.run}): 밸브끼리 겹침 (핸들휠·구동부 포함)` });
  }
  // H5 items on elbows / overlapping each other (AI only: arc positions along the route)
  for (const it of I.items || []) {
    const run = runById.get(it.run); if (!run) continue; const Pp = run.pts, R = br(run.size);
    const segs = []; let acc = 0; for (let i = 0; i + 1 < Pp.length; i++) { const L = len(sub(Pp[i + 1], Pp[i])); segs.push({ s0: acc, L, tA: i > 0 ? R : (run.startClear || 0), tB: i + 2 < Pp.length ? R : (run.endClear || 0) }); acc += L; }
    const list = it.list.filter(x => x.type !== 'gap' && x.type !== 'riser').sort((a, b) => a.s - b.s);
    for (const x of list.filter(x => x.type !== 'psv')) { const lo = x.s - x.len / 2, hi = x.s + x.len / 2, sg = segs.find(q => x.s >= q.s0 - 0.5 && x.s <= q.s0 + q.L + 0.5);
      if (sg && (lo < sg.s0 + sg.tA - 1 || hi > sg.s0 + sg.L - sg.tB + 1)) add1({ code: 'H5', runs: [it.run], p: x.p, msg: `${x.tag || x.type} (${it.run}): 엘보·분기 구간에 걸침` }); }
    for (let i = 0; i + 1 < list.length; i++) { const a = list[i], b = list[i + 1]; if (a.s + a.len / 2 > b.s - b.len / 2 + 1) add1({ code: 'H5', runs: [it.run], p: b.p, msg: `${a.tag || a.type} / ${b.tag || b.type} (${it.run}): 부품끼리 ${Math.round(a.s + a.len / 2 - (b.s - b.len / 2))} mm 겹침` }); }
  }
  // H6 branch points
  const onParent = {};
  for (const j of I.joins || []) {
    const rp = runById.get(j.parent), rc = runById.get(j.child); if (!rp || !rc) continue;
    const Pp = rp.pts, R = br(rp.size), need = od(rc.size) / 2 + 10; let acc = 0, s = null, seg = -1;
    for (let i = 0; i + 1 < Pp.length; i++) { const a = Pp[i], b = Pp[i + 1], L = len(sub(b, a)); const t = dot(sub(j.p, a), norm(sub(b, a)));
      if (t > -1 && t < L + 1 && len(sub(add(a, norm(sub(b, a)), t), j.p)) < 1) { s = acc + t; seg = i; const tA = i > 0 ? R : 0, tB = i + 2 < Pp.length ? R : 0;
        if (t < tA + need - 1 || L - t < tB + need - 1) add1({ code: 'H6', runs: [j.child, j.parent], p: j.p, msg: `${j.child} → ${j.parent}: 분기가 엘보에 붙음 (엘보 끝에서 ${Math.round(Math.min(t - tA, L - t - tB))} mm)` });
        break; }
      acc += L; }
    if (s == null) continue;
    const its = (I.items || []).find(x => x.run === j.parent);
    if (its) for (const x of its.list) if (x.type !== 'gap' && x.type !== 'riser' && !BYDESIGN.test(x.type) && Math.abs(x.s - s) < x.len / 2 + need) add1({ code: 'H6', runs: [j.child, j.parent], p: j.p, msg: `${j.child} → ${j.parent}: 분기가 ${x.tag || x.type} 위에 있음` });
    (onParent[j.parent] = onParent[j.parent] || []).push({ s, child: j.child, o: od(rc.size), p: j.p });
  }
  for (const [par, list] of Object.entries(onParent)) { list.sort((a, b) => a.s - b.s);
    for (let i = 0; i + 1 < list.length; i++) { const a = list[i], b = list[i + 1], need = (a.o + b.o) / 2 + 30;
      if (b.s - a.s < need && len(sub(a.p, b.p)) < need) add1({ code: 'H6', runs: [a.child, b.child], p: b.p, msg: `${a.child} / ${b.child} → ${par}: 분기끼리 ${Math.round(b.s - a.s)} mm (필요 ${Math.round(need)})` }); } }
  // one violation per (code, runs, other) within 250 mm
  const out = [];
  for (const v of viol) { const key = v.code + '|' + [...v.runs].sort().join('|') + '|' + (v.other || '');
    if (out.some(o => o.key === key && len(sub(o.p, v.p)) < 250)) continue; out.push({ ...v, key }); }
  const counts = {}; for (const v of out) counts[v.code] = (counts[v.code] || 0) + 1;
  return { hard: out, counts, total: out.length, pieces: P.length };
}

// ---------- inputs ----------
// real equipment + frame from the STEP tree (everything that is not piping)
export function equipFromTree(tree) {
  // equipment packages carry their own nozzle piping (JIMC_ pipes, flanges, elbows, valves): that is piping, not equipment
  const PIPING = /^JIMC|PIPE|FLANGE|Elbow|TEE|COUPLING|CAP\(|GATE|GLOBE|Globe|CHECK|Check|VALVE|REDUCER|SOCKOLET|GASKET|STRAINER|^PSV|^PRV|^FCV|^TCV|^FE |^S\.G/;
  return tree.meshes.filter(x => !(/SPOOL ASSY|GASKET/.test(x.node) && !/^KS/.test(x.name)) && !(PIPING.test(x.name) && !/^KS/.test(x.name)))
    .map((x, i) => ({ id: (/^KS/.test(x.name) ? '프레임 ' : '') + (x.name || x.node.split('/').pop()).replace(/\s*\d{10,}$/, '').slice(0, 40), min: x.box.min, max: x.box.max }));
}
// AI routes (draft-routes.json) -> checker input. Joins come from the saved startJoin / endJoin, else from geometry.
export function fromRoutes(routes, ENV, ports) {
  const byId = new Map(routes.map(r => [r.id, r]));
  const onPoly = (p, poly) => { for (let i = 0; i + 1 < poly.length; i++) { const a = poly[i], b = poly[i + 1], L = len(sub(b, a)), t = dot(sub(p, a), norm(sub(b, a))); if (t > -0.5 && t < L + 0.5 && len(sub(add(a, norm(sub(b, a)), t), p)) < 1) return true; } return false; };
  const joins = [];
  for (const r of routes) for (const [end, p] of [['start', r.poly[0]], ['end', r.poly[r.poly.length - 1]]]) {
    const saved = r[end + 'Join'];
    const par = saved ? saved.route : (routes.find(q => q.id !== r.id && onPoly(p, q.poly)) || {}).id;
    if (par) joins.push({ child: r.id, parent: par, p, end });
  }
  const portPts = ports ? Object.values(ports).map(x => x.p) : [];
  const runs = routes.map(r => { const js = joins.filter(j => j.child === r.id);
    const clr = end => { const j = js.find(x => x.end === end); return j ? od(byId.get(j.parent).size) / 2 + 10 : 0; };   // nozzle face: items may start right at it
    return { id: r.id, size: r.size, pts: r.poly, startClear: clr('start'), endClear: clr('end'),
      ports: [r.poly[0], r.poly[r.poly.length - 1]].filter(p => portPts.some(q => len(sub(p, q)) < 1)) }; });
  const VALVE = /^(globe|gate|ball|check|psv|prv|pcv|fcv|tcv3way|strainer|sightglass|orifice|bellows|sep)$/;
  const valves = [], items = [];
  for (const r of routes) {
    const segAt = s => { let acc = 0; for (let i = 0; i + 1 < r.poly.length; i++) { const L = len(sub(r.poly[i + 1], r.poly[i])); if (s <= acc + L + 1e-6) return { i, t: s - acc, d: norm(sub(r.poly[i + 1], r.poly[i])) }; acc += L; } const n = r.poly.length - 1; return { i: n - 1, t: len(sub(r.poly[n], r.poly[n - 1])), d: norm(sub(r.poly[n], r.poly[n - 1])) }; };
    const list = [];
    for (const x of r.placed) {
      const sg = segAt(x.s), p = add(r.poly[sg.i], sg.d, sg.t); list.push({ ...x, p });
      if (!VALVE.test(x.type)) continue;
      const size = x.vsize || (x.size || r.size).split('x')[0];
      const env = envelope(ENV, x.type, size, x.len);
      let stem = x.stem || defaultStem(sg.d);
      if (x.type === 'psv' && !x.stem) stem = segAt(x.s + 300).d;
      const vports = BYDESIGN.test(x.type) ? joins.filter(j => j.parent === r.id && len(sub(j.p, p)) < x.len / 2 + 5).map(j => j.child) : [];
      const ob = valveObb(env, p, sg.d, stem);
      valves.push({ id: r.id + ':' + (x.tag || x.type) + '@' + Math.round(x.s), run: r.id, kind: x.type, tag: x.tag, obb: ob, ports: vports,
        manual: MANUAL.test(x.type), hw: add(p, ob.Z, env.max[2]), stemDir: ob.Z, wheelR: Math.max(-env.min[1], env.max[1]), axisP: p });
    }
    items.push({ run: r.id, list });
  }
  return { runs, valves, joins, items };
}
// real STEP piping (real-graph.json) -> checker input: straight pipes only (real fittings are real), real valve boxes
export function fromReal(G, tree) {
  const NP = new Map(G.nodes.map(n => [n.id, n]));
  const pipes = G.edges.map((e, i) => ({ e, i })).filter(x => x.e.kind === 'pipe');
  const runs = pipes.map(({ e, i }) => ({ id: 'R' + i, size: e.size, pts: [NP.get(e.a).p, NP.get(e.b).p], elbows: false, nodes: [e.a, e.b],
    ports: [e.a, e.b].filter(n => NP.get(n).port).map(n => NP.get(n).p) }));
  // graph neighbourhood (4 hops over pipes + fittings) = connected through fittings, may touch
  const adj = new Map(); for (const e of G.edges) for (const [a, b] of [[e.a, e.b], [e.b, e.a]]) (adj.get(a) || adj.set(a, []).get(a)).push(b);
  const near = new Map(); for (const r of runs) { const seen = new Set(r.nodes); let fr = [...r.nodes];
    for (let h = 0; h < 4; h++) { const nx = []; for (const n of fr) for (const m of adj.get(n) || []) if (!seen.has(m)) { seen.add(m); nx.push(m); } fr = nx; } near.set(r.id, seen); }
  const runOf = new Map(runs.map(r => [r.id, r]));
  const skipPair = (A, B) => { const ra = runOf.get(A.run), rb = runOf.get(B.run); const s = near.get(A.run); return rb.nodes.some(n => s.has(n)); };
  const VAL = /Globe|GLOBE|GATE|CHECK|Check|PSV|PRV|FCV|TCV|STRAINER|S\.G/;
  const valves = tree.meshes.filter(x => /SPOOL ASSY/.test(x.node) && VAL.test(x.name)).map((x, i) => ({ id: 'V' + i, run: 'valve' + i, kind: x.name.replace(/\s*\d{10,}$/, '').slice(0, 30), tag: x.name.replace(/\s*\d{10,}$/, '').slice(0, 30), obb: boxAsObb(x.box),
    manual: /Globe|GLOBE|GATE/.test(x.name), ...(/Globe|GLOBE|GATE/.test(x.name) ? realHandwheel(x, tree) || {} : {}) }));
  // a real pipe that ends at (or within a flange of) a valve body is its connection, not a clash
  const skipValvePipe = (v, A) => [A.a, A.b].some(p => ptBox(p, v.obb.min, v.obb.max) < 80);
  return { runs, valves, joins: [], skipPair, skipValvePipe };
}

// ---------- v7.9 operability (soft): can a person reach and turn the handwheel? ----------
// valves carry hw (handwheel centre), stemDir, wheelR (fromRoutes / fromReal). Flags per manual valve:
//   high  handwheel above `hi` over the floor      low   below `lo`
//   deep  further than `reach` inside the skid sides (horizontal)
//   tight less than `hand` free space around the handwheel rim (other pipes, equipment, frame)
//   down  stem points below horizontal
export const MANUAL = /^(globe|gate|ball)$/;
export function operability(I, o = {}) {
  const floor = o.floor || 0, skid = o.skid, hi = o.hi || 2000, lo = o.lo || 300, reachMax = o.reach || 700, hand = o.hand || 50;
  const P = []; for (const r of I.runs) pieces(r, P, []);
  const list = [];
  for (const v of I.valves || []) { if (!v.hw || !v.manual) continue;
    const h = v.hw[2] - floor;
    const reach = skid ? Math.max(0, Math.min(v.hw[0] - skid.min[0], skid.max[0] - v.hw[0], v.hw[1] - skid.min[1], skid.max[1] - v.hw[1])) : 0;
    let gap = Infinity, by = null;
    for (const A of P) { if (o.skipPipe && o.skipPipe(v, A)) continue;
      if (A.run === v.run && v.axisP && segSeg(v.axisP, v.axisP, A.a, A.b).d < 5) continue;   // the host pipe through the body
      const d = segSeg(v.hw, v.hw, A.a, A.b).d - A.r - v.wheelR; if (d < gap) { gap = d; by = '배관 ' + A.run; } }
    for (const e of I.equip || []) { const d = ptBox(v.hw, e.min, e.max) - v.wheelR; if (d < gap) { gap = d; by = e.id; } }
    for (const w of I.valves) { if (w === v) continue; const bb = obbAabb(w.obb), d = ptBox(v.hw, bb.min, bb.max) - v.wheelR; if (d < gap) { gap = d; by = '밸브 ' + (w.tag || w.kind) + ' (' + w.run + ')'; } }
    const dir = v.stemDir[2] > 0.7 ? 'up' : v.stemDir[2] < -0.7 ? 'down' : 'side';
    const flags = []; if (h > hi) flags.push('high'); if (h < lo) flags.push('low'); if (reach > reachMax) flags.push('deep'); if (gap < hand - 1) flags.push('tight'); if (dir === 'down') flags.push('down');
    list.push({ id: v.id, run: v.run, kind: v.kind, tag: v.tag, hw: v.hw.map(Math.round), h: Math.round(h), reach: Math.round(reach), gap: Math.round(gap), by, dir, flags });
  }
  const counts = { high: 0, low: 0, deep: 0, tight: 0, down: 0 }; let ok = 0;
  for (const x of list) { for (const f of x.flags) counts[f]++; if (!x.flags.length) ok++; }
  const band = (a, b) => list.filter(x => x.h >= a && x.h < b).length;
  return { n: list.length, ok, counts, bands: { '<300': band(-1e9, 300), '300-600': band(300, 600), '600-1800': band(600, 1800), '1800-2000': band(1800, 2000), '>2000': band(2000, 1e9) },
    dirs: { up: list.filter(x => x.dir === 'up').length, side: list.filter(x => x.dir === 'side').length, down: list.filter(x => x.dir === 'down').length }, list };
}
// real valve mesh box -> handwheel: pipe axis from a touching pipe / flange box, stem = the side the box sticks out most
export function realHandwheel(x, tree) {
  const VAL = /Globe|GLOBE|GATE|CHECK|Check|PSV|PRV|FCV|TCV|STRAINER|S\.G/;
  const mn = x.box.min, mx = x.box.max, vc = mn.map((v, k) => (v + mx[k]) / 2);
  const cands = tree.meshes.filter(q => q !== x && /PIPE|FLANGE/i.test(q.name) && !/^KS/.test(q.name) && !VAL.test(q.name) && q.box.min.every((v, k) => v - 5 < mx[k] && q.box.max[k] + 5 > mn[k]))
    .map(q => { const s = q.box.max.map((v, k) => v - q.box.min[k]); return { ax: /PIPE/i.test(q.name) ? s.indexOf(Math.max(...s)) : s.indexOf(Math.min(...s)), c: q.box.min.map((v, k) => (v + q.box.max[k]) / 2) }; });
  if (!cands.length) return null;
  const votes = [0, 1, 2].map(k => cands.filter(c => c.ax === k).length), ax = votes.indexOf(Math.max(...votes)), cl = cands.find(c => c.ax === ax).c;
  const c = [0, 1, 2].map(k => (k === ax ? vc[k] : cl[k])), perp = [0, 1, 2].filter(k => k !== ax), asym = perp.map(k => (mx[k] - c[k]) - (c[k] - mn[k]));
  const si = Math.abs(asym[0]) >= Math.abs(asym[1]) ? 0 : 1, sAx = perp[si], oAx = perp[1 - si], sg = Math.sign(asym[si]) || 1;
  const hw = c.slice(); hw[sAx] = sg > 0 ? mx[sAx] : mn[sAx];
  const stemDir = [0, 0, 0]; stemDir[sAx] = sg;
  return { hw, stemDir, wheelR: (mx[oAx] - mn[oAx]) / 2, axisP: c, stemLen: Math.abs(hw[sAx] - c[sAx]) };
}
