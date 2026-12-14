/* RADIX Frequenzsteuerung – Oberfläche, Verbindung, Ablauf
 * Idee, Konzept & Architektur Markus Rufer · Technische Umsetzung. Claude by Anthropic
 */
'use strict';
const VERSION = '0.9.52';
// 0.8.8: Fensterleiste oben hellgrau wie Kontrollblatt und Frequenz-Finder (statt Blau aus dem Manifest).
// Ein <meta name="theme-color"> geht in Chrome/Edge dem Manifest vor.
(() => { try {
  let m = document.querySelector('meta[name="theme-color"]');
  if (!m) { m = document.createElement('meta'); m.name = 'theme-color'; document.head.appendChild(m); }
  m.content = '#dee2f0';
} catch (e) { /* egal */ } })();
const $ = (s, el = document) => el.querySelector(s);
const K = window.Kern;
const SPEICHER = 'radix-generatoren-v2';   // { zuordnung: [Nummer je Anschluss], gen: { Nummer: Einstellungen } }
const STD_PRESET = 'Healing (R) - JW';
const SCHUMANN_PRESET = 'Healing (R) - JW';   // 0.9.30 (Markus 18.11.2026): Schumann immer Healing, nie das Preset der Nachbarn (z. B. Killing)

// ------------------------------------------------------------------ Hilfen
/** 0.8.7: Programm-Zähler ohne Zeitmarken – gleich wie «5 Programme» in der Zusammenfassung. */
const progNr = (items, pi) => { let n = 0; for (let i = 0; i <= pi && i < items.length; i++) if (items[i].r.art !== 'zeit') n++; return n; };
const progAnz = (items) => items.filter(it => it.r.art !== 'zeit').length;
const fmtZeit = (sek) => {
  sek = Math.max(0, Math.round(sek));
  const h = Math.floor(sek / 3600), m = Math.floor(sek % 3600 / 60), s = sek % 60;
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min ${String(s).padStart(2, '0')} s`;
};
const fmtHz = (hz) => hz == null ? '–' : (hz >= 1000 ? `${(+hz.toFixed(3)).toLocaleString('de-CH')} Hz` : `${+hz.toFixed(4)} Hz`);
const jetzt = () => new Date().toLocaleTimeString('de-CH');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function lade(key, std) { try { return JSON.parse(localStorage.getItem(key)) ?? std; } catch (e) { return std; } }
function speichere(key, wert) { try { localStorage.setItem(key, JSON.stringify(wert)); } catch (e) { /* voll oder gesperrt */ } }
function setzeQuelle(sel, text, art = '') { const s = $(sel); s.textContent = text; s.title = text; s.className = 'stand ' + art; }
/** 0.8.4: Quellen sind klickbare Zweizeiler – nur die Beschriftung oben rechts wechselt, Titel und Stand bleiben. */
const setzeAktion = (knopf, text) => { $('.aktion', knopf).textContent = text; };

// ------------------------------------------------------------------ Gemerkte Ordner und Dateien (Handles in IndexedDB)
const db = {
  async offen() {
    return new Promise((ok, nein) => {
      const r = indexedDB.open('generator-steuerung', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => ok(r.result); r.onerror = () => nein(r.error);
    });
  },
  async get(k) { const d = await this.offen(); return new Promise(ok => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); }); },
  async set(k, v) { try { const d = await this.offen(); return await new Promise(ok => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = ok; t.onerror = ok; }); } catch (e) { /* nicht speicherbar: beim nächsten Start neu wählen */ } },
};

/** 0.8.6: Minuten seit Mitternacht, für den Vergleich mit Zeitmarken. */
const minutenJetzt = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const daten = { katalog: new Map(), presets: [], wellen: new Map(), geladen: false, finder: null, kontrolle: null };
const alleKarten = (fn) => { for (const g of generatoren) fn(g); };

// ------------------------------------------------------------------ Spooky2-Ordner
async function* dateienIn(ordner, pfad = '') {
  for await (const [name, h] of ordner.entries()) {
    if (h.kind === 'directory') yield* dateienIn(h, pfad ? `${pfad}\\${name}` : name);
    else yield { pfad: pfad ? `${pfad}\\${name}` : name, handle: h };
  }
}

async function ladeSpooky2(wurzel) {
  let presetOrdner = null, wellenOrdner = null;
  for await (const [name, h] of wurzel.entries()) {
    if (h.kind !== 'directory') continue;
    if (name.toLowerCase() === 'preset collections') presetOrdner = h;
    if (name.toLowerCase() === 'waveforms') wellenOrdner = h;
  }
  if (!presetOrdner || !wellenOrdner) throw new Error('Im gewählten Ordner fehlen «Preset Collections» oder «Waveforms». Bitte C:\\Spooky2 wählen.');
  const dec = new TextDecoder('windows-1252');
  const dateien = [];
  let n = 0;
  for await (const d of dateienIn(presetOrdner)) {
    if (!/\.txt$/i.test(d.pfad)) continue;
    dateien.push({ pfad: d.pfad, text: dec.decode(await (await d.handle.getFile()).arrayBuffer()) });
    if (++n % 200 === 0) setzeQuelle('#ordner-status', `Lese Presets … ${n}`);
  }
  const wellen = new Map();
  for await (const d of dateienIn(wellenOrdner)) {
    if (!/\.csv$/i.test(d.pfad)) continue;
    const werte = K.leseWellenCsv(dec.decode(await (await d.handle.getFile()).arrayBuffer()));
    if (werte.length === 1024) wellen.set(d.pfad.split('\\').pop().replace(/\.csv$/i, ''), werte);
  }
  daten.katalog = K.baueKatalog(dateien);
  const liste = [];
  for (const d of dateien) {
    const ordner = d.pfad.split('\\').slice(0, -1).join(' › ');
    for (const p of K.lesePresets(d.text)) if (p.PresetName && /\(r\)|\\remote\\|shells\\remote/i.test(p.PresetName + '\\' + d.pfad + '\\')) liste.push({ name: p.PresetName, ordner, preset: p });
  }
  liste.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  daten.presets = liste;
  daten.wellen = wellen;
  daten.geladen = true;
  const dl = $('#preset-liste');
  dl.innerHTML = '';
  const gesehen = new Set();
  for (const p of liste) {
    if (gesehen.has(p.name)) continue;
    gesehen.add(p.name);
    const o = document.createElement('option'); o.value = p.name; o.label = p.ordner; dl.appendChild(o);
  }
  setzeQuelle('#ordner-status', `${gesehen.size} Remote-Presets, ${wellen.size} Wellenformen`, 'ok');
  alleKarten(g => { g.pruefe(); g.aktualisiereKunde(); });
}

async function waehleOrdner() {
  try {
    const h = await window.showDirectoryPicker({ id: 'spooky2', mode: 'read' });
    await db.set('spooky2', h);
    await ladeSpooky2(h);
  } catch (e) { if (e.name !== 'AbortError') setzeQuelle('#ordner-status', e.message || String(e), 'fehler'); }
}

async function ordnerBeimStart() {
  const h = await db.get('spooky2').catch(() => null);
  if (!h) return;
  const fehler = (e) => setzeQuelle('#ordner-status', e.message || String(e), 'fehler');
  if (await h.queryPermission({ mode: 'read' }) === 'granted') { await ladeSpooky2(h).catch(fehler); return; }
  const b = $('#btn-ordner');
  setzeAktion(b, 'Zugriff erlauben');
  setzeQuelle('#ordner-status', 'C:\\Spooky2 gemerkt – Zugriff bestätigen', 'fehler');
  b.onclick = async () => {
    if (await h.requestPermission({ mode: 'read' }) === 'granted') { setzeAktion(b, 'Ordner wählen'); b.onclick = waehleOrdner; await ladeSpooky2(h).catch(fehler); }
  };
}

// ------------------------------------------------------------------ Frequenz-Finder und Kontrollblatt (Dateien, nur lesen)
const quellen = {
  finder: {
    titel: 'Frequenz-Finder', status: '#finder-status', knopf: '#btn-finder', alleMs: 60000,
    typen: [{ description: 'Frequenz-Finder (HTML)', accept: { 'text/html': ['.html', '.htm'] } }],
    verarbeite(text, datei) {
      const k = K.finderKatalog(text);
      daten.finder = k;
      setzeQuelle(this.status, `${k.version || 'Finder'} · ${k.programme.size} Programme · ${datei.name}`, 'ok');
      alleKarten(g => { g.pruefe(); g.aktualisiereKunde(); });
    },
  },
  kontrolle: {
    titel: 'Kontrollblatt', status: '#kontrolle-status', knopf: '#btn-kontrolle', alleMs: 1000,
    typen: [{ description: 'Kontrollblatt-Sicherung (JSON)', accept: { 'application/json': ['.json'] } }],
    verarbeite(text, datei) {
      const k = K.leseKontrolle(text);
      const vorher = daten.kontrolle;
      daten.kontrolle = { ...k, zeit: datei.lastModified, name: datei.name };
      const stand = `${fmtTag(datei.lastModified)} ${nurUhr(datei.lastModified)}`;   // 0.9.43
      setzeQuelle(this.status, `Stand ${stand} · ${Object.keys(k.blaetter).length} Blätter · ${datei.name}`, 'ok');
      alleKarten(g => { g.aktualisiereKunde(); if ((g.fixH || '') !== (() => { try { return g.fixHtml(); } catch (e) { return ''; } })()) g.pruefe(); });   // 0.9.26
      // Blatt im Kontrollblatt angeklickt -> zur Karte dieses Generators springen (nicht beim ersten Lesen)
      if (vorher && k.aktiv != null && (k.aktiv !== vorher.aktiv || k.aktivZeit !== vorher.aktivZeit)) springeZu(k.aktiv);
    },
  },
  auftrag: {                                                        // 0.9.9: Handy-Aufträge von Claude (RADIX liest nur)
    titel: 'Handy-Aufträge', status: '#auftrag-status', knopf: '#btn-auftrag', alleMs: 5000,
    typen: [{ description: 'Handy-Aufträge (RADIX_Auftraege.json)', accept: { 'application/json': ['.json'] } }],
    verarbeite(text, datei) {
      auftrag.liste = text.trim() ? K.leseAuftraege(text) : [];
      auftrag.datei = datei.name;
      auftragStand();
      auftraegeAbarbeiten();
    },
  },
};

async function ladeQuelle(name, nurWennNeu = false) {
  const q = quellen[name];
  if (!q.handle) return;
  const f = await q.handle.getFile();
  if (nurWennNeu && q.zuletzt === f.lastModified && q.groesse === f.size) return;
  const text = await f.text();
  try { q.verarbeite(text, f); q.zuletzt = f.lastModified; q.groesse = f.size; }
  catch (e) {
    // Datei wird evtl. gerade geschrieben: alten Stand behalten, nur melden
    if (!nurWennNeu) setzeQuelle(q.status, `${f.name}: ${e.message}`, 'fehler');
  }
}

async function waehleDatei(name) {
  const q = quellen[name];
  try {
    const [h] = await window.showOpenFilePicker({ id: name, types: q.typen, multiple: false });
    q.handle = h; q.zuletzt = null;
    await db.set(name, h);
    await ladeQuelle(name);
  } catch (e) { if (e.name !== 'AbortError') setzeQuelle(q.status, e.message || String(e), 'fehler'); }
}

async function quelleBeimStart(name) {
  const q = quellen[name];
  $(q.knopf).onclick = () => waehleDatei(name);
  const h = await db.get(name).catch(() => null);
  if (!h) return;
  q.handle = h;
  if (await h.queryPermission({ mode: 'read' }) === 'granted') { await ladeQuelle(name).catch(e => setzeQuelle(q.status, e.message, 'fehler')); }
  else {
    const b = $(q.knopf);
    setzeAktion(b, 'Zugriff erlauben');
    setzeQuelle(q.status, `${h.name} gemerkt – Zugriff bestätigen`, 'fehler');
    b.onclick = async () => {
      if (await h.requestPermission({ mode: 'read' }) === 'granted') { setzeAktion(b, 'Datei wählen'); b.onclick = () => waehleDatei(name); await ladeQuelle(name).catch(e => setzeQuelle(q.status, e.message, 'fehler')); }
    };
  }
}

/** Änderungen der Dateien laufend übernehmen (das Kontrollblatt speichert automatisch). */
function beobachteQuellen() {
  for (const [name, q] of Object.entries(quellen)) {
    setInterval(async () => {
      try { if (q.handle && await q.handle.queryPermission({ mode: 'read' }) === 'granted') await ladeQuelle(name, true); } catch (e) { /* Datei kurz nicht lesbar */ }
    }, q.alleMs);
  }
}

// ------------------------------------------------------------------ Laufbuch (0.7.9): Endlosschleife -> Kontrollblatt
// Markus 01.11.2026: «kunden auf endlosschleife … täglich die gleichen programme getimert mit uhrzeit … radix soll die programme
// die ablaufen automatisch in den entsprechenden tag bei der kontrollapp eintragen» · «beim start».
// Bei Durchläufe 0 (endlos) kommt jeder Programmstart (pr/pp/pa/sm) in eine eigene Datei RADIX_Laufbuch.json – nur RADIX schreibt
// dort. Die Kontrollapp liest sie und trägt die Starts in die Tageszeile ein. RADIX schreibt NICHT in die Sicherungsdatei des
// Kontrollblatts (die speichert die Kontrollapp selbst nach jedem Eintrag – zwei Schreiber würden sich überschreiben).
// Noch nicht geschriebene Einträge warten im Browser (localStorage), bis die Datei gewählt bzw. freigegeben ist.
const LAUFBUCH_OFFEN = 'radix-laufbuch-offen';
const laufbuch = { handle: null, offen: lade(LAUFBUCH_OFFEN, []), uhr: null, schreibt: false, nochmal: false, frei: false, zuletzt: '',
  aktiv: null, aktivZeit: null };                                   // 0.9.23: in RADIX angeklickter Generator -> Kontrollapp springt zum Blatt
/** 0.9.23 (Markus 12.11.2026: «wenn ich im kontrollfinder auf die kundenkachel klicke springt die radix zur gleichen kunden nummer.
 *  das sollte umgekehrt auch so sein»): Klick auf einen Knopf der Leiste -> "aktiv"/"aktivZeit" sofort ins Laufbuch; die Kontrollapp
 *  (ab R418) liest das und öffnet dieses Blatt. Nur echte Klicks – Sprünge, die von der Kontrollapp oder von Handy-Aufträgen kommen,
 *  melden nichts zurück (kein Pingpong). */
function laufbuchAktiv(nr) {
  const n = Number(nr);
  if (!Number.isFinite(n) || n < 1) return;
  laufbuch.aktiv = n; laufbuch.aktivZeit = Date.now();
  laufbuchSchreiben();
}

function laufbuchElemente() {
  if (laufbuch.knopf) return;
  laufbuch.knopf = $('#btn-laufbuch');                                   // 0.8.4: vierter Zweizeiler in index.html
  laufbuch.knopf.onclick = laufbuchWaehlen;
}
function laufbuchStand() {
  laufbuchElemente();
  const n = laufbuch.offen.length;
  if (!laufbuch.handle) setzeQuelle('#laufbuch-status', n ? `${n} Start${n === 1 ? '' : 's'} warten – Laufbuch wählen` : 'nicht gewählt (nur für Endlosschleife)', n ? 'fehler' : '');
  else if (!laufbuch.frei) setzeQuelle('#laufbuch-status', `${laufbuch.handle.name} gemerkt – Zugriff bestätigen${n ? ` (${n} warten)` : ''}`, 'fehler');
  else setzeQuelle('#laufbuch-status', `${laufbuch.handle.name}${laufbuch.zuletzt ? ` · zuletzt ${laufbuch.zuletzt}` : ''}${n ? ` · ${n} warten` : ''}`, 'ok');
}
async function laufbuchWaehlen() {
  try {
    const h = await window.showSaveFilePicker({ id: 'laufbuch', suggestedName: 'RADIX_Laufbuch.json', types: [{ description: 'RADIX-Laufbuch (JSON)', accept: { 'application/json': ['.json'] } }] });
    laufbuch.handle = h; laufbuch.frei = true;
    await db.set('laufbuch', h);
    setzeAktion(laufbuch.knopf, 'Datei wählen'); laufbuch.knopf.onclick = laufbuchWaehlen;
    await laufbuchSchreiben();
  } catch (e) { if (e.name !== 'AbortError') setzeQuelle('#laufbuch-status', e.message || String(e), 'fehler'); }
  alleKarten(g => g.pruefe());
}
async function laufbuchBeimStart() {
  laufbuchElemente();
  const h = await db.get('laufbuch').catch(() => null);
  if (h) {
    laufbuch.handle = h;
    laufbuch.frei = await h.queryPermission({ mode: 'readwrite' }).catch(() => 'denied') === 'granted';
    if (!laufbuch.frei) {
      setzeAktion(laufbuch.knopf, 'Zugriff erlauben');
      laufbuch.knopf.onclick = async () => {
        if (await h.requestPermission({ mode: 'readwrite' }) === 'granted') {
          laufbuch.frei = true; setzeAktion(laufbuch.knopf, 'Datei wählen'); laufbuch.knopf.onclick = laufbuchWaehlen;
          await laufbuchSchreiben(); await laufbuchLesen();
        }
      };
    } else { if (laufbuch.offen.length) laufbuchBald(); await laufbuchLesen(); }
  }
  laufbuchStand();
}
/** 0.9.46: Einträge aus der Datei lesen (nur fürs Anzeigen «heute gelaufen»). */
async function laufbuchLesen() {
  try { const t = await (await laufbuch.handle.getFile()).text(); const j = t.trim() ? JSON.parse(t) : {}; if (Array.isArray(j.eintraege)) laufbuch.alle = j.eintraege; } catch (e) { /* egal */ }
  try { alleKarten(g => g.pruefe()); } catch (e) { /* Karten noch nicht da */ }
}
/** Programmstart notieren (wartet im Browser, bis er in der Datei steht). */
function laufbuchNotiere(e) {
  laufbuch.offen.push(e);
  speichere(LAUFBUCH_OFFEN, laufbuch.offen);
  laufbuchBald();
  laufbuchStand();
}
function laufbuchBald() { clearTimeout(laufbuch.uhr); laufbuch.uhr = setTimeout(laufbuchSchreiben, 1500); }
async function laufbuchSchreiben() {
  clearTimeout(laufbuch.uhr); laufbuch.uhr = null;
  if (!laufbuch.handle || !laufbuch.frei) { laufbuchStand(); return; }
  if (laufbuch.schreibt) { laufbuch.nochmal = true; return; }
  laufbuch.schreibt = true;
  const mit = laufbuch.offen.slice();
  try {
    let alt = [];
    let altQ = [];
    try { const f = await laufbuch.handle.getFile(); const t = await f.text(); if (t.trim()) { const j = JSON.parse(t); if (Array.isArray(j.eintraege)) alt = j.eintraege; if (Array.isArray(j.auftraege)) altQ = j.auftraege; } } catch (e) { /* neu oder unlesbar: neu anlegen */ }
    const eintraege = K.laufbuchMischen(alt, mit, Date.now());
    const auftraege = K.quittungenMischen(altQ, auftrag.quittungen, Date.now());   // 0.9.9: Quittungen der Handy-Aufträge
    const vorschau = vorschauAlle();                                                // 0.9.16
    const w = await laufbuch.handle.createWritable();
    await w.write(JSON.stringify({ radix: VERSION, stand: new Date().toISOString(), hinweis: 'Schreibt nur RADIX (jeder Programmstart, ab 0.9.19 auch normale Listen). Die Kontrollapp liest diese Datei.', eintraege, auftraege, vorschau, vorschauStand: Date.now(), plan: (() => { try { return planAlle(); } catch (e) { return {}; } })(), ...(laufbuch.aktiv ? { aktiv: laufbuch.aktiv, aktivZeit: laufbuch.aktivZeit } : {}) }, null, 1));
    laufbuch.vorschau = vorschau; laufbuch.vorschauT = Date.now();
    laufbuch.alle = eintraege;                                     // 0.9.46: fürs «heute gelaufen» in der Karte
    await w.close();
    const ids = new Set(mit.map(e => e.id));
    laufbuch.offen = laufbuch.offen.filter(e => !ids.has(e.id));
    speichere(LAUFBUCH_OFFEN, laufbuch.offen);
    laufbuch.zuletzt = new Date().toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
  } catch (e) {
    if (e && e.name === 'NotAllowedError') { laufbuch.frei = false; laufbuchBeimStart(); }
    else setzeQuelle('#laufbuch-status', `Laufbuch: ${e.message || e} – versuche wieder`, 'fehler');
    clearTimeout(laufbuch.uhr); laufbuch.uhr = setTimeout(laufbuchSchreiben, 15000);
  } finally {
    laufbuch.schreibt = false;
    laufbuchStand();
    if (laufbuch.nochmal) { laufbuch.nochmal = false; laufbuchBald(); }
  }
}

// ------------------------------------------------------------------ Handy-Aufträge (0.9.9)
// Markus 07.11.2026: «Ich bin hier in der pampa am handy. Ich sage dir: opus mach für johanna ein mens Programm. Du greifst auf meine
// programme und machst das und es läuft.» · «ich kann dann trotzdem, genau wie jetzt, alles selber machen wenn ich will?» – ja.
// Claude (Desktop-App auf dem Spooky-PC) schreibt RADIX_Auftraege.json, nur Claude schreibt dort. RADIX liest sie alle 5 s und führt
// jeden Auftrag genau einmal aus. Regeln: anhängen überschreibt nie etwas; ersetzen und stoppen nur, wenn Markus es so sagt.
// Quittung: Feld «auftraege» im Laufbuch (RADIX schreibt, Claude liest). Programmzeilen tragen «[Handy]»: ihr Start kommt ins Laufbuch
// und damit von selbst in die Tageszeile der Kontrollapp – mit jedem Loop-Durchgang, wie bei der Endlosschleife.
const HANDY_MAX_DURCHLAEUFE = 14;                                    // 0.9.11: so oft wird ein Vorbereitetes höchstens ausgeschrieben
const AUFTRAG_ERLEDIGT = 'radix-auftraege-erledigt', AUFTRAG_QUITTUNGEN = 'radix-auftraege-quittungen', AUFTRAG_MAX_ALTER = 3 * 3600e3;
/** 0.9.17: verpasste Zeitmarke nach Neustart/Neuladen nachholen, wenn sie höchstens so lange her ist. */
const NACHHOLEN_MAX = 6 * 3600e3;
const auftrag = { liste: [], datei: '', erledigt: lade(AUFTRAG_ERLEDIGT, {}), quittungen: lade(AUFTRAG_QUITTUNGEN, []), laeuft: false };

function auftragStand() {
  const q = quellen.auftrag;
  if (!q.handle) { setzeQuelle(q.status, 'nicht gewählt (für Aufträge vom Handy)', ''); return; }
  if (q.zuletzt == null) return;                                    // noch nie gelesen (Zugriff bestätigen): Meldung von quelleBeimStart bleibt
  const offen = auftrag.liste.filter(a => !auftrag.erledigt[a.id]).length;
  const letzte = auftrag.quittungen[auftrag.quittungen.length - 1];
  const z = letzte ? uhrKurz(letzte.t) : '';   // 0.9.43: «00.28 Uhr»
  setzeQuelle(q.status, `${auftrag.datei || q.handle.name}${offen ? ` · ${offen} offen` : ''}${letzte ? ` · zuletzt ${z} Gen ${letzte.gen}: ${letzte.status}` : ''}`, offen ? '' : 'ok');
}
/** Quittung festhalten (gleiche Meldung nicht nochmals schreiben) und ins Laufbuch bringen. */
function auftragQuittung(a, status, text, extra = {}) {
  const alt = auftrag.quittungen.find(q => q.id === a.id);
  if (alt && alt.status === status && alt.text === text) return;
  const q = { id: a.id, t: Date.now(), gen: a.gen, kunde: a.kunde || '', status, text, ...extra };
  // 0.9.12: Programme fürs Feld «Programme» der Kontrollapp (ab R410) – nur wenn der Auftrag ausgeführt ist
  if (a.kontrolle && a.kontrolle.length && ['gestartet', 'angehaengt', 'laeuft', 'fertig'].includes(status)) q.programme = a.kontrolle;
  // 0.9.14: Plan fürs Kontrollblatt (ab R411: Fixprogramm-Kachel und Tageszeile) – ebenso nur, wenn ausgeführt
  if (a.plan && ['gestartet', 'angehaengt', 'laeuft', 'fertig'].includes(status)) { q.plan = a.plan; q.planTag = (alt && alt.planTag) || planTag(a.plan, Date.now()); }   // 0.9.15
  auftrag.quittungen = K.quittungenMischen(auftrag.quittungen, [q], Date.now());
  speichere(AUFTRAG_QUITTUNGEN, auftrag.quittungen);
  laufbuchBald();
  auftragStand();
}
/**
 * 0.9.15 (Markus 08.11.2026, «→ 4 RADIX» blau in der Nacht-Zeile: «das programm sitzt ja bereits»). Ein Handy-Plan trägt den Ablauf
 * in die Tageszeile ein (Kontrollapp R411) – hier läuft er schon. Diese Einträge zählen darum als schon gesehen: drückt Markus später
 * «→ RADIX» in derselben Zeile, kommt nur, was er von Hand dazu getippt hat. Starttag wie in der Kontrollapp: heute, wenn die erste
 * Zeitmarke noch kommt (60 Min Toleranz), sonst morgen.
 */
function planTag(plan, ms) {
  let erst = null;
  for (const z of (plan && plan.z) || []) { const m = K.zeitmarke(String(z).split('\t')[0]); if (m) { erst = m; break; } }
  const d = new Date(ms);
  if (erst) { const [h, mi] = erst.split(':').map(Number); if (h * 60 + mi < d.getHours() * 60 + d.getMinutes() - 60) d.setDate(d.getDate() + 1); }
  return K.datumText(d);
}
/** Quittung von vor 0.9.15 ohne planTag: Zeit aus der Auftrags-ID («2026-11-08-182232-…», UTC), sonst Quittungszeit. */
function planTagVon(q) {
  if (q.planTag) return q.planTag;
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(String(q.id || ''));
  return planTag(q.plan, m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : q.t);
}
/** st = Stand einer Tageszeile (uebernommen / uebernommenMorgen). nurMerken: Einträge sind schon gezählt (erster Blick). */
function planGesehen(st, nr, nurMerken = false) {
  if (!st || !st.gesehen) return;
  if (!st.planIds) st.planIds = {};
  const schon = new Set(Object.values(st.planIds));
  for (const q of auftrag.quittungen) {
    if (!q || !q.plan || q.plan.tag === false || +q.gen !== nr || st.planIds[q.id] || planTagVon(q) !== st.datum) continue;
    const sig = JSON.stringify(q.plan.z || []);
    st.planIds[q.id] = sig;
    if (nurMerken || schon.has(sig)) continue;                       // gleicher Plan nochmals (z. B. «ersetzen»): steht nur einmal in der Zeile
    schon.add(sig);
    for (const e of K.kontrolleEintraege((q.plan.z || []).join('\n'))) {
      if (e.code === 'loop') continue;
      const k = e.code === 'um' ? `um ${e.um}|` : `${e.code}|`;
      st.gesehen[k] = (st.gesehen[k] || 0) + 1;
    }
  }
}
function auftragErledigt(a) {
  auftrag.erledigt[a.id] = Date.now();
  const grenze = Date.now() - 7 * 864e5;
  for (const [id, t] of Object.entries(auftrag.erledigt)) if (t < grenze) delete auftrag.erledigt[id];
  speichere(AUFTRAG_ERLEDIGT, auftrag.erledigt);
}
/**
 * 0.9.25: Kachel in der Kontrollapp geleert bzw. heute ausgeschaltet -> ihre Zeilen von heute aus der Programmliste nehmen.
 * Schon Gelaufenes und das laufende Programm bleiben (lassen sich nicht ändern), alles danach geht weg.
 */
function fixAufraeumen() {
  if (!daten.kontrolle || !Array.isArray(daten.kontrolle.ablaeufe)) return;
  const jetzt = new Date(), heute = `${zwei(jetzt.getMonth() + 1)}${zwei(jetzt.getDate())}`;
  for (const g of generatoren) {
    const zeilen = g.einst.liste.split('\n');
    if (!zeilen.some(z => /\uDB40/.test(z))) continue;
    let ab = 0;                                                         // erste Zeile, die noch geändert werden darf
    const l = g.lauf, s = l && l.plan && l.plan.schritte[l.schritt];
    if (l && s && l.items[s.pi]) ab = l.items[s.pi].zeilenNr + 1;     // laufendes Programm bzw. Zeitmarke, an der er wartet, bleibt
    const weg = [], namen = new Set();
    zeilen.forEach((z, i) => {
      if (i < ab) return;
      const m = K.fixMarkeLesen(z);
      if (!m || m.gen !== zahl(g) || m.mmtt !== heute || K.fixAktiv(daten.kontrolle, m.gen, m.fix, jetzt)) return;
      weg.push(i); namen.add(m.fix);
    });
    if (!weg.length) continue;
    const codes = weg.map(i => zeilen[i]).filter(z => !K.zeitmarke(z) && !K.loopmarke(z)).map(z => K.sauber(z).split(/\s{2,}|\t/)[0]).join(', ');
    const text = zeilen.filter((z, i) => !weg.includes(i)).join('\n');
    const vorher = g.einst.liste;
    if (g.fixWegVersucht === vorher + '\u0000' + text) continue;        // schon versucht, ging nicht: nicht alle 5 s wieder melden
    $('.liste', g.karte).value = text;
    g.setzeListe(text);
    if (g.einst.liste === vorher) { g.fixWegVersucht = vorher + '\u0000' + text; continue; }   // ging nicht (Meldung steht auf der Karte)
    const w = `🗓 Fixkachel ${[...namen].join(', ')} in der Kontrollapp geleert bzw. heute aus – aus der Liste genommen: ${codes || 'Zeitmarke'}`;
    g.log(w); g.melde(w, 'ok');
  }
}
async function auftraegeAbarbeiten() {
  if (auftrag.laeuft) return;
  auftrag.laeuft = true;
  try {
    try { fixAufraeumen(); } catch (e) { /* nächster Durchgang */ }
    let fix = [];                                                   // 0.9.25: fällige Fixkacheln (Kontrollapp ab R425) wie Handy-Aufträge
    try { fix = daten.kontrolle ? K.fixFaellig(daten.kontrolle, new Date(), daten.finder) : []; } catch (e) { fix = []; }
    for (const a of [...auftrag.liste, ...fix]) {
      if (auftrag.erledigt[a.id]) continue;
      if (a.fehler) { auftragErledigt(a); auftragQuittung(a, 'fehler', `Auftrag ungültig: ${a.fehler}`); continue; }
      if (Date.now() - a.erstellt > AUFTRAG_MAX_ALTER) { auftragErledigt(a); auftragQuittung(a, 'verfallen', 'älter als 3 Stunden – nicht ausgeführt'); continue; }
      if (!daten.geladen || !daten.finder) { auftragQuittung(a, 'wartet', 'Spooky2-Ordner oder Frequenz-Finder noch nicht geladen'); continue; }
      const g = generatoren.find(x => zahl(x) === a.gen);
      if (!g) { auftragQuittung(a, 'wartet', `Generator ${a.gen} nicht verbunden`); continue; }
      auftragErledigt(a);                                         // vor dem Ausführen: nie zweimal
      let r;
      try { r = await g.handyAuftrag(a); }
      catch (e) { r = { status: 'fehler', text: e.message || String(e) }; }
      auftragQuittung(a, r.status, r.text, r.extra);
      if (r.status === 'gestartet' || r.status === 'angehaengt') setTimeout(() => auftragNachkontrolle(a, g), 30000);
    }
  } finally { auftrag.laeuft = false; auftragStand(); }
}
/** 30 s später: läuft es wirklich (Generator eingerichtet), oder hat er einen Fehler gemeldet? */
function auftragNachkontrolle(a, g) {
  const l = g.lauf;
  if (l) {
    let ende = null; try { ende = laufZeiten(l).listeEnde; } catch (e) { /* noch kein Schritt */ }
    const st = l.status === 'wartet' ? 'wartet auf Startzeit' : l.status === 'einrichten' ? 'wird eingerichtet' : l.status === 'pause' ? 'pausiert' : l.plan.schritte[l.schritt] && l.plan.schritte[l.schritt].marke ? 'wartet auf Zeitmarke' : 'läuft';
    let teil = null; try { teil = g.bisMarke(); } catch (e) { /* egal */ }            // 0.9.10: vor einer Zeitmarke eingefügt = fertig um diese Zeit
    auftragQuittung(a, 'laeuft', st, { ...(ende ? { ende } : {}), ...(teil ? { teilEnde: teil.endeMs, marke: teil.um, abbruch: teil.abbruch } : {}) });
  } else {
    const st = $('.status', g.karte).textContent.trim();
    if (/^Fertig/.test(st)) auftragQuittung(a, 'fertig', st);           // kurzer Auftrag: schon durch
    else if (/^Gestoppt/.test(st)) auftragQuittung(a, 'gestoppt', st);
    else auftragQuittung(a, 'fehler', `läuft nicht: ${st || 'gestoppt'}`);
  }
}

// ------------------------------------------------------------------ Serielle Verbindung
const BAUDRATEN = [57600, 115200, 38400, 19200, 9600];          // 57600 = Spooky2 XM (geprüft); übrige nur als Suche
const zeigeRoh = (t, max = 40) => String(t).slice(0, max).replace(/[\x00-\x1f\x7f-￿]/g, c => c === '\r' ? '\\r' : c === '\n' ? '\\n' : `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

/** Spooky2 GeneratorX Pro: Doppel-Chip CH342 (USB 1a86:55d2), 115200 Baud, eigenes Protokoll («:w24=…,»).
 *  Von RADIX noch nicht gesteuert. Der Anschluss wird nur für den GX-Test geöffnet (Knopf «Testen» auf der GX-Karte)
 *  und danach wieder freigegeben, damit Spooky2 ihn betreiben kann. */
const GX_GESPERRT = 'GX Pro gesperrt (antwortet «:err»): Nach Strom aus/ein muss Spooky2 ihn einmal freischalten. Spooky2 starten, warten bis der GX dort erscheint, Spooky2 schliessen – dann hier nochmals Start oder Testen.';
const istGX = (port) => { const i = port.getInfo(); return i.usbVendorId === 0x1a86 && i.usbProductId === 0x55d2; };
// 0.6.6: Takt wie Spooky2 (Mitschnitt 28.10.2026). Der GX bestätigt eine Wellentabelle (:a…) sofort mit «:ok», ist danach aber
// kurz taub: am Gerät ging der Befehl direkt nach der Tabelle verloren (17:41, «Out1 auf Tabelle 14: keine Antwort»).
// Spooky2 wartet ~100 ms nach jedem Befehl und ~200 ms nach jeder Tabelle. Bleibt eine Antwort trotzdem aus, wird der Befehl
// einmal wiederholt (alle GX-Befehle setzen nur Werte, doppelt senden schadet nicht).
const GX_ABSTAND = 100, GX_ABSTAND_TABELLE = 300, GX_WIEDERHOLEN_NACH = 300;
const ABGEBROCHEN = 'abgebrochen (gestoppt)';

class Leitung {
  constructor(port) { this.port = port; this.rx = ''; this.kette = Promise.resolve(); this.offen = false; this.baud = BAUDRATEN[0]; this.gx = false; this.frei = 0; this.melde = null; }
  /** Anschluss öffnen (mit dieser Baudrate). Hängt ein alter Zustand fest, wird zuerst sauber geschlossen. */
  async oeffne(baud = this.baud) {
    if (this.offen && baud === this.baud) return;
    if (this.offen || this.port.readable || this.port.writable) await this.schliesse();
    await this.port.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
    this.baud = baud;
    this.writer = this.port.writable.getWriter();
    this.rx = '';
    this.offen = true;
    this.lese();
  }
  schreibe(text) { return this.writer.write(new TextEncoder().encode(text)); }
  async lese() {
    const dec = new TextDecoder();
    const reader = this.reader = this.port.readable.getReader();
    try { for (;;) { const { value, done } = await reader.read(); if (done) break; this.rx += dec.decode(value, { stream: true }); } }
    catch (e) { /* Gerät getrennt */ }
    finally { try { reader.releaseLock(); } catch (e) {} if (this.reader === reader) this.offen = false; }
  }
  /** Befehl senden und auf «ok» warten; Befehle laufen streng nacheinander. GX: Abstand wie Spooky2, einmal wiederholen. */
  sende(befehl, timeout = 1500) {
    const auftrag = this.kette.then(async () => {
      if (!this.offen && this.wiederOeffnen) { try { await this.wiederOeffnen(); } catch (e) { /* unten gemeldet */ } }
      if (!this.offen) throw new Error('Generator nicht verbunden');
      const versuche = this.gx ? 2 : 1;
      for (let v = 1; ; v++) {
        if (this.gx) { const w = this.frei - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w)); }
        try {
          const z = await this.einmal(befehl, timeout);
          if (this.gx) this.frei = Date.now() + (/^:a\d/.test(befehl) ? GX_ABSTAND_TABELLE : GX_ABSTAND);
          return z;
        } catch (e) {
          if (v >= versuche || e.message !== 'keine Antwort') throw e;
          if (this.melde) this.melde(`GX: keine Antwort auf «${zeigeRoh(befehl.trim(), 30)}» – nochmals gesendet`);
          this.frei = Date.now() + GX_WIEDERHOLEN_NACH;
        }
      }
    });
    this.kette = auftrag.catch(() => {});
    return auftrag;
  }
  /** Ein Versuch: schreiben, auf «ok» warten. */
  async einmal(befehl, timeout) {
    this.rx = '';
    await this.schreibe(befehl);
    const start = Date.now();
    let okSeit = null;
    for (;;) {
      const i = this.rx.indexOf('\n');
      if (i >= 0) { const z = this.rx.slice(0, i).trim(); this.rx = this.rx.slice(i + 1); if (!/^:?ok/i.test(z)) throw new Error(/^:err/i.test(z) ? 'GX antwortet «:err»' : `falsche Antwort «${zeigeRoh(z)}»`); return z; }
      if (/^\s*:?ok/i.test(this.rx)) {                       // «ok» ohne Zeilenende (andere Firmware): kurz warten, dann gelten lassen
        if (okSeit === null) okSeit = Date.now(); else if (Date.now() - okSeit > 60) { this.rx = ''; return 'ok'; }
      }
      if (Date.now() - start > timeout) throw new Error(this.rx ? `unverständliche Antwort «${zeigeRoh(this.rx)}»` : 'keine Antwort');
      await new Promise(r => setTimeout(r, 5));
    }
  }
  /** GX-Test: Zeile senden (wie getippt) und alles sammeln, was in «warte» ms zurückkommt. Keine Erwartung an die Antwort. */
  roh(text, warte = 700) {
    const auftrag = this.kette.then(async () => {
      if (!this.offen) throw new Error('Anschluss nicht offen');
      this.rx = '';
      await this.schreibe(text);
      await new Promise(r => setTimeout(r, warte));
      const a = this.rx; this.rx = '';
      return a;
    });
    this.kette = auftrag.catch(() => {});
    return auftrag;
  }
  async schliesse() {
    const r = this.reader; this.reader = null;
    try { await r?.cancel(); } catch (e) {}
    try { this.writer?.releaseLock(); } catch (e) {}
    this.writer = null;
    try { await this.port.close(); } catch (e) {}
    this.offen = false;
  }
}

