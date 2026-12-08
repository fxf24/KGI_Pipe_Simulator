// Edit operations on a pipe-model.js graph. Each returns what should be selected afterwards ({ node } / { seg } / { part }).
// They throw an Error with a Korean message when the edit isn't possible.
import {
  SIZES, node, seg, segsAt, other, segLen, segDir, dirAway, add, sub, len, norm, dot, snap, snap3,
  addNode, addSeg, addPart, splitSeg, mergeAt, newModel,
} from './pipe-model.js';

const need = (c, msg) => { if (!c) throw new Error(msg); };
const sizeAt = (m, nid) => (segsAt(m, nid)[0] || { size: m.size }).size;

// Pipe continues from node nid along unit dir for L mm. Removes an end cap/blind on that node.
export function extend(m, nid, dir, L, size) {
  need(node(m, nid), '배관 끝(점)을 먼저 고르세요.');
  need(L > 0 && isFinite(L), '길이를 mm 단위 양수로 넣으세요.');
  L = Math.max(10, snap(L));   // 10 mm grid (the end point is snapped too, in addNode)
  need(len(dir) > 0.5, '방향을 고르세요.');
  for (const s of segsAt(m, nid)) need(dot(dirAway(m, s, nid), norm(dir)) < 0.9999, '이미 그 방향으로 배관이 있습니다.');
  m.parts = m.parts.filter(p => p.node !== nid);
  const n2 = addNode(m, add(node(m, nid).p, norm(dir), L));
  addSeg(m, nid, n2, size || sizeAt(m, nid));
  return { node: n2 };
}

export function extendTo(m, nid, target, size) {
  const d = sub(target, node(m, nid).p);
  need(len(d) >= 1, '목표 지점이 지금 점과 같습니다.');
  return extend(m, nid, norm(d), len(d), size);
}

// Direction a new pipe would take "straight on" from a pipe end.
export function straightDir(m, nid) {
  const ss = segsAt(m, nid);
  return ss.length === 1 ? dirAway(m, ss[0], nid).map(v => -v) : null;
}

export function branchAt(m, sid, at) {
  const s = seg(m, sid); need(s, '배관을 먼저 고르세요.');
  const L = segLen(m, s);
  need(at > 0 && at < L, `분기 위치는 0 ~ ${Math.round(L)} mm 사이여야 합니다.`);
  return { node: splitSeg(m, sid, at) };
}

// type: valve | flange | support. Valves get a flange pair unless withFlanges is false.
export function insertPart(m, sid, at, type, withFlanges = true) {
  const s = seg(m, sid); need(s, '배관을 먼저 고르세요.');
  const L = segLen(m, s);
  need(at >= 0 && at <= L, `위치는 0 ~ ${Math.round(L)} mm 사이여야 합니다.`);
  if (type !== 'flange') at = Math.min(snap(at), Math.floor(L / 10) * 10);   // 10 mm grid
  const id = addPart(m, { type, seg: sid, at });
  if (type === 'valve' && withFlanges) {
    const S = SIZES[s.size], off = S.vl / 2 + S.ft / 2;
    if (at - off >= 0) addPart(m, { type: 'flange', seg: sid, at: at - off });
    if (at + off <= L) addPart(m, { type: 'flange', seg: sid, at: at + off });
  }
  return { part: id };
}

export function movePart(m, pid, at) {
  const p = m.parts.find(x => x.id === pid); need(p && p.seg, '부품을 먼저 고르세요.');
  const L = segLen(m, seg(m, p.seg));
  need(at >= 0 && at <= L, `위치는 0 ~ ${Math.round(L)} mm 사이여야 합니다.`);
  p.at = p.type === 'flange' ? Math.round(at * 10) / 10 : Math.min(snap(at), Math.floor(L / 10) * 10);
  return { part: pid };
}

export function setEnd(m, nid, type) {   // type: cap | blind | null
  need(segsAt(m, nid).length === 1, '끝막음은 배관 끝에만 달 수 있습니다.');
  m.parts = m.parts.filter(p => p.node !== nid);
  if (type) addPart(m, { type, node: nid });
  return { node: nid };
}

// Moves a node by delta (mm); the pipes on it stretch. Parts beyond a pipe's new length are pulled back onto it.
export function moveNode(m, nid, delta) {
  const n = node(m, nid); need(n, '점을 먼저 고르세요.');
  n.p = snap3(add(n.p, delta));
  for (const s of segsAt(m, nid)) need(segLen(m, s) >= 1, '두 점이 겹칩니다.');
  clampParts(m);
  return { node: nid };
}
const clampParts = m => { for (const p of m.parts) if (p.seg) p.at = Math.min(p.at, Math.round(segLen(m, seg(m, p.seg)) * 10) / 10); };

