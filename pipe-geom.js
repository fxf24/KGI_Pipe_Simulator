// three.js geometry for a pipe-model.js graph. Port of tools/GlbBuilder.cs (same shapes and materials),
// output in meters, Y-up, site coordinates: x = E, y = EL, z = -N.
import * as THREE from 'three';
import { SIZES, node, seg, segsAt, other, segDir, pointOnSeg, dirAway, norm } from './pipe-model.js';

const SEG = 32;
// name -> [r, g, b (linear), metallic, roughness]
const MAT = {
  pipe: [0.62, 0.65, 0.68, 0.8, 0.35], flange: [0.32, 0.35, 0.40, 0.7, 0.45], valve: [0.20, 0.36, 0.62, 0.4, 0.50],
  handwheel: [0.80, 0.12, 0.10, 0.2, 0.50], support: [0.95, 0.72, 0.10, 0.0, 0.60], steel: [0.45, 0.50, 0.55, 0.5, 0.55],
};

// ---- vector math in meters (three.js frame) ----
const V = (x, y, z) => ({ x, y, z });
const vadd = (a, b, s = 1) => V(a.x + b.x * s, a.y + b.y * s, a.z + b.z * s);
const vsub = (a, b) => V(a.x - b.x, a.y - b.y, a.z - b.z);
const vmul = (a, s) => V(a.x * s, a.y * s, a.z * s);
const vdot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const vcross = (a, b) => V(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const vnorm = a => { const l = Math.hypot(a.x, a.y, a.z) || 1; return V(a.x / l, a.y / l, a.z / l); };
const perp = a => vnorm(vcross(a, Math.abs(a.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0)));
export const P = a => V(a[0] / 1000, a[2] / 1000, -a[1] / 1000);   // [E, N, EL] mm -> meters
const D = a => vnorm(V(a[0], a[2], -a[1]));

class Mesh {
  constructor() { this.pos = []; this.nrm = []; this.idx = []; }
  add(p, n) { this.pos.push(p.x, p.y, p.z); this.nrm.push(n.x, n.y, n.z); return this.pos.length / 3 - 1; }
}

export class PipeGeometryBuilder {
  constructor() { this.meshes = {}; }
  M(mat) { return this.meshes[mat] || (this.meshes[mat] = new Mesh()); }

  tube(m, pts, tans, r) {
    const start = m.pos.length / 3;
    let n = perp(tans[0]);
    for (let i = 0; i < pts.length; i++) {
      const t = tans[i];
      n = vnorm(vsub(n, vmul(t, vdot(n, t))));
      const b = vcross(t, n);
      for (let s = 0; s <= SEG; s++) {
        const a = 2 * Math.PI * s / SEG, d = vadd(vmul(n, Math.cos(a)), b, Math.sin(a));
        m.add(vadd(pts[i], d, r), d);
      }
    }
    const ring = SEG + 1;
    for (let i = 0; i < pts.length - 1; i++)
      for (let s = 0; s < SEG; s++) {
        const a = start + i * ring + s, c = a + ring;
        m.idx.push(a, a + 1, c, a + 1, c + 1, c);
      }
  }
  cyl(m, c, axis, len, r) { const h = vmul(axis, len / 2); this.tube(m, [vsub(c, h), vadd(c, h)], [axis, axis], r); }
  disk(m, c, axis, rIn, rOut) {
    const n = perp(axis), b = vcross(axis, n), start = m.pos.length / 3;
    for (let s = 0; s <= SEG; s++) {
      const a = 2 * Math.PI * s / SEG, d = vadd(vmul(n, Math.cos(a)), b, Math.sin(a));
      m.add(vadd(c, d, rIn), axis); m.add(vadd(c, d, rOut), axis);
    }
    for (let s = 0; s < SEG; s++) { const i = start + s * 2; m.idx.push(i, i + 1, i + 3, i, i + 3, i + 2); }
  }
  solidCyl(m, c, axis, len, r, bore) {
    this.cyl(m, c, axis, len, r);
    this.disk(m, vadd(c, axis, len / 2), axis, bore, r);
    this.disk(m, vadd(c, axis, -len / 2), vmul(axis, -1), bore, r);
  }

  // ---- components (mm in, like GlbBuilder) ----
  run(points, od, bendR) {   // points: [[E, N, EL], ...]
    const m = this.M('pipe'), r = od / 2000, R = bendR / 1000, c = points.map(P);
    const pts = [c[0]], tans = [vnorm(vsub(c[1], c[0]))];
    for (let i = 1; i < c.length - 1; i++) {
      const d1 = vnorm(vsub(c[i], c[i - 1])), d2 = vnorm(vsub(c[i + 1], c[i]));
      const cos = Math.max(-1, Math.min(1, vdot(d1, d2)));
      if (cos > 0.9999) continue;
      const th = Math.acos(cos), T = R * Math.tan(th / 2);
      const s = vsub(c[i], vmul(d1, T)), nr = vnorm(vsub(d2, vmul(d1, cos))), ctr = vadd(s, nr, R);
      const k = Math.max(4, Math.floor(th / (Math.PI / 2) * 16));
      for (let j = 0; j <= k; j++) {
        const t = th * j / k;
        pts.push(vadd(vsub(ctr, vmul(nr, R * Math.cos(t))), d1, R * Math.sin(t)));
        tans.push(vnorm(vadd(vmul(d1, Math.cos(t)), nr, Math.sin(t))));
      }
    }
    pts.push(c[c.length - 1]); tans.push(vnorm(vsub(c[c.length - 1], c[c.length - 2])));
    this.tube(m, pts, tans, r);
  }
  flange(c, axis, od, thick, bore) { this.solidCyl(this.M('flange'), P(c), D(axis), thick / 1000, od / 2000, bore / 2000); }
  valve(c, axis, stemDir, pipeOd, length) {
    const C = P(c), A = D(axis), S = D(stemDir), r = pipeOd / 2000, L = length / 1000;
    this.solidCyl(this.M('valve'), C, A, L * 0.55, r * 1.9, 0);
    this.solidCyl(this.M('valve'), vadd(C, S, r * 2.2), S, r * 4.4, r * 1.2, 0);
    const stemLen = Math.max(0.06, r * 3);
    this.solidCyl(this.M('steel'), vadd(C, S, r * 4.4 + stemLen / 2), S, stemLen, Math.max(0.004, r * 0.18), 0);
    const wheelR = Math.max(0.05, r * 3.2);
    this.solidCyl(this.M('handwheel'), vadd(C, S, r * 4.4 + stemLen), S, 0.012, wheelR, wheelR * 0.8);
  }
  cap(c, axis, od) { this.solidCyl(this.M('flange'), P(c), D(axis), od / 1000 * 0.6, od / 2000 * 1.15, 0); }
  // Oriented box: center (mm), unit axes u, v, w ([E, N, EL]) and half sizes (mm).
  box(mat, c, u, v, w, hu, hv, hw) {
    const m = this.M(mat), C = P(c), U = vmul(D(u), hu / 1000), Vv = vmul(D(v), hv / 1000), W = vmul(D(w), hw / 1000);
    const faces = [[U, Vv, W], [vmul(U, -1), W, Vv], [Vv, W, U], [vmul(Vv, -1), U, W], [W, U, Vv], [vmul(W, -1), Vv, U]];
    for (const [f, a, b] of faces) {
      const n = vnorm(f), q = (sa, sb) => vadd(vadd(vadd(C, f), a, sa), b, sb);
      const s0 = m.add(q(-1, -1), n); m.add(q(1, -1), n); m.add(q(1, 1), n); m.add(q(-1, 1), n);
      m.idx.push(s0, s0 + 1, s0 + 2, s0, s0 + 2, s0 + 3);
    }
  }

  toGroup() {
    const g = new THREE.Group();
    for (const [name, md] of Object.entries(this.meshes)) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(md.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(md.nrm, 3));
      geo.setIndex(md.idx);
      const c = MAT[name], mat = new THREE.MeshStandardMaterial({ metalness: c[3], roughness: c[4], side: THREE.DoubleSide });
      mat.color.setRGB(c[0], c[1], c[2], THREE.LinearSRGBColorSpace);
      const mesh = new THREE.Mesh(geo, mat); mesh.name = name; g.add(mesh);
    }
    return g;
  }
}