// ------------------------------------------------------------------ RADIX-Brücke (Hilfsprogramm auf dem Spooky-PC)
// Chrome kennt weder COM-Namen noch USB-Steckplatz. Die Brücke schon. Windows vergibt die COM-Nummern der CH340 (ohne
// Seriennummer) bei Markus bei jedem Start neu – fest ist nur der Steckplatz («schluessel»). RADIX merkt sich darum pro
// Steckplatz die Generator-Nummer (speicher.orte). Neu erkannter Steckplatz: COM-Nummer als Vorschlag, dann einmal «Zuordnen».
const BRUECKE_URL = 'ws://127.0.0.1:8642';
const bruecke = { ws: null, verbunden: false, version: '', besetzt: false, leitungen: new Map(), wartend: new Map() };
let modus = 'chrome';                                                    // 'chrome' oder 'bruecke'

class BrueckenLeitung extends Leitung {
  constructor(p) {
    super({ getInfo: () => ({ usbVendorId: p.vid, usbProductId: p.pid }) });
    this.p = p; this.schluessel = p.schluessel || p.id;
  }
  get id() { return this.p.id; }                                         // aktueller COM-Name (kann nach Neustart anders sein)
  async oeffne(baud = this.baud) {
    if (this.offen && baud === this.baud) return;
    if (!bruecke.verbunden) throw new Error('RADIX-Brücke nicht verbunden');
    if (!bruecke.leitungen.has(this.schluessel) || this.weg) throw new Error(`${this.p.com} nicht da (Kabel?)`);
    await new Promise((ok, nein) => {
      const uhr = setTimeout(() => { bruecke.wartend.delete(this.id); nein(new Error('Brücke antwortet nicht')); }, 4000);
      bruecke.wartend.set(this.id, { ok: () => { clearTimeout(uhr); ok(); }, nein: (e) => { clearTimeout(uhr); nein(e); } });
      bruecke.ws.send(JSON.stringify({ t: 'oeffne', id: this.id, baud }));
    });
    this.baud = baud; this.rx = ''; this.offen = true;
  }
  schreibe(text) {
    if (!bruecke.verbunden) { this.offen = false; throw new Error('RADIX-Brücke nicht verbunden'); }
    bruecke.ws.send(JSON.stringify({ t: 'schreibe', id: this.id, daten: text }));
  }
  /** Nach einem Unterbruch (Brücke neu gestartet, Kabel kurz weg) vor dem nächsten Befehl selbst wieder öffnen. */
  async wiederOeffnen() { if (bruecke.verbunden && !this.weg) await this.oeffne(this.baud); }
  async schliesse() { if (bruecke.verbunden) bruecke.ws.send(JSON.stringify({ t: 'schliesse', id: this.id })); this.offen = false; }
}

/** Verbindung zur Brücke. Ergebnis true = Brücke da. */
function verbindeBruecke(wartezeit = 1500, nurPruefen = false) {
  return new Promise((fertig) => {
    let ws, erledigt = false;
    const ende = (x) => { if (!erledigt) { erledigt = true; fertig(x); } };
    try { ws = new WebSocket(BRUECKE_URL); } catch (e) { ende(false); return; }
    const uhr = setTimeout(() => { try { ws.close(); } catch (e) {} ende(false); }, wartezeit);
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (nurPruefen) { if (m.t === 'hallo') { clearTimeout(uhr); try { ws.close(); } catch (e) {} ende(true); } return; }
      if (m.t === 'hallo') { clearTimeout(uhr); bruecke.ws = ws; bruecke.verbunden = true; bruecke.version = m.version; zeigeBruecke(); ende(true); }
      else if (m.t === 'liste') brueckenListe(m.ports);
      else if (m.t === 'offen') { const w = bruecke.wartend.get(m.id); bruecke.wartend.delete(m.id); if (w) w.ok(); }
      else if (m.t === 'fehler') {
        const w = m.id && bruecke.wartend.get(m.id);
        if (w) { bruecke.wartend.delete(m.id); w.nein(new Error(m.text)); }
        else if (!m.id) { bruecke.besetzt = true; clearTimeout(uhr); zeigeBruecke(m.text); alert(m.text); ende(false); }
      }
      else if (m.t === 'daten') { const l = leitungMitId(m.id); if (l) l.rx += m.daten; }
      else if (m.t === 'zu') { const l = leitungMitId(m.id); if (l) l.offen = false; }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      clearTimeout(uhr);
      const war = bruecke.ws === ws && bruecke.verbunden;
      if (bruecke.ws === ws) { bruecke.verbunden = false; for (const l of bruecke.leitungen.values()) l.offen = false; }
      if (war) { zeigeBruecke(); setTimeout(neuVerbinden, 2000); }
      ende(false);
    };
  });
}

const leitungMitId = (id) => { for (const l of bruecke.leitungen.values()) if (l.p.id === id) return l; return null; };

/** Brücke verloren (Fenster zu, PC-Neustart): immer wieder versuchen. Laufende Generatoren öffnen ihren Anschluss dann selbst. */
async function neuVerbinden() {
  if (bruecke.verbunden) return;
  zeigeBruecke();
  if (!await verbindeBruecke(2500)) setTimeout(neuVerbinden, 3000);
}

function zeigeBruecke(text) {
  const el = $('#bruecke');
  el.hidden = false;
  if (bruecke.besetzt) { el.className = 'info fehler'; el.textContent = 'RADIX-Brücke besetzt'; el.title = text || ''; return; }
  if (modus === 'chrome') {
    el.className = 'info'; el.textContent = 'ohne RADIX-Brücke';
    el.title = 'Die RADIX-Brücke läuft nicht: Generatoren direkt über Chrome. Nummern nach jedem Öffnen mit «Alle testen» prüfen. Brücke starten (Desktop «RADIX-Brücke»), dann diese Seite neu laden.';
    return;
  }
  el.className = 'info ' + (bruecke.verbunden ? 'ok' : 'fehler');
  el.textContent = bruecke.verbunden ? `RADIX-Brücke ${bruecke.version} ✓` : 'RADIX-Brücke getrennt – verbinde neu …';
  el.title = bruecke.verbunden ? 'Generator-Nummer fest am USB-Steckplatz (einmal zuordnen, gilt nach jedem Neustart)' : 'Das Fenster «RADIX-Brücke» auf dem PC ist zu oder abgestürzt. Neu starten: Desktop-Verknüpfung «RADIX-Brücke».';
}

/** Anschlussliste der Brücke (alle 2 s bei Änderung): neue Generatoren als Karte, ausgesteckte melden, wieder eingesteckte verbinden. */
function brueckenListe(ports) {
  const da = new Set();
  for (const p of ports) {
    const key = p.schluessel || p.id;
    da.add(key);
    let l = bruecke.leitungen.get(key);
    if (!l) { l = new BrueckenLeitung(p); bruecke.leitungen.set(key, l); fuegeHinzu(l); continue; }
    if (l.p.id !== p.id && l.offen) l.offen = false;                       // COM-Name hat gewechselt: neu öffnen
    const vorher = l.p.com;
    l.p = p;
    const g = generatoren.find(x => x.leitung === l);
    if (g && vorher !== p.com) { g.log(`Steckplatz ${p.ort}: jetzt ${p.com} (vorher ${vorher})`); g.zeigeVerbindung(g.verbunden ? 'ok' : 'fehler'); }
    if (l.weg) { l.weg = false; if (g) { g.getrennt = false; g.log(`${p.com} wieder da`); if (!g.lauf) g.verbinde(); } }
  }
  for (const [id, l] of bruecke.leitungen) {
    if (da.has(id) || l.weg) continue;
    l.weg = true; l.offen = false;
    const g = generatoren.find(x => x.leitung === l);
    if (g) {
      g.getrennt = true; g.verbunden = false;
      if (g.gx) continue;
      g.zeigeVerbindung('fehler', 'getrennt'); g.log(`${l.p.com} ausgesteckt`);
      if (!g.lauf) g.setzeStatus(`${l.p.com} ausgesteckt oder ohne Strom – verbindet von selbst, sobald er wieder da ist.`, 'fehler');
    }
  }
}

// ------------------------------------------------------------------ Programmliste -> Ablauf
const NICHT_UNTERSTUETZT = /fehlt|Keine|nicht unterstützt|nicht gefunden|Unbekannter/;

/** Zeitmarke «um 06:00» (auch «ab 6:00», «06:00», «um 6.00 Uhr»): die Programme darunter starten erst zu dieser Uhrzeit. */
function deuteZeitmarke(zeile) { return K.zeitmarke(zeile); }

/** Nächster Zeitpunkt (ms) mit dieser Uhrzeit nach «ab». */
function naechsteUhrzeit(hhmm, ab, am = null) {
  const [h, m] = hhmm.split(':').map(Number);
  if (am) { const f = new Date(am.j, am.m - 1, am.t, h, m, 0, 0).getTime(); if (f > ab) return f; }   // 0.8.6: «um 21:00 am 04.11.26»; vorbei = wie ohne Datum
  const d = new Date(ab); d.setHours(h, m, 0, 0);
  if (d.getTime() <= ab) d.setDate(d.getDate() + 1);
  return d.getTime();
}
/** Letzter Zeitpunkt (ms) mit dieser Uhrzeit bis «ab» (Gegenstück zu naechsteUhrzeit, für schon vorbeigegangene Zeitmarken). */
function vorigeUhrzeit(hhmm, ab, am = null) {
  const [h, m] = hhmm.split(':').map(Number);
  if (am) { const f = new Date(am.j, am.m - 1, am.t, h, m, 0, 0).getTime(); if (f <= ab) return f; }
  const d = new Date(ab); d.setHours(h, m, 0, 0);
  if (d.getTime() > ab) d.setDate(d.getDate() - 1);
  return d.getTime();
}
/**
 * 0.9.3 (Markus 05.11.2026: Fixprogramm für morgen, «da fehlt das ganze datum» · «es sollte bei allen gleich gehen»): die eine Regel für alle
 * Zeitmarken, ob aus Kontrollblatt, Fixprogramm, «Morgen» oder von Hand, ob mit oder ohne Datum in der Zeile.
 * Rückgabe { Schritt: ms }. Ab «von» jede die nächste nach der vorherigen (06:00 nach 22:00 = morgen), davor die zuletzt vorbeigegangene.
 */
function markenZeiten(s, von, ab) {
  const z = {};
  let t = ab, direkt = false;                                       // direkt: Zeitmarke gleich nach einer Zeitmarke (ohne Programm dazwischen)
  for (let k = von; k < s.length; k++) {
    if (!s[k].marke) { direkt = false; continue; }
    z[k] = k === von && s[k].zeitMs ? s[k].zeitMs : naechsteUhrzeit(s[k].um, direkt ? t - 1 : t, s[k].am);   // zweimal 06:00 hintereinander = gleicher Morgen
    t = z[k]; direkt = true;
  }
  t = Date.now();
  for (let k = Math.min(von, s.length) - 1; k >= 0; k--) if (s[k].marke) t = z[k] = s[k].zeitMs || vorigeUhrzeit(s[k].um, t, s[k].am);
  return z;
}
/**
 * 0.9.8 (Markus 07.11.2026, 3 Durchläufe mit «um 21:00 … um 06:00»: «das läuft weiter, als ob keine anfangszeit programmiert wäre»):
 * Ab dem 2. Durchlauf behielt die erste Zeitmarke ihre alte Zeit (Fr 21:00, vorbei) – der Durchlauf lief sofort los und sprang gleich
 * zur ebenfalls vorbeigegangenen 06:00. Neu bekommt jeder Durchlauf frische Zeiten: die erste Zeitmarke die nächste Uhrzeit nach der
 * des Durchlaufs davor (Fr 21:00 -> Sa 21:00), die übrigen wie immer der Reihe nach. Gleicher Tagesrhythmus in jedem Durchlauf.
 * Rückgabe: Zeitpunkt (ms), ab dem markenZeiten rechnet. ende = Ende des Durchlaufs davor. Höchstens einen Tag zurück.
 */
function durchlaufAb(s, ende) {
  const e = s.find(x => x.marke), m = s.filter(x => x.marke && x.zeitMs);
  return naechsterAb(e && e.zeitMs, m.length ? m[m.length - 1].zeitMs : null, ende);
}
/**
 * 0.9.16 (Wochenzyklus 08.11.2026: Liste über 2 Tage «um 21:00 … um 06:00 … um 21:00 … um 06:00»): Bisher «erste Zeitmarke + 1 Tag»
 * – bei einer 2-Tage-Liste lag die erste Zeitmarke des nächsten Durchlaufs dann schon 10 h zurück, der Durchlauf sprang sofort zur
 * fälligen 06:00 und die Nacht fiel aus. Neu so viele ganze Tage weiter, wie die Zeitmarken des Durchlaufs davor überspannen
 * (1-Tages-Listen wie bisher). erste/letzte = erste und letzte Zeitmarke des Durchlaufs davor, ende = sein Ende.
 */
function naechsterAb(erste, letzte, ende) {
  if (!erste) return ende;
  const tage = letzte && letzte > erste ? Math.floor((letzte - erste) / 864e5) : 0;
  const d = new Date(erste); d.setDate(d.getDate() + tage);           // Kalendertage (Zeitumstellung)
  return Math.max(d.getTime(), ende - 864e5);
}
/** 0.9.17: Uhrzeiten der Zeitmarken des laufenden Durchlaufs fürs Speichern: { Schritt: ms }. */
function markenSichern(l) {
  const m = {}, alle = l.plan.schritte || [];
  for (const k of planIndex(alle).marken) if (alle[k].zeitMs) m[k] = alle[k].zeitMs;   // 0.9.48: nur die Zeitmarken anschauen
  return m;
}
/**
 * 0.9.46 (Markus 21.11.2026, Gen 6 Linda: etwas im Kontrollblatt angehängt, danach lief die Liste neu an und wartete auf «So 05:00» –
 * «jetzt ist der ganze samstag weg. das sollte nicht so sein»): Wird dieselbe Liste wieder gestartet (Stopp → Start, Neuladen → Start
 * statt Weiter), behält sie den Zeitplan von heute. Rückgabe: Schritt der nächsten noch kommenden Zeitmarke (Zeiten der Zeitmarken
 * aus «marken» gesetzt) oder -1 = wie bisher von vorne. Nur, wenn heute (≤ 24 h) schon eine Zeitmarke dieser Liste vorbei ist.
 */
function wiederAb(s, marken, jetzt) {
  if (!s || !marken) return -1;
  const ks = Object.keys(marken).map(Number);
  if (!ks.length || ks.some(k => !s[k] || !s[k].marke || !(marken[k] > 0))) return -1;   // passt nicht zur Liste
  const vorbei = ks.filter(k => marken[k] <= jetzt);
  if (!vorbei.length || jetzt - Math.max(...vorbei.map(k => marken[k])) > 864e5) return -1;
  const ziel = ks.filter(k => marken[k] > jetzt).sort((a, b) => a - b)[0];
  if (ziel == null || ziel === 0) return -1;
  for (const k of ks) s[k].zeitMs = marken[k];
  return ziel;
}
/**
 * 0.9.46 (Markus 21.11.2026: «bei manuela und den anderen sehe ich nicht mehr was gelaufen ist. so wie bei mir auf gen 1»): Was heute
 * auf diesem Generator lief, bevor der laufende Durchlauf begann (Liste ersetzt, neuer Durchlauf der Endlosschleife), aus dem Laufbuch.
 */
function heuteGelaufen(alle, nr, ab, jetzt = Date.now()) {
  if (!Array.isArray(alle) || !ab) return [];
  const mitternacht = new Date(jetzt).setHours(0, 0, 0, 0), n = Number(nr);
  const gesehen = new Set();
  return alle.filter(e => e && Number(e.gen) === n && e.t >= mitternacht && e.t < ab - 2000 && !gesehen.has(e.id) && gesehen.add(e.id))
    .sort((a, b) => a.t - b.t);
}
/**
 * 0.9.51 (Markus 12.12.2026: «bei einigen springt der geklickte ablauf noch nicht richtig»): Gelaufene Zeilen haben keine Uhrzeit –
 * bei Listen ohne Zeitmarke von heute (endlos, seit Tagen am Laufen) fand 0.9.50 darum keinen Tageswechsel und sprang nach oben
 * (oder zur Zeitmarke von gestern). Jetzt bekommen sie ihre echte Startzeit aus dem Laufbuch: rückwärts vom laufenden Programm,
 * Code für Code (wie RADIX sie beim Start notiert hat). Eine Zeile, die nicht lief (entfällt vor einer Zeitmarke), oder ein Eintrag
 * ohne Zeile (Fixkachel, Auftrag) wird übersprungen (bis 3); passt es danach nicht mehr, hört die Zuordnung dort auf. Ergebnis { pi: ms }.
 */
function gelaufenZeiten(items, aktPi, lauf, nr) {
  const aus = {};
  if (!lauf || aktPi < 1 || !Array.isArray(items)) return aus;
  const n = Number(nr), ab = lauf.gestartet ? lauf.gestartet - 2000 : 0, gesehen = new Set();
  const e = [...(laufbuch.alle || []), ...(laufbuch.offen || [])]
    .filter(x => x && Number(x.gen) === n && x.t >= ab && (x.dl == null || lauf.durchlauf == null || x.dl === lauf.durchlauf) && !gesehen.has(x.id) && gesehen.add(x.id))
    .sort((a, b) => a.t - b.t);
  const schl = (code) => { const x = K.laufbuchEintrag({ t: 0, gen: n, code }); return x ? `${x.code} ${x.var}` : null; };
  let j = e.length - 1;
  const akt = items[aktPi];
  if (j >= 0 && akt && akt.r.art !== 'zeit' && lauf.status !== 'wartet' && schl(akt.code) === `${e[j].code} ${e[j].var || ''}`) j--;   // das laufende selbst
  const zeilen = [];                                                // gelaufene Zeilen rückwärts, nur solche, die ins Laufbuch kommen
  for (let i = Math.min(aktPi, items.length) - 1; i >= 0; i--) {
    const it = items[i];
    if (it.r.art === 'zeit' || it.fehler) continue;                 // Zeitmarken und Übersprungenes stehen nicht im Laufbuch
    const k = schl(it.code);
    if (k) zeilen.push({ i, k });                                    // eigene Frequenzzeile ohne Nummer: nicht im Laufbuch
  }
  const ek = (x) => `${x.code} ${x.var || ''}`;
  let r = 0;
  while (r < zeilen.length && j >= 0) {
    if (zeilen[r].k === ek(e[j])) { aus[zeilen[r].i] = e[j].t; r++; j--; continue; }
    let d = 1; while (d <= 3 && r + d < zeilen.length && zeilen[r + d].k !== ek(e[j])) d++;
    if (d <= 3 && r + d < zeilen.length) { r += d; continue; }       // Zeile lief nicht (entfällt vor einer Zeitmarke): überspringen
    d = 1; while (d <= 3 && j - d >= 0 && ek(e[j - d]) !== zeilen[r].k) d++;
    if (d <= 3 && j - d >= 0) { j -= d; continue; }                  // Eintrag ohne Zeile dazwischen (Fixkachel, Auftrag): überspringen
    break;                                                           // passt nicht mehr: davor ohne Zeit wie bisher
  }
  return aus;
}
/** 0.9.46: Stand von vor 0.9.46 (ohne «gestartet»): Zeitpunkt, zu dem heute ein Handy-Auftrag «ersetzen» die Liste neu gestartet hat, sonst null. */
function ersetztHeute(nr, jetzt = Date.now()) {
  const mitternacht = new Date(jetzt).setHours(0, 0, 0, 0);
  const t = (auftrag.quittungen || []).filter(q => Number(q.gen) === Number(nr) && /-ersetzen$/.test(q.id || '') && q.t >= mitternacht && ['gestartet', 'laeuft'].includes(q.status)).map(q => q.t);
  return t.length ? Math.max(...t) - 60000 : null;                  // Quittung «läuft» kommt ~30 s nach dem Start
}
/** 0.9.17: zuletzt verpasste Zeitmarke ab dem gespeicherten Schritt, die nachgeholt wird (höchstens NACHHOLEN_MAX her), sonst -1. */
function nachholSchritt(s, von, stand, jetzt) {
  const m = stand && stand.marken;
  if (!s || !m || von == null) return -1;
  let f = -1;
  for (let k = von; k < s.length; k++) if (s[k].marke && m[k] && m[k] <= jetzt) f = k;
  return f >= 0 && jetzt - m[f] <= NACHHOLEN_MAX ? f : -1;
}
/** 0.9.8: Zeiten der Zeitmarken eines kommenden Durchlaufs (nur rechnen, nichts setzen) – für «alles fertig». Rückgabe { ende, erste }. */
function durchlaufVoraus(s, start, ab) {
  let t = start, kette = ab, direkt = false, erste = null, letzte = null;
  for (const x of s) {
    if (!x.marke) { t += x.sek * 1000; direkt = false; continue; }
    kette = naechsteUhrzeit(x.um, direkt ? kette - 1 : kette, x.am); direkt = true;
    if (erste == null) erste = kette;
    letzte = kette;
    t = kette;                                                      // warten bis dahin bzw. davor Laufendes endet dort
  }
  return { ende: t, erste, letzte };
}
/** 0.9.2 (Markus 05.11.2026): Zeitmarke ausgeschrieben – «06:00 Uhr am Freitag 06.11.26». */
const WOCHENTAGE = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
/** 0.9.4: Uhrzeit wie in der Kontrollapp «05.08», an einem anderen Tag mit Wochentag davor («Fr 05.08»). 0.9.5: «05.08 Uhr». */
// 0.9.43 (Markus 20.11.2026: «datum überall so schreiben» wie «Sonntag 22.11.26», «hinter jede uhrzeit Uhr»): anderer Tag = ganzes Datum
const fmtUhr = (ms) => uhrKurz(ms);
/**
 * 0.9.4 (Markus 05.11.2026: «ich möchte auch wissen wie lange das laufende programm noch dauert»): Restzeit und Ende des laufenden
 * Programms. Kommt vorher eine Zeitmarke, endet es dort (wie im Ablauf: die fällige Zeitmarke beendet das Programm).
 * Ende der ganzen Liste nur im letzten Durchlauf: jede Zeitmarke setzt die Uhr auf ihre Zeit (warten oder abbrechen), dann weiter mit den Dauern.
 */
/** 0.9.32: kurzer Programmname – bis zur ersten Klammer bzw. « - » («Gutartige Prostatavergrösserung (BPH) (…)» → «Gutartige Prostatavergrösserung»). */
function kurzName(n) {
  const s = String(n || ''), lauf = (/ · Lauf \d+\/\d+$/.exec(s) || [''])[0], ohne = lauf ? s.slice(0, -lauf.length) : s;
  const k = ohne.split(/ \(| - | – /)[0].trim();
  return (k.length >= 3 ? k : ohne) + lauf;
}
/**
 * 0.9.32 (Markus 19.11.2026: Liste «sieht so oldschool aus», «für den ganzen Text müsste ich den Balken verschieben», «Startzeiten in der gleichen Schrift»):
 * Bild hinter dem (durchsichtigen) Eingabefeld – gleiche Schrift und Umbrüche, nur Farben: Nummer blau, Name grau, «um 17:40» gelb hinterlegt,
 * laufende Zeile in Programmfarbe. Keine fette Schrift (sonst passt der Cursor nicht mehr auf den Text).
 */
function listeBildHtml(text, opt = {}) {
  // 0.9.33 (Markus 19.11.2026): «um 21:00» mit Wochentag und Datum rechts (wie unten), Gelaufenes grau
  const md = opt.md || {}, bis = opt.bis ?? -1;
  return String(text).split('\n').map((z, i) => {
    let cls = i < bis ? ' war' : '', inner;
    const m = /^(\s*)((?:pr|pp)\d{4}(?:\s+(?:NF|HF))?|pa\d+|sm\d+)(.*)$/i.exec(z);
    if (/^\s*um\s+\d{1,2}[:.]\d{2}/i.test(z)) { cls += ' zm'; inner = md[i] ? `<span class="zt">${esc(z)}</span><span class="zd${opt.steht ? ' grau' : ''}">Start um ${esc(fmtStart(md[i]))}</span>` : esc(z); }   // 0.9.34: wie unten «Start um 08:00 Uhr am Freitag 20.11.26», fett
    else if (/^\s*loop-\d+/i.test(z)) { cls += ' loop'; inner = esc(z); }
    else if (m) inner = `${esc(m[1])}<span class="c">${esc(m[2])}</span><span class="n">${esc(m[3]).replace(/↻|\[1×\]|\[Dual\]/g, x => `<span class="r">${x}</span>`)}</span>`;
    else inner = `<span class="e">${esc(z)}</span>`;
    return `<div class="lz${cls}">${inner || '\u200b'}</div>`;
  }).join('');
}
/** 0.9.31: kurze Uhrzeit für Listen «16.34», an einem anderen Tag «Fr 16.34». */
const uhrKurz = (ms) => { const d = new Date(ms), h = new Date(); return (d.toDateString() === h.toDateString() ? '' : fmtTag(ms) + '\u00a0') + nurUhr(ms); };   // 0.9.43: «Dienstag 24.11.26 00.42 Uhr»
const mmss = (sek) => { sek = Math.max(0, Math.ceil(sek)); const h = Math.floor(sek / 3600), m = Math.floor(sek % 3600 / 60), x = sek % 60; return h ? `${h}:${zwei(m)}:${zwei(x)}` : `${m}:${zwei(x)}`; };
/** 0.9.31: Dauer einer Frequenz kurz: «3 min», «1 min 30 s», «45 s» (Bruchteile gerundet). */
const fmtDauerKurz = (sek) => { sek = Math.round(sek); const m = Math.floor(sek / 60), x = sek % 60; return m ? (x ? `${m} min ${x} s` : `${m} min`) : `${x} s`; };
const fqZahl = (hz) => (+(+hz).toFixed(hz >= 1000 ? 2 : 3)).toLocaleString('de-CH');
/** 0.9.31: Programmfrequenz eines Schritts zum Anzeigen (Sweep «660 – 890 Hz», Dual «112 + 120 Hz», MW «MW 342,3»). */
function fqText(x) {
  if (x.pause) return 'Pause';
  if (x.da) return `MW ${fqZahl(x.da)}`;
  const a = x.sweep ? `${fqZahl(x.sweep.von)} – ${fqZahl(x.sweep.bis)}` : x.db != null ? fqZahl(x.db) : null;
  if (a == null) return `Out1 ${fmtHz(x.f1)}`;
  if (x.dual) { const b = x.sweep2 ? `${fqZahl(x.sweep2.von)} – ${fqZahl(x.sweep2.bis)}` : x.db2 != null ? fqZahl(x.db2) : null; if (b != null && b !== a) return `${a} + ${b} Hz`; }
  return `${a} Hz`;
}
/**
 * 0.9.48 (Markus 24.11.2026, RADIX zweimal «Out of Memory» – 07.00 und 12.03 Uhr): Für die Anzeige «noch … / fertig …» kopierte RADIX
 * bei jedem Generator 20-mal pro Sekunde die ganze Liste bis zur laufenden Stelle (slice/reduce). Mit Listen über 50–60 Tage
 * (bis 24'000 Frequenz-Schritte) war das mehr Abfall, als Chrome wegräumen konnte. Jetzt einmal pro Liste gerechnet:
 * Summe der Sekunden bis Schritt k (cum) und die Stellen der Zeitmarken (marken). Gilt, solange dieselbe Schrittliste läuft
 * (neue Liste = neues Array -> neu gerechnet; Länge geändert -> neu gerechnet).
 */
const planIndexCache = new WeakMap();
function planIndex(alle) {
  let x = planIndexCache.get(alle);
  if (x && x.n === alle.length) return x;
  const n = alle.length, cum = new Float64Array(n + 1), mk = [];
  for (let k = 0; k < n; k++) { cum[k + 1] = cum[k] + (alle[k].sek || 0); if (alle[k].marke) mk.push(k); }
  x = { n, cum, marken: Int32Array.from(mk) };
  planIndexCache.set(alle, x);
  return x;
}
/** 0.9.48: erste Zeitmarke nach Schritt k (Index in der Schrittliste) oder -1. */
function markeNach(ix, k) {
  const m = ix.marken; let lo = 0, hi = m.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (m[mid] > k) hi = mid; else lo = mid + 1; }
  return lo < m.length ? m[lo] : -1;
}
function laufZeiten(l) {
  const alle = l.plan.schritte, jetzt = Date.now(), s = alle[l.schritt], ix = planIndex(alle);
  let j = l.schritt; while (j + 1 < alle.length && alle[j + 1].pi === s.pi && !alle[j + 1].marke) j++;
  // 0.9.15 (Markus 08.11.2026, sm60 «um 23:00» zeigte «fertig 21.58»): wartet die Liste noch (Zeitmarke oder «Start um»), ab dieser Zeit rechnen, nicht ab jetzt
  const ab = Math.max(jetzt, s.marke && s.zeitMs ? s.zeitMs : 0, l.status === 'wartet' && l.startUmMs ? l.startUmMs : 0);
  let progSek = Math.max(0, (ix.cum[j + 1] - ix.cum[l.schritt]) - l.tImSchritt), progEnde = ab + progSek * 1000, abbruch = false;
  { const k = markeNach(ix, j); if (k >= 0 && alle[k].zeitMs && alle[k].zeitMs < progEnde) { progEnde = alle[k].zeitMs; progSek = (progEnde - jetzt) / 1000; abbruch = true; } }
  const vorher = ix.cum[l.schritt] + l.tImSchritt;
  const restSek = l.plan.gesamtSek - vorher + (l.durchlaeufe ? (l.durchlaeufe - l.durchlauf) * l.plan.gesamtSek : 0);
  let listeEnde = null;
  const marken = ix.marken.length > 0;
  if (l.durchlaeufe && (l.durchlauf >= l.durchlaeufe || marken)) {   // 0.9.8: mit Zeitmarken auch vor dem letzten Durchlauf, Wartezeit eingerechnet
    let t = progEnde;
    for (let k = j + 1; k < alle.length; k++) { if (alle[k].marke) { if (alle[k].zeitMs) t = alle[k].zeitMs; } else t += alle[k].sek * 1000; }
    let erste = (alle.find(x => x.marke) || {}).zeitMs || null, letzte = (alle.filter(x => x.marke && x.zeitMs).pop() || {}).zeitMs || null;
    const spaeter = alle.filter(x => !(l.items && l.items[x.pi] && l.items[x.pi].einmal));   // 0.9.20: «[1×]» nur jetzt
    for (let d = l.durchlauf + 1; d <= l.durchlaeufe; d++) {
      const ab = naechsterAb(erste, letzte, t), v = durchlaufVoraus(spaeter, t, ab);   // 0.9.16
      t = v.ende; erste = v.erste; letzte = v.letzte;
    }
    listeEnde = t;
  }
  return { progSek, progEnde, abbruch, restSek, listeEnde };
}
/**
 * 0.9.16 (Markus 08.11.2026: «2x schumann um 23 uhr … die ich noch nicht sehe. wäre es eine möglichkeit diese mit 50 transparenz zu
 * plazieren»): Vorschau der kommenden Programme eines Laufs fürs Kontrollblatt – nur was später ins Laufbuch kommt (Handy-Aufträge,
 * Endlosschleife). Zeiten wie laufZeiten / durchlaufVoraus: Zeitmarke setzt die Uhr (warten bzw. Abbruch des Programms davor).
 * Rückgabe [{ code, name, von, bis }] – nur Programme, die nach «jetzt» beginnen und vor «bisMs».
 */
