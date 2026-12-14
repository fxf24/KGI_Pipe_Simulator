// Where line models come from: an edited copy saved on this device (localStorage), else the published drawing line.
import { fromHeader, simplify, snapModel } from './pipe-model.js';

const KEY = 'kgi-line:';
const safe = f => { try { return f(); } catch { return null; } };

// The AI piping draft of skid X-8601A (x8601a-3d/): a ready pipe model plus its AR reference points and markers. Never an edited copy.
export const DRAFT_ID = 'pid-ai-draft';
async function loadDraft() {
  const [m, meta] = await Promise.all(['x8601a-3d/out/draft-model.json', 'models/pid-ai-draft.json'].map(u => fetch(new URL(u, import.meta.url)).then(r => { if (!r.ok) throw new Error('AI 초안을 불러오지 못했습니다'); return r.json(); })));
  return { ...m, name: meta.name, service: meta.service, refPoints: meta.refPoints, markers: meta.markers, notes: meta.notes };
}

export async function loadOriginal(id) {
  if (id === DRAFT_ID) return loadDraft();
  const [line, meta] = await Promise.all([
    fetch(`lines/${encodeURIComponent(id)}.json`).then(r => { if (!r.ok) throw new Error(`라인 ${id} 없음`); return r.json(); }),
    fetch(`models/${encodeURIComponent(id)}.json`).then(r => r.json()),
  ]);
  return fromHeader(line, meta);
}

export const loadSaved = id => safe(() => JSON.parse(localStorage.getItem(KEY + id)));
export const isEdited = id => !!safe(() => localStorage.getItem(KEY + id));

// { model, edited }
export async function loadLine(id) {
  let saved = loadSaved(id);
  if (id === DRAFT_ID && saved && !saved.savedAt) saved = null;   // an older 3D page left an unedited copy of the draft here
  if (saved && saved.format === 1) return { model: snapModel(saved), edited: true };   // older saves: onto the 10 mm grid
  return { model: await loadOriginal(id), edited: false };
}

export function saveLine(m) {
  m.savedAt = new Date().toISOString();
  const ok = safe(() => { localStorage.setItem(KEY + m.id, JSON.stringify(m)); return true; });
  if (!ok) throw new Error('이 기기에 저장하지 못했습니다 (브라우저 저장공간 차단).');
}
export const revertLine = id => safe(() => localStorage.removeItem(KEY + id));

// Lines made on this device (ids starting with local-), newest first.
export function localLines() {
  const out = [];
  safe(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k.startsWith(KEY)) continue;
      const m = safe(() => JSON.parse(localStorage.getItem(k)));
      if (m && m.source === 'local') out.push({ id: m.id, name: m.name, savedAt: m.savedAt });
    }
  });
  return out.sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
}

export function exportLine(m) {
  const blob = new Blob([JSON.stringify(m, null, 1)], { type: 'application/json' });
  const name = `${m.id}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/.test(navigator.userAgent))
    return navigator.share({ files: [file], title: m.name }).catch(() => {});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// Reads an exported .json; returns the model (not saved yet).
export async function readLineFile(file) {
  const m = JSON.parse(await file.text());
  if (m.format !== 1 || !Array.isArray(m.nodes) || !Array.isArray(m.segments) || !Array.isArray(m.parts) || !m.id)
    throw new Error('배관 파일 형식이 아닙니다.');
  return simplify(snapModel(m));
}
