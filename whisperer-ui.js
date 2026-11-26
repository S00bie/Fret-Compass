/* Chord Whisperer UI: record / upload, analysis progress, chart, levels, corrections, play-along, export. */
(function () {
  'use strict';
  var CW = window.ChordWhisperer;
  var $ = function (id) { return document.getElementById(id); };
  var MAX_SECONDS = 480;       // analyse at most the first 8 minutes
  var MAX_RECORD = 600;        // stop recording after 10 minutes

  /* ---------- state ---------- */
  var S = {
    level: 1, analysis: null, peaks: null, blobUrl: null, audio: null,
    decoded: {}, ovr: { 1: {}, 2: {}, 3: {} },
    beatsPerBar: 4, offset: 0, transpose: 0, capo: 0, selBar: -1, bars: [], beatToBar: [],
    rec: null, raf: 0, busy: false
  };

  /* ---------- tiny helpers ---------- */
  function status(msg, isErr) { var el = $('cwStatus'); el.textContent = msg || ''; el.classList.toggle('err', !!isErr); }
  function fmtTime(s) { s = Math.max(0, Math.floor(s)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
  function setProgress(label, frac) {
    $('cwProg').classList.remove('hidden');
    $('cwProgBar').style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
    status(label + '…');
  }
  function setBusy(b) {
    S.busy = b;
    $('cwRecBtn').disabled = b && !S.rec;
    $('cwFile').disabled = b;
    $('cwUploadLabel').classList.toggle('disabled', b);
  }

  /* ---------- audio decode + resample ---------- */
  function decodeArrayBuffer(ctx, buf) {
    return new Promise(function (res, rej) {
      var p = ctx.decodeAudioData(buf, res, rej);
      if (p && p.then) p.then(res, rej);
    });
  }
  async function toMono(arrayBuffer) {
    var AC = window.AudioContext || window.webkitAudioContext;
    var ctx = new AC();
    var ab;
    try { ab = await decodeArrayBuffer(ctx, arrayBuffer); }
    catch (e) { try { ctx.close(); } catch (_) {} throw new Error("This browser couldn't read that audio. Try an MP3, M4A or WAV file."); }
    try { ctx.close(); } catch (_) {}
    var dur = Math.min(ab.duration, MAX_SECONDS), sr = CW.TARGET_SR;
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var off = new OAC(1, Math.ceil(dur * sr), sr);
    var src = off.createBufferSource();
    src.buffer = ab; src.connect(off.destination); src.start(0, 0, dur);
    var rendered = await off.startRendering();
    return { samples: rendered.getChannelData(0).slice(), sr: sr, duration: ab.duration, trimmed: ab.duration > MAX_SECONDS };
  }

  function peaksOf(x, n) {
    var out = new Float32Array(n), step = x.length / n, mx = 0, i, j;
    for (i = 0; i < n; i++) {
      var a = Math.floor(i * step), b = Math.min(x.length, Math.floor((i + 1) * step)), p = 0;
      for (j = a; j < b; j += 4) { var v = Math.abs(x[j]); if (v > p) p = v; }
      out[i] = p; if (p > mx) mx = p;
    }
    for (i = 0; i < n; i++) out[i] = mx ? out[i] / mx : 0;
    return out;
  }

  /* ---------- run an analysis on a blob/file ---------- */
  async function processBlob(blob, label) {
    if (S.busy && !S.rec) return;
    setBusy(true); stopPlayback(true);
    $('cwResult').classList.add('hidden');
    try {
      setProgress('Reading the audio', 0.01);
      var buf = await blob.arrayBuffer();
      var mono = await toMono(buf);
      var a = await CW.analyze(mono.samples, mono.sr, setProgress);
      S.analysis = a; S.peaks = peaksOf(mono.samples, 140);
      if (S.blobUrl) URL.revokeObjectURL(S.blobUrl);
      S.blobUrl = URL.createObjectURL(blob);
      S.audio = new Audio(S.blobUrl); S.audio.preload = 'auto';
      S.audio.addEventListener('ended', function () { stopPlayback(false); });
      S.decoded = {}; S.ovr = { 1: {}, 2: {}, 3: {} };
      S.beatsPerBar = a.meter.beatsPerBar; S.offset = a.meter.offset;
      S.transpose = 0; S.capo = 0; S.selBar = -1; S.level = 1;
      $('cwProg').classList.add('hidden');
      status((label ? label + ' · ' : '') + 'Analysed ' + fmtTime(Math.min(mono.duration, MAX_SECONDS)) + (mono.trimmed ? ' (first 8 minutes only)' : ''));
      renderAll();
      $('cwResult').classList.remove('hidden');
    } catch (e) {
      $('cwProg').classList.add('hidden');
      status(e && e.message ? e.message : 'Something went wrong while analysing that audio.', true);
    } finally { setBusy(false); }
  }

  /* ---------- recording ---------- */
  var meterBars = [];
  function buildMeter() {
    var m = $('cwMeter'); m.innerHTML = ''; meterBars = [];
    for (var i = 0; i < 40; i++) { var b = document.createElement('i'); b.style.height = '8%'; m.appendChild(b); meterBars.push(b); }
  }
  async function startRecording() {
    if (S.busy) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      status("Recording isn't supported in this browser. You can still upload an audio file.", true); return;
    }
    var stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) {
      var nm = e && e.name;
      status(nm === 'NotFoundError' || nm === 'OverconstrainedError' ? "No microphone was found on this device. You can still upload an audio file."
        : nm === 'NotReadableError' ? 'The microphone is busy in another app. Close it there and try again.'
        : 'Microphone access was blocked. Allow it in your browser settings, or upload an audio file instead.', true);
      return;
    }
    stopPlayback(true);
    var AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();
    if (ctx.state === 'suspended') ctx.resume();
    var an = ctx.createAnalyser(); an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    var chunks = [], mr;
    try { mr = new MediaRecorder(stream); } catch (e) { stream.getTracks().forEach(function (t) { t.stop(); }); status("Couldn't start the recorder on this device.", true); return; }
    mr.ondataavailable = function (ev) { if (ev.data && ev.data.size) chunks.push(ev.data); };
    var rec = { stream: stream, ctx: ctx, an: an, mr: mr, t0: performance.now(), data: new Float32Array(1024), cancel: false };
    S.rec = rec;
    mr.onstop = function () {
      cancelAnimationFrame(S.raf);
      stream.getTracks().forEach(function (t) { t.stop(); });
      try { ctx.close(); } catch (_) {}
      S.rec = null; resetRecUI();
      if (rec.cancel) return;
      var blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
      if (rec.secs < 8) { status('That was a bit short. Play for at least 10 seconds so it can find the beat.', true); return; }
      processBlob(blob, 'Recording');
    };
    mr.start(1000);
    var btn = $('cwRecBtn'); btn.innerHTML = '&#9632; Stop'; btn.classList.add('stop'); btn.disabled = false;
    $('cwResult').classList.add('hidden'); $('cwProg').classList.add('hidden');
    status('Listening… play the song near your device');
    (function loop() {
      if (!S.rec) return;
      var secs = (performance.now() - rec.t0) / 1000; rec.secs = secs;
      $('cwTime').textContent = fmtTime(secs);
      an.getFloatTimeDomainData(rec.data);
      var s = 0, d = rec.data, i;
      for (i = 0; i < d.length; i++) s += d[i] * d[i];
      var lvl = Math.min(1, Math.sqrt(s / d.length) * 6);
      var last = meterBars.shift(); last.style.height = Math.max(8, Math.round(lvl * 100)) + '%'; $('cwMeter').appendChild(last); meterBars.push(last);
      if (secs >= MAX_RECORD) { stopRecording(false); return; }
      S.raf = requestAnimationFrame(loop);
    })();
  }
  function stopRecording(cancel) {
    if (!S.rec) return;
    S.rec.cancel = !!cancel;
    if (S.rec.mr.state !== 'inactive') S.rec.mr.stop();
  }
  function resetRecUI() {
    var btn = $('cwRecBtn'); btn.innerHTML = '&#9679; Record'; btn.classList.remove('stop');
    $('cwTime').textContent = '00:00';
    meterBars.forEach(function (b) { b.style.height = '8%'; });
  }

  /* ---------- chords for the current level ---------- */
  function decoded() {
    if (!S.decoded[S.level]) S.decoded[S.level] = CW.decode(S.analysis, S.level);
    return S.decoded[S.level];
  }
  function currentChords() {
    var base = decoded().chords, ov = S.ovr[S.level];
    return base.map(function (c, i) { return ov[i] || c; });
  }
  function shapeShift() { return S.transpose - S.capo; }
  function flatsPref() {
    var k = S.analysis.key, t = (k.tonic + shapeShift() + 120) % 12;
    return CW.prefersFlats(t, k.minor);
  }
  function label(c) { return CW.chordLabel(c, flatsPref(), shapeShift()); }

  /* ---------- rendering ---------- */
  function renderAll() { renderWave(); renderSummary(); renderLevels(); renderChart(); renderControls(); }

  function renderWave() {
    var w = $('cwWave'); w.innerHTML = '';
    S.peaks.forEach(function (p, i) {
      var b = document.createElement('i'); b.style.height = Math.max(6, Math.round(p * 92)) + '%'; b.dataset.i = i; w.appendChild(b);
    });
    var h = document.createElement('span'); h.className = 'head'; h.id = 'cwHead'; w.appendChild(h);
    updatePlayhead(0);
  }
  function updatePlayhead(t) {
    var dur = S.audio && isFinite(S.audio.duration) ? S.audio.duration : S.analysis.duration;
    var f = dur ? Math.min(1, t / dur) : 0;
    $('cwHead').style.left = (f * 100) + '%';
    var bars = $('cwWave').children, n = S.peaks.length;
    for (var i = 0; i < n; i++) bars[i].classList.toggle('p', i / n < f);
  }

  function renderSummary() {
    var a = S.analysis, k = a.key, soundTonic = (k.tonic + S.transpose + 120) % 12;
    var keyName = CW.noteName(soundTonic, CW.prefersFlats(soundTonic, k.minor)) + (k.minor ? ' minor' : ' major');
    var items = [
      [keyName, 'KEY'], [Math.round(a.bpm) + ' BPM', 'TEMPO'], [S.beatsPerBar + '/4', 'TIME'],
      [S.bars.length + ' bars', 'FOUND'], [CW.confidence(a, decoded()) + '%', 'CONFIDENCE']
    ];
    $('cwSummary').innerHTML = items.map(function (it) { return '<div class="cw-stat"><b>' + it[0] + '</b><span>' + it[1] + '</span></div>'; }).join('');
  }

  function renderLevels() {
    document.querySelectorAll('#cwLevels button').forEach(function (b) { b.classList.toggle('on', +b.dataset.l === S.level); });
  }

  function buildBars() {
    var chords = currentChords();
    S.bars = CW.buildChart(S.analysis, chords, S.beatsPerBar, S.offset);
    S.beatToBar = [];
    S.bars.forEach(function (bar, bi) { for (var b = bar.startBeat; b < bar.endBeat; b++) S.beatToBar[b] = bi; });
    return chords;
  }

  function renderChart() {
    var chords = buildBars();
    var el = $('cwChart'); el.innerHTML = '';
    el.style.setProperty('--cols', S.beatsPerBar === 3 ? 3 : 4);
    S.bars.forEach(function (bar, bi) {
      var d = document.createElement('div');
      d.className = 'bar' + (bi === S.selBar ? ' sel' : '');
      d.dataset.i = bi;
      var many = bar.runs.length > 2;
      d.innerHTML = '<span class="n">' + (bar.pickup ? 'pickup' : (bi + 1 - (S.bars[0].pickup ? 1 : 0))) + '</span>' +
        bar.runs.map(function (r) {
          return '<span class="c' + (r.chord.none ? ' lo' : '') + (many ? ' sm' : '') + '">' + label(r.chord) + '</span>';
        }).join('');
      el.appendChild(d);
    });
    renderDiagrams(chords);
    renderSummary();
    renderEditor();
    refreshNow();
  }

  function renderControls() {
    $('cwTranspose').textContent = (S.transpose > 0 ? '+' : '') + S.transpose;
    $('cwCapo').textContent = S.capo;
    document.querySelectorAll('#cwBpb button').forEach(function (b) { b.classList.toggle('active', +b.dataset.n === S.beatsPerBar); });
    var k = S.analysis.key, shift = S.capo;
    var note = '';
    if (S.capo > 0) {
      var t = (k.tonic + S.transpose + 120) % 12;
      note = 'Capo ' + S.capo + ': play these shapes with the capo on fret ' + S.capo + '. The song sounds in ' + CW.noteName(t, CW.prefersFlats(t, k.minor)) + (k.minor ? ' minor.' : ' major.');
    }
    $('cwCapoNote').textContent = note;
  }

  /* ---------- tap-to-correct editor ---------- */
  function renderEditor() {
    var ed = $('cwEditor');
    if (S.selBar < 0 || !S.bars[S.selBar]) { ed.classList.add('hidden'); return; }
    var bar = S.bars[S.selBar];
    var cands = CW.candidates(S.analysis, S.level, bar.startBeat, bar.endBeat, 6);
    var hasOvr = false;
    for (var b = bar.startBeat; b < bar.endBeat; b++) if (S.ovr[S.level][b]) hasOvr = true;
    var num = S.selBar + 1 - (S.bars[0].pickup ? 1 : 0);
    ed.innerHTML = '<p class="field-label">' + (bar.pickup ? 'PICKUP BAR' : 'BAR ' + num) + ' · WHAT SHOULD THIS BE?</p><div class="pill-row" id="cwCands"></div>' +
      '<div class="cw-actions" style="margin-top:0"><button class="play-btn ghost" id="cwPlayFrom">&#9658; Play from here</button>' +
      (hasOvr ? '<button class="play-btn ghost" id="cwUndo">Undo my change</button>' : '') +
      '<button class="play-btn ghost" id="cwCloseEd">Done</button></div>';
    var row = $('cwCands');
    cands.forEach(function (c) {
      var p = document.createElement('button'); p.className = 'pill'; p.textContent = label(c);
      p.addEventListener('click', function () { applyOverride(bar, c); });
      row.appendChild(p);
    });
    var none = document.createElement('button'); none.className = 'pill'; none.textContent = 'No chord';
    none.addEventListener('click', function () { applyOverride(bar, { none: true }); });
    row.appendChild(none);
    $('cwPlayFrom').addEventListener('click', function () { playFromBeat(bar.startBeat); });
    $('cwCloseEd').addEventListener('click', function () { S.selBar = -1; renderChart(); });
    if ($('cwUndo')) $('cwUndo').addEventListener('click', function () {
      for (var b = bar.startBeat; b < bar.endBeat; b++) delete S.ovr[S.level][b];
      renderChart();
    });
    ed.classList.remove('hidden');
  }
  function applyOverride(bar, c) {
    for (var b = bar.startBeat; b < bar.endBeat; b++) S.ovr[S.level][b] = c;
    renderChart();
  }

  /* ---------- chord diagrams ---------- */
  function renderDiagrams(chords) {
    var seen = {}, list = [];
    S.bars.forEach(function (bar) { bar.runs.forEach(function (r) {
      var c = r.chord; if (c.none) return;
      var key = c.root + ':' + c.type;
      if (!seen[key]) { seen[key] = 1; list.push(c); }
    }); });
    var host = $('cwDiagrams'); host.innerHTML = '';
    list.slice(0, 14).forEach(function (c) {
      var d = document.createElement('div'); d.className = 'd';
      var shapeRoot = (c.root + shapeShift() + 120) % 12;
      d.innerHTML = '<span>' + CW.chordLabel({ root: c.root, type: c.type, bass: null }, flatsPref(), shapeShift()) + '</span>';
      d.appendChild(window.ChordShapes.svg(shapeRoot, c.type));
      host.appendChild(d);
    });
    $('cwDiagHead').classList.toggle('hidden', !list.length);
  }

  /* ---------- playback ---------- */
  function beatAt(t) {
    var bt = S.analysis.beatTimes, lo = 0, hi = bt.length - 1;
    if (t < bt[0]) return -1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (bt[mid] <= t) lo = mid; else hi = mid - 1; }
    return lo;
  }
  function playFromBeat(b) {
    if (!S.audio) return;
    S.audio.currentTime = Math.max(0, S.analysis.beatTimes[b] - 0.05);
    startPlayback();
  }
  function startPlayback() {
    if (!S.audio) return;
    S.audio.play().then(function () {
      $('cwPlay').innerHTML = '&#9632; Stop'; $('cwPlay').classList.add('stop');
      cancelAnimationFrame(S.raf); (function loop() {
        if (!S.audio || S.audio.paused) return;
        updatePlayhead(S.audio.currentTime); refreshNow();
        S.raf = requestAnimationFrame(loop);
      })();
    }).catch(function () { status("Couldn't play the audio on this device.", true); });
  }
  function stopPlayback(reset) {
    cancelAnimationFrame(S.raf);
    if (S.audio) { S.audio.pause(); if (reset) S.audio.currentTime = 0; }
    var p = $('cwPlay'); if (p) { p.innerHTML = '&#9658; Play along'; p.classList.remove('stop'); }
    if (S.analysis && $('cwHead')) { updatePlayhead(S.audio ? S.audio.currentTime : 0); refreshNow(); }
  }
  function refreshNow() {
    if (!S.analysis || !S.audio) return;
    var playing = !S.audio.paused, b = playing || S.audio.currentTime > 0 ? beatAt(S.audio.currentTime) : -1;
    var bi = b >= 0 ? S.beatToBar[b] : -1;
    document.querySelectorAll('#cwChart .bar').forEach(function (el) { el.classList.toggle('now', +el.dataset.i === bi); });
    var now = $('cwNow');
    if (b >= 0 && playing) {
      var ch = currentChords();
      var cur = ch[Math.min(b, ch.length - 1)], nxt = null;
      for (var j = b + 1; j < ch.length; j++) if (!CW.sameChord(ch[j], cur)) { nxt = ch[j]; break; }
      now.innerHTML = '<b>' + label(cur) + '</b>' + (nxt ? '<span> then ' + label(nxt) + '</span>' : '');
      var el = document.querySelector('#cwChart .bar.now');
      if (el && el.getBoundingClientRect) {
        var r = el.getBoundingClientRect();
        if (r.top < 60 || r.bottom > window.innerHeight - 40) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    } else now.innerHTML = '';
  }

  /* ---------- export ---------- */
  function chartText() {
    var a = S.analysis, rows = [], per = S.beatsPerBar === 3 ? 4 : 4, cells = S.bars.map(function (bar) {
      return bar.runs.map(function (r) { return label(r.chord); }).join(' ');
    });
    var k = a.key, t = (k.tonic + S.transpose + 120) % 12;
    var head = ['Fret Compass · Chord Whisperer', 'Key: ' + CW.noteName(t, CW.prefersFlats(t, k.minor)) + (k.minor ? ' minor' : ' major') +
      ' · ' + Math.round(a.bpm) + ' BPM · ' + S.beatsPerBar + '/4 · ' + CW.LEVELS[S.level].name];
    if (S.capo) head.push('Capo ' + S.capo + ' (chords shown are the shapes to play)');
    for (var i = 0; i < cells.length; i += per) rows.push('| ' + cells.slice(i, i + per).map(function (c) { return c; }).join(' | ') + ' |');
    return head.join('\n') + '\n\n' + rows.join('\n') + '\n';
  }
  function copyChart() {
    var txt = chartText();
    var done = function () { var b = $('cwCopy'); var o = b.textContent; b.textContent = 'Copied!'; setTimeout(function () { b.textContent = o; }, 1400); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, function () { fallbackCopy(txt, done); });
    else fallbackCopy(txt, done);
  }
  function fallbackCopy(txt, done) {
    var ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (_) {}
    document.body.removeChild(ta);
  }
  function downloadChart() {
    var blob = new Blob([chartText()], { type: 'text/plain' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'chord-chart.txt'; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  /* ---------- wiring ---------- */
  function init() {
    if (!$('tab-whisper')) return;
    buildMeter();
    $('cwRecBtn').addEventListener('click', function () { S.rec ? stopRecording(false) : startRecording(); });
    $('cwFile').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0]; e.target.value = '';
      if (f) processBlob(f, f.name);
    });
    var panel = $('tab-whisper');
    ['dragover', 'dragenter'].forEach(function (n) { panel.addEventListener(n, function (e) { e.preventDefault(); panel.classList.add('drop'); }); });
    ['dragleave', 'drop'].forEach(function (n) { panel.addEventListener(n, function () { panel.classList.remove('drop'); }); });
    panel.addEventListener('drop', function (e) {
      e.preventDefault(); var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f && !S.busy) processBlob(f, f.name);
    });

    document.querySelectorAll('#cwLevels button').forEach(function (b) {
      b.addEventListener('click', function () { S.level = +b.dataset.l; renderLevels(); renderChart(); renderControls(); });
    });
    $('cwChart').addEventListener('click', function (e) {
      var bar = e.target.closest('.bar'); if (!bar) return;
      var i = +bar.dataset.i; S.selBar = S.selBar === i ? -1 : i; renderChart();
    });
    $('cwWave').addEventListener('click', function (e) {
      if (!S.audio) return;
      var r = $('cwWave').getBoundingClientRect(), f = (e.clientX - r.left) / r.width;
      var dur = isFinite(S.audio.duration) ? S.audio.duration : S.analysis.duration;
      S.audio.currentTime = Math.max(0, Math.min(dur, f * dur)); updatePlayhead(S.audio.currentTime); refreshNow();
    });
    $('cwPlay').addEventListener('click', function () { S.audio && !S.audio.paused ? stopPlayback(false) : startPlayback(); });
    function step(id, key, lo, hi, d) { $(id).addEventListener('click', function () { S[key] = Math.max(lo, Math.min(hi, S[key] + d)); renderChart(); renderControls(); }); }
    step('cwTrDn', 'transpose', -11, 11, -1); step('cwTrUp', 'transpose', -11, 11, 1);
    step('cwCapoDn', 'capo', 0, 11, -1); step('cwCapoUp', 'capo', 0, 11, 1);
    document.querySelectorAll('#cwBpb button').forEach(function (b) {
      b.addEventListener('click', function () { S.beatsPerBar = +b.dataset.n; S.offset = Math.min(S.offset, S.beatsPerBar - 1); S.selBar = -1; renderChart(); renderControls(); });
    });
    $('cwShiftL').addEventListener('click', function () { S.offset = (S.offset + S.beatsPerBar - 1) % S.beatsPerBar; S.selBar = -1; renderChart(); });
    $('cwShiftR').addEventListener('click', function () { S.offset = (S.offset + 1) % S.beatsPerBar; S.selBar = -1; renderChart(); });
    $('cwCopy').addEventListener('click', copyChart);
    $('cwDownload').addEventListener('click', downloadChart);
    // leaving the tab stops playback (recording keeps going)
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.addEventListener('click', function () { if (b.dataset.tab !== 'whisper') stopPlayback(false); });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