function laufVorschau(l, jetzt, bisMs, max = 80) {
  if (!l || !l.plan || !l.plan.schritte || !l.plan.schritte.length || !l.items) return [];
  const alle = l.plan.schritte, out = [];
  const nimm = (it) => it && it.r && it.r.art !== 'zeit' && !it.fehler && /^(pr\d{4}|pp\d{4}|pa\d{2}|sm\d{2})/i.test(it.code || '') && (it.handy || !l.durchlaeufe);
  let rec = null, lastPi = -1;
  const schliesse = () => { if (rec && rec.von > jetzt && rec.von < bisMs && out.length < max) out.push(rec); rec = null; lastPi = -1; };
  const marke = (t) => { if (rec && t < rec.bis) rec.bis = t; schliesse(); };
  const schritt = (s, t, sek) => {
    if (s.pi !== lastPi) { schliesse(); const it = l.items[s.pi]; lastPi = s.pi; rec = nimm(it) ? { code: it.code, name: String(it.name || '').replace(/ · Lauf \d+\/\d+$/, ''), von: t, bis: t } : null; }
    const e = t + sek * 1000; if (rec) rec.bis = e; return e;
  };
  // laufender Durchlauf
  let t = l.status === 'wartet' && l.startUmMs ? Math.max(jetzt, l.startUmMs) : jetzt;
  for (let k = l.status === 'wartet' ? 0 : l.schritt; k < alle.length; k++) {
    const s = alle[k];
    if (s.marke) { if (s.zeitMs) { const z = (k === l.schritt && l.status !== 'wartet') ? Math.max(s.zeitMs, jetzt) : s.zeitMs; marke(z); t = z; } continue; }
    const sek = (k === l.schritt && l.status !== 'wartet') ? Math.max(0, s.sek - (l.tImSchritt || 0)) : s.sek;
    if (k === l.schritt && l.status !== 'wartet') { lastPi = s.pi; rec = null; t += sek * 1000; continue; }   // läuft schon: steht im Laufbuch
    t = schritt(s, t, sek);
    if (t > bisMs) break;
  }
  schliesse();
  // weitere Durchläufe (endlos: bis bisMs)
  let erste = (alle.find(x => x.marke) || {}).zeitMs || null, letzte = (alle.filter(x => x.marke && x.zeitMs).pop() || {}).zeitMs || null;
  for (let d = l.durchlauf + 1; (!l.durchlaeufe || d <= l.durchlaeufe) && t < bisMs && out.length < max; d++) {
    const ab = naechsterAb(erste, letzte, t);
    let kette = ab, direkt = false, neuErste = null, neuLetzte = null;
    for (const s of alle) {
      if (l.items[s.pi] && l.items[s.pi].einmal) continue;              // 0.9.20: «[1×]» nur im laufenden Durchlauf
      if (s.marke) { kette = naechsteUhrzeit(s.um, direkt ? kette - 1 : kette, s.am); direkt = true; if (neuErste == null) neuErste = kette; neuLetzte = kette; marke(kette); t = kette; continue; }
      direkt = false; t = schritt(s, t, s.sek);
      if (t > bisMs) break;
    }
    schliesse();
    erste = neuErste; letzte = neuLetzte;
    if (!alle.some(x => x.marke) && !l.durchlaeufe && d > l.durchlauf + 400) break;   // Sicherung
  }
  return out;
}
/**
 * 0.9.52 (Markus 14.12.2026, Gen 24: nach pr2220 um 17.10 war der Ablauf leer, obwohl um 18.15 und 20.30 noch Programme kommen –
 * «wäre schön wenn ich wenigstens den ganzen aktuellen tag sehe und das überall gleich»): Der Ablauf zeigte nur den laufenden Durchlauf.
 * Beginnt eine Endlosliste am Abend (Express, Neustart ab Abbruchstelle), endet ihr Durchlauf mitten am Tag. Hier das Ende des laufenden
 * Durchlaufs (ms), gleiche Rechnung wie laufVorschau; null, wenn es nach bisMs liegt (dann reicht der Durchlauf schon über die Anzeige).
 */
function durchlaufEndeMs(l, jetzt, bisMs) {
  const alle = l.plan.schritte, wartet = l.status === 'wartet';
  let t = wartet && l.startUmMs ? Math.max(jetzt, l.startUmMs) : jetzt;
  for (let k = wartet ? 0 : l.schritt; k < alle.length; k++) {
    const s = alle[k], hier = !wartet && k === l.schritt;
    if (s.marke) { if (s.zeitMs) t = hier ? Math.max(s.zeitMs, jetzt) : s.zeitMs; }
    else t += (hier ? Math.max(0, s.sek - (l.tImSchritt || 0)) : s.sek) * 1000;
    if (t > bisMs) return null;
  }
  return t;
}
/**
 * 0.9.52: Die nächsten Durchläufe einer Endlosliste (bzw. die restlichen bei «Durchläufe» > 1) für den Ablauf, bis bisMs.
 * Zeiten wie laufVorschau: jede Zeitmarke die nächste Uhrzeit nach der vorherigen, «[1×]» nur im laufenden Durchlauf.
 * Rückgabe [{ pi, ms, marke }] in Listenreihenfolge; leer, wenn danach nichts mehr kommt oder der Durchlauf über bisMs reicht.
 */
function wiederholungAblauf(l, jetzt, bisMs, max = 300) {
  const out = [];
  if (!l || !l.items || !l.plan || !l.plan.schritte || !l.plan.schritte.length) return out;
  if (l.durchlaeufe && l.durchlauf >= l.durchlaeufe) return out;          // letzter Durchlauf: danach kommt nichts
  const alle = l.plan.schritte;
  let t = durchlaufEndeMs(l, jetzt, bisMs);
  if (t == null) return out;
  let erste = (alle.find(x => x.marke) || {}).zeitMs || null, letzte = (alle.filter(x => x.marke && x.zeitMs).pop() || {}).zeitMs || null;
  const mitMarken = alle.some(x => x.marke);
  for (let d = l.durchlauf + 1; (!l.durchlaeufe || d <= l.durchlaeufe) && t < bisMs && out.length < max && d <= l.durchlauf + 400; d++) {
    const ab = naechsterAb(erste, letzte, t), t0 = t;
    let kette = ab, direkt = false, neuErste = null, neuLetzte = null, lastPi = -1, voll = false;
    for (const s of alle) {
      const it = l.items[s.pi];
      if (it && it.einmal) continue;                                     // «[1×]» nur im laufenden Durchlauf
      if (s.marke) {
        kette = naechsteUhrzeit(s.um, direkt ? kette - 1 : kette, s.am); direkt = true;
        if (neuErste == null) neuErste = kette; neuLetzte = kette; t = kette; lastPi = -1;
        if (t > bisMs) { voll = true; break; }
        out.push({ pi: s.pi, ms: t, marke: true });
        continue;
      }
      direkt = false;
      if (s.pi !== lastPi) {
        if (t > bisMs || out.length >= max) { voll = true; break; }
        lastPi = s.pi;
        if (it && !it.fehler && it.r && it.r.art !== 'zeit') out.push({ pi: s.pi, ms: t });
      }
      t += (s.sek || 0) * 1000;
    }
    erste = neuErste; letzte = neuLetzte;
    if (voll || (!mitMarken && t <= t0)) break;                          // Anzeige voll bzw. Liste ohne Dauer
  }
  return out;
}
/** 0.9.24 (Markus 12.11.2026: Feld «Programme» soll nur zeigen, was läuft oder noch kommt): je Generator alle Programme, die in der
 *  Liste ab jetzt noch kommen (laufendes eingeschlossen; Endlosschleife / weitere Durchläufe = ganze Liste), ohne Zeitgrenze.
 *  Laufbuch-Feld «plan»: { "9": ["pr0001", "pr0532 HF", …] }. Die Kontrollapp (ab R423) räumt danach auf. */
function planAlle() {
  const v = {};
  for (const g of generatoren) {
    const l = g.lauf; if (!l || !l.items || !l.plan || !l.plan.schritte) continue;
    const s = l.plan.schritte[l.schritt] || l.plan.schritte[0];
    const letzter = l.durchlaeufe && l.durchlauf >= l.durchlaeufe;
    const ab = (letzter && s) ? s.pi : 0;
    const set = new Set();
    l.items.forEach((it, i) => {
      if (i < ab || !it || it.fehler || (it.r && it.r.art === 'zeit')) return;
      const m = /^(pr\d{4}|pp\d{4})(?:\s+(NF|HF))?/i.exec(String(it.code || '').trim());
      if (m) set.add(m[1].toLowerCase() + (m[2] ? ' ' + m[2].toUpperCase() : ''));
    });
    if (set.size) v[parseInt(g.einst.nr, 10)] = [...set];
  }
  return v;
}
/**
 * 0.9.26: Kommende Kachel-Läufe eines Generators als Vorschau-Einträge { code, name, von, bis, fix } (Zeiten ab der Startzeit
 * hintereinander gerechnet; läuft dann noch etwas, kommt die Kachel danach – die Zeiten sind darum «ab»). Erledigte (heute schon
 * gelaufen) zählen nicht. Weitere Zeitmarken in der Kachel: warten bis dahin.
 */
function fixKommendFuer(nr, jetzt = Date.now(), bis = jetzt + 36 * 3600e3) {
  if (!daten.kontrolle || !daten.finder) return [];
  let k = []; try { k = K.fixKommend(daten.kontrolle, new Date(jetzt), bis, daten.finder); } catch (e) { return []; }
  return k.filter(x => x.gen === nr && !auftrag.erledigt[x.id]).map(x => {
    const v = bereiteListeVor(x.zeilen.join('\n'), '');
    let t = x.startMs; const prog = [];
    for (const it of v.items) {
      if (it.r.art === 'zeit') { t = naechsteUhrzeit(it.r.um, t - 1); continue; }
      const sek = it.sek || 0;
      if (/^(pr\d{4}|pp\d{4}|pa\d{2}|sm\d{2})/i.test(it.code || '')) prog.push({ code: it.code, name: String(it.name || '').replace(/ · Lauf \d+\/\d+$/, ''), von: t, bis: t + sek * 1000, fix: x.fix, sek, fehler: it.fehler || '' });
      t += sek * 1000;
    }
    return { ...x, prog, ende: t };
  });
}
/** 0.9.16: Vorschau aller Generatoren fürs Laufbuch: { "1": [ … ], … }, 36 Stunden voraus. 0.9.26: mit kommenden Fixkacheln. */
function vorschauAlle(jetzt = Date.now()) {
  const v = {};
  for (const g of generatoren) {
    let liste = [];
    if (g.lauf) { try { liste = laufVorschau(g.lauf, jetzt, jetzt + 36 * 3600e3); } catch (e) { liste = []; } }
    const nr = parseInt(g.einst.nr, 10);
    for (const f of fixKommendFuer(nr, jetzt)) for (const p of f.prog) liste.push({ code: p.code, name: p.name, von: p.von, bis: p.bis, fix: p.fix });
    liste.sort((a, b) => a.von - b.von);
    if (liste.length) v[nr] = liste.slice(0, 120);
  }
  return v;
}
/** 0.9.16: gleich = gleiche Programme, Zeiten höchstens 90 s verschoben (sonst schriebe ein Lauf jede Minute neu). */
function vorschauGleich(a, b) {
  const ka = Object.keys(a || {}), kb = Object.keys(b || {});
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    const x = a[k], y = b && b[k];
    if (!y || x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (x[i].code !== y[i].code || Math.abs(x[i].von - y[i].von) > 90e3 || Math.abs(x[i].bis - y[i].bis) > 90e3) return false;
  }
  return true;
}
/** 0.9.16: jede Minute: Vorschau anders als geschrieben (Liste geändert, gestoppt, gestartet) oder 20 Min alt -> Laufbuch neu schreiben. */
setInterval(() => {
  if (!laufbuch.handle) return;
  const v = vorschauAlle();
  if (!vorschauGleich(v, laufbuch.vorschau) || (Object.keys(v).length && Date.now() - (laufbuch.vorschauT || 0) > 20 * 60e3)) laufbuchBald();
}, 60e3);
const zwei = (n) => String(n).padStart(2, '0');
const nurUhr = (ms) => { const d = new Date(ms); return `${zwei(d.getHours())}.${zwei(d.getMinutes())}\u00a0Uhr`; };   // 0.9.43: «21.09 Uhr»
const gleicherTag = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
/** 0.9.36: Tagestrenner im Ablauf – «Heute · Donnerstag 19.11.», «Morgen · Freitag 20.11.», sonst «Samstag 21.11.». */
function tagName(ms) {
  const d = new Date(ms), h = new Date(), tage = Math.round((new Date(d.toDateString()) - new Date(h.toDateString())) / 864e5);
  const n = fmtTag(ms);   // 0.9.43: mit Jahr, «Sonntag 22.11.26»
  return tage === 0 ? `Heute · ${n}` : tage === 1 ? `Morgen · ${n}` : tage === -1 ? `Gestern · ${n}` : n;
}
/** 0.9.33: «Donnerstag 19.11.26» (wie in der Zeile «Start um … Uhr am …» der Vorschau). */
const fmtTag = (ms) => { const d = new Date(ms); return `${WOCHENTAGE[d.getDay()]} ${zwei(d.getDate())}.${zwei(d.getMonth() + 1)}.${zwei(d.getFullYear() % 100)}`; };
const fmtStart = (ms) => `${nurUhr(ms)} am ${fmtTag(ms)}`;   // 0.9.43: «21.00 Uhr am Sonntag 22.11.26»

/** Peptid-Liste (peptide.js): pp-Nummer -> [Spooky2-Name, Deutsch]. */
const PEPTIDE = self.RADIX_PEPTIDE || null;

