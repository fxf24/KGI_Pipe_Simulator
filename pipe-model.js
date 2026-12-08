// Editable piping model: a graph of nodes (site coordinates, mm, [E, N, EL]) joined by straight pipe segments.
// Elbows are implied at nodes where two segments meet at an angle, tees where three or more meet.
// Parts sit on a segment (distance in mm from its node a) or on a node (pipe ends).
//
// { format: 1, id, name, service, size, seq,
//   nodes:    [{ id, p: [E, N, EL] }],
//   segments: [{ id, a, b, size, note? }],
//   parts:    [{ id, type: 'valve'|'flange'|'support', seg, at, stem? } | { id, type: 'cap'|'blind', node }],
//   refPoints, markers, bomPipeM, notes, confidence, source: 'drawing'|'local' }

// Nominal size -> pipe OD, ASME 150 flange OD / thickness, long-radius elbow radius, flanged valve face-to-face (mm).
// The first four rows match tools/build-line.ps1 (the drawn lines use them).
export const SIZES = {
  '1/2':   { od: 21.3,  fl: 89,  ft: 11.5, br: 38,  vl: 108 },
  '3/4':   { od: 26.7,  fl: 99,  ft: 14,   br: 38,  vl: 90 },
  '1':     { od: 33.4,  fl: 108, ft: 14.3, br: 38,  vl: 127 },
  '1-1/2': { od: 48.3,  fl: 127, ft: 17.5, br: 57,  vl: 165 },
  '2':     { od: 60.3,  fl: 152, ft: 19,   br: 76,  vl: 178 },
  '3':     { od: 88.9,  fl: 191, ft: 23.9, br: 114, vl: 203 },
  '4':     { od: 114.3, fl: 229, ft: 23.9, br: 152, vl: 229 },
  '6':     { od: 168.3, fl: 279, ft: 25,   br: 229, vl: 403 },
  '8':     { od: 219.1, fl: 343, ft: 28.6, br: 305, vl: 292 },
  '10':    { od: 273.1, fl: 406, ft: 30.2, br: 381, vl: 330 },
  '12':    { od: 323.9, fl: 483, ft: 31.8, br: 457, vl: 356 },
};
export const SIZE_LIST = Object.keys(SIZES);
export const PART_NAMES = { valve: '밸브', flange: '플랜지', support: '서포트', cap: '캡', blind: '블라인드 플랜지' };

// ---------- small vector helpers (mm, [E, N, EL]) ----------
export const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const len = a => Math.hypot(a[0], a[1], a[2]);
export const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const round1 = a => a.map(v => Math.round(v * 10) / 10);
// Design grid: pipe cannot be cut to the millimetre, so every node coordinate and every dimensioned part position
// (valve, support, branch) is a whole 10 mm. Centre-to-centre dimensions and elevations then never carry a units digit.
// Flanges are not snapped: they sit at a fixed face-to-face offset from their valve.
export const GRID = 10;
export const snap = v => Math.round(v / GRID) * GRID;
export const snap3 = p => p.map(snap);
// Puts an existing (saved / imported) model on the grid.
export function snapModel(m) {
  for (const n of m.nodes) n.p = snap3(n.p);
  for (const p of m.parts) if (p.seg && p.type !== 'flange') p.at = snap(p.at);
  return m;
}

// Direction from plan angle (degrees from East toward North) and slope (degrees, + up).
export function dirFromAngles(az, slope = 0) {
  const a = az * Math.PI / 180, s = slope * Math.PI / 180;
  return [Math.cos(s) * Math.cos(a), Math.cos(s) * Math.sin(a), Math.sin(s)];
}
export function anglesOf(d) {
  const h = Math.hypot(d[0], d[1]);
  return { az: h < 1e-9 ? 0 : (Math.atan2(d[1], d[0]) * 180 / Math.PI + 360) % 360, slope: Math.atan2(d[2], h) * 180 / Math.PI };
}
export const PRESET_DIRS = {
  E: [1, 0, 0], W: [-1, 0, 0], N: [0, 1, 0], S: [0, -1, 0], U: [0, 0, 1], D: [0, 0, -1],
  NE: dirFromAngles(45), NW: dirFromAngles(135), SW: dirFromAngles(225), SE: dirFromAngles(315),
};
export const DIR_NAMES = { E: '동', W: '서', N: '북', S: '남', U: '위', D: '아래', NE: '북동', NW: '북서', SW: '남서', SE: '남동' };

