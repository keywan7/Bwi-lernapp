{
'use strict';
/* ================= Hilfsfunktionen ================= */
const B = window.BASE || { subjects: [], items: [] };
const $ = s => document.querySelector(s);
const view = $('#view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const fmt = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => fmt(new Date());
const parseD = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return fmt(d); };
const diffDays = (a, b) => Math.round((parseD(b) - parseD(a)) / 864e5);
const deDate = s => parseD(s).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' });
const nid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const num = n => Number(n).toLocaleString('de-DE');
// Minimales, sicheres Markdown für KI-Antworten: erst escapen, dann **fett** und Überschriften
const md = s => esc(s).replace(/^#{1,6}\s*(.+)$/gm, '<b>$1</b>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
let toastT;
const toast = (m, ms = 3200) => { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); };
const setStatus = m => { $('#status').textContent = m; };

/* ================= Speicher ================= */
// Lokal sofort, in der Cloud (db, privat pro Person) sobald verbunden. Ein Dokument pro Eintrag.
const COLS = ['subjects', 'items', 'progress', 'materials', 'results', 'meta'];
const S = {}; COLS.forEach(c => S[c] = {});
const LKEY = 'bwi-lern-v1';
let root = null;
function loadLocal() { try { const j = JSON.parse(localStorage.getItem(LKEY) || 'null'); if (j) COLS.forEach(c => { if (j[c]) S[c] = j[c]; }); } catch (e) { } }
let saveT;
function saveLocal() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try { localStorage.setItem(LKEY, JSON.stringify(S)); }
    catch (e) {
      try {
        const lite = { ...S, materials: Object.fromEntries(Object.entries(S.materials).map(([k, v]) => [k, { ...v, text: '', lite: true }])) };
        localStorage.setItem(LKEY, JSON.stringify(lite));
      } catch (e2) { }
    }
  }, 300);
}
const chains = {};
function remote(col, id, fn) {
  if (!root) return;
  const k = col + '/' + id;
  chains[k] = (chains[k] || Promise.resolve()).then(fn).catch(e => {
    console.warn(e);
    if (e && e.code === 'quota_exceeded') toast('Speicher voll: ' + e.message, 6000);
    else setStatus('Cloud-Speichern fehlgeschlagen · lokal gesichert');
  });
}
function put(col, id, obj) { obj = { ...obj, id, ts: Date.now() }; S[col][id] = obj; saveLocal(); remote(col, id, () => root.collection(col).doc(id).set(obj)); return obj; }
function del(col, id) { delete S[col][id]; saveLocal(); remote(col, id, () => root.collection(col).doc(id).delete()); }

async function connect() {
  if (!self.claude?.use) { setStatus('Gespeichert auf diesem Gerät'); return; }
  const timer = setTimeout(() => setStatus('Cloud noch nicht erreichbar · lokal gespeichert'), 10000);
  try {
    const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]);
    const id = user ? await user.id() : null;
    if (!db || !id) { clearTimeout(timer); setStatus('Gespeichert auf diesem Gerät'); return; }
    const r = db.doc('data/users/' + id + '/app');
    const snaps = await Promise.all(COLS.map(c => r.collection(c).get()));
    clearTimeout(timer);
    root = r;
    const push = [];
    COLS.forEach((c, i) => {
      const rem = {};
      snaps[i].docs.forEach(d => { rem[d.id] = { ...d.data() }; });
      const merged = { ...rem };
      for (const [k, v] of Object.entries(S[c])) {
        const rv = rem[k];
        if (!rv || (v.ts || 0) > (rv.ts || 0)) {
          if (v.lite) { if (!rv) merged[k] = v; continue; }
          merged[k] = v; push.push([c, k, v]);
        }
      }
      S[c] = merged;
    });
    saveLocal();
    push.forEach(([c, k, v]) => remote(c, k, () => r.collection(c).doc(k).set(v)));
    setStatus('Synchronisiert mit deinem Konto');
    if (!$('#sess').classList.contains('on')) render();
  } catch (e) { clearTimeout(timer); console.warn(e); setStatus('Gespeichert auf diesem Gerät'); }
}

/* ================= Daten ableiten ================= */
function subjects(all) {
  const m = {};
  B.subjects.forEach(s => m[s.id] = { ...s, base: true });
  Object.values(S.subjects).forEach(s => { if (s.deleted) { delete m[s.id]; return; } m[s.id] = { ...(m[s.id] || {}), ...s }; });
  let a = Object.values(m);
  if (!all) a = a.filter(s => !s.archived);
  return a.sort((x, y) => (x.exam || '9999').localeCompare(y.exam || '9999') || x.name.localeCompare(y.name));
}
const subj = id => subjects(true).find(s => s.id === id);
function items(sid, type) {
  const hid = S.meta.hidden?.ids || {};
  return B.items.filter(i => !hid[i.id]).concat(Object.values(S.items))
    .filter(i => (!sid || i.subject === sid) && (!type || i.type === type));
}
const P = id => S.progress[id];
const mastered = p => !!p && (p.reps >= 3 || p.iv >= 6);
const daysLeft = s => s && s.exam ? diffDays(today(), s.exam) : null;
function stats(sid) {
  const t = today(); const all = items(sid);
  let due = 0, neu = 0, mast = 0, seen = 0, newToday = 0, score = 0;
  all.forEach(i => {
    const p = P(i.id);
    if (p) { score += mastered(p) ? 1 : 0.4; if (mastered(p)) mast++; }
    if (i.type !== 'card') return;
    if (!p) neu++; else { seen++; if (p.due <= t) due++; if (p.first === t) newToday++; }
  });
  return { total: all.length, cards: all.filter(i => i.type === 'card').length, mc: all.filter(i => i.type === 'mc').length, tasks: all.filter(i => i.type === 'task').length, due, neu, mast, seen, newToday, ready: all.length ? Math.round(score / all.length * 100) : 0 };
}
function newPerDay(s, st) {
  const d = daysLeft(s);
  const base = (d == null || d < 0) ? 10 : Math.max(8, Math.ceil(st.neu / Math.max(1, d - 3)));
  return Math.max(0, Math.min(st.neu, base - st.newToday));
}
function upcoming() { return subjects().filter(s => s.exam && daysLeft(s) >= 0); }
function focusSubject() {
  let best = null, bv = -1;
  upcoming().forEach(s => { const st = stats(s.id); const v = (100 - st.ready) / (daysLeft(s) + 2); if (v > bv) { bv = v; best = s; } });
  return best;
}
const grade = pct => { const t = [[95, '1,0'], [90, '1,3'], [85, '1,7'], [80, '2,0'], [75, '2,3'], [70, '2,7'], [65, '3,0'], [60, '3,3'], [55, '3,7'], [50, '4,0']]; for (const [g, n] of t) if (pct >= g) return n; return '5,0'; };
const dayWord = n => n === 0 ? 'heute' : n === 1 ? 'morgen' : 'in ' + n + ' Tagen';

/* ================= Wiederholungsplan (Spaced Repetition) ================= */
function sched(item, r, p0) {
  const p = p0 ? { ...p0 } : { ef: 2.5, iv: 0, reps: 0, lapses: 0, first: today() };
  if (r === 0) { p.reps = 0; p.lapses = (p.lapses || 0) + 1; p.iv = 0; p.ef = Math.max(1.3, p.ef - 0.2); }
  else {
    if (p.reps === 0) p.iv = [0, 1, 1, 3][r];
    else if (p.reps === 1) p.iv = [0, 2, 3, 6][r];
    else p.iv = Math.max(p.iv + 1, Math.round(p.iv * p.ef * [0, 0.6, 1, 1.3][r]));
    p.ef = Math.max(1.3, p.ef + [0, -0.15, 0, 0.15][r]);
    p.reps++;
  }
  // Vor der Klausur: Abstände so begrenzen, dass jede Karte vorher noch drankommt
  const d = daysLeft(subj(item.subject));
  if (d != null && d > 1 && p.iv > 0) p.iv = Math.min(p.iv, Math.max(1, Math.floor(d / 2)));
  p.due = addDays(today(), p.iv); p.last = today(); p.r = r;
  return p;
}
const ivLabel = n => n === 0 ? 'gleich' : n === 1 ? '1 Tag' : n + ' Tage';
let dayT;
function record(item, r) {
  put('progress', item.id, sched(item, r, P(item.id)));
  const t = today(); const m = { id: 'days', d: { ...(S.meta.days?.d || {}) } };
  m.d[t] = (m.d[t] || 0) + 1; S.meta.days = m; saveLocal();
  clearTimeout(dayT); dayT = setTimeout(() => put('meta', 'days', S.meta.days), 2500);
}
function streak() { const d = S.meta.days?.d || {}; let n = 0, t = today(); if (!d[t]) t = addDays(t, -1); while (d[t]) { n++; t = addDays(t, -1); } return n; }

