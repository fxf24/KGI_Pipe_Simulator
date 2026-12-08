// Editing panel + 3D selection overlay shared by editor.html (3D screen) and ar.html (AR).
// The host owns the model meshes; this calls onChange(model) after every edit so the host can rebuild and save.
import * as THREE from 'three';
import {
  SIZES, SIZE_LIST, PART_NAMES, PRESET_DIRS, DIR_NAMES, node, seg, segsAt, segLen, segDir, pointOnSeg, bendAngle,
  dirFromAngles, anglesOf, warnings, bom, len, sub, lineClass, describe, valveName,
} from './pipe-model.js';
import * as E from './pipe-edit.js';
import { P } from './pipe-geom.js';

const CSS = `
.pe { font: 14px/1.45 system-ui, -apple-system, "Segoe UI", "Malgun Gothic", sans-serif; color: #eef0f2; }
.pe-head { display: flex; gap: 8px; align-items: flex-start; justify-content: space-between; }
.pe-sel { font-size: 13px; color: #cfd6de; }
.pe-sel b { color: #fff; }
.pe-tools { display: flex; gap: 6px; flex: 0 0 auto; }
.pe-body { margin-top: 8px; display: grid; gap: 8px; }
.pe-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.pe button { font: inherit; font-size: 14px; padding: 8px 11px; border-radius: 8px; border: 1px solid #3a414a; background: #222830; color: #eef0f2; cursor: pointer; }
.pe button.pri { background: #4a9bea; border-color: #4a9bea; color: #08131f; font-weight: 600; }
.pe button.on { border-color: #ffd400; box-shadow: inset 0 0 0 1px #ffd400; }
.pe button.del { color: #ff8a80; }
.pe button:disabled { opacity: .4; }
.pe .grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 5px; }
.pe .grid button { padding: 8px 2px; }
.pe label { display: inline-flex; gap: 4px; align-items: center; font-size: 13px; color: #cfd6de; }
.pe input[type=number], .pe input[type=text], .pe select { font: inherit; font-size: 15px; width: 92px; padding: 6px 8px; border-radius: 6px; border: 1px solid #3a414a; background: #11151a; color: #fff; }
.pe input[type=text] { width: 160px; }
.pe-msg { margin-top: 6px; font-size: 13px; color: #ffcf66; white-space: pre-line; }
.pe-msg:empty { display: none; }
.pe-msg.err { color: #ff7a7a; }
.pe table { border-collapse: collapse; font-size: 13px; }
.pe td, .pe th { border-bottom: 1px solid #2e343c; padding: 3px 8px 3px 0; text-align: left; }
`;
const mm = v => Math.round(v).toLocaleString('en-US');
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function describeDir(d) {
  if (Math.abs(d[2]) > 0.9999) return d[2] > 0 ? '위' : '아래';
  for (const [k, v] of Object.entries(PRESET_DIRS)) if (len(sub(v, d)) < 0.002) return DIR_NAMES[k];
  const a = anglesOf(d);
  return `평면 ${a.az.toFixed(1)}°` + (Math.abs(a.slope) > 0.05 ? ` · 경사 ${a.slope > 0 ? '+' : ''}${a.slope.toFixed(1)}°` : '');
}

export class PipeEditor {
  // panel: element to render into, root: Object3D in the model's coordinate frame, measureFloor: optional async () => [E, N] (AR)
  constructor({ panel, root, onChange, measureFloor }) {
    this.panel = panel; this.root = root; this.onChange = onChange; this.measureFloor = measureFloor;
    this.hist = new E.History(); this.sel = null; this.mode = null; this.draft = {}; this.msg = ''; this.err = false; this.showAll = false;
    if (!document.getElementById('pe-css')) { const s = document.createElement('style'); s.id = 'pe-css'; s.textContent = CSS; document.head.appendChild(s); }
    panel.classList.add('pe');
    panel.addEventListener('click', e => this._click(e));
    panel.addEventListener('input', e => this._input(e));
    panel.addEventListener('change', e => this._input(e));
    this.overlay = new THREE.Group(); this.overlay.name = 'edit-overlay'; root.add(this.overlay);
    this.preview = new THREE.Group(); this.overlay.add(this.preview);
  }