// ---------- graph access ----------
export const node = (m, id) => m.nodes.find(n => n.id === id);
export const seg = (m, id) => m.segments.find(s => s.id === id);
export const segsAt = (m, nid) => m.segments.filter(s => s.a === nid || s.b === nid);
export const other = (s, nid) => (s.a === nid ? s.b : s.a);
export const segLen = (m, s) => len(sub(node(m, s.b).p, node(m, s.a).p));
export const segDir = (m, s) => norm(sub(node(m, s.b).p, node(m, s.a).p));
export const pointOnSeg = (m, s, at) => add(node(m, s.a).p, segDir(m, s), at);
// unit vector pointing from node nid into segment s
export const dirAway = (m, s, nid) => norm(sub(node(m, other(s, nid)).p, node(m, nid).p));

const nextId = (m, prefix) => prefix + (++m.seq);

export function newModel(meta = {}) {
  return { format: 1, id: meta.id || 'local-' + Date.now().toString(36), name: meta.name || '새 라인', service: meta.service || '',
    size: meta.size || '2', seq: 0, nodes: [], segments: [], parts: [], refPoints: meta.refPoints || [], markers: meta.markers || [],
    notes: meta.notes || [], source: meta.source || 'local' };
}
export function addNode(m, p) { const n = { id: nextId(m, 'n'), p: snap3(p) }; m.nodes.push(n); return n.id; }
export function addSeg(m, a, b, size, note) {
  const s = { id: nextId(m, 's'), a, b, size: size || m.size }; if (note) s.note = note;
  m.segments.push(s); return s.id;
}
export function addPart(m, part) {
  const p = { id: nextId(m, 'p'), ...part }; if (p.seg && p.type !== 'flange') p.at = snap(p.at);
  m.parts.push(p); return p.id;
}

// Splits a segment at distance 'at' from node a; returns the new node id. Parts move to the half they lie on.
export function splitSeg(m, sid, at) {
  const s = seg(m, sid), L = segLen(m, s);
  at = snap(at);
  if (at <= 0.5) return s.a;
  if (at >= L - 0.5) return s.b;
  const nid = addNode(m, pointOnSeg(m, s, at));
  const s2 = { id: nextId(m, 's'), a: nid, b: s.b, size: s.size }; if (s.note) s2.note = s.note;
  s.b = nid; m.segments.push(s2);
  for (const p of m.parts) if (p.seg === sid && p.at > at) { p.seg = s2.id; p.at = Math.round((p.at - at) * 10) / 10; }
  return nid;
}

// Joins the two segments at a degree-2 node into one straight segment (node removed). Returns the new segment id.
export function mergeAt(m, nid) {
  const ss = segsAt(m, nid);
  if (ss.length !== 2 || m.parts.some(p => p.node === nid)) return null;
  const [s1, s2] = ss, a = other(s1, nid), b = other(s2, nid);
  const l1 = segLen(m, s1), l2 = segLen(m, s2);
  const s = { id: nextId(m, 's'), a, b, size: s1.size }; if (s1.note || s2.note) s.note = s1.note || s2.note;
  for (const p of m.parts) {
    if (p.seg === s1.id) { p.seg = s.id; p.at = s1.a === a ? p.at : l1 - p.at; }
    else if (p.seg === s2.id) { p.seg = s.id; p.at = l1 + (s2.a === nid ? p.at : l2 - p.at); }
  }
  m.segments = m.segments.filter(x => x !== s1 && x !== s2); m.segments.push(s);
  m.nodes = m.nodes.filter(n => n.id !== nid);
  return s.id;
}