/* ================= KI (Claude) ================= */
let aiP = null;
async function ai() { if (!self.claude?.use) return null; aiP = aiP || claude.use('sample'); return aiP; }
async function need() { const s = await ai(); if (!s) { toast('Die KI ist in dieser Ansicht nicht verfügbar. Öffne die App in Claude und melde dich an.', 6000); throw { code: 'none' }; } return s; }
function aiErr(e) {
  if (e?.code === 'none') return;
  const m = e?.code === 'rate_limited' ? 'Gerade zu viele KI-Anfragen. Bitte kurz warten.' : e?.code === 'not_granted' ? 'Der KI-Zugriff wurde nicht erlaubt.' : 'KI-Fehler: ' + (e?.message || e);
  toast(m, 5000);
}
/* Vorlesungsunterlagen, die mit der App ausgeliefert werden (materials/index.json) */
let BM = []; const bmText = {};
const bmReady = fetch('materials/index.json').then(r => r.ok ? r.json() : []).then(j => { BM = Array.isArray(j) ? j.map(m => ({ ...m, base: true })) : []; }).catch(() => { });
const KIND = { vorlesung: 'Vorlesung', uebung: 'Übung', altklausur: 'Altklausur' };
function allMats(sid) {
  const own = Object.values(S.materials).filter(m => m.subject === sid).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const ord = { altklausur: 0, uebung: 1, vorlesung: 2 };
  return own.concat(BM.filter(m => m.subject === sid).sort((a, b) => ord[a.kind] - ord[b.kind] || a.title.localeCompare(b.title, 'de', { numeric: true })));
}
async function matText(m) {
  if (!m.base) return m.text || '';
  if (bmText[m.id] == null) { try { const r = await fetch(m.file); bmText[m.id] = r.ok ? await r.text() : ''; } catch (e) { bmText[m.id] = ''; } }
  return bmText[m.id];
}
const words = t => [...new Set(String(t).toLowerCase().match(/[a-zäöüß0-9]{4,}/g) || [])];
// Wählt die zur Frage passendsten Abschnitte aus allen Unterlagen des Fachs
async function context(sid, max = 24000, query = '') {
  await bmReady;
  const mats = allMats(sid); const q = words(query);
  const examish = /klausur|aufgabe|übung|rechn|prüf/i.test(query);
  const chunks = [];
  for (const m of mats) {
    const t = await matText(m); if (!t) continue;
    for (let i = 0; i < t.length; i += 2500) {
      const c = t.slice(i, i + 2500); const lc = c.toLowerCase();
      let sc = 0; for (const w of q) if (lc.includes(w)) sc += 1;
      if (!m.base) sc += 0.5;
      if (examish && (m.kind === 'altklausur' || m.kind === 'uebung')) sc += 1.5;
      chunks.push({ m, c, sc, i });
    }
  }
  chunks.sort((a, b) => b.sc - a.sc || a.i - b.i);
  let out = '', left = max;
  for (const ch of chunks) { if (left <= 0) break; const part = ch.c.slice(0, left); out += `\n### ${ch.m.title}${ch.m.kind ? ' (' + KIND[ch.m.kind] + ')' : ''}\n${part}\n`; left -= part.length; }
  return out;
}
async function tutorPrompt(s, query = '') {
  const d = daysLeft(s); const st = stats(s.id);
  const topics = [...new Set(items(s.id).map(i => i.topic).filter(Boolean))].join(', ');
  const ctx = await context(s.id, 24000, query);
  return `Du bist mein persönlicher Lern-Tutor in meinem Uni-Studium Wirtschaftsingenieurwesen (1. Semester). Fach: ${s.name}.` +
    (d != null && d >= 0 ? ` Die Klausur ist am ${deDate(s.exam)} (${dayWord(d)}).` : '') +
    ` Mein Lernstand in der App: ${st.ready} % bereit, ${st.mast} von ${st.total} Lerninhalten sitzen. Themen in der App: ${topics || 'noch keine'}.\n` +
    `Antworte auf Deutsch, klar und motivierend, mit Beispielen und vollständigen Rechenwegen. Formeln in einfacher Textschreibweise (kein LaTeX). Nutze höchstens **fett** und Aufzählungen mit "-". Wenn ich abgefragt werden will, stelle immer nur eine Frage und warte auf meine Antwort. Stütze dich vorrangig auf meine Unterlagen und sag ehrlich, wenn etwas nicht darin steht.\n` +
    (ctx ? `\nAuszüge aus meinen Vorlesungsunterlagen, Übungen und Altklausuren (die zur Frage passendsten Stellen):\n<<<\n${ctx}\n>>>\n` : '\n(Ich habe zu diesem Fach noch keine Unterlagen hochgeladen.)\n');
}
async function explain(item, box, extra = '') {
  box.hidden = false; box.className = 'ai'; box.textContent = 'Claude denkt nach …';
  try {
    const s = await need(); const su = subj(item.subject);
    const body = item.type === 'mc' ? `Frage: ${item.q}\nOptionen: ${item.options.map((o, i) => (i + 1) + ') ' + o).join(' | ')}\nRichtig: ${item.options[item.correct]}\nErklärung: ${item.explain || ''}` : `Frage/Aufgabe: ${item.q}\nMusterlösung: ${item.a}`;
    await s(`${await tutorPrompt(su, item.q + ' ' + (item.topic || ''))}\nErkläre mir diesen Lerninhalt so, dass ich ihn wirklich verstehe: Idee in einem Satz, dann Schritt für Schritt, ein zweites kurzes Beispiel und eine Eselsbrücke. Maximal 250 Wörter.\n\n${body}${extra ? '\n\n' + extra : ''}`,
      { onText: ({ text }) => { box.innerHTML = md(text); } });
  } catch (e) { box.textContent = 'Erklärung nicht möglich.'; aiErr(e); }
}
function cleanItems(raw, sid, src) {
  const out = [];
  (raw?.cards || []).forEach(c => { if (c && c.q && c.a) out.push({ type: 'card', subject: sid, topic: String(c.topic || ''), q: String(c.q), a: String(c.a), source: src }); });
  (raw?.mc || []).forEach(c => { if (c && c.q && Array.isArray(c.options) && c.options.length >= 2 && Number.isInteger(c.correct) && c.correct >= 0 && c.correct < c.options.length) out.push({ type: 'mc', subject: sid, topic: String(c.topic || ''), q: String(c.q), options: c.options.map(String), correct: c.correct, explain: String(c.explain || ''), source: src }); });
  (raw?.tasks || []).forEach(c => { if (c && c.q && c.a) out.push({ type: 'task', subject: sid, topic: String(c.topic || ''), q: String(c.q), a: String(c.a), source: src }); });
  return out;
}
const GEN_FORMAT = `Antworte nur mit JSON in genau diesem Format:
{"cards":[{"topic":"kurzes Thema","q":"Frage","a":"Antwort, präzise und vollständig"}],
 "mc":[{"topic":"","q":"Frage","options":["A","B","C","D"],"correct":0,"explain":"warum richtig, warum die anderen falsch"}],
 "tasks":[{"topic":"","q":"klausurnahe Rechen- oder Anwendungsaufgabe mit allen Angaben","a":"Musterlösung mit vollständigem Rechenweg"}]}
Regeln: Deutsch, fachlich korrekt, klausurnah, keine Dopplungen, Formeln in Textschreibweise (kein LaTeX), "correct" ist der Index der richtigen Option (0-3), die richtige Option zufällig verteilen.`;

/* ================= Dateien lesen ================= */
const LIB = {
  pdf: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
  pdfw: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js',
  mammoth: 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js',
  jszip: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
};
const loaded = {};
const loadScript = src => loaded[src] ||= new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { delete loaded[src]; rej(new Error('Bibliothek konnte nicht geladen werden')); }; document.head.appendChild(s); });
const decodeXml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

async function shrink(blob, max = 1600) {
  try {
    const bmp = await createImageBitmap(blob); const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
  } catch (e) { return blob; }
}
async function imgText(blobs, onMsg) {
  const s = await need();
  const lim = await s.limits?.().catch(() => null);
  if (lim && !lim.images) throw new Error('Bilder kann die KI hier nicht lesen');
  const out = [];
  for (let i = 0; i < blobs.length; i += 3) {
    onMsg?.(`KI liest Bild ${i + 1}–${Math.min(blobs.length, i + 3)} von ${blobs.length} …`);
    const imgs = await Promise.all(blobs.slice(i, i + 3).map(b => shrink(b)));
    const r = await s('Transkribiere den gesamten Lerninhalt dieser Bilder (Vorlesungsfolien, Skriptseiten oder Mitschriften) vollständig und in der richtigen Reihenfolge als Text auf Deutsch. Formeln in einfacher Textschreibweise, Tabellen als Zeilen, Skizzen kurz in [eckigen Klammern] beschreiben. Gib nur den Text aus.', { images: imgs, modelTier: 'default' });
    out.push(r.text);
  }
  return out.join('\n\n');
}
async function pdfText(f, onMsg) {
  await loadScript(LIB.pdfw); await loadScript(LIB.pdf);
  const lib = window.pdfjsLib; lib.GlobalWorkerOptions.workerSrc = LIB.pdfw;
  const doc = await lib.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    onMsg(`liest Seite ${i} von ${doc.numPages} …`);
    const pg = await doc.getPage(i); const tc = await pg.getTextContent();
    pages.push(tc.items.map(it => it.str + (it.hasEOL ? '\n' : ' ')).join('').replace(/[ \t]+/g, ' ').trim());
  }
  const text = pages.map((p, i) => `[Seite ${i + 1}]\n${p}`).join('\n\n');
  const real = pages.join('').replace(/\s/g, '').length;
  if (real >= 40 * doc.numPages || real > 4000) return { text };
  // Eingescannt: Seiten als Bilder an die KI geben
  const n = Math.min(doc.numPages, 12); const blobs = [];
  for (let i = 1; i <= n; i++) {
    onMsg(`Scan erkannt, bereite Seite ${i} von ${n} vor …`);
    const pg = await doc.getPage(i); const vp = pg.getViewport({ scale: 1.6 });
    const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    blobs.push(await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8)));
  }
  return { text: await imgText(blobs, onMsg), note: doc.numPages > n ? `eingescannt, die ersten ${n} Seiten per KI gelesen` : 'eingescannt, per KI gelesen' };
}
async function extract(f, onMsg) {
  const ext = (f.name.split('.').pop() || '').toLowerCase();
  if (f.type.startsWith('text/') || ['txt', 'md', 'csv', 'tex', 'json'].includes(ext)) return { text: await f.text() };
  if (ext === 'pdf' || f.type === 'application/pdf') return pdfText(f, onMsg);
  if (ext === 'docx') { await loadScript(LIB.mammoth); const r = await window.mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() }); return { text: r.value }; }
  if (ext === 'pptx') {
    await loadScript(LIB.jszip);
    const z = await window.JSZip.loadAsync(await f.arrayBuffer());
    const n = s => Number((s.match(/(\d+)\.xml$/) || [0, 0])[1]);
    const names = Object.keys(z.files).filter(x => /^ppt\/slides\/slide\d+\.xml$/.test(x)).sort((a, b) => n(a) - n(b));
    const out = [];
    for (const x of names) {
      const xml = await z.file(x).async('string');
      const paras = xml.split(/<\/a:p>/).map(p => [...p.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g)].map(m => decodeXml(m[1])).join('')).filter(Boolean);
      out.push(`[Folie ${n(x)}]\n${paras.join('\n')}`);
    }
    return { text: out.join('\n\n') };
  }
  if (f.type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'gif'].includes(ext)) return { text: await imgText([f], onMsg), note: 'per KI gelesen' };
  throw new Error('Dateityp nicht unterstützt. Bitte als PDF, Word, PowerPoint, Text oder Foto hochladen.');
}
function saveMaterial(sid, title, text, extra = {}) {
  text = String(text || '').trim();
  const LIM = 120000; const parts = [];
  for (let i = 0; i < text.length; i += LIM) parts.push(text.slice(i, i + LIM));
  if (!parts.length) parts.push('');
  return parts.map((p, i) => put('materials', nid('m'), { subject: sid, title: parts.length > 1 ? `${title} (Teil ${i + 1}/${parts.length})` : title, text: p, chars: p.length, date: today(), ...extra }));
}

/* ================= Dialoge ================= */
function dlg(html) {
  const d = $('#dlg'), f = $('#dlgF'); f.innerHTML = html;
  return new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    f.onsubmit = e => { e.preventDefault(); const v = e.submitter?.value; if (v === 'cancel') { d.close(); fin(null); return; } const data = Object.fromEntries(new FormData(f)); fin({ v, data, form: f }); d.close(); };
    d.onclose = () => fin(null);
    d.showModal();
  });
}
const dlgBtns = (ok = 'Speichern', extra = '') => `<div class="row" style="justify-content:flex-end;margin-top:18px">${extra}<button class="btn g" value="cancel" formnovalidate>Abbrechen</button><button class="btn p" value="ok">${esc(ok)}</button></div>`;
async function ask(msg, yes = 'Ja') { const r = await dlg(`<h3>${esc(msg)}</h3>${dlgBtns(yes)}`); return !!r; }