  setModel(m) {
    this.m = m; this.sel = null; this.mode = m.nodes.length ? null : 'start'; this.draft = {};
    this.refresh();
  }

  // ---------- edits ----------
  apply(fn, done) {
    const before = JSON.stringify(this.m);
    try {
      const sel = fn(this.m);
      this.hist.past.push(before); this.hist.future = [];
      this.sel = sel === undefined ? this.sel : sel; this.mode = null; this.draft = {};
      this.say(done || '');
      this.onChange(this.m);
    } catch (e) {
      this.m = JSON.parse(before);   // ops may have partly changed the model before failing
      this.say(e.message || String(e), true);
    }
    this.refresh();
  }
  undo() { const m = this.hist.undo(this.m); if (m) { this.m = m; this._afterHistory('실행 취소'); } }
  redo() { const m = this.hist.redo(this.m); if (m) { this.m = m; this._afterHistory('다시 실행'); } }
  _afterHistory(t) {
    if (this.sel && !this._selValid()) this.sel = null;
    this.mode = null; this.say(t); this.onChange(this.m); this.refresh();
  }
  _selValid() {
    const s = this.sel;
    return s && ((s.node && node(this.m, s.node)) || (s.seg && seg(this.m, s.seg)) || (s.part && this.m.parts.some(p => p.id === s.part)));
  }
  say(t, err = false) { this.msg = t; this.err = err; }
  select(sel) { this.sel = sel; this.mode = null; this.draft = {}; this.say(''); this.refresh(); }

