// Shapes of the AI piping draft, shared by the 3D page (index.html) and the AR page (../ar.html):
// pipes (pipe-geom), reducers and valves cut out of the as-built skid shape file, and the equipment and frame of that file.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { pointAt } from './router.js';
import { SIZES, segDir, pointOnSeg } from '../pipe-model.js';
import { buildScene, P } from '../pipe-geom.js';

const SZ = t => t.trim().replace(/^1-1_2$/, '1-1/2').replace('2 1_2', '2-1/2').replace('1 1_2', '1-1/2').replace('3_4', '3/4').replace('1_2', '1/2').replace(/^0\.75$/, '3/4');
const MAIN = ['3', '2-1/2'];
const segDirAt = (poly, s) => { let acc = 0; for (let i = 0; i + 1 < poly.length; i++) { const d = poly[i + 1].map((v, k) => v - poly[i][k]), L = Math.hypot(...d); if (s <= acc + L) return d.map(v => v / L); acc += L; } return [1, 0, 0]; };

// m = draft model (pipe-model format 1), routes = draft routes, tree = part list of the as-built STEP model.
// Returns the pipe groups (three frame, metres) and the functions that add valves and reducers once the shape file is loaded.
// shared = { templates, redT } of an earlier call: the part templates are cut out of the shape file once and reused when the model is edited.
export function createDraft({ m, routes, tree, shared }) {
const TKIND = [['psv', /PSV/], ['prv', /PRV/], ['fcv', /FCV/], ['tcv3way', /TCV/], ['strainer', /STRAINER/i], ['sightglass', /S\.?G.?VALVE/], ['orifice', /FE.?VALVE/],
  ['check', /check/i], ['globe', /globe/i], ['gate', /GATE/]];
const ALIAS = { pcv: 'prv' };                                                    // no PCV in the real model: PRV look-alike
const tkind = k => ALIAS[k] || k;
const KIND_DRAWN = new Set(['psv', 'prv', 'pcv', 'globe', 'gate', 'fcv', 'tcv3way', 'check', 'ball', 'strainer', 'sightglass', 'orifice', 'bellows', 'sep']);
// v7: kinds with no STEP template are drawn as plain shapes of the same envelope check.js uses (no fake handwheels)
function plainShape(kind, size, len) {
  const S = SIZES[size] || SIZES['3'], o = S.od, g = new THREE.Group();
  const cyl = (r, l, ax, off = [0, 0, 0]) => { const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, l, 24), valveMat); if (ax === 'x') c.rotation.z = Math.PI / 2; c.position.set(...off); g.add(c); };
  if (kind === 'ball') { const L = len || S.vl, R = S.fl / 2;
    cyl(R, S.ft, 'x', [-L / 2 + S.ft / 2, 0, 0]); cyl(R, S.ft, 'x', [L / 2 - S.ft / 2, 0, 0]);
    const b = new THREE.Mesh(new THREE.SphereGeometry(R * 0.85, 24, 16), valveMat); g.add(b);
    cyl(o * 0.12, R + 0.6 * o, 'z', [0, 0, (R + 0.6 * o) / 2]);   // stem
    const lever = new THREE.Mesh(new THREE.BoxGeometry(Math.max(L, 2.4 * o), o * 0.25, o * 0.1), valveMat); lever.position.set(Math.max(L, 2.4 * o) / 2 - o * 0.3, 0, R + 1.2 * o - o * 0.05); g.add(lever); }
  else if (kind === 'bellows') { const L = len || 250, n = 7; for (let i = 0; i < n; i++) cyl(o / 2 * (i % 2 ? 1.25 : 1.45), L / n, 'x', [-L / 2 + L / n * (i + 0.5), 0, 0]); }
  else { cyl(o / 2 * 2.4, len || 400, 'x'); }   // air separator body
  g.children.forEach(c => { if (c.rotation.z === 0 && c.geometry.type === 'CylinderGeometry') c.rotation.x = Math.PI / 2; });   // three cylinders run along Y: stems along local Z
  return g;
}
// v7.18: reducers. pipe-geom draws a size change as a plain step, so the view showed no reducer at all. Work on a copy of the
// model used only for drawing: the size-change node moves to the large end of the reducer (a nozzle reducer gets a short piece
// of the nozzle size), and a cone is drawn over the reducer length.
const md = { ...m, nodes: m.nodes.map(n => ({ ...n, p: [...n.p] })), segments: m.segments.map(s => ({ ...s })), parts: m.parts.map(p => ({ ...p })) };
const cones = [], redDone = new Set();
{
  const nd = id => md.nodes.find(n => n.id === id), v3 = (a, b) => a.map((x, i) => x - b[i]), ln = a => Math.hypot(...a);
  const sizeAtPoint = (rid, q) => { const s = md.segments.find(s => s.note === rid && (() => { const a = nd(s.a).p, b = nd(s.b).p; return Math.abs(ln(v3(q, a)) + ln(v3(b, q)) - ln(v3(b, a))) < 1.5; })()); return s ? s.size : null; };
  for (const r of routes) { const total = r.poly.reduce((a, p, i) => (i ? a + ln(v3(p, r.poly[i - 1])) : 0), 0);
    for (const x of r.placed) { if (x.type !== 'reducer') continue; try {
      const h = x.len / 2, c = pointAt(r.poly, x.s), u = segDirAt(r.poly, x.s), pa = c.map((v, i) => v - u[i] * h), pb = c.map((v, i) => v + u[i] * h);
      const [s1, s2] = x.size.split('x'), sa0 = sizeAtPoint(r.id, c.map((v, i) => v - u[i] * (h + 5))), sb0 = sizeAtPoint(r.id, c.map((v, i) => v + u[i] * (h + 5)));
      if (!sa0 && !sb0) continue;   // edited model: no pipe where the route put this reducer (found from the model below)
      let sa = sa0, sb = sb0;
      if (sa0 && sb0 && sa0 !== sb0) {   // in-line reducer: the model changes size at its centre -> move that node to the large end
        const n = md.nodes.find(n => ln(v3(n.p, c)) < 12 && md.segments.filter(s => s.a === n.id || s.b === n.id).length === 2); if (!n) continue;
        const big = SIZES[sa0].od > SIZES[sb0].od ? -1 : 1, mv = u.map(v => v * h * big);
        for (const s of md.segments) if (s.a === n.id) { const a = nd(s.a).p, b = nd(s.b).p, d = v3(b, a), L = ln(d), sh = mv.reduce((t, v, i) => t + v * d[i] / L, 0); for (const p of md.parts) if (p.seg === s.id) p.at -= sh; }
        { const dl = v3(n.p, c), al = dl.reduce((t, v, i) => t + v * u[i], 0); for (let i = 0; i < 3; i++) { const o = dl[i] - al * u[i]; pa[i] += o; pb[i] += o; } }   // model nodes are snapped to 10 mm: put the reducer on the model centre line
        n.p = n.p.map((v, i) => v + mv[i]); redDone.add(n.id);
      } else {   // reducer at a nozzle: the line keeps its size, the nozzle side gets the other size
        const other = s1 === (sa0 || sb0) ? s2 : s1, atStart = x.s < total / 2, endP = atStart ? r.poly[0] : r.poly[r.poly.length - 1];
        const en = md.nodes.find(n => ln(v3(n.p, endP)) < 12), s = en && md.segments.find(s => s.note === r.id && (s.a === en.id || s.b === en.id)); if (!s) continue;
        const on = nd(s.a === en.id ? s.b : s.a).p, w = v3(on, en.p).map(v => v / ln(v3(on, en.p))), dn = atStart ? x.s - h : total - x.s - h, cut = dn + x.len;   // along the model segment (nodes are snapped to 10 mm)
        const near = en.p.map((v, i) => v + w[i] * dn), far = en.p.map((v, i) => v + w[i] * cut);
        // v7.21: the model may already change size inside the reducer (N2S / N2V: a short nozzle-size piece, then the line size).
        // Adding a second node past it folded the pipe back on itself (a vertex at 6e14 m = lines shooting out of the view).
        const onId = s.a === en.id ? s.b : s.a, nx = md.segments.filter(q => q !== s && (q.a === onId || q.b === onId));
        if (ln(v3(on, en.p)) < cut - 0.5 && nx.length === 1 && nx[0].size !== s.size) {
          const q = nx[0], mvd = cut - ln(v3(on, en.p)); if (q.a === onId) for (const p of md.parts) if (p.seg === q.id) p.at -= mvd;
          redDone.add(onId); nd(onId).p = far; for (let i = 0; i < 3; i++) { (atStart ? pa : pb)[i] = near[i]; (atStart ? pb : pa)[i] = far[i]; }
          cones.push({ pa, pb, sa: atStart ? s.size : q.size, sb: atStart ? q.size : s.size, ra: SIZES[atStart ? s.size : q.size].od / 2, rb: SIZES[atStart ? q.size : s.size].od / 2, main: MAIN.includes(s.size) || MAIN.includes(q.size), tag: `${r.id} ${x.size}` }); continue; }
        const nn = { id: 'red' + cones.length + r.id, p: far }; md.nodes.push(nn); redDone.add(nn.id);
        for (let i = 0; i < 3; i++) { (atStart ? pa : pb)[i] = near[i]; (atStart ? pb : pa)[i] = far[i]; }
        if (s.a === en.id) { for (const p of md.parts) if (p.seg === s.id) p.at -= cut; md.segments.push({ ...s, id: s.id + 'r', a: en.id, b: nn.id, size: other }); s.a = nn.id; }
        else { md.segments.push({ ...s, id: s.id + 'r', a: nn.id, b: en.id, size: other }); s.b = nn.id; }
        if (atStart) sa = other; else sb = other; if (!sa) sa = sb0; if (!sb) sb = sa0;
      }
      cones.push({ pa, pb, sa, sb, ra: SIZES[sa].od / 2, rb: SIZES[sb].od / 2, main: MAIN.includes(sa) || MAIN.includes(sb), tag: `${r.id} ${x.size}` });
    } catch (e) { /* edited model: the pipe is no longer where the route put this reducer, so it is drawn as a plain step */ } } }
}
// Reducers the routes did not give (an edited model: the pipe was moved, or a new size change was drawn): every point where a
// straight pipe changes size gets a reducer of the length used for that size pair, drawn like the in-line reducers above.
{
  const nd = id => md.nodes.find(n => n.id === id), v3 = (a, b) => a.map((x, i) => x - b[i]), ln = a => Math.hypot(...a);
  const lenOf = {}; for (const r of routes) for (const x of r.placed) if (x.type === 'reducer') { const [a, b] = x.size.split('x'); lenOf[a + 'x' + b] = lenOf[b + 'x' + a] = x.len; }
  for (const n of md.nodes) { if (redDone.has(n.id)) continue;
    const ss = md.segments.filter(s => s.a === n.id || s.b === n.id); if (ss.length !== 2 || ss[0].size === ss[1].size || !SIZES[ss[0].size] || !SIZES[ss[1].size]) continue;
    const [s1, s2] = ss, o1 = nd(s1.a === n.id ? s1.b : s1.a).p, o2 = nd(s2.a === n.id ? s2.b : s2.a).p, d1 = v3(n.p, o1), d2 = v3(o2, n.p), L1 = ln(d1), L2 = ln(d2);
    const u = d1.map(v => v / L1); if (d2.reduce((t, v, i) => t + v * u[i], 0) / L2 < 0.999) continue;   // a bend, not a straight size change
    const big = SIZES[s1.size].od > SIZES[s2.size].od, key = (big ? s1.size : s2.size) + 'x' + (big ? s2.size : s1.size), t = shared && shared.redT[key];
    const len = lenOf[key] || (t && t.L) || 89, h = len / 2; if (L1 < h + 1 || L2 < h + 1) continue;
    const c = [...n.p], pa = c.map((v, i) => v - u[i] * h), pb = c.map((v, i) => v + u[i] * h), mv = u.map(v => v * h * (big ? -1 : 1));
    for (const s of ss) if (s.a === n.id) { const a = nd(s.a).p, b = nd(s.b).p, d = v3(b, a), L = ln(d), sh = mv.reduce((q, v, i) => q + v * d[i] / L, 0); for (const p of md.parts) if (p.seg === s.id) p.at -= sh; }
    n.p = n.p.map((v, i) => v + mv[i]);
    cones.push({ pa, pb, sa: s1.size, sb: s2.size, ra: SIZES[s1.size].od / 2, rb: SIZES[s2.size].od / 2, main: MAIN.includes(s1.size) || MAIN.includes(s2.size), tag: `model ${key}` });
  }
}
const subModel = keep => { const segs = md.segments.filter(keep), ids = new Set(segs.map(s => s.id)); return { ...md, segments: segs, parts: md.parts.filter(p => (!p.seg || ids.has(p.seg)) && !KIND_DRAWN.has(p.kind || '')) }; };
const paint = (g, color) => { const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5 }); g.traverse(o => { if (o.isMesh) o.material = mat; }); return g; };
const gMain = paint(buildScene(subModel(s => MAIN.includes(s.size))), 0x1f6feb);
const gSb = paint(buildScene(subModel(s => !MAIN.includes(s.size))), 0x0fa3a3);
const draftMain = [gMain], draftSb = [gSb];
for (const c of cones) { const a = P(c.pa), b = P(c.pb), A = new THREE.Vector3(a.x, a.y, a.z), B = new THREE.Vector3(b.x, b.y, b.z), L = A.distanceTo(B);
  const k = new THREE.Mesh(new THREE.CylinderGeometry(c.rb / 1000 * 1.02, c.ra / 1000 * 1.02, L, 32, 1, false), (c.main ? gMain : gSb).children[0].material);
  k.position.copy(A).add(B).multiplyScalar(0.5); k.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize()); k.name = 'reducer ' + c.tag; (c.main ? gMain : gSb).add(k); c.mesh = k; }