/** Preset mit eigenen Programmen im Katalog suchen (Gross/klein, ’ = ', Akzente egal). Rückgabe: PresetName oder null. */
const vergleich = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘`´]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
let presetIndex = null, presetIndexFuer = null;
function findePreset(name) {
  if (!daten.geladen) return null;
  if (presetIndexFuer !== daten.katalog) {
    presetIndex = new Map(); presetIndexFuer = daten.katalog;
    for (const p of daten.katalog.values()) if (p.PresetName && String(p.Loaded_Frequencies || '').trim()) { const k = vergleich(p.PresetName); if (!presetIndex.has(k)) presetIndex.set(k, p.PresetName); }
  }
  return presetIndex.get(vergleich(name)) || null;
}

/** Zeile = Name eines Spooky2-Presets mit eigenen Programmen (z. B. Peptid «Adenoiditis (R)»)? Rückgabe: Preset-Name oder null. */
function presetMitProgrammen(zeile) {
  const t = K.sauber(zeile).replace(/\s+/g, ' ').trim();
  if (!t || !/\(r\)/i.test(t)) return null;
  return findePreset(t);
}

/** Dual-Markierung in der Programmliste und Dual-Variante eines Presets («Killing (R) - JW» -> «Killing (Dual) (R) - JW»). */
const DUAL_MARKE = /\[dual\]/i, DUAL_WEG = /\s*\[dual\]\s*/ig;
/** 0.9.9: «[Handy]» am Zeilenende = kam per Handy-Auftrag von Claude; der Programmstart kommt ins Laufbuch (auch ohne Endlosschleife).
 *  0.9.13: neu «↻» wie in der Kontrollapp (Markus: «es steht nur die nummer und handy»); «[Handy]» gilt weiter (ältere Listen). */
const HANDY_MARKE = /\[handy\]|\u21bb/i, HANDY_WEG = /\s*(?:\[handy\]|\u21bb)\s*/ig, HANDY_ZEICHEN = '  \u21bb';
/**
 * 0.9.20 (Markus 09.11.2026, Gen 1: pr2256 per «→ RADIX» in die Woche mit 7 Durchläufen – «es hängt unten dran anstelle von jetzt
 * starten können»; dazu kam alles Angehängte in JEDEM Durchlauf wieder): «[1×]» am Zeilenende = läuft nur in diesem Durchlauf.
 * Bekommen Zeilen von «→ RADIX» und Handy-Aufträgen, wenn die Liste mehr als einmal läuft. Beginnt der nächste Durchlauf,
 * nimmt RADIX sie aus der Liste (Protokoll «… 1× gelaufen, aus der Liste genommen»).
 */
const EINMAL_MARKE = /\[1\s*[×x]\]/i, EINMAL_WEG = /\s*\[1\s*[×x]\]\s*/ig, EINMAL_ZEICHEN = '  [1×]';
/**
 * 0.9.13 (Markus 08.11.2026: «da sehe ich nicht gleich was es ist und muss in der kontroll app nachschauen»): Steht in einer Zeile
 * eines Handy-Auftrags nur die Nummer (pr0532 NF, pp0555, pa15), kommt der Name dazu – aus der Finder-Kachel bzw. der Peptid-Liste,
 * wie bei den Zeilen aus dem Kontrollblatt. Zeilen mit Text, Zeitmarken und loop bleiben, wie sie sind.
 */
function handyMitName(z) {
  // 0.9.35 (Markus 19.11.2026: bei «pr2274 NF [Dual]» stand nur die Nummer): «[Dual]» abnehmen, Namen setzen, wieder anhängen
  if (DUAL_MARKE.test(String(z || ''))) { const o = String(z).replace(DUAL_WEG, ' ').trim(), n = handyMitName(o); return n !== o ? `${n}  [Dual]` : String(z || '').trim(); }
  const t = String(z || '').trim();
  const m = /^((?:pr|pp)\s?\d{1,4}|(?:pa|sm)\s?\d{2})(?:\s+(NF|HF))?$/i.exec(t);
  if (!m) return t;
  const d = K.deuteListenZeile(t, daten.finder, PEPTIDE);
  if (!d || d.art === 'fehler') return t;
  let name = '';
  if (d.art === 'peptid') name = `${d.deutsch || d.spooky2} – Peptid`;
  else if (d.art === 'finder' && d.programm) name = String(d.programm.name || '').replace(/^(pa|sm)\d{2}\s+/i, '');
  return name ? `${d.code}  ${name}` : t;
}
function dualPreset(name) {
  if (/\(dual\)/i.test(name)) return name;
  const d = String(name).replace(/\s*\(R\)/i, ' (Dual) (R)');
  return d !== name && daten.katalog.has(d.toLowerCase()) ? d : null;
}

/** Programmliste einer Karte vorbereiten: Programme deuten, Presets zuordnen, gemeinsamen Ablauf bauen. */
function bereiteListeVor(text, standardPreset) {
  const items = [], loopOhne = [];
  let loop = 0;                                                       // 0.8.1: «loop-10» wartet auf das Programm darunter
  const nimm = (it) => {
    if (loop > 1) for (let i = 1; i <= loop; i++) items.push({ ...it, lauf: i, laeufe: loop });
    else items.push(it);
    loop = 0;
  };
  String(text || '').split('\n').forEach((zeile, zeilenNr) => {
    const handy = HANDY_MARKE.test(zeile);                            // 0.9.9
    if (handy) zeile = zeile.replace(HANDY_WEG, ' ').trimEnd();
    const einmal = EINMAL_MARKE.test(zeile);                          // 0.9.20
    if (einmal) zeile = zeile.replace(EINMAL_WEG, ' ').trimEnd();
    const lp = K.loopmarke(zeile);
    if (lp) { if (loop) loopOhne.push(loop); loop = lp; return; }
    const um = deuteZeitmarke(zeile);
    if (um) { if (loop) { loopOhne.push(loop); loop = 0; } items.push({ zeile: zeile.trim(), zeilenNr, r: { art: 'zeit', um, am: K.markenDatum(zeile) }, einmal, fehler: '' }); return; }
    const dual = DUAL_MARKE.test(zeile);                              // 0.6.9: «[Dual]» am Zeilenende = Dual-Variante des Presets
    const pn = presetMitProgrammen(zeile);                            // 0.7.0: Name eines Spooky2-Presets («Adenoiditis (R)») -> seine Programme
    if (pn) { nimm({ zeile: zeile.trim(), zeilenNr, r: { art: 'preset', name: pn }, dual: false, handy, einmal, fehler: '' }); return; }
    let r = K.deuteListenZeile(dual ? zeile.replace(DUAL_WEG, ' ').trim() : zeile, daten.finder, PEPTIDE);
    if (r && r.art === 'peptid') {                                    // 0.7.1: pp-Nummer -> JW_Peptides-Preset «<Name> (R)» aus dem Spooky2-Ordner
      const name = daten.geladen ? findePreset(`${r.spooky2} (R)`) : null;
      r = name ? { art: 'preset', name, code: r.code, titel: r.deutsch ? `${r.deutsch} (${r.spooky2})` : r.spooky2 }
        : { art: 'fehler', text: daten.geladen ? `${r.code}: Peptid-Preset «${r.spooky2} (R)» nicht im Spooky2-Ordner` : 'Spooky2-Ordner noch nicht gewählt', code: r.code, titel: r.deutsch || r.spooky2 };
    }
    if (r) nimm({ zeile: zeile.trim(), zeilenNr, r, dual: r.art === 'preset' ? false : dual, handy, einmal, fehler: r.art === 'fehler' ? r.text : '' });
  });
  if (loop) loopOhne.push(loop);
  // Preset je Programm: Finder-Kachel; Schumann immer Healing (0.9.30); Pause übernimmt das Preset davor (sonst danach); eigene Zeilen das Karten-Preset
  const std = standardPreset || STD_PRESET;
  const grund = (it) => it.r.art === 'finder' && it.r.programm.art === 'sm' ? SCHUMANN_PRESET : it.r.art === 'finder' && it.r.programm.art === 'pr' ? it.r.programm.preset : it.r.art === 'zeile' ? std : it.r.art === 'preset' ? it.r.name : null;
  const eigenes = (it) => { const g = grund(it); return g && it.dual ? dualPreset(g) || g : g; };
  for (const it of items) if (!it.fehler && it.dual && grund(it) && !dualPreset(grund(it))) it.fehler = `Zu «${grund(it)}» gibt es kein Dual-Preset`;
  let letztes = null;
  for (const it of items) { if (it.fehler) continue; it.preset = eigenes(it) || letztes; if (eigenes(it)) letztes = it.preset; }
  for (let i = items.length - 1, naechstes = null; i >= 0; i--) { const it = items[i]; if (it.fehler) continue; if (!it.preset) it.preset = naechstes; if (eigenes(it)) naechstes = it.preset; }
  for (const it of items) if (!it.fehler && !it.preset) it.preset = std;

  const einst = [], einstIndex = new Map(), schritte = [], warnungen = [];
  items.forEach((it, pi) => {
    if (it.r.art === 'zeit') {                                   // Zeitmarke: wartender Schritt ohne feste Dauer
      it.code = '⏰'; it.name = `Start um ${it.r.um}`; it.sek = 0; it.warnungen = [];
      it.start = schritte.length;
      schritte.push({ sek: 0, pause: true, marke: true, um: it.r.um, am: it.r.am, ei: null, pi });
      it.ende = schritte.length;
      return;
    }
    const p = it.r.art === 'finder' ? it.r.programm : null;
    it.code = p ? p.code : it.r.code ? it.r.code : it.r.art === 'zeile' ? 'Zeile' : it.r.art === 'preset' ? 'Preset' : '?';
    it.name = p ? p.name.replace(/^(pa|sm)\d{2}\s+/i, '') : it.r.titel ? it.r.titel : it.r.art === 'zeile' ? it.r.zeile : it.r.art === 'preset' ? it.r.name : it.zeile;
    if (it.laeufe) it.name += ` · Lauf ${it.lauf}/${it.laeufe}`;      // 0.8.1
    if (it.fehler) return;
    if (!daten.geladen) { it.fehler = 'Spooky2-Ordner noch nicht gewählt'; return; }
    const roh = daten.katalog.get(it.preset.toLowerCase());
    if (!roh) { it.fehler = `Preset «${it.preset}» nicht gefunden`; return; }
    if (!einstIndex.has(it.preset)) {
      const { preset, fehlt } = K.loeseBasis(roh, daten.katalog);
      const e = K.einstellungen(preset);
      const w = [...e.warnungen];
      if (fehlt) w.unshift(`Basis-Preset fehlt: ${fehlt}`);
      for (const welle of [e.out1.welle, e.out2.welle]) if (welle && !K.findeWelle(daten.wellen, welle.datei)) w.push(`Wellenform «${welle.datei}» fehlt im Ordner Waveforms`);
      einstIndex.set(it.preset, einst.length);
      einst.push({ key: it.preset, e, roh: preset, warnungen: w });
    }
    const ei = einstIndex.get(it.preset), ein = einst[ei];
    it.wobble = p && p.wobbleProzent ? K.wobbleAus(p.wobbleProzent, ein.roh) : ein.e.wobble;
    const programme = it.r.art === 'preset' ? K.programmeAusPreset(ein.roh)
      : [{ name: it.code, eintraege: K.leseFrequenzzeile(p ? p.zeile : it.r.zeile, p ? p.dwell : K.STANDARD_DWELL) }];
    if (programme.some(pr => pr.eintraege.some(x => x.art === 'verschluesselt'))) { it.fehler = `${it.code}: Preset-Datei ist verschlüsselt, RADIX kann sie nicht abspielen`; return; }   // 0.8.2: sonst liefen nur die Pausen
    const plan = K.erstellePlan(ein.e, programme, { wobble: it.wobble, zeitfest: !!(p && /^(pa|sm)\d/i.test(p.code)) });   // 0.9.7
    if (it.r.art === 'preset' && !programme.length) it.fehler = `Preset «${it.r.name}» enthält keine Programme`;
    it.sek = plan.gesamtSek;
    it.warnungen = [...new Set([...ein.warnungen, ...plan.warnungen])];
    if (it.warnungen.some(x => NICHT_UNTERSTUETZT.test(x))) it.fehler = it.warnungen.filter(x => NICHT_UNTERSTUETZT.test(x)).join(' · ');
    it.start = schritte.length;
    for (const s of plan.schritte) schritte.push({ ...s, ei, pi });
    it.ende = schritte.length;
  });
  for (const it of items) if (it.fehler && (!it.lauf || it.lauf === 1)) warnungen.push(`${it.code !== '?' ? it.code : it.zeile.slice(0, 30)}: ${it.fehler}`);
  for (const n of loopOhne) warnungen.push(`loop-${n}: darunter steht kein Programm`);
  // Leere Liste ist kein Fehler (keine rote Meldung), Start bleibt aber gesperrt – die Zusammenfassung sagt «Liste leer»
  if (items.length && !schritte.some(s => !s.pause) && !warnungen.length) warnungen.push('Keine abspielbaren Frequenzen');
  else if (schritte.length && schritte[schritte.length - 1].marke) warnungen.push('Nach der letzten Zeitmarke steht kein Programm');
  const blockiert = warnungen.length > 0 || !items.length;
  return { items, einst, plan: { schritte, gesamtSek: schritte.reduce((a, s) => a + s.sek, 0) }, warnungen, blockiert };
}

// ------------------------------------------------------------------ Farbe je Programm (0.7.6)
/** k = Killing (rot), h = Healing/übrige (blau), m = Preset-Programm, z. B. Peptid (grün), v = MW-Programm aus dem Finder (violett, 0.9.6). Gilt für Leiste, Preset-Anzeige,
 *  Laufschrift und Vorschau. it = Eintrag der Programmliste, e = Einstellungen des Presets, s = laufender Schritt. */
function farbArt(it, e, s) {
  if (it && it.r && it.r.art === 'preset') return 'm';                       // Peptide und andere Preset-Programme grün
  if ((s && s.mw) || (e && e.mwFaktor > 0)) return 'v';                      // 0.9.6 (Markus 06.11.2026): MW violett wie in Finder und Kontrollapp
  return /killing/i.test((e && e.name) || (it && it.preset) || '') ? 'k' : 'h';
}

// ------------------------------------------------------------------ Generator
const generatoren = [];
// Einstellungen gehören zur Generator-Nummer (= Kontrollblatt), nicht zum COM-Anschluss: nach einem Neustart kann Windows
// die Anschlüsse anders verteilen. Dann mit «Testen» prüfen und die Nummer korrigieren – Programmliste und Kunde wandern mit.
function ladeSpeicher() {
  const s = lade(SPEICHER, null);
  if (s && s.gen) return s;
  const neu = { zuordnung: [], gen: {} };
  lade('gs-generatoren-v1', []).forEach((g, i) => { const nr = String(g.nr ?? i + 1); neu.zuordnung[i] = nr; neu.gen[nr] = g; });   // aus 0.1–0.3
  return neu;
}
let speicher = ladeSpeicher();
const speichereAlle = () => {
  for (const g of generatoren) speicher.gen[g.einst.nr] = g.daten();
  // Zuordnung Anschluss -> Nummer: nur die Plätze der vorhandenen Generatoren überschreiben. Beim Start kommen die Anschlüsse
  // einzeln dazu – vorher wurde hier nach dem ersten alles Weitere abgeschnitten und die Nummern verrutschten bei jedem Neuladen.
  if (modus === 'chrome') {
    const z = Array.isArray(speicher.zuordnung) ? [...speicher.zuordnung] : [];
    generatoren.forEach((g, i) => { z[i] = g.einst.nr; });
    speicher.zuordnung = z;
  } else {
    // Brücke: Nummer pro Steckplatz. Jede Nummer nur einmal – ein nicht eingesteckter Steckplatz gibt sie an den ab, der sie jetzt hat.
    const orte = speicher.orte || {}, jetzt = generatoren.filter(g => g.leitung.schluessel);
    for (const g of jetzt) for (const [k, v] of Object.entries(orte)) if (v === g.einst.nr && k !== g.leitung.schluessel) delete orte[k];
    for (const g of jetzt) orte[g.leitung.schluessel] = g.einst.nr;
    speicher.orte = orte;
  }
  speichere(SPEICHER, speicher);
};

class Generator {
  constructor(port, index) {
    this.leitung = port instanceof Leitung ? port : new Leitung(port);
    this.index = index;
    const belegt = (n) => generatoren.some(g => g.einst.nr === String(n));
    let nr = speicher.zuordnung[index];
    if (this.leitung.p) {                                                     // Brücke: Nummer gehört zum Steckplatz
      const orte = speicher.orte || {}, gemerkt = orte[this.leitung.schluessel];
      const fremd = (n) => Object.entries(orte).some(([k, v]) => v === String(n) && k !== this.leitung.schluessel && !generatoren.some(g => g.leitung.schluessel === k) && bruecke.leitungen.has(k));
      nr = gemerkt != null ? gemerkt : (this.leitung.p.nr != null && !fremd(this.leitung.p.nr) && !Object.values(orte).includes(String(this.leitung.p.nr)) ? this.leitung.p.nr : null);
      if (nr == null) { let n = 1; while (belegt(n) || Object.values(orte).includes(String(n))) n++; nr = n; }
    }
    if (nr == null || belegt(nr)) { nr = index + 1; while (belegt(nr)) nr++; }
    this.lauf = null;                                                       // laufender Ablauf
    this.ladeEinst(String(nr));
    this.protokoll = [];
    this.neue = [];
    this.verbunden = false;                                                 // Generator hat auf einen Befehl geantwortet
    this.aus = false;                                                       // antwortet nicht / USB weg: ausgeschaltet (Leiste blass, nicht rot)
    this.laufFehler = false;                                                // Lauf mit Fehler abgebrochen: bleibt rot, bis er wieder verbunden ist
    this.verbindet = null;                                                  // laufende Verbindungsprüfung (Promise)
    this.baueKarte();
  }

  /** Verbindungszustand im Chip neben dem Namen: ✓ verbunden, … prüft, ✗ keine Verbindung. */
  zeigeVerbindung(art, text = '') {
    if (art === 'ok') { this.aus = false; this.laufFehler = false; }
    else if (art === 'fehler') this.aus = text === 'keine Antwort' || text === 'getrennt';
    const c = $('.chip', this.karte);
    c.textContent = `${this.chipTyp} ${art === 'ok' ? '✓' : art === 'pruefe' ? '…' : '✗'}${text ? ' ' + text : ''}`;
    c.className = 'chip ' + art;
    if (this.leitung.p) c.title = `${this.leitung.p.com} · USB-Steckplatz ${this.leitung.p.ort || '?'}\nDie Generator-Nummer gehört zu diesem Steckplatz.`;
  }

  /**
   * Verbindung herstellen und prüfen: Anschluss öffnen, beide Ausgänge aus (harmlos, der Generator muss mit «ok» antworten).
   * Antwortet er nicht: Anschluss schliessen und neu öffnen, dann andere Baudraten versuchen (falls ein Gerätetyp anders spricht).
   * Rückgabe true/false; bei Fehler steht der Grund im Status der Karte.
   */
  /** GeneratorX Pro (CH342)? Dann bleibt der Anschluss für Spooky2 frei. */
  get gx() { return istGX(this.leitung.port); }
  get chipTyp() { if (this.leitung.p) return this.leitung.p.com; const i = this.leitung.port.getInfo(); return this.gx ? 'GX Pro' : i.usbVendorId === 0x1a86 ? 'CH340' : i.usbVendorId === 0x10c4 ? 'CP210x' : 'USB'; }
  /** GX-Karte ohne offenen Anschluss: RADIX öffnet ihn erst bei Start oder Testen und gibt ihn nach dem Stopp wieder frei. */
  zeigeGX(nurChip = false) {
    const c = $('.chip', this.karte);
    c.textContent = this.leitung.p ? `${this.leitung.p.com} · GX Pro` : 'GX Pro'; c.className = 'chip gx';
    c.title = `GeneratorX Pro${this.leitung.p ? ` an ${this.leitung.p.com}, USB-Steckplatz ${this.leitung.p.ort || '?'}` : ''}. RADIX öffnet den Anschluss erst bei Start oder Testen und gibt ihn nach dem Stopp wieder frei. Nach Strom aus/ein muss Spooky2 den GX einmal freischalten (starten und schliessen).`;
    if (!nurChip && !this.lauf && !this.imTest) this.setzeStatus('GeneratorX Pro – bereit. RADIX verbindet beim Start (Anschluss bis dahin frei). Nach Strom aus/ein am GX: einmal Spooky2 starten und schliessen.', 'gx');
  }
  /**
   * GX verbinden: Anschluss mit 115200 öffnen, Ausgänge aus (muss «:ok» geben, sonst ist er gesperrt), Grundstellung wie Spooky2.
   * Rückgabe true/false; Grund in this.gxGrund und im Status.
   */
  async verbindeGX() {
    const L = this.leitung, G = K.GX;
    const fehler = (text, chip) => {
      this.verbunden = false; this.gxGrund = text;
      this.zeigeVerbindung('fehler', chip); this.log(text); if (!this.lauf) this.setzeStatus(text, 'fehler');
      return false;
    };
    L.gx = true; L.frei = 0; L.melde = (t) => this.log(t);
    try { await L.oeffne(G.BAUD); } catch (e) { return fehler(`GX Pro: Anschluss lässt sich nicht öffnen (${e.message}). Spooky2 ganz geschlossen?`, 'belegt'); }
    try { await L.sende(G.ausgaenge(0, 0), 1500); }
    catch (e) {
      try { await L.schliesse(); } catch (x) { /* schon zu */ }
      return /:err/.test(e.message) ? fehler(GX_GESPERRT, 'gesperrt') : fehler(`GX Pro antwortet nicht (${e.message}). Eingeschaltet? USB-Kabel?`, 'keine Antwort');
    }
    await this.sende(G.grundstellung());
    this.verbunden = true; this.gxGrund = '';
    this.zeigeVerbindung('ok', 'GX Pro');
    this.log('GX Pro verbunden (freigeschaltet)');
    return true;
  }
  verbinde(leise = false) {
    if (this.gx) { this.verbunden = false; this.zeigeGX(); return Promise.resolve(false); }
    if (this.verbindet) return this.verbindet;
    this.verbindet = (async () => {
      const L = this.leitung, vorher = this.verbunden;
      // 0.9.51 (Brücke 12.12.2026: 3600 Windows-Listen und 1200 Öffnen pro 10 Min, Speicher +300 MB/h): ausgeschaltete Generatoren
      // (12, 17, 18, 21, 22) wurden alle 15 s mit 6 Baudraten neu geöffnet. Der stille Versuch im Takt fragt jetzt nur noch auf der
      // bisherigen Baudrate am offenen Anschluss; jedes 5. Mal einmal neu öffnen. Volle Suche wie bisher beim Start, «Testen», Einstecken.
      const sparsam = leise === 'takt' && !vorher && (this.leiseFehl || 0) > 0;   // nur der Takt, nicht Zuordnen
      this.zeigeVerbindung('pruefe', 'prüft');
      const probe = async (baud, timeout) => {
        await L.oeffne(baud);
        await L.sende(K.Befehl.ausgang(0, false), timeout);
        await L.sende(K.Befehl.ausgang(1, false), timeout);
      };
      let grund = '', belegt = false;
      const versuche = sparsam ? (this.leiseFehl % 5 === 0 ? [[L.baud, 1500, false], [L.baud, 1500, true]] : [[L.baud, 1500, false]])
        : [[L.baud, 1500, false], [L.baud, 1500, true], ...BAUDRATEN.filter(b => b !== L.baud).map(b => [b, 700, true])];
      for (const [baud, timeout, neu] of versuche) {
        try {
          if (neu) { await L.schliesse(); await new Promise(r => setTimeout(r, 300)); }
          try { await L.oeffne(baud); } catch (e) { belegt = true; grund = e.message || String(e); break; }   // Öffnen scheitert: Baudrate egal
          await probe(baud, timeout);
          this.verbunden = true; this.leiseFehl = 0;
          this.zeigeVerbindung('ok', baud === BAUDRATEN[0] ? '' : `${baud} Baud`);
          if (!vorher || baud !== BAUDRATEN[0]) this.log(`Verbunden${baud === BAUDRATEN[0] ? '' : ` mit ${baud} Baud (anders als Spooky2 XM)`}`);
          if (!this.lauf && $('.status', this.karte).classList.contains('fehler')) this.setzeStatus('Verbunden – bereit');
          return true;
        } catch (e) { if (!grund) grund = e.message || String(e); }
      }
      // 0.9.51 (Markus 12.12.2026: USB von 12, 17, 18, 21, 22 fast gleichzeitig gezogen, nur 17 und 22 orange «Störung»): wurde der
      // Anschluss mitten im Versuch ausgesteckt, scheiterte das nächste Öffnen («nicht da») und das zählte als «belegt». Ausgesteckt = aus.
      if (L.weg) {
        this.verbunden = false;
        this.zeigeVerbindung('fehler', 'getrennt');
        if (!this.lauf) this.setzeStatus(`${(L.p && L.p.com) || 'Anschluss'} ausgesteckt oder ohne Strom – verbindet von selbst, sobald er wieder da ist.`, 'fehler');
        return false;
      }
      if (!sparsam || !L.offen) { try { await L.schliesse(); await L.oeffne(BAUDRATEN[0]); } catch (e) { /* bleibt zu */ } }   // 0.9.51: sparsam: offen lassen
      if (leise === 'takt') this.leiseFehl = (this.leiseFehl || 0) + 1;
      this.verbunden = false;
      this.zeigeVerbindung('fehler', belegt ? 'belegt' : 'keine Antwort');
      const text = belegt
        ? `Keine Verbindung: Anschluss belegt (${grund}). Spooky2 ganz geschlossen? Zweites RADIX-Fenster offen?`
        : `Keine Verbindung: Generator ${grund === 'keine Antwort' ? 'antwortet nicht' : grund} (auch nach Neu-Öffnen und mit anderen Baudraten). Generator eingeschaltet (Netzteil)? USB-Kabel/Hub?`;
      if (!leise || vorher || !$('.status', this.karte).classList.contains('fehler')) { if (!this.lauf) this.setzeStatus(text, 'fehler'); this.log(text); }
      return false;
    })();
    this.verbindet.finally(() => { this.verbindet = null; });
    return this.verbindet;
  }
  /** Einstellungen der Generator-Nummer laden (gespeichert unter dieser Nummer). */
  ladeEinst(nr) {
    const g = speicher.gen[nr] || {};
    // Übernahme aus Version 0.1/0.2: Preset + Frequenzzeile
    this.einst = { nr, liste: g.liste ?? g.zeile ?? '', standardPreset: g.standardPreset ?? g.preset ?? '', durchlaeufe: g.durchlaeufe ?? 1, startUm: g.startUm || '', auto: g.auto ?? true };
    this.uebernommen = g.uebernommen || null;                              // { blatt, datum, anzahl } – bereits übernommene Einträge der heutigen Zeile
    this.geleert = g.geleert || null;                                      // { blatt, datum, anzahl } – beim Leeren: was bis dahin in der Zeile stand, gilt als erledigt
    this.uebernommenMorgen = g.uebernommenMorgen || null;                  // 0.6.8: { blatt, datum (von morgen), anzahl, marke } – Zeile von morgen
    this.fortsetzen = g.lauf && g.lauf.liste === this.einst.liste ? g.lauf : null;   // gespeicherter Stand nach Neuladen
    this.zuletzt = g.zuletzt || null;                                      // 0.9.46: Zeitplan des zuletzt gestoppten Laufs { liste, marken, t }
  }
  /** Felder der Karte mit den Einstellungen füllen. */
  zeigeEinst() {
    const k = this.karte;
    $('.nr', k).value = this.einst.nr;
    $('.liste', k).value = this.einst.liste;
    $('.preset', k).value = this.einst.standardPreset;
    $('.durchlaeufe', k).value = this.einst.durchlaeufe;
    $('.start-um', k).value = this.einst.startUm;
    $('.auto-cb', k).checked = this.einst.auto;
    $('.btn-weiter', k).hidden = !this.fortsetzen;
    this.aktualisiereKunde();
    this.pruefe();
    if (this.fortsetzen) this.setzeStatus(`Unterbrochen bei Schritt ${this.fortsetzen.schritt + 1}, Durchlauf ${this.fortsetzen.durchlauf}`, 'warnung');
    else this.setzeStatus('bereit');
  }
  /** Andere Nummer für diesen Anschluss; hat ein anderer Anschluss diese Nummer, werden die beiden getauscht. */
  wechsleNummer(neu) {
    const alt = this.einst.nr, feld = $('.nr', this.karte);
    neu = String(parseInt(neu, 10) || '');
    if (!neu || neu === alt) { feld.value = alt; return; }
    if (this.lauf) { feld.value = alt; this.setzeStatus('Nummer erst nach dem Stopp ändern', 'fehler'); return; }
    const anderer = generatoren.find(g => g !== this && g.einst.nr === neu);
    if (anderer && anderer.lauf) { feld.value = alt; this.setzeStatus(`Generator ${neu} läuft gerade – dort zuerst stoppen`, 'fehler'); return; }
    const imTest = [this.imTest, anderer && anderer.imTest];
    speichereAlle();                                  // Stand unter den bisherigen Nummern sichern
    this.ladeEinst(neu); this.zeigeEinst();
    this.log(`Nummer ${alt} → ${neu}`);
    if (anderer) { anderer.ladeEinst(alt); anderer.zeigeEinst(); anderer.log(`Nummer ${neu} → ${alt} (getauscht)`); anderer.setzeStatus(`Nummer getauscht: jetzt Generator ${alt} – mit «Testen» prüfen`, 'warnung'); }
    speichereAlle();
    this.setzeStatus(`Jetzt Generator ${neu}${anderer ? ` (getauscht mit ${alt})` : ''} – mit «Testen» prüfen`, 'warnung');
    if (gezeigt === this || gezeigt === anderer) zeige(gezeigt);
    if (imTest[0]) this.teste();                       // im Test: Display zeigt gleich die neue Nummer
    if (imTest[1]) anderer.teste();
  }
  daten() {
    const l = this.lauf;
    return { ...this.einst, uebernommen: this.uebernommen, uebernommenMorgen: this.uebernommenMorgen, geleert: this.geleert, lauf: l && l.status !== 'fertig' ? { schritt: l.schritt, tImSchritt: l.tImSchritt, durchlauf: l.durchlauf, status: l.status, startUm: l.startUmMs, liste: l.listeText, geloggt: l.geloggt || null, marken: markenSichern(l), t: Date.now(), gestartet: l.gestartet || null } : (this.fortsetzen || null), zuletzt: this.zuletzt || null };   // 0.9.46: gestartet, zuletzt   // 0.9.17: marken, t · 0.9.20: ungenutzter Stand bleibt (2. Neuladen)
  }
  /** Ganzes Protokoll in die Zwischenablage (zum Einfügen im Chat). */
  async kopiereProtokoll() {
    const knopf = $('.btn-kopieren', this.karte), text = `RADIX ${VERSION} · Generator ${this.einst.nr}\n` + this.protokoll.join('\n');
    try { await navigator.clipboard.writeText(text); knopf.textContent = 'Kopiert ✓'; }
    catch (e) {                                                   // ohne Zwischenablage-Recht: Text markieren, dann Strg+C
      const r = document.createRange(); r.selectNodeContents($('.protokoll pre', this.karte));
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); knopf.textContent = 'Markiert – Strg+C';
    }
    setTimeout(() => { knopf.textContent = 'Kopieren'; }, 2500);
  }
  log(text, art = '') {
    this.protokoll.push(`${jetzt()}  ${text}`);
    if (this.protokoll.length > 300) this.protokoll.shift();
    const el = $('.protokoll', this.karte);
    if (el.open) { el.querySelector('pre').textContent = this.protokoll.join('\n'); }
    if (art === 'fehler') this.setzeStatus(text, 'fehler');
  }
  baueKarte() {
    const k = document.getElementById('vorlage-generator').content.firstElementChild.cloneNode(true);
    this.karte = k;
    const info = this.leitung.port.getInfo();
    $('.chip', k).textContent = this.chipTyp;
    const nr = $('.nr', k);
    nr.onchange = () => this.wechsleNummer(nr.value.trim());
    $('.nr-zurueck', k).onclick = () => { const n = parseInt(this.einst.nr, 10) || 1; if (n > 1) this.wechsleNummer(String(n - 1)); };
    $('.nr-weiter', k).onclick = () => { const n = parseInt(this.einst.nr, 10) || 0; if (n < hoechsteNummer()) this.wechsleNummer(String(n + 1)); };
    const li = $('.liste', k);
    let warte = null;
    li.oninput = () => {
      clearTimeout(warte);
      if (this.lauf && this.lauf.plan.schritte[this.lauf.schritt]?.marke) return;   // 0.9.0: wartet er, startete halb Getipptes sofort – gilt erst beim Verlassen des Felds
      warte = setTimeout(() => this.setzeListe(li.value), 350);
    };
    li.onchange = () => { clearTimeout(warte); this.setzeListe(li.value); };
    li.addEventListener('scroll', () => this.zeigeBalken(), { passive: true });                       // 0.9.21
    li.addEventListener('input', () => this.zeigeBalken());
    if (window.ResizeObserver) new ResizeObserver(() => { this.zeigeBalken(); this.vorschauHoehe(); }).observe(li);
    $('.menue', k).addEventListener('toggle', () => this.vorschauHoehe());
    $('.wz-liste', k).addEventListener('toggle', () => { this.bildText = null; this.zeigeBalken(true); });   // 0.9.36
    li.onpaste = () => setTimeout(() => { const n = K.listeEingefuegt(li.value); if (n !== li.value) { li.value = n; clearTimeout(warte); this.setzeListe(n); } }, 0);   // 0.8.6
    const pr = $('.preset', k);
    pr.onchange = () => { this.einst.standardPreset = pr.value.trim(); speichereAlle(); this.pruefe(); };
    const du = $('.durchlaeufe', k);
    du.onchange = () => { this.einst.durchlaeufe = Math.max(0, parseInt(du.value, 10) || 0); du.value = this.einst.durchlaeufe; speichereAlle(); this.pruefe(); };
    const st = $('.start-um', k);
    st.onchange = () => { this.einst.startUm = st.value; speichereAlle(); };
    $('.btn-start', k).onclick = () => this.starte();
    $('.btn-stop', k).onclick = async () => { if (this.lauf) { await this.stoppe('gestoppt'); this.durchlaeufeZurueck(true); } else if (this.imTest) this.beendeTest(); };   // 0.9.18: Stopp setzt auch endlos (0) auf 1
    $('.btn-testen', k).onclick = () => this.imTest ? this.beendeTest() : this.teste();
    $('.btn-weiter', k).onclick = () => this.starte(this.fortsetzen);
    $('.btn-naechste-f', k).onclick = () => this.springe('frequenz');
    $('.btn-pause', k).onclick = () => this.pauseKnopf();   // 0.9.29
    $('.btn-naechstes-p', k).onclick = () => this.springe('programm');
    $('.btn-heute', k).onclick = () => this.uebernehmeHeute();
    $('.btn-leeren', k).onclick = () => this.leere();
    $('.btn-morgen', k).onclick = () => this.uebernehmeMorgen();
    $('.btn-anhaengen', k).onclick = () => this.haengeNeueAn();
    const au = $('.auto-cb', k);
    au.onchange = () => { this.einst.auto = au.checked; this.uebernommen = null; this.uebernommenMorgen = null; this.morgenErsterBlick = true; speichereAlle(); this.aktualisiereKunde(); };
    $('.vorschau', k).onclick = (ev) => {
      const d = ev.target.closest('button[data-dual]'); if (d) { this.schalteDual(+d.dataset.dual); return; }
      const b = ev.target.closest('button[data-z]'); if (b) { this.setzeVariante(+b.dataset.z, b.dataset.v); return; }
      if (ev.target.closest('button')) return;
      if (ev.target.closest('[data-war]')) { this.warOffen = !this.warOffen; this.warSprung = this.warOffen ? 'heute' : 'oben'; this.pruefe(); return; }   // 0.9.50: aufklappen springt zu heute
      // 0.9.31: «… weitere» zeigt alle Frequenzen des Programms; Programmzeile antippen klappt ihre Frequenzen auf/zu (immer nur eine offen)
      // 0.9.32: Programmzeile antippen = ihre Frequenzen rechts zeigen; nochmals = wieder das laufende
      const p = ev.target.closest('div.p.auf');
      if (p && !(getSelection() || '').toString()) {
        const pi = +p.dataset.pi, jetztOffen = this.fqWahl != null ? this.fqWahl : this.fqLaufPi;
        this.fqWahl = pi === jetztOffen ? null : pi; this.fqAlle = false;
        this.pruefe();
      }
    };
    $('.fq', k).onclick = (ev) => {
      if (ev.target.closest('[data-fq-alle]')) { this.fqAlle = !this.fqAlle; this.zeigeFrequenzen(true); return; }
      if (ev.target.closest('[data-fq-laufend]')) { this.fqWahl = null; this.fqAlle = false; this.pruefe(); }
    };
    $('.protokoll', k).ontoggle = () => { $('.protokoll pre', k).textContent = this.protokoll.join('\n'); };
    $('.btn-kopieren', k).onclick = () => this.kopiereProtokoll();
    $('.btn-gx-senden', k).onclick = () => this.gxEigene();
    $('.gx-befehl', k).onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); this.gxEigene(); } };
    $('#generatoren').appendChild(k);
    this.zeigeEinst();
  }
  /** Laufendes Preset gross im Kartenkopf (rot = Killing, blau = Healing, grün = Preset/Peptid, violett = MW); leer = Generator steht. */
  zeigePreset(name, wechsel = false, art = null) {
    const el = $('.preset-aktiv', this.karte);
    el.textContent = name ? (wechsel ? '→ ' : '') + name : '';
    el.className = 'preset-aktiv' + (name ? ' ' + (art || (/killing/i.test(name) ? 'k' : 'h')) : '') + (wechsel ? ' wechsel' : '');
    el.title = name ? (wechsel ? 'Generator wird umgestellt auf ' : 'Laufendes Preset: ') + name : '';
  }
  setzeStatus(text, art = '', zeile2 = '') {   // 0.9.4: zweite Zeile klein darunter (Frequenzen, Durchlauf, alles fertig)
    const s = $('.status', this.karte); s.textContent = text; s.className = 'status ' + art;
    if (zeile2) { const z = document.createElement('span'); z.className = 'status-2'; z.textContent = zeile2; s.appendChild(z); }
  }
  setzeListe(text) {
    if (text === this.einst.liste) return;
    if (this.lauf) {                                   // während dem Lauf: nur ab dem nächsten Programm änderbar
      const f = this.uebernimmImLauf(text);
      if (f) { $('.liste', this.karte).value = this.einst.liste; this.melde(f, 'fehler'); this.pruefe(); return; }
      this.einst.liste = text;
      speichereAlle(); this.pruefe(); this.aktualisiereKunde();
      return;
    }
    this.einst.liste = text;
    if (this.fortsetzen) { this.fortsetzen = null; $('.btn-weiter', this.karte).hidden = true; this.setzeStatus('bereit'); }
    speichereAlle(); this.pruefe(); this.aktualisiereKunde();
  }

  // ---------------------------------------------------------------- Kontrollblatt
  blatt() { const nr = parseInt(this.einst.nr, 10); return daten.kontrolle && Number.isFinite(nr) ? daten.kontrolle.blaetter[String(nr)] || null : null; }
  /** Ganze heutige Zeile des Kontrollblatts (für die Kopplung). */
  heuteAlle() { const b = this.blatt(); return b ? K.kontrolleHeute(b) : { eintraege: [], hinweis: '' }; }
  /** Zeile von morgen: { eintraege, hinweis, datum, marke } – marke = Zeitmarke zuoberst («um 06:00»), sonst ''. */
  morgenZeile() {
    const b = this.blatt(), d = new Date(); d.setDate(d.getDate() + 1);
    const m = b ? K.kontrolleHeute(b, d) : { eintraege: [], hinweis: '' };
    return { ...m, datum: K.datumText(d), marke: m.eintraege.length && m.eintraege[0].code === 'um' ? m.eintraege[0].zeile : '' };
  }
  /** 0.8.5: Stempel «→ RADIX» der Zeile von morgen. */
  morgenStempel() { const d = new Date(); d.setDate(d.getDate() + 1); return K.kontrolleSendeStempel(this.blatt(), d); }
  /** Heutige Zeile ohne das, was beim letzten «Leeren» schon drin stand (erledigt). */
  heute() {
    const h = this.heuteAlle(), g = this.geleert;
    if (g && g.blatt === parseInt(this.einst.nr, 10) && g.datum === K.datumText(new Date())) {
      const neu = g.gesehen ? K.kontrolleNeu(h.eintraege, g.gesehen).neu : h.eintraege.slice(Math.min(g.anzahl, h.eintraege.length));
      h.eintraege = K.kontrolleMitMarke(h.eintraege, neu, '', minutenJetzt());   // 0.8.6: Zeitmarke des Blocks kommt mit
    }
    return h;
  }
  /** 0.8.0: Stand «alles von heute ist übernommen» – behält, was früher schon gesehen wurde, auch wenn es gerade nicht in der Datei steht. */
  merkeHeute() {
    const nr = parseInt(this.einst.nr, 10), datum = K.datumText(new Date()), e = this.heuteAlle().eintraege, u = this.uebernommen;
    return { blatt: nr, datum, anzahl: e.length, gesehen: K.kontrolleNeu(e, u && u.blatt === nr && u.datum === datum ? u.gesehen : {}).gesehen, rxT: K.kontrolleSendeStempel(this.blatt()) };
  }
  /** 0.8.0: dasselbe für die Zeile von morgen. */
  merkeMorgen(m, marke) {
    const nr = parseInt(this.einst.nr, 10), u = this.uebernommenMorgen;
    return { blatt: nr, datum: m.datum, anzahl: m.eintraege.length, gesehen: K.kontrolleNeu(m.eintraege, u && u.blatt === nr && u.datum === m.datum ? u.gesehen : {}).gesehen, marke, rxT: this.morgenStempel() };
  }

  aktualisiereKunde() {
    const b = this.blatt();
    $('.kunde', this.karte).textContent = b && b.name ? b.name.trim() : '';
    $('.btn-heute', this.karte).disabled = !b || !!this.lauf;
    $('.btn-morgen', this.karte).disabled = !b;
    // Programme des Kunden zum Antippen
    const menue = $('.menue', this.karte), liste = $('.menue-liste', this.karte);
    const eintraege = b ? K.kontrolleEintraege(b.programme).filter(x => x.code !== 'um' && x.code !== 'loop') : [];
    menue.hidden = !eintraege.length;
    let html = '', sparte = null;
    eintraege.forEach((x, i) => {
      if (x.abschnitt !== sparte) { sparte = x.abschnitt; if (sparte) html += `<div class="sparte">${esc(sparte)}</div>`; }
      const varianten = x.code.startsWith('pr') && !x.variante && daten.finder && !daten.finder.programme.has(x.code) ? ['NF', 'HF'] : [x.variante || ''];
      const knoepfe = varianten.map(v => `<button class="ghost klein" data-i="${i}" data-v="${v}" title="An die Programmliste anhängen">+${v ? ' ' + v : ''}</button>`).join('');
      html += `<div class="eintrag"><code>${esc(x.code)}${x.variante ? ' ' + x.variante : ''}</code><span title="${esc(x.name)}">${esc(x.name)}</span><small>${esc(x.dauer)}</small>${knoepfe}</div>`;
    });
    liste.innerHTML = html;
    liste.onclick = (ev) => {
      const btn = ev.target.closest('button'); if (!btn) return;
      const x = eintraege[+btn.dataset.i], v = btn.dataset.v;
      const zeile = `${x.code}${v ? ' ' + v : ''}  ${x.name}`;
      this.fuegeZeilenAn([zeile]);
    };
    if (this.einst.auto) this.koppeln(); else this.pruefeNeue();
  }

  /**
   * Kopplung (0.8.5, Markus 03.11.2026: «besser wäre wenn ich bei jeder tageszeile einen an radix senden knopf hätte und der
   * sendeautomat nicht mehr ist»): Einträge der Tageszeile warten, bis in der Kontrollapp «→ RADIX» gedrückt wurde (days[n].rxT).
   * Dann geht das noch nicht Gesehene dieser Zeile auf diesen Generator und wird hinten an die Programmliste angehängt.
   * Gestartet wird von Hand (Start oder Startzeit); läuft er schon, kommt das Neue nach dem laufenden Programm dran.
   */
  koppeln() {
    $('.neu', this.karte).hidden = true;
    const b = this.blatt(), nr = parseInt(this.einst.nr, 10);
    if (!b || !daten.finder || !daten.geladen) return;            // erst wenn Finder und Spooky2-Ordner da sind
    const zeile = (x) => K.kontrolleZeile(x, b, daten.finder), codes = (z) => z.map(x => x.split(/\s{2,}|\t/)[0]).join(', ');
    const heute = K.datumText(new Date());
    let neuHeute = [], neuMorgen = [];
    // ---- heutige Zeile
    const h = this.heuteAlle();
    if (!h.hinweis) {
      let u = this.uebernommen;
      const gestern = this.uebernommenMorgen && this.uebernommenMorgen.blatt === nr && this.uebernommenMorgen.datum === heute ? this.uebernommenMorgen : null;
      let erster = false;
      if (!u || u.blatt !== nr) { u = { blatt: nr, datum: heute, anzahl: h.eintraege.length, gesehen: K.kontrolleGesehen(h.eintraege), rxT: K.kontrolleSendeStempel(b) }; erster = true; }   // erster Blick: Bestehendes nicht übernehmen
      else if (u.datum !== heute) u = { blatt: nr, datum: heute, anzahl: gestern ? gestern.anzahl : 0, gesehen: gestern ? gestern.gesehen || K.kontrolleGesehen(h.eintraege.slice(0, gestern.anzahl)) : {}, rxT: gestern ? gestern.rxT || 0 : 0, planIds: gestern && gestern.planIds ? { ...gestern.planIds } : {} };   // neuer Tag: neu ist, was nicht schon gestern als «morgen» kam
      else if (!u.gesehen) u.gesehen = K.kontrolleGesehen(h.eintraege.slice(0, u.anzahl));   // Stand von vor 0.8.0
      planGesehen(u, nr, erster);                                                            // 0.9.15
      const stempel = K.kontrolleSendeStempel(b);                                            // 0.8.5: nur nach «→ RADIX»
      if (stempel && stempel !== u.rxT) {
        const r = K.kontrolleNeu(h.eintraege, u.gesehen);                                    // 0.8.0: erkannt an Nummer + Uhrzeit, nicht gezählt
        neuHeute = r.neu;
        u.gesehen = r.gesehen;
        u.anzahl = h.eintraege.length;
        u.rxT = stempel;
      }
      this.uebernommen = u;
    }
    // ---- Zeile von morgen (0.6.8): kommt mit, sobald sie zuoberst eine Zeitmarke hat («um 6.00»)
    const m = this.morgenZeile();
    let um = this.uebernommenMorgen;
    if (!m.hinweis) {
      let ersterM = false;
      if (!um || um.blatt !== nr || um.datum !== m.datum) { ersterM = this.morgenErsterBlick; um = { blatt: nr, datum: m.datum, anzahl: this.morgenErsterBlick ? m.eintraege.length : 0, gesehen: this.morgenErsterBlick ? K.kontrolleGesehen(m.eintraege) : {}, marke: '', rxT: this.morgenErsterBlick ? this.morgenStempel() : 0 }; }
      else if (!um.gesehen) um.gesehen = K.kontrolleGesehen(m.eintraege.slice(0, um.anzahl));   // Stand von vor 0.8.0
      planGesehen(um, nr, ersterM);                                                          // 0.9.15
      this.morgenErsterBlick = false;
      if (m.eintraege.length < um.anzahl) um.anzahl = m.eintraege.length;
      const stempelM = this.morgenStempel();                                                 // 0.8.5: nur nach «→ RADIX»
      if (stempelM && stempelM !== um.rxT) {
        um.rxT = stempelM;
        const rm = K.kontrolleNeu(m.eintraege, um.gesehen);
        if (m.marke) {
          neuMorgen = rm.neu;
          um.gesehen = rm.gesehen; um.anzahl = m.eintraege.length; um.marke = m.marke;
        } else if (rm.neu.length) {                                                          // Kontrollapp sperrt das schon; nur zur Sicherheit
          this.melde(`Kontrollblatt morgen (${m.datum}): zuoberst eine Startzeit eintragen, z. B. «um 6.00», dann nochmals «→ RADIX» drücken`, 'fehler');
        }
      }
      this.uebernommenMorgen = um;
    }
    speichereAlle();
    if (!neuHeute.length && !neuMorgen.length) return;
    const gesendet = [];
    if (neuHeute.length) {
      // Heutiges gehört vor den Block von morgen (falls der schon in der Liste steht)
      const vor = um && um.marke && um.anzahl > neuMorgen.length ? um.marke : '';
      for (const g of K.kontrolleGruppen(h.eintraege, neuHeute)) {   // 0.9.0: die Stelle in der Tageszeile gilt auch in der Liste
        const zeilen = K.kontrolleMitMarke(h.eintraege, g.neu, K.kontrolleLetzteMarke(this.einst.liste, g.vor ? `um ${g.vor}` : vor), minutenJetzt()).map(zeile);   // 0.8.6
        // 0.9.20 (Markus 09.11.2026: «es hängt unten dran anstelle von jetzt starten können»): ohne eigene Zeitmarke und ohne Zeitmarke
        // darunter in der Tageszeile kommt das Neue vor die nächste Zeitmarke der Liste – wie ein Handy-Auftrag. Wartet der Lauf dort,
        // startet es sofort; steht die Liste (noch nicht gestartet) und beginnt mit einer Zeitmarke, kommt es zuoberst (Start = sofort).
        let naechste = g.vor, oben = false;
        if (!naechste && zeilen.length && !K.zeitmarke(zeilen[0])) {
          if (this.lauf && this.lauf.status !== 'wartet') naechste = this.naechsteMarke() || '';
          else if (!this.lauf) { const erste = this.einst.liste.split('\n').find(z => z.trim()) || ''; oben = !!K.zeitmarke(erste); }
        }
        this.log(`Vom Kontrollblatt ${nr} (heute): ${codes(zeilen)}`);
        this.fuegeZeilenAn(zeilen, vor, naechste, { einmal: true, oben });
        gesendet.push(...zeilen);
      }
    }
    if (neuMorgen.length) {
      const zeilen = K.kontrolleMitMarke(m.eintraege, neuMorgen, K.kontrolleLetzteMarke(this.einst.liste), -1).map(zeile);   // 0.8.6
      this.fuegeZeilenAn(K.morgenDatumSetzen(zeilen, m.datum, minutenJetzt()), '', '', { einmal: true });   // 0.9.20: nur einmal
      this.log(`Vom Kontrollblatt ${nr} (morgen ${m.datum}): ${codes(zeilen)}`);
      gesendet.push(...zeilen);
    }
    if (!this.lauf) this.melde(`Vom Kontrollblatt übernommen: ${codes(gesendet)} – mit Start (oder Startzeit) starten`, 'ok');
    springeZu(nr);                                                  // 0.6.7: Doppelklick in der KA zeigt gleich diesen Generator
  }

  /** Dual für eine Zeile ein/aus (Knopf «Dual» in der Vorschau): «[Dual]» am Zeilenende anhängen bzw. entfernen. */
  schalteDual(zeilenNr) {
    const zeilen = this.einst.liste.split('\n'), z = zeilen[zeilenNr];
    if (z == null) return;
    zeilen[zeilenNr] = DUAL_MARKE.test(z) ? z.replace(DUAL_WEG, ' ').trimEnd() : `${z.trimEnd()}  [Dual]`;
    const text = zeilen.join('\n');
    const vorher = this.einst.liste;
    this.setzeListe(text);
    if (this.einst.liste !== vorher) { const li = $('.liste', this.karte), top = li.scrollTop; li.value = text; li.scrollTop = top; this.zeigeBalken(); this.log(`${DUAL_MARKE.test(zeilen[zeilenNr]) ? 'Dual ein' : 'Dual aus'}: ${zeilen[zeilenNr].split(/\s{2,}|\t/)[0]}`); }
  }

  /** NF oder HF für eine Zeile der Programmliste festlegen (Knopf in der Vorschau). */
  setzeVariante(zeilenNr, v) {
    const zeilen = this.einst.liste.split('\n');
    const z = zeilen[zeilenNr];
    if (!z) return;
    // Ganze Zeile neu schreiben (Code + Name der Finder-Kachel): sonst gilt weiter die Angabe im Namen («… - NF (Hz)»)
    const m = z.match(/^\s*pr\s?(\d{1,4})\b/i);
    const code = m ? `pr${m[1].padStart(4, '0')} ${v}` : '';
    const p = code && daten.finder ? daten.finder.programme.get(code) : null;
    zeilen[zeilenNr] = (p ? `${code}  ${p.name.replace(/^(pa|sm)\d{2}\s+/i, '')}` : z.replace(/^(\s*pr\s?\d{1,4})\b/i, `$1 ${v}`).replace(DUAL_WEG, ' ').replace(HANDY_WEG, ' ').replace(EINMAL_WEG, ' ').trimEnd()) + (DUAL_MARKE.test(z) ? '  [Dual]' : '') + (HANDY_MARKE.test(z) ? HANDY_ZEICHEN : '') + (EINMAL_MARKE.test(z) ? EINMAL_ZEICHEN : '');
    const text = zeilen.join('\n');
    const li = $('.liste', this.karte), top = li.scrollTop;          // 0.9.35: Feld bleibt, wo es war
    li.value = text; li.scrollTop = top;
    this.setzeListe(text);
    li.scrollTop = top; this.zeigeBalken();
  }

  /** Einträge der heutigen Kontrollblatt-Zeile, die noch nicht in der Programmliste stehen. */
  pruefeNeue() {
    const box = $('.neu', this.karte);
    const { eintraege } = this.heute();
    const schluessel = (zeile) => { if (K.zeitmarke(zeile)) return `um ${K.zeitmarke(zeile)}`; const r = K.deuteListenZeile(zeile, daten.finder, PEPTIDE); return r && (r.art === 'finder' || r.art === 'peptid') ? r.code : K.sauber(zeile).split(/\s+/)[0].toLowerCase(); };
    const vorhanden = new Map();
    for (const z of this.einst.liste.split('\n')) { if (!z.trim()) continue; const s = schluessel(z); vorhanden.set(s, (vorhanden.get(s) || 0) + 1); }
    this.neue = [];
    const bl = this.blatt();
    for (const x of eintraege) {
      x.zeile = K.kontrolleZeile(x, bl, daten.finder);
      const s = schluessel(x.zeile);
      if (vorhanden.get(s)) vorhanden.set(s, vorhanden.get(s) - 1); else this.neue.push(x);
    }
    box.hidden = !this.neue.length;
    $('.neu-text', box).textContent = `Kontrollblatt heute: ${this.neue.length} neu – ${this.neue.map(x => x.code + (x.variante ? ' ' + x.variante : '')).join(', ')}`;
  }

  uebernehmeHeute() {
    const { eintraege, hinweis } = this.heute();
    if (!eintraege.length && !this.morgenZeile().marke) { this.setzeStatus(hinweis ? `Kontrollblatt: ${hinweis}` : this.geleert && this.heuteAlle().eintraege.length ? 'Kontrollblatt: seit dem Leeren nichts Neues eingetragen' : 'Kontrollblatt: heute noch kein Programm eingetragen', 'warnung'); return; }
    const b = this.blatt(), nr = parseInt(this.einst.nr, 10);
    const zeilen = eintraege.map(x => K.kontrolleZeile(x, b, daten.finder));
    const m = this.morgenZeile();                                     // 0.6.8: Zeile von morgen mit Startzeit zuoberst kommt mit
    if (!m.hinweis && m.marke) {
      zeilen.push(...K.morgenDatumSetzen(m.eintraege.map(x => K.kontrolleZeile(x, b, daten.finder)), m.datum, minutenJetzt()));
      this.uebernommenMorgen = this.merkeMorgen(m, m.marke);
    }
    this.uebernommen = this.merkeHeute();
    const text = zeilen.join('\n');
    $('.liste', this.karte).value = text;
    this.setzeListe(text);
    this.log(`Aus Kontrollblatt ${nr} übernommen: ${eintraege.length} Einträge von heute${m.marke ? `, ${m.eintraege.length} von morgen (${m.datum})` : ''}`);
  }

  /**
   * Zeile von morgen aus dem Kontrollblatt anhängen, mit Zeitmarke davor (auch während dem Lauf). Die Uhrzeit kommt aus dem
   * Feld «Start um» (zuerst eintragen); danach wird das Feld geleert, damit «Start» das Programm davor sofort startet.
   */
  uebernehmeMorgen() {
    const b = this.blatt();
    if (!b) return;
    const morgen = new Date(); morgen.setDate(morgen.getDate() + 1);
    const tag = K.datumText(morgen);
    const mz = this.morgenZeile();
    if (!mz.hinweis && mz.marke) {                                     // 0.6.8: Startzeit steht schon in der Zeile von morgen
      const zeilen = K.morgenDatumSetzen(mz.eintraege.map(x => K.kontrolleZeile(x, b, daten.finder)), tag, minutenJetzt());
      this.fuegeZeilenAn(zeilen);
      this.uebernommenMorgen = this.merkeMorgen(mz, mz.marke);
      speichereAlle();
      this.log(`Morgen ${tag} aus Kontrollblatt ${parseInt(this.einst.nr, 10)}: ${zeilen.length - 1} Programme ab ${mz.marke.slice(3)}`);
      this.melde(`Morgen (${tag}): ab ${mz.marke.slice(3)} angehängt${this.lauf ? '' : ' – jetzt Start drücken'}`, 'ok');
      return;
    }
    const um = this.einst.startUm;
    if (!um) { this.melde('Zuerst unten bei «Start um» die Startzeit für morgen eintragen, dann «Morgen aus Kontrollblatt»', 'fehler'); $('.start-um', this.karte).focus(); return; }
    const { eintraege, hinweis } = K.kontrolleHeute(b, morgen);
    if (!eintraege.length) { this.melde(hinweis ? `Kontrollblatt morgen: ${hinweis}` : `Kontrollblatt: für morgen (${tag}) noch nichts eingetragen`, 'fehler'); return; }
    const zeilen = K.morgenDatumSetzen([`um ${um}`, ...eintraege.map(x => K.kontrolleZeile(x, b, daten.finder))], tag, minutenJetzt());
    this.fuegeZeilenAn(zeilen);
    this.einst.startUm = ''; $('.start-um', this.karte).value = ''; speichereAlle();   // Uhrzeit steckt jetzt in der Liste
    this.log(`Morgen ${tag} aus Kontrollblatt ${parseInt(this.einst.nr, 10)}: ${eintraege.length} Programme ab ${um}`);
    this.melde(`Morgen (${tag}): ${eintraege.length} Programm${eintraege.length === 1 ? '' : 'e'} ab ${um} angehängt${this.lauf ? '' : ' – jetzt Start drücken'}`, 'ok');
  }

  /**
   * Liste leeren; läuft der Generator, wird er nach Rückfrage gestoppt. Alles, was jetzt in der heutigen Kontrollblatt-Zeile
   * steht, gilt als erledigt: «Heute aus Kontrollblatt» bringt danach nur noch, was neu dazukommt.
   */
  async leere() {
    if (this.lauf) {
      if (!confirm(`Generator ${this.einst.nr} stoppen und die Programmliste leeren?`)) return;
      await this.stoppe('Gestoppt, Liste geleert');
    }
    const anzahl = this.heuteAlle().eintraege.length;
    this.uebernommen = this.merkeHeute();
    this.geleert = { ...this.uebernommen };
    const mz = this.morgenZeile();
    if (!mz.hinweis) this.uebernommenMorgen = this.merkeMorgen(mz, '');   // nicht von selbst wieder anhängen
    this.meldung = null;
    $('.liste', this.karte).value = '';
    this.setzeListe('');
    this.log(`Liste geleert${anzahl ? ` – ${anzahl} Einträge von heute im Kontrollblatt gelten als erledigt` : ''}`);
    this.durchlaeufeZurueck(true);
    speichereAlle();
  }
  /**
   * 0.9.12 (Markus 08.11.2026, Olga: 2 Durchläufe waren vom letzten Mal stehen geblieben): «Durchläufe» zurück auf 1 –
   * nach «Leeren» immer (auch Endlosschleife 0, die Liste ist ja leer), nach «Stopp» nur mehr als 1.
   * 0.9.18 (Markus 09.11.2026, Gen 4 Pankreas lief endlos, weil die 0 vom letzten Mal stehen blieb: «immer wenn ein Programm gelaufen ist
   * sollten die durchläufe auf eins zurück gehen»): Stopp, «Alle stoppen» und Handy-«stoppen» setzen auch 0 (endlos) auf 1 zurück.
   * Endlos gilt nur noch, wenn es vor dem Start wieder bewusst eingestellt wird.
   */
  durchlaeufeZurueck(auchEndlos) {
    const d = this.einst.durchlaeufe;
    if (d === 1 || (!auchEndlos && d === 0)) return;
    this.log(`Durchläufe von ${d === 0 ? '0 (endlos)' : d} zurück auf 1`);
    this.einst.durchlaeufe = 1; $('.durchlaeufe', this.karte).value = 1;
    speichereAlle(); this.pruefe();
  }

  /**
   * Nach «fertig»: Liste leeren, alles von heute im Kontrollblatt gilt als erledigt. Die Zeile von morgen bleibt offen
   * (die ist noch nicht gelaufen und kommt wie gewohnt). Was lief, steht im Protokoll.
   */
  leereNachLauf() {
    const war = this.einst.liste.split('\n').filter(z => z.trim()).length;
    this.uebernommen = this.merkeHeute();
    this.geleert = { ...this.uebernommen };
    this.fortsetzen = null; $('.btn-weiter', this.karte).hidden = true;
    $('.liste', this.karte).value = '';
    this.einst.liste = '';
    this.einst.startUm = ''; $('.start-um', this.karte).value = '';   // «Start um» wieder leer
    this.log(`Gelaufen, Liste geleert (${war} Zeile${war === 1 ? '' : 'n'})`);
    if (this.einst.durchlaeufe !== 1) {                               // 0.9.1: Durchläufe gemacht = zurück auf 1 (0.9.18: auch 0)
      this.log(`Durchläufe von ${this.einst.durchlaeufe} zurück auf 1`);
      this.einst.durchlaeufe = 1; $('.durchlaeufe', this.karte).value = 1;
    }
    speichereAlle();
  }

  haengeNeueAn() { if (this.neue.length) this.fuegeZeilenAn(this.neue.map(x => x.zeile)); }

  /**
   * Zeilen anhängen; während dem Lauf wird der Ablauf hinten verlängert, ohne den laufenden Teil zu verändern.
   * vor = Zeitmarke («um 06:00»): die Zeilen kommen vor deren letztes Vorkommen (Heutiges vor den Block von morgen).
   * Steht am Ende der Liste eine Zeitmarke ohne Programm danach und beginnen die neuen Zeilen mit einer Zeitmarke, gilt nur die neue.
   * 0.9.0: naechste = Uhrzeit («21:00»): die Zeilen kommen vor die nächste solche Zeitmarke ab der laufenden Stelle (Stelle in der Tageszeile).
   */
  fuegeZeilenAn(zeilen, vor = '', naechste = '', opt = {}) {
    let alt = this.einst.liste.replace(/\s+$/, '').split('\n');
    if (alt.length === 1 && !alt[0]) alt = [];
    // 0.9.20: läuft die Liste mehr als einmal, laufen «→ RADIX» und Handy-Aufträge nur in diesem Durchlauf (Marke «[1×]»)
    if (opt.einmal && (this.lauf ? this.lauf.durchlaeufe !== 1 : this.einst.durchlaeufe !== 1))
      zeilen = zeilen.map(z => z.trim() && !EINMAL_MARKE.test(z) ? z.replace(/\s+$/, '') + EINMAL_ZEICHEN : z);
    let pos = alt.length;
    const nm = naechste ? this.markeZeile(alt, naechste) : -1;
    if (nm >= 0) pos = nm;
    else if (opt.oben) { const i = alt.findIndex(z => z.trim()); pos = i < 0 ? alt.length : i; }   // 0.9.20: vor die wartende Liste
    else if (vor) { const i = alt.map(z => K.zeitmarke(z) ? `um ${K.zeitmarke(z)}` : '').lastIndexOf(vor); if (i >= 0) pos = i; }
    const ohneMarke = [...alt];
    if (pos === alt.length && zeilen.length && K.zeitmarke(zeilen[0])) {
      while (alt.length && (!alt[alt.length - 1].trim() || K.zeitmarke(alt[alt.length - 1]))) alt.pop();
      pos = alt.length;
    }
    let text = [...alt.slice(0, pos), ...zeilen, ...alt.slice(pos)].join('\n');
    if (this.lauf) {
      let f = this.uebernimmImLauf(text);
      if (f && alt.length < ohneMarke.length) { text = [...ohneMarke, ...zeilen].join('\n'); f = this.uebernimmImLauf(text); }   // wartet gerade an der alten Marke: stehen lassen
      if (f) { this.melde('Nicht angehängt: ' + f, 'fehler'); return; }
      const codes = zeilen.map(z => z.split(/\s{2,}|\t/)[0]).join(', ');
      const um = pos < alt.length ? K.zeitmarke(alt[pos]) : null;            // 0.9.0
      const lang = um ? this.zuLang() : null, startet = um && this.lauf.status === 'einrichten';
      const was = um ? `Vor «um ${um}» eingefügt: ${codes}${startet ? ' – startet jetzt' : ''}` : `Angehängt: ${codes}`;
      this.log(was);
      if (lang) { const w = `${was}. Achtung: um ${lang.um} wird es abgebrochen, es fehlen ${fmtZeit(lang.sek)}`; this.log(w); this.melde(w, 'fehler'); }
      else this.melde(was, 'ok');
    }
    $('.liste', this.karte).value = text;
    this.einst.liste = text;
    speichereAlle(); this.pruefe(); this.pruefeNeue();
  }

  /** 0.9.0: Zeile der nächsten Zeitmarke um («21:00») ab der laufenden Stelle der Liste, -1 = keine. */
  markeZeile(zeilen, um) {
    const l = this.lauf, s = l && l.plan.schritte[l.schritt];
    for (let i = s ? l.items[s.pi].zeilenNr : 0; i < zeilen.length; i++) if (K.zeitmarke(zeilen[i]) === um) return i;
    return -1;
  }
  /** 0.9.0: Läuft das, was bis zur nächsten Zeitmarke noch ansteht, über diese hinaus? Rückgabe { um, sek } oder null. */
  zuLang() {
    const l = this.lauf, s = l.plan.schritte;
    let k = l.schritt, sek = -l.tImSchritt;
    for (; k < s.length && !s[k].marke; k++) sek += s[k].sek;
    if (k >= s.length || k === l.schritt) return null;
    const rest = (s[k].zeitMs - Date.now()) / 1000;
    return sek > rest ? { um: s[k].um, sek: Math.ceil(sek - rest) } : null;
  }

  /**
   * 0.9.20: Neuer Durchlauf – Zeilen mit «[1×]» sind gelaufen und kommen aus der Liste. Zeitmarken behalten ihre Uhrzeiten
   * (der Reihe nach), das aktive Preset bleibt erkannt. Rückgabe false = danach bleibt kein Programm (Lauf ist fertig).
   */
  einmalWeg() {
    const l = this.lauf;
    if (!l.items.some(it => it.einmal)) return true;
    const zeilen = String(l.listeText || '').split('\n'), weg = zeilen.filter(z => EINMAL_MARKE.test(z));
    const text = zeilen.filter(z => !EINMAL_MARKE.test(z)).join('\n').replace(/^\s*\n+|\s+$/g, '');
    const v = bereiteListeVor(text, this.einst.standardPreset);
    const codes = weg.map(z => z.trim().split(/\s{2,}|\t/)[0]).join(', ');
    if (!v.plan.schritte.some(s => !s.pause)) { this.log(`1× gelaufen (${codes}) – danach steht nichts mehr in der Liste`); $('.liste', this.karte).value = text; this.einst.liste = text; l.listeText = text; return false; }
    const alteMarken = l.plan.schritte.filter(s => s.marke && !(l.items[s.pi] && l.items[s.pi].einmal)), neueMarken = v.plan.schritte.filter(s => s.marke);
    neueMarken.forEach((s, i) => { if (alteMarken[i] && alteMarken[i].um === s.um) s.zeitMs = alteMarken[i].zeitMs; });
    const aktiv = l.aktivEi != null && l.einst[l.aktivEi] ? l.einst[l.aktivEi].key : null;
    l.plan = v.plan; l.items = v.items; l.einst = v.einst; l.listeText = text; l.schritt = 0; l.tImSchritt = 0;
    l.warnungen = v.warnungen.filter(w => !/^Keine (Programme|abspielbaren)/.test(w));
    l.aktivEi = aktiv ? (v.einst.findIndex(x => x.key === aktiv) >= 0 ? v.einst.findIndex(x => x.key === aktiv) : null) : null;
    $('.liste', this.karte).value = text; this.einst.liste = text;
    this.log(`1× gelaufen, aus der Liste genommen: ${codes}`);
    this.pruefe();
    return true;
  }

  /**
   * 0.9.21 (Markus 11.11.2026: «das der tag gestern nicht mehr zu sehen ist resp. sich selber löscht»): Läuft eine Liste mit 1 Durchlauf
   * über mehrere Tage, kommt alles vor dem ersten Block von heute aus der Liste (Block = ab einer Zeitmarke, die heute schon war).
   * Gab es heute noch keine (z. B. 01:00, Nacht von gestern läuft), dann alles vor dem laufenden Block. Das laufende Programm und alles
   * danach bleibt unverändert; Zeiten der Zeitmarken bleiben. Passt der neue Plan nicht 1:1 zum alten, bleibt alles, wie es ist.
   * Rückgabe true = gekürzt.
   */
  gesternWeg() {
    const l = this.lauf, li = $('.liste', this.karte);
    if (!l || l.beschaeftigt || l.status !== 'laeuft' || Number(l.durchlaeufe) !== 1) return false;
    if (document.activeElement === li || li.value !== l.listeText || this.einst.liste !== l.listeText) return false;   // tippt gerade
    const s = l.plan.schritte, jetzt = Date.now(), mitternacht = new Date(jetzt).setHours(0, 0, 0, 0);
    let heute = -1, letzte = -1;
    for (let k = 1; k <= l.schritt && k < s.length; k++) {
      if (!s[k].marke || !s[k].zeitMs || s[k].zeitMs > jetzt) continue;
      if (heute < 0 && s[k].zeitMs >= mitternacht) heute = k;
      letzte = k;
    }
    const cut = heute >= 0 ? heute : letzte;
    if (cut <= 0) return false;
    const cutPi = s[cut].pi, ab = l.items[cutPi] && l.items[cutPi].zeilenNr;
    if (!ab) return false;
    const zeilen = String(l.listeText || '').split('\n'), weg = zeilen.slice(0, ab).filter(z => z.trim());
    if (!weg.length) return false;
    const text = zeilen.slice(ab).join('\n');
    const v = bereiteListeVor(text, this.einst.standardPreset), ns = v.plan.schritte;
    // Sicherheit: der Rest muss Schritt für Schritt derselbe sein
    if (ns.length !== s.length - cut || v.items.length !== l.items.length - cutPi) return false;
    for (let j = 0; j < ns.length; j++) {
      const a = s[j + cut], n = ns[j];
      if (!!a.marke !== !!n.marke || !!a.pause !== !!n.pause || Math.abs((a.sek || 0) - (n.sek || 0)) > 0.001 || a.pi - cutPi !== n.pi) return false;
      if (a.ei != null && (n.ei == null || l.einst[a.ei].key !== v.einst[n.ei].key)) return false;
    }
    for (let i = 0; i < v.items.length; i++) if (v.items[i].zeile !== l.items[i + cutPi].zeile) return false;
    ns.forEach((n, j) => { if (n.marke) n.zeitMs = s[j + cut].zeitMs; });
    const aktiv = l.aktivEi != null && l.einst[l.aktivEi] ? l.einst[l.aktivEi].key : null;
    l.plan = v.plan; l.items = v.items; l.einst = v.einst; l.listeText = text;
    l.warnungen = v.warnungen.filter(w => !/^Keine (Programme|abspielbaren)/.test(w));
    l.schritt -= cut;
    if (l.aktivPi != null) l.aktivPi = l.aktivPi >= cutPi ? l.aktivPi - cutPi : null;
    if (l.geloggt) { const m = /^(\d+):(\d+)$/.exec(l.geloggt); if (m) l.geloggt = +m[2] >= cutPi ? `${m[1]}:${+m[2] - cutPi}` : null; }
    l.aktivEi = aktiv ? (v.einst.findIndex(x => x.key === aktiv) >= 0 ? v.einst.findIndex(x => x.key === aktiv) : null) : null;
    li.value = text; this.einst.liste = text;
    this.log(`🗓 Vergangenes aus der Liste genommen (${weg.length} Zeile${weg.length === 1 ? '' : 'n'}, bis ${fmtStart(s[cut].zeitMs)})`);
    speichereAlle();
    this.pruefe();
    return true;
  }

  /**
   * Neue Programmliste in den laufenden Ablauf übernehmen. Das laufende und die schon gelaufenen Programme müssen gleich
   * bleiben; alles danach darf neu sein, sich ändern oder wegfallen. Programme mit offenem Punkt (z. B. NF/HF fehlt) werden
   * übersprungen, bis er geklärt ist. Rückgabe: Fehlertext oder null.
   * 0.9.0 (Markus 04.11.2026: «programme sind gelaufen bis mittag, programmiert ist die nacht bereits. wenn ich am nachmittag noch ein
   * programm machen möchte, hängt das am nachtprogramm an»): Wartet der Generator an einer Zeitmarke, dürfen Programme vor diese Marke.
   * Sie starten sofort, die Ausgänge gehen wieder an, danach wartet er bis zur Zeitmarke weiter.
   */
  uebernimmImLauf(text) {
    const l = this.lauf;
    const v = bereiteListeVor(text, this.einst.standardPreset);
    const s = l.plan.schritte[l.schritt], pi = s ? s.pi : -1, wartet = !!(s && s.marke);
    const pausiert = l.status === 'pause' && !wartet && pi >= 0;     // 0.9.29: pausiert – laufende Zeile darf NF/HF/Dual wechseln
    const nummer = (z) => { const m = String(z || '').match(/^\s*(pr|pp)\s?(\d{1,4})\b/i); return m ? m[1].toLowerCase() + m[2].padStart(4, '0') : null; };
    const nurVariante = (alt, neu) => pausiert && neu && alt.zeilenNr === l.items[pi].zeilenNr && neu.zeilenNr === alt.zeilenNr && nummer(alt.zeile) && nummer(alt.zeile) === nummer(neu.zeile);
    for (let i = 0; i < (wartet ? pi : pi + 1); i++) {
      const alt = l.items[i], neu = v.items[i];
      if (alt.fehler) continue;                                    // war übersprungen: darf nachträglich geklärt werden
      if (neu && neu.zeile !== alt.zeile && nurVariante(alt, neu)) continue;
      if (!neu || neu.zeile !== alt.zeile) return i === pi ? `${alt.code} läuft gerade – das laufende Programm lässt sich nicht ändern` : `${alt.code} ist schon gelaufen – nur Programme nach dem laufenden ändern`;
    }
    let los = false;
    if (wartet) {
      const marke = v.items.findIndex((it, i) => i >= pi && it.r.art === 'zeit' && it.zeile === l.items[pi].zeile);
      if (marke < 0) return `Der Generator wartet gerade auf diese Zeitmarke – «um ${s.um}» lässt sich jetzt nicht ändern`;
      let von = pi;                                                  // bisher übersprungen (NF/HF offen), direkt vor der Marke: kommt jetzt dran
      while (von > 0 && l.items[von - 1].fehler) von--;
      while (von < marke && v.items[von].fehler) von++;
      los = von < marke;
      l.schritt = v.items[los ? von : marke].start;
    } else if (s) {
      const alt = l.items[pi], neu = v.items[pi];
      if (neu && neu.zeile !== alt.zeile && nurVariante(alt, neu)) {
        // 0.9.29: gleiche Stelle im Programm (Anteil der Programmzeit) – NF↔HF gleich viele Schritte, Dual etwa halb so viele
        if (neu.fehler) return `${neu.code}: ${neu.fehler}`;
        const gelaufen = l.plan.schritte.slice(alt.start, l.schritt).reduce((a, x) => a + x.sek, 0) + l.tImSchritt;
        const anteil = alt.sek > 0 ? Math.min(1, Math.max(0, gelaufen / alt.sek)) : 0;
        let rest = anteil * neu.sek, k = neu.start;
        while (k < neu.ende - 1 && rest >= v.plan.schritte[k].sek) { rest -= v.plan.schritte[k].sek; k++; }
        l.schritt = k; l.tImSchritt = Math.min(rest, v.plan.schritte[k].sek);
        this.log(`⏸ ${alt.code}${alt.dual ? ' [Dual]' : ''} → ${neu.code}${neu.dual ? ' [Dual]' : ''}: weiter bei ${Math.round(anteil * 100)} % (Schritt ${k - neu.start + 1}/${neu.ende - neu.start}, noch ${fmtZeit(neu.sek * (1 - anteil))})`);
      } else {
        if (neu.fehler || neu.ende - neu.start !== alt.ende - alt.start) return `${alt.code} läuft gerade – das laufende Programm lässt sich nicht ändern`;
        l.schritt = neu.start + (l.schritt - alt.start);
      }
    }
    const aktiv = l.aktivEi != null && l.einst[l.aktivEi] ? l.einst[l.aktivEi].key : null;
    if (s && s.marke && !los && v.plan.schritte[l.schritt]) v.plan.schritte[l.schritt].zeitMs = s.zeitMs;
    l.plan = v.plan; l.items = v.items; l.einst = v.einst; l.listeText = text;
    l.warnungen = v.warnungen.filter(w => !/^Keine (Programme|abspielbaren)/.test(w));
    if (aktiv) l.aktivEi = v.einst.findIndex(x => x.key === aktiv);
    if (los) { l.tImSchritt = 0; l.aktivEi = null; l.aktivPi = null; l.status = 'einrichten'; }   // 0.9.0: wie ein Start: Preset einrichten, Ausgänge an
    this.rechneMarken();
    speichereAlle();
    return null;
  }

  /** Uhrzeit jeder Zeitmarke ab der aktuellen Stelle festlegen: jede die nächste nach der vorherigen (06:00 nach 22:00 = morgen). */
  rechneMarken(ab = Date.now()) {
    const s = this.lauf.plan.schritte, z = markenZeiten(s, this.lauf.schritt, ab);
    for (const k of Object.keys(z)) s[k].zeitMs = z[k];
  }

  /**
   * 0.9.17 (Markus 09.11.2026: PC in der Nacht hängen geblieben, Neustart 9.50 – «es lief auch nichts»; die Morgenlisten «um 06:00»
   * rutschten beim Fortsetzen auf morgen, wie am 08.11. Linda «um 22:00» nach Neuladen um 22.10): Beim Fortsetzen gelten die gespeicherten
   * Uhrzeiten der Zeitmarken. Ist eine inzwischen vorbei (höchstens NACHHOLEN_MAX her), geht es sofort mit dem Block nach der zuletzt
   * verpassten Zeitmarke weiter; was davor stand, ist vorbei (wie im normalen Ablauf). Spätere Zeitmarken (z. B. 21:00) bleiben pünktlich.
   * Länger her, nichts verpasst oder Stand ohne Zeiten (vor 0.9.17 gespeichert): wie bisher, nächste Uhrzeit ab jetzt.
   */
  holeNach(stand) {
    const l = this.lauf, k0 = nachholSchritt(l && l.plan.schritte, l && l.schritt, stand, Date.now());
    if (!l || k0 < 0 || l.status === 'wartet') return false;
    const s = l.plan.schritte;
    for (let k = l.schritt; k < s.length; k++) if (s[k].marke && stand.marken[k]) s[k].zeitMs = stand.marken[k];
    l.schritt = k0; l.tImSchritt = 0;                                    // gleich an die verpasste Zeitmarke: sie ist fällig, der Block danach startet
    this.log(`⏰ Zeitmarke ${s[k0].um} (${fmtStart(stand.marken[k0])}) während der Unterbrechung verpasst – wird jetzt nachgeholt`);
    return true;
  }

  /** Meldung über der Vorschau, die der laufende Fortschritt nicht überschreibt (verschwindet nach 20 s). */
  melde(text, art = '') {
    this.meldung = { text, art, bis: Date.now() + 20000 };
    clearTimeout(this.meldeUhr);
    this.meldeUhr = setTimeout(() => { this.meldung = null; this.pruefe(); }, 20000);
    this.pruefe();
  }

  // ---------------------------------------------------------------- Prüfen und Vorschau
  pruefe() {
    const w = $('.warnungen', this.karte), z = $('.zusammenfassung', this.karte), vs = $('.vorschau', this.karte);
    let anzeigen = this.lauf ? { items: this.lauf.items, plan: this.lauf.plan, warnungen: this.lauf.warnungen || [], blockiert: false, einst: this.lauf.einst } : bereiteListeVor(this.einst.liste, this.einst.standardPreset);
    if (!this.lauf && this.gx) {                                     // was der GX Pro noch nicht kann, sperrt den Start
      const gw = [...new Set(anzeigen.einst.flatMap(x => K.gxWarnungen(x.e).map(t => `${x.key}: ${t}`)))];
      if (gw.length) anzeigen = { ...anzeigen, warnungen: [...anzeigen.warnungen, ...gw], blockiert: true };
    }
    const aktPi = this.lauf && this.lauf.plan.schritte[this.lauf.schritt] ? this.lauf.plan.schritte[this.lauf.schritt].pi : -1;
    const pausePi = this.lauf && this.lauf.status === 'pause' ? aktPi : -2;   // 0.9.29: pausiert – das laufende Programm darf NF/HF/Dual wechseln
    let laufT = {}; try { laufT = this.lauf ? gelaufenZeiten(anzeigen.items, aktPi, this.lauf, this.einst.nr) : {}; } catch (e) { laufT = {}; }   // 0.9.51
    // 0.9.3: nicht gestartet = dieselbe Rechnung wie beim Start, ab «Start um» bzw. jetzt; nach Neuladen ab der Stelle, wo es weitergeht
    const jetzt = Date.now(), su = this.einst.startUm, fs = this.fortsetzen;
    const von = fs && fs.schritt < anzeigen.plan.schritte.length ? fs.schritt : 0;
    const ab = !von && su ? naechsteUhrzeit(su, jetzt) : jetzt;
    const zeiten = this.lauf ? {} : markenZeiten(anzeigen.plan.schritte, von, ab);
    this.vorschauBis = this.lauf ? Infinity : Math.min(...Object.values(zeiten).filter(x => x > jetzt), ab > jetzt ? ab : Infinity);   // ab dann gilt ein anderes Datum
    // 0.9.28: Startzeiten je Listenzeile · 0.9.31: schon hier, für die Uhrzeit in jeder Zeile und die Frequenzliste
    let st = {}; try { st = this.startZeiten(anzeigen, zeiten, ab, von); } catch (e) { st = {}; }
    this.fqDaten = { anzeigen, zeiten, st };
    this.fqPi = -1;
    const lauftPi = this.lauf && this.lauf.status !== 'wartet' ? aktPi : -1;
    if (lauftPi !== this.fqLaufPi) { this.fqLaufPi = lauftPi; this.fqWahl = null; this.fqAlle = false; }   // neues Programm läuft: wieder automatisch das laufende aufklappen
    const offen = this.fqWahl != null ? this.fqWahl : lauftPi;
    { const it = anzeigen.items[offen]; this.fqPi = it && !it.fehler && it.ende > it.start ? offen : -1; }
    // 0.9.48 (Out of Memory 24.11.2026): lange Listen (50–60 Tage, über 1000 Zeilen) nicht bei jedem Neuaufbau ganz zeichnen –
    // sichtbar sind die nächsten 2 Tage und höchstens 40 gelaufene Zeilen; der Rest steht als «… n weitere Programme» darunter.
    const HORIZONT = 48 * 3600e3, sichtMs = jetzt + HORIZONT, n0 = anzeigen.items.length;
    const abPi = this.lauf ? aktPi : (von > 0 && anzeigen.plan.schritte[von] ? anzeigen.plan.schritte[von].pi : 0);
    let sichtBis = n0, warAb = 0;
    for (let i = Math.max(0, abPi + 1); i < n0; i++) if (st[i] != null && st[i] > sichtMs) { sichtBis = i; break; }
    if (abPi > 40) { let n = 0; for (let i = abPi - 1; i >= 0; i--) if (anzeigen.items[i].r.art !== 'zeit' && ++n > 40) { warAb = i + 1; break; } }
    const sichtbar = (i) => i >= warAb && i < sichtBis;
    const zeilenHtml = anzeigen.items.map((it, i) => {
      if (!sichtbar(i)) return '';
      if (it.r.art === 'zeit') {
        const ms = this.lauf ? (this.lauf.plan.schritte[it.start] || {}).zeitMs : zeiten[it.start];
        const wann = ms ? fmtStart(ms) : `${it.r.um} Uhr`;
        // 0.9.36: Zeitmarke = Tagestrenner im Ablauf («Heute · Donnerstag 19.11. · Start um 21:00»)
        return `<div class="p marke trenner${this.lauf && i < aktPi ? ' war' : ''}" data-pi="${i}" title="${esc(`Start um ${wann}. Was darunter steht, startet erst dann. Läuft noch ein Programm davor, wird es beendet.`)}"><span class="tag">${esc(ms ? tagName(ms) : 'Zeitmarke')}</span><span class="um">Start um ${esc(String(it.r.um).replace(':', '.'))} Uhr</span></div>`;   // 0.9.41: «Start um 11.00 Uhr»
      }
      const nv = /^(pr\d{4}) (NF|HF)$/.exec(it.code || ''), andere = nv && (nv[2] === 'NF' ? 'HF' : 'NF');
      const wechsel = nv && !it.fehler && (i > aktPi || i === pausePi) && daten.finder && daten.finder.programme.has(`${nv[1]} ${andere}`)
        ? ` <button class="ghost klein wechsel" data-z="${it.zeilenNr}" data-v="${andere}" title="Dieses Programm als ${andere} spielen">→ ${andere}</button>` : '';
      const kannDual = !it.fehler && (i > aktPi || i === pausePi) && daten.geladen && (it.dual || (it.preset && !/\(dual\)/i.test(it.preset) && dualPreset(it.preset)));
      const dualKnopf = kannDual ? ` <button class="ghost klein dual${it.dual ? ' an' : ''}" data-dual="${it.zeilenNr}" title="${it.dual ? 'Zurück auf das Preset ohne Dual' : 'Dieses Programm im Dual-Modus spielen wie Spooky2 (Out2 spielt gleichzeitig die nächste Frequenz bzw. den nächsten Sweep in der Zeit von Out1, etwa halbe Zeit)'}">${it.dual ? 'Dual aus' : 'Dual'}</button>` : '';
      const ie = it.preset ? anzeigen.einst.find(x => x.key === it.preset) : null;
      const preset = it.preset ? `<b class="${farbArt(it, ie && ie.e)}">${esc(it.preset)}</b>` : '';
      const wob = it.wobble ? ` · <span class="w" title="Frequency Wobble, Dreieck ${it.wobble.stufen} Stufen, ${it.wobble.hz} Stufen/s – am Gerät noch nicht gegen Spooky2 geprüft">Wobble ${String(it.wobble.prozent).replace('.', ',')} % (vorläufig)</span>` : '';
      const wahl = /NF oder HF/.test(it.fehler || '') ? ` <button class="ghost klein" data-z="${it.zeilenNr}" data-v="NF">NF</button> <button class="ghost klein" data-z="${it.zeilenNr}" data-v="HF">HF</button>` : '';
      const hinweis = it.fehler ? esc(it.fehler) + wahl : (it.warnungen || []).filter(x => !NICHT_UNTERSTUETZT.test(x)).map(esc).join(' · ');
      // 0.9.31 (Markus 19.11.2026): Startzeit fett vor der Dauer; das laufende Programm zeigt, bis wann es läuft
      // 0.9.32 (Markus 19.11.2026: «Startzeiten nicht gleich untereinander», «nur pp0140 Gutartige Prostatavergrösserung, den Rest bei Mouse over»):
      // Startzeit eigene Spalte (bündig), Name gekürzt, ganzer Name + Zeile im Popup
      let uhr = '';
      if (!it.fehler && i === lauftPi) { try { uhr = `bis ${nurUhr(laufZeiten(this.lauf).progEnde)}`; } catch (e) { uhr = 'läuft'; } }
      else if (!it.fehler && st[i] != null) uhr = nurUhr(st[i]);   // 0.9.37: jeder Tag hat seinen Trenner – Uhrzeit ohne Wochentag
      else if (!it.fehler && laufT[i] != null) uhr = nurUhr(laufT[i]);   // 0.9.51: gelaufen – Startzeit aus dem Laufbuch
      const auf = !it.fehler && it.ende > it.start;
      const voll = it.name + (it.zeile && it.zeile.trim() !== String(it.code).trim() && !it.zeile.includes(it.name) ? `\n${it.zeile}` : '');
      return `<div class="p${it.fehler ? ' fehler' : ''}${auf ? ' auf' : ''}${i === offen && auf ? ' offen' : ''}${this.lauf && i < aktPi ? ' war' : ''}" data-pi="${i}" title="${esc(it.code + ' ' + voll)}"><code>${esc(it.code)}</code><span class="name">${esc(kurzName(it.name))}</span><span class="uhr${i === lauftPi ? ' laeuft' : ''}">${uhr}</span><span class="zeit">${it.sek != null ? fmtZeit(it.sek) : ''}</span>` +
        `<span class="pinfo">${preset}${wob}${hinweis ? (preset ? ' · ' : '') + hinweis : ''}${wechsel}${dualKnopf}</span></div>`;
    });
    // 0.9.28 (Markus 15.11.2026: «das wäre besser und übersichtlicher»): kommende Fixkacheln nach Uhrzeit zwischen die Programme der Liste
    // (bisher alle zuunterst, nach der ganzen Liste – bei langer Liste nur mit Scrollen zu sehen)
    // 0.9.33 (Markus 19.11.2026, Gen 3 stand seit dem Fieber-Stopp, Liste sah aber geplant aus): steht der Generator, Hinweis oben und Zeiten grau
    const steht = !this.lauf && anzeigen.items.length > 0;
    vs.classList.toggle('steht', steht);
    const vsTop = vs.scrollTop;                                     // 0.9.35: Neuaufbau behält die Scroll-Stelle
    // 0.9.36: Gelaufenes eingeklappt («✓ 3 gelaufen»)
    // 0.9.37 (Markus 19.11.2026 21.58: «Fr 04.00 Antiaging» stand unter «Heute · Donnerstag», darüber der gelaufene Trenner 17:40 – «verwirrt»):
    // jeder neue Tag bekommt seinen Trenner (auch Fixkacheln, Mitternacht); Trenner von Gelaufenem verschwinden mit dem eingeklappten Teil
    const istWar = (x, i) => this.lauf && i < aktPi;
    // 0.9.46: was heute vor diesem Durchlauf lief (Liste ersetzt, neuer Durchlauf), aus dem Laufbuch – grau, nur zum Anschauen
    const vorher = this.lauf ? heuteGelaufen(laufbuch.alle, this.einst.nr, this.lauf.gestartet) : [];
    const nWar = anzeigen.items.filter((x, i) => istWar(x, i) && x.r.art !== 'zeit').length + vorher.length;
    const warSchalter = nWar ? `<div class="war-schalter" data-war="1">${this.warOffen ? '▾' : '▸'} ✓ ${nWar} gelaufen${this.warOffen ? ' – zuklappen' : ''}</div>` : '';
    const eintraege = anzeigen.items.map((it, i) => {
      if (!sichtbar(i)) return null;                                 // 0.9.48
      const war = istWar(it, i);
      if (it.r.art === 'zeit') { const ms = (this.lauf ? (this.lauf.plan.schritte[it.start] || {}).zeitMs : zeiten[it.start]) || null; return { h: zeilenHtml[i], ms, marke: true, war, t: war ? null : ms }; }
      return { h: zeilenHtml[i], ms: war ? (laufT[i] ?? null) : (this.lauf && i === aktPi ? Date.now() : st[i] ?? null), war, t: st[i] };   // 0.9.51: gelaufen mit Laufbuch-Zeit
    });
    // 0.9.52 (Markus 14.12.2026: «wäre schön wenn ich wenigstens den ganzen aktuellen tag sehe und das überall gleich»): Endlosliste
    // bzw. weitere Durchläufe – nach dem laufenden Durchlauf gleich die Wiederholung, bis 2 Tage voraus wie bei den langen Listen.
    // Gleiches Bild wie die kommenden Zeilen, nur ohne Knöpfe (NF/HF und Dual ändern die Liste – das geht in der Zeile oben).
    if (this.lauf && sichtBis === n0) {
      try {                                                          // nur Anzeige: ein Fehler hier darf nie den Lauf stören
        const wdh = wiederholungAblauf(this.lauf, jetzt, sichtMs).map(w => ({ h: this.wdhZeile(anzeigen, w), ms: w.ms, marke: !!w.marke, war: false, t: w.ms }));
        eintraege.push(...wdh);
      } catch (e) { /* ohne Wiederholung wie bis 0.9.51 */ }
    }
    this.fixHtml();
    const fx = this.fixZeilen || [], gemischt = vorher.map(e => ({ war: true, ms: e.t, t: null,
      h: `<div class="p war laufbuch" title="${esc(`${e.code}${e.var ? ' ' + e.var : ''} ${e.name || ''}\nGelaufen ${fmtStart(e.t)} (aus dem Laufbuch)`)}"><code>${esc(e.code + (e.var ? ' ' + e.var : ''))}</code><span class="name">${esc(kurzName(String(e.name || '').replace(/ - (NF|HF) \((Hz|kHz)\)$/, '')))}</span><span class="uhr">${nurUhr(e.t)}</span><span class="zeit">${e.sek != null ? fmtZeit(e.sek) : ''}</span><span class="pinfo">gelaufen (Laufbuch)</span></div>` }));
    let j = 0;
    eintraege.forEach(e => { if (!e) return; if (e.t != null) while (j < fx.length && fx[j].startMs <= e.t) { gemischt.push({ h: fx[j].html, ms: fx[j].startMs }); j++; } gemischt.push(e); });
    while (j < fx.length) { gemischt.push({ h: fx[j].html, ms: fx[j].startMs }); j++; }
    let tag = null;
    const teile = [];
    // 0.9.50 (Markus 12.12.2026: «wenn ich auf gelaufen klicke, kommt nicht das von heute morgen, sondern das von paar tagen. muss endlos
    // scrollen»): Anker vor dem ersten gelaufenen Tagestrenner von heute (sonst vor dem letzten gelaufenen Trenner) – beim Aufklappen springt
    // der Ablauf dorthin. Ältere Tage stehen weiter darüber (nach oben scrollen), die Reihenfolge bleibt wie im Kalender.
    const heuteStr = new Date().toDateString();
    let anker = -1, letzterWar = -1, letzteWarZeile = -1;
    const merkeAnker = (e, ms) => {
      if (!this.warOffen || !e.war) return;
      letzterWar = teile.length;
      if (anker < 0 && ms && new Date(ms).toDateString() === heuteStr) anker = teile.length;
    };
    for (const e of gemischt) {
      if (e.war && !this.warOffen) { if (!e.marke) teile.push(e.h); continue; }    // eingeklappt (Zeile per CSS versteckt, Trenner weg)
      if (e.war && !e.marke) letzteWarZeile = teile.length;          // 0.9.51: Rückfall fürs Springen
      if (e.marke) {                                                 // gleicher Tag wie darüber: nur «Start um 21:00», ohne den Tag zu wiederholen
        const neuTag = e.ms ? new Date(e.ms).toDateString() : tag;
        merkeAnker(e, e.ms);
        teile.push(e.h); tag = neuTag; continue;   // 0.9.43 (Markus 20.11.2026): auch am gleichen Tag wie «Sonntag 22.11.26 · Start um 21.00 Uhr»
      }
      if (e.war && tag === null && e.ms == null) {                   // 0.9.50: Anfang des aufgeklappten Teils ohne eigene Zeitmarke –
        const g0 = warAb === 0 && this.lauf && this.lauf.gestartet;    // bisher stand hier immer «Heute», auch über Programmen von vorgestern
        if (g0) { tag = new Date(g0).toDateString(); teile.push(`<div class="p trenner auto-tag"><span class="tag">${esc(tagName(g0))}</span><span class="um"></span></div>`); }
        else {
          let alt = 0; for (let i = 0; i < warAb; i++) if (anzeigen.items[i].r.art !== 'zeit') alt++;
          tag = 'früher'; teile.push(`<div class="p trenner auto-tag war"><span class="tag">Früher</span><span class="um">${alt ? `… ${alt} ältere nicht angezeigt` : ''}</span></div>`);
        }
        teile.push(e.h); continue;
      }
      const msT = e.ms ?? (e.war && tag === null ? Date.now() : null);
      if (msT != null && new Date(msT).toDateString() !== tag) {
        tag = new Date(msT).toDateString();
        merkeAnker(e, e.ms);
        teile.push(`<div class="p trenner auto-tag"><span class="tag">${esc(tagName(msT))}</span><span class="um"></span></div>`);
      }
      teile.push(e.h);
    }
    if (anker < 0) anker = letzterWar;
    if (anker < 0 && this.warOffen) anker = letzteWarZeile;          // 0.9.51: ohne jede Zeit: zum zuletzt gelaufenen, nicht ganz nach oben
    if (anker > 0) teile.splice(anker, 0, '<div class="heute-anker"></div>');
    vs.classList.toggle('war-offen', !!this.warOffen);
    // 0.9.48: was nach den 2 Tagen kommt, nur als eine Zeile
    let spaeter = '';
    if (sichtBis < n0) {
      let rest = 0, letzteMs = null;
      for (let i = sichtBis; i < n0; i++) { if (anzeigen.items[i].r.art !== 'zeit') rest++; if (st[i] != null) letzteMs = st[i]; }
      if (rest) spaeter = `<div class="p trenner auto-tag spaeter" title="Die Liste ist lang. Damit RADIX schnell bleibt, erscheinen die Programme jeweils 2 Tage vorher."><span class="tag">… ${rest} weitere Programm${rest === 1 ? '' : 'e'}${letzteMs ? ' bis ' + esc(tagName(letzteMs)) : ''}</span><span class="um">erscheinen 2 Tage vorher</span></div>`;
    }
    vs.innerHTML = (steht ? `<div class="steht-hinweis">⏹ Generator ${esc(this.einst.nr)} steht – diese Liste startet nicht von selbst. Die Uhrzeiten gelten erst nach «Start».</div>` : '') + warSchalter + teile.join('') + spaeter;
    this.zeigeKopfStatus(steht);
    // Werkzeuge: «Einstellungen» offen, solange nichts läuft (dort sind Durchläufe und Start um); «Liste bearbeiten» offen, wenn die Liste leer ist
    const zust = (this.lauf ? 'l' : 's') + (anzeigen.items.length ? '' : '0');
    if (zust !== this.wzZustand) {
      this.wzZustand = zust;
      const we = $('.wz-einst', this.karte), wl = $('.wz-liste', this.karte);
      if (we) we.open = !this.lauf;
      if (wl && !anzeigen.items.length && !this.lauf) wl.open = true;
      if (wl && this.lauf && anzeigen.items.length > 200) wl.open = false;   // 0.9.48: lange Liste läuft -> zugeklappt (spart über 1000 Zeilen Bild)
    }
    const md = {};
    for (const it of anzeigen.items) if (it.r.art === 'zeit' && it.zeilenNr != null) {
      const ms = this.lauf ? (this.lauf.plan.schritte[it.start] || {}).zeitMs : zeiten[it.start];
      if (ms && md[it.zeilenNr] == null) md[it.zeilenNr] = ms;
    }
    this.markenDaten = { text: this.lauf ? this.lauf.listeText : this.einst.liste, md, steht };
    vs.scrollTop = vsTop;
    if (this.warSprung) {                                            // 0.9.50: einmal nach dem Auf-/Zuklappen
      const wohin = this.warSprung; this.warSprung = null;
      const a = wohin === 'heute' && $('.heute-anker', vs), ws = $('.war-schalter', vs);
      vs.scrollTop = a ? Math.max(0, a.offsetTop - (ws ? ws.offsetHeight : 0)) : 0;
    }
    this.zeigeFrequenzen(true);
    const m = this.meldung && this.meldung.bis > Date.now() ? this.meldung : null;
    w.textContent = [m ? m.text : '', ...anzeigen.warnungen.map(x => this.lauf ? 'Übersprungen, bis geklärt – ' + x : x)].filter(Boolean).join(' · ');
    w.className = 'warnungen' + (m && m.art === 'ok' && !anzeigen.warnungen.length ? ' ok' : '');
    const d = this.einst.durchlaeufe, n = anzeigen.items.filter(it => it.r.art !== 'zeit').length, nm = anzeigen.items.length - n;
    z.textContent = !daten.geladen ? 'Zuerst den Spooky2-Ordner wählen.' : n ? `${n} Programm${n === 1 ? '' : 'e'} · ${anzeigen.einst.length} Preset${anzeigen.einst.length === 1 ? '' : 's'} · ${fmtZeit(anzeigen.plan.gesamtSek)} pro Durchlauf` + (d ? ` · ${d} × = ${fmtZeit(anzeigen.plan.gesamtSek * d)}` : ` · endlos${laufbuch.handle ? ' · Starts gehen ins Kontrollblatt' : ' · ⚠ oben «Laufbuch» wählen, sonst kommt nichts ins Kontrollblatt'}`) + (nm ? ` · ${nm} Zeitmarke${nm === 1 ? '' : 'n'} (Wartezeit nicht eingerechnet)` : '') : 'Liste leer';
    this.vorschauHoehe();
    if (this.lauf) { this.markiereAktiv(); return this.lauf; }
    this.zeigeBalken();
    this.vorbereitet = anzeigen.blockiert ? null : anzeigen;
    $('.btn-start', this.karte).disabled = !this.vorbereitet;
    $('.btn-weiter', this.karte).disabled = !this.vorbereitet;
    return this.vorbereitet;
  }
  /** 0.9.26: kommende Fixkacheln (Kontrollapp) in der Vorschau – nur Anzeige. 0.9.28: this.fixZeilen = [{ startMs, html }] zum Einordnen. */
  fixHtml() {
    let k = []; try { k = fixKommendFuer(zahl(this)); } catch (e) { k = []; }
    const zeilen = k.map(f => {
      const codes = f.prog.map(p => p.code).join(', '), sek = Math.round((f.ende - f.startMs) / 1000);
      return { startMs: f.startMs, html: `<div class="p fixk" title="${esc(f.name + ' · ' + fmtStart(f.startMs))}"><code>🗓</code><span class="name">${esc(f.name)} · Fixkachel</span><span class="uhr">${nurUhr(f.startMs)}</span><span class="zeit">${fmtZeit(sek)}</span>` +
        `<span class="pinfo">Fixkachel, startet von selbst (läuft dann noch etwas, danach): ${esc(codes)}</span></div>` };
    }).sort((a, b) => a.startMs - b.startMs);
    const h = zeilen.map(z => z.html).join('');
    this.fixZeilen = zeilen;
    this.fixH = h;
    return h;
  }
  /** 0.9.52: Zeile der Wiederholung im Ablauf – wie eine kommende Zeile, ohne Knöpfe und ohne Klick (Frequenzen zeigt die Zeile oben). */
  wdhZeile(anzeigen, w) {
    const it = anzeigen.items[w.pi]; if (!it) return '';
    const tip = 'Wiederholung: die Liste beginnt wieder von vorne (Endlosschleife)';
    if (w.marke) return `<div class="p marke trenner wdh" title="${esc(`Start um ${fmtStart(w.ms)}. ${tip}.`)}"><span class="tag">${esc(tagName(w.ms))}</span><span class="um">Start um ${esc(String(it.r.um).replace(':', '.'))} Uhr</span></div>`;
    const ie = it.preset ? anzeigen.einst.find(x => x.key === it.preset) : null;
    const preset = it.preset ? `<b class="${farbArt(it, ie && ie.e)}">${esc(it.preset)}</b>` : '';
    const wob = it.wobble ? ` · <span class="w">Wobble ${String(it.wobble.prozent).replace('.', ',')} % (vorläufig)</span>` : '';
    const voll = it.name + (it.zeile && it.zeile.trim() !== String(it.code).trim() && !it.zeile.includes(it.name) ? `\n${it.zeile}` : '');
    return `<div class="p wdh" title="${esc(`${it.code} ${voll}\n${tip}`)}"><code>${esc(it.code)}</code><span class="name">${esc(kurzName(it.name))}</span><span class="uhr">${nurUhr(w.ms)}</span><span class="zeit">${it.sek != null ? fmtZeit(it.sek) : ''}</span><span class="pinfo">${preset}${wob}</span></div>`;
  }
  /**
   * 0.9.28: Startzeit (ms) je Listenzeile (Index in items) für den laufenden bzw. nächsten Durchlauf – wie die Vorschau rechnet:
   * Programme hintereinander, Zeitmarken setzen die Uhr. Schon gelaufene Zeilen haben keine Zeit.
   */
  startZeiten(anz, zeiten, ab, von) {
    const s = anz.plan.schritte, st = {}, l = this.lauf, jetztMs = Date.now();
    const lauft = l && l.status !== 'wartet';
    let t = l ? (l.status === 'wartet' && l.startUmMs ? Math.max(jetztMs, l.startUmMs) : jetztMs) : ab;
    for (let k = l ? (lauft ? l.schritt : 0) : von; k < s.length; k++) {
      const x = s[k], hier = lauft && k === l.schritt;
      if (x.marke) {
        const z = l ? x.zeitMs : zeiten[k];
        if (z) t = hier ? Math.max(z, jetztMs) : z;
        if (x.pi != null && st[x.pi] == null) st[x.pi] = t;
        continue;
      }
      if (x.pi != null && st[x.pi] == null) st[x.pi] = hier ? t - (l.tImSchritt || 0) * 1000 : t;
      t += (hier ? Math.max(0, x.sek - (l.tImSchritt || 0)) : x.sek) * 1000;
    }
    return st;
  }
  /** 0.9.28: Kachel-Zeilen vor die erste Listenzeile setzen, die später (oder gleichzeitig) beginnt; der Rest zuunterst. */
  mitFixNachZeit(zeilenHtml, st) {
    this.fixHtml();
    const fx = this.fixZeilen || [], aus = [];
    let j = 0;
    zeilenHtml.forEach((h, i) => {
      const t = st[i];
      if (t != null) while (j < fx.length && fx[j].startMs <= t) aus.push(fx[j++].html);
      aus.push(h);
    });
    while (j < fx.length) aus.push(fx[j++].html);
    return aus.join('');
  }
  /**
   * 0.9.31 (Markus 19.11.2026: «Beim solo radix … das mit der zeit eingebaut. Wie wäre es … auch im big radix», Entwurf 2 freigegeben):
   * Frequenzliste unter der offenen Programmzeile – Nr · Programmfrequenz · Dauer · Uhrzeit. Gelaufen ✓, laufend «noch m:ss»,
   * was nach der nächsten Zeitmarke käme, fällt weg («entfällt»). Gezeigt: 2 gelaufene, die laufende, 4 kommende; «… weitere» klappt alle auf.
   * Ohne erzwingen höchstens einmal pro Sekunde und nur, wenn die Karte sichtbar ist.
   */
  zeigeFrequenzen(erzwingen = false) {
    const jetztMs = Date.now();
    if (!erzwingen && (jetztMs - (this.fqT || 0) < 1000 || (document.body.classList.contains('einzel') && gezeigt !== this))) return;
    this.fqT = jetztMs;
    if (!erzwingen) {                                               // anderes Programm läuft (oder Zeitmarke erreicht): Liste einmal neu aufbauen
      const l = this.lauf, x = l && l.status !== 'wartet' && l.plan.schritte[l.schritt], pi = x && !x.marke ? x.pi : (x ? x.pi : -1);
      if (pi !== this.fqLaufPi) { this.pruefe(); return; }
      this.zeigeKopfStatus(false);                                  // 0.9.36: «wartet bis …» → «läuft …»
    }
    const box = $('.fq', this.karte);
    if (!box || !this.fqDaten) return;
    this.fqFarbe = 'h';
    let h = '';
    if (this.fqPi >= 0) { try { h = this.frequenzHtml(this.fqPi, jetztMs); } catch (e) { h = ''; } }
    if (!h) h = `<div class="fq-leer">${this.lauf ? '' : 'Programm in der Liste antippen – hier stehen dann seine Frequenzen mit Uhrzeit.'}</div>`;
    if (h !== this.fqHtml) { box.innerHTML = h; this.fqHtml = h; }
    box.className = 'fq fa-' + this.fqFarbe;
  }
  frequenzHtml(pi, jetztMs) {
    const { anzeigen, zeiten, st } = this.fqDaten, l = this.lauf;
    const plan = l ? l.plan : anzeigen.plan, items = l ? l.items : anzeigen.items, it = items[pi];
    if (!it || it.start == null || it.ende <= it.start) return '';
    const s = plan.schritte, lauft = l && l.status !== 'wartet';
    // Einträge: MW-Lücken (0,28 s) zählen zur folgenden Frequenz
    const ein = []; let vor = 0, k0 = it.start;
    for (let k = it.start; k < it.ende; k++) {
      const x = s[k];
      if (x.luecke) { vor += x.sek; continue; }
      ein.push({ k0, k, sek: x.sek + vor, text: fqText(x) }); vor = 0; k0 = k + 1;
    }
    if (!ein.length) return '';
    // nächste Zeitmarke nach dem Programm beendet es
    let schluss = Infinity;
    for (let k = it.ende; k < s.length; k++) if (s[k].marke) { const z = l ? s[k].zeitMs : zeiten[k]; if (z) schluss = z; break; }
    // Startzeiten
    let akt = -1, rest = 0;
    if (lauft && l.schritt >= it.start && l.schritt < it.ende) {
      akt = ein.findIndex(e => l.schritt >= e.k0 && l.schritt <= e.k);
      let schonSek = 0; for (let k = ein[akt].k0; k < l.schritt; k++) schonSek += s[k].sek;
      schonSek += l.tImSchritt || 0;
      rest = Math.max(0, ein[akt].sek - schonSek);
      let t = jetztMs - schonSek * 1000;
      for (let j = akt; j < ein.length; j++) { ein[j].von = t; t += (j === akt ? ein[j].sek : ein[j].sek) * 1000; }
    } else if (lauft && l.schritt >= it.ende && !(st[pi] != null)) {
      akt = ein.length;                                               // schon gelaufen
    } else if (st[pi] != null) {
      let t = st[pi]; for (const e of ein) { e.von = t; t += e.sek * 1000; }
    }
    const pausiert = l && l.status === 'pause' && akt >= 0 && akt < ein.length;
    const e0 = ein[0], einst = (l ? l.einst : anzeigen.einst)[s[e0.k].ei];
    const farbe = farbArt(it, einst && einst.e, s[e0.k]); this.fqFarbe = farbe;
    const n = ein.length, kopf = akt >= 0 && akt < n ? `${akt + 1}/${n}` : akt >= n ? `${n}/${n} gelaufen` : `${n} Frequenz${n === 1 ? '' : 'en'}`;
    const zeile = (j) => {
      const e = ein[j];
      let cls = '', rechts = '';
      if (akt >= 0 && j < akt) { cls = 'd'; rechts = '✓'; }
      else if (j === akt) { cls = 'a'; rechts = pausiert ? 'pausiert' : 'noch ' + mmss(Math.min(rest, (schluss - jetztMs) / 1000)); }
      else if (e.von != null && e.von >= schluss) { cls = 'x'; rechts = 'entfällt'; }
      else if (e.von != null) rechts = nurUhr(e.von);
      return `<div class="r ${cls}"><span>${j + 1}</span><span>${esc(e.text)}</span><span>${fmtDauerKurz(e.sek)}</span><span class="t">${rechts}</span></div>`;
    };
    let von = 0, bis = n;
    if (!this.fqAlle) {
      if (akt >= 0 && akt < n) { von = Math.max(0, akt - 2); bis = Math.min(n, akt + 11); }
      else if (akt >= n) { von = Math.max(0, n - 3); bis = n; }
      else bis = Math.min(n, 12);
    }
    const zurueck = this.fqWahl != null && this.fqLaufPi >= 0 && this.fqWahl !== this.fqLaufPi ? ' <span class="zurueck" data-fq-laufend="1" title="Wieder das laufende Programm zeigen">↩ laufendes</span>' : '';
    let h = `<div class="fk ${farbe}" title="${esc(it.code + ' ' + it.name)}">Frequenzen ${esc(it.code)} · ${kopf}${zurueck}</div><div class="fname">${esc(kurzName(it.name))}</div>`;
    if (von > 0) h += `<div class="r mehr" data-fq-alle="1"><span></span><span>… ${von} ${akt >= 0 && von <= akt ? 'gelaufen' : 'davor'}</span><span></span><span class="t"></span></div>`;
    for (let j = von; j < bis; j++) h += zeile(j);
    if (bis < n) {
      const letzte = ein[n - 1], ende = letzte.von != null ? Math.min(letzte.von + letzte.sek * 1000, schluss) : null;
      h += `<div class="r mehr" data-fq-alle="1"><span></span><span>… ${n - bis} weitere</span><span></span><span class="t">${ende != null ? 'bis ' + nurUhr(ende) : ''}</span></div>`;
    } else if (this.fqAlle && n > 14) h += `<div class="r mehr" data-fq-alle="1"><span></span><span>weniger zeigen</span><span></span><span class="t"></span></div>`;
    return h;
  }
  /** 0.9.36: Status-Pille im Kopf der Karte – läuft / wartet / pausiert / steht, mit «alles fertig». */
  zeigeKopfStatus(steht) {
    const el = $('.kopf-status', this.karte); if (!el) return;
    const l = this.lauf;
    let t = '', c = '';
    if (l) {
      const s = l.plan.schritte[l.schritt], it = s && l.items[s.pi];
      let fertig = '';
      try { const z = laufZeiten(l); fertig = z.listeEnde ? ` · fertig ${uhrKurz(z.listeEnde)}` : ''; } catch (e) { /* egal */ }
      if (l.status === 'pause') { t = 'pausiert'; c = 'w'; }
      else if (l.status === 'wartet') { t = l.startUmMs ? `wartet · Start ${uhrKurz(l.startUmMs)}` : 'wartet'; c = 'w'; }
      else if (s && s.marke) { t = `wartet bis ${uhrKurz(s.zeitMs || Date.now())}${fertig}`; c = 'w'; }
      else { const ein = l.einst[s && (s.ei ?? l.aktivEi)]; t = `läuft${fertig}`; c = it ? farbArt(it, ein && ein.e, s).replace('f-', '') : 'h'; }
    } else if (steht) { t = 'steht'; c = 'steht'; }
    el.hidden = !t; el.textContent = t; el.className = 'kopf-status ' + c;
  }
  markiereAktiv() {
    const l = this.lauf, pi = l && l.plan.schritte[l.schritt] ? l.plan.schritte[l.schritt].pi : -1;
    const vs = $('.vorschau', this.karte);
    let akt = null;
    // 0.9.22 (Markus 11.11.2026): aktive Zeile in der Vorschau in derselben Farbe wie der Balken in der Liste
    const st = l && l.plan.schritte[l.schritt], ein = st && !st.marke ? l.einst[st.ei ?? l.aktivEi] : null;
    const farbe = !st ? '' : st.marke ? 'w' : farbArt(l.items[st.pi], ein && ein.e, st);
    for (const row of vs.querySelectorAll('.p')) {
      const ja = +row.dataset.pi === pi; row.classList.toggle('aktiv', ja); if (ja) akt = row;
      for (const f of ['k', 'h', 'm', 'v', 'w']) row.classList.toggle('f-' + f, ja && f === farbe);
    }
    // 0.9.21: wechselt das laufende Programm, Vorschau und Liste dorthin scrollen (nicht, solange die Maus in der Vorschau ist)
    // 0.9.35 (Markus 19.11.2026: «Dual aus» verschob das ganze Bild): nur springen, wenn wirklich ein anderes Programm läuft –
    // nicht schon, weil sich der Text der Liste geändert hat (Dual, NF/HF, Name)
    const zNr = l && l.plan.schritte[l.schritt] && l.items[l.plan.schritte[l.schritt].pi] ? l.items[l.plan.schritte[l.schritt].pi].zeilenNr : -1;
    const neu = pi !== this.balkenPi || zNr !== this.balkenZeile;
    this.balkenPi = pi; this.balkenZeile = zNr; this.balkenText = l && l.listeText;
    if (neu && akt && !vs.matches(':hover') && (akt.offsetTop < vs.scrollTop || akt.offsetTop + akt.offsetHeight > vs.scrollTop + vs.clientHeight))
      vs.scrollTop = Math.max(0, akt.offsetTop - 30);
    this.zeigeBalken(neu);
  }
  /**
   * 0.9.21 (Markus 11.11.2026: «in diesem feld auch markieren was gerade läuft … ein halb transparenter balken darüber»): Balken über der
   * laufenden Zeile der Programmliste, Farbe wie das Programm (rot Killing, blau Healing, grün Peptid/Preset, violett MW, gelb wartet
   * auf Zeitmarke). Während im Feld getippt wird (Text ≠ laufende Liste), ist er weg.
   */
  zeigeBalken(scrollen = false) {
    // 0.9.32: statt Balken über dem Feld färbt das Bild hinter dem Feld die laufende Zeile (stimmt auch bei umbrochenen Zeilen)
    const li = $('.liste', this.karte), bild = $('.liste-bild', this.karte);
    if (!li || !bild) return;
    // 0.9.48 (Out of Memory): «Liste bearbeiten» zugeklappt -> das Bild hinter dem Feld (eine Zeile pro Listenzeile, bei langen
    // Listen über 1000) gar nicht aufbauen; beim Aufklappen kommt es sofort (toggle -> zeigeBalken)
    const wl = $('.wz-liste', this.karte);
    if (wl && !wl.open) { if (bild.firstChild) bild.textContent = ''; this.bildText = null; this.bildAktiv = null; return; }
    const l = this.lauf, s = l && l.plan.schritte[l.schritt], it = s && l.items[s.pi];
    const m = this.markenDaten, passt = m && li.value === m.text;
    const opt = { md: passt ? m.md : {}, steht: passt && m.steht, bis: it && it.zeilenNr != null && li.value === l.listeText && l.status !== 'wartet' ? it.zeilenNr : -1 };
    const schl = li.value + '\u0000' + JSON.stringify(opt);
    if (schl !== this.bildText) { this.bildText = schl; bild.innerHTML = listeBildHtml(li.value, opt); this.bildAktiv = null; }
    let z = -1, cls = '';
    if (it && it.zeilenNr != null && li.value === l.listeText) {
      const ein = s.marke ? null : l.einst[s.ei ?? l.aktivEi];
      z = it.zeilenNr; cls = s.marke ? 'w' : farbArt(it, ein && ein.e, s);
    }
    const key = z + '|' + cls;
    if (key !== this.bildAktiv) {
      for (const d of bild.querySelectorAll('.lz.aktiv')) d.classList.remove('aktiv', 'k', 'h', 'm', 'v', 'w');
      const d = z >= 0 ? bild.children[z] : null;
      if (d) d.classList.add('aktiv', cls);
      this.bildAktiv = key;
    }
    if (scrollen && z >= 0 && document.activeElement !== li) {
      const d = bild.children[z];
      if (d && (d.offsetTop < li.scrollTop || d.offsetTop + d.offsetHeight > li.scrollTop + li.clientHeight)) li.scrollTop = Math.max(0, d.offsetTop - d.offsetHeight - 6);
    }
    bild.scrollTop = li.scrollTop;
  }
  /** 0.9.21: In der Einzelansicht reicht die Vorschau bis zum Fensterrand – sie scrollt für sich, die Liste darüber bleibt sichtbar. */
  vorschauHoehe() {
    const vs = $('.vorschau', this.karte);
    if (!vs) return;
    if (!document.body.classList.contains('einzel') || !this.karte.classList.contains('gezeigt')) { vs.style.maxHeight = ''; return; }
    if (window.innerWidth >= 980) { vs.style.maxHeight = ''; const f = $('.fq-panel', this.karte); if (f) f.style.maxHeight = ''; return; }   // 0.9.39: breit regelt das CSS (ruhige Höhe)
    const kopf = ($('#kopfbereich') || {}).offsetHeight || 0;
    const ab = vs.getBoundingClientRect().top - this.karte.getBoundingClientRect().top;
    vs.style.maxHeight = Math.max(220, window.innerHeight - kopf - ab - 28) + 'px';
    const fp = $('.fq-panel', this.karte);                           // 0.9.32: Frequenzliste rechts bis zum Fensterrand
    if (fp && window.innerWidth >= 980) fp.style.maxHeight = Math.min(380, Math.max(200, window.innerHeight - kopf - (fp.getBoundingClientRect().top - this.karte.getBoundingClientRect().top) - 60)) + 'px';   // 0.9.36: Werkzeuge darunter bleiben sichtbar
  }

  sperre(laufend) {
    for (const s of ['.nr', '.nr-zurueck', '.nr-weiter', '.preset', '.durchlaeufe', '.btn-testen', '.btn-heute']) $(s, this.karte).disabled = laufend;
    $('.btn-start', this.karte).disabled = laufend || !this.vorbereitet;
    $('.btn-stop', this.karte).disabled = !laufend && !this.imTest;
    $('.btn-naechste-f', this.karte).disabled = !laufend;
    $('.btn-naechstes-p', this.karte).disabled = !laufend;
    const bp = $('.btn-pause', this.karte); bp.disabled = !laufend; if (!laufend) { bp.textContent = '⏸ Pause'; bp.classList.remove('an'); }   // 0.9.29
    this.karte.classList.toggle('laeuft', laufend);
    if (!laufend) $('.btn-heute', this.karte).disabled = !this.blatt();
  }

  /** Ausgänge aus (XM: w61/w62, GX: je Kanal aus und Amplitude 0). */
  ausBefehle() { return this.gx ? K.GX.aus() : [['Ausgang 1 aus', K.Befehl.ausgang(0, false)], ['Ausgang 2 aus', K.Befehl.ausgang(1, false)]]; }

  /** Befehle senden. Gehören sie zu einem Lauf, der inzwischen gestoppt wurde, wird der Rest nicht mehr gesendet (0.6.6):
   *  sonst kamen z. B. «Ausgang ein» nach den Stopp-Befehlen an. */
  async sende(liste) {
    const lauf = this.lauf;
    for (const [text, befehl, timeout] of liste) {
      if (lauf && this.lauf !== lauf) throw new Error(ABGEBROCHEN);
      try { await this.leitung.sende(befehl, timeout); if (!this.leise) this.log(`${text} ✓`); }
      catch (e) { this.log(`${text}: ${e.message}`, 'fehler'); throw e; }
    }
  }

  /** Zuordnung prüfen: Display des angeschlossenen Generators zeigt die Kartennummer als Frequenz (Ausgänge aus, kein Signal). */
  async teste() {
    if (this.lauf) return;
    if (this.gx) return this.testeGX();
    try {
      if (!(await this.verbinde())) return;
      const nr = parseInt(this.einst.nr, 10);
      const z = K.neuerZustand();
      await this.sende([['Ausgang 1 aus', K.Befehl.ausgang(0, false)], ['Ausgang 2 aus', K.Befehl.ausgang(1, false)], ...K.frequenzBefehle(nr, nr, z)]);
      this.setzeStatus(`Test: Display zeigt ${nr} Hz. Steht am Generator die Nummer ${nr}? Sonst mit ◀ ▶ die Nummer des Generators einstellen. Ende mit «Test beenden» oder Stopp.`, 'warnung');
      this.log(`Test: ${nr} Hz auf dem Display`);
      this.setzeTest(true);
    } catch (e) { this.verbunden = false; this.zeigeVerbindung('fehler', 'keine Antwort'); this.setzeStatus('Test fehlgeschlagen: ' + e.message + ' – nochmals «Testen» (verbindet neu)', 'fehler'); }
  }

  /** Test-Zustand: Knopf heisst «Test beenden», Stopp ist aktiv. */
  setzeTest(an) {
    this.imTest = an;
    $('.btn-testen', this.karte).textContent = an ? 'Test beenden' : 'Testen';
    $('.btn-testen', this.karte).classList.toggle('aktiv', an);
    if (!this.lauf) $('.btn-stop', this.karte).disabled = !an;
  }
  /** Test beenden: Ausgänge sicher aus, Karte wieder bereit. (Die Zahl bleibt auf dem Display, bis ein Programm startet.) */
  async beendeTest() {
    if (this.gx) return this.beendeTestGX();
    this.setzeTest(false);
    try { await this.sende([['Ausgang 1 aus', K.Befehl.ausgang(0, false)], ['Ausgang 2 aus', K.Befehl.ausgang(1, false)]]); } catch (e) { /* Gerät weg */ }
    this.setzeStatus('Test beendet – bereit');
    this.log('Test beendet');
  }

  // ---------------------------------------------------------------- GeneratorX Pro: Test (0.6.4, Takt 0.6.6)
  /** Eine Zeile an den GX schicken, Befehl und Antwort ins Protokoll. Rückgabe: Antwort (Text, evtl. leer). */
  async gxSende(text, warte = 700) {
    const zeile = /\r?\n$/.test(text) ? text : text + '\r\n';
    const a = await this.leitung.roh(zeile, warte);
    this.log(`GX → ${zeigeRoh(zeile, 120)}   ← ${a ? zeigeRoh(a, 300) : '(keine Antwort)'}`);
    return a;
  }
  /** GX-Test: Anschluss mit 115200 öffnen, Firmware fragen, Ausgänge aus, Kartennummer als Frequenz auf beide Ausgänge. */
  async testeGX() {
    if (this.lauf) return;
    const G = K.GX, nr = parseInt(this.einst.nr, 10);
    this.setzeTest(true);
    $('.gx-test', this.karte).hidden = false;
    $('.protokoll', this.karte).open = true;
    $('.protokoll pre', this.karte).textContent = this.protokoll.join('\n');
    const c = $('.chip', this.karte);
    try {
      await this.leitung.oeffne(G.BAUD);
      this.log(`GX-Test: Anschluss offen mit ${G.BAUD} Baud`);
      c.className = 'chip gx offen'; c.textContent = `${this.leitung.p ? this.leitung.p.com + ' · ' : ''}GX Pro · Test`;
      const ver = await this.gxSende(G.version);
      const aus = await this.gxSende(G.ausgaenge(0, 0));
      if (/:err/.test(aus)) { this.zeigeVerbindung('fehler', 'gesperrt'); this.setzeStatus(`GX-Test: ${GX_GESPERRT}`, 'fehler'); return; }
      if (!/:ok/.test(aus)) { this.setzeStatus(`GX-Test: ${ver ? 'Der GX antwortet, aber nicht mit «:ok»' : 'Keine Antwort vom GX'} (siehe Protokoll). Eingeschaltet? USB-Kabel?`, 'fehler'); return; }
      for (const [, z] of G.grundstellung()) await this.gxSende(z, 250);
      await this.gxSende(G.frequenz(0, nr));
      await this.gxSende(G.frequenz(1, nr));
      this.setzeStatus(`GX-Test: Display zeigt ${nr} Hz auf Out1 und Out2 (Ausgänge aus). Ist das der GX mit der Nummer ${nr}? Sonst mit ◀ ▶ umstellen. Ende mit «Test beenden».`, 'warnung');
    } catch (e) {
      this.log(`GX-Test: ${e.message}`);
      this.setzeStatus(`GX-Test: Anschluss lässt sich nicht öffnen (${e.message}). Spooky2 ganz geschlossen?`, 'fehler');
    }
  }
  /** GX-Test beenden: Ausgänge aus, Anschluss wieder frei für Spooky2. */
  async beendeTestGX() {
    this.setzeTest(false);
    $('.gx-test', this.karte).hidden = true;
    try { if (this.leitung.offen) for (const [, z] of K.GX.aus()) await this.gxSende(z, 250); } catch (e) { /* Gerät weg */ }
    try { await this.leitung.schliesse(); } catch (e) {}
    this.verbunden = false;
    this.log('GX-Test beendet, Anschluss wieder frei');
    this.zeigeGX();
    this.setzeStatus('GX-Test beendet – Anschluss wieder frei für Spooky2', 'gx');
  }
  /** Eigene Zeile aus dem GX-Testfeld senden (für Versuche, die Claude im Chat vorgibt). */
  async gxEigene() {
    const feld = $('.gx-befehl', this.karte), text = feld.value.trim();
    if (!text || !this.imTest) return;
    try { await this.gxSende(text); feld.select(); }
    catch (e) { this.log(`GX: ${e.message}`); this.setzeStatus(`GX: ${e.message}`, 'fehler'); }
  }

  // ---------------------------------------------------------------- Ablauf
  async starte(stand = null, sofort = false) {
    if (this.lauf) return;
    if (this.imTest) { if (this.gx) await this.beendeTestGX(); else this.setzeTest(false); }
    const v = this.pruefe();
    if (!v) return;
    if (stand && stand.liste !== this.einst.liste) stand = null;
    // 0.9.46: dieselbe Liste nochmals gestartet (nach Stopp oder Neuladen «Start» statt «Weiter»): Zeitplan von heute behalten
    const frueher = stand || sofort || this.einst.startUm ? null
      : this.fortsetzen && this.fortsetzen.liste === this.einst.liste && this.fortsetzen.marken ? this.fortsetzen
      : this.zuletzt && this.zuletzt.liste === this.einst.liste ? this.zuletzt : null;
    this.fortsetzen = null;
    $('.btn-weiter', this.karte).hidden = true;
    let startUmMs = null;
    if (stand?.startUm && stand.status === 'wartet') startUmMs = stand.startUm;
    else if (!stand && !sofort && this.einst.startUm) {
      const [h, m] = this.einst.startUm.split(':').map(Number);
      const d = new Date(); d.setHours(h, m, 0, 0);
      if (d.getTime() <= Date.now()) {
        d.setDate(d.getDate() + 1);
        if (!confirm(`Startzeit ${this.einst.startUm} ist heute schon vorbei.\n\nOK = erst morgen um ${this.einst.startUm} starten\nAbbrechen = nicht starten (Feld «Start um» leeren für sofort)`)) return;
      }
      startUmMs = d.getTime();
    }
    const schritt = stand && stand.schritt < v.plan.schritte.length ? stand.schritt : 0;
    this.lauf = {
      plan: v.plan, items: v.items, einst: v.einst, listeText: this.einst.liste, warnungen: [],
      schritt, tImSchritt: stand && schritt === stand.schritt ? stand.tImSchritt ?? 0 : 0, durchlauf: stand?.durchlauf ?? 1,
      durchlaeufe: this.einst.durchlaeufe, zustand: K.neuerZustand(), status: startUmMs ? 'wartet' : 'einrichten',
      startUmMs, letzterTick: null, letzterTakt: null, beschaeftigt: false, aktivEi: null, aktivPi: null,
      geloggt: stand?.geloggt ?? null,                                // 0.7.9: «Durchlauf:Programm», das schon im Laufbuch steht
      gestartet: stand ? (stand.gestartet || ersetztHeute(this.einst.nr)) : Date.now(),   // 0.9.46: Beginn dieses Durchlaufs (fürs «heute gelaufen»)
    };
    if (frueher) {
      const k = wiederAb(v.plan.schritte, frueher.marken, Date.now());
      if (k > 0) { this.lauf.schritt = k; this.log(`⏰ Gleiche Liste wieder gestartet – Zeitplan von heute bleibt, weiter ab ${v.plan.schritte[k].um} (${fmtStart(v.plan.schritte[k].zeitMs)})`); }
    }
    this.zuletzt = null;
    this.rechneMarken(startUmMs || Date.now());
    if (stand) this.holeNach(stand);                                   // 0.9.17
    this.sperre(true);
    this.pruefe();
    speichereAlle();
    if (startUmMs) this.setzeStatus(`Wartet bis ${fmtStart(startUmMs)}`, 'warnung');
  }

  /** Generator auf das Preset des aktuellen (bzw. nächsten klingenden) Schritts einrichten. */
  async einrichten() {
    const l = this.lauf;
    l.beschaeftigt = true;
    try {
      const s = l.plan.schritte;
      let ei = s[l.schritt].ei;
      if (s[l.schritt].pause) { const n = s.slice(l.schritt).find(x => !x.pause) || s.find(x => !x.pause); if (n) ei = n.ei; }
      const ein = l.einst[ei], key = ein.key;
      const fs = s.slice(l.schritt).find(x => !x.pause && x.ei === ei) || s[l.schritt], fArt = farbArt(l.items[fs.pi], ein.e, fs);
      this.zeigePreset(ein.e.name, true, fArt);
      this.setzeStatus(`Generator wird eingerichtet: ${ein.e.name || 'Preset'} …`);
      if (!this.verbunden || !this.leitung.offen) {
        if (this.gx) { if (!(await this.verbindeGX())) throw new Error(this.gxGrund || 'GX Pro nicht bereit'); }
        else if (!(await this.verbinde())) throw new Error('Generator antwortet nicht');
      }
      if (!this.lauf) return;
      await this.sende(this.gx ? K.gxEinrichtung(ein.e, daten.wellen, `RADIX ${this.einst.nr} - ${ein.e.name}`) : K.einrichtung(ein.e, daten.wellen));
      if (!this.lauf) return;
      l.aktivEi = l.einst.findIndex(x => x.key === key);
      this.zeigePreset(ein.e.name, false, fArt);
      this.log(`Preset aktiv: ${ein.e.name}`);
      l.status = 'laeuft';
      speichereAlle();
      l.zustand = K.neuerZustand();
      l.letzterTick = performance.now();        // Einrichtzeit zählt nicht zur Programmzeit
      await this.spieleSchritt(true);
    } catch (e) {
      if (this.lauf !== l) return;                                // inzwischen gestoppt: kein Fehler
      this.verbunden = false; this.zeigeVerbindung('fehler', this.gx && this.gxGrund === GX_GESPERRT ? 'gesperrt' : 'keine Antwort');
      this.stoppe(this.gx && this.gxGrund && e.message === this.gxGrund ? e.message : 'Fehler beim Einrichten: ' + e.message, true);
    } finally { if (this.lauf) this.lauf.beschaeftigt = false; }
  }

  /** Aktuellen Schritt an den Generator geben (bei Wechsel, Sweep-Fortschritt oder Wobble-Takt). */
  async spieleSchritt(neu) {
    const l = this.lauf;
    const s = l.plan.schritte[l.schritt];
    const b = [];
    const ausgaenge = this.gx ? K.gxAusgangBefehle : K.ausgangBefehle;
    if (s.pause && !s.marke) {                   // 0.7.3: Lücke und Pause wie Spooky2 – Amplitude 0, Ausgänge bleiben an (Mitschnitt 29.10.2026)
      if (!l.zustand.ampNull) { const e = l.einst[s.ei ?? l.aktivEi]?.e; if (e) { b.push(...K.amplitudeBefehle(e, true, this.gx)); l.zustand.ampNull = true; } }
    } else if (s.pause) b.push(...ausgaenge(false, l.zustand));   // Warten auf Zeitmarke («um 6.00»): Ausgänge aus
    else {
      const e = l.einst[s.ei].e, { f1, f2 } = K.frequenzenBei(s, l.tImSchritt, e);
      b.push(...(this.gx ? K.gxFrequenzBefehle(f1, f2, l.zustand, neu, e.out2Modus.art === 'gleich') : K.frequenzBefehle(f1, f2, l.zustand)));
      if (l.zustand.ampNull) { b.push(...K.amplitudeBefehle(e, false, this.gx)); l.zustand.ampNull = false; }
      b.push(...ausgaenge(true, l.zustand));
      l.f1 = f1; l.f2 = f2;
    }
    l.letzterTakt = K.taktBei(s, l.tImSchritt);
    this.leise = !neu || s.mw;                   // Wobble-, Sweep- und MW-Schritte nicht einzeln protokollieren
    try { if (b.length) await this.sende(b); } finally { this.leise = false; }
    if (neu) {
      if (s.pi !== l.aktivPi) {
        l.aktivPi = s.pi; const it = l.items[s.pi]; this.log(s.marke ? `${it.code} ${it.name}` : `Programm ${progNr(l.items, s.pi)}/${progAnz(l.items)}: ${it.code} ${it.name}`); this.markiereAktiv();   // 0.8.7 Zähler, 0.8.9 Balken wieder richtig
        const ein = l.einst[l.aktivEi]; if (ein && !s.marke) this.zeigePreset(ein.e.name, false, farbArt(it, ein.e, s));   // 0.7.6: Farbe folgt dem Programm
      }
      if (!s.mw) this.log(s.marke ? `Schritt ${l.schritt + 1}/${l.plan.schritte.length}: Ausgänge aus, warten bis ${fmtStart(s.zeitMs)}` : `Schritt ${l.schritt + 1}/${l.plan.schritte.length}: ${s.pause ? 'Pause' : `${fmtHz(l.f1)} / ${fmtHz(l.f2)}`} für ${s.sek} s`);
      this.laufbuchPruefen(s);
    }
  }

  /**
   * 0.7.9: Endlosschleife (Durchläufe 0): Programmstart ins Laufbuch – einmal pro Programm und Durchlauf, nur am Anfang des
   * Programms (nicht beim Fortsetzen mitten drin). Zeitmarken und eigene Frequenzzeilen ohne Nummer kommen nicht hinein.
   * 0.9.19 (Markus 09.11.2026, Gen 23 Anti-Aging lief, Tag 9 blieb leer: «die tagesliste sollte komplett sein. von wem auch immer
   * ausgefüllt»): jeder Programmstart kommt ins Laufbuch – auch Listen mit Durchläufen, gestartet von Hand oder per «→ RADIX».
   * Die Kontrollapp trägt ihn in die Tageszeile des Start-Tags ein; steht die Nummer dort schon (z. B. selbst geschrieben und
   * mit «→ RADIX» geschickt), kommt nichts doppelt. Laufbuch-Zeilen (↻) schickt die Kontrollapp nie zurück an RADIX.
   */
  laufbuchPruefen(s) {
    const l = this.lauf;
    if (!l || !s || s.marke) return;
    const it = l.items[s.pi];
    if (!it || it.r.art === 'zeit' || l.schritt !== it.start) return;
    const key = `${l.durchlauf}:${s.pi}`;
    if (l.geloggt === key) return;
    l.geloggt = key;
    const e = K.laufbuchEintrag({ t: Date.now(), gen: this.einst.nr, code: it.code, name: it.name.replace(/ · Lauf \d+\/\d+$/, ''), sek: it.sek, durchlauf: l.durchlauf });
    if (!e) return;
    laufbuchNotiere(e);
    this.log(`→ Kontrollblatt (${it.handy ? 'Handy-Auftrag' : l.durchlaeufe ? 'Liste' : 'Endlosschleife'}): ${e.code}${e.var ? ' ' + e.var : ''}${laufbuch.handle ? '' : ' – Laufbuch noch nicht gewählt, wartet'}`);
  }

  /**
   * 0.9.9: Handy-Auftrag ausführen. Rückgabe { status, text, extra? }.
   * anhaengen: läuft er, kommt es hinten dran (nie in eine Endlosschleife); steht er mit leerer Liste, wird gesetzt und gestartet;
   * steht etwas Ungestartetes in der Liste oder wartet ein Lauf auf «Weiter», bleibt alles unberührt.
   * ersetzen: stoppen, Liste ersetzen, starten. stoppen: nur stoppen (Liste bleibt).
   */
  async handyAuftrag(a) {
    const nr = zahl(this), b = this.blatt(), kunde = b && b.name ? b.name.trim() : '';
    if (a.kunde && !K.kundePasst(kunde, a.kunde)) return { status: 'abgelehnt', text: `Generator ${nr} gehört ${kunde ? `«${kunde}»` : 'niemandem (Kontrollblatt)'}, nicht «${a.kunde}»` };
    if (this.imTest) {                                                 // 0.9.17: nach Neustart «Alle testen» – Auftrag beendet den Test wie «Start» (Ausgänge waren aus)
      this.log('Test beendet für Handy-Auftrag');
      if (this.gx) await this.beendeTestGX(); else this.setzeTest(false);
    }
    const zeilen = a.zeilen.map(z => K.handyZeile(handyMitName(z))), codes = a.zeilen.filter(z => !K.zeitmarke(z) && !K.loopmarke(z)).map(z => z.split(/\s{2,}|\t/)[0]).join(', ');
    this.log(a.fixKachel ? `🗓 ${a.text}` : `📱 Handy-Auftrag (${a.art})${a.text ? ': ' + a.text : ''}`);   // 0.9.25
    if (a.art === 'stoppen') {
      if (!this.lauf) return { status: 'gestoppt', text: 'lief nicht' };
      await this.stoppe('Gestoppt per Handy-Auftrag');
      this.durchlaeufeZurueck(true);                                    // 0.9.18
      return { status: 'gestoppt', text: 'gestoppt, Liste bleibt' };
    }
    if (a.art === 'ersetzen') {
      if (this.lauf) await this.stoppe('Gestoppt für Handy-Auftrag (ersetzen)');
      this.fortsetzen = null; $('.btn-weiter', this.karte).hidden = true;
      return this.handyNeu(a, zeilen, codes);
    }
    if (this.lauf && this.lauf.status === 'wartet') {                // 0.9.10: gestartet mit «Start um», wartet noch: Neues davor, jetzt starten
      if (!this.lauf.durchlaeufe) return { status: 'abgelehnt', text: 'wartet in Endlosschleife – das Programm käme jeden Tag wieder. Nichts geändert' };
      return this.handyVorWartend(a, zeilen, codes);
    }
    if (this.lauf) {
      // 0.9.47 (Markus 22.11.2026, Nina Gen 16: «ich verstehe nicht, warum das nicht sofort geändert wird wie vorher»): auch in der
      // Endlosschleife – das Neue bekommt «[1×]», läuft einmal direkt hinter dem laufenden Programm (bzw. vor der nächsten Zeitmarke)
      // und kommt beim nächsten Durchlauf aus der Liste (einmalWeg). Die Endlos-Liste selbst bleibt unverändert.
      const endlos = !this.lauf.durchlaeufe;
      const um = this.naechsteMarke();                               // 0.9.10: Zeitmarke voraus (wartet dort oder kommt noch): Neues kommt davor
      const vorher = this.einst.liste, meldungen = [], melde = Object.getPrototypeOf(this).melde;
      this.melde = (t, k) => { meldungen.push(t); melde.call(this, t, k); };
      try { this.fuegeZeilenAn(zeilen, '', um || '', { einmal: true }); } finally { delete this.melde; }   // 0.9.20: nur dieser Durchlauf
      if (this.einst.liste === vorher) return { status: 'fehler', text: meldungen.join(' · ') || 'nicht angehängt' };
      let ende = null; try { ende = laufZeiten(this.lauf).listeEnde; } catch (e) { /* egal */ }
      const warn = meldungen.find(t => /Achtung/.test(t));
      const einm = endlos ? ' (einmal, Endlos-Liste bleibt)' : '';
      if (!um) return { status: 'angehaengt', text: `angehängt: ${codes}${einm}${warn ? ' – ' + warn : ''}`, extra: ende ? { ende } : {} };
      const teil = this.bisMarke(), startet = this.lauf.status === 'einrichten';
      const extra = { ...(ende ? { ende } : {}), ...(teil ? { teilEnde: teil.endeMs, marke: teil.um, abbruch: teil.abbruch } : {}) };
      return { status: startet ? 'gestartet' : 'angehaengt', text: `vor «um ${um}» gesetzt: ${codes}${einm}${startet ? ' – startet jetzt' : ''}${warn ? ' – ' + warn : ''}`, extra };
    }
    if (this.fortsetzen) return { status: 'abgelehnt', text: 'ein Lauf wartet auf «Weiter» (nach dem Neuladen) – nichts geändert' };
    if (this.einst.liste.trim()) {
      // 0.9.10 (Markus 08.11.2026: «wenn wartende Programme sind, das ich trotzdem noch eines oben drauf packen kann und jetzt starten.
      // Wenn das jetzt gestartete zu lange dauern sollte, stellt es ab und das vorprogrammierte kommt zum zug»)
      const erste = this.einst.liste.split('\n').find(z => z.trim()) || '';
      if (!K.zeitmarke(erste) && !this.einst.startUm) return { status: 'abgelehnt', text: 'in der Liste steht schon etwas ohne Startzeit, das nicht läuft – nichts geändert' };
      if (!this.einst.durchlaeufe) return { status: 'abgelehnt', text: 'vorbereitete Liste in Endlosschleife – das Programm käme jeden Tag wieder. Nichts geändert' };
      if (this.einst.durchlaeufe > HANDY_MAX_DURCHLAEUFE) return { status: 'abgelehnt', text: `vorbereitete Liste mit ${this.einst.durchlaeufe} Durchläufen (mehr als ${HANDY_MAX_DURCHLAEUFE}) – nichts geändert` };
      return this.handyVorWartend(a, zeilen, codes);
    }
    return this.handyNeu(a, zeilen, codes);
  }
  /** 0.9.10: Nächste Zeitmarke ab der laufenden Stelle («21:00»), auch wenn er gerade dort wartet; null = keine. */
  naechsteMarke() {
    const l = this.lauf, s = l && l.plan.schritte[l.schritt];
    if (!s) return null;
    const zeilen = this.einst.liste.split('\n'), ab = l.items[s.pi].zeilenNr;
    for (let i = s.marke ? ab : ab + 1; i < zeilen.length; i++) { const m = K.zeitmarke(zeilen[i]); if (m) return m; }
    return null;
  }
  /** 0.9.10: Was bis zur nächsten Zeitmarke noch läuft: { um, endeMs (fertig oder Abbruch), abbruch } oder null (keine Marke voraus). */
  bisMarke() {
    const l = this.lauf;
    if (!l) return null;
    const s = l.plan.schritte;
    let k = l.schritt;
    if (s[k] && s[k].marke) return null;                            // wartet schon an der Marke: nichts davor
    let sek = -l.tImSchritt;
    for (; k < s.length && !s[k].marke; k++) sek += s[k].sek;
    if (k >= s.length || !s[k].zeitMs) return null;
    const start = l.status === 'wartet' && l.startUmMs ? l.startUmMs : Date.now(), fertig = start + Math.max(0, sek) * 1000;
    return { um: s[k].um, endeMs: Math.min(fertig, s[k].zeitMs), abbruch: fertig > s[k].zeitMs };
  }
  /**
   * 0.9.10: Liste wartet (beginnt mit «um 21:00» oder «Start um» ist gesetzt, nicht gestartet bzw. wartet noch auf die Startzeit):
   * Handy-Zeilen oben drauf, die Startzeit wird zur Zeitmarke darunter, sofort starten. Dauert das Neue zu lange, bricht es an der
   * Zeitmarke ab und das Vorbereitete läuft pünktlich (wie jede Zeitmarke). Fehler = alles wie vorher.
   * 0.9.11 (Olga, Liste «um 21:00 …» mit 2 Durchläufen): Das Neue soll nur einmal laufen. Die Durchläufe des Vorbereiteten werden darum
   * ausgeschrieben (Liste n-mal hintereinander, Durchläufe 1) – gleich wie die Durchläufe selbst: jede Zeitmarke die nächste Uhrzeit
   * nach der vorherigen (Sa 21:00 -> So 21:00), ohne Zeitmarke geht es sofort weiter. «Start um» gilt nur für den ersten Durchlauf.
   */
  async handyVorWartend(a, zeilen, codes) {
    const alt = this.einst.liste, altStartUm = this.einst.startUm, wartete = this.lauf && this.lauf.status === 'wartet' ? this.lauf.startUmMs : null;
    const altDurch = this.einst.durchlaeufe, n = Math.max(1, (wartete ? this.lauf.durchlaeufe : altDurch) || 1);
    let marke = '';
    if (wartete) { const d = new Date(wartete); marke = `um ${zwei(d.getHours())}:${zwei(d.getMinutes())} am ${K.datumText(d)}`; }
    else if (altStartUm) marke = `um ${altStartUm}`;
    const altZeilen = alt.replace(/\s+$/, '').split('\n');
    const wdh = []; for (let d = 2; d <= n; d++) wdh.push(...altZeilen);     // 0.9.11: Durchläufe ausgeschrieben
    const text = [...zeilen, ...(marke ? [marke] : []), ...altZeilen, ...wdh].join('\n');
    const vor = bereiteListeVor(text, this.einst.standardPreset);
    if (vor.blockiert) return { status: 'fehler', text: vor.warnungen.join(' · ') || 'Liste leer' };
    if (wartete) await this.stoppe('Wartete auf Startzeit – Handy-Auftrag kommt davor, Startzeit bleibt als Zeitmarke');
    this.einst.startUm = ''; $('.start-um', this.karte).value = '';
    this.einst.durchlaeufe = 1; $('.durchlaeufe', this.karte).value = 1;
    $('.liste', this.karte).value = text;
    this.setzeListe(text);
    await this.starte(null, true);
    if (!this.lauf) {
      const grund = $('.status', this.karte).textContent.trim();
      this.einst.startUm = altStartUm; $('.start-um', this.karte).value = altStartUm;
      this.einst.durchlaeufe = altDurch; $('.durchlaeufe', this.karte).value = altDurch;
      $('.liste', this.karte).value = alt; this.setzeListe(alt);          // nicht gestartet: Vorbereitetes wieder wie vorher
      if (wartete) { this.einst.startUm = altStartUm; await this.starte(); }
      return { status: 'fehler', text: `nicht gestartet${grund ? ': ' + grund : ''} – vorbereitete Liste wieder wie vorher` };
    }
    const teil = this.bisMarke(), um = teil ? teil.um : (K.zeitmarke(marke || altZeilen.find(z => z.trim()) || '') || '');
    let ende = null; try { ende = laufZeiten(this.lauf).listeEnde; } catch (e) { /* egal */ }
    const warn = teil && teil.abbruch ? ` – Achtung: um ${teil.um} wird es abgebrochen, das Vorbereitete läuft pünktlich` : '';
    this.log(`📱 Vor die wartende Liste gesetzt (ab ${um}): ${codes}${warn}${n > 1 ? ` · ${n} Durchläufe des Vorbereiteten ausgeschrieben, Durchläufe jetzt 1` : ''}`);
    springeZu(zahl(this));
    return { status: 'gestartet', text: `vor «um ${um}» gesetzt, startet jetzt: ${codes}${n > 1 ? ` (läuft 1-mal, das Vorbereitete ${n}-mal)` : ''}${warn}`,
      extra: { ...(ende ? { ende } : {}), ...(teil ? { teilEnde: teil.endeMs, marke: teil.um, abbruch: teil.abbruch } : {}) } };
  }
  /** Liste setzen und sofort starten (Zeitmarken in der Liste lassen ihn warten). Vorher prüfen: Fehler = nichts anrühren. */
  async handyNeu(a, zeilen, codes) {
    const text = zeilen.join('\n'), vor = bereiteListeVor(text, this.einst.standardPreset);
    if (vor.blockiert) return { status: 'fehler', text: vor.warnungen.join(' · ') || 'Liste leer' };
    this.einst.durchlaeufe = a.durchlaeufe; $('.durchlaeufe', this.karte).value = a.durchlaeufe;
    this.einst.startUm = ''; $('.start-um', this.karte).value = '';
    $('.liste', this.karte).value = text;
    this.setzeListe(text);
    await this.starte(null, true);
    if (!this.lauf) {
      const grund = $('.status', this.karte).textContent.trim();
      $('.liste', this.karte).value = ''; this.setzeListe('');        // nicht gestartet = Liste wieder leer, sonst blockiert sie den nächsten Auftrag
      return { status: 'fehler', text: `nicht gestartet${grund ? ': ' + grund : ''}` };
    }
    let ende = null; try { ende = laufZeiten(this.lauf).listeEnde; } catch (e) { /* egal */ }
    springeZu(zahl(this));
    return { status: 'gestartet', text: `gestartet: ${codes}${a.durchlaeufe === 0 ? ' (endlos)' : a.durchlaeufe > 1 ? ` (${a.durchlaeufe} Durchläufe)` : ''}`, extra: ende ? { ende } : {} };
  }

  // ---------------------------------------------------------------- Pause (0.9.29)
  /**
   * 0.9.29 (Markus 18.11.2026: «es wäre sinnvoll, wenn ich laufende Programme am RADIX pausieren könnte, um auf NF oder HF oder Dual
   * umzustellen. Wenn ich das jetzt machen will, muss ich auf Stopp drücken, dann ist eh alles durch und ich muss von vorne beginnen.»):
   * «⏸ Pause» schaltet die Ausgänge aus und hält die Stelle fest (die Zeit steht). In der Vorschau lässt sich jetzt auch das laufende
   * Programm auf NF, HF oder Dual umstellen – es geht beim selben Anteil der Programmzeit weiter. «▶ Weiter» richtet den Generator
   * (ggf. auf das neue Preset) ein und spielt ab dieser Stelle weiter. Eine Zeitmarke, die während der Pause fällig wird, greift beim Weiter.
   */
  pauseKnopf() { const l = this.lauf; if (!l) return; if (l.status === 'pause') this.weiterNachPause(); else this.pausiere(); }
  async pausiere() {
    const l = this.lauf;
    if (!l) return false;
    if (l.status === 'wartet' || (l.plan.schritte[l.schritt] || {}).marke) { this.melde('Wartet gerade (Startzeit/Zeitmarke) – nichts zu pausieren', 'fehler'); return false; }
    if (l.status !== 'laeuft') { this.melde('Wird gerade eingerichtet – gleich nochmals versuchen', 'fehler'); return false; }
    for (let i = 0; l.beschaeftigt && i < 300; i++) await new Promise(r => setTimeout(r, 10));   // nie mitten in einem Befehl
    if (this.lauf !== l || l.status !== 'laeuft' || l.beschaeftigt) return false;
    l.beschaeftigt = true;
    try {
      const t = performance.now();
      l.tImSchritt += (t - l.letzterTick) / 1000; l.letzterTick = t;
      l.status = 'pause'; l.pauseSeit = Date.now();
      const b = (this.gx ? K.gxAusgangBefehle : K.ausgangBefehle)(false, l.zustand);
      if (b.length) await this.sende(b);
      const s = l.plan.schritte[l.schritt], it = l.items[s.pi];
      const gelaufen = l.plan.schritte.slice(it.start, l.schritt).reduce((a, x) => a + x.sek, 0) + l.tImSchritt;
      this.log(`⏸ Pause: ${it.code}${it.dual ? ' [Dual]' : ''} bei ${Math.round(it.sek ? gelaufen / it.sek * 100 : 0)} % (Schritt ${l.schritt - it.start + 1}/${it.ende - it.start}) – Ausgänge aus`);
      const bp = $('.btn-pause', this.karte); bp.textContent = '▶ Weiter'; bp.classList.add('an');
      this.zeigePreset(`pausiert · ${it.code}`, false, 'w');
      this.setzeStatus(`⏸ Pausiert: ${it.code}${it.dual ? ' [Dual]' : ''} – noch ${fmtZeit(Math.max(0, it.sek - gelaufen))}`, 'warnung', 'In der Vorschau jetzt «→ HF/NF» bzw. «Dual» beim laufenden Programm möglich – dann «▶ Weiter» (geht an derselben Stelle weiter). Ausgänge sind aus.');
      speichereAlle();
      this.pruefe();
      return true;
    } catch (e) {
      if (this.lauf !== l) return false;
      this.verbunden = false; this.zeigeVerbindung('fehler', 'keine Antwort');
      this.stoppe('Verbindung verloren: ' + e.message, true);
      return false;
    } finally { if (this.lauf) this.lauf.beschaeftigt = false; }
  }
  weiterNachPause() {
    const l = this.lauf;
    if (!l || l.status !== 'pause') return;
    const s = l.plan.schritte[l.schritt], it = s && l.items[s.pi];
    this.log(`▶ Weiter nach ${fmtZeit((Date.now() - (l.pauseSeit || Date.now())) / 1000)} Pause${it ? `: ${it.code}${it.dual ? ' [Dual]' : ''}` : ''}`);
    l.pauseSeit = null;
    l.aktivEi = null; l.aktivPi = null;                               // Generator neu einrichten (Preset kann gewechselt haben), Ausgänge wieder an
    l.status = 'einrichten';
    const bp = $('.btn-pause', this.karte); bp.textContent = '⏸ Pause'; bp.classList.remove('an');
    speichereAlle();
    this.pruefe();
  }

  /** Vorspulen: der Taktgeber führt den Sprung beim nächsten Takt aus (nie mitten in einem Befehl an den Generator). */
  springe(art) {
    const l = this.lauf;
    if (!l) return;
    if (l.status === 'wartet') { this.melde('Wartet noch auf die Startzeit – nichts zu überspringen', 'fehler'); return; }
    if (l.status === 'pause') { this.melde('Pausiert – zuerst «▶ Weiter»', 'fehler'); return; }   // 0.9.29
    if (art === 'programm') {                                       // würde der Sprung den Generator stoppen? -> nachfragen
      const s = l.plan.schritte, i = l.schritt;
      let j = i;
      while (j + 1 < s.length && s[j + 1].pi === s[i].pi) j++;
      const letztes = !s[i].marke && j + 1 >= s.length && l.durchlaeufe && l.durchlauf >= l.durchlaeufe;
      if (letztes && !confirm(`${l.items[s[i].pi].code === 'Zeile' ? l.items[s[i].pi].name : l.items[s[i].pi].code} ist das letzte Programm – Generator ${this.einst.nr} wird danach gestoppt. Trotzdem überspringen?`)) return;
    }
    l.sprung = art;
  }
  /** Sprung ausführen: Zeit im Schritt ans Ende setzen, der normale Ablauf geht dann zum nächsten Schritt bzw. Programm. */
  fuehreSprungAus(art) {
    const l = this.lauf, s = l.plan.schritte, i = l.schritt, it = l.items[s[i].pi];
    if (s[i].marke) {                                             // Warten auf Zeitmarke abbrechen: sofort weiter
      s[i].zeitMs = Date.now();
      this.log(`⏭ Zeitmarke ${s[i].um} übersprungen – startet sofort`);
      this.melde(`Zeitmarke ${s[i].um} übersprungen`, 'ok');
      return;
    }
    if (art === 'programm') {
      let j = i;
      while (j + 1 < s.length && s[j + 1].pi === s[i].pi) j++;
      l.schritt = j;
      this.log(`⏭ Programm übersprungen: ${it.code} ${it.name}`);
      this.melde(`Übersprungen: ${it.code}`, 'ok');
    } else {
      this.log(`⏭ Schritt ${i + 1} übersprungen (${s[i].pause ? 'Pause' : fmtHz(l.f1)})`);
    }
    l.tImSchritt = s[l.schritt].sek;
  }

  /** Wird regelmässig vom Taktgeber aufgerufen. */
  async tick() {
    const l = this.lauf;
    if (!l || l.beschaeftigt) return;
    if (l.status === 'wartet') {
      if (Date.now() >= l.startUmMs) { l.status = 'einrichten'; } else return;
    }
    if (l.status === 'einrichten') { await this.einrichten(); return; }
    if (l.status !== 'laeuft') return;
    if (Date.now() - (this.gesternGeprueft || 0) > 60000) { this.gesternGeprueft = Date.now(); try { this.gesternWeg(); } catch (e) { this.log('Vergangenes wegnehmen: ' + e.message); } }   // 0.9.21
    const t = performance.now();
    l.tImSchritt += (t - l.letzterTick) / 1000;
    l.letzterTick = t;
    l.beschaeftigt = true;
    try {
      if (l.sprung) { const art = l.sprung; l.sprung = null; this.fuehreSprungAus(art); }
      let gewechselt = false;
      // Zeitmarke weiter unten ist fällig: laufendes Programm beenden, dorthin springen
      const jetztMs = Date.now(), alle = l.plan.schritte;
      let faellig = -1;
      for (const k of planIndex(alle).marken) if (k > l.schritt && jetztMs >= alle[k].zeitMs) faellig = k;   // 0.9.48: nur die Zeitmarken, nicht alle Schritte
      if (faellig >= 0) {
        const vorher = l.items[alle[l.schritt].pi];
        this.log(`⏰ ${alle[faellig].um}: ${alle[l.schritt].marke ? 'Warten' : vorher.code + ' ' + vorher.name} beendet, weiter nach Zeitplan`);
        l.schritt = faellig; l.tImSchritt = 0; gewechselt = true;
      }
      for (;;) {
        const st = l.plan.schritte[l.schritt];
        if (st.marke) {
          if (Date.now() < st.zeitMs) { l.tImSchritt = 0; break; }      // warten, Ausgänge sind aus
          l.tImSchritt = 0;
          this.log(`⏰ ${st.um}: Start nach Zeitplan`);
        } else {
          if (l.tImSchritt < st.sek) break;
          l.tImSchritt -= st.sek;
        }
        l.schritt++;
        gewechselt = true;
        if (l.schritt >= l.plan.schritte.length) {
          l.schritt = 0;
          if (l.durchlaeufe && l.durchlauf >= l.durchlaeufe) { await this.stoppe('fertig'); return; }
          l.durchlauf++; l.gestartet = Date.now();                    // 0.9.46
          this.log(`Durchlauf ${l.durchlauf} beginnt`);
          if (!this.einmalWeg()) { await this.stoppe('fertig'); return; }   // 0.9.20
          const ab = durchlaufAb(l.plan.schritte, Date.now());          // 0.9.8: frische Zeiten, nicht die von gestern
          for (const x of l.plan.schritte) if (x.marke) x.zeitMs = null;
          this.rechneMarken(ab);
          speichereAlle();                                              // 0.9.17: neue Zeiten gesichert (fürs Nachholen)
        }
      }
      const s = l.plan.schritte[l.schritt];
      if (!s.pause && s.ei !== l.aktivEi) {          // anderes Preset: Generator umstellen
        this.log(`Preset-Wechsel auf ${l.einst[s.ei].e.name}`);
        l.status = 'einrichten';
        return;
      }
      if (gewechselt) await this.spieleSchritt(true);
      else if (K.taktBei(s, l.tImSchritt) !== l.letzterTakt) await this.spieleSchritt(false);
      { const t = Date.now(); if (gewechselt || !(t - (this.fortschrittT || 0) < 250)) { this.fortschrittT = t; this.zeigeFortschritt(); } }   // 0.9.48: Anzeige 4× pro Sekunde reicht
    } catch (e) {
      if (this.lauf !== l) return;                                // inzwischen gestoppt: kein Fehler
      this.verbunden = false; this.zeigeVerbindung('fehler', 'keine Antwort');
      this.stoppe('Verbindung verloren: ' + e.message, true);
    } finally { if (this.lauf) this.lauf.beschaeftigt = false; }
  }

  zeigeFortschritt() {
    const l = this.lauf; if (!l) return;
    const s = l.plan.schritte[l.schritt], it = l.items[s.pi];
    // 0.9.45 (Markus 20.11.2026, Gen 5 Olga: «das was gelaufen ist sollte doch grau sein»): auch beim Warten auf eine Zeitmarke den Ablauf
    // nachführen – bisher blieb er auf dem Stand vom letzten Programm stehen (gelaufener Block nicht grau, «bis 06.08 Uhr» noch markiert)
    if (s.marke) { this.setzeStatus(`Wartet bis ${fmtStart(s.zeitMs)}, Ausgänge aus`, 'warnung', `Start in ${fmtZeit((s.zeitMs - Date.now()) / 1000)}`); this.zeigeFrequenzen(); return; }
    const vorher = planIndex(l.plan.schritte).cum[l.schritt] + l.tImSchritt;   // 0.9.48: ohne Kopie der Liste
    const was = s.luecke && l.f1 != null ? `Out1 ${fmtHz(l.f1)} · Out2 ${fmtHz(l.f2)}` : s.pause ? 'Pause (0 V, Ausgänge an)' : `Out1 ${fmtHz(l.f1)} · Out2 ${fmtHz(l.f2)}`;   // MW-Lücke: Anzeige bleibt ruhig
    const ein = l.einst[s.ei ?? l.aktivEi];
    const z = laufZeiten(l);
    // 0.9.5: kurz halten, damit nichts umbricht – oben Programm, darunter Programm-/Durchlauf-Zähler mit Ende, zuunterst die Frequenzen
    const vorne = `${it.code} · noch ${fmtZeit(z.progSek)} · fertig ${fmtUhr(z.progEnde)}${z.abbruch ? ' (Zeitmarke)' : ''}`;
    const hinten = `Programm ${progNr(l.items, s.pi)}/${progAnz(l.items)} · Durchlauf ${l.durchlauf}${l.durchlaeufe ? '/' + l.durchlaeufe : ''} · ${!l.durchlaeufe ? 'endlos' : z.listeEnde ? 'alles fertig ' + fmtUhr(z.listeEnde) : 'noch ' + fmtZeit(z.restSek)}\n${was}`;
    this.setzeStatus(vorne, 'ok lauf-' + farbArt(it, ein && ein.e, s), hinten);   // 0.7.6: Laufschrift rot/blau/grün
    $('.balken > div', this.karte).style.width = `${Math.min(100, vorher / l.plan.gesamtSek * 100)}%`;
    this.zeigeFrequenzen();
  }

  async stoppe(grund, fehler = false) {
    const l = this.lauf;
    if (l && l.plan && grund !== 'fertig') { try { this.zuletzt = { liste: l.listeText, marken: markenSichern(l), t: Date.now() }; } catch (e) { /* egal */ } }   // 0.9.46
    this.lauf = null;
    if (fehler) this.laufFehler = true;
    if (l && l.status !== 'wartet' && (!this.gx || this.verbunden)) {   // GX nicht verbunden (gesperrt): nichts senden, Anschluss bleibt zu
      try { await this.sende(this.ausBefehle()); } catch (e) { /* Gerät weg */ }
    }
    if (this.gx && this.leitung.offen) {                            // GX: Anschluss wieder frei (Spooky2), beim nächsten Start neu verbinden
      try { await this.sende([['Anzeige', K.GX.name(`RADIX ${this.einst.nr} - gestoppt`)]]); } catch (e) { /* egal */ }
      try { await this.leitung.schliesse(); } catch (e) { /* schon zu */ }
      this.verbunden = false;
      this.log('GX: Anschluss wieder frei');
    }
    if (this.gx && !fehler) this.zeigeGX(true);
    this.sperre(false);
    this.zeigePreset('');
    $('.balken > div', this.karte).style.width = '0';
    this.log(grund);
    if (grund === 'fertig') this.leereNachLauf();                   // 0.6.9: gelaufen = erledigt, der nächste Tag beginnt mit leerer Liste
    this.setzeStatus(grund === 'fertig' ? `Fertig um ${jetzt()} – Liste geleert (gelaufen ist erledigt)` : grund, fehler ? 'fehler' : grund === 'fertig' ? 'ok' : '');
    speichereAlle();
    this.pruefe();
    this.aktualisiereKunde();
  }
}

// ------------------------------------------------------------------ Übersicht: ein Knopf pro Generator im Kopf
const zahl = (g) => parseInt(g.einst.nr, 10) || 0;

/** Zustand für die Leiste: k = Killing läuft, h = Healing läuft, m = Preset-Programm/Peptid läuft, v = MW läuft, w = wartet/stellt um, f = Fehler, '' = steht. */
function zustand(g) {
  const l = g.lauf, st = $('.status', g.karte);
  if (l) {
    if (l.status !== 'laeuft') return { art: 'w', text: l.status === 'wartet' ? 'wartet auf Startzeit' : l.status === 'pause' ? 'pausiert (Ausgänge aus)' : 'wird eingerichtet' };
    const st = l.plan.schritte[l.schritt];
    if (st && st.marke) return { art: 'w', text: `wartet bis ${st.um}` };
    const e = l.einst[l.aktivEi], name = e ? e.e.name : '';
    return { art: farbArt(st && l.items[st.pi], e && e.e, st), text: `läuft · ${name}` };
  }
  if (g.gx && !st.classList.contains('fehler') && !g.imTest) return { art: 'x', text: 'GeneratorX Pro – bereit, Anschluss frei (verbindet beim Start)' };
  if (st.classList.contains('fehler') && g.aus && !g.laufFehler) return { art: 'aus', text: 'aus (ausgeschaltet oder ohne Strom) – verbindet von selbst, sobald er eingeschaltet ist' };
  if (st.classList.contains('fehler')) return { art: 'f', text: st.textContent };
  return { art: '', text: st.textContent || 'steht' };
}

let leistenStand = '';
function aktualisiereLeiste() {
  const nav = $('#leiste');
  const aktiv = daten.kontrolle ? daten.kontrolle.aktiv : null;
  const liste = [...generatoren].sort((a, b) => zahl(a) - zahl(b)).map(g => {
    const z = zustand(g), kunde = $('.kunde', g.karte).textContent;
    return { nr: zahl(g), art: z.art, titel: `Generator ${g.einst.nr}${kunde ? ' · ' + kunde : ''} · ${z.text}` };
  });
  // Mit Brücke: alle Nummern 1–24 sofort zeigen; noch nicht gemeldete Generatoren blass («fehlt»), damit beim Hochfahren
  // nichts herumspringt und man sieht, welche noch fehlen
  if (modus === 'bruecke') {
    const da = new Set(liste.map(x => x.nr));
    for (let n = 1; n <= hoechsteNummer(); n++) if (!da.has(n)) liste.push({ nr: n, art: 'fehlt', titel: `Generator ${n}: aus (ausgeschaltet oder USB getrennt) – erscheint von selbst, sobald er eingeschaltet ist` });
    liste.sort((a, b) => a.nr - b.nr);
  }
  for (const g of generatoren) g.karte.style.order = zahl(g);          // Karten nach Nummer sortiert
  const gz = gezeigt ? zahl(gezeigt) : null;
  const stand = JSON.stringify([liste, aktiv, gz]);
  if (stand === leistenStand) return;
  leistenStand = stand;
  nav.hidden = liste.length < 1;
  nav.innerHTML = '<div class="nummern">' + liste.map(x => `<button class="lg ${x.art}${x.nr === aktiv ? ' aktiv' : ''}${x.nr === gz ? ' gezeigt' : ''}" data-nr="${x.nr}" title="${esc(x.titel)}"${x.art === 'fehlt' ? ' disabled' : ''}>${x.nr}</button>`).join('') + '</div>' +
    `<span class="legende">rot Killing · blau Healing · grün Peptid/Preset · violett MW · gelb stellt um oder wartet · weiss steht · blass aus · orange umrandet Störung · grau gestrichelt GX Pro bereit (Anschluss frei)</span>`;
  setzeKopfHoehe();
}

// ------------------------------------------------------------------ Einzelansicht: nur der gewählte Generator, ganze Breite
const ANSICHT = 'radix-ansicht';
let ansicht = lade(ANSICHT, { einzel: true, nr: null });
let gezeigt = null;
/** Diesen Generator zeigen (in der Einzelansicht der einzige sichtbare). */
function zeige(g, merken = true) {
  if (!g) return;
  gezeigt = g;
  for (const x of generatoren) x.karte.classList.toggle('gezeigt', x === g);
  requestAnimationFrame(() => { setzeKartenHoehe(); try { g.pruefe(); } catch (e) { /* egal */ } g.vorschauHoehe(); g.zeigeBalken(true); });   // 0.9.21: Karte jetzt sichtbar; 0.9.40 Höhe · 0.9.45: Ablauf frisch (war im Hintergrund nicht nachgeführt)
  if (merken) { ansicht.nr = zahl(g); speichere(ANSICHT, ansicht); }
  aktualisiereLeiste();
}
/** Gemerkten Generator wieder zeigen; ist er (noch) nicht verbunden, vorläufig den mit der kleinsten Nummer, ohne die Wahl zu überschreiben. */
function zeigeGemerkten() {
  const g = generatoren.find(x => zahl(x) === ansicht.nr);
  if (g) { if (g !== gezeigt) zeige(g); return; }
  const erster = [...generatoren].sort((a, b) => zahl(a) - zahl(b))[0];
  if (erster && erster !== gezeigt) zeige(erster, false);
}
function setzeAnsicht(einzel) {
  ansicht.einzel = einzel; speichere(ANSICHT, ansicht);
  document.body.classList.toggle('einzel', einzel);
  $('#btn-ansicht').textContent = einzel ? 'Alle zeigen' : 'Nur gewählten';
  setzeKopfHoehe();
  alleKarten(g => { g.vorschauHoehe(); g.zeigeBalken(); });   // 0.9.21
  setzeKartenHoehe();
  if (gezeigt) zurKarte(gezeigt);
}

/** Zur Karte des Generators mit dieser Nummer gehen (Einzelansicht: nur sie zeigen) und sie kurz hervorheben. */
function springeZu(nr) {
  const g = generatoren.find(x => zahl(x) === Number(nr));
  if (!g) { setzeQuelle('#kontrolle-status', `Blatt ${nr} angeklickt – kein Generator mit Nummer ${nr} verbunden`, 'fehler'); return; }
  zeige(g);
  zurKarte(g, ansicht.einzel ? 'auto' : 'smooth');
  g.karte.classList.remove('markiert'); void g.karte.offsetWidth; g.karte.classList.add('markiert');
}

/** Höhe des stehenbleibenden Kopfs, damit die Karte beim Springen nicht darunter verschwindet. */
function setzeKopfHoehe() {
  document.documentElement.style.setProperty('--kopf', $('#kopfbereich').offsetHeight + 'px');
  setzeKartenHoehe();
  alleKarten(g => g.vorschauHoehe && g.vorschauHoehe());          // 0.9.21: Kopf schmal/gross -> Vorschau bis zum Fensterrand
}
/** 0.9.40: Einzelansicht breit – die Karte passt ganz ins Fenster, wenn die Seite oben steht (grosser Kopf, Quellen-Kacheln):
 *  von ihrer Oberkante bis zum Fensterrand, nichts abgeschnitten, kein Scrollen nötig; der Fuss liegt unter dem Rand.
 *  Die Höhe hängt nur von Fenster, Kopf und Kacheln ab, nie vom Inhalt der Karte – sie bleibt ruhig. */
function breitEinzel() { return document.body.classList.contains('einzel') && window.innerWidth >= 980; }
function setzeKartenHoehe() {
  const b = document.body, k = gezeigt && gezeigt.karte;
  if (!k || !k.offsetParent) return;
  const war = b.classList.contains('gescrollt');
  if (war) b.classList.remove('gescrollt');                       // immer mit grossem Kopf rechnen (so steht die Seite oben)
  const oben = k.getBoundingClientRect().top + window.scrollY;
  if (war) b.classList.add('gescrollt');
  const h = Math.max(480, Math.floor(window.innerHeight - oben - 14));
  if (setzeKartenHoehe.w === window.innerWidth && Math.abs((setzeKartenHoehe.h || 0) - h) < 1) return;
  setzeKartenHoehe.w = window.innerWidth; setzeKartenHoehe.h = h;
  document.documentElement.style.setProperty('--karte-h', h + 'px');
}
/** Zur gezeigten Karte: breit ganz nach oben (dort passt sie ganz), sonst Karte an den Kopf. */
function zurKarte(g, behavior = 'auto') {
  if (breitEinzel()) { window.scrollTo({ top: 0, behavior }); return; }
  g.karte.scrollIntoView({ behavior, block: 'start' });
}
/** Beim Scrollen bleibt der Kopf stehen und wird schmal (kleines Logo); oben wieder gross. */
function beobachteScrollen() {
  const pruefe = () => {
    const y = window.scrollY, b = document.body;
    if (!b.classList.contains('gescrollt') && y > 120) { b.classList.add('gescrollt'); setzeKopfHoehe(); }
    else if (b.classList.contains('gescrollt') && y < 10) { b.classList.remove('gescrollt'); setzeKopfHoehe(); }
  };
  window.addEventListener('scroll', pruefe, { passive: true });
  pruefe();
}

// ------------------------------------------------------------------ Zuordnen: alle Nummern auf einmal richtig stellen
// Jeder verbundene Anschluss zeigt einen eindeutigen Code (101, 102, …) auf dem Display. Markus trägt pro Gerät (Nummer am Regal)
// den Code ein, den es zeigt. RADIX gibt jedem Anschluss direkt seine Nummer – ohne Tauschen Schritt für Schritt.
const CODE_AB = 101;
/** Höchste sinnvolle Generator-Nummer: 24 (Regal) oder mehr, wenn mehr Generatoren angeschlossen sind. */
const hoechsteNummer = () => Math.max(24, generatoren.length);
let zuCodes = new Map();                                                // Code -> Generator

async function sendeCodes() {
  zuCodes = new Map();
  const meldung = $('#zuordnen .zu-meldung');
  meldung.className = 'zu-meldung'; meldung.textContent = 'Codes werden gesendet …';
  let ok = 0;
  await Promise.all(generatoren.map(async (g, i) => {
    const code = CODE_AB + i;
    zuCodes.set(code, g);
    if (g.imTest) g.setzeTest(false);
    if (g.gx) return;
    try {
      if (!g.verbunden && !(await g.verbinde(true))) return;
      await g.sende([['Ausgang 1 aus', K.Befehl.ausgang(0, false)], ['Ausgang 2 aus', K.Befehl.ausgang(1, false)], ...K.frequenzBefehle(code, code, K.neuerZustand())]);
      g.setzeStatus(`Zuordnen: Display zeigt Code ${code}`, 'warnung');
      g.log(`Zuordnen: Code ${code} auf dem Display`);
      ok++;
    } catch (e) { /* bleibt ohne Code */ }
  }));
  const gx = generatoren.filter(g => g.gx).length, ohne = generatoren.length - ok - gx;
  meldung.className = 'zu-meldung ok';
  meldung.textContent = `${ok} von ${generatoren.length} Generatoren zeigen einen Code (${CODE_AB} bis ${CODE_AB + generatoren.length - 1}).${gx ? ` ${gx} GX-Pro-Anschlüsse zeigen keinen Code (dort mit «Testen» prüfen).` : ''}${ohne ? ` ${ohne} ohne Verbindung zeigen keinen Code.` : ''}`;
}

async function oeffneZuordnen() {
  if (generatoren.some(g => g.lauf)) { alert('Zuerst alle Generatoren stoppen («Alle stoppen»), dann zuordnen.'); return; }
  const dlg = $('#zuordnen'), raster = $('.zu-raster', dlg);
  const anzahl = Math.max(24, generatoren.length);
  raster.innerHTML = Array.from({ length: anzahl }, (_, i) => `<label><span>Gerät ${i + 1}</span><input inputmode="numeric" data-geraet="${i + 1}" maxlength="3" autocomplete="off"></label>`).join('');
  raster.onkeydown = (ev) => {                                          // Enter springt ins nächste Feld
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    const felder = [...raster.querySelectorAll('input')], i = felder.indexOf(ev.target);
    if (i >= 0 && i + 1 < felder.length) felder[i + 1].focus(); else $('.btn-zu-ok', dlg).focus();
  };
  $('.btn-zu-ok', dlg).onclick = uebernehmeZuordnung;
  $('.btn-zu-neu', dlg).onclick = sendeCodes;
  $('.btn-zu-ab', dlg).onclick = async () => {
    dlg.close();
    for (const g of generatoren) if (g.verbunden && !g.lauf) { try { await g.sende([['Ausgang 1 aus', K.Befehl.ausgang(0, false)], ['Ausgang 2 aus', K.Befehl.ausgang(1, false)]]); } catch (e) {} g.setzeStatus('bereit'); }
  };
  dlg.showModal();
  raster.querySelector('input').focus();
  await sendeCodes();
}

/** Eingaben prüfen und alle Nummern auf einmal setzen. Anschlüsse ohne Eintrag (z. B. ohne Verbindung) bekommen die übrigen Nummern. */
async function uebernehmeZuordnung() {
  const dlg = $('#zuordnen'), meldung = $('.zu-meldung', dlg);
  const felder = [...dlg.querySelectorAll('.zu-raster input')];
  const zuteilung = new Map(), fehler = [];
  felder.forEach(f => f.classList.remove('fehler'));
  const gesehen = new Map();
  for (const f of felder) {
    const t = f.value.trim();
    if (!t) continue;
    const code = parseInt(t, 10), g = zuCodes.get(code);
    if (!g) { f.classList.add('fehler'); fehler.push(`Gerät ${f.dataset.geraet}: Code ${t} gibt es nicht`); continue; }
    if (gesehen.has(code)) { f.classList.add('fehler'); gesehen.get(code).classList.add('fehler'); fehler.push(`Code ${code} zweimal eingetragen (Gerät ${gesehen.get(code).dataset.geraet} und ${f.dataset.geraet})`); continue; }
    gesehen.set(code, f);
    zuteilung.set(g, f.dataset.geraet);
  }
  if (fehler.length) { meldung.className = 'zu-meldung'; meldung.textContent = fehler.join(' · '); return; }
  if (!zuteilung.size) { meldung.className = 'zu-meldung'; meldung.textContent = 'Noch nichts eingetragen.'; return; }
  // Übrige Anschlüsse (z. B. ohne Verbindung): die freien Nummern 1, 2, 3 … – Lücken werden gefüllt, keine Nummer über der Anzahl
  const belegt = new Set(zuteilung.values()), hoechste = hoechsteNummer();
  for (const g of generatoren) {
    if (zuteilung.has(g)) continue;
    let nr = g.einst.nr;
    if (belegt.has(nr) || !(parseInt(nr, 10) >= 1 && parseInt(nr, 10) <= hoechste)) { let n = 1; while (belegt.has(String(n))) n++; nr = String(n); }
    zuteilung.set(g, nr); belegt.add(nr);
  }
  speichereAlle();                                                      // Stand unter den bisherigen Nummern sichern
  for (const [g, nr] of zuteilung) if (g.einst.nr !== nr) { g.log(`Zuordnen: Nummer ${g.einst.nr} → ${nr}`); g.ladeEinst(nr); g.zeigeEinst(); }
  speichereAlle();
  dlg.close();
  // Zur Kontrolle: jedes Gerät zeigt jetzt seine eigene Nummer (Test, Ausgänge aus)
  await Promise.all(generatoren.filter(g => g.verbunden).map(g => g.teste()));
  if (gezeigt) zeige(gezeigt);
  aktualisiereLeiste();
}

// ------------------------------------------------------------------ PC wach halten, solange ein Generator läuft oder wartet
let wachSperre = null, wachAnfrage = false;
async function pruefeWach() {
  const noetig = generatoren.some(g => g.lauf);
  try {
    if (noetig && !wachSperre && !wachAnfrage && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wachAnfrage = true;
      wachSperre = await navigator.wakeLock.request('screen');
      wachSperre.addEventListener('release', () => { wachSperre = null; $('#wach').hidden = true; });
    } else if (!noetig && wachSperre) { const w = wachSperre; wachSperre = null; await w.release(); }
  } catch (e) { /* nicht erlaubt (Tab verdeckt, Akku-Sparmodus): beim nächsten Takt erneut */ }
  finally { wachAnfrage = false; }
  $('#wach').hidden = !wachSperre;
}

// ------------------------------------------------------------------ Taktgeber (Web Worker, läuft auch im Hintergrund)
function starteTakt() {
  const code = 'setInterval(() => postMessage(0), 50);';
  const w = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  let letztesSpeichern = 0, letzteLeiste = 0, letzterVersuch = Date.now();
  w.onmessage = () => {
    for (const g of generatoren) g.tick();
    if (Date.now() - letzterVersuch > 5000) {                        // 0.9.51: je Generator eigener Abstand: 15 s, ab dem 3. Fehlversuch 60 s
      letzterVersuch = Date.now();
      for (const g of generatoren) if (!g.gx && !g.lauf && !g.imTest && !g.verbunden && !g.verbindet && !g.leitung.weg && Date.now() >= (g.naechsterVersuch || 0)) {
        g.naechsterVersuch = Infinity;
        g.verbinde('takt').then(ok => { g.naechsterVersuch = Date.now() + (ok ? 0 : (g.leiseFehl || 0) < 3 ? 15000 : 60000); }, () => { g.naechsterVersuch = Date.now() + 60000; });
      }
    }
    if (Date.now() - letzteLeiste > 500) { letzteLeiste = Date.now(); aktualisiereLeiste(); pruefeWach(); }
    if (Date.now() - letztesSpeichern > 5000) { letztesSpeichern = Date.now(); if (generatoren.some(g => g.lauf)) speichereAlle(); }
  };
}

// ------------------------------------------------------------------ Start
async function fuegeHinzu(port) {
  if (port instanceof BrueckenLeitung) {
    $('#generatoren .leer')?.remove();
    const g = new Generator(port, generatoren.length);
    generatoren.push(g);
    g.verbinde();
    $('#anzahl').textContent = `${generatoren.length} Generator${generatoren.length === 1 ? '' : 'en'}`;
    speichereAlle();
    zeigeGemerkten();
    return;
  }
  const da = generatoren.find(g => g.leitung.port === port);
  if (da) { da.getrennt = false; if (!da.lauf) da.verbinde(); return; }   // wieder eingesteckt / eingeschaltet: neu verbinden
  // Wieder eingesteckt, aber Chrome meldet ihn als neuen Anschluss (z. B. nach Strom aus/ein): die getrennte Karte übernimmt ihn,
  // statt dass eine zusätzliche Karte (25, 26 …) entsteht. Chrome liefert bei CH340 keine Kennung – sind mehrere getrennt,
  // nimmt er die kleinste Nummer und bittet um «Zuordnen».
  const frei = generatoren.filter(g => g.getrennt && !g.lauf).sort((a, b) => zahl(a) - zahl(b));
  if (frei.length) {
    const g = frei[0];
    try { await g.leitung.schliesse(); } catch (e) { /* alter Anschluss ist weg */ }
    g.leitung = new Leitung(port);
    g.getrennt = false;
    g.log('Wieder eingesteckt (neuer Anschluss)');
    const ok = await g.verbinde();
    if (ok && frei.length > 1) g.setzeStatus(`Wieder eingesteckt – ${frei.length} Generatoren waren getrennt, die Nummer ist nicht sicher: mit «Zuordnen» prüfen`, 'warnung');
    else if (ok) g.setzeStatus('Wieder eingesteckt – verbunden', 'ok');
    speichereAlle();
    return;
  }
  $('#generatoren .leer')?.remove();
  const g = new Generator(port, generatoren.length);
  generatoren.push(g);
  g.verbinde();                                                      // alle gleichzeitig prüfen, nicht warten
  $('#anzahl').textContent = `${generatoren.length} Generator${generatoren.length === 1 ? '' : 'en'}`;
  speichereAlle();
  zeigeGemerkten();
}

/** USB getrennt (Kabel, Strom): Karte zeigt es sofort. */
function getrennt(port) {
  const g = generatoren.find(x => x.leitung.port === port);
  if (!g) return;
  g.verbunden = false; g.leitung.offen = false; g.getrennt = true;
  g.zeigeVerbindung('fehler', 'getrennt');
  g.log('USB getrennt');
  if (!g.lauf) g.setzeStatus('USB getrennt – Kabel/Strom prüfen. Verbindet von selbst, sobald er wieder da ist.', 'fehler');
}

async function init() {
  $('#version').textContent = VERSION;
  if (!('serial' in navigator) || !('showDirectoryPicker' in window)) { $('#kein-chrome').hidden = false; return; }
  $('#btn-ordner').onclick = waehleOrdner;
  $('#btn-hinzu').onclick = async () => { try { await fuegeHinzu(await navigator.serial.requestPort()); } catch (e) { /* abgebrochen */ } };
  $('#btn-alle-testen').onclick = () => { for (const g of generatoren) if (!g.lauf && !g.imTest) g.teste(); };   // 0.6.5: GX auch (öffnet den Anschluss bis «Test beenden»)
  $('#btn-alle-stopp').onclick = () => { for (const g of generatoren) { if (g.lauf) g.stoppe('gestoppt').then(() => g.durchlaeufeZurueck(true)); else if (g.imTest) g.beendeTest(); } };   // 0.9.18: Durchläufe auf 1
  // 0.8.9: «Alle fortsetzen» – nach dem Neuladen (z. B. neue Version) alle unterbrochenen Generatoren mit einem Klick dort weiterlaufen
  // lassen, wo sie standen (gleich wie der Knopf «Weiter» auf jeder Karte). Nur sichtbar, solange es Unterbrochene gibt.
  { const stopp = $('#btn-alle-stopp'), vorlage = $('#btn-alle-testen') || stopp;
    if (stopp && stopp.parentNode) {
      const b = document.createElement('button'); b.type = 'button'; b.id = 'btn-alle-weiter'; b.className = vorlage.className;
      b.textContent = 'Alle fortsetzen'; b.title = 'Alle unterbrochenen Generatoren dort weiterlaufen lassen, wo sie standen'; b.hidden = true;
      stopp.parentNode.insertBefore(b, stopp);
      const offen = () => generatoren.filter(g => !g.lauf && g.fortsetzen && g.vorbereitet);
      const zeige = () => { const n = offen().length; b.hidden = !n; b.textContent = n > 1 ? `Alle fortsetzen (${n})` : 'Alle fortsetzen'; };
      b.onclick = async () => {
        b.disabled = true;
        try { for (const g of offen()) { await g.starte(g.fortsetzen); await new Promise(r => setTimeout(r, 250)); } }
        finally { b.disabled = false; zeige(); }
      };
      setInterval(zeige, 1500); setTimeout(zeige, 300);
    } }
  $('#leiste').onclick = (ev) => { const b = ev.target.closest('button[data-nr]'); if (b) { springeZu(b.dataset.nr); laufbuchAktiv(b.dataset.nr); } };   // 0.9.23
  $('#btn-ansicht').onclick = () => setzeAnsicht(!ansicht.einzel);
  $('#btn-zuordnen').onclick = oeffneZuordnen;
  setzeAnsicht(ansicht.einzel);
  window.addEventListener('resize', () => { setzeKopfHoehe(); alleKarten(g => { g.vorschauHoehe(); g.zeigeBalken(); }); });   // 0.9.21
  beobachteScrollen();
  if (window.ResizeObserver) { const ro = new ResizeObserver(() => setzeKartenHoehe()); for (const e of [$('#kopfbereich'), $('.quellen')]) if (e) ro.observe(e); }   // 0.9.40
  window.addEventListener('beforeunload', (ev) => { speichereAlle(); if (generatoren.some(g => g.lauf)) { ev.preventDefault(); ev.returnValue = ''; } });
  if (await verbindeBruecke()) {
    modus = 'bruecke';
    document.body.classList.add('bruecke');
    $('#btn-hinzu').hidden = true;                                       // Generatoren kommen von der Brücke (auch neu eingesteckte)
    zeigeBruecke();
    aktualisiereLeiste();                                                // Nummern 1–24 sofort, auch bevor die Generatoren gemeldet sind
    const leer = $('#generatoren .leer');
    if (leer) leer.textContent = 'RADIX-Brücke verbunden, aber noch keine Generatoren gefunden. Spooky2 schliessen und USB-Kabel prüfen – sie erscheinen von selbst.';
  } else if (bruecke.besetzt) {
    $('#btn-hinzu').hidden = true; $('#btn-zuordnen').hidden = true;
    const leer = $('#generatoren .leer');
    if (leer) leer.textContent = 'RADIX ist schon in einem anderen Fenster oder Tab offen und steuert dort die Generatoren. Dieses Fenster schliessen.';
  } else {
    zeigeBruecke();
    navigator.serial.addEventListener('connect', (ev) => fuegeHinzu(ev.target));
    navigator.serial.addEventListener('disconnect', (ev) => getrennt(ev.target));
    for (const p of await navigator.serial.getPorts()) await fuegeHinzu(p);
    // Startet die Brücke später (z. B. Chrome fragte erst nach der Erlaubnis): Hinweis zum Neuladen
    const suche = setInterval(async () => {
      if (generatoren.some(g => g.lauf)) return;
      if (await verbindeBruecke(1500, true)) {
        clearInterval(suche);
        const el = $('#bruecke'); el.className = 'info ok'; el.textContent = 'RADIX-Brücke gefunden – hier klicken zum Neuladen'; el.style.cursor = 'pointer';
        el.onclick = () => location.reload();
      }
    }, 10000);
  }
  await Promise.all([ordnerBeimStart(), quelleBeimStart('finder'), quelleBeimStart('kontrolle'), quelleBeimStart('auftrag'), laufbuchBeimStart().catch(() => {})]);
  beobachteQuellen();
  auftragStand();
  setInterval(auftraegeAbarbeiten, 5000);                            // 0.9.9: wartende Aufträge (Generator noch nicht da) wieder versuchen
  setInterval(() => alleKarten(g => { if ((!g.lauf && Date.now() >= g.vorschauBis) || (() => { const a = g.fixH; let n = ''; try { n = g.fixHtml(); } catch (e) {} g.fixH = a; return n !== a; })()) g.pruefe(); }), 30000);   // 0.9.26: Fixkacheln   // 0.9.3: Uhrzeit vorbei = Vorschau zeigt den nächsten Tag
  starteTakt();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
init();
