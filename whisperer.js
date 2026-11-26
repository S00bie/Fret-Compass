/* Chord Whisperer: on-device chord recognition engine.
 *
 * Pipeline (all local, nothing is uploaded):
 *   mono PCM -> STFT -> harmonic/percussive masking -> tuning estimate -> chromagram + bass chromagram
 *   onset envelope -> tempo -> dynamic-programming beat tracking -> beat-synchronous chroma
 *   key (Krumhansl-Schmuckler) + meter/bar-phase guess
 *   decode(level): template matching + Viterbi smoothing, with a vocabulary per level
 *
 * analyze() is the slow part and runs once. decode()/buildChart() are cheap, so switching
 * Campfire / Jazz Hands / Wizardry is instant.
 */
(function (global) {
  'use strict';

  var SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  function mod12(n) { return ((n % 12) + 12) % 12; }

  /* ---------- chord vocabulary ---------- */
  // iv: [semitone, weight]. lvl: first level that may use it. cost: complexity penalty (cosine units).
  var TYPES = [
    { id: 'maj',   sym: '',      lvl: 1, cost: 0,    iv: [[0, 1], [4, .9], [7, .75]] },
    { id: 'min',   sym: 'm',     lvl: 1, cost: 0,    iv: [[0, 1], [3, .9], [7, .75]] },
    { id: '7',     sym: '7',     lvl: 2, cost: .045, iv: [[0, 1], [4, .9], [7, .7], [10, .75]] },
    { id: 'm7',    sym: 'm7',    lvl: 2, cost: .045, iv: [[0, 1], [3, .9], [7, .7], [10, .75]] },
    { id: 'maj7',  sym: 'maj7',  lvl: 2, cost: .055, iv: [[0, 1], [4, .9], [7, .7], [11, .75]] },
    { id: 'sus2',  sym: 'sus2',  lvl: 2, cost: .06,  iv: [[0, 1], [2, .85], [7, .75]] },
    { id: 'sus4',  sym: 'sus4',  lvl: 2, cost: .06,  iv: [[0, 1], [5, .85], [7, .75]] },
    { id: 'add9',  sym: 'add9',  lvl: 2, cost: .075, iv: [[0, 1], [4, .9], [7, .7], [2, .6]] },
    { id: 'dim',   sym: 'dim',   lvl: 2, cost: .07,  iv: [[0, 1], [3, .9], [6, .8]] },
    { id: '6',     sym: '6',     lvl: 3, cost: .085, iv: [[0, 1], [4, .9], [7, .7], [9, .65]] },
    { id: 'm6',    sym: 'm6',    lvl: 3, cost: .09,  iv: [[0, 1], [3, .9], [7, .7], [9, .65]] },
    { id: '9',     sym: '9',     lvl: 3, cost: .095, iv: [[0, 1], [4, .9], [7, .6], [10, .7], [2, .6]] },
    { id: 'm9',    sym: 'm9',    lvl: 3, cost: .10,  iv: [[0, 1], [3, .9], [7, .6], [10, .7], [2, .6]] },
    { id: 'maj9',  sym: 'maj9',  lvl: 3, cost: .10,  iv: [[0, 1], [4, .9], [7, .6], [11, .7], [2, .6]] },
    { id: '7sus4', sym: '7sus4', lvl: 3, cost: .09,  iv: [[0, 1], [5, .85], [7, .7], [10, .7]] },
    { id: 'm7b5',  sym: 'm7♭5', lvl: 3, cost: .10, iv: [[0, 1], [3, .9], [6, .8], [10, .7]] },
    { id: 'dim7',  sym: 'dim7',  lvl: 3, cost: .13,  iv: [[0, 1], [3, .9], [6, .8], [9, .8]] },
    { id: 'aug',   sym: 'aug',   lvl: 3, cost: .15,  iv: [[0, 1], [4, .9], [8, .85]] },
    { id: '69',    sym: '6/9',   lvl: 3, cost: .105, iv: [[0, 1], [4, .9], [7, .65], [9, .6], [2, .55]] },
    { id: '13',    sym: '13',    lvl: 3, cost: .115, iv: [[0, 1], [4, .9], [10, .75], [9, .6], [7, .4]] },
    { id: '7b9',   sym: '7♭9', lvl: 3, cost: .115, iv: [[0, 1], [4, .9], [7, .6], [10, .75], [1, .6]] },
    { id: '7s9',   sym: '7♯9', lvl: 3, cost: .115, iv: [[0, 1], [4, .9], [7, .6], [10, .75], [3, .6]] }
  ];
  var TYPE_BY_ID = {};
  TYPES.forEach(function (t) {
    TYPE_BY_ID[t.id] = t;
    var v = new Float64Array(12), n = 0;
    t.iv.forEach(function (p) { v[p[0]] = p[1]; });
    for (var i = 0; i < 12; i++) n += v[i] * v[i];
    n = Math.sqrt(n);
    t.tpl = new Float64Array(12);
    for (i = 0; i < 12; i++) t.tpl[i] = v[i] / n;
    t.semis = t.iv.map(function (p) { return p[0]; });
  });

  var LEVELS = {
    1: { id: 1, name: 'Campfire', blurb: 'Plain major and minor chords.' },
    2: { id: 2, name: 'Jazz Hands', blurb: 'Adds 7ths, sus and add9.' },
    3: { id: 3, name: 'Wizardry', blurb: 'Extensions, alterations and slash chords.' }
  };
  function vocab(level) { return TYPES.filter(function (t) { return t.lvl <= level; }); }

  /* ---------- small helpers ---------- */
  function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }

  function makeFFT(n) {
    var levels = Math.round(Math.log(n) / Math.LN2);
    var cosT = new Float64Array(n / 2), sinT = new Float64Array(n / 2), rev = new Uint32Array(n), i, j;
    for (i = 0; i < n / 2; i++) { cosT[i] = Math.cos(2 * Math.PI * i / n); sinT[i] = Math.sin(2 * Math.PI * i / n); }
    for (i = 0; i < n; i++) { var x = i, r = 0; for (j = 0; j < levels; j++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
    return function (re, im) {
      var a, b, t;
      for (a = 0; a < n; a++) {
        b = rev[a];
        if (b > a) { t = re[a]; re[a] = re[b]; re[b] = t; t = im[a]; im[a] = im[b]; im[b] = t; }
      }
      for (var size = 2; size <= n; size <<= 1) {
        var half = size >> 1, step = n / size;
        for (a = 0; a < n; a += size) {
          for (b = a, t = 0; b < a + half; b++, t += step) {
            var l = b + half;
            var tr = re[l] * cosT[t] + im[l] * sinT[t];
            var ti = -re[l] * sinT[t] + im[l] * cosT[t];
            re[l] = re[b] - tr; im[l] = im[b] - ti; re[b] += tr; im[b] += ti;
          }
        }
      }
    };
  }

  function hann(n) { var w = new Float64Array(n); for (var i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); return w; }

  // median of a small array held in `buf` (length m), destructive
  function medianSmall(buf, m) {
    for (var i = 1; i < m; i++) {
      var v = buf[i], j = i - 1;
      while (j >= 0 && buf[j] > v) { buf[j + 1] = buf[j]; j--; }
      buf[j + 1] = v;
    }
    return buf[m >> 1];
  }

  /* ---------- stage 1: chroma ---------- */
  var CH_N = 4096, CH_HOP = 1024, CH_FMAX = 2000;

  async function chromaTrack(x, sr, progress) {
    var N = CH_N, hop = CH_HOP, fft = makeFFT(N), win = hann(N);
    var binHz = sr / N, K = Math.min(N / 2 - 2, Math.ceil(CH_FMAX / binHz));
    var nF = Math.floor((x.length - N) / hop) + 1;
    if (nF < 8) throw new Error('That recording is too short to analyse. Try at least 10 seconds.');
    var re = new Float64Array(N), im = new Float64Array(N), mags = new Array(nF), f, k, i;
    for (f = 0; f < nF; f++) {
      var off = f * hop;
      for (i = 0; i < N; i++) { re[i] = x[off + i] * win[i]; im[i] = 0; }
      fft(re, im);
      var m = new Float32Array(K);
      for (k = 0; k < K; k++) m[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      mags[f] = m;
      if (f % 60 === 59) { progress && progress('Listening to the harmony', 0.05 + 0.25 * f / nF); await tick(); }
    }
    // Harmonic / percussive soft mask (median filtering across time vs across frequency)
    var Hw = 4, buf = new Float32Array(16), out = new Array(nF), t;
    for (t = 0; t < nF; t++) out[t] = new Float32Array(K);
    for (t = 0; t < nF; t++) {
      var cur = mags[t], dst = out[t];
      for (k = 0; k < K; k++) {
        var m1 = 0;
        for (i = Math.max(0, t - Hw); i <= Math.min(nF - 1, t + Hw); i++) buf[m1++] = mags[i][k];
        var H = medianSmall(buf, m1);
        // percussive median over a (<=13)-bin neighbourhood centred on k
        var m2 = 0;
        var lo = Math.max(0, k - 6), hi = Math.min(K - 1, k + 6);
        for (i = lo; i <= hi; i++) buf[m2++] = cur[i];
        var P = medianSmall(buf, m2);
        var h2 = H * H, p2 = P * P;
        dst[k] = cur[k] * (h2 / (h2 + p2 + 1e-12));
      }
      if (t % 60 === 59) { progress && progress('Separating melody from drums', 0.3 + 0.2 * t / nF); await tick(); }
    }
    return { mags: out, nF: nF, K: K, binHz: binHz };
  }

  // Estimate how far the recording sits from A=440 (cents), from spectral peaks.
  function estimateTuning(ct) {
    var hist = new Float64Array(10), mags = ct.mags, binHz = ct.binHz, K = ct.K;
    for (var f = 0; f < ct.nF; f += 2) {
      var m = mags[f], mx = 0, k;
      for (k = 0; k < K; k++) if (m[k] > mx) mx = m[k];
      if (mx <= 0) continue;
      for (k = Math.ceil(110 / binHz) + 1; k < Math.min(K - 1, Math.floor(1500 / binHz)); k++) {
        if (m[k] > m[k - 1] && m[k] >= m[k + 1] && m[k] > 0.1 * mx) {
          var a = m[k - 1], b = m[k], c = m[k + 1], d = a - 2 * b + c;
          var kk = k + (d !== 0 ? 0.5 * (a - c) / d : 0);
          var midi = 69 + 12 * Math.log(kk * binHz / 440) / Math.LN2;
          var dev = midi - Math.round(midi);               // -0.5..0.5 semitone
          var bin = Math.min(9, Math.max(0, Math.floor((dev + 0.5) * 10)));
          hist[bin] += m[k];
        }
      }
    }
    var best = 0;
    for (var i = 1; i < 10; i++) if (hist[i] > hist[best]) best = i;
    return ((best + 0.5) / 10 - 0.5) * 100;               // cents
  }

  function chromaFrames(ct, tuningCents) {
    var mags = ct.mags, K = ct.K, binHz = ct.binHz, nF = ct.nF;
    var ref = 440 * Math.pow(2, tuningCents / 1200);
    var chroma = new Array(nF), bass = new Array(nF), energy = new Float32Array(nF);
    for (var f = 0; f < nF; f++) {
      var m = mags[f], c = new Float32Array(12), b = new Float32Array(12), mx = 0, k;
      for (k = 0; k < K; k++) if (m[k] > mx) mx = m[k];
      var thr = 0.04 * mx, tot = 0, bassPk = [], bassMax = 0;
      for (k = Math.ceil(48 / binHz) + 1; k < K - 1; k++) {
        var v = m[k];
        if (v > thr && v > m[k - 1] && v >= m[k + 1]) {
          var a = m[k - 1], cc = m[k + 1], d = a - 2 * v + cc;
          var kk = k + (d !== 0 ? 0.5 * (a - cc) / d : 0);
          var fr = kk * binHz;
          var midi = 69 + 12 * Math.log(fr / ref) / Math.LN2;
          var r = Math.round(midi), dist = midi - r;
          var g = Math.exp(-(dist * dist) / (2 * 0.28 * 0.28));
          // frequency weighting: favour the 130 - 1100 Hz band where chords live
          var fw = fr < 130 ? Math.max(0, (fr - 60) / 70) : fr > 1100 ? Math.max(0.15, 1 - (fr - 1100) / 1100) : 1;
          var amp = Math.sqrt(v);
          c[mod12(r)] += amp * g * fw;
          if (fr < 230 && g > 0.3) { bassPk.push([mod12(r), amp * g]); if (amp * g > bassMax) bassMax = amp * g; }
          tot += v;
        }
      }
      // bass note = the lowest strong peak (peaks are visited low to high), which is the fundamental
      for (var q = 0; q < bassPk.length; q++) {
        if (bassPk[q][1] >= 0.4 * bassMax) { b[bassPk[q][0]] += bassPk[q][1]; break; }
      }
      var n = 0, nb = 0, i;
      for (i = 0; i < 12; i++) { n += c[i] * c[i]; nb += b[i] * b[i]; }
      n = Math.sqrt(n); nb = Math.sqrt(nb);
      energy[f] = tot;
      if (n > 0) for (i = 0; i < 12; i++) c[i] /= n;
      if (nb > 0) for (i = 0; i < 12; i++) b[i] /= nb;
      chroma[f] = c; bass[f] = b;
    }
    return { chroma: chroma, bass: bass, energy: energy };
  }

  /* ---------- stage 2: onsets, tempo, beats ---------- */
  var ON_N = 1024, ON_HOP = 256;

  async function onsetEnvelope(x, sr, progress) {
    var N = ON_N, hop = ON_HOP, fft = makeFFT(N), win = hann(N);
    var nF = Math.floor((x.length - N) / hop) + 1, re = new Float64Array(N), im = new Float64Array(N);
    var prev = new Float32Array(N / 2), env = new Float32Array(nF), f, i, k;
    var kmax = Math.min(N / 2, Math.floor(5000 / (sr / N)));
    for (f = 0; f < nF; f++) {
      var off = f * hop;
      for (i = 0; i < N; i++) { re[i] = x[off + i] * win[i]; im[i] = 0; }
      fft(re, im);
      var flux = 0;
      for (k = 1; k < kmax; k++) {
        var l = Math.log(1 + 300 * Math.sqrt(re[k] * re[k] + im[k] * im[k]) / 8);
        var d = l - prev[k]; if (d > 0) flux += d;
        prev[k] = l;
      }
      env[f] = f === 0 ? 0 : flux;
      if (f % 400 === 399) { progress && progress('Finding the beat', 0.5 + 0.12 * f / nF); await tick(); }
    }
    // subtract local mean (~0.5 s), clip, normalise by std
    var fps = sr / hop, w = Math.max(3, Math.round(fps * 0.25)), out = new Float32Array(nF);
    var cs = new Float64Array(nF + 1);
    for (i = 0; i < nF; i++) cs[i + 1] = cs[i] + env[i];
    var s2 = 0, s1 = 0;
    for (i = 0; i < nF; i++) {
      var a = Math.max(0, i - w), b = Math.min(nF, i + w + 1);
      var v = env[i] - (cs[b] - cs[a]) / (b - a);
      out[i] = v > 0 ? v : 0; s1 += out[i]; s2 += out[i] * out[i];
    }
    var mean = s1 / nF, sd = Math.sqrt(Math.max(1e-12, s2 / nF - mean * mean));
    for (i = 0; i < nF; i++) out[i] /= sd;
    return { env: out, fps: fps };
  }

  function estimateTempo(on) {
    var env = on.env, n = env.length, fps = on.fps;
    var lagMin = Math.floor(fps * 60 / 200), lagMax = Math.ceil(fps * 60 / 55);
    var ac = new Float64Array(lagMax * 4 + 2), lag, i;
    for (lag = lagMin; lag <= Math.min(lagMax * 4, n - 1); lag++) {
      var s = 0;
      for (i = lag; i < n; i++) s += env[i] * env[i - lag];
      ac[lag] = s / (n - lag);
    }
    var best = -1, bestLag = lagMin;
    for (lag = lagMin; lag <= lagMax; lag++) {
      var bpm = 60 * fps / lag;
      var prior = Math.exp(-0.5 * Math.pow(Math.log(bpm / 105) / Math.LN2 / 0.95, 2));
      var sc = (ac[lag] + 0.5 * ac[lag * 2] + 0.25 * ac[lag * 4]) * prior;
      if (sc > best) { best = sc; bestLag = lag; }
    }
    // parabolic refine
    var a = ac[bestLag - 1], b = ac[bestLag], c = ac[bestLag + 1], d = a - 2 * b + c;
    var ref = bestLag + (d !== 0 ? 0.5 * (a - c) / d : 0);
    if (!isFinite(ref) || Math.abs(ref - bestLag) > 1) ref = bestLag;
    return ref;                                              // period in onset frames
  }

  // Ellis (2007) dynamic-programming beat tracker
  function trackBeats(on, period) {
    var env = on.env, n = env.length, tight = 100;
    var cum = new Float64Array(n), back = new Int32Array(n).fill(-1), t, tau;
    var lo = Math.max(1, Math.round(period / 2)), hi = Math.round(period * 2);
    var pen = new Float64Array(hi + 1);
    for (tau = lo; tau <= hi; tau++) { var l = Math.log(tau / period); pen[tau] = tight * l * l; }
    for (t = 0; t < n; t++) {
      var bestV = 0, bestB = -1;
      for (tau = lo; tau <= hi && tau <= t; tau++) {
        var v = cum[t - tau] - pen[tau];
        if (v > bestV) { bestV = v; bestB = t - tau; }
      }
      cum[t] = env[t] + bestV; back[t] = bestB;
    }
    var end = 0, bv = -Infinity, tail = Math.max(0, n - Math.round(period * 2));
    for (t = tail; t < n; t++) if (cum[t] > bv) { bv = cum[t]; end = t; }
    var beats = [];
    for (t = end; t >= 0; t = back[t]) { beats.push(t); if (back[t] < 0) break; }
    beats.reverse();
    return beats;
  }

  /* ---------- stage 3: beat-synchronous chroma, key, meter ---------- */
  var KS_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  var KS_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function corr(a, b) {
    var ma = 0, mb = 0, i;
    for (i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
    ma /= 12; mb /= 12;
    var s = 0, sa = 0, sb = 0;
    for (i = 0; i < 12; i++) { var x = a[i] - ma, y = b[i] - mb; s += x * y; sa += x * x; sb += y * y; }
    return s / Math.sqrt(sa * sb + 1e-12);
  }
  var FLAT_MAJOR = { 5: 1, 10: 1, 3: 1, 8: 1, 1: 1, 6: 1 };    // F Bb Eb Ab Db Gb major use flats
  var FLAT_MINOR = { 2: 1, 7: 1, 0: 1, 5: 1, 10: 1, 3: 1 };    // Dm Gm Cm Fm Bbm Ebm
  function prefersFlats(tonic, minor) { return minor ? !!FLAT_MINOR[tonic] : !!FLAT_MAJOR[tonic]; }
  function estimateKey(beatChroma) {
    var avg = new Float64Array(12), i, b, k;
    beatChroma.forEach(function (c) { for (i = 0; i < 12; i++) avg[i] += c[i]; });
    var best = { score: -2 }, scores = [];
    for (k = 0; k < 12; k++) {
      var rm = [], rn = [];
      for (i = 0; i < 12; i++) { rm.push(KS_MAJ[mod12(i - k)]); rn.push(KS_MIN[mod12(i - k)]); }
      var sM = corr(avg, rm), sN = corr(avg, rn);
      scores.push({ tonic: k, minor: false, score: sM }, { tonic: k, minor: true, score: sN });
    }
    scores.sort(function (a, b) { return b.score - a.score; });
    best = scores[0];
    var flats = prefersFlats(best.tonic, best.minor);
    return { tonic: best.tonic, minor: best.minor, score: best.score, flats: flats,
             name: (flats ? FLAT : SHARP)[best.tonic] + (best.minor ? ' minor' : ' major') };
  }

  function guessMeter(beatChroma) {
    var n = beatChroma.length, nov = new Float64Array(n), i;
    for (i = 1; i < n; i++) {
      var a = beatChroma[i], b = beatChroma[i - 1], d = 0;
      for (var k = 0; k < 12; k++) d += a[k] * b[k];
      nov[i] = 1 - d;
    }
    var mean = 0; for (i = 1; i < n; i++) mean += nov[i]; mean /= Math.max(1, n - 1);
    function bestPhase(m) {
      var bp = 0, bs = -1, sc = new Array(m).fill(0), cnt = new Array(m).fill(0);
      for (i = 1; i < n; i++) { sc[i % m] += nov[i]; cnt[i % m]++; }
      for (var p = 0; p < m; p++) { var v = sc[p] / Math.max(1, cnt[p]); if (v > bs) { bs = v; bp = p; } }
      return { phase: bp, ratio: bs / (mean + 1e-9) };
    }
    var m4 = bestPhase(4), m3 = bestPhase(3);
    var use3 = m3.ratio > m4.ratio * 1.3;
    var pick = use3 ? m3 : m4;
    return { beatsPerBar: use3 ? 3 : 4, offset: pick.phase };
  }

  /* ---------- public: analyze ---------- */
  // x: Float32Array mono. sr: sample rate (expect ~11025).
  async function analyze(x, sr, progress) {
    var dur = x.length / sr, i;
    // normalise level
    var ss = 0; for (i = 0; i < x.length; i += 7) ss += x[i] * x[i];
    var rms = Math.sqrt(ss / Math.ceil(x.length / 7)) || 1e-6, g = 0.1 / rms, y = new Float32Array(x.length);
    for (i = 0; i < x.length; i++) y[i] = x[i] * g;
    progress && progress('Warming up', 0.02);

    var ct = await chromaTrack(y, sr, progress);
    var tuning = estimateTuning(ct);
    var cf = chromaFrames(ct, tuning);
    ct = null;
    var on = await onsetEnvelope(y, sr, progress);
    progress && progress('Locking onto the tempo', 0.66);
    var period = estimateTempo(on);
    var bpm = 60 * on.fps / period;
    var beatFrames = trackBeats(on, period);
    if (beatFrames.length < 8) throw new Error('Could not find a steady beat. Try a clearer or longer recording.');
    var offS = (ON_N / 2) / sr;
    var beatTimes = beatFrames.map(function (t) { return t * ON_HOP / sr + offS; });
    var medPeriodS = 60 / bpm;
    // The tracker can miss beats at the very start (no previous onset to latch onto): extend the grid back to t = 0.
    while (beatTimes[0] - medPeriodS >= -0.2 * medPeriodS) beatTimes.unshift(beatTimes[0] - medPeriodS);

    // beat-synchronous chroma
    var chromaT = function (f) { return (f * CH_HOP + CH_N / 2) / sr; };
    var nF = cf.chroma.length, nB = beatTimes.length - 1;
    var bc = [], bb = [], be = [], bt = [];
    var fi = 0;
    for (var b = 0; b < nB; b++) {
      var t0 = beatTimes[b], t1 = beatTimes[b + 1], P = t1 - t0;
      var from = t0 + 0.2 * P, to = t1 - 0.02 * P;
      var c = new Float32Array(12), bs = new Float32Array(12), cnt = 0, en = 0, k;
      for (var f = Math.max(0, Math.floor((from * sr - CH_N / 2) / CH_HOP)); f < nF; f++) {
        var tc = chromaT(f);
        if (tc < from) continue;
        if (tc > to) break;
        for (k = 0; k < 12; k++) { c[k] += cf.chroma[f][k]; bs[k] += cf.bass[f][k]; }
        en += cf.energy[f]; cnt++;
      }
      if (!cnt) {
        var fm = Math.min(nF - 1, Math.max(0, Math.round(((t0 + 0.5 * P) * sr - CH_N / 2) / CH_HOP)));
        for (k = 0; k < 12; k++) { c[k] = cf.chroma[fm][k]; bs[k] = cf.bass[fm][k]; }
        en = cf.energy[fm]; cnt = 1;
      }
      var n = 0, nbn = 0;
      for (k = 0; k < 12; k++) { n += c[k] * c[k]; nbn += bs[k] * bs[k]; }
      n = Math.sqrt(n) || 1; nbn = Math.sqrt(nbn) || 1;
      for (k = 0; k < 12; k++) { c[k] /= n; bs[k] /= nbn; }
      var bmax = 0; for (k = 0; k < 12; k++) if (bs[k] > bmax) bmax = bs[k];
      if (bmax > 0) for (k = 0; k < 12; k++) bs[k] /= bmax;
      bc.push(c); bb.push(bs); be.push(en / cnt); bt.push(t0);
    }
    var med = be.slice().sort(function (a, b) { return a - b; })[be.length >> 1] || 1;
    var key = estimateKey(bc);
    var meter = guessMeter(bc);
    progress && progress('Done listening', 0.7);
    return {
      duration: dur, bpm: bpm, tuningCents: tuning,
      beatTimes: bt, endTime: beatTimes[beatTimes.length - 1],
      chroma: bc, bass: bb, energy: be, silenceThr: 0.12 * med,
      key: key, meter: meter, beatPeriod: medPeriodS
    };
  }

  /* ---------- decode a level ---------- */
  var W = 10;            // emission scale
  var CHANGE_PEN = 2.6;  // cost of switching chords between beats
  var DIATONIC_BONUS = 0.05;
  var BASS_ROOT = 0.20;     // reward when the chord's root is the bass note
  var BASS_FOREIGN = 0.08;  // penalty when the bass is a note outside the chord

  function diatonicSet(key) {
    var steps = key.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11], set = {};
    var tri = key.minor ? ['min', 'dim', 'maj', 'min', 'min', 'maj', 'maj'] : ['maj', 'min', 'min', 'maj', 'maj', 'min', 'dim'];
    var sev = key.minor ? ['m7', 'm7b5', 'maj7', 'm7', 'm7', 'maj7', '7'] : ['maj7', 'm7', 'm7', 'maj7', '7', 'm7', 'm7b5'];
    steps.forEach(function (s, i) { set[mod12(key.tonic + s) + ':' + tri[i]] = 1; set[mod12(key.tonic + s) + ':' + sev[i]] = 1; });
    if (key.minor) { set[mod12(key.tonic + 7) + ':maj'] = 1; set[mod12(key.tonic + 7) + ':7'] = 1; }
    if (!key.minor) { set[mod12(key.tonic + 7) + ':sus4'] = 1; }
    return set;
  }

  // extended chords inherit the in-key bonus of the simpler chord they decorate
  var PARENT = { maj9: 'maj7', m9: 'm7', '9': '7', '13': '7', '7b9': '7', '7s9': '7', '7sus4': '7', '6': 'maj', 'm6': 'min', '69': 'maj', add9: 'maj' };

  function emissions(analysis, level) {
    var voc = vocab(level), n = analysis.chroma.length, S = voc.length * 12 + 1;
    var dia = diatonicSet(analysis.key), E = new Array(n), states = [];
    voc.forEach(function (t) { for (var r = 0; r < 12; r++) states.push({ root: r, type: t.id }); });
    states.push(null);                                                  // "no chord"
    for (var b = 0; b < n; b++) {
      var c = analysis.chroma[b], bs = analysis.bass[b], e = new Float64Array(S), s = 0;
      var silent = analysis.energy[b] < analysis.silenceThr;
      voc.forEach(function (t) {
        for (var r = 0; r < 12; r++) {
          var d = 0;
          for (var k = 0; k < 12; k++) d += c[k] * t.tpl[mod12(k - r)];
          var nonTone = 0;
          for (var q = 0; q < 12; q++) if (t.semis.indexOf(mod12(q - r)) < 0 && bs[q] > nonTone) nonTone = bs[q];
          var v = d + BASS_ROOT * bs[r] - BASS_FOREIGN * nonTone - t.cost + ((dia[r + ':' + t.id] || (PARENT[t.id] && dia[r + ':' + PARENT[t.id]])) ? DIATONIC_BONUS : 0);
          e[s++] = W * v;
        }
      });
      e[S - 1] = silent ? W * 0.9 : W * 0.30;                           // "N" competes only when quiet
      E[b] = e;
    }
    return { E: E, states: states };
  }

  function viterbi(E, S) {
    var n = E.length, prev = new Float64Array(S), cur = new Float64Array(S), bp = new Array(n), t, s;
    for (s = 0; s < S; s++) prev[s] = E[0][s];
    bp[0] = new Int16Array(S);
    for (t = 1; t < n; t++) {
      var m = -Infinity, mi = 0;
      for (s = 0; s < S; s++) if (prev[s] > m) { m = prev[s]; mi = s; }
      var row = new Int16Array(S);
      for (s = 0; s < S; s++) {
        var stay = prev[s], sw = m - CHANGE_PEN;
        if (stay >= sw) { cur[s] = stay + E[t][s]; row[s] = s; } else { cur[s] = sw + E[t][s]; row[s] = mi; }
      }
      bp[t] = row;
      var tmp = prev; prev = cur; cur = tmp;
    }
    var best = 0; for (s = 1; s < S; s++) if (prev[s] > prev[best]) best = s;
    var path = new Array(n);
    for (t = n - 1; t >= 0; t--) { path[t] = best; best = bp[t][best]; }
    return path;
  }

  // Returns one chord object per beat: { root, type, bass|null, fit } or { none:true }
  function decode(analysis, level) {
    var em = emissions(analysis, level), S = em.states.length, path = viterbi(em.E, S);
    var chords = [], totalFit = 0, fitN = 0, i;
    for (i = 0; i < path.length; i++) {
      var st = em.states[path[i]];
      if (!st) { chords.push({ none: true }); continue; }
      var t = TYPE_BY_ID[st.type], c = analysis.chroma[i], d = 0;
      for (var k = 0; k < 12; k++) d += c[k] * t.tpl[mod12(k - st.root)];
      chords.push({ root: st.root, type: st.type, bass: null, fit: d });
      totalFit += d; fitN++;
    }
    if (level >= 3) addSlashBasses(analysis, chords);
    return { chords: chords, avgFit: fitN ? totalFit / fitN : 0 };
  }

  function addSlashBasses(analysis, chords) {
    var i = 0, n = chords.length;
    while (i < n) {
      var c = chords[i], j = i;
      if (c.none) { i++; continue; }
      while (j + 1 < n && !chords[j + 1].none && chords[j + 1].root === c.root && chords[j + 1].type === c.type) j++;
      if (j - i + 1 >= 2) {
        var acc = new Float64Array(12);
        for (var b = i; b <= j; b++) for (var k = 0; k < 12; k++) acc[k] += analysis.bass[b][k];
        var top = 0; for (k = 1; k < 12; k++) if (acc[k] > acc[top]) top = k;
        var len = j - i + 1;
        if (top !== c.root && acc[top] / len > 0.8 && acc[top] > acc[c.root] * 1.35) {
          for (b = i; b <= j; b++) chords[b].bass = top;
        }
      }
      i = j + 1;
    }
  }

  /* ---------- naming ---------- */
  function noteName(pc, flats) { return (flats ? FLAT : SHARP)[mod12(pc)]; }
  function chordLabel(c, flats, transpose) {
    if (!c || c.none) return '–';
    var tr = transpose || 0;
    var s = noteName(c.root + tr, flats) + TYPE_BY_ID[c.type].sym;
    if (c.bass != null) s += '/' + noteName(c.bass + tr, flats);
    return s;
  }
  function sameChord(a, b) {
    if (!a || !b) return false;
    if (a.none || b.none) return !!a.none === !!b.none;
    return a.root === b.root && a.type === b.type && a.bass === b.bass;
  }

  /* ---------- chart layout ---------- */
  // beatsPerBar and offset (index of the first downbeat) may be overridden by the user.
  function buildChart(analysis, chords, beatsPerBar, offset) {
    var m = beatsPerBar, n = chords.length, bars = [], start = offset > 0 ? offset - m : 0;
    // `start` may be negative: first bar is a pick-up bar with fewer beats.
    for (var s = start; s < n; s += m) {
      var from = Math.max(0, s), to = Math.min(n, s + m);
      if (to <= from) continue;
      var runs = [];
      for (var b = from; b < to; b++) {
        var last = runs[runs.length - 1];
        if (last && sameChord(last.chord, chords[b])) last.beats++;
        else runs.push({ chord: chords[b], beats: 1, beat: b });
      }
      bars.push({ startBeat: from, endBeat: to, runs: runs, pickup: s < 0 });
    }
    return bars;
  }

  // Alternative chords for a span of beats (for tap-to-correct).
  function candidates(analysis, level, beatFrom, beatTo, limit) {
    var em = emissions(analysis, level), S = em.states.length, acc = new Float64Array(S), b, s;
    for (b = beatFrom; b < beatTo; b++) for (s = 0; s < S; s++) acc[s] += em.E[b][s];
    var idx = []; for (s = 0; s < S - 1; s++) idx.push(s);
    idx.sort(function (a, c) { return acc[c] - acc[a]; });
    var out = idx.slice(0, limit || 6).map(function (i) { return { root: em.states[i].root, type: em.states[i].type, bass: null }; });
    // add the key's diatonic triads so the user can always pick the "obvious" chord
    var k = analysis.key, steps = k.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
    var tri = k.minor ? ['min', 'dim', 'maj', 'min', 'min', 'maj', 'maj'] : ['maj', 'min', 'min', 'maj', 'maj', 'min', 'dim'];
    steps.forEach(function (st, i) {
      var cand = { root: mod12(k.tonic + st), type: tri[i], bass: null };
      if (!out.some(function (o) { return sameChord(o, cand); })) out.push(cand);
    });
    return out;
  }

  // Overall 0-100 "how sure am I" estimate from template fit and key agreement.
  function confidence(analysis, decoded) {
    var fit = Math.max(0, Math.min(1, (decoded.avgFit - 0.55) / 0.35));
    var keyC = Math.max(0, Math.min(1, (analysis.key.score - 0.3) / 0.5));
    return Math.round(100 * (0.65 * fit + 0.35 * keyC));
  }

  var api = {
    analyze: analyze, decode: decode, buildChart: buildChart, candidates: candidates, confidence: confidence,
    chordLabel: chordLabel, noteName: noteName, prefersFlats: prefersFlats, sameChord: sameChord,
    LEVELS: LEVELS, TYPES: TYPES, TYPE_BY_ID: TYPE_BY_ID, TARGET_SR: 11025
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ChordWhisperer = api;
})(typeof window !== 'undefined' ? window : globalThis);