  // ---------- picking (screen space, works for tiny far-away pipes too) ----------
  pick(camera, x, y, w, h) {
    const mw = this.root.matrixWorld, v = new THREE.Vector3();
    const scr = p => { v.copy(P(p)).applyMatrix4(mw).project(camera); return v.z > 1 ? null : [(v.x + 1) / 2 * w, (1 - v.y) / 2 * h]; };
    let best = null;
    const consider = (d, sel, lim) => { if (d < lim && (!best || d < best.d)) best = { d, sel }; };
    for (const n of this.m.nodes) { const s = scr(n.p); if (s) consider(Math.hypot(s[0] - x, s[1] - y) - 6, { node: n.id }, 24); }
    for (const p of this.m.parts) { const q = this._partPos(p), s = q && scr(q); if (s) consider(Math.hypot(s[0] - x, s[1] - y) - 3, { part: p.id }, 20); }
    for (const sg of this.m.segments) {
      const a = scr(node(this.m, sg.a).p), b = scr(node(this.m, sg.b).p); if (!a || !b) continue;
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2));
      consider(Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y), { seg: sg.id }, 16);
    }
    this.select(best ? best.sel : null);
    return !!best;
  }
  _partPos(p) {
    if (p.seg) { const s = seg(this.m, p.seg); return s && pointOnSeg(this.m, s, p.at); }
    const n = node(this.m, p.node); return n && n.p;
  }

  // ---------- overlay ----------
  refresh() { this._overlay(); this._render(); }
  _overlay() {
    for (const c of [...this.overlay.children]) if (c !== this.preview) { this.overlay.remove(c); c.geometry && c.geometry.dispose(); }
    const m = this.m; if (!m) return;
    const pos = [], col = [], c = new THREE.Color();
    const s = this.sel || {}, selSeg = s.seg && seg(m, s.seg);
    for (const n of m.nodes) {
      const d = segsAt(m, n.id).length;
      c.set(s.node === n.id ? 0xffd400 : selSeg && selSeg.a === n.id ? 0xff8c00 : d === 1 ? 0x3fbf6f : d >= 3 ? 0x4ad1e5 : d === 0 ? 0x9aa3ae : 0xffffff);
      const p = P(n.p); pos.push(p.x, p.y, p.z); col.push(c.r, c.g, c.b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 11, sizeAttenuation: false, vertexColors: true, depthTest: false, transparent: true }));
    pts.renderOrder = 10; this.overlay.add(pts);
    const hl = new THREE.MeshBasicMaterial({ color: 0xffd400, transparent: true, opacity: 0.45, depthTest: false });
    if (selSeg) {
      const a = P(node(m, selSeg.a).p), b = P(node(m, selSeg.b).p);
      this.overlay.add(this._cyl(a, b, SIZES[selSeg.size].od / 2000 + 0.03, hl));
    }
    if (s.part) {
      const p = m.parts.find(x => x.id === s.part), q = p && this._partPos(p);
      if (q) {
        const sp = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), hl);
        sp.position.copy(P(q)); sp.renderOrder = 11; this.overlay.add(sp);
      }
    }
    this._preview();
  }
  _cyl(a, b, r, mat) {
    const A = new THREE.Vector3(a.x, a.y, a.z), B = new THREE.Vector3(b.x, b.y, b.z), L = A.distanceTo(B);
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, Math.max(L, 0.001), 16), mat);
    mesh.position.copy(A).add(B).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.sub(A).normalize());
    mesh.renderOrder = 11; return mesh;
  }
  // Ghost of the pipe the extend panel would add.
  _preview() {
    for (const c of [...this.preview.children]) { this.preview.remove(c); c.geometry.dispose(); }
    const t = this._extendTarget(); if (!t) return;
    const mat = new THREE.MeshBasicMaterial({ color: 0x4a9bea, transparent: true, opacity: 0.5, depthTest: false });
    this.preview.add(this._cyl(P(t.from), P(t.to), SIZES[t.size].od / 2000 + 0.01, mat));
  }
  _extendTarget() {
    if (this.mode !== 'extend' || !this.sel || !this.sel.node) return null;
    const n = node(this.m, this.sel.node), d = this.draft; if (!n) return null;
    const size = d.size || (segsAt(this.m, n.id)[0] || { size: this.m.size }).size;
    if (d.dir === 'target') {
      const to = [+d.tE, +d.tN, +d.tEL]; if (to.some(v => !isFinite(v)) || len(sub(to, n.p)) < 1) return null;
      return { from: n.p, to, size };
    }
    const dir = this._dirVec(); const L = +d.len;
    if (!dir || !(L > 0)) return null;
    return { from: n.p, to: n.p.map((v, i) => v + dir[i] * L), size, dir, L };
  }
  _dirVec() {
    const d = this.draft;
    if (!d.dir) return null;
    if (d.dir === 'straight') return E.straightDir(this.m, this.sel.node);
    if (d.dir === 'angle') return isFinite(+d.az) && isFinite(+d.slope) ? dirFromAngles(+d.az, +d.slope) : null;
    return PRESET_DIRS[d.dir] || null;
  }

  // Labels (model-frame meters) for the host to draw: selected pipe length / node EL, or every pipe when showAll.
  labels() {
    const m = this.m, out = []; if (!m) return out;
    const segLabel = s => { const a = P(node(m, s.a).p), b = P(node(m, s.b).p); out.push({ p: new THREE.Vector3((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), text: mm(segLen(m, s)) }); };
    if (this.showAll) m.segments.forEach(segLabel);
    const s = this.sel || {};
    if (s.seg && seg(m, s.seg) && !this.showAll) segLabel(seg(m, s.seg));
    if (s.node && node(m, s.node)) { const n = node(m, s.node), p = P(n.p); out.push({ p: new THREE.Vector3(p.x, p.y, p.z), text: `EL ${mm(n.p[2])}`, sel: true }); }
    const t = this._extendTarget();
    if (t) { const a = P(t.from), b = P(t.to); out.push({ p: new THREE.Vector3(b.x, b.y, b.z), text: `${mm(len(sub(t.to, t.from)))} → EL ${mm(t.to[2])}`, sel: true }); }
    return out;
  }

  // ---------- panel ----------
  _render() {
    const m = this.m; if (!m) return;
    const s = this.sel || {};
    let head = '점이나 배관을 탭해서 고르세요.';
    const n = s.node && node(m, s.node), sg = s.seg && seg(m, s.seg), pt = s.part && m.parts.find(p => p.id === s.part);
    if (n) {
      const ss = segsAt(m, n.id), a = bendAngle(m, n.id);
      const kind = ss.length === 0 ? '시작점' : ss.length === 1 ? '배관 끝' : ss.length === 2 ? (a > 0.5 ? `엘보 ${a.toFixed(1)}°` : '직선 이음') : `분기 (${ss.length}방향)`;
      head = `<b>점</b> · ${kind}<br>E ${mm(n.p[0])} · N ${mm(n.p[1])} · EL ${mm(n.p[2])}`;
    } else if (sg) {
      head = `<b>배관</b> · ${sg.size}" · <b>${mm(segLen(m, sg))} mm</b> · ${describeDir(segDir(m, sg))}${sg.note ? ' · ' + esc(sg.note) : ''}<br><small>주황 점이 앞끝 (위치 기준)</small>`;
    } else if (pt) {
      head = pt.seg ? `<b>${PART_NAMES[pt.type]}</b> · 앞끝에서 ${mm(pt.at)} mm` : `<b>${PART_NAMES[pt.type]}</b> (배관 끝)`;
    }
    const warn = warnings(m);
    const tools = `<button data-act="undo" ${this.hist.past.length ? '' : 'disabled'}>↶</button><button data-act="redo" ${this.hist.future.length ? '' : 'disabled'}>↷</button>`;
    this.panel.innerHTML = `<div class="pe-head"><div class="pe-sel">${head}</div><div class="pe-tools">${tools}</div></div>
      <div class="pe-body">${this._body(n, sg, pt, warn)}</div><div class="pe-msg ${this.err ? 'err' : ''}">${esc(this.msg)}</div>`;
    if (this.onRender) this.onRender();
  }

  _sizeSelect(name, val) {
    return `<select name="${name}">${SIZE_LIST.map(k => `<option value="${k}" ${k === val ? 'selected' : ''}>${k}"</option>`).join('')}</select>`;
  }
  _num(name, val, label, unit = 'mm') {
    return `<label>${label}<input type="number" inputmode="decimal" name="${name}" value="${val ?? ''}" step="any">${unit}</label>`;
  }

  _body(n, sg, pt, warn) {
    const d = this.draft, m = this.m;
    if (this.mode === 'start') {
      const first = !m.nodes.length;
      return `<div>${first ? '새 배관의 <b>시작점</b>을 정하세요.' : '떨어진 곳에 새 배관 시작점'} (도면 좌표, mm)</div>
        <div class="pe-row">${this._num('sE', d.sE ?? 0, 'E')}${this._num('sN', d.sN ?? 0, 'N')}${this._num('sEL', d.sEL ?? 3000, 'EL')}</div>
        <div class="pe-row"><label>관경 ${this._sizeSelect('size', d.size || m.size)}</label></div>
        <div class="pe-row">${first ? '' : '<button data-act="cancel">취소</button>'}<button class="pri" data-act="do-start">시작점 만들기</button></div>`;
    }
    if (n) {
      const deg = segsAt(m, n.id).length;
      if (this.mode === 'extend') {
        const dirs = ['E', 'W', 'N', 'S', 'U', 'NE', 'SE', 'SW', 'NW', 'D'];
        const btn = k => `<button data-act="dir" data-v="${k}" class="${d.dir === k ? 'on' : ''}">${DIR_NAMES[k]}</button>`;
        const straight = E.straightDir(m, n.id);
        let extra = '';
        if (d.dir === 'angle') extra = `<div class="pe-row">${this._num('az', d.az ?? 0, '평면각', '°')}${this._num('slope', d.slope ?? 0, '경사', '°')}</div>
          <div style="font-size:12px;color:#a9b1bb">평면각: 동쪽 0°, 북쪽 90°, 서쪽 180°, 남쪽 270° · 경사: 위로 +, 아래로 −</div>`;
        if (d.dir === 'target') extra = `<div class="pe-row">${this._num('tE', d.tE ?? n.p[0], 'E')}${this._num('tN', d.tN ?? n.p[1], 'N')}${this._num('tEL', d.tEL ?? n.p[2], 'EL')}</div>`;
        return `<div class="grid">${dirs.map(btn).join('')}</div>
          <div class="pe-row"><button data-act="dir" data-v="straight" class="${d.dir === 'straight' ? 'on' : ''}" ${straight ? '' : 'disabled'}>직진</button>
            <button data-act="dir" data-v="angle" class="${d.dir === 'angle' ? 'on' : ''}">각도 입력</button>
            <button data-act="dir" data-v="target" class="${d.dir === 'target' ? 'on' : ''}">좌표까지</button>
            ${this.measureFloor ? '<button data-act="measure">📍 바닥 찍어 재기</button>' : ''}</div>
          ${extra}
          <div class="pe-row">${d.dir === 'target' ? '' : this._num('len', d.len, '길이')}<label>관경 ${this._sizeSelect('size', d.size || (segsAt(m, n.id)[0] || { size: m.size }).size)}</label></div>
          <div class="pe-row"><button data-act="cancel">취소</button><button class="pri" data-act="do-extend">잇기</button></div>`;
      }
      if (this.mode === 'move') return `<div>옮길 거리 (mm, 붙은 배관이 늘어나거나 줄어듭니다)</div>
          <div class="pe-row">${this._num('dE', d.dE ?? 0, 'ΔE')}${this._num('dN', d.dN ?? 0, 'ΔN')}${this._num('dEL', d.dEL ?? 0, 'ΔEL')}</div>
          <div class="pe-row"><button data-act="cancel">취소</button><button class="pri" data-act="do-move">옮기기</button></div>`;
      const cap = m.parts.find(p => p.node === n.id);
      return `<div class="pe-row"><button class="pri" data-act="extend">➕ 잇기</button><button data-act="move">↔ 옮기기</button><button class="del" data-act="del-node">🗑 삭제</button></div>
        ${deg === 1 ? `<div class="pe-row">끝막음: <button data-act="end" data-v="cap" class="${cap && cap.type === 'cap' ? 'on' : ''}">캡</button>
          <button data-act="end" data-v="blind" class="${cap && cap.type === 'blind' ? 'on' : ''}">블라인드</button>
          <button data-act="end" data-v="" class="${cap ? '' : 'on'}">없음</button></div>` : ''}`;
    }
    if (sg) {
      const L = segLen(m, sg);
      if (this.mode === 'length') return `<div class="pe-row">${this._num('len', d.len ?? Math.round(L), '새 길이')}</div>
          <div class="pe-row"><label><input type="radio" name="keep" value="a" ${d.keep !== 'b' ? 'checked' : ''}>앞끝(주황) 고정</label>
            <label><input type="radio" name="keep" value="b" ${d.keep === 'b' ? 'checked' : ''}>뒤끝 고정</label></div>
          <div style="font-size:12px;color:#a9b1bb">움직이는 쪽에 이어진 배관은 모두 같이 밀립니다.</div>
          <div class="pe-row"><button data-act="cancel">취소</button><button class="pri" data-act="do-length">바꾸기</button></div>`;
      if (this.mode === 'size') return `<div class="pe-row"><label>관경 ${this._sizeSelect('size', d.size || sg.size)}</label>
          <label><input type="checkbox" name="whole" ${d.whole === false ? '' : 'checked'}>이어진 같은 관경 전체</label></div>
          <div class="pe-row"><button data-act="cancel">취소</button><button class="pri" data-act="do-size">바꾸기</button></div>`;
      if (this.mode === 'part') return `<div class="pe-row"><label>부품 <select name="ptype">${['valve', 'flange', 'support'].map(k => `<option value="${k}" ${d.ptype === k ? 'selected' : ''}>${PART_NAMES[k]}</option>`).join('')}</select></label>
          ${this._num('at', d.at ?? Math.round(L / 2), '앞끝에서')}</div>
          ${(d.ptype || 'valve') === 'valve' ? `<label><input type="checkbox" name="fl" ${d.fl === false ? '' : 'checked'}>양쪽 플랜지 포함</label>` : ''}
          <div class="pe-row"><button data-act="cancel">취소</button><button class="pri" data-act="do-part">넣기</button></div>`;
      if (this.mode === 'branch') return `<div class="pe-row">${this._num('at', d.at ?? Math.round(L / 2), '분기 위치: 앞끝에서')}</div>
          <div class="pe-row"><button data-act="cancel">취소</button><button class="pri" data-act="do-branch">분기점 만들기</button></div>`;
      return `<div class="pe-row"><button data-act="length">📏 길이</button><button data-act="size">관경</button><button data-act="part">🔧 부품 넣기</button>
        <button data-act="branch">⑂ 분기</button><button class="del" data-act="del-seg">🗑 삭제</button></div>`;
    }
    if (pt) {
      if (this.mode === 'partmove') return `<div class="pe-row">${this._num('at', d.at ?? pt.at, '앞끝에서')}</div>
          <div class="pe-row"><button data-act="cancel">취소</button><button class="pri" data-act="do-partmove">옮기기</button></div>`;
      return `<div class="pe-row">${pt.seg ? '<button data-act="partmove">↔ 위치</button>' : ''}<button class="del" data-act="del-part">🗑 삭제</button></div>`;
    }
    if (this.mode === 'bom') return this._bomHtml() + '<div class="pe-row"><button data-act="cancel">닫기</button></div>';
    if (this.mode === 'warn') return `<div>${warn.map(w => '⚠ ' + esc(w.text)).join('<br>') || '경고 없음'}</div><div class="pe-row"><button data-act="cancel">닫기</button></div>`;
    return `<div class="pe-row"><button data-act="start">＋ 떨어진 곳에 새 배관</button><button data-act="bom">📋 수량표</button>
      <button data-act="warn">${warn.length ? `⚠ 경고 ${warn.length}` : '경고 없음'}</button>
      <button data-act="all" class="${this.showAll ? 'on' : ''}">치수 전체</button></div>`;
  }

  _bomHtml() {
    const b = bom(this.m), rows = [], cls = lineClass(this.m), D = (item, size) => describe(cls, item, size);
    for (const [k, v] of Object.entries(b.pipe)) rows.push([`배관 ${k}"`, `${(v / 1000).toFixed(2)} m`, D('pipe', k)]);
    for (const [k, v] of Object.entries(b.elbows)) { const [sz, a] = k.split('|'); rows.push([`엘보 ${sz}" ${a}°`, v, D('elbow', sz)]); }
    for (const [k, v] of Object.entries(b.tees)) rows.push([`${k.includes('×') ? '레듀싱 티' : '티'} ${k}"`, v, D('tee', k)]);
    for (const t of ['valve', 'flange', 'cap', 'blind']) for (const [k, v] of Object.entries(b[t])) rows.push([`${t === 'valve' && cls ? valveName(cls) : PART_NAMES[t]} ${k}"`, v, D(t, k)]);
    if (b.support) rows.push(['서포트', b.support, '']);
    const cmp = this.m.bomPipeM ? `<div style="font-size:12px;color:#a9b1bb">도면 BOM 메인 배관: ${this.m.bomPipeM} m</div>` : '';
    const head = cls ? `<div style="font-size:12px;color:#a9b1bb">배관 등급 ${cls}</div>` : '';
    return `${head}<table>${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td style="font-size:11px;color:#a9b1bb">${esc(r[2] || '')}</td></tr>`).join('')}</table>${cmp}`;
  }

  _input(e) {
    const t = e.target; if (!t.name) return;
    this.draft[t.name] = t.type === 'checkbox' ? t.checked : t.value;
    if (t.name === 'ptype') this._render();
    this._preview(); if (this.onRender) this.onRender();
  }

  async _click(e) {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const act = b.dataset.act, v = b.dataset.v, d = this.draft, m = this.m, s = this.sel || {};
    const num = k => +d[k];
    if (act.startsWith('do-'))   // fields left at their shown default value
      for (const el of this.panel.querySelectorAll('input[name], select[name]')) {
        if (el.name in d) continue;
        if (el.type === 'radio') { if (el.checked) d[el.name] = el.value; }
        else d[el.name] = el.type === 'checkbox' ? el.checked : el.value;
      }
    switch (act) {
      case 'undo': return this.undo();
      case 'redo': return this.redo();
      case 'cancel': this.mode = null; this.draft = {}; this.say(''); return this.refresh();
      case 'extend': case 'move': case 'length': case 'size': case 'part': case 'branch': case 'partmove': case 'start': case 'bom': case 'warn':
        this.mode = act; this.draft = {};
        if (act === 'extend' && E.straightDir(m, s.node)) this.draft.dir = 'straight';
        if (act === 'part') this.draft.ptype = 'valve';
        this.say(''); return this.refresh();
      case 'all': this.showAll = !this.showAll; return this.refresh();
      case 'dir': {
        d.dir = v;
        const n = node(m, s.node);
        if (v === 'target' && d.tE === undefined) Object.assign(d, { tE: n.p[0], tN: n.p[1], tEL: n.p[2] });
        if (v === 'angle' && d.az === undefined) Object.assign(d, { az: 0, slope: 0 });
        return this.refresh();
      }
      case 'measure': {
        this.say('바닥에서 배관이 갈 지점을 화면 가운데에 맞추고 탭하세요.'); this._render();
        const f = await this.measureFloor(); if (!f) { this.say('취소됨'); return this._render(); }
        const n = node(m, s.node), dx = f[0] - n.p[0], dy = f[1] - n.p[1], L = Math.hypot(dx, dy);
        if (L < 10) { this.say('찍은 점이 배관 바로 아래입니다.', true); return this._render(); }
        Object.assign(d, { dir: 'angle', az: (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, slope: 0, len: Math.round(L) });
        d.az = Math.round(d.az * 10) / 10;
        this.say(`바닥 측정: 평면 거리 ${mm(L)} mm, 방향 ${d.az}°. 숫자를 고친 뒤 잇기를 누르세요.`);
        return this.refresh();
      }
      case 'do-start': return this.apply(m => { if (!m.nodes.length && d.size) m.size = d.size; return E.startAt(m, [num('sE') || 0, num('sN') || 0, d.sEL !== undefined && isFinite(num('sEL')) ? num('sEL') : 3000]); }, '시작점을 만들었습니다. 잇기로 배관을 이어 가세요.');
      case 'do-extend': {
        const size = d.size;
        if (d.dir === 'target') return this.apply(m => E.extendTo(m, s.node, [num('tE'), num('tN'), num('tEL')], size), '배관을 이었습니다.');
        const dir = this._dirVec();
        return this.apply(m => { if (!dir) throw new Error('방향을 고르세요.'); return E.extend(m, s.node, dir, num('len'), size); }, '배관을 이었습니다.');
      }
      case 'do-move': return this.apply(m => E.moveNode(m, s.node, [num('dE') || 0, num('dN') || 0, num('dEL') || 0]), '옮겼습니다.');
      case 'end': return this.apply(m => E.setEnd(m, s.node, v || null));
      case 'del-node': return this.apply(m => E.deleteNode(m, s.node), '삭제했습니다.');
      case 'do-length': { const sg = seg(m, s.seg); return this.apply(m => E.setSegLength(m, s.seg, num('len'), d.keep === 'b' ? sg.b : sg.a), '길이를 바꿨습니다.'); }
      case 'do-size': return this.apply(m => E.setSize(m, s.seg, d.size || seg(m, s.seg).size, d.whole !== false), '관경을 바꿨습니다.');
      case 'do-part': return this.apply(m => E.insertPart(m, s.seg, num('at'), d.ptype || 'valve', d.fl !== false), '부품을 넣었습니다.');
      case 'do-branch': this.apply(m => E.branchAt(m, s.seg, num('at')), '분기점을 만들었습니다. 방향과 길이를 정하세요.');
        if (this.sel && this.sel.node) { this.mode = 'extend'; this.refresh(); } return;
      case 'del-seg': return this.apply(m => E.deleteSeg(m, s.seg), '배관을 삭제했습니다.');
      case 'do-partmove': return this.apply(m => E.movePart(m, s.part, num('at')), '옮겼습니다.');
      case 'del-part': return this.apply(m => E.deletePart(m, s.part), '부품을 삭제했습니다.');
    }
  }
}