async function editSubject(id) {
  const s = id ? subj(id) : { name: '', short: '', exam: '', semester: 2, color: '#2a9d8f' };
  const r = await dlg(`<h3>${id ? 'Fach bearbeiten' : 'Neues Fach'}</h3>
    <label for="f-n">Name</label><input id="f-n" name="name" required value="${esc(s.name)}" placeholder="z. B. Mathematik 2">
    <label for="f-s">Kürzel</label><input id="f-s" name="short" maxlength="8" value="${esc(s.short)}" placeholder="z. B. Mathe 2">
    <label for="f-e">Klausurdatum</label><input id="f-e" name="exam" type="date" value="${esc(s.exam || '')}">
    <div class="row" style="gap:12px"><div style="flex:1"><label for="f-sem">Semester</label><input id="f-sem" name="semester" type="number" min="1" max="14" value="${esc(s.semester || 1)}"></div>
    <div style="flex:1"><label for="f-c">Farbe</label><input id="f-c" name="color" type="color" value="${esc(s.color || '#2a9d8f')}" style="height:48px;padding:4px"></div></div>
    ${id ? `<label style="display:flex;gap:10px;align-items:center;font-weight:500"><input type="checkbox" name="archived" ${s.archived ? 'checked' : ''} style="width:22px;height:22px"> Archivieren (abgeschlossen)</label>` : ''}
    ${dlgBtns('Speichern', id && !s.base ? '<button class="btn g" value="delete" formnovalidate style="margin-inline-end:auto;border-color:var(--bad);color:var(--bad)">Löschen</button>' : '')}`);
  if (!r) return;
  if (r.v === 'delete') {
    if (!(await ask(`„${s.name}“ mit allen eigenen Karten und Unterlagen löschen?`, 'Löschen'))) return;
    items(id).filter(i => i.source !== 'base').forEach(i => del('items', i.id));
    Object.values(S.materials).filter(m => m.subject === id).forEach(m => del('materials', m.id));
    put('subjects', id, { deleted: true }); location.hash = 'faecher'; render(); return;
  }
  const d = r.data; const sid = id || nid('s');
  put('subjects', sid, { ...(S.subjects[sid] || {}), name: d.name.trim(), short: (d.short || d.name).trim().slice(0, 8), exam: d.exam || '', semester: Number(d.semester) || 1, color: d.color, archived: !!d.archived });
  toast('Gespeichert'); if (!id) location.hash = 'fach-' + sid; render();
  return sid;
}