window.__cones = cones;
const V3 = a => P(a), mm = v => v / 1000;
const sizeOf = name => { if (/0[._]75/.test(name)) return '3/4'; const r = name.match(/(?:^|[\s_])(\d(?:[- ]1_2)?|[13]_[24])(?=\s*in|\(|\s*x|\s*\d{6,}|$)/); return r ? r[1].replace(/[- ]1_2/, '-1/2').replace('_', '/') : null; };
const valveMat = new THREE.MeshStandardMaterial({ color: 0x3d4652, metalness: 0.4, roughness: 0.45 });
const gValves = new THREE.Group();   // added to the skid group (STEP frame) once the templates exist
const templates = shared ? shared.templates : [];
function buildTemplates(root, U) {   // root = glb scene in STEP frame, U = glb units per mm
  root.updateMatrixWorld(true); const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const all = []; root.traverse(o => { if (!o.isMesh) return; let chain = ''; for (let p = o; p && p !== root; p = p.parent) chain += '/' + p.name;
    const M = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld); const box = new THREE.Box3().setFromBufferAttribute(o.geometry.attributes.position).applyMatrix4(M);
    all.push({ o, chain, M, box }); });
  const runs = all.filter(x => /PIPE|FLANGE/i.test(x.chain) && !/^KS/.test(x.o.name));
  for (const v of all) {
    const kd = TKIND.find(([, re]) => re.test(v.chain)); if (!kd) continue;
    // glb names are sanitised (spaces -> _, numbered), so take the original STEP name of the mesh at the same place
    const vc0 = v.box.getCenter(new THREE.Vector3()).divideScalar(U).toArray();
    const st = tree.meshes.reduce((a, x) => { const d = x.box.min.reduce((t, mn, k) => t + Math.abs((mn + x.box.max[k]) / 2 - vc0[k]), 0); return d < a.d ? { d, x } : a; }, { d: Infinity }).x;
    const size = sizeOf(st ? st.name : v.o.name) || '3'; if (templates.some(t => t.kind === kd[0] && t.size === size)) continue;
    // pipe axis + centre line from a touching pipe (long axis) or flange (thin axis)
    const near = v.box.clone().expandByScalar(5 * U); let axis = -1, cl = null;
    const cands = runs.filter(x => x.box.intersectsBox(near)).map(x => { const s = x.box.getSize(new THREE.Vector3()).toArray(); const ax = /PIPE/i.test(x.chain) ? s.indexOf(Math.max(...s)) : s.indexOf(Math.min(...s)); return { x, ax, c: x.box.getCenter(new THREE.Vector3()).toArray() }; });
    const pick = kd[0] === 'psv' ? cands.find(q => q.ax === 2 && q.c[2] < v.box.min.z + 20 * U) || cands[0] : cands[0];   // PSV: inlet comes from below
    if (!pick) continue; axis = pick.ax; cl = pick.c;
    const vc = v.box.getCenter(new THREE.Vector3()).toArray(), mn = v.box.min.toArray(), mx = v.box.max.toArray();
    const c = [0, 1, 2].map(k => (k === axis ? vc[k] : cl[k]));
    const perp = [0, 1, 2].filter(k => k !== axis), asym = perp.map(k => (mx[k] - c[k]) - (c[k] - mn[k]));
    const si = Math.abs(asym[0]) >= Math.abs(asym[1]) ? 0 : 1, stemAx = perp[si], stemSign = Math.sign(asym[si]) || 1;
    const X = new THREE.Vector3().setComponent(axis, 1), Z = new THREE.Vector3().setComponent(stemAx, stemSign), Y = new THREE.Vector3().crossVectors(Z, X);
    const toLocal = new THREE.Matrix4().makeBasis(X, Y, Z).invert().multiply(new THREE.Matrix4().makeTranslation(-c[0], -c[1], -c[2])).multiply(v.M);
    const geo = v.o.geometry.clone().applyMatrix4(toLocal); geo.computeVertexNormals();
    templates.push({ kind: kd[0], size, od: SIZES[size] ? SIZES[size].od : 89, geo, U });
  }
}
// v7.19: reducers with the REAL reducer shapes from the STEP model (one template per size pair), instead of plain cones.
// Template frame: X = axis from the large end to the small end, origin in the middle. The axis is found from the vertices:
// the one whose two end rings have the radii of the two pipe sizes (the bounding box of a 3" x 2-1/2" reducer is a cube).
const redT = shared ? shared.redT : {}, redNote = { real: 0, cone: [] };
function buildReducers(root, U) {
  root.updateMatrixWorld(true); const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), all = [];
  root.traverse(o => { if (!o.isMesh) return; const M = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld), box = new THREE.Box3().setFromBufferAttribute(o.geometry.attributes.position).applyMatrix4(M); all.push({ o, M, c: box.getCenter(new THREE.Vector3()).divideScalar(U).toArray(), s: box.getSize(new THREE.Vector3()).divideScalar(U).toArray() }); });
  for (const x of tree.meshes) { const r = /REDUCER_CON-\d+ (.+?)_x(.+?) _S/.exec(x.name); if (!r) continue;
    const big = SZ(r[1]), small = SZ(r[2]), key = big + 'x' + small; if (redT[key] || !SIZES[big] || !SIZES[small]) continue;
    const xc = x.box.min.map((v, k) => (v + x.box.max[k]) / 2), xs = x.box.min.map((v, k) => x.box.max[k] - v);
    const g0 = all.reduce((a, q) => { const d = q.c.reduce((t, v, k) => t + Math.abs(v - xc[k]) + Math.abs(q.s[k] - xs[k]), 0); return d < a.d ? { d, q } : a; }, { d: Infinity }); if (g0.d > 5) continue;
    const geo = g0.q.o.geometry.clone().applyMatrix4(g0.q.M); geo.computeBoundingBox(); const bb = geo.boundingBox, pos = geo.attributes.position, c = bb.getCenter(new THREE.Vector3()).toArray(), mn = bb.min.toArray(), mx = bb.max.toArray();
    let best = null;
    for (let ax = 0; ax < 3; ax++) { const o2 = [0, 1, 2].filter(k => k !== ax), L = mx[ax] - mn[ax], end = [0, 0];
      for (let i = 0; i < pos.count; i++) { const p = [pos.getX(i), pos.getY(i), pos.getZ(i)], t = (p[ax] - mn[ax]) / L, rr = Math.hypot(p[o2[0]] - c[o2[0]], p[o2[1]] - c[o2[1]]) / U; if (t < 0.03) end[0] = Math.max(end[0], rr); if (t > 0.97) end[1] = Math.max(end[1], rr); }
      const lo = Math.min(...end), hi = Math.max(...end), err = Math.abs(hi - SIZES[big].od / 2) + Math.abs(lo - SIZES[small].od / 2);
      if (!best || err < best.err) best = { ax, err, sign: end[0] > end[1] ? 1 : -1, L: L / U, rBig: hi, rSmall: lo }; }
    const X = new THREE.Vector3().setComponent(best.ax, best.sign), Y = new THREE.Vector3().setComponent((best.ax + 1) % 3, 1), Z = new THREE.Vector3().crossVectors(X, Y);
    geo.applyMatrix4(new THREE.Matrix4().makeBasis(X, Y, Z).invert().multiply(new THREE.Matrix4().makeTranslation(-c[0], -c[1], -c[2]))); geo.computeVertexNormals();
    redT[key] = { geo, U, L: best.L, rBig: Math.round(best.rBig * 10) / 10, rSmall: Math.round(best.rSmall * 10) / 10, err: Math.round(best.err * 10) / 10 };
  }
}
function placeReducers(sceneRoot) {
  const gm = new THREE.Group(), gs = new THREE.Group(); sceneRoot.add(gm, gs); draftMain.push(gm); draftSb.push(gs);
  for (const c of cones) { const bigA = c.ra > c.rb, key = (bigA ? c.sa : c.sb) + 'x' + (bigA ? c.sb : c.sa), t = redT[key];
    if (!t) { redNote.cone.push(c.tag); continue; }
    const pB = bigA ? c.pa : c.pb, pS = bigA ? c.pb : c.pa, d = new THREE.Vector3(pS[0] - pB[0], pS[1] - pB[1], pS[2] - pB[2]), len = d.length(); d.normalize();
    const Y = new THREE.Vector3(Math.abs(d.x) < 0.9 ? 1 : 0, Math.abs(d.x) < 0.9 ? 0 : 1, 0); Y.addScaledVector(d, -Y.dot(d)).normalize(); const Z = new THREE.Vector3().crossVectors(d, Y);
    const mesh = new THREE.Mesh(t.geo, c.mesh.material); mesh.matrixAutoUpdate = false; mesh.name = 'reducer ' + c.tag;
    mesh.matrix.makeBasis(d, Y, Z).scale(new THREE.Vector3(len / t.L, 1.02, 1.02)).setPosition((pB[0] + pS[0]) / 2 * t.U, (pB[1] + pS[1]) / 2 * t.U, (pB[2] + pS[2]) / 2 * t.U);
    (c.main ? gm : gs).add(mesh); c.mesh.visible = false; c.mesh.parent.remove(c.mesh); c.real = key; redNote.real++;
  }
  window._reducers = `reducer templates: ${Object.entries(redT).map(([k, t]) => `${k} (L ${Math.round(t.L)}, r ${t.rBig}/${t.rSmall})`).join(', ')} - real shape ${redNote.real}, cone ${redNote.cone.length}${redNote.cone.length ? ': ' + redNote.cone.join(', ') : ''}`; console.log(window._reducers);
}
const outDirOf = {}; for (const r of routes) for (const p of r.placed) if (/^(psv|prv|pcv)$/.test(p.type)) outDirOf[p.tag || p.type.toUpperCase()] = segDirAt(r.poly, p.s + 300);
function placeValves() {
  const placed = { n: 0, miss: [] };
  for (const p of m.parts) {
    if (!KIND_DRAWN.has(p.kind) || !p.seg) continue;
    const s = m.segments.find(x => x.id === p.seg); if (!s) continue;
    const vs = p.vsize || s.size, k = tkind(p.kind), want = SIZES[vs].od; let cand = templates.filter(t => t.kind === k);
    if (k === 'globe' && want < 65 && templates.some(t => t.kind === 'gate')) cand = templates.filter(t => t.kind === 'gate');   // v7.13: small globes drawn with the gate body (see check.js envelope)
    const d = new THREE.Vector3(...(p.dir || segDir(m, s))), c = pointOnSeg(m, s, p.at);
    // v7.18: an angle PSV sits at a corner: its outlet follows the pipe that leaves the corner (was a point 300 mm further along the route)
    let psvOut = null;
    if (p.kind === 'psv') { const nn = [s.a, s.b].map(id => m.nodes.find(n => n.id === id)).sort((a, b) => Math.hypot(...a.p.map((v, i) => v - c[i])) - Math.hypot(...b.p.map((v, i) => v - c[i])))[0];
      const o = m.segments.find(x => x !== s && (x.a === nn.id || x.b === nn.id)); if (o) { const q = m.nodes.find(n => n.id === (o.a === nn.id ? o.b : o.a)).p, v = q.map((t, i) => t - nn.p[i]), L = Math.hypot(...v); psvOut = v.map(t => t / L); } }
    let st = new THREE.Vector3(...(psvOut || p.stem || (p.kind === 'psv' && outDirOf[p.tag] ? outDirOf[p.tag] : (Math.abs(d.z) > 0.7 ? [0, 1, 0] : [0, 0, 1]))));
    st.addScaledVector(d, -st.dot(d)); if (st.lengthSq() < 1e-6) st.set(Math.abs(d.x) < 0.9 ? 1 : 0, Math.abs(d.x) < 0.9 ? 0 : 1, 0).addScaledVector(d, -(Math.abs(d.x) < 0.9 ? d.x : d.y)); st.normalize();
    const Y = new THREE.Vector3().crossVectors(st, d), U0 = templates.length ? templates[0].U : 1;
    if (!cand.length) {   // ball / bellows / separator: plain shape
      const routeItem = routes.flatMap(r => r.placed).find(x => x.type === p.kind && Math.abs((x.vsize ? SIZES[x.vsize].od : 0) - want) < 1) || {};
      const g = plainShape(p.kind, vs, routeItem.len); g.matrixAutoUpdate = false;
      g.matrix.makeBasis(d, Y, st).scale(new THREE.Vector3(U0, U0, U0)).setPosition(c[0] * U0, c[1] * U0, c[2] * U0); gValves.add(g); placed.n++; continue; }
    const t = cand.reduce((a, b) => (Math.abs(Math.log(b.od / want)) < Math.abs(Math.log(a.od / want)) ? b : a));
    const sc = want / t.od;
    // v7.18: the template origin is the middle of the body height; move the body so its outlet centre line meets the outlet pipe
    if (p.kind === 'psv') { if (t.xOut === undefined) { t.geo.computeBoundingBox(); const zM = t.geo.boundingBox.max.z, pos = t.geo.attributes.position; let sx = 0, n = 0; for (let i = 0; i < pos.count; i++) if (pos.getZ(i) > zM * 0.92) { sx += pos.getX(i); n++; } t.xOut = n ? sx / n : 0; }
      const sh = t.xOut * sc / t.U; for (let i = 0; i < 3; i++) c[i] -= d.getComponent(i) * sh; }
    const mesh = new THREE.Mesh(t.geo, valveMat); mesh.matrixAutoUpdate = false;
    mesh.matrix.makeBasis(d, Y, st).scale(new THREE.Vector3(sc, sc, sc)).setPosition(c[0] * t.U, c[1] * t.U, c[2] * t.U);
    gValves.add(mesh); placed.n++;
  }
  return placed;
}
  return { md, cones, gMain, gSb, draftMain, draftSb, gValves, valveMat, templates, redT, redNote, buildTemplates, placeValves, buildReducers, placeReducers };
}

