/* RADIX Frequenzsteuerung – Kern
 * Liest Spooky2-Presets, Frequenz-Finder und Kontrollblatt, berechnet Einstellungen, Ablauf und Generator-Befehle.
 * Reine Funktionen ohne Gerät, im Browser und in Node testbar.
 * Idee, Konzept & Architektur Markus Rufer · Technische Umsetzung. Claude by Anthropic
 */
(function (root) {
  'use strict';

  const STANDARD_DWELL = 180;          // Sekunden je Frequenz ohne eigene Zeitangabe (Spooky2-Standard, Custom.csv Feld 8)

  // ------------------------------------------------------------------ Presets lesen
  const MEHRFACH = new Set(['Loaded_Programs', 'Loaded_Frequencies']);

  /** Text einer Preset-Datei -> Liste von Presets (Objekte Schlüssel -> Wert). */
  function lesePresets(text) {
    const presets = [];
    let aktuell = null, puffer = null;
    for (const zeile of text.split(/\r?\n/)) {
      if (puffer === null) {
        if (!zeile.startsWith('"')) continue;
        puffer = zeile.slice(1);
      } else {
        puffer += '\n' + zeile;
      }
      if (!puffer.endsWith('"')) continue;
      const inhalt = puffer.slice(0, -1);
      puffer = null;
      const i = inhalt.indexOf('=');
      if (i < 0) {
        const marke = inhalt.trim();
        if (marke === '[Preset]') aktuell = {};
        else if (marke === '[/Preset]' && aktuell) { presets.push(aktuell); aktuell = null; }
        continue;
      }
      if (!aktuell) continue;
      const k = inhalt.slice(0, i).trim(), v = inhalt.slice(i + 1);
      if (MEHRFACH.has(k) && k in aktuell) aktuell[k] += '\n' + v;   // ein Programm pro Zeile
      else aktuell[k] = v;
    }
    if (aktuell) presets.push(aktuell);
    return presets;
  }

  /** Katalog aus Dateien [{pfad: 'JW_Peptides\\Shells\\Remote.txt', text}] für Base_Preset-Suche. */
  function baueKatalog(dateien) {
    const katalog = new Map();
    const merke = (schluessel, p) => { const s = schluessel.toLowerCase(); if (!katalog.has(s)) katalog.set(s, p); };
    for (const { pfad, text } of dateien) {
      const rel = pfad.replace(/\//g, '\\').replace(/\.txt$/i, '');
      const teile = rel.split('\\').filter(Boolean);
      for (const p of lesePresets(text)) {
        if (p.PresetName) merke(p.PresetName, p);
        for (let i = 0; i < teile.length; i++) merke(teile.slice(i).join('\\'), p);
      }
    }
    return katalog;
  }

  /** Base_Preset auflösen: erst Basis, dann eigene Werte darüber. */
  function loeseBasis(preset, katalog, tiefe = 0) {
    const basis = preset.Base_Preset;
    if (!basis || tiefe > 5) return { preset: { ...preset }, basis: null, fehlt: null };
    const pfad = basis.replace(/\//g, '\\').replace(/^\\+/, '').toLowerCase();
    const teile = pfad.split('\\');
    let b = null;
    for (let i = 0; i < teile.length && !b; i++) b = katalog.get(teile.slice(i).join('\\')) || null;
    if (!b) return { preset: { ...preset }, basis: null, fehlt: basis };
    const voll = loeseBasis(b, katalog, tiefe + 1);
    return { preset: { ...voll.preset, ...preset }, basis, fehlt: voll.fehlt };
  }

  // ------------------------------------------------------------------ Einstellungen
  // Spooky2-Wellenform -> Datei in C:\Spooky2\Waveforms (ohne .csv)
  const WELLEN = [
    ['Sine', 'Sine'], ['Square', 'Square'], ['Sawtooth', 'Sawtooth'],
    ['Inverted_Sawtooth', 'Inverted Sawtooth'], ['Triangle', 'Triangle'],
    ['Sine_Damped', 'Sine Damped'], ['Square_Damped', 'Square Damped'],
    ['Sine_Hbomb', 'H-Bomb Sine'], ['Square_Hbomb', 'H-Bomb Square'],
    ['User_Defined_1', null], ['User_Defined_2', null],
  ];
  const zahl = (v, std = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : std; };
  const wahr = (v) => String(v).toLowerCase() === 'true' || v === '1';

  function aktiveWellen(p, out) {
    const liste = [];
    for (const [typ, datei] of WELLEN) {
      let k = `${out}_${typ}`;
      if (out === 'Out2' && typ === 'Triangle') k = 'Out_2_Triangle';    // Spooky2-Schreibweise
      if (!wahr(p[k])) continue;
      const name = datei || String(p[`${typ}_Waveform`] || '');
      const wcmKey = typ === 'Sine_Damped' ? 'Sine_Damped_WCM' : `${typ}_WCM`;
      liste.push({ typ, datei: name, wcm: zahl(p[wcmKey], 1), spektrum: zahl(p[`${typ}_Spectrum`], 0), invertiert: false });
    }
    return liste;
  }

  /**
   * Frequency Wobble (VORLÄUFIG, am Gerät noch nicht gegen Spooky2 geprüft):
   * Dreieck in «stufen» Schritten, ein Schritt pro Gate-Takt (Hz_Gate, Spooky2-Anleitung: «Speed is set by the Gate Hz rate»),
   * Ausschlag ± halbe Prozentzahl (Frequenz-Finder: «0,25 % … wobbelt ±0,125 % um jede Frequenz»).
   */
  const WOBBLE_HALBER_AUSSCHLAG = true;
  function wobbleAus(prozent, p = {}) {
    if (!(prozent > 0)) return null;
    return { prozent, stufen: Math.max(1, Math.round(zahl(p.Settings_Frequency_Wobble_Steps, 16))), hz: zahl(p.Hz_Gate, 4) > 0 ? zahl(p.Hz_Gate, 4) : 4, typ: 'Triangle' };
  }
  /** Faktor, mit dem die Frequenz nach t Sekunden multipliziert wird (1 = keine Änderung). */
  function wobbleFaktor(w, t) {
    if (!w) return 1;
    const s = w.stufen;
    const k = ((Math.floor(t * w.hz) % s) + s) % s;
    const dreieck = s === 1 ? 0 : (k < s / 2 ? -1 + 4 * k / s : 3 - 4 * k / s);   // -1 … +1 … -1
    return 1 + dreieck * (w.prozent / 100) * (WOBBLE_HALBER_AUSSCHLAG ? 0.5 : 1);
  }
  /** Index des Wobble-Takts nach t Sekunden (für «nur bei Änderung senden»). */
  const wobbleTakt = (w, t) => (w ? Math.floor(t * w.hz) : -1);

  /** Alle Einstellungen eines (aufgelösten) Presets, die für Remote zählen. */
  function einstellungen(p) {
    const warnungen = [];
    const w1 = aktiveWellen(p, 'Out1');
    let w2 = aktiveWellen(p, 'Out2');
    if (w1.length !== 1) warnungen.push(w1.length ? `Out1 hat ${w1.length} Wellenformen gleichzeitig (noch nicht unterstützt)` : 'Out1 hat keine Wellenform');
    let welle2 = null;
    if (w2.length === 1) {
      welle2 = w2[0];
      if (wahr(p.InverseWave)) welle2 = { ...welle2, invertiert: true };
    } else if (w2.length > 1) {
      warnungen.push(`Out2 hat ${w2.length} Wellenformen gleichzeitig (noch nicht unterstützt)`);
    } else if (w1[0]) {
      if (wahr(p.Out2_Follow_Out1_Wave) || wahr(p.Follow_Out1_Wave)) welle2 = { ...w1[0] };
      else if (wahr(p.InverseWave) && zahl(p.Force_MW_to_Hz_Factor) > 0) { w1[0] = { ...w1[0], negiert: true }; welle2 = { ...w1[0], invertiert: true }; }   // MW-Presets: Spooky2 dreht schon Out1 um, Out2 = Inverse davon (Mitschnitt 29.10.2026)
      else if (wahr(p.InverseWave)) welle2 = { ...w1[0], invertiert: true };
      else { welle2 = { ...w1[0] }; warnungen.push('Out2 ohne eigene Wellenform, nehme Out1'); }
    }
    for (const w of [w1[0], welle2]) {
      if (w && w.wcm !== 1) warnungen.push(`Wellenform ${w.datei} mit WCM ${w.wcm} (noch nicht unterstützt)`);
      if (w && w.spektrum) warnungen.push(`Wellenform ${w.datei} mit Spektrum ${w.spektrum} % (noch nicht unterstützt)`);
    }

    let out2;
    if (wahr(p.Out2_Run_Every_Second_Frequency)) out2 = { art: 'dual' };
    else if (wahr(p.Out2_Follows_Program_Frequency)) out2 = { art: 'programm' };
    else if (wahr(p.Out2_Follow_Out1_Frequency)) {
      const faktor = zahl(p.Out2_Hz_Factor, 1), konstante = zahl(p.Out2_Hz_Constant, 0);
      out2 = (faktor === 1 && konstante === 0) ? { art: 'gleich' } : { art: 'faktor', faktor, konstante };
    } else out2 = { art: 'gleich' };

    if (wahr(p.Enable_Gate_Out1) || wahr(p.Enable_Gate_Out2)) warnungen.push('Gate aktiv (noch nicht unterstützt)');
    if (wahr(p.Enable_F2_Modulation)) warnungen.push('F2-Modulation aktiv (noch nicht unterstützt)');
    if ((p.Harmonic_Wobble || 'None') !== 'None') warnungen.push('Harmonic Wobble aktiv (noch nicht unterstützt)');
    if ((p.Amplitude_Wobble_Type || 'Disabled') !== 'Disabled' && zahl(p.Settings_Amplitude_Wobble_Percentage)) warnungen.push('Amplitude Wobble aktiv (noch nicht unterstützt)');
    const wTyp = p.Frequency_Wobble_Type || (zahl(p.Settings_Frequency_Wobble_Percentage) ? 'Triangle' : 'Disabled');
    let wobble = null;
    if (wTyp !== 'Disabled' && zahl(p.Settings_Frequency_Wobble_Percentage)) {
      if (wTyp === 'Triangle') wobble = wobbleAus(zahl(p.Settings_Frequency_Wobble_Percentage), p);
      else warnungen.push(`Frequency Wobble «${wTyp}» (noch nicht unterstützt)`);
    }

    const ampAlt = p.Amplitude;
    return {
      name: p.PresetName || '',
      out1: { welle: w1[0] || null, amp: zahl(p.Out1_Amplitude ?? ampAlt, 20), offset: zahl(p.Out1_Offset), phase: zahl(p.Out1_Phase_Angle),
              maxHz: zahl(p.Out1_Max_Freq), minHz: zahl(p.Out1_Min_Freq), teilung: p.Out1_Frequency_Limit_Harmonic_Type || p.Frequency_Limit_Harmonic_Type || 'Octave' },
      out2: { welle: welle2, amp: zahl(p.Out2_Amplitude ?? ampAlt, 20), offset: zahl(p.Out2_Offset), phase: zahl(p.Out2_Phase_Angle),
              maxHz: zahl(p.Out2_Max_Freq), minHz: zahl(p.Out2_Min_Freq), teilung: p.Out2_Frequency_Limit_Harmonic_Type || p.Frequency_Limit_Harmonic_Type || 'Octave' },
      out2Modus: out2,
      duty: zahl(p.Duty_Cycle, 50),
      dwellFaktor: zahl(p.Dwell_Multiplier, 1),
      forceDwell: zahl(p.Force_Dwell, 0),
      wdhFrequenz: Math.max(1, zahl(p.Repeat_Each_Frequency, 1)),
      wdhProgramm: Math.max(1, zahl(p.Repeat_Each_Program, 1)),
      freqMultiplikator: zahl(p.Frequency_Multiplier, 1),
      freqKonstante: zahl(p.Frequency_Constant, 0),
      mwFaktor: zahl(p.Force_MW_to_Hz_Factor, 0),
      wobble,
      gateHz: zahl(p.Hz_Gate, 4),
      wobbleStufen: Math.max(1, Math.round(zahl(p.Settings_Frequency_Wobble_Steps, 16))),
      warnungen: [...new Set(warnungen)],
    };
  }

  // ------------------------------------------------------------------ Frequenzen
  /**
   * Eine Frequenzzeile ('437=240, 727, 10-100=360', 'M57.021=1,M71.037,0=4') -> Einträge.
   * Ohne «=Sekunden» gilt der Standard-Dwell (nicht die Zeit der vorherigen Frequenz) – so rechnen auch Finder und Kontrollblatt.
   */
  function leseFrequenzzeile(zeile, standardSek = STANDARD_DWELL) {
    const eintraege = [];
    for (let teil of String(zeile).split(',')) {
      teil = teil.trim();
      if (!teil) continue;
      let wert = teil, sek = null;
      const i = teil.lastIndexOf('=');
      if (i > 0) { wert = teil.slice(0, i).trim(); const s = parseFloat(teil.slice(i + 1)); if (Number.isFinite(s)) sek = s; }
      const explizit = sek !== null;
      const dauer = explizit ? sek : standardSek;
      const mit = (x) => (explizit ? { ...x, sek: dauer } : { ...x, sek: dauer, standard: true });
      if (wert.startsWith('~')) { eintraege.push(mit({ art: 'verschluesselt', text: wert })); continue; }   // 0.8.2: neue JW-Presets (ab 2026) sind verschlüsselt
      if (/^m$/i.test(wert)) continue;                                    // 0.8.3: leeres «M» in einer Preset-Datei überspringen
      if (/^m/i.test(wert)) {
        const da = parseFloat(wert.slice(1));
        eintraege.push(mit(Number.isFinite(da) ? { art: 'mw', da } : { art: 'unbekannt', text: wert }));
        continue;
      }
      const m = wert.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
      if (m) { eintraege.push(mit({ art: 'sweep', von: +m[1], bis: +m[2] })); continue; }
      const hz = Number(wert);
      if (!wert || !Number.isFinite(hz)) { eintraege.push(mit({ art: 'unbekannt', text: wert })); continue; }
      eintraege.push(mit(hz === 0 ? { art: 'pause' } : { art: 'hz', hz }));
    }
    return eintraege;
  }

  /** Programme eines Presets (Loaded_Programs / Loaded_Frequencies). */
  function programmeAusPreset(p) {
    const namen = String(p.Loaded_Programs || '').split('\n');
    return String(p.Loaded_Frequencies || '').split('\n').filter(z => z.trim())
      .map((z, i) => ({ name: (namen[i] || `Programm ${i + 1}`).trim(), eintraege: leseFrequenzzeile(z) }));
  }

  /** Lücke vor jedem Schritt eines MW-Programms (Spooky2-Mitschnitt 29.10.2026: 1 s an, 0,28 s 0 V). */
  const MW_LUECKE = 0.28;

  /** Frequenz in den erlaubten Bereich bringen (Spooky2: durch Oktaven oder ungerade Zahlen teilen). */
  function inBereich(hz, maxHz, teilung) {
    if (!maxHz || hz <= maxHz) return hz;
    if (teilung === 'Odd') { let f = hz; while (f > maxHz) f /= 3; return f; }   // Spooky2 «Odd»: durch 3, 9, 27 … (Mitschnitt MW 29.10.2026)
    let f = hz; while (f > maxHz) f /= 2; return f;
  }

  // ------------------------------------------------------------------ Ablauf
  /**
   * Plan: Liste von Schritten {sek, f1, f2, sweep?, sweep2? (Dual: Sweep auf Out2), dual?, pause?, text, wobble?}.
   * optionen: { generatorMaxHz (Standard 5 MHz), wobble (überschreibt das Preset, z. B. aus dem Finder) }
   */
  function erstellePlan(e, programme, optionen = {}) {
    const genMax = optionen.generatorMaxHz || 5e6;
    const warnungen = [...e.warnungen];
    const wobble = optionen.wobble !== undefined ? optionen.wobble : e.wobble;
    // 0.9.7: Pause/Schumann (pa/sm) laufen genau so lange, wie sie heissen – ohne Dwell-Multiplikator, Force Dwell und Wiederholungen des Presets
    //        (sonst wurde pa60 nach einem Peptid-Preset mit Dwell-Multiplikator 10 zu 10 h)
    if (optionen.zeitfest) e = { ...e, dwellFaktor: 1, forceDwell: 0, wdhFrequenz: 1, wdhProgramm: 1 };
    const max1 = e.out1.maxHz || genMax, max2 = e.out2.maxHz || genMax;
    const ziel = (hz) => hz * e.freqMultiplikator + e.freqKonstante;
    const f1Von = (hz) => inBereich(ziel(hz), max1, e.out1.teilung);
    const f2Von = (hz, f1) => {
      switch (e.out2Modus.art) {
        case 'faktor': return inBereich(f1 * e.out2Modus.faktor + e.out2Modus.konstante, max2, e.out2.teilung);
        case 'programm': return inBereich(ziel(hz), max2, e.out2.teilung);
        default: return f1;
      }
    };
    const schritte = [];
    const ungenutzt = new Set();
    for (const prog of programme) {
      // ein Programm, Wiederholungen ausgeschrieben
      const liste = [];
      const mitMW = e.mwFaktor > 0 && prog.eintraege.some(x => x.art === 'mw');
      for (let x of prog.eintraege) {
        if (x.art === 'mw' && e.mwFaktor > 0) x = { ...x, art: 'hz', hz: x.da * e.mwFaktor, mw: x.da };   // Molekulargewicht (Da) -> Hz, dann wie jede Frequenz herunterteilen
        if (x.art === 'verschluesselt') { ungenutzt.add('Preset-Datei ist verschlüsselt (Einträge mit ~): RADIX kann sie nicht abspielen'); continue; }   // 0.8.2
        if (x.art === 'mw' || x.art === 'unbekannt') { ungenutzt.add(x.art === 'mw' ? 'MW-Frequenzen (M…) mit diesem Preset nicht unterstützt – MW-Preset wählen (z. B. MW Emulate (R) - JW)' : `Unbekannter Eintrag «${x.text}»`); continue; }
        const sek = (x.standard && e.forceDwell > 0 ? e.forceDwell : x.sek) * e.dwellFaktor;
        for (let r = 0; r < e.wdhFrequenz; r++) liste.push({ ...x, sek });
      }
      const anfang = schritte.length;
      for (let rp = 0; rp < e.wdhProgramm; rp++) {
        for (let i = 0; i < liste.length; i++) {
          const x = liste[i];
          const text = `${prog.name}`;
          if (mitMW) schritte.push({ sek: MW_LUECKE, pause: true, luecke: true, text });   // Spooky2: vor jedem Schritt eines MW-Programms 0,28 s 0 V (Amplitude 0, Ausgänge bleiben an)
          if (x.art === 'pause') { schritte.push({ sek: x.sek, pause: true, text }); continue; }
          if (e.out2Modus.art === 'dual') {
            // 0.7.8: Dual genau wie Spooky2 (Mitschnitt 31.10.2026, claude/dual/mitschnitt_dual.md): Out1 spielt den Eintrag,
            // Out2 gleichzeitig den nächsten – Einzelfrequenz oder Sweep. Dauer des Paars = Zeit des Out1-Eintrags;
            // ein Sweep auf Out2 läuft in dieser Zeit ganz durch (z. B. 112 (180 s) + 120-128=600 → Sweep in 180 s).
            // Ungerade Anzahl oder Pause danach: letzter Eintrag auf beiden Ausgängen.
            const n = liste[i + 1];
            const paar = n && (n.art === 'hz' || n.art === 'sweep');
            const b = paar ? n : x;
            const s = { sek: x.sek, dual: true, text, wobble };
            if (x.art !== 'sweep') { s.db = x.hz; if (x.mw) s.da = x.mw; }               // 0.9.31: Programmfrequenz für die Frequenzvorschau
            if (paar && b.art !== 'sweep') s.db2 = b.hz;
            if (x.art === 'sweep') { s.sweep = { von: x.von, bis: x.bis }; s.f1 = f1Von(x.von); } else s.f1 = f1Von(x.hz);
            if (b.art === 'sweep') { s.sweep2 = { von: b.von, bis: b.bis }; s.f2 = inBereich(ziel(b.von), max2, e.out2.teilung); } else s.f2 = inBereich(ziel(b.hz), max2, e.out2.teilung);
            schritte.push(s);
            if (paar) i++;
            continue;
          }
          if (x.art === 'sweep') {
            schritte.push({ sek: x.sek, sweep: { von: x.von, bis: x.bis }, f1: f1Von(x.von), f2: f2Von(x.von, f1Von(x.von)), text, wobble });
            continue;
          }
          const f1 = f1Von(x.hz);
          schritte.push({ sek: x.sek, f1, f2: f2Von(x.hz, f1), text, wobble, db: x.hz, ...(x.mw ? { da: x.mw } : {}) });   // 0.9.31: db/da = Programmfrequenz bzw. Molekulargewicht (nur Anzeige)
        }
      }
      if (mitMW) for (let k = anfang; k < schritte.length; k++) schritte[k].mw = true;   // MW-Programm: Schritte nicht einzeln protokollieren
    }
    for (const s of schritte) if (!s.wobble) delete s.wobble;
    warnungen.push(...ungenutzt);
    return { schritte, gesamtSek: schritte.reduce((s, x) => s + x.sek, 0), warnungen };
  }

  /** Momentane Frequenzen eines Schritts nach t Sekunden (Sweeps linear, Wobble als Faktor). */
  function frequenzenBei(schritt, t, e, optionen = {}) {
    const w = wobbleFaktor(schritt.wobble, t);
    if (!schritt.sweep && !schritt.sweep2) return { f1: schritt.f1 * w, f2: schritt.f2 * w };
    const genMax = optionen.generatorMaxHz || 5e6;
    const anteil = (sw) => { const d = sw.sek || schritt.sek; return d > 0 ? Math.min(1, Math.max(0, Math.floor(t) / d)) : 0; };   // Sweeps auf ganzen Sekunden; Dual: jeder Sweep mit eigener Zeit
    const zielBei = (sw) => (sw.von + (sw.bis - sw.von) * anteil(sw)) * e.freqMultiplikator + e.freqKonstante;
    let f1 = schritt.f1, f2 = schritt.f2;
    if (schritt.sweep) {
      const ziel = zielBei(schritt.sweep);
      f1 = inBereich(ziel, e.out1.maxHz || genMax, e.out1.teilung);
      if (!schritt.dual) {
        f2 = f1;
        if (e.out2Modus.art === 'faktor') f2 = inBereich(f1 * e.out2Modus.faktor + e.out2Modus.konstante, e.out2.maxHz || genMax, e.out2.teilung);
        else if (e.out2Modus.art === 'programm') f2 = inBereich(ziel, e.out2.maxHz || genMax, e.out2.teilung);
      }
    }
    if (schritt.sweep2) f2 = inBereich(zielBei(schritt.sweep2), e.out2.maxHz || genMax, e.out2.teilung);   // 0.7.7 Dual: eigener Sweep auf Out2
    return { f1: f1 * w, f2: f2 * w };
  }

  /** Kennzahl, die sich ändert, sobald neue Frequenzen gesendet werden müssen (Sweep: jede Sekunde, Wobble: jeder Gate-Takt). */
  function taktBei(schritt, t) {
    if (schritt.wobble) return wobbleTakt(schritt.wobble, t);
    if (schritt.sweep || schritt.sweep2) return Math.floor(t);
    return 0;
  }

  // ------------------------------------------------------------------ Frequenz-Finder
  const UNSICHTBAR = /\uDB40[\uDC00-\uDC7F]|[\u200B-\u200F\u2060-\u206F\uFEFF]/g;   // Uhrzeit-Marken und Farbmarken des Kontrollblatts
  const sauber = (s) => String(s || '').replace(UNSICHTBAR, '');

  /** «Killing (R) - JW  ·  Mode Remote  ·  Frequency Wobble 0,25 %» -> { preset, wobble, einmal } */
  function lesePresetAngabe(text) {
    const t = String(text || '');
    const preset = t.split('·')[0].replace(/\s+/g, ' ').trim();
    const m = t.match(/Frequency\s+Wobble\s+([\d.,]+)\s*%/i);
    return { preset, wobbleProzent: m ? parseFloat(m[1].replace(',', '.')) : 0, einmal: /single\s*run/i.test(t) };
  }

  /** DATA-Liste aus dem Text von Frequenz-Finder.html. */
  function finderDaten(html) {
    const start = html.indexOf('const DATA = [');
    if (start < 0) throw new Error('Kein Frequenz-Finder: «const DATA» nicht gefunden');
    const a = html.indexOf('[', start);
    let ende = html.indexOf('];\nconst tiles', a);
    const versuche = [];
    if (ende > 0) versuche.push(ende + 1);
    for (let i = html.indexOf('];', a); i > 0 && versuche.length < 50; i = html.indexOf('];', i + 2)) versuche.push(i + 1);
    for (const e of versuche) { try { return JSON.parse(html.slice(a, e)); } catch (err) { /* nächstes Ende versuchen */ } }
    throw new Error('Frequenz-Finder: Daten nicht lesbar');
  }

  /**
   * Programm-Katalog aus dem Frequenz-Finder: Code -> Programm.
   * Codes: «pr0002 NF», «pr0002 HF», «pr0001» (nur ein Block), «pa15»…«pa60», «sm15»…«sm60».
   */
  function finderKatalog(html) {
    const daten = finderDaten(html);
    const programme = new Map(), konflikte = [];
    const vm = html.match(/middot; (v\d+)'/) || html.match(/Frequenz-Finder[^<]{0,40}(v\d{3})/);
    for (const kachel of daten) {
      const bloecke = [];
      // Hauptblock, Zusatzblöcke («extra») und Sonderblöcke der Kachel
      for (const quelle of [kachel, ...(Array.isArray(kachel.extra) ? kachel.extra : [])]) {
        for (const [feld, variante] of [['nf', 'NF'], ['hf', 'HF'], ['milieu', ''], ['kombi', ''], ['eigen', '']]) {
          const v = quelle && quelle[feld];
          for (const b of Array.isArray(v) ? v : v ? [v] : []) bloecke.push([b, variante]);
        }
      }
      for (const [b, variante] of bloecke) {
        if (!b || !b.nr || !b.line) continue;
        const prog = sauber(b.prog).trim();
        const kurz = prog.match(/^(pa|sm)(\d{2})\b/i);
        const code = kurz ? (kurz[1] + kurz[2]).toLowerCase() : `pr${b.nr}${variante ? ' ' + variante : ''}`;
        const angabe = lesePresetAngabe(b.preset);
        const dw = String(b.dauer || '').match(/Dwell[^0-9]{0,15}(\d+(?:\.\d+)?)\s*s\b/i);   // «Einzel-Dwell 180 s», «Dwell 300 s»
        const eintrag = { code, nr: b.nr, variante, name: prog, preset: angabe.preset, wobbleProzent: angabe.wobbleProzent, einmal: angabe.einmal,
          dwell: dw ? parseFloat(dw[1]) : STANDARD_DWELL,
          presetText: String(b.preset || '').replace(/\s+/g, ' ').trim(), zeile: String(b.line).trim(), kachel: kachel.name || kachel.id, art: kurz ? kurz[1].toLowerCase() : 'pr' };
        const alt = programme.get(code);
        if (alt) { if (alt.zeile !== eintrag.zeile || alt.preset !== eintrag.preset) konflikte.push(code); continue; }
        programme.set(code, eintrag);
      }
    }
    return { version: vm ? vm[1] : '', kacheln: daten.length, programme, konflikte };
  }

  /**
   * Eine Zeile der Programmliste deuten.
   * Ergebnis: { art: 'finder', code, programm } | { art: 'zeile', zeile } | { art: 'fehler', text } | null (leer)
   * Versteht auch Zeilen aus dem Kontrollblatt («pr0409<TAB>54min<TAB>Schaufensterkrankheit … - HF (kHz)»).
   */
  function deuteListenZeile(text, katalog, peptide = null) {
    const t = sauber(text).replace(/\s+/g, ' ').trim();
    if (!t || t.startsWith('#')) return null;
    const pp = t.match(/^pp\s?(\d{1,4})\b/i);                        // 0.7.1: Peptid-Nummer (Peptide-Finder v7) -> JW_Peptides-Preset
    if (pp) {
      const code = `pp${pp[1].padStart(4, '0')}`, e = peptide && peptide[code];
      if (!peptide) return { art: 'fehler', text: 'Peptid-Liste fehlt', code };
      return e ? { art: 'peptid', code, spooky2: e[0], deutsch: e[1] || '' } : { art: 'fehler', text: `${code} nicht in der Peptid-Liste`, code };
    }
    const kurz = t.match(/^(pa|sm)\s?(\d{2})\b/i);
    if (kurz) {
      const code = (kurz[1] + kurz[2]).toLowerCase();
      const p = katalog && katalog.programme.get(code);
      return p ? { art: 'finder', code, programm: p } : { art: 'fehler', text: `«${code}» nicht im Frequenz-Finder` };
    }
    const pr = t.match(/^pr\s?(\d{1,4})\b(.*)$/i);
    if (pr) {
      if (!katalog) return { art: 'fehler', text: 'Frequenz-Finder nicht geladen' };
      const nr = pr[1].padStart(4, '0'), rest = pr[2];
      let v = '';
      const mv = rest.match(/(?<![\p{L}\d])(NF|HF)(?![\p{L}\d])(?!.*(?<![\p{L}\d])(?:NF|HF)(?![\p{L}\d]))/iu);   // letzte Angabe zählt («… - HF (kHz)»)
      if (mv) v = mv[1].toUpperCase();
      const kandidaten = v ? [`pr${nr} ${v}`] : [`pr${nr}`, `pr${nr} NF`, `pr${nr} HF`];
      const gefunden = kandidaten.filter(c => katalog.programme.has(c));
      if (!gefunden.length) return { art: 'fehler', text: `pr${nr}${v ? ' ' + v : ''} nicht im Frequenz-Finder` };
      if (!v && !katalog.programme.has(`pr${nr}`) && gefunden.length > 1) return { art: 'fehler', text: `pr${nr}: NF oder HF angeben` };
      return { art: 'finder', code: gefunden[0], programm: katalog.programme.get(gefunden[0]) };
    }
    if (/^[\dmM.\s,=\-]+$/.test(t) && /\d/.test(t)) return { art: 'zeile', zeile: t };
    return { art: 'fehler', text: `Nicht erkannt: «${t.slice(0, 40)}»` };
  }

  // ------------------------------------------------------------------ Zeitmarke
  /** 0.8.6: «um 21:00 am 04.11.26»: die Zeitmarke gilt erst an diesem Tag. */
  const MARKEN_DATUM = /\s+am\s+(\d{2})\.(\d{2})\.(\d{2})\s*$/i;
  /** Datum einer Zeitmarke als { j, m, t } (Jahr vierstellig, Monat ab 1), sonst null. */
  function markenDatum(zeile) {
    const m = sauber(zeile).trim().match(MARKEN_DATUM);
    return m ? { j: 2000 + +m[3], m: +m[2], t: +m[1] } : null;
  }
  /**
   * 0.8.6 (Markus 03.11.2026: Nachtprogramm in der Zeile von morgen lief heute): RADIX nimmt sonst die nächste Uhrzeit, also heute
   * Abend. Die erste Zeitmarke der Zeile von morgen bekommt darum das Datum, wenn ihre Uhrzeit heute noch kommt.
   */
  function morgenDatumSetzen(zeilen, datum, jetzt) {
    const i = zeilen.findIndex(z => zeitmarke(z));
    if (i < 0) return zeilen;
    const u = zeitmarke(zeilen[i]), min = +u.slice(0, 2) * 60 + +u.slice(3);
    return min > jetzt ? zeilen.map((z, k) => (k === i ? `um ${u} am ${datum}` : z)) : zeilen;
  }

  /** Zeitmarke «um 06:00» (auch «ab 6:00», «06:00», «um 6.00 Uhr», mit «am 04.11.26» dahinter) -> «06:00», sonst null. «6.00» allein ist eine Frequenz. */
  function zeitmarke(zeile) {
    // 0.9.49 (Markus 29.11.2026, Johanna Gen 9: «ich habe 2x ein Spannungskopfschmerz gemacht, es läuft nicht»): Zeitmarken mit «[1×]»
    // (aus Listen mit einmaligen Tagen, z. B. Mens-Tage) wurden hier nicht als Zeitmarke erkannt. Darum suchte RADIX die nächste
    // Zeitmarke für Neues erst Tage später (erste «um 07:45» ohne «[1×]») – das Neue landete dort und startete nicht.
    const t = sauber(zeile).replace(/\s*(?:\[1\s*[×x]\]|\[handy\]|\u21bb)\s*/ig, ' ').trim();
    const m = t.replace(MARKEN_DATUM, '').match(/^(?:(?:um|ab)\s*(\d{1,2})[:.](\d{2})|(\d{1,2}):(\d{2}))\s*(?:uhr)?$/i);
    if (!m) return null;
    const h = +(m[1] ?? m[3]), min = +(m[2] ?? m[4]);
    return h < 24 && min < 60 ? `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}` : null;
  }

  /**
   * 0.8.1: «loop-10» auf eigener Zeile = das Programm direkt darunter läuft 10-mal hintereinander, danach geht es normal weiter
   * (Markus 02.11.2026). Auch «loop 10», «loop10», «loop-10x». Gibt die Anzahl zurück, sonst 0.
   */
  function loopmarke(zeile) {
    const m = sauber(zeile).match(/^\s*loop\s*[-–:x]?\s*(\d{1,3})\s*x?\s*$/i);
    return m && +m[1] >= 1 ? +m[1] : 0;
  }

  // ------------------------------------------------------------------ Kontrollblatt (Frequenz_Kontrolle.json)
  /**
   * 0.7.9: Zeilen, die die Kontrollapp aus dem RADIX-Laufbuch eingetragen hat (Endlosschleife: schon gelaufen), tragen hinter
   * der Uhrzeit ein unsichtbares Zeichen (U+E0052, Tag-«R»). Die Kopplung lässt sie aus – sonst hängte RADIX sie nochmals an.
   */
  const LAUF_MARKE = '\uDB40\uDC52';

  /** Laufbuch-Eintrag für einen Programmstart (Endlosschleife). code z. B. «pr0245 NF», «pp0004», «sm60». Sonst null. */
  function laufbuchEintrag({ t, gen, code, name = '', sek = 0, durchlauf = 1 }) {
    const m = String(code || '').trim().match(/^(pr\d{4}|pp\d{4}|pa\d{2}|sm\d{2})(?:\s+(NF|HF))?$/i);
    const g = parseInt(gen, 10);
    if (!m || !Number.isFinite(g) || !Number.isFinite(t)) return null;
    const c = m[1].toLowerCase();
    return { id: `${t}-${g}-${c}`, t, gen: g, code: c, var: m[2] ? m[2].toUpperCase() : '', name: String(name || '').replace(/\s+/g, ' ').trim(), sek: Math.round(sek) || 0, dl: durchlauf };
  }
  /** Laufbuch zusammenführen: alt (Datei) + neu, gleiche id nur einmal, älter als «tage» fällt weg, nach Zeit sortiert. */
  function laufbuchMischen(alt, neu, jetztMs, tage = 4) {
    const grenze = jetztMs - tage * 86400000, m = new Map();
    for (const e of [...(Array.isArray(alt) ? alt : []), ...(Array.isArray(neu) ? neu : [])]) if (e && e.id && e.t > grenze) m.set(e.id, e);
    return [...m.values()].sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1));
  }

  /** Unsichtbare Uhrzeit des Eintrags (die Kontrollapp schreibt sie als U+E0030–E0039 hinter die Nummer), z. B. «1152». */
  function uhrmarke(roh) {
    let u = '';
    for (const c of String(roh || '')) { const p = c.codePointAt(0); if (p >= 0xE0030 && p <= 0xE0039) u += String(p - 0xE0030); }
    return u;
  }

  /**
   * 0.8.0: Einträge einer Tageszeile werden an Nummer + Uhrzeit erkannt, nicht mehr gezählt.
   * Vorher: «Zeile kürzer» setzte den Zähler zurück, «Zeile wieder länger» galt als neu. Schrieben zwei Kontrollapp-Fenster abwechselnd
   * in die Sicherung (einmal mit, einmal ohne sm30), kam sm30 jedes Mal neu in die Liste (Manuela 02.11.2026: 14-mal).
   * gesehen = { 'sm30|1152': 1, 'um 05:30|': 1 }. Was einmal übernommen wurde, bleibt gesehen, auch wenn es kurz aus der Datei verschwindet.
   */
  const kontrolleSchluessel = (e) => (e.code === 'um' ? `um ${e.um}|` : e.code === 'loop' ? `loop-${e.loop}|` : `${e.code}|${e.uhr || ''}`);
  function kontrolleNeu(eintraege, gesehen) {
    const rest = { ...(gesehen || {}) }, offen = [];
    for (const e of eintraege) {                                         // zuerst genau gleiche Einträge abhaken
      const s = kontrolleSchluessel(e);
      if (rest[s] > 0) rest[s]--; else offen.push(e);
    }
    const neu = [];
    for (const e of offen) {                                             // Eintrag ohne Uhrzeit, der sie erst später bekommt (Text von Hand getippt)
      const s = kontrolleSchluessel(e), basis = s.split('|')[0], ohne = `${basis}|`;
      const k = s !== ohne ? (rest[ohne] > 0 ? ohne : '') : Object.keys(rest).find(x => rest[x] > 0 && x.split('|')[0] === basis) || '';
      if (k) rest[k]--; else neu.push(e);
    }
    const merk = {};
    for (const e of eintraege) { const s = kontrolleSchluessel(e); merk[s] = (merk[s] || 0) + 1; }
    for (const [s, n] of Object.entries(rest)) if (n > 0) merk[s] = (merk[s] || 0) + n;
    return { neu, gesehen: merk };
  }
  const kontrolleGesehen = (eintraege) => kontrolleNeu(eintraege, {}).gesehen;

  /** 0.8.6: Letzte Zeitmarke der Programmliste («21:00»), bei vor (z. B. «um 06:00») die letzte davor. '' = keine. */
  function kontrolleLetzteMarke(liste, vor = '') {
    const zeilen = String(liste || '').split('\n');
    let ende = zeilen.length;
    if (vor) { const i = zeilen.map(z => zeitmarke(z) ? `um ${zeitmarke(z)}` : '').lastIndexOf(vor); if (i >= 0) ende = i; }
    for (let i = ende - 1; i >= 0; i--) { const m = zeitmarke(zeilen[i]); if (m) return m; }
    return '';
  }

  /**
   * 0.8.6 (Markus 03.11.2026: «es kopiert irgendwie die zeit nicht immer», Gen. 10): Eine Zeitmarke gilt nach dem ersten Empfang
   * als gesehen. Kam derselbe Block nochmals, kamen nur die Programme ohne «um 21.00» an und liefen beim Start sofort los.
   * Neue Programme nehmen darum ihre Zeitmarke aus der Tageszeile mit. Sie kommt nicht dazu, wenn sie in der Programmliste schon
   * die letzte ist (sonst legt das zweite «um» den Block auf den Tag danach) oder wenn die Zeit vorbei ist.
   * alle = ganze Tageszeile, neu = Teilmenge daraus, listenMarke = kontrolleLetzteMarke(), jetzt = Minuten seit Mitternacht,
   * für die Zeile von morgen -1. Eine kleinere Zeit nach einer grösseren zählt als Folgetag («um 21.00 … um 6.00 …»).
   */
  function kontrolleMitMarke(alle, neu, listenMarke, jetzt) {
    const istNeu = new Set(neu), aus = [];
    let marke = null, wann = -1, tag = 0, davor = -1, aktiv = listenMarke || '';
    for (const e of alle) {
      if (e.code === 'um') {
        const min = +e.um.slice(0, 2) * 60 + +e.um.slice(3);
        if (min < davor) tag += 1440;
        davor = min; wann = min + tag; marke = e;
        if (istNeu.has(e)) { aus.push(e); aktiv = e.um; }
        continue;
      }
      if (!istNeu.has(e)) continue;
      if (marke && aktiv !== marke.um && wann > jetzt) { aus.push(marke); aktiv = marke.um; }
      aus.push(e);
    }
    return aus;
  }

  /**
   * 0.9.0: Neue Einträge nach ihrer Stelle in der Tageszeile gruppieren. vor = Uhrzeit der nächsten Zeitmarke darunter, die schon gesendet
   * ist («21:00»), '' = keine, dann gehören sie ans Ende. Rückgabe: [{ vor, neu: [Einträge] }] in der Reihenfolge der Zeile.
   */
  function kontrolleGruppen(alle, neu) {
    const istNeu = new Set(neu), gruppen = [];
    alle.forEach((e, i) => {
      if (!istNeu.has(e)) return;
      const m = alle.slice(i + 1).find(x => x.code === 'um' && !istNeu.has(x)), vor = m ? m.um : '';
      const g = gruppen[gruppen.length - 1];
      if (g && g.vor === vor) g.neu.push(e); else gruppen.push({ vor, neu: [e] });
    });
    return gruppen;
  }

  /**
   * 0.8.6: Aus einer Tageszeile kopierter Text: lange Namen stehen dort auf zwei Zeilen (zweite beginnt mit Tabulator). In der Programmliste
   * gäbe die zweite Zeile «Nicht erkannt» und NF/HF ginge verloren. Beim Einfügen wird sie an die Programmzeile davor gehängt.
   */
  function listeEingefuegt(text) {
    const aus = [];
    for (const roh of String(text || '').split('\n')) {
      const z = sauber(roh);
      if (/^[ \t]*\t/.test(z) && z.trim() && aus.length && /^\s*(pr\d{4}|pp\d{4}|pa\d{2}|sm\d{2})\b/i.test(sauber(aus[aus.length - 1]))) { aus[aus.length - 1] = `${aus[aus.length - 1].replace(/\s+$/, '')} ${z.trim()}`; continue; }
      aus.push(roh);
    }
    return aus.join('\n');
  }

  /** Mehrzeilige Programm-Einträge des Kontrollblatts zusammensetzen (Fortsetzungszeilen beginnen mit Tabulator). */
  function kontrolleEintraege(text) {
    const liste = [];
    let abschnitt = '';
    for (const roh of String(text || '').split('\n')) {
      const z = sauber(roh);
      if (!z.trim()) continue;
      const um = zeitmarke(z);                                          // 0.6.7: «um 6.00» in der Tageszeile -> Zeitmarke
      if (um) { liste.push({ code: 'um', um, text: `um ${um}`, abschnitt }); continue; }
      const lp = loopmarke(z);                                          // 0.8.1
      if (lp) { liste.push({ code: 'loop', loop: lp, text: `loop-${lp}`, abschnitt }); continue; }
      const code = z.match(/^\s*(pr\d{4}|pp\d{4}|pa\d{2}|sm\d{2})\b/i);
      if (code) { liste.push({ code: code[1].toLowerCase(), text: z.trim(), abschnitt, gelaufen: roh.includes(LAUF_MARKE), uhr: uhrmarke(roh) }); continue; }
      if (/^\t\t\t/.test(roh)) { abschnitt = z.trim(); continue; }      // Spartenkopf im Feld «Programme»
      if (/^\t/.test(z) && liste.length) { liste[liste.length - 1].text += ' ' + z.trim(); continue; }
    }
    for (const e of liste) {
      if (e.code === 'um') { Object.assign(e, { dauer: '', name: `Start um ${e.um}`, tageszeit: '', variante: '', zeile: `um ${e.um}` }); continue; }
      if (e.code === 'loop') { Object.assign(e, { dauer: '', name: `${e.loop}-mal`, tageszeit: '', variante: '', zeile: `loop-${e.loop}` }); continue; }
      const teile = e.text.split('\t').map(s => s.trim()).filter(Boolean);
      e.dauer = /^(\d+h)?\s*(\d+\s*(min|s))?$/.test(teile[1] || '') && /\d/.test(teile[1] || '') ? teile[1] : '';   // «1h 09min», «54min»
      e.name = teile.slice(e.dauer ? 2 : 1).filter(x => !/^(morgens|tagsüber|nachts|abends|mittags|vor Essen|nach Essen)$/i.test(x)).join(' ').replace(/\s+/g, ' ').trim();
      e.tageszeit = teile.find(x => /^(morgens|tagsüber|nachts|abends|mittags|vor Essen|nach Essen)$/i.test(x)) || '';
      const v = e.code.startsWith('pr') ? (e.text.match(/(?<![\p{L}\d])(NF|HF)(?![\p{L}\d])(?!.*(?<![\p{L}\d])(?:NF|HF)(?![\p{L}\d]))/u) || [])[1] : '';
      e.variante = v || '';
      e.zeile = `${e.code}${v ? ' ' + v : ''}  ${e.name}`.trim();   // so landet der Eintrag in der Programmliste
    }
    return liste;
  }

  /**
   * Programmlisten-Zeile für einen Kontrollblatt-Eintrag. Fehlt NF/HF im Eintrag, wird es im selben Blatt gesucht:
   * zuerst im Feld «Programme», dann im Verlauf (jüngster Eintrag mit Angabe zuerst). Kachel mit nur einem Block braucht keine Angabe.
   */
  function kontrolleZeile(eintrag, blatt, katalog) {
    if (!eintrag.code.startsWith('pr') || eintrag.variante) return eintrag.zeile;
    if (katalog && katalog.programme.has(eintrag.code)) return eintrag.zeile;
    const varianten = (liste) => [...new Set(liste.filter(y => y.code === eintrag.code && y.variante).map(y => y.variante))];
    let v = blatt ? varianten(kontrolleEintraege(blatt.programme)) : [];
    if (v.length !== 1 && blatt) {
      const tage = (blatt.days || []).filter(d => d.prog).sort((a, b) => datumWert(b.date) - datumWert(a.date));
      for (const d of tage) { const w = kontrolleEintraege(d.prog).filter(y => y.code === eintrag.code && y.variante); if (w.length) { v = [w[w.length - 1].variante]; break; } }
    }
    if (v.length !== 1) return eintrag.zeile;                       // bleibt offen: RADIX fragt nach NF oder HF
    return `${eintrag.code} ${v[0]}  ${eintrag.name}`.trim();
  }
  const datumWert = (t) => { const m = String(t || '').match(/^(\d\d)\.(\d\d)\.(\d\d)$/); return m ? +(m[3] + m[2] + m[1]) : 0; };

  const zwei = (n) => String(n).padStart(2, '0');
  const datumText = (d) => `${zwei(d.getDate())}.${zwei(d.getMonth() + 1)}.${String(d.getFullYear()).slice(-2)}`;

  /** Kontrollblatt-Sicherung lesen: { blaetter: { '1': {...}, … } } */
  function leseKontrolle(jsonText) {
    const d = JSON.parse(jsonText);
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('Keine Kontrollblatt-Sicherung');
    const blaetter = {};
    for (const [k, v] of Object.entries(d)) if (/^\d+$/.test(k) && v && Array.isArray(v.days)) blaetter[k] = v;
    if (!Object.keys(blaetter).length) throw new Error('Keine Kontrollblätter in der Datei');
    // Gerade angeklicktes Blatt (schreibt das Kontrollblatt beim Blattwechsel): «aktiv»: 5, «aktivZeit»: Zeitstempel
    const a = parseInt(d.aktiv, 10);
    return { blaetter, aktiv: Number.isFinite(a) ? a : null, aktivZeit: d.aktivZeit ?? null, ablaeufe: Array.isArray(d.ablaeufe) ? d.ablaeufe : [] };   // 0.9.25: Fixkacheln
  }

  /**
   * 0.9.25 (Markus 15.11.2026, Kontrollapp R425 mit Wochentagen in den Fixkacheln: «dann macht die wochen planung kein sinn. es sollte
   * so sein, das es immer dann kommt, so wie es eingestellt ist»). Fixkacheln laufen an ihren aktiven Wochentagen von selbst.
   * Kachel = Ablauf im Kontrollblatt { fix: 1–8, gen: [Blatt], name, z: ['um 10.27', 'pr0085\tName', …], tage?: [1–7] (1 = Mo,
   * ohne Feld = jeden Tag, [] = aus) }. Fällig ab der ersten Zeitmarke bis 3 Stunden danach (RADIX war zu: wird nachgeholt; später
   * nicht mehr). Ohne Zeitmarke läuft eine Kachel nie von selbst. Rückgabe: Aufträge wie vom Handy (art «anhaengen», Durchläufe 1) –
   * die erste Zeitmarke fällt weg (sie ist die Startzeit), weitere Zeitmarken und loop bleiben. id je Tag, Blatt, Platz und Startzeit.
   */
  const FIX_FENSTER = 3 * 3600e3;
  function fixTageListe(t) { return Array.isArray(t) ? [...new Set(t.map(x => Math.round(+x)).filter(x => x >= 1 && x <= 7))] : [1, 2, 3, 4, 5, 6, 7]; }
  /** Programmzeile einer Kachel: NF/HF wie in der Tageszeile; bleibt es offen (Kombi wie pr2262), gilt NF (Standard wie bei Handy-Aufträgen). */
  function fixZeile(x, b, katalog) {
    const z = kontrolleZeile(x, b, katalog);
    if (!x.code.startsWith('pr') || /^pr\d{4} (NF|HF)\b/.test(z) || !katalog || katalog.programme.has(x.code) || !katalog.programme.has(`${x.code} NF`)) return z;
    return `${x.code} NF  ${x.name}`.trim();
  }
  /**
   * 0.9.25 (Markus 15.11.2026: «Und wenn das nicht mehr aktuell ist sollte ich das auch wieder löschen können. Es sollte auch im radix
   * gelöscht werden.»): Jede Zeile einer Kachel trägt in der Programmliste eine unsichtbare Marke (Tag-Zeichen wie die Uhrzeit-Marken des
   * Kontrollblatts, «sauber» entfernt sie): «K<Blatt>-<Platz>-<MMTT>», Ziffern als Tag-Buchstaben a–j (keine Tag-Ziffern, die braucht die
   * Kontrollapp für ihre Uhrzeiten). Wird die Kachel geleert oder ist sie heute nicht mehr aktiv, nimmt RADIX ihre Zeilen wieder heraus.
   */
  const tagZeichen = (t) => [...String(t)].map(c => String.fromCharCode(0xDB40, 0xDC00 + (/\d/.test(c) ? 0x61 + +c : c.charCodeAt(0)))).join('');
  function fixMarke(gen, fix, datum) { return tagZeichen(`K${gen}-${fix}-${zwei(datum.getMonth() + 1)}${zwei(datum.getDate())}`); }
  function fixMarkeLesen(zeile) {
    const m = /((?:\uDB40[\uDC00-\uDC7F])+)/.exec(String(zeile || ''));
    if (!m) return null;
    const t = m[1].match(/\uDB40[\uDC00-\uDC7F]/g).map(x => x.charCodeAt(1) - 0xDC00).map(c => c >= 0x61 && c <= 0x6A ? String(c - 0x61) : String.fromCharCode(c)).join('');
    const k = /K(\d+)-(\d)-(\d{4})/.exec(t);
    return k ? { gen: +k[1], fix: +k[2], mmtt: k[3] } : null;
  }
  /** Ist die Kachel (Blatt, Platz) heute noch aktiv? Kachel weg, Tag aus oder ohne Startzeit = nein. */
  function fixAktiv(kontrolle, gen, fix, jetzt = new Date()) {
    const wt = ((jetzt.getDay() + 6) % 7) + 1;
    return !!(kontrolle && Array.isArray(kontrolle.ablaeufe) && kontrolle.ablaeufe.some(a => a && parseInt(a.fix, 10) === fix && Array.isArray(a.gen) &&
      a.gen.some(g => parseInt(g, 10) === gen) && fixTageListe(a.tage).includes(wt) && Array.isArray(a.z) && a.z.some(z => zeitmarke(z))));
  }
  /**
   * 0.9.26 (Markus 15.11.2026: «frage nur weil der nächste tag nirgends erscheint» – «das wäre perfekt»): kommende Kachel-Läufe
   * (Start nach «jetzt» bis «bisMs»), heute und die nächsten Tage. Gleiche Zeilen wie fixFaellig; Rückgabe [{ gen, fix, name, startMs, zeilen }].
   */
  function fixKommend(kontrolle, jetzt = new Date(), bisMs = jetzt.getTime() + 36 * 3600e3, katalog = null) {
    const aus = [];
    for (let t = 0; t <= 3; t++) {
      const tag = new Date(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate() + t, 0, 0, 0, 0);
      if (tag.getTime() > bisMs) break;
      const spaet = new Date(tag.getTime()); spaet.setHours(23, 59, 0, 0);
      for (const a of fixFaellig(kontrolle, spaet, katalog, true)) {
        if (a.erstellt > jetzt.getTime() && a.erstellt < bisMs) aus.push({ gen: a.gen, fix: a.fixKachel.fix, name: a.fixKachel.name, startMs: a.erstellt, zeilen: a.zeilen, id: a.id });
      }
    }
    return aus.sort((x, y) => x.startMs - y.startMs);
  }
  function fixFaellig(kontrolle, jetzt = new Date(), katalog = null, ganzerTag = false) {
    const aus = [];
    if (!kontrolle || !Array.isArray(kontrolle.ablaeufe)) return aus;
    const wt = ((jetzt.getDay() + 6) % 7) + 1, iso = `${jetzt.getFullYear()}-${zwei(jetzt.getMonth() + 1)}-${zwei(jetzt.getDate())}`;
    for (const a of kontrolle.ablaeufe) {
      const fix = parseInt(a && a.fix, 10);
      if (!(fix >= 1 && fix <= 8) || !Array.isArray(a.gen) || !Array.isArray(a.z)) continue;
      if (!fixTageListe(a.tage).includes(wt)) continue;
      const e = kontrolleEintraege(a.z.join('\n'));
      const i0 = e.findIndex(x => x.code === 'um');
      if (i0 < 0 || e.slice(0, i0).some(x => x.code !== 'loop')) continue;      // muss mit einer Startzeit beginnen
      // 0.9.27 (Markus 15.11.2026: «es sollte so sein, das was ich in der kachel eintrage auf dem radix läuft»): jede Zeitmarke der
      // Kachel ist ein eigenes Zeitfenster und startet für sich (bisher nur die erste, die übrigen warteten im selben Lauf – ein Fenster,
      // das erst nach der ersten Startzeit dazukam oder nach dem Neuladen, lief nie).
      const marken = []; e.forEach((x, i) => { if (i >= i0 && x.code === 'um') marken.push(i); });
      marken.forEach((im, k) => {
        const [h, mi] = e[im].um.split(':').map(Number);
        const start = new Date(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate(), h, mi, 0, 0).getTime();
        if (!ganzerTag && (jetzt.getTime() < start || jetzt.getTime() >= start + FIX_FENSTER)) return;   // ganzerTag: alle des Tags (0.9.26)
        const rest = e.slice(im + 1, k + 1 < marken.length ? marken[k + 1] : e.length);
        while (rest.length && rest[rest.length - 1].code === 'loop') rest.pop();          // «loop-3» vor der nächsten Zeitmarke: gehört zu nichts
        if (!rest.some(x => /^(pr|pp|pa|sm)/.test(x.code))) return;
        for (const g of a.gen) {
          const nr = parseInt(g, 10), b = kontrolle.blaetter && kontrolle.blaetter[String(nr)];
          const kunde = b && b.name ? String(b.name).trim() : '';
          if (!kunde) continue;                                             // freies Blatt: nichts
          const name = String(a.name || `Fix ${fix}`).trim(), mk = fixMarke(nr, fix, jetzt);
          aus.push({
            id: `fix-${iso}-gen${nr}-k${fix}-${e[im].um.replace(':', '')}`, erstellt: start, gen: nr, kunde, art: 'anhaengen', durchlaeufe: 1,
            zeilen: rest.map(x => (x.code === 'loop' ? `loop-${x.loop}` : fixZeile(x, b, katalog)) + mk),
            text: `Fixkachel «${name}» (${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'][wt - 1]} ${e[im].um})`, fixKachel: { fix, name, um: e[im].um },
            kontrolle: kontrolleProgramme(rest.filter(x => /^(pr|pp)/.test(x.code)).map(x => ({ tok: x.code, zeile: `${x.code} ${x.name}`.trim() }))),
            plan: null, fehler: '',
          });
        }
      });
    }
    return aus;
  }

  /**
   * 0.8.5: Zeitstempel des letzten Drucks auf «→ RADIX» in der Tageszeile (0 = nie gedrückt). Nur dieser Knopf schickt Programme hierher.
   * Älter als 3 Tage zählt nicht: Die Zeile gehört dann noch zum Vormonat (Zeile = Monatstag), sonst ginge sie am neuen Tag von selbst los.
   */
  function kontrolleSendeStempel(blatt, datum = new Date()) {
    const zeile = blatt && blatt.days && blatt.days[datum.getDate() - 1];
    const t = zeile && +zeile.rxT || 0;
    return t && datum.getTime() - t < 3 * 864e5 ? t : 0;
  }

  /** Heutige Zeile eines Blatts (Zeile = Monatstag, wie im Kontrollblatt). */
  function kontrolleHeute(blatt, datum = new Date()) {
    const zeile = blatt && blatt.days && blatt.days[datum.getDate() - 1];
    if (!zeile) return { eintraege: [], hinweis: 'keine Zeile für heute' };
    const heute = datumText(datum);
    if (zeile.date && zeile.date !== heute && kontrolleEintraege(zeile.prog).length) return { eintraege: [], hinweis: `Zeile ${datum.getDate()} gehört zum ${zeile.date}` };
    const eintraege = kontrolleEintraege(zeile.prog).filter(e => !e.gelaufen);                    // 0.7.9: Laufbuch-Zeilen auslassen
    while (eintraege.length && eintraege[eintraege.length - 1].code === 'loop') eintraege.pop();  // 0.8.1: «loop-10» kommt erst mit dem Programm darunter (sonst halb getipptes «loop-1»)
    return { eintraege, hinweis: '' };
  }

  // ------------------------------------------------------------------ Generator-Befehle (XM)
  const Befehl = {
    w: (nr, wert) => `:w${String(nr).padStart(2, '0')}${wert}\r\n`,
    bereich: (kanal, tief) => Befehl.w(63 + kanal, tief ? 1 : 0),
    frequenzRoh: (hz) => Math.round(hz * (hz < 600 ? 100000 : 100)),
    frequenzWert: (kanal, hz) => Befehl.w(23 + kanal, Befehl.frequenzRoh(hz)),
    amplitude: (kanal, volt) => Befehl.w(25 + kanal, Math.round(volt * 100)),
    offset: (kanal, prozent) => Befehl.w(27 + kanal, 100 + Math.round(prozent)),   // Kodierung aus s2, ungeprüft
    duty: (kanal, prozent) => Befehl.w(29 + kanal, Math.round(prozent * 10)),
    phase: (kanal, grad) => Befehl.w(31 + kanal, Math.round(grad)),
    wellenform: (kanal, code) => Befehl.w(21 + kanal, code),
    ausgang: (kanal, ein) => Befehl.w(61 + kanal, ein ? 1 : 0),
    sync: (ein) => Befehl.w(68, ein ? 1 : 0),
    eigeneWelle: (kanal, werte) => `:a0${kanal + 1}${werte.join(',')}\n`,
  };

  // ------------------------------------------------------------------ GeneratorX Pro (0.6.5)
  // 115200 Baud, Zeilen «:wNN=<Wert>,<Wert>,» + CR LF, jeder Wert endet mit Komma, leerer Wert = Kanal unverändert. Antwort «:ok» / «:err».
  // Quelle: zwei USB-Mitschnitte von Spooky2 am Spooky-PC (28.10.2026, claude/gx_pro/mitschnitt_spooky2.md) und Versuche am Gerät.
  // Frequenz Out1 «:w24=v,», Out2 «:w25=v,»: v = m·10 + e, Frequenz = m·10^e · 10⁻⁸ Hz (4 Hz = 48, 10 000 Hz = 10009).
  // Freischaltung: Spooky2 schaltet den GX beim Verbinden frei (Challenge-Response :r90/:w92, nicht nachbaubar). Das hält bis zum
  // Stromunterbruch des GX. Ohne Freischaltung antwortet er auf alles ausser «:n00=$» mit «:err».
  const GX = {
    BAUD: 115200,
    MAX_VOLT: 20,
    /** Wellentabelle je Spooky2-Wellenform (Spooky2 lädt :a11…:a21 in dieser Reihenfolge), Out2 bekommt immer Tabelle 25. */
    TABELLE: { Sine: 11, Square: 12, Sawtooth: 13, Inverted_Sawtooth: 14, Triangle: 15, Sine_Damped: 16, Square_Damped: 17,
               Sine_Hbomb: 18, Square_Hbomb: 19, User_Defined_1: 20, User_Defined_2: 21 },
    TABELLE_OUT2: 25,
    /** Frequenz in Hz -> GX-Zahl, Nullen in den Exponenten (höchstens 9, wie Spooky2: 10 000 Hz = 10009, 2720 Hz = 2729). */
    zahl(hz) {
      let n = Math.round(hz * 1e8), e = 0;
      if (!(n > 0)) return 0;
      while (e < 9 && n % 10 === 0) { n /= 10; e++; }
      return n * 10 + e;
    },
    /** GX-Zahl -> Hz (zum Prüfen und für die Anzeige im Protokoll). */
    hz(v) { return Math.floor(v / 10) * Math.pow(10, v % 10) / 1e8; },
    frequenz: (kanal, hz) => `:w${24 + kanal}=${GX.zahl(hz)},\r\n`,
    ausgaenge: (a, b) => `:w11=${a ? 1 : 0},${b ? 1 : 0},\r\n`,
    ausgang: (kanal, ein) => (kanal ? `:w11=,${ein ? 1 : 0},\r\n` : `:w11=${ein ? 1 : 0},,\r\n`),
    amplitude: (kanal, volt) => `:w${28 + kanal}=${Math.round(volt * 100)},\r\n`,
    offset: (kanal, prozent) => `:w${32 + kanal}=${120 + Math.round(prozent)},\r\n`,
    welle: (kanal, tabelle) => `:w${20 + kanal}=${tabelle},\r\n`,
    tabelle: (nr, werte) => `:a${nr}=${werte.join(',')},\r\n`,
    sync: (ein) => `:w14=${ein ? 1 : 0},\r\n`,
    gateAus: (kanal) => (kanal ? ':w12=,0,\r\n' : ':w12=0,,\r\n'),
    neueFrequenz: ':w13=0,\r\n',
    /** Text im GX-Display (Spooky2: «Port 1 - Healing (R) - JW»). Nur ASCII, höchstens 57 Zeichen, nicht mit $ * # , ? beginnen. */
    name(text) {
      const t = String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '').replace(/^[$*#,?\s]+/, '').slice(0, 57);
      return `:n00=${t || 'RADIX'}\r\n`;
    },
    version: ':n00=$\r\n',
    /** Grundstellung nach dem Öffnen, wie Spooky2 beim Verbinden (ohne Freischaltung). */
    grundstellung: () => [
      ['Kanal-Sync aus', ':w14=0,\r\n'], ['w17 (wie Spooky2)', ':w17=0,0,\r\n'],
      ['Frequenz Out1 0', ':w24=0,\r\n'], ['Frequenz Out2 0', ':w25=0,\r\n'], ['w15 (wie Spooky2)', ':w15=1,1,\r\n'],
      ['Offset Out1 0 %', ':w32=120,\r\n'], ['Offset Out2 0 %', ':w33=120,\r\n'],
    ],
    /** Ausgänge aus und Amplitude 0 (Stopp, Pause am Ende, Test beenden). */
    aus: () => [
      ['Ausgang 1 aus', GX.ausgang(0, false)], ['Ausgang 2 aus', GX.ausgang(1, false)],
      ['Amplitude Out1 0', GX.amplitude(0, 0)], ['Amplitude Out2 0', GX.amplitude(1, 0)],
    ],
    /**
     * Amplitude so begrenzen, dass Amplitude + Offset die 20 V nicht übersteigt. Spooky2 schickte bei Killing (R) - JK
     * (20 V, Offset +100 % / −100 %) nur 10 V an den GX – das entspricht 20 V / (1 + 100 %).
     */
    begrenzt(volt, offset) { return Math.min(volt, GX.MAX_VOLT / (1 + Math.abs(offset) / 100)); },
  };

  /** Wellenform eines Ausgangs als 1024 Werte 0…1023 (Square mit Duty, sonst aus der CSV, Out2 «invertiert» gespiegelt). */
  function gxWerte(welle, wellen, duty) {
    if (welle.typ === 'Square' && duty !== 50) {
      const hoch = Math.round(1024 * Math.max(0, Math.min(100, duty)) / 100);
      return Array.from({ length: 1024 }, (_, i) => ((i < hoch) !== welle.invertiert ? 1023 : 0));
    }
    return tabelleFuer(welle, wellen);
  }

  /** Was der GX (noch) nicht kann – zusätzlich zu den allgemeinen Warnungen von einstellungen(). */
  function gxWarnungen(e) {
    const w = [];
    if (e.out1.phase || e.out2.phase) w.push('Phase auf dem GX Pro noch nicht unterstützt');
    if (e.out2Modus.art === 'faktor') w.push('Out2 mit Faktor/Konstante auf dem GX Pro noch nicht unterstützt');
    return w;
  }

  /** Befehle zum Einrichten des GX für ein Preset (Ablauf wie Spooky2 beim Programmstart). */
  function gxEinrichtung(e, wellen, anzeige = '') {
    const fehlt = [e.out1.welle, e.out2.welle].filter(w => w && !findeWelle(wellen, w.datei) && !(w.typ === 'Square' && e.duty !== 50)).map(w => w.datei);
    if (fehlt.length) throw new Error(`Wellenform fehlt: ${[...new Set(fehlt)].join(', ')}`);
    const t1 = GX.TABELLE[e.out1.welle.typ] || GX.TABELLE.User_Defined_1, t2 = GX.TABELLE_OUT2;
    const syncen = e.out2Modus.art === 'gleich';
    const amp = [e.out1, e.out2].map(o => GX.begrenzt(o.amp, o.offset));
    const ampText = (o, a) => `${+a.toFixed(2)} V${a < o.amp ? ` (Preset ${o.amp} V, wegen Offset ${o.offset} % begrenzt)` : ''}`;
    const welleText = (w) => `${w.datei}${w.negiert ? ' umgedreht (MW)' : ''}${w.invertiert ? ' gespiegelt' : ''}${w.typ === 'Square' && e.duty !== 50 ? ` Duty ${e.duty} %` : ''}`;
    return [
      ['Ausgänge aus', GX.ausgaenge(0, 0)],
      ['Frequenz vorbereiten (w13)', GX.neueFrequenz],
      ...(anzeige ? [[`Anzeige «${anzeige}»`, GX.name(anzeige)]] : []),
      [`Wellenform Out1 ${welleText(e.out1.welle)} → Tabelle ${t1}`, GX.tabelle(t1, gxWerte(e.out1.welle, wellen, e.duty)), 5000],
      [`Wellenform Out2 ${welleText(e.out2.welle)} → Tabelle ${t2}`, GX.tabelle(t2, gxWerte(e.out2.welle, wellen, e.duty)), 5000],
      [`Out1 auf Tabelle ${t1}`, GX.welle(0, t1)],
      [`Out2 auf Tabelle ${t2}`, GX.welle(1, t2)],
      [`Kanal-Sync ${syncen ? 'ein' : 'aus'}`, GX.sync(syncen)],
      ['Gate Out1 aus', GX.gateAus(0)], ['Gate Out2 aus', GX.gateAus(1)],
      [`Amplitude Out1 ${ampText(e.out1, amp[0])}`, GX.amplitude(0, amp[0])],
      [`Amplitude Out2 ${ampText(e.out2, amp[1])}`, GX.amplitude(1, amp[1])],
      [`Offset Out1 ${e.out1.offset} %`, GX.offset(0, e.out1.offset)],
      [`Offset Out2 ${e.out2.offset} %`, GX.offset(1, e.out2.offset)],
    ];
  }

  /**
   * Frequenzbefehle GX: neuer Schritt -> zuerst «:w13=0,» (macht Spooky2 vor jeder neuen Frequenz), Wobble/Sweep nur «:w24».
   * Mit Kanal-Sync folgt Out2 von selbst (Spooky2 schickt dann nur :w24). Nur Änderungen werden gesendet.
   */
  function gxFrequenzBefehle(f1, f2, zustand, neu, sync) {
    const b = [];
    const w1 = GX.frequenz(0, f1), w2 = sync ? null : GX.frequenz(1, f2);
    if (neu && (zustand.wert[0] !== w1 || (w2 && zustand.wert[1] !== w2))) b.push(['Frequenz vorbereiten (w13)', GX.neueFrequenz]);
    if (zustand.wert[0] !== w1) { b.push([`Frequenz Out1 ${+f1.toFixed(6)} Hz`, w1]); zustand.wert[0] = w1; }
    if (w2 && zustand.wert[1] !== w2) { b.push([`Frequenz Out2 ${+f2.toFixed(6)} Hz`, w2]); zustand.wert[1] = w2; }
    return b;
  }

  /** Ausgänge GX passend zum Schritt (Pause = aus), je Kanal einzeln wie Spooky2. */
  function gxAusgangBefehle(ein, zustand) {
    const b = [];
    for (const k of [0, 1]) if (zustand.aus[k] === ein) { b.push([`Ausgang ${k + 1} ${ein ? 'ein' : 'aus'}`, GX.ausgang(k, ein)]); zustand.aus[k] = !ein; }
    return b;
  }

  /** Wellenform-Namen vergleichen: Spooky2 schreibt mal «_», mal Leerzeichen (UDB_Square = «UDB Square.csv»). */
  const wellenSchluessel = (name) => String(name).toLowerCase().replace(/[_\s]+/g, ' ').trim();
  function findeWelle(wellen, name) {
    if (wellen.has(name)) return wellen.get(name);
    const s = wellenSchluessel(name);
    for (const [k, v] of wellen) if (wellenSchluessel(k) === s) return v;
    return null;
  }

  /** CSV-Werte (-1…+1) -> 0…1023, optional gespiegelt. */
  function welleZuWerten(csv, invertiert = false, negiert = false) {
    if (!csv || csv.length !== 1024) throw new Error(`Wellenform braucht 1024 Werte, hat ${csv ? csv.length : 0}`);
    // Wie Spooky2 (Mitschnitte GX 28.10. und XM 29.10.2026, Wert für Wert): 511,5 + 511,5·x gerundet; «Inverse» = 1023 − Wert;
    // negiert (MW-Presets, Out1 und Out2): x wird vorher umgedreht
    return csv.map(x => { const v = Math.max(0, Math.min(1023, Math.round(511.5 + (negiert ? -x : x) * 511.5))); return invertiert ? 1023 - v : v; });
  }
  const tabelleFuer = (welle, wellen) => welleZuWerten(findeWelle(wellen, welle.datei), welle.invertiert, welle.negiert);

  const welleText = (w) => `${w.datei}${w.negiert ? ' umgedreht (MW)' : ''}${w.invertiert ? ' gespiegelt' : ''}`;

  /** CSV-Text einer Wellenform-Datei -> Zahlen. */
  function leseWellenCsv(text) { return String(text).split(/[\s,;]+/).filter(Boolean).map(Number); }

  /** Befehle zum Einrichten eines Generators für ein Preset. wellen: Map Dateiname -> CSV-Zahlen */
  function einrichtung(e, wellen) {
    const fehlt = [e.out1.welle, e.out2.welle].filter(w => w && !findeWelle(wellen, w.datei)).map(w => w.datei);
    if (fehlt.length) throw new Error(`Wellenform fehlt: ${[...new Set(fehlt)].join(', ')}`);
    const syncen = e.out2Modus.art === 'gleich';
    const b = [
      ['Ausgang 1 aus', Befehl.ausgang(0, false)],
      ['Ausgang 2 aus', Befehl.ausgang(1, false)],
      [`Wellenform Out1 ${welleText(e.out1.welle)}`, Befehl.eigeneWelle(0, tabelleFuer(e.out1.welle, wellen)), 5000],
      [`Wellenform Out2 ${welleText(e.out2.welle)}`, Befehl.eigeneWelle(1, tabelleFuer(e.out2.welle, wellen)), 5000],
      ['Out1 auf eigene Wellenform', Befehl.wellenform(0, 101)],
      ['Out2 auf eigene Wellenform', Befehl.wellenform(1, 102)],
      [`Amplitude Out1 ${e.out1.amp} V`, Befehl.amplitude(0, e.out1.amp)],
      [`Amplitude Out2 ${e.out2.amp} V`, Befehl.amplitude(1, e.out2.amp)],
      [`Offset Out1 ${e.out1.offset} %`, Befehl.offset(0, e.out1.offset)],
      [`Offset Out2 ${e.out2.offset} %`, Befehl.offset(1, e.out2.offset)],
      [`Phase Out1 ${e.out1.phase}°`, Befehl.phase(0, e.out1.phase)],
      [`Phase Out2 ${e.out2.phase}°`, Befehl.phase(1, e.out2.phase)],
      [`Kanal-Sync ${syncen ? 'ein' : 'aus'}`, Befehl.sync(syncen)],
    ];
    return b;
  }

  /** Befehle für neue Frequenzen; zustand merkt sich Bereich und Werte pro Kanal, sendet nur Änderungen. */
  function frequenzBefehle(f1, f2, zustand) {
    const b = [];
    for (const [kanal, hz] of [[0, f1], [1, f2]]) {
      const tief = hz < 600;
      // Nach einem Bereichswechsel die Frequenz immer neu schicken: 10 Hz (tief, ×100'000) und 10'000 Hz (normal, ×100)
      // ergeben denselben Wert – ohne Neusenden zeigte der XM weiter 10'000 Hz (gefunden am Gerät 28.10.2026)
      // 0.6.3: auch das reichte nicht – der XM übernimmt den neuen Bereich erst, wenn sich der Frequenzwert ändert (am Gerät 28.10.2026:
      // 10000 → 10 blieb stehen, 10000 → 727 → 10 ging). Darum nach dem Bereichswechsel kurz einen Nachbarwert (+1 = 0,01 Hz bzw.
      // 0,00001 Hz daneben) schicken, wenn der alte Wert gleich oder unbekannt ist, dann den richtigen Wert
      const wert = Befehl.frequenzWert(kanal, hz);
      if (zustand.bereich[kanal] !== tief) {
        const vorher = zustand.wert[kanal];
        b.push([`Bereich Out${kanal + 1} ${tief ? 'tief' : 'normal'}`, Befehl.bereich(kanal, tief)]);
        if (vorher === null || vorher === wert) b.push([`Frequenz Out${kanal + 1} anstossen (Bereich übernehmen)`, Befehl.w(23 + kanal, Befehl.frequenzRoh(hz) + 1)]);
        zustand.bereich[kanal] = tief; zustand.wert[kanal] = null;
      }
      if (zustand.wert[kanal] !== wert) { b.push([`Frequenz Out${kanal + 1} ${+hz.toFixed(6)} Hz`, wert]); zustand.wert[kanal] = wert; }
    }
    return b;
  }
  const neuerZustand = () => ({ bereich: [null, null], wert: [null, null], aus: [true, true] });

  /**
   * MW-Lücke wie Spooky2 (Mitschnitt 29.10.2026): Ausgänge bleiben an, nur die Amplitude geht kurz auf 0 und danach zurück.
   * (0.7.0 schaltete die Ausgänge aus und ein – am Gerät sichtbar als dauerndes An/Aus.)
   */
  function amplitudeBefehle(e, null_, gx = false) {
    return [0, 1].map(k => {
      const o = k ? e.out2 : e.out1, v = null_ ? 0 : gx ? GX.begrenzt(o.amp, o.offset) : o.amp;
      return [`Amplitude Out${k + 1} ${+v.toFixed(2)} V`, gx ? GX.amplitude(k, v) : Befehl.amplitude(k, v)];
    });
  }

  /** Ausgänge passend zum Schritt ein- oder ausschalten (Pause = aus). */
  function ausgangBefehle(ein, zustand) {
    const b = [];
    for (const k of [0, 1]) if (zustand.aus[k] === ein) { b.push([`Ausgang ${k + 1} ${ein ? 'ein' : 'aus'}`, Befehl.ausgang(k, ein)]); zustand.aus[k] = !ein; }
    return b;
  }

  // ------------------------------------------------------------------ Handy-Aufträge (0.9.9)
  /**
   * Markus 07.11.2026: «Ich sage dir: opus mach für johanna ein mens Programm. Du greifst auf meine programme und machst das und es läuft.»
   * Claude schreibt RADIX_Auftraege.json, RADIX liest sie nur. Ein Auftrag:
   * { id, erstellt (ISO oder ms), gen, kunde?, art: 'anhaengen' | 'ersetzen' | 'stoppen', zeilen: ['um 18:00', 'loop-2', 'pr0245 NF', …], durchlaeufe?, text? }
   * Ungültige Aufträge kommen mit fehler zurück (RADIX quittiert sie als «fehler», statt sie still wegzulassen).
   */
  const AUFTRAG_ARTEN = ['anhaengen', 'ersetzen', 'stoppen'];
  function leseAuftraege(text) {
    const j = JSON.parse(text);
    const roh = Array.isArray(j) ? j : j && Array.isArray(j.auftraege) ? j.auftraege : null;
    if (!roh) throw new Error('kein Feld «auftraege»');
    const aus = [];
    for (const a of roh) {
      if (!a || typeof a !== 'object') continue;
      const id = String(a.id || '').trim();
      if (!id) continue;
      const gen = parseInt(a.gen, 10);
      const erstellt = typeof a.erstellt === 'number' ? a.erstellt : Date.parse(a.erstellt || '');
      const art = String(a.art || 'anhaengen').toLowerCase().replace('ä', 'ae');
      const zeilen = Array.isArray(a.zeilen) ? a.zeilen.map(z => String(z == null ? '' : z).replace(/[\r\n]+/g, ' ').trim()).filter(Boolean) : [];
      const d = a.durchlaeufe == null || a.durchlaeufe === '' ? 1 : parseInt(a.durchlaeufe, 10);
      let fehler = '';
      if (!Number.isFinite(gen) || gen < 1 || gen > 99) fehler = 'Generator-Nummer fehlt';
      else if (!Number.isFinite(erstellt)) fehler = 'Zeitpunkt «erstellt» fehlt';
      else if (!AUFTRAG_ARTEN.includes(art)) fehler = `unbekannte Art «${a.art}»`;
      else if (art !== 'stoppen' && !zeilen.length) fehler = 'keine Programmzeilen';
      else if (!Number.isFinite(d) || d < 0 || d > 99) fehler = 'Durchläufe ungültig';
      aus.push({ id, gen, erstellt, art, zeilen, durchlaeufe: Number.isFinite(d) ? d : 1, kunde: String(a.kunde || '').trim(), text: String(a.text || '').trim(), kontrolle: kontrolleProgramme(a.kontrolle), plan: kontrollePlan(a.plan), fehler });
    }
    return aus;
  }
  /**
   * 0.9.12: Feld «kontrolle» eines Auftrags = Programme, die die Kontrollapp (ab R410) beim Kunden ins Feld «Programme» setzt, falls sie
   * dort fehlen: [{ tok: 'pr0532', zeile: 'pr0532 Happy … - NF (Hz)', thema?: 'Gemüt / Happy' }] oder kurz ['pr0532 Happy …'].
   * Nur pr/pp-Nummern, höchstens 20, Text gekürzt. RADIX gibt sie nur in der Quittung weiter.
   */
  function kontrolleProgramme(liste) {
    if (!Array.isArray(liste)) return [];
    const aus = [];
    for (const p of liste.slice(0, 20)) {
      const o = typeof p === 'string' ? { zeile: p } : p && typeof p === 'object' ? p : null;
      if (!o) continue;
      const zeile = String(o.zeile || '').replace(/[\t\r\n]+/g, ' ').trim().slice(0, 300);
      const m = /^\s*((?:pr|pp)\d{4})(?![0-9A-Za-z])/i.exec(String(o.tok || '') || zeile);
      if (!m) continue;
      aus.push({ tok: m[1].toLowerCase(), zeile, ...(o.thema ? { thema: String(o.thema).trim().slice(0, 60) } : {}) });
    }
    return aus;
  }
  /**
   * 0.9.14: Feld «plan» eines Auftrags = Ablauf fürs Kontrollblatt (ab R411): { fix: 1–8 (8 = Nacht), name?, det?, z: ['um 21.00',
   * 'pr0036\tName', …], tag?: false }. Die Kontrollapp setzt damit die grosse Fixprogramm-Kachel des Kunden neu und trägt den Ablauf
   * in die Tageszeile ein. RADIX gibt ihn nur in der Quittung weiter. Ungültig oder leer = null.
   */
  function kontrollePlan(p) {
    if (!p || typeof p !== 'object' || !Array.isArray(p.z)) return null;
    const z = p.z.slice(0, 60).map(x => String(x == null ? '' : x).replace(/[\r\n]+/g, ' ').trim().slice(0, 300)).filter(Boolean);
    if (!z.some(x => /^\s*(?:pr|pp)\d{4}|^\s*(?:pa|sm)\d{2}/i.test(x))) return null;
    const fix = parseInt(p.fix, 10);
    return { fix: fix >= 1 && fix <= 8 ? fix : 8, name: String(p.name || '').trim().slice(0, 30), det: String(p.det || '').trim().slice(0, 40), z, ...(p.tag === false ? { tag: false } : {}) };
  }
  /** Programmzeile eines Auftrags markieren: pr/pp/pa/sm bekommen «↻» (bis 0.9.12 «[Handy]») (ihr Start kommt ins Laufbuch). Zeitmarken, loop und eigene Zeilen nicht. */
  function handyZeile(z) {
    const t = String(z || '').trim();
    if (!/^(pr|pp)\s?\d{1,4}\b|^(pa|sm)\s?\d{2}\b/i.test(t) || /\[handy\]|\u21bb/i.test(t)) return t;
    return `${t}  \u21bb`;                                            // 0.9.13: ↻ wie in der Kontrollapp (vorher «[Handy]»)
  }
  /** Passt der Kunde des Auftrags zum Namen im Kontrollblatt? Jedes Wort des Auftrags muss im Namen vorkommen (gross/klein egal). */
  function kundePasst(name, kunde) {
    const n = sauber(name).toLowerCase(), w = sauber(kunde).toLowerCase().split(/\s+/).filter(Boolean);
    return !!n.trim() && w.length > 0 && w.every(x => n.includes(x));
  }
  /** Quittungen zusammenführen: gleiche id nur einmal (die neueste zählt), älter als «tage» fällt weg, nach Zeit sortiert. */
  function quittungenMischen(alt, neu, jetztMs, tage = 4) {
    const grenze = jetztMs - tage * 86400000, m = new Map();
    for (const q of [...(Array.isArray(alt) ? alt : []), ...(Array.isArray(neu) ? neu : [])]) {
      if (!q || !q.id || !(q.t > grenze)) continue;
      const v = m.get(q.id);
      if (!v || q.t >= v.t) m.set(q.id, q);
    }
    return [...m.values()].sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1));
  }

  const Kern = {
    STANDARD_DWELL, MW_LUECKE, lesePresets, baueKatalog, loeseBasis, einstellungen, leseFrequenzzeile, programmeAusPreset,
    inBereich, erstellePlan, frequenzenBei, taktBei, wobbleAus, wobbleFaktor, Befehl, welleZuWerten, leseWellenCsv, findeWelle, einrichtung,
    frequenzBefehle, ausgangBefehle, amplitudeBefehle, neuerZustand, GX, gxEinrichtung, gxFrequenzBefehle, gxAusgangBefehle, gxWarnungen, gxWerte,
    lesePresetAngabe, finderDaten, finderKatalog, deuteListenZeile, sauber, zeitmarke, loopmarke, markenDatum, morgenDatumSetzen,
    kontrolleEintraege, kontrolleZeile, leseKontrolle, kontrolleHeute, kontrolleSendeStempel, datumText, kontrolleSchluessel, kontrolleNeu, kontrolleGesehen, kontrolleLetzteMarke, kontrolleMitMarke, kontrolleGruppen, listeEingefuegt,
    LAUF_MARKE, laufbuchEintrag, laufbuchMischen, leseAuftraege, kontrolleProgramme, kontrollePlan, handyZeile, kundePasst, quittungenMischen,
    fixFaellig, fixKommend, fixTageListe, fixMarke, fixMarkeLesen, fixAktiv,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Kern;
  else root.Kern = Kern;
})(typeof self !== 'undefined' ? self : this);