// Splits the graph into polylines through nodes where exactly two same-size segments meet (elbows bend inside a polyline).
export function chains(m) {
  const deg = id => segsAt(m, id).length;
  const through = (nid, size) => { const ss = segsAt(m, nid); return ss.length === 2 && ss[0].size === ss[1].size && ss[0].size === size; };
  const used = new Set(), out = [];
  const walk = (start, s0) => {
    const ids = [start]; let s = s0, cur = start;
    for (;;) {
      used.add(s.id); cur = other(s, cur); ids.push(cur);
      if (!through(cur, s.size)) break;
      const nx = segsAt(m, cur).find(x => !used.has(x.id)); if (!nx) break;
      s = nx;
    }
    out.push({ size: s0.size, nodes: ids });
  };
  for (const n of m.nodes) if (!through(n.id, (segsAt(m, n.id)[0] || {}).size) && deg(n.id))
    for (const s of segsAt(m, n.id)) if (!used.has(s.id)) walk(n.id, s);
  for (const s of m.segments) if (!used.has(s.id)) walk(s.a, s);   // loops
  return out;
}

export function buildScene(m) {
  const b = new PipeGeometryBuilder();
  for (const c of chains(m)) {
    const S = SIZES[c.size];
    b.run(c.nodes.map(id => node(m, id).p), S.od, S.br);
  }
  for (const p of m.parts) {
    if (p.seg) {
      const s = seg(m, p.seg); if (!s) continue;
      const S = SIZES[s.size], d = segDir(m, s), at = pointOnSeg(m, s, p.at);
      if (p.type === 'valve') {
        const stem = p.stem || (Math.abs(d[2]) > 0.7 ? [0, 1, 0] : [0, 0, 1]);
        b.valve(at, d, stem, S.od, S.vl);
      } else if (p.type === 'flange') b.flange(at, d, S.fl, S.ft, S.od - 6);
      else if (p.type === 'support') {
        const r = S.od / 2, w = Math.max(100, S.od + 40), sh = S.od > 100 ? 100 : 60;
        const hz = Math.hypot(d[0], d[1]);
        if (hz > 0.7) {
          const u = norm([d[0], d[1], 0]), v = [-u[1], u[0], 0], up = [0, 0, 1];
          b.box('support', [at[0], at[1], at[2] - r - sh / 2], u, v, up, 50, w / 2, sh / 2);
          b.box('steel', [at[0], at[1], at[2] - r - sh - 75], u, v, up, 75, 500, 75);
        } else b.solidCyl(b.M('support'), P(at), D(d), 0.06, (S.od + 40) / 2000, S.od / 2000);
      }
    } else if (p.node) {
      const ss = segsAt(m, p.node); if (!ss.length) continue;
      const S = SIZES[ss[0].size], inward = dirAway(m, ss[0], p.node), np = node(m, p.node).p;
      if (p.type === 'cap') b.cap(add3(np, inward, -5), inward.map(x => -x), S.od);
      else if (p.type === 'blind') {
        b.flange(add3(np, inward, S.ft / 2), inward, S.fl, S.ft, S.od - 6);
        b.flange(add3(np, inward, -S.ft / 2), inward, S.fl, S.ft, 0);
      }
    }
  }
  const g = b.toGroup(); g.name = m.name || 'pipe';
  return g;
}
const add3 = (a, d, s) => [a[0] + d[0] * s, a[1] + d[1] * s, a[2] + d[2] * s];