// Removes degree-2 nodes where the pipe runs straight on with the same size (keeps the graph small after edits / import).
export function simplify(m) {
  for (let again = true; again;) {
    again = false;
    for (const n of m.nodes) {
      const ss = segsAt(m, n.id);
      if (ss.length !== 2 || ss[0].size !== ss[1].size || (ss[0].note || '') !== (ss[1].note || '')) continue;
      if (m.parts.some(p => p.node === n.id)) continue;
      if (dot(dirAway(m, ss[0], n.id), dirAway(m, ss[1], n.id)) > -0.99999) continue;
      if (mergeAt(m, n.id)) { again = true; break; }
    }
  }
  return m;
}

// Bend angle (degrees, 0 = straight on) at a degree-2 node.
export function bendAngle(m, nid) {
  const ss = segsAt(m, nid); if (ss.length !== 2) return null;
  const c = Math.max(-1, Math.min(1, -dot(dirAway(m, ss[0], nid), dirAway(m, ss[1], nid))));
  return Math.acos(c) * 180 / Math.PI;
}
const STD_BENDS = [45, 90];
export const isStdBend = a => STD_BENDS.some(s => Math.abs(a - s) < 0.5);

// Elbow cut-back length at a node (mm along each pipe), 0 if none.
export function elbowTrim(m, nid) {
  const a = bendAngle(m, nid); if (!a || a < 0.5) return 0;
  const s = segsAt(m, nid), R = SIZES[s[0].size].br;
  return R * Math.tan(a * Math.PI / 360);
}

export function warnings(m) {
  const w = [];
  for (const n of m.nodes) {
    const ss = segsAt(m, n.id);
    if (ss.length === 2) {
      const a = bendAngle(m, n.id);
      if (a > 0.5 && !isStdBend(a)) w.push({ node: n.id, text: `비규격 각도 엘보 ${a.toFixed(1)}°` });
      if (a > 0.5 && ss[0].size !== ss[1].size) w.push({ node: n.id, text: `엘보 앞뒤 관경이 다름 (${ss[0].size}" / ${ss[1].size}")` });
    }
  }
  for (const s of m.segments) {
    const need = elbowTrim(m, s.a) + elbowTrim(m, s.b), L = segLen(m, s);
    if (L < need - 0.5) w.push({ seg: s.id, text: `배관 ${Math.round(L)} mm가 엘보 반경보다 짧음 (최소 ${Math.round(need)} mm)` });
  }
  return w;
}

// Material take-off.
export function bom(m) {
  const pipe = {}, elbows = {}, tees = {}, count = { valve: {}, flange: {}, support: 0, cap: {}, blind: {} };
  for (const s of m.segments) pipe[s.size] = (pipe[s.size] || 0) + segLen(m, s);
  for (const n of m.nodes) {
    const ss = segsAt(m, n.id);
    if (ss.length === 2) {
      const a = bendAngle(m, n.id); if (a < 0.5) continue;
      const k = `${ss[0].size}|${isStdBend(a) ? Math.round(a) : a.toFixed(1)}`; elbows[k] = (elbows[k] || 0) + 1;
    } else if (ss.length >= 3) {
      const sz = ss.map(s => s.size).sort((x, y) => SIZES[y].od - SIZES[x].od);
      const k = sz[0] === sz[sz.length - 1] ? sz[0] : `${sz[0]}×${sz[sz.length - 1]}`; tees[k] = (tees[k] || 0) + 1;
    }
  }
  for (const p of m.parts) {
    if (p.type === 'support') { count.support++; continue; }
    const size = p.seg ? seg(m, p.seg).size : (segsAt(m, p.node)[0] || { size: m.size }).size;
    count[p.type][size] = (count[p.type][size] || 0) + 1;
  }
  return { pipe, elbows, tees, ...count };
}