// The whole draft as one group in the three frame (x = E, y = EL, z = -N, metres), for the AR page:
// draft pipes, valves and reducers in their real part shapes, plus the equipment and frame. The as-built piping is left out.
// rebuild(model) draws an edited model again with the same part templates (the equipment and frame stay).
export async function loadDraftAssembly(onProgress = () => {}) {
  const base = new URL('./out/', import.meta.url);
  const [tree, m, routes] = await Promise.all(['step-tree.json', 'draft-model.json', 'draft-routes.json'].map(u => fetch(new URL(u, base)).then(r => r.json())));
  const group = new THREE.Group();
  const g = await new Promise((res, rej) => new GLTFLoader().load(new URL('skid-lite.glb', base).href, res, e => { if (e.total) onProgress(e.loaded / e.total); }, rej));
  const eqMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, transparent: true, opacity: 0.45, depthWrite: false });
  const drop = [];
  g.scene.traverse(o => { if (!o.isMesh) return; if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals(); let chain = ''; for (let p = o; p; p = p.parent) chain += '/' + p.name;
    if (/SPOOL.?ASSY|GASKET/i.test(chain) && !/^KS/.test(o.name)) drop.push(o); else o.material = eqMat; });
  const sz = new THREE.Box3().setFromObject(g.scene).getSize(new THREE.Vector3()), U = Math.max(sz.x, sz.y, sz.z) > 100 ? 1 : 0.001;   // glb units per mm
  let D = createDraft({ m, routes, tree });
  D.buildTemplates(g.scene, U); D.buildReducers(g.scene, U);
  for (const o of drop) { o.parent.remove(o); o.geometry.dispose(); }   // as-built piping: used for the part templates only
  const skid = new THREE.Group(); skid.rotation.x = -Math.PI / 2; skid.add(g.scene); group.add(skid);   // STEP Z-up -> three Y-up
  const shared = { templates: D.templates, redT: D.redT };
  let parts = [], placed = 0;
  const draw = d => {
    for (const o of parts) { o.parent && o.parent.remove(o); o.traverse(x => { if (x.isMesh && !shared.templates.some(t => t.geo === x.geometry) && !Object.values(shared.redT).some(t => t.geo === x.geometry)) x.geometry.dispose(); }); }
    D = d; group.add(D.gMain, D.gSb); placed = D.placeValves().n; g.scene.add(D.gValves); D.placeReducers(g.scene);
    parts = [D.gMain, D.gSb, D.gValves, ...D.draftMain.slice(1), ...D.draftSb.slice(1)];
  };
  draw(D);
  return { group, model: m, get placed() { return placed; }, rebuild: model => draw(createDraft({ m: model, routes, tree, shared })) };
}