async function editItem(sid, it) {
  it = it || { type: 'card', q: '', a: '', topic: '', options: ['', '', '', ''], correct: 0, explain: '' };
  const o = it.options || ['', '', '', ''];
  const r = await dlg(`<h3>${it.id ? 'Inhalt bearbeiten' : 'Eigenen Inhalt hinzufügen'}</h3>
    <label for="i-t">Art</label><select id="i-t" name="type">${[['card', 'Karteikarte'], ['mc', 'Quizfrage (Multiple Choice)'], ['task', 'Praxisaufgabe']].map(([v, l]) => `<option value="${v}" ${it.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <label for="i-top">Thema</label><input id="i-top" name="topic" value="${esc(it.topic)}" placeholder="z. B. Abschreibung">
    <label for="i-q">Frage / Aufgabe</label><textarea id="i-q" name="q" required>${esc(it.q)}</textarea>
    <div data-g="card task"><label for="i-a">Antwort / Musterlösung</label><textarea id="i-a" name="a">${esc(it.a || '')}</textarea></div>
    <div data-g="mc">${[0, 1, 2, 3].map(k => `<label for="i-o${k}">Option ${k + 1}</label><input id="i-o${k}" name="o${k}" value="${esc(o[k] || '')}">`).join('')}
    <label for="i-c">Richtige Option</label><select id="i-c" name="correct">${[0, 1, 2, 3].map(k => `<option value="${k}" ${it.correct === k ? 'selected' : ''}>Option ${k + 1}</option>`).join('')}</select>
    <label for="i-e">Erklärung</label><textarea id="i-e" name="explain">${esc(it.explain || '')}</textarea></div>
    ${dlgBtns()}`);
  // (Felder werden über das change-Event unten umgeschaltet)
  if (!r) return;
  const d = r.data;
  const base = { subject: sid, type: d.type, topic: d.topic.trim(), q: d.q.trim(), source: it.source && it.source !== 'base' ? it.source : 'user' };
  if (d.type === 'mc') {
    const opts = [d.o0, d.o1, d.o2, d.o3].map(x => (x || '').trim());
    const c = Number(d.correct);
    if (!opts[c]) { toast('Die richtige Option ist leer.'); return; }
    const keep = opts.map((x, i) => [x, i]).filter(([x]) => x);
    Object.assign(base, { options: keep.map(k => k[0]), correct: keep.findIndex(k => k[1] === c), explain: d.explain.trim() });
  } else Object.assign(base, { a: d.a.trim() });
  const id = it.id && it.source !== 'base' ? it.id : nid('u');
  if (it.source === 'base') hideBase(it.id);
  put('items', id, base); toast('Gespeichert'); render();
}
$('#dlgF').addEventListener('change', e => { if (e.target.id === 'i-t') toggleGroups(); });
function toggleGroups() { const t = $('#i-t'); if (!t) return; document.querySelectorAll('#dlgF [data-g]').forEach(g => g.hidden = !g.dataset.g.split(' ').includes(t.value)); }
new MutationObserver(() => { const t = $('#i-t'); if (t && !t.dataset.init) { t.dataset.init = 1; toggleGroups(); } }).observe($('#dlgF'), { childList: true });
function hideBase(id) { const h = { id: 'hidden', ids: { ...(S.meta.hidden?.ids || {}), [id]: 1 } }; put('meta', 'hidden', h); }

/* ================= Sitzungen (Vollbild) ================= */
let sessCleanup = null;
function openSess(title, fn) {
  $('#sessT').textContent = title; $('#sessR').textContent = ''; $('#sessP').style.width = '0';
  $('#sess').classList.add('on'); document.body.style.overflow = 'hidden';
  $('#sessB').innerHTML = ''; $('#sess').scrollTop = 0;
  fn($('#sessB'));
}
async function closeSess(force) {
  if (!force && sessCleanup?.confirm && !(await ask(sessCleanup.confirm, 'Beenden'))) return;
  sessCleanup?.fn?.(); sessCleanup = null; keyH = null;
  $('#sess').classList.remove('on'); document.body.style.overflow = ''; render();
}
$('#sessX').onclick = () => closeSess();
const prog = (i, n) => { $('#sessP').style.width = (n ? Math.round(i / n * 100) : 0) + '%'; };
let keyH = null;
addEventListener('keydown', e => { if (!$('#sess').classList.contains('on') || $('#dlg').open) return; if (e.key === 'Escape') { closeSess(); return; } if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return; keyH?.(e); });
const V = B.videos;
function videoLink(it) {
  if (!V || !V.subjects.includes(it.subject)) return '';
  const q = V.topics[it.topic] || it.topic; if (!q) return '';
  return `<a class="btn s g" href="${esc(V.search(q))}" target="_blank" rel="noopener">Video: ${esc(it.topic)}</a>`;
}
const chans = s => (V?.channels || []).filter(c => new RegExp(c.match, 'i').test(s.name + ' ' + (s.short || '')));
const tagFor = it => `<span class="tag">${esc(subj(it.subject)?.short || '')}</span>${it.topic ? `<span class="tag">${esc(it.topic)}</span>` : ''}${it.source === 'ki' ? '<span class="tag ki">KI</span>' : it.source === 'user' ? '<span class="tag">eigene</span>' : ''}`;

/* ----- Karteikarten ----- */
function cardQueue(sid) {
  const t = today();
  const subs = sid ? [subj(sid)] : upcoming().length ? upcoming() : subjects();
  let due = [], neu = [];
  subs.forEach(s => {
    const st = stats(s.id); const cs = items(s.id, 'card');
    due.push(...cs.filter(i => P(i.id) && P(i.id).due <= t));
    neu.push(...cs.filter(i => !P(i.id)).slice(0, newPerDay(s, st)));
  });
  due.sort((a, b) => P(a.id).due.localeCompare(P(b.id).due));
  return [...shuffle(due), ...neu];
}
function startCards(sid, mode) {
  const s = sid ? subj(sid) : null;
  let q = mode === 'cram' ? shuffle(items(sid, 'card')).slice(0, 25) : mode === 'more' ? shuffle(items(sid, 'card').filter(i => !P(i.id))).slice(0, 10) : cardQueue(sid);
  openSess('Karteikarten' + (s ? ' · ' + s.short : ' · Tagesmix'), b => {
    let i = 0, shown = false, done = 0; const again = {};
    const draw = () => {
      prog(i, q.length);
      if (i >= q.length) {
        keyH = null;
        const st = sid ? stats(sid) : null;
        if (done) setTimeout(() => cheer(b));
        b.innerHTML = `<h2>${done ? 'Stark, fertig für jetzt!' : 'Heute ist nichts mehr fällig.'}</h2>
          <p>${done ? `Du hast ${done} Karten wiederholt.` : 'Alle fälligen Karten sind erledigt.'} ${st ? `${st.mast} von ${st.total} Inhalten in ${esc(s.short)} sitzen.` : ''}</p>
          <div class="row" style="margin-top:16px">
          <button class="btn p" data-a="more">10 neue Karten</button>
          <button class="btn" data-a="cram">Alles querbeet wiederholen</button>
          <button class="btn g" data-a="close">Schließen</button></div>`;
        b.onclick = e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'close') closeSess(true); else if (a) { if (!sid && a !== 'close') { const f = focusSubject() || subjects()[0]; startCards(f?.id, a); } else startCards(sid, a); } };
        return;
      }
      const it = q[i]; const p = P(it.id);
      b.innerHTML = `<div class="meta" style="margin-bottom:8px">${i + 1} von ${q.length} · ${p ? 'Wiederholung' : 'neu'}</div>
        <div class="fc"><div>${tagFor(it)}</div><div class="q pre">${esc(it.q)}</div>
        ${shown ? `<div class="a pre">${esc(it.a)}</div>` : ''}</div>
        ${shown ? `<div class="rate">${['Nochmal', 'Schwer', 'Gut', 'Leicht'].map((l, r) => `<button data-r="${r}">${l}<small>${ivLabel(sched(it, r, p).iv)}</small></button>`).join('')}</div>
          <div class="row" style="margin-top:14px"><button class="btn s g" data-a="ex">Erklär's mir</button>${videoLink(it)}<button class="btn s g" data-a="edit">Bearbeiten</button></div><div id="exbox" hidden></div>`
        : `<button class="btn d" data-a="show" style="width:100%;margin-top:14px;min-height:56px">Antwort zeigen</button>`}
        <p class="meta" style="margin-top:14px">Tipp: Leertaste zeigt die Antwort, Tasten 1 bis 4 bewerten.</p>`;
    };
    const rate = r => {
      const it = q[i]; record(it, r); done++;
      if (r === 0 && (again[it.id] = (again[it.id] || 0) + 1) <= 2) q.push(it);
      i++; shown = false; draw(); $('#sess').scrollTop = 0;
    };
    b.onclick = e => {
      const r = e.target.closest('[data-r]'); if (r) return rate(Number(r.dataset.r));
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'show') { shown = true; draw(); }
      if (a === 'ex') explain(q[i], $('#exbox'));
      if (a === 'edit') editItem(q[i].subject, q[i]);
    };
    keyH = e => { if (i >= q.length) return; if (!shown && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); shown = true; draw(); } else if (shown && /^[1-4]$/.test(e.key)) rate(Number(e.key) - 1); };
    draw();
  });
}

/* ----- Quiz ----- */
function startQuiz(sid, n = 10) {
  const s = subj(sid);
  const pool = shuffle(items(sid, 'mc'));
  const rank = it => { const p = P(it.id); return !p ? 1 : p.r === 0 ? 0 : p.due <= today() ? 2 : 3; };
  const q = pool.sort((a, b) => rank(a) - rank(b)).slice(0, n).map(it => { const ord = shuffle(it.options.map((o, k) => k)); return { it, ord }; });
  if (!q.length) { toast('Für dieses Fach gibt es noch keine Quizfragen. Erzeuge welche aus deinen Unterlagen.'); return; }
  openSess('Quiz · ' + s.short, b => {
    let i = 0, pick = null, right = 0;
    const draw = () => {
      prog(i, q.length);
      if (i >= q.length) {
        const pct = Math.round(right / q.length * 100);
        put('results', nid('r'), { subject: sid, mode: 'Quiz', score: right, total: q.length, pct, date: today() });
        if (pct >= 50) setTimeout(() => cheer(b));
        b.innerHTML = `<div class="big-n">${right}/${q.length}</div><h2>${pct >= 80 ? 'Sehr gut!' : pct >= 50 ? 'Solide, da geht noch was.' : 'Dranbleiben, das wird.'}</h2>
          <p>${pct} % richtig. Falsche Fragen kommen beim nächsten Quiz zuerst wieder.</p>
          <div class="row"><button class="btn p" data-a="again">Neues Quiz</button><button class="btn g" data-a="close">Schließen</button></div>`;
        return;
      }
      const { it, ord } = q[i];
      b.innerHTML = `<div class="meta" style="margin-bottom:8px">Frage ${i + 1} von ${q.length}</div><div>${tagFor(it)}</div>
        <div style="font-size:20px;font-weight:600;margin-top:10px" class="pre">${esc(it.q)}</div>
        <div class="opts">${ord.map((k, j) => `<button class="opt ${pick != null ? (k === it.correct ? 'ok' : k === pick ? 'bad' : '') : ''}" data-k="${k}" ${pick != null ? 'disabled' : ''}><b>${'ABCD'[j] || j + 1})</b> ${esc(it.options[k])}</button>`).join('')}</div>
        ${pick != null ? `<div class="note" style="margin-top:14px"><b>${pick === it.correct ? 'Richtig.' : 'Leider falsch.'}</b> ${esc(it.explain || '')}</div>
        <div class="row" style="margin-top:14px"><button class="btn p" data-a="next">Weiter</button><button class="btn s g" data-a="ex">Erklär's mir genauer</button>${videoLink(it)}</div><div id="exbox" hidden></div>` : ''}`;
    };
    b.onclick = e => {
      const o = e.target.closest('[data-k]');
      if (o && pick == null) { pick = Number(o.dataset.k); const ok = pick === q[i].it.correct; if (ok) right++; record(q[i].it, ok ? 2 : 0); draw(); return; }
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'next') { i++; pick = null; draw(); $('#sess').scrollTop = 0; }
      if (a === 'ex') explain(q[i].it, $('#exbox'), pick !== q[i].it.correct ? `Ich hatte fälschlich gewählt: ${q[i].it.options[pick]}. Erkläre auch, warum das falsch ist.` : '');
      if (a === 'again') startQuiz(sid, n);
      if (a === 'close') closeSess(true);
    };
    keyH = e => { if (i >= q.length) return; if (pick == null && /^[1-4a-dA-D]$/.test(e.key)) { const j = /\d/.test(e.key) ? Number(e.key) - 1 : 'abcd'.indexOf(e.key.toLowerCase()); const btn = b.querySelectorAll('.opt')[j]; btn?.click(); } else if (pick != null && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); i++; pick = null; draw(); } };
    draw();
  });
}

/* ----- Praxisaufgaben ----- */
function startPractice(sid, openId) {
  const s = subj(sid);
  openSess('Praxisaufgaben · ' + s.short, b => {
    const list = () => {
      prog(0, 1);
      const ts = items(sid, 'task');
      const st = it => { const p = P(it.id); return !p ? 'offen' : p.r >= 2 ? 'gekonnt' : p.r === 1 ? 'teilweise' : 'üben'; };
      b.innerHTML = `<h2>Praxisaufgaben</h2><p class="muted">Rechne erst selbst auf Papier oder hier im Feld, dann vergleichst du mit der Musterlösung oder lässt Claude deinen Weg prüfen.</p>
        <div class="row" style="margin:12px 0"><button class="btn p" data-a="gen">Neue Aufgabe von Claude</button></div>
        <div class="list">${ts.map(it => `<button class="li" data-id="${esc(it.id)}" style="background:none;text-align:start;cursor:pointer;width:100%"><div><div class="t">${esc(it.q.split('\n')[0].slice(0, 110))}</div><div class="meta">${tagFor(it)}</div></div><span class="tag">${st(it)}</span></button>`).join('') || '<p class="muted">Noch keine Aufgaben.</p>'}</div>`;
    };
    const task = it => {
      let shown = false; let check = '';
      const draw = () => {
        b.innerHTML = `<button class="btn s g" data-a="list">← Alle Aufgaben</button><div style="margin-top:12px">${tagFor(it)}</div>
          <div class="pre" style="font-size:18px;font-weight:600;margin:10px 0 14px">${esc(it.q)}</div>
          <label for="mysol">Dein Lösungsweg</label><textarea id="mysol" placeholder="Rechenweg, Ergebnis …">${esc(sols[it.id] || '')}</textarea>
          <div class="row" style="margin-top:12px"><button class="btn d" data-a="show">${shown ? 'Lösung verbergen' : 'Musterlösung zeigen'}</button><button class="btn" data-a="check">Von Claude prüfen lassen</button>${videoLink(it)}</div>
          <div id="chk" class="ai" ${check ? '' : 'hidden'}>${check}</div>
          ${shown ? `<h3 style="margin-top:18px">Musterlösung</h3><div class="note pre">${esc(it.a)}</div>
          <p style="margin-top:14px;font-weight:600">Wie lief es?</p><div class="row"><button class="btn" data-r="0">Nicht gekonnt</button><button class="btn" data-r="1">Teilweise</button><button class="btn p" data-r="3">Gekonnt</button></div>` : ''}`;
      };
      b.oninput = e => { if (e.target.id === 'mysol') sols[it.id] = e.target.value; };
      b.onclick = async e => {
        const r = e.target.closest('[data-r]'); if (r) { record(it, Number(r.dataset.r)); toast('Gespeichert'); const ts = items(sid, 'task'); const nx = ts.find(x => !P(x.id)); nx ? task(nx) : list(); bindList(); return; }
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'list') { list(); bindList(); }
        if (a === 'show') { shown = !shown; draw(); }
        if (a === 'check') {
          const mine = (sols[it.id] || '').trim(); if (!mine) { toast('Schreib zuerst deinen Lösungsweg ins Feld.'); return; }
          const box = $('#chk'); box.hidden = false; box.textContent = 'Claude prüft deinen Weg …';
          try {
            const sm = await need();
            await sm(`${await tutorPrompt(s, it.q)}\nPrüfe meinen Lösungsweg zu dieser Aufgabe. Sag zuerst klar "Richtig", "Teilweise richtig" oder "Falsch", dann wo genau der Fehler liegt und wie der nächste richtige Schritt wäre. Verrate die komplette Lösung nur, wenn mein Ansatz grundlegend falsch ist. Kurz halten.\n\nAufgabe:\n${it.q}\n\nMusterlösung (nur für dich):\n${it.a}\n\nMein Weg:\n${mine}`,
              { onText: ({ text }) => { check = md(text); box.innerHTML = check; } });
          } catch (err) { box.textContent = 'Prüfung nicht möglich.'; aiErr(err); }
        }
      };
      draw();
    };
    const sols = {};
    const bindList = () => {
      b.oninput = null;
      b.onclick = async e => {
        const li = e.target.closest('[data-id]'); if (li) { const it = items(sid, 'task').find(x => x.id === li.dataset.id); if (it) task(it); return; }
        if (e.target.closest('[data-a="gen"]')) {
          const btn = e.target.closest('button'); btn.disabled = true; btn.textContent = 'Claude erstellt eine Aufgabe …';
          try {
            const sm = await need();
            const have = items(sid, 'task').map(x => x.q.slice(0, 80)).join(' | ');
            const raw = await sm.json(`${await tutorPrompt(s, 'Übung Aufgabe Klausur')}\nErstelle 1 neue, klausurnahe Praxisaufgabe (Rechnung oder Anwendung) für dieses Fach im Stil der Übungsaufgaben und Altklausuren aus meinen Unterlagen, die sich von diesen vorhandenen unterscheidet: ${have}\n${GEN_FORMAT}\nGib nur "tasks" mit genau einem Eintrag zurück.`, { modelTier: 'default' });
            const its = cleanItems(raw, sid, 'ki').filter(x => x.type === 'task');
            if (!its.length) throw new Error('Keine Aufgabe erhalten');
            const saved = put('items', nid('k'), its[0]); task(saved);
          } catch (err) { aiErr(err); list(); bindList(); }
        }
      };
    };
    const first = openId && items(sid, 'task').find(x => x.id === openId);
    if (first) task(first); else { list(); bindList(); }
  });
}

/* ----- Probeklausur ----- */
function startExam(sid) {
  const s = subj(sid);
  openSess('Probeklausur · ' + s.short, b => {
    const st = stats(sid);
    b.innerHTML = `<h2>Probeklausur</h2><p>Gemischte Klausur aus Multiple Choice, offenen Fragen und Rechenaufgaben, mit Zeitlimit. Offene Antworten bewertet Claude anhand der Musterlösung; ohne KI bewertest du selbst.</p>
      <label>Dauer</label><div class="chips" id="dur">${[30, 60, 90].map(m => `<button type="button" aria-pressed="${m === 60}" data-m="${m}">${m} Minuten</button>`).join('')}</div>
      <p class="meta" style="margin-top:12px">Verfügbar: ${st.mc} Quizfragen, ${st.cards} Karten, ${st.tasks} Aufgaben.</p>
      <label style="display:flex;gap:10px;align-items:flex-start;font-weight:500;margin-top:14px"><input type="checkbox" id="exai" checked style="width:22px;height:22px;flex:none"> <span>Claude erstellt neue Rechenaufgaben im Stil eurer Altklausuren und Übungen (dauert etwa eine Minute)</span></label>
      <button class="btn p" data-a="go" style="margin-top:12px">Klausur starten</button>`;
    let mins = 60;
    b.onclick = e => {
      const m = e.target.closest('[data-m]'); if (m) { mins = Number(m.dataset.m); b.querySelectorAll('#dur button').forEach(x => x.setAttribute('aria-pressed', x === m)); return; }
      if (e.target.closest('[data-a="go"]')) run(mins, $('#exai').checked);
    };
  });
  async function run(mins, fresh) {
    const b = $('#sessB'); const k = mins / 60;
    let freshTasks = [];
    if (fresh) {
      b.onclick = null;
      b.innerHTML = '<h2>Claude stellt deine Klausur zusammen …</h2><p class="muted">Neue Aufgaben im Stil eurer Altklausuren und Übungsblätter.</p>';
      try {
        const sm = await need();
        const n = Math.max(1, Math.round(2 * k));
        const ctx = await context(sid, 16000, 'Klausur Altklausur Aufgabe Übung Punkte berechnen');
        const raw = await sm.json(`Du bist Prüfer im Fach "${s.name}" (Wirtschaftsingenieurwesen, 1. Semester). Erstelle ${n} neue Klausuraufgaben im Stil der Altklausuren und Übungsaufgaben unten: gleiche Art von Aufgaben, ähnlicher Schwierigkeitsgrad, aber neue Zahlen und Situationen, alle Angaben im Text (keine Skizze nötig, Systeme in Worten genau beschreiben). Jede mit vollständiger Musterlösung inklusive Rechenweg.\n${GEN_FORMAT}\nGib nur "tasks" zurück.\n\nVorlagen:\n<<<\n${ctx}\n>>>`, { modelTier: 'complex' });
        freshTasks = cleanItems(raw, sid, 'ki').filter(x => x.type === 'task').map(it => put('items', nid('k'), { ...it, topic: it.topic || 'Klausuraufgabe' }));
      } catch (err) { aiErr(err); }
    }
    const Q = [
      ...shuffle(items(sid, 'mc')).slice(0, Math.round(10 * k)).map(it => ({ kind: 'mc', it, max: 1, ord: shuffle(it.options.map((o, j) => j)) })),
      ...shuffle(items(sid, 'card')).slice(0, Math.max(2, Math.round(4 * k))).map(it => ({ kind: 'open', it, max: 2 })),
      ...(freshTasks.length ? freshTasks : shuffle(items(sid, 'task')).slice(0, Math.max(1, Math.round(2 * k)))).map(it => ({ kind: 'task', it, max: 6 })),
    ];
    if (!Q.length) { toast('Für dieses Fach gibt es noch keine Inhalte.'); return; }
    const total = Q.reduce((a, q) => a + q.max, 0);
    const end = Date.now() + mins * 60000;
    const tick = () => { const ms = end - Date.now(); if (ms <= 0) { submit(true); return; } const m = Math.floor(ms / 60000), sec = Math.floor(ms / 1000) % 60; $('#sessR').textContent = m + ':' + pad(sec); };
    const iv = setInterval(tick, 1000); tick();
    sessCleanup = { confirm: 'Probeklausur abbrechen? Deine Antworten gehen verloren.', fn: () => clearInterval(iv) };
    b.innerHTML = `<p class="meta">${Q.length} Aufgaben · ${total} Punkte · ${mins} Minuten</p>` + Q.map((q, n) => `<div class="card" style="margin:12px 0"><div class="meta">Aufgabe ${n + 1} · ${q.max} ${q.max === 1 ? 'Punkt' : 'Punkte'}</div>
      <div class="pre" style="font-weight:600;margin:6px 0 10px">${esc(q.it.q)}</div>
      ${q.kind === 'mc' ? q.ord.map(j => `<label style="display:flex;gap:10px;align-items:flex-start;font-weight:500;margin:8px 0"><input type="radio" name="e${n}" value="${j}" style="width:22px;height:22px;flex:none"> <span>${esc(q.it.options[j])}</span></label>`).join('')
        : `<textarea id="e${n}" aria-label="Antwort Aufgabe ${n + 1}" placeholder="${q.kind === 'task' ? 'Rechenweg und Ergebnis' : 'Deine Antwort'}"></textarea>`}</div>`).join('') +
      `<button class="btn p" data-a="submit" style="width:100%;min-height:54px">Abgeben</button>`;
    prog(0, 1);
    b.oninput = () => { const done = Q.filter((q, n) => q.kind === 'mc' ? b.querySelector(`input[name=e${n}]:checked`) : b.querySelector('#e' + n).value.trim()).length; prog(done, Q.length); };
    b.onclick = async e => { if (e.target.closest('[data-a="submit"]') && await ask('Klausur jetzt abgeben?', 'Abgeben')) submit(false); };
    let submitted = false;
    async function submit(timeout) {
      if (submitted) return; submitted = true; clearInterval(iv); sessCleanup = null; $('#sessR').textContent = '';
      if (timeout) toast('Zeit abgelaufen, die Klausur wurde abgegeben.');
      const ans = Q.map((q, n) => q.kind === 'mc' ? (b.querySelector(`input[name=e${n}]:checked`)?.value ?? null) : b.querySelector('#e' + n).value.trim());
      Q.forEach((q, n) => { if (q.kind === 'mc') { q.ans = ans[n] == null ? null : Number(ans[n]); q.pts = q.ans === q.it.correct ? 1 : 0; } else { q.ans = ans[n]; if (!q.ans) { q.pts = 0; q.fb = 'Nicht beantwortet.'; } } });
      const open = Q.map((q, n) => ({ q, n })).filter(x => x.q.kind !== 'mc' && x.q.ans);
      b.innerHTML = '<h2>Wird ausgewertet …</h2><p class="muted">Claude bewertet deine offenen Antworten.</p>';
      if (open.length) {
        try {
          const sm = await need();
          const res = await sm.json(`Bewerte die Antworten eines Studierenden in einer Probeklausur im Fach ${s.name} (Uni, Wirtschaftsingenieurwesen). Vergleiche jede Antwort mit der Musterlösung und vergib 0 bis "max" Punkte (halbe Punkte erlaubt), fair aber fachlich streng wie in einer echten Klausur. Gib pro Aufgabe ein kurzes Feedback (1–2 Sätze), was fehlt oder falsch ist.\nAntworte nur mit JSON: {"results":[{"n":0,"points":0,"feedback":""}]}\n\n${JSON.stringify(open.map(({ q, n }) => ({ n, max: q.max, aufgabe: q.it.q, musterloesung: q.it.a, antwort: q.ans })))}`, { modelTier: 'default' });
          (res?.results || []).forEach(r => { const q = Q[r.n]; if (q && q.kind !== 'mc') { q.pts = Math.max(0, Math.min(q.max, Number(r.points) || 0)); q.fb = String(r.feedback || ''); } });
        } catch (err) { aiErr(err); }
      }
      const missing = open.filter(({ q }) => q.pts == null);
      if (missing.length) selfGrade(missing); else finish();
    }
    function selfGrade(list) {
      b.innerHTML = `<h2>Selbst bewerten</h2><p>Vergleiche deine Antworten mit der Musterlösung und vergib Punkte.</p>` + list.map(({ q, n }) => `<div class="card" style="margin:12px 0"><div class="pre" style="font-weight:600">${esc(q.it.q)}</div>
        <p class="meta" style="margin-top:8px">Deine Antwort</p><div class="pre">${esc(q.ans)}</div><p class="meta" style="margin-top:8px">Musterlösung</p><div class="note pre">${esc(q.it.a)}</div>
        <label for="sg${n}">Punkte (max. ${q.max})</label><select id="sg${n}">${Array.from({ length: q.max * 2 + 1 }, (_, k) => `<option value="${k / 2}">${String(k / 2).replace('.', ',')}</option>`).join('')}</select></div>`).join('') +
        `<button class="btn p" data-a="sg">Auswerten</button>`;
      b.oninput = null;
      b.onclick = e => { if (e.target.closest('[data-a="sg"]')) { list.forEach(({ q, n }) => { q.pts = Number($('#sg' + n).value); }); finish(); } };
    }
    function finish() {
      const got = Q.reduce((a, q) => a + (q.pts || 0), 0); const pct = Math.round(got / total * 100);
      Q.forEach(q => { const r = q.pts / q.max; record(q.it, r >= 0.75 ? 2 : r >= 0.4 ? 1 : 0); });
      put('results', nid('r'), { subject: sid, mode: 'Probeklausur', score: got, total, pct, date: today() });
      prog(1, 1);
      b.oninput = null;
      if (pct >= 50) setTimeout(() => cheer(b));
      b.innerHTML = `<div class="big-n">${String(got).replace('.', ',')} / ${total}</div><h2>${pct} % · Note etwa ${grade(pct)}</h2>
        <p class="muted">Grobe Schätzung nach üblichem Notenschlüssel (bestanden ab 50 %). Dein echter Klausurschlüssel kann abweichen.</p>
        <div class="row" style="margin:12px 0"><button class="btn p" data-a="again">Neue Probeklausur</button><button class="btn g" data-a="close">Schließen</button></div>
        <h3 style="margin-top:20px">Auswertung</h3>` + Q.map((q, n) => `<div class="card" style="margin:10px 0;border-color:${q.pts >= q.max * .75 ? 'var(--ok)' : q.pts > 0 ? 'var(--line)' : 'var(--bad)'}">
        <div class="meta">Aufgabe ${n + 1} · ${String(q.pts).replace('.', ',')} von ${q.max}</div><div class="pre" style="font-weight:600;margin:4px 0">${esc(q.it.q)}</div>
        ${q.kind === 'mc' ? `<div>Deine Wahl: ${q.ans == null ? '–' : esc(q.it.options[q.ans])}</div><div>Richtig: <b>${esc(q.it.options[q.it.correct])}</b></div><div class="meta">${esc(q.it.explain || '')}</div>`
          : `${q.fb ? `<div class="ai" style="margin:6px 0">${esc(q.fb)}</div>` : ''}<details><summary>Musterlösung</summary><div class="note pre">${esc(q.it.a)}</div></details>`}</div>`).join('');
      b.onclick = e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'again') startExam(sid); if (a === 'close') closeSess(true); };
    }
  }
}

/* ----- Lernstoff mit KI erzeugen ----- */
async function generate(sid, preselect) {
  const s = subj(sid);
  await bmReady;
  const gen = S.meta.gen?.ids || {};
  const mats = allMats(sid).filter(m => m.base || m.text).map(m => m.base ? { ...m, generated: !!gen[m.id] } : m);
  const r = await dlg(`<h3>Lernstoff erzeugen · ${esc(s.short)}</h3>
    <p class="muted">Claude erstellt Karteikarten, Quizfragen und Praxisaufgaben aus deinen Unterlagen oder zu einem Thema.</p>
    ${mats.length ? `<label>Aus Unterlagen</label><div style="max-height:200px;overflow:auto">${mats.map(m => `<label style="display:flex;gap:10px;align-items:center;font-weight:500;margin:6px 0"><input type="checkbox" name="m_${esc(m.id)}" ${preselect ? (preselect.includes(m.id) ? 'checked' : '') : (!m.generated && !m.base ? 'checked' : '')} style="width:22px;height:22px;flex:none"> <span>${esc(m.title)} <span class="meta">(${m.base ? KIND[m.kind] + ', ' : ''}${num(m.chars || m.text.length)} Zeichen${m.generated ? ', schon genutzt' : ''})</span></span></label>`).join('')}</div>` : '<p class="note">Noch keine Unterlagen in diesem Fach. Du kannst unten ein Thema eingeben oder zuerst etwas hochladen.</p>'}
    <label for="g-t">Oder zu einem Thema (ohne Unterlagen)</label><input id="g-t" name="topic" placeholder="z. B. Kostenvergleichsrechnung, Biegelinie …">
    <label for="g-n">Menge</label><select id="g-n" name="amount"><option value="1">Wenig (schnell)</option><option value="2" selected>Mittel</option><option value="3">Viel</option></select>
    ${dlgBtns('Erzeugen')}`);
  if (!r) return;
  const chosen = mats.filter(m => r.data['m_' + m.id]);
  const topic = (r.data.topic || '').trim();
  if (!chosen.length && !topic) { toast('Wähle Unterlagen aus oder gib ein Thema ein.'); return; }
  const amt = Number(r.data.amount) || 2;
  const per = { cards: [8, 14, 20][amt - 1], mc: [4, 7, 10][amt - 1], tasks: [1, 2, 3][amt - 1] };
  const jobs = [];
  for (const m of chosen) { const t = await matText(m); const CH = 14000; for (let i = 0; i < t.length && jobs.length < 24; i += CH) jobs.push({ m, text: t.slice(i, i + CH), label: m.title + (t.length > CH ? ` (${Math.floor(i / CH) + 1}/${Math.ceil(t.length / CH)})` : '') }); }
  if (topic) jobs.push({ topic, label: 'Thema: ' + topic });
  openSess('Lernstoff erzeugen · ' + s.short, async b => {
    let stop = false; sessCleanup = { fn: () => { stop = true; } };
    const made = [];
    b.innerHTML = `<h2>Claude erstellt Lernstoff …</h2><p id="gstat" class="muted"></p><div class="list" id="glog"></div>`;
    let sm; try { sm = await need(); } catch (e) { b.innerHTML = '<h2>KI nicht verfügbar</h2><p>Öffne die App in Claude, um Lernstoff zu erzeugen.</p>'; return; }
    const existing = items(sid).map(i => i.q.slice(0, 70));
    for (let j = 0; j < jobs.length && !stop; j++) {
      const jb = jobs[j]; prog(j, jobs.length);
      $('#gstat').textContent = `Abschnitt ${j + 1} von ${jobs.length}: ${jb.label}`;
      const tctx = jb.topic ? await context(sid, 14000, jb.topic) : '';
      const src = jb.topic ? `Thema: ${jb.topic}. Halte dich an meine Vorlesungsunterlagen unten (Begriffe, Notation, Aufgabenstil) und ergänze nur, wo nötig, mit Fachwissen auf Uni-Niveau (1. Semester).\n${tctx ? '<<<\n' + tctx + '\n>>>' : ''}` : `Lernmaterial (Ausschnitt aus "${jb.m.title}"):\n<<<\n${jb.text}\n>>>\nNutze nur Inhalte, die im Material stehen.`;
      try {
        const raw = await sm.json(`Du erstellst Lernstoff für das Uni-Fach "${s.name}" (Wirtschaftsingenieurwesen). Übernimm Begriffe, Notation und Aufgabenstil der Unterlage; enthält sie Übungs- oder Klausuraufgaben, mache daraus Praxisaufgaben mit vollständiger Musterlösung. Erzeuge ${per.cards} Karteikarten, ${per.mc} Multiple-Choice-Fragen mit je 4 Optionen und ${per.tasks} Praxisaufgaben. Wenn der Ausschnitt wenig hergibt, erzeuge entsprechend weniger. Vermeide Fragen, die diesen schon vorhandenen ähneln: ${existing.slice(-60).join(' | ')}\n${GEN_FORMAT}\n\n${src}`, { modelTier: 'default' });
        const its = cleanItems(raw, sid, 'ki');
        its.forEach(it => { made.push(put('items', nid('k'), it)); existing.push(it.q.slice(0, 70)); });
        $('#glog').insertAdjacentHTML('beforeend', `<div class="li"><span>${esc(jb.label)}</span><span class="tag ki">+${its.length}</span></div>`);
      } catch (e) {
        aiErr(e); $('#glog').insertAdjacentHTML('beforeend', `<div class="li"><span>${esc(jb.label)}</span><span class="tag">Fehler</span></div>`);
        if (e?.code === 'rate_limited' || e?.code === 'not_granted') break;
      }
    }
    chosen.filter(m => !m.base).forEach(m => put('materials', m.id, { ...S.materials[m.id], generated: true }));
    if (chosen.some(m => m.base)) put('meta', 'gen', { ids: { ...(S.meta.gen?.ids || {}), ...Object.fromEntries(chosen.filter(m => m.base).map(m => [m.id, 1])) } });
    prog(1, 1); sessCleanup = null;
    const c = t => made.filter(x => x.type === t).length;
    b.innerHTML = `<div class="big-n">+${made.length}</div><h2>Neuer Lernstoff für ${esc(s.short)}</h2>
      <p>${c('card')} Karteikarten, ${c('mc')} Quizfragen, ${c('task')} Praxisaufgaben. Alles ist mit „KI“ markiert und lässt sich im Fach bearbeiten oder löschen.</p>
      <div class="row"><button class="btn p" data-a="learn">Jetzt lernen</button><button class="btn" data-a="quiz">Quiz starten</button><button class="btn g" data-a="close">Schließen</button></div>`;
    b.onclick = e => { const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'learn') startCards(sid, 'more'); if (a === 'quiz') startQuiz(sid); if (a === 'close') closeSess(true); };
  });
}

/* ----- Unterlage ansehen ----- */
async function openMaterial(id) {
  await bmReady;
  const m = S.materials[id] || BM.find(x => x.id === id); if (!m) return;
  if (m.base) m.text = await matText(m);
  openSess(m.title, b => {
    const url = m.url && /^\/_blob\/|^https:\/\//.test(m.url) ? m.url : m.assetId ? '/_blob/' + m.assetId : '';
    let full = false;
    const draw = () => {
      b.innerHTML = `<div class="meta">${esc(subj(m.subject)?.name || '')} · ${m.base ? KIND[m.kind] + ' (in der App enthalten)' : 'hochgeladen ' + (m.date ? deDate(m.date) : '')} · ${num(m.chars || (m.text || '').length)} Zeichen</div>
      <div class="row" style="margin:12px 0"><button class="btn p" data-a="gen">Lernstoff daraus erzeugen</button>${url ? `<a class="btn" href="${esc(url)}" target="_blank" rel="noopener">Original öffnen</a>` : ''}${m.base ? '' : '<button class="btn g" data-a="del" style="border-color:var(--bad);color:var(--bad)">Löschen</button>'}</div>
      ${m.lite ? '<p class="note">Der Text dieser Unterlage ist auf diesem Gerät nicht gespeichert.</p>' : `<div class="card pre" style="font-size:15px">${esc(full ? m.text : (m.text || '').slice(0, 6000))}</div>${!full && (m.text || '').length > 6000 ? '<button class="btn g" data-a="full" style="margin-top:10px">Ganzen Text anzeigen</button>' : ''}`}`;
    };
    b.onclick = async e => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'full') { full = true; draw(); }
      if (a === 'gen') { await closeSess(true); generate(m.subject, [m.id]); }
      if (a === 'del' && await ask('Diese Unterlage löschen? Daraus erzeugte Karten bleiben erhalten.', 'Löschen')) {
        if (m.assetId) { try { const as = await claude.use('assets'); await as?.delete(m.assetId); } catch (err) { } }
        del('materials', id); closeSess(true);
      }
    };
    draw();
  });
}

/* ================= Ansichten ================= */
function render() {
  let r = location.hash.slice(1) || 'heute';
  document.querySelectorAll('nav.tabs a').forEach(a => a.setAttribute('aria-current', (r.startsWith('fach-') ? 'faecher' : r) === a.dataset.v ? 'page' : 'false'));
  view.onclick = null;
  if (r.startsWith('fach-')) { const s = subj(r.slice(5)); if (s) return vFach(s); r = 'faecher'; }
  ({ heute: vHeute, faecher: vFaecher, hochladen: vUpload, tutor: vTutor }[r] || vHeute)();
}
addEventListener('hashchange', () => { if ($('#sess').classList.contains('on')) closeSess(true); else render(); window.scrollTo(0, 0); });

function subjCard(s) {
  const st = stats(s.id); const d = daysLeft(s);
  return `<a class="card subj" href="#fach-${esc(s.id)}" style="--c:${esc(s.color || 'var(--acc)')}">
    <div class="meta"><span class="dot" style="background:${esc(s.color || '#888')}"></span>${s.exam ? `Klausur ${deDate(s.exam)}${d != null && d >= 0 ? ' · ' + dayWord(d) : ' · vorbei'}` : 'kein Klausurtermin'}</div>
    <div class="nm">${esc(s.name)}</div>
    <div class="bar" aria-label="Bereitschaft ${st.ready} Prozent"><i style="width:${st.ready}%;background:${esc(s.color || 'var(--acc)')}"></i></div>
    <div class="meta">${st.ready} % bereit · ${st.due} fällig · ${st.neu} neu</div></a>`;
}

const _sv = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  cards: _sv('<rect x="3" y="6" width="14" height="14" rx="3"/><path d="M7 3h11a3 3 0 0 1 3 3v11"/>'),
  quiz: _sv('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14"/><path d="M12 17.5h.01"/>'),
  practice: _sv('<path d="M14 4l6 6L9 21H3v-6z"/><path d="M12 6l6 6"/>'),
  exam: _sv('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/>'),
  tutor: _sv('<path d="M4 5h16v11H9l-5 4z"/><path d="M8 10h.01M12 10h.01M16 10h.01"/>'),
  gen: _sv('<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
  target: _sv('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>')
};
function cheer(el) {
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = document.createElement('div'); c.className = 'confetti';
  const cols = ['#ff7a59', '#ffd166', '#4ecb8f', '#5aa2ff', '#ff8fb1'];
  c.innerHTML = Array.from({ length: 60 }, (_, i) => `<i style="left:${Math.random() * 100}%;background:${cols[i % 5]};animation-delay:${Math.random() * .6}s;animation-duration:${1.6 + Math.random() * 1.4}s"></i>`).join('');
  el.appendChild(c); setTimeout(() => c.remove(), 3600);
}

function vHeute() {
  const up = upcoming(); const nx = up[0]; const f = focusSubject();
  const t = today(); const learned = S.meta.days?.d?.[t] || 0;
  const q = cardQueue(null); const maxD = Math.max(1, ...up.map(daysLeft));
  const hr = new Date().getHours();
  const hi = hr < 11 ? 'Guten Morgen' : hr < 18 ? 'Hallo' : 'Guten Abend';
  const cheerL = ['Schön, dass du da bist. Jede Karte zählt.', 'Kleine Schritte, großer Effekt. Los geht’s!', 'Heute ein bisschen, morgen viel entspannter.', 'Du schaffst das. Wir machen es zusammen.', 'Ein kurzer Mix reicht schon für einen guten Tag.'];
  view.innerHTML = `
  <div class="greet"><h1>${hi}, Keywan!</h1><p>${cheerL[(new Date().getDate()) % cheerL.length]}</p></div>
  <section class="hero">
    ${nx ? `<div class="lbl">Nächste Klausur</div>
      <div class="row" style="align-items:flex-end;gap:16px"><div class="big">${daysLeft(nx) === 0 ? 'Heute' : daysLeft(nx)}</div>
      <div style="padding-bottom:10px"><div style="font-family:var(--h);font-weight:800;font-size:clamp(24px,5vw,34px);line-height:1.05">${daysLeft(nx) === 0 ? '' : daysLeft(nx) === 1 ? 'Tag bis' : 'Tage bis'}<br>${esc(nx.name)}</div><div class="sub">${deDate(nx.exam)}</div></div></div>
      <div style="margin-top:16px;display:flex;flex-direction:column;gap:8px">${up.map(s => { const d = daysLeft(s); return `<div class="cd"><span><span class="dot" style="background:${esc(s.color || 'var(--acc)')}"></span>${esc(s.short)}</span><span class="tr"><i style="width:${Math.max(3, d / maxD * 100)}%;background:${esc(s.color || 'var(--acc)')}"></i></span><span style="text-align:end">${d === 0 ? 'heute' : d + ' T · ' + parseD(s.exam).toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric' })}</span></div>`; }).join('')}</div>`
    : `<div class="lbl">Keine Klausur geplant</div><div class="big" style="font-size:clamp(56px,14vw,96px)">Frei!</div><div class="sub">Trag unter Fächer neue Klausurtermine ein.</div>`}
  </section>
  <section class="sec">
    <div class="kpis">
      <div class="kpi card f"><b>${q.length}</b><span>Karten heute</span></div>
      <div class="kpi card f"><b>${learned}</b><span>heute gelernt</span></div>
      <div class="kpi card f"><b>${streak()}</b><span>Tage in Folge</span></div>
    </div>
    ${f ? `<div class="focus"><span class="ic">${ICON.target}</span><p><b>Schwerpunkt heute: ${esc(f.name)}.</b> Klausur ${dayWord(daysLeft(f))}, du bist bei ${stats(f.id).ready} %. ${daysLeft(f) <= 4 ? 'Jetzt ist Zeit für Probeklausuren und Praxisaufgaben.' : 'Erst Karten, dann ein kurzes Quiz.'}</p></div>` : ''}
    <div class="row" style="margin-top:12px">
      <button class="btn p" id="go" ${q.length ? '' : 'disabled'} style="min-height:52px;padding-inline:26px">${q.length ? `Tagesmix lernen (${q.length})` : 'Heute alles erledigt'}</button>
      ${f ? `<button class="btn" id="goq">Quiz ${esc(f.short)}</button>` : ''}
    </div>
  </section>
  <section class="sec"><h2>Deine Fächer</h2><div class="grid">${subjects().map(subjCard).join('')}</div></section>
  ${Object.keys(S.materials).length ? '' : `<section class="sec card f"><h3>Lade deine Unterlagen hoch</h3><p>Skripte, Folien, Altklausuren oder Fotos deiner Mitschriften. Daraus erstellt Claude Karteikarten, Quizfragen und Aufgaben, und der Tutor kennt deinen Stoff.</p><a class="btn p" href="#hochladen">Unterlagen hochladen</a></section>`}`;
  $('#go')?.addEventListener('click', () => startCards(null));
  $('#goq')?.addEventListener('click', () => startQuiz(f.id));
}

function vFaecher() {
  const arch = subjects(true).filter(s => s.archived);
  const sems = [...new Set(subjects().map(s => s.semester || 1))].sort((a, b) => a - b);
  view.innerHTML = `<div class="row" style="justify-content:space-between;margin-top:8px"><h1>Fächer</h1><button class="btn p" id="add">Neues Fach</button></div>
    ${sems.map(n => `<section class="sec"><h3>${n}. Semester</h3><div class="grid">${subjects().filter(s => (s.semester || 1) === n).map(subjCard).join('')}</div></section>`).join('')}
    ${arch.length ? `<section class="sec"><details><summary>Archiv (${arch.length})</summary><div class="grid">${arch.map(subjCard).join('')}</div></details></section>` : ''}
    <section class="sec card f"><h3>Deine Daten</h3>
      <p>${root ? 'Alles wird privat in deinem Claude-Konto gespeichert und ist auf Handy und Laptop gleich.' : 'Gerade nur auf diesem Gerät gespeichert. Öffne die App über Claude, angemeldet, damit alles in deinem Konto gesichert wird.'}</p>
      <div class="row"><button class="btn s" id="exp">Sicherung kopieren</button><button class="btn s g" id="imp">Sicherung einfügen</button></div>
      <p class="meta" style="margin-top:10px">Inhaltsversion ${esc(B.version || '')} · ${items().length} Lerninhalte</p></section>`;
  $('#add').onclick = () => editSubject();
  $('#exp').onclick = async () => {
    const data = JSON.stringify({ app: 'bwi-lern', v: 1, at: new Date().toISOString(), data: S });
    try { await navigator.clipboard.writeText(data); toast('Sicherung in die Zwischenablage kopiert'); }
    catch (e) { await dlg(`<h3>Sicherung</h3><p>Markiere den Text und kopiere ihn.</p><textarea readonly style="min-height:200px">${esc(data)}</textarea>${dlgBtns('Fertig')}`); }
  };
  $('#imp').onclick = async () => {
    const r = await dlg(`<h3>Sicherung einfügen</h3><p>Füge eine zuvor kopierte Sicherung ein. Vorhandene Einträge werden ergänzt bzw. aktualisiert.</p><label for="imp-t">Sicherung</label><textarea id="imp-t" name="t" required style="min-height:180px"></textarea>${dlgBtns('Einfügen')}`);
    if (!r) return;
    try { const j = JSON.parse(r.data.t); if (j.app !== 'bwi-lern') throw 0; let n = 0; COLS.forEach(c => Object.entries(j.data[c] || {}).forEach(([k, v]) => { if (!v.lite) { put(c, k, v); n++; } })); toast(n + ' Einträge übernommen'); render(); }
    catch (e) { toast('Das ist keine gültige Sicherung.'); }
  };
}

let fFilter = 'all', fSearch = '', fOpen = false;
function vFach(s) {
  const st = stats(s.id); const d = daysLeft(s);
  const mats = allMats(s.id); const gen = S.meta.gen?.ids || {};
  const res = Object.values(S.results).filter(r => r.subject === s.id).sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 6);
  view.innerHTML = `<a href="#faecher" class="meta" style="display:inline-block;margin-top:6px;min-height:32px">← Alle Fächer</a>
    <div class="row" style="justify-content:space-between;align-items:flex-start"><div><h1 style="margin-bottom:4px"><span class="dot" style="background:${esc(s.color || '#888')};width:16px;height:16px"></span>${esc(s.name)}</h1>
    <p class="muted">${s.exam ? `Klausur ${deDate(s.exam)} · ${d >= 0 ? dayWord(d) : 'vorbei'}` : 'Kein Klausurtermin'} · ${s.semester || 1}. Semester</p></div>
    <button class="btn s g" id="edit">Bearbeiten</button></div>
    <div class="bar" style="height:12px;margin:8px 0 6px"><i style="width:${st.ready}%;background:${esc(s.color || 'var(--acc)')}"></i></div>
    <p class="meta">${st.ready} % klausurbereit · ${st.mast} von ${st.total} Inhalten sitzen</p>
    <div class="modes" style="margin-top:16px">
      <button class="mode hl" data-m="cards"><span class="ic">${ICON.cards}</span><b>Karteikarten</b><span>${st.due} fällig · ${Math.min(st.neu, newPerDay(s, st))} neu heute · ${st.cards} gesamt</span></button>
      <button class="mode" data-m="quiz"><span class="ic">${ICON.quiz}</span><b>Quiz</b><span>${st.mc} Fragen, 10 pro Runde</span></button>
      <button class="mode" data-m="practice"><span class="ic">${ICON.practice}</span><b>Praxisaufgaben</b><span>${st.tasks} Aufgaben mit Lösungsweg</span></button>
      <button class="mode" data-m="exam"><span class="ic">${ICON.exam}</span><b>Probeklausur</b><span>Mit Zeitlimit und Note</span></button>
      <button class="mode" data-m="tutor"><span class="ic">${ICON.tutor}</span><b>Tutor fragen</b><span>Erklärt, fragt ab, plant</span></button>
      <button class="mode" data-m="gen"><span class="ic">${ICON.gen}</span><b>Lernstoff erzeugen</b><span>Aus Unterlagen oder Thema</span></button>
    </div>
    <section class="sec"><div class="row" style="justify-content:space-between"><h2>Unterlagen</h2><a class="btn s" href="#hochladen" id="up">Hochladen</a></div>
      <div class="list">${mats.map(m => `<button class="li" data-mat="${esc(m.id)}" style="background:none;text-align:start;cursor:pointer;width:100%"><div><div class="t">${esc(m.title)}</div><div class="meta">${m.base ? KIND[m.kind] : m.date ? deDate(m.date) : ''} · ${num(m.chars || (m.text || '').length)} Zeichen</div></div>${m.generated || gen[m.id] ? '<span class="tag ki">genutzt</span>' : m.base ? `<span class="tag">${KIND[m.kind]}</span>` : '<span class="tag">neu</span>'}</button>`).join('') || '<p class="muted">Noch keine Unterlagen. Lade Skript, Folien oder Altklausuren hoch.</p>'}</div></section>
    ${V && (V.subjects.includes(s.id) || chans(s).length) ? `<section class="sec"><h2>Videos</h2>
      <div class="list">${chans(s).map(c => `<a class="li" href="${esc(c.url)}" target="_blank" rel="noopener" style="text-decoration:none"><div><div class="t">${esc(c.name)}</div><div class="meta">${esc(c.note)}</div></div><span class="tag">Kanal</span></a>`).join('')}</div>
      ${V.subjects.includes(s.id) ? `<p class="muted" style="margin-top:12px">Einzelne Videos und Themen-Links (Suche im Kanal Baustatik Tutorials):</p>` : ''}
      <div class="list">${V.list.filter(v => v.subject === s.id).map(v => `<a class="li" href="${esc(v.url)}" target="_blank" rel="noopener" style="text-decoration:none"><span class="t">${esc(v.title)}</span><span class="tag">${esc(v.topic)}</span></a>`).join('')}</div>
      <div class="chips" style="margin-top:10px;flex-wrap:wrap">${!V.subjects.includes(s.id) ? '' : [...new Set(items(s.id).map(i => i.topic).filter(t => V.topics[t]))].map(t => `<a class="btn s g" href="${esc(V.search(V.topics[t]))}" target="_blank" rel="noopener">${esc(t)}</a>`).join('')}</div></section>` : ''}
    ${res.length ? `<section class="sec"><h2>Letzte Ergebnisse</h2><div class="list">${res.map(r => `<div class="li"><div><div class="t">${esc(r.mode)} · ${r.date ? deDate(r.date) : ''}</div><div class="meta">${String(r.score).replace('.', ',')} von ${r.total} Punkten</div></div><b>${r.pct} %</b></div>`).join('')}</div></section>` : ''}
    <section class="sec"><div class="row" style="justify-content:space-between"><h2>Inhalte (${st.total})</h2><button class="btn s" id="addi">Eigene Karte</button></div>
      <details id="idet" ${fOpen ? 'open' : ''}><summary>Alle Karten, Fragen und Aufgaben ansehen</summary>
      <div class="chips" id="flt" style="margin:8px 0">${[['all', 'Alle'], ['card', 'Karten'], ['mc', 'Quiz'], ['task', 'Aufgaben'], ['weak', 'Schwach'], ['ki', 'Von KI']].map(([k, l]) => `<button aria-pressed="${fFilter === k}" data-f="${k}">${l}</button>`).join('')}</div>
      <input id="fs" type="search" placeholder="Suchen …" value="${esc(fSearch)}" aria-label="Inhalte durchsuchen">
      <div class="list" id="ilist" style="margin-top:10px"></div></details></section>`;
  const drawList = () => {
    let a = items(s.id);
    if (fFilter === 'weak') a = a.filter(i => { const p = P(i.id); return p && (p.r === 0 || p.lapses >= 2); });
    else if (fFilter === 'ki') a = a.filter(i => i.source === 'ki');
    else if (fFilter !== 'all') a = a.filter(i => i.type === fFilter);
    const q = fSearch.toLowerCase(); if (q) a = a.filter(i => (i.q + ' ' + (i.a || '') + ' ' + (i.topic || '')).toLowerCase().includes(q));
    const kind = { card: 'Karte', mc: 'Quiz', task: 'Aufgabe' };
    $('#ilist').innerHTML = a.slice(0, 200).map(i => { const p = P(i.id); return `<div class="li"><div><div class="t pre">${esc(i.q.length > 160 ? i.q.slice(0, 160) + ' …' : i.q)}</div><div class="meta"><span class="tag">${kind[i.type]}</span>${i.topic ? `<span class="tag">${esc(i.topic)}</span>` : ''}${i.source === 'ki' ? '<span class="tag ki">KI</span>' : i.source === 'user' ? '<span class="tag">eigene</span>' : ''}${p ? (mastered(p) ? ' sitzt' : ' in Arbeit') : ' neu'}</div></div>
      <div class="row" style="flex:none;gap:6px"><button class="btn s g" data-e="${esc(i.id)}" aria-label="Bearbeiten">Ändern</button><button class="btn s g" data-x="${esc(i.id)}" aria-label="Entfernen">×</button></div></div>`; }).join('') + (a.length > 200 ? `<p class="meta">… und ${a.length - 200} weitere. Nutze die Suche.</p>` : '') || '<p class="muted">Keine Einträge.</p>';
  };
  drawList();
  $('#edit').onclick = () => editSubject(s.id);
  $('#addi').onclick = () => editItem(s.id);
  $('#up').onclick = () => { upSubject = s.id; };
  $('#fs').oninput = e => { fSearch = e.target.value; drawList(); };
  $('#idet').ontoggle = e => { fOpen = e.target.open; };
  view.onclick = async e => {
    const m = e.target.closest('[data-m]')?.dataset.m;
    if (m === 'cards') startCards(s.id);
    if (m === 'quiz') startQuiz(s.id);
    if (m === 'practice') startPractice(s.id);
    if (m === 'exam') startExam(s.id);
    if (m === 'tutor') { tutorSid = s.id; location.hash = 'tutor'; }
    if (m === 'gen') generate(s.id);
    const f = e.target.closest('[data-f]'); if (f) { fFilter = f.dataset.f; document.querySelectorAll('#flt button').forEach(b => b.setAttribute('aria-pressed', b === f)); drawList(); }
    const mat = e.target.closest('[data-mat]'); if (mat) openMaterial(mat.dataset.mat);
    const ed = e.target.closest('[data-e]'); if (ed) { const it = items(s.id).find(i => i.id === ed.dataset.e); if (it) editItem(s.id, it); }
    const x = e.target.closest('[data-x]');
    if (x) {
      const it = items(s.id).find(i => i.id === x.dataset.x); if (!it) return;
      if (!(await ask('Diesen Inhalt entfernen?', 'Entfernen'))) return;
      if (it.source === 'base') hideBase(it.id); else del('items', it.id);
      drawList();
    }
  };
}

let upSubject = null;
function vUpload() {
  view.onclick = null;
  const ss = subjects();
  const cur = upSubject && subj(upSubject) ? upSubject : (focusSubject() || ss[0])?.id;
  view.innerHTML = `<h1 style="margin-top:8px">Hochladen</h1>
    <p>Skripte, Vorlesungsfolien, Übungsblätter, Altklausuren oder Fotos deiner Mitschrift. Die App liest den Text heraus, speichert ihn beim Fach, und Claude macht daraus Lernstoff.</p>
    <label for="usub">Fach</label>
    <div class="row" style="flex-wrap:nowrap"><select id="usub" style="flex:1">${ss.map(s => `<option value="${esc(s.id)}" ${s.id === cur ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select><button class="btn g" id="unew" style="flex:none">Neues Fach</button></div>
    <div class="drop" id="drop" style="margin-top:16px" tabindex="0" role="button" aria-label="Dateien auswählen">
      <div style="font-family:var(--h);font-weight:800;font-size:26px">Dateien auswählen</div>
      <div class="muted">PDF, Word, PowerPoint, Text oder Fotos · auch mehrere auf einmal</div>
      <input type="file" id="ufile" multiple accept=".pdf,.docx,.pptx,.txt,.md,.csv,image/*,application/pdf" hidden>
    </div>
    <div class="list" id="uq" style="margin-top:12px"></div>
    <div id="uafter" hidden class="card f" style="margin-top:14px"><h3>Fertig hochgeladen</h3><p>Soll Claude jetzt Karteikarten, Quizfragen und Aufgaben daraus machen?</p><button class="btn p" id="ugen">Lernstoff erzeugen</button></div>
    <details class="sec"><summary>Text direkt einfügen</summary>
      <label for="ut">Titel</label><input id="ut" placeholder="z. B. Vorlesung 7 – Rückstellungen">
      <label for="ux">Text</label><textarea id="ux" style="min-height:180px" placeholder="Text aus Skript, Mitschrift oder Aufgabenblatt einfügen"></textarea>
      <button class="btn p" id="usave" style="margin-top:10px">Speichern</button></details>
    <p class="meta sec">Tipp: Altklausuren hochladen und dann „Lernstoff erzeugen“ wählen. So übst du genau den Stil deiner Prüfer.</p>`;
  const sel = $('#usub'); sel.onchange = () => { upSubject = sel.value; };
  const fi = $('#ufile'), drop = $('#drop'); let lastIds = [];
  drop.onclick = () => fi.click();
  drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); handle([...e.dataTransfer.files]); };
  fi.onchange = () => { handle([...fi.files]); fi.value = ''; };
  $('#unew').onclick = async () => { const id = await editSubject(); if (id) { upSubject = id; location.hash = 'hochladen'; render(); } };
  $('#ugen').onclick = () => generate(sel.value, lastIds);
  $('#usave').onclick = () => {
    const t = $('#ut').value.trim() || 'Notiz ' + deDate(today()); const x = $('#ux').value.trim();
    if (!x) { toast('Bitte Text einfügen.'); return; }
    lastIds = saveMaterial(sel.value, t, x, { kind: 'text' }).map(m => m.id);
    $('#ut').value = ''; $('#ux').value = ''; $('#uafter').hidden = false; toast('Gespeichert');
  };
  async function handle(files) {
    const sid = sel.value; lastIds = [];
    let assets = null; try { assets = self.claude?.use ? await claude.use('assets') : null; } catch (e) { }
    for (const f of files) {
      $('#uq').insertAdjacentHTML('beforeend', `<div class="li"><div><div class="t">${esc(f.name)}</div><div class="meta" data-st>wird gelesen …</div></div></div>`);
      const st = $('#uq').lastElementChild.querySelector('[data-st]'); const set = m => { st.textContent = m; };
      try {
        const { text, note } = await extract(f, set);
        if (!text || text.trim().length < 20) throw new Error('Kein Text gefunden');
        let extra = { kind: f.type || 'datei' };
        const ok = /^(application\/pdf|image\/(png|jpeg|gif|webp)|text\/)/.test(f.type);
        if (assets && ok && f.size < 32 * 1024 * 1024) { try { set('speichert Original …'); const r = await assets.upload(f); extra.assetId = r.id; extra.url = r.url; } catch (e) { } }
        const ms = saveMaterial(sid, f.name.replace(/\.[^.]+$/, ''), text, extra);
        lastIds.push(...ms.map(m => m.id));
        set(`fertig · ${num(text.length)} Zeichen${note ? ' · ' + note : ''}`);
      } catch (e) { set('Fehler: ' + (e.message || e)); }
    }
    if (lastIds.length) $('#uafter').hidden = false;
  }
}

let tutorSid = null; const chats = {};
function vTutor() {
  view.onclick = null;
  const ss = subjects(); if (!tutorSid || !subj(tutorSid)) tutorSid = (focusSubject() || ss[0])?.id;
  const s = subj(tutorSid); if (!s) { view.innerHTML = '<p>Lege zuerst ein Fach an.</p>'; return; }
  const ch = chats[s.id] ||= (() => { try { return JSON.parse(localStorage.getItem('bwi-chat-' + s.id) || '[]'); } catch (e) { return []; } })();
  const quick = ['Frag mich ab', 'Erklär mir das wichtigste Thema einfach', 'Gib mir eine typische Klausuraufgabe', 'Erstelle mir einen Lernplan bis zur Klausur', 'Was sind typische Fehler in der Klausur?'];
  view.innerHTML = `<h1 style="margin-top:8px">Tutor</h1>
    <div class="chips" id="tsub">${ss.map(x => `<button aria-pressed="${x.id === s.id}" data-s="${esc(x.id)}">${esc(x.short)}</button>`).join('')}</div>
    <p class="muted" style="margin-top:8px">Claude kennt deine Unterlagen und deinen Lernstand in ${esc(s.name)}.</p>
    <div class="chat" id="chat"></div>
    <div class="chips" id="quick" style="margin-bottom:8px">${quick.map(q => `<button data-q="${esc(q)}">${esc(q)}</button>`).join('')}</div>
    <form id="tform" class="row" style="flex-wrap:nowrap;align-items:flex-end"><textarea id="tin" style="min-height:52px;height:52px;flex:1" placeholder="Frag etwas …" aria-label="Nachricht"></textarea><button class="btn p" id="tsend" style="flex:none">Senden</button></form>
    ${ch.length ? '<button class="btn s g" id="tclr" style="margin-top:10px">Neuer Chat</button>' : ''}`;
  const chat = $('#chat');
  const drawChat = () => {
    chat.innerHTML = ch.map((m, i) => `<div class="msg ${m.role === 'user' ? 'u' : 'a'}">${m.role === 'user' ? esc(m.content) : md(m.content)}${m.role === 'assistant' && m.content.length > 80 ? `<div style="margin-top:6px"><button class="btn s g" data-cards="${i}">Karten daraus machen</button></div>` : ''}</div>`).join('') || `<div class="msg a">Hi! Ich bin dein Tutor für ${esc(s.name)}. Frag mich alles, lass dich abfragen oder lass dir einen Lernplan machen.</div>`;
  };
  drawChat();
  const persist = () => { try { localStorage.setItem('bwi-chat-' + s.id, JSON.stringify(ch.slice(-40))); } catch (e) { } };
  let busy = false;
  async function send(text) {
    text = text.trim(); if (!text || busy) return; busy = true; $('#tsend').disabled = true;
    ch.push({ role: 'user', content: text }); drawChat();
    chat.insertAdjacentHTML('beforeend', '<div class="msg a" id="live">…</div>'); const live = $('#live');
    live.scrollIntoView({ block: 'end', behavior: 'smooth' });
    try {
      const sm = await need();
      const msgs = ch.slice(-16).map(m => ({ role: m.role, content: m.content }));
      while (msgs.length && msgs[0].role !== 'user') msgs.shift();
      msgs[0] = { role: 'user', content: (await tutorPrompt(s, text + ' ' + msgs[0].content)) + '\n---\n' + msgs[0].content };
      const r = await sm(msgs, { cache: false, onText: ({ text: t }) => { live.innerHTML = md(t); } });
      ch.push({ role: 'assistant', content: r.text }); persist();
    } catch (e) { aiErr(e); ch.pop(); }
    busy = false; drawChat(); $('#tsend').disabled = false; chat.lastElementChild?.scrollIntoView({ block: 'end' });
  }
  $('#tform').onsubmit = e => { e.preventDefault(); const v = $('#tin').value; $('#tin').value = ''; send(v); };
  $('#tin').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer:fine)').matches) { e.preventDefault(); $('#tform').requestSubmit(); } };
  view.onclick = async e => {
    const b = e.target.closest('[data-s]'); if (b) { tutorSid = b.dataset.s; vTutor(); return; }
    const q = e.target.closest('[data-q]'); if (q) { send(q.dataset.q); return; }
    if (e.target.closest('#tclr')) { ch.length = 0; persist(); vTutor(); return; }
    const c = e.target.closest('[data-cards]');
    if (c) {
      c.disabled = true; c.textContent = 'Erstelle Karten …';
      try {
        const sm = await need();
        const raw = await sm.json(`Mache aus dieser Tutor-Erklärung 3 bis 6 präzise Karteikarten für das Fach ${s.name}.\n${GEN_FORMAT}\nGib nur "cards" zurück.\n\n<<<\n${ch[Number(c.dataset.cards)].content}\n>>>`, { modelTier: 'quick' });
        const its = cleanItems(raw, s.id, 'ki').filter(x => x.type === 'card');
        its.forEach(it => put('items', nid('k'), it)); c.textContent = `${its.length} Karten gespeichert`;
      } catch (err) { aiErr(err); c.disabled = false; c.textContent = 'Karten daraus machen'; }
    }
  };
}

/* ================= Start ================= */
loadLocal();
render();
bmReady.then(() => { if (!$('#sess').classList.contains('on') && /fach-/.test(location.hash)) render(); });
connect();
// KI-Verfügbarkeit früh anfragen (zeigt keine Abfrage, die kommt erst beim ersten Aufruf)
ai();
}