// ---------- BOM description per piping class (the line number's last field, e.g. 6"-CWS-00001-A1C) ----------
// Standard ASME / ASTM wording as written in the issued ISO bills of material. 1-1/2" and smaller fittings are
// socket-weld CL3000; valves of 1-1/2" and up are flanged.
const GALV = '/GALVANIZED';
const CS_SMALL = { pipe: 'SCH80 PE SMLS A106-B', fit: 'CL3000 SW A105', flange: 'ASME150 RF SW A105', valve: 'API800 SW BB-OSY A105 13CR-HFS' };
export const CLASS_SPEC = {
  A1C: { pipe: 'SCH STD BE ERW A53-B', fit: 'SCH STD BW SMLS A234-WPB', flange: 'ASME150 RF SO A105', blind: 'ASME150 RF A105', cap: "CL3000 SCR'D A105",
    valve: 'ASME150 RF BB-OSY A216-WCB 13CR-HFS', small: CS_SMALL },
  A2C: { pipe: 'SCH80 BE SMLS A106-B', fit: 'SCH80 BW SMLS A234-WPB', flange: 'ASME150 RF WN SCH80 A105', blind: 'ASME150 RF A105', cap: "CL3000 SCR'D A105",
    valve: 'ASME150 RF BB-OSY A216-WCB 13CR-HFS', small: CS_SMALL },
  A3C: { pipe: 'SCH STD BE ERW A53-B' + GALV, fit: 'SCH STD BW SMLS A234-WPB' + GALV, flange: 'ASME150 RF WN SCH STD A105' + GALV, blind: 'ASME150 RF A105' + GALV,
    cap: "CL3000 SCR'D A105" + GALV, valve: 'ASME150 RF BB-OSY A216-WCB 13CR-HFS',
    small: { pipe: 'SCH80 PE SMLS A106-B' + GALV, fit: 'CL3000 SW A105' + GALV, flange: 'ASME150 RF SW A105' + GALV, valve: CS_SMALL.valve } },
  A1S: { pipe: 'SCH40S PE EFW A312-TP304', fit: 'CL3000 SW A182-F304', flange: 'ASME150 RF SW A182-F304', blind: 'ASME150 RF A182-F304', cap: "CL3000 SCR'D A182-F304",
    valve: 'ASME150 RF FULL BORE A351-CF8 TYPE304/PTFE', ball: true,
    small: { pipe: 'SCH40S PE EFW A312-TP304', fit: 'CL3000 SW A182-F304', flange: 'ASME150 RF SW A182-F304', valve: 'API800 SW FULL BORE A182-F304 TYPE304/PTFE' } },
};
export const lineClass = m => { const k = (/-([A-Z]\d[A-Z])(?:-|$)/.exec(m.name || '') || [])[1]; return CLASS_SPEC[k] ? k : null; };
// item: 'pipe' | 'elbow' | 'tee' | 'valve' | 'flange' | 'blind' | 'cap' | 'support'; size: '2', '3/4' or '6×2' (tees: header size first)
export function describe(cls, item, size) {
  const c = CLASS_SPEC[cls]; if (!c || item === 'support') return '';
  const main = String(size).split('×')[0], od = (SIZES[main] || {}).od || 0;
  const small = od <= SIZES['1-1/2'].od + 0.1;
  if (item === 'valve') return od >= SIZES['1-1/2'].od - 0.1 ? c.valve : c.small.valve;
  if (item === 'blind' || item === 'cap') return c[item];
  if (item === 'tee' && teeKind(size).kind === 'olet') return c.small.fit;   // sockolet: CL3000 SW forged
  const k = item === 'elbow' || item === 'tee' ? 'fit' : item;
  return small ? c.small[k] : c[k];
}
// Branch fitting from a tee key ('2', '6×2', '6×3/4'): a 3/4" or smaller branch off a 2-1/2" or larger header is a
// sockolet (issued ISOs: 6"x3/4" SOL.; skid spools: 3"x3/4", 3"x1/2"), a smaller branch otherwise a reducing tee.
export function teeKind(key) {
  const [a, b = a] = String(key).split('×');
  if (a === b) return { kind: 'tee', name: '티', tag: 'TEE' };
  if (SIZES[a].od >= 73 && SIZES[b].od <= SIZES['3/4'].od + 0.1) return { kind: 'olet', name: '소켓올렛', tag: 'SOL.' };
  return { kind: 'rtee', name: '레듀싱 티', tag: 'R.TEE' };
}
export const valveName = cls => (CLASS_SPEC[cls] && CLASS_SPEC[cls].ball ? '볼 밸브' : '게이트 밸브');

