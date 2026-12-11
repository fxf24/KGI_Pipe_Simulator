// v6 route-overlap metric: how much of the AI centre line lies on the real (STEP) centre line, and the reverse.
// "near" = within TOL mm of a real pipe of the same bore class (main 3"/2-1/2" vs small <= 2").
import { sub, add, len, dot } from '../pipe-model.js';
export const MAIN = ['3', '2-1/2'];
export const TRAIN_IDS = new Set(['DIS-A', 'DIS-B', 'SUP', 'TCV-B', 'COOL-OUT', 'RET', 'SUC-B', 'FCV', 'FCV-BYP', 'CWS', 'CWR',
  'PSV101A', 'PSV101B', 'PSV102A', 'PSV102B', 'PSV104A', 'PSV104B']);
export const splitOf = id => (TRAIN_IDS.has(id) ? 'train' : 'test');
const cls = s => (MAIN.includes(s) ? 'main' : 'small');
const dSeg = (p, s) => { const d = sub(s.b, s.a), L2 = dot(d, d); const t = L2 ? Math.max(0, Math.min(1, dot(sub(p, s.a), d) / L2)) : 0; return len(sub(p, add(s.a, d, t))); };
const samples = (poly, step) => { const out = []; for (let i = 0; i + 1 < poly.length; i++) { const a = poly[i], d = sub(poly[i + 1], a), L = len(d); for (let t = step / 2; t < L; t += step) out.push(add(a, d, t / L)); } return out; };

// routes: [{ id, size, poly }]; G = real-graph.json; edgeLabel = rules.json edgeLabel
export function overlap(routes, G, edgeLabel, TOL = 150, STEP = 25) {
  const NP = new Map(G.nodes.map(n => [n.id, n.p]));
  const real = G.edges.map((e, i) => ({ a: NP.get(e.a), b: NP.get(e.b), c: cls(e.size), lab: edgeLabel[i] })).filter(s => len(sub(s.b, s.a)) > 0.5);
  const ai = routes.map(r => ({ id: r.id, c: cls(r.size), lab: splitOf(r.id), poly: r.poly, segs: r.poly.slice(0, -1).map((a, i) => ({ a, b: r.poly[i + 1] })) }));
  const res = { train: { aiLen: 0, aiNear: 0, realLen: 0, realNear: 0 }, test: { aiLen: 0, aiNear: 0, realLen: 0, realNear: 0 }, routes: [] };
  for (const r of ai) {
    const cand = real.filter(s => s.c === r.c); let n = 0, tot = 0;
    for (const p of samples(r.poly, STEP)) { tot++; if (cand.some(s => dSeg(p, s) < TOL)) n++; }
    res[r.lab].aiLen += tot * STEP; res[r.lab].aiNear += n * STEP; res.routes.push({ id: r.id, split: r.lab, len: tot * STEP, near: tot ? +(n / tot).toFixed(2) : 0 });
  }
  for (const s of real) {
    const cand = ai.filter(r => r.c === s.c && r.lab === s.lab).flatMap(r => r.segs);
    for (const p of samples([s.a, s.b], STEP)) { res[s.lab].realLen += STEP; if (cand.some(q => dSeg(p, q) < TOL)) res[s.lab].realNear += STEP; }
  }
  for (const k of ['train', 'test']) { const x = res[k]; x.precision = +(x.aiNear / x.aiLen).toFixed(3); x.recall = +(x.realNear / x.realLen).toFixed(3); x.f1 = +(2 * x.precision * x.recall / (x.precision + x.recall || 1)).toFixed(3); }
  return res;
}