// Changes a pipe's length keeping node `keep` fixed; everything connected beyond the other end moves with it.
export function setSegLength(m, sid, L, keep) {
  const s = seg(m, sid); need(s, '배관을 먼저 고르세요.');
  need(L > 0 && isFinite(L), '길이를 mm 단위 양수로 넣으세요.');
  L = Math.max(10, snap(L));   // 10 mm grid
  keep = keep || s.a;
  const moving = other(s, keep), d = dirAway(m, s, keep), delta = segLen(m, s);
  const shift = d.map(v => v * (L - delta));
  // nodes reachable from the moving end without crossing this pipe
  const seen = new Set([moving]), stack = [moving];
  while (stack.length) {
    const cur = stack.pop();
    for (const x of segsAt(m, cur)) {
      if (x.id === sid) continue;
      const o = other(x, cur); if (!seen.has(o)) { seen.add(o); stack.push(o); }
    }
  }
  const nodes = seen.has(keep) ? [moving] : [...seen];   // a loop back to the fixed end: only stretch this pipe
  for (const id of nodes) { const n = node(m, id); n.p = snap3(add(n.p, shift)); }
  if (s.a !== keep) for (const p of m.parts) if (p.seg === sid) p.at = Math.max(0, p.type === 'flange' ? Math.round((p.at + L - delta) * 10) / 10 : snap(p.at + L - delta));
  clampParts(m);
  return { seg: sid };
}

// Sets the size of a pipe, or of the whole straight-through run of same-size pipes it belongs to.
export function setSize(m, sid, size, wholeRun) {
  need(SIZES[size], '관경을 고르세요.');
  const s0 = seg(m, sid), old = s0.size, todo = [s0], done = new Set();
  while (todo.length) {
    const s = todo.pop(); if (done.has(s.id)) continue;
    done.add(s.id); s.size = size;
    if (!wholeRun) continue;
    for (const nid of [s.a, s.b]) {
      const ss = segsAt(m, nid);
      if (ss.length === 2) for (const x of ss) if (!done.has(x.id) && x.size === old) todo.push(x);
    }
  }
  return { seg: sid };
}

export function deletePart(m, pid) {
  const p = m.parts.find(x => x.id === pid); need(p, '부품을 먼저 고르세요.');
  m.parts = m.parts.filter(x => x !== p);
  return p.seg ? { seg: p.seg } : { node: p.node };
}

export function deleteSeg(m, sid) {
  const s = seg(m, sid); need(s, '배관을 먼저 고르세요.');
  m.segments = m.segments.filter(x => x !== s);
  m.parts = m.parts.filter(p => p.seg !== sid);
  for (const nid of [s.a, s.b]) if (!segsAt(m, nid).length && m.nodes.length > 1) {
    m.nodes = m.nodes.filter(n => n.id !== nid); m.parts = m.parts.filter(p => p.node !== nid);
  }
  return null;
}

export function deleteNode(m, nid) {
  const ss = segsAt(m, nid);
  need(ss.length < 3, '분기점입니다. 붙은 배관을 먼저 지우세요.');
  if (ss.length === 2) {
    need(!m.parts.some(p => p.node === nid), '이 점의 끝막음을 먼저 지우세요.');
    return { seg: mergeAt(m, nid) };
  }
  if (ss.length === 1) { const o = other(ss[0], nid); deleteSeg(m, ss[0].id); return node(m, o) ? { node: o } : null; }
  m.nodes = m.nodes.filter(n => n.id !== nid); m.parts = m.parts.filter(p => p.node !== nid);
  return null;
}

// A separate pipe start (new line, or a detached piece inside a line).
export function startAt(m, p) { return { node: addNode(m, p) }; }

export function createLine({ name, service, size, start }) {
  const m = newModel({ name: name || '새 라인', service: service || '', size: size || '2', source: 'local' });
  const sel = startAt(m, start || [0, 0, 3000]);
  return { model: m, sel };
}

// Undo / redo by whole-model snapshots.
export class History {
  constructor(limit = 100) { this.past = []; this.future = []; this.limit = limit; }
  record(m) { this.past.push(JSON.stringify(m)); if (this.past.length > this.limit) this.past.shift(); this.future = []; }
  undo(m) { if (!this.past.length) return null; this.future.push(JSON.stringify(m)); return JSON.parse(this.past.pop()); }
  redo(m) { if (!this.future.length) return null; this.past.push(JSON.stringify(m)); return JSON.parse(this.future.pop()); }
}