// ---------- drawing-order header (lines/<id>.json) -> graph; mirrors Build-Header in tools/build-line.ps1 ----------
export function fromHeader(line, meta) {
  const h = line.header;
  const S = SIZES[h.size], BS = SIZES[h.branchSize || h.size], bsName = h.branchSize || h.size;
  if (!S) throw new Error(`Unknown size ${h.size}`);
  const m = newModel({ id: meta.id, name: line.name, service: line.service, size: h.size, refPoints: meta.refPoints,
    markers: meta.markers, notes: line.notes, source: 'drawing' });
  m.bomPipeM = line.bomPipeM; m.confidence = line.confidence;
  const r = S.od / 2, E = [1, 0, 0], UP = [0, 0, 1];
  const segs = h.segments.map(x => { const [l, mark = ''] = String(x).trim().split(/\s+/, 2); return { len: +l, mark }; });
  const rise = segs.filter(x => x.mark === 'rise').reduce((t, x) => t + x.len, 0);
  let cur = [0, 0, h.bop + r - (h.bopRun === 'last' ? rise : 0)];
  let last = addNode(m, cur);
  addPart(m, { type: 'blind', node: last });
  const step = (dir, L) => { cur = add(cur, dir, L); const n = addNode(m, cur); const s = addSeg(m, last, n, h.size); last = n; return s; };
  for (const x of segs) {
    if (x.mark === 'rise') { step(UP, x.len); continue; }
    const sid = step(E, x.len);
    if (x.mark === 'drain' || x.mark === 'vent') {
      const sgn = x.mark === 'drain' ? -1 : 1;
      const end = addNode(m, add(cur, UP, sgn * 330));
      const st = addSeg(m, last, end, '3/4');
      addPart(m, { type: 'valve', seg: st, at: r + 120, stem: [0, 1, 0] });
      addPart(m, { type: 'cap', node: end });
    } else if (x.mark === 'support') {
      addPart(m, { type: 'support', seg: sid, at: x.len });
    } else if (x.mark.startsWith('branch')) {
      const label = x.mark.split(':')[1];
      const f1 = r + 250, L = f1 + 2 * BS.ft + BS.vl + 400;
      const top = addNode(m, add(cur, UP, L));
      const st = addSeg(m, last, top, bsName, label ? `→ ${label}` : undefined);
      const va = snap(f1 + BS.ft + BS.vl / 2), off = BS.vl / 2 + BS.ft / 2;   // valve on the grid, flanges follow it
      addPart(m, { type: 'flange', seg: st, at: va - off });
      addPart(m, { type: 'valve', seg: st, at: va, stem: [0, 1, 0] });
      addPart(m, { type: 'flange', seg: st, at: va + off });
    } else if (x.mark && x.mark !== 'end') throw new Error(`Unknown mark ${x.mark}`);
  }
  step(UP, -1000);   // end: elbow down, 1 m stub towards the continuation sheet
  return simplify(m);
}

// Two floor reference points for site alignment: the line's own, else the floor under the first node and under the
// node farthest from it in plan.
export function refPointsOf(m) {
  if (m.refPoints && m.refPoints.length >= 2) return m.refPoints;
  if (!m.nodes.length) return [];
  const a = m.nodes[0].p;
  let far = m.nodes[0].p;
  for (const n of m.nodes) if (Math.hypot(n.p[0] - a[0], n.p[1] - a[1]) > Math.hypot(far[0] - a[0], far[1] - a[1])) far = n.p;
  if (Math.hypot(far[0] - a[0], far[1] - a[1]) < 100) return [];
  const lbl = p => `배관 아래 바닥 (E ${Math.round(p[0])}, N ${Math.round(p[1])})`;
  return [{ label: '시작점 ' + lbl(a), at: [a[0], a[1], 0] }, { label: '끝점 ' + lbl(far), at: [far[0], far[1], 0] }];
}

export const clone = m => JSON.parse(JSON.stringify(m));
