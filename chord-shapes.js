/* Compact guitar chord diagrams: open shapes, movable E/A-form barres, and a generic fallback. */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var OPEN_PC = [4, 9, 2, 7, 11, 4];                       // E A D G B e
  function mod12(n) { return ((n % 12) + 12) % 12; }
  var X = -1;

  // frets for strings low E -> high e; keyed "rootPC:type"
  var OPEN = {
    '0:maj': [X,3,2,0,1,0], '2:maj': [X,X,0,2,3,2], '4:maj': [0,2,2,1,0,0], '7:maj': [3,2,0,0,0,3], '9:maj': [X,0,2,2,2,0],
    '9:min': [X,0,2,2,1,0], '2:min': [X,X,0,2,3,1], '4:min': [0,2,2,0,0,0],
    '4:7': [0,2,0,1,0,0], '9:7': [X,0,2,0,2,0], '2:7': [X,X,0,2,1,2], '7:7': [3,2,0,0,0,1], '0:7': [X,3,2,3,1,X], '11:7': [X,2,1,2,0,2],
    '9:m7': [X,0,2,0,1,0], '4:m7': [0,2,0,0,0,0], '2:m7': [X,X,0,2,1,1],
    '0:maj7': [X,3,2,0,0,0], '2:maj7': [X,X,0,2,2,2], '7:maj7': [3,2,0,0,0,2], '9:maj7': [X,0,2,1,2,0], '5:maj7': [X,X,3,2,1,0], '4:maj7': [0,2,1,1,0,0],
    '9:sus2': [X,0,2,2,0,0], '9:sus4': [X,0,2,2,3,0], '2:sus2': [X,X,0,2,3,0], '2:sus4': [X,X,0,2,3,3], '4:sus4': [0,2,2,2,0,0],
    '0:add9': [X,3,2,0,3,0], '7:add9': [3,0,0,2,0,3]
  };
  // movable forms: root on low E (E-form) or on A (A-form); offsets relative to the root fret
  var EFORM = { maj: [0,2,2,1,0,0], min: [0,2,2,0,0,0], '7': [0,2,0,1,0,0], m7: [0,2,0,0,0,0], maj7: [0,2,1,1,0,0], sus4: [0,2,2,2,0,0], '6': [0,2,2,1,2,0], m6: [0,2,2,0,2,0], '9': [0,2,0,1,0,2], '7sus4': [0,2,0,2,0,0], aug: [0,3,2,1,1,0] };
  var AFORM = { maj: [X,0,2,2,2,0], min: [X,0,2,2,1,0], '7': [X,0,2,0,2,0], m7: [X,0,2,0,1,0], maj7: [X,0,2,1,2,0], sus2: [X,0,2,2,0,0], sus4: [X,0,2,2,3,0],
    dim: [X,0,1,2,1,X], m7b5: [X,0,1,0,1,X], dim7: [X,0,1,-2,1,X], '6': [X,0,2,2,2,2], m6: [X,0,2,2,1,2], add9: [X,0,2,4,2,0], '69': [X,0,-1,-1,0,0], aug: [X,0,3,2,2,1] };

  function placeMovable(form, stringIdx, root) {
    var rootFret = mod12(root - OPEN_PC[stringIdx]); if (rootFret === 0) rootFret = 12;   // use the 12th-fret form instead of the open string
    var out = form.map(function (o) { return o === X ? X : o + rootFret; });
    return out.some(function (f) { return f !== X && f < 0; }) ? null : out;
  }
  function inReach(frets) {
    var u = frets.filter(function (f) { return f > 0; });
    return !u.length || (Math.max.apply(null, u) - Math.min.apply(null, u) <= 4);
  }
  function fallback(root, formula) {          // generic shape using the app's own chord builder
    if (typeof buildShape !== 'function') return null;
    var q = { formula: formula, symbols: formula.map(String) }, best = null;
    for (var s = 0; s < 3; s++) {
      var r = buildShape(root, q, s, 0);
      var frets = r.shape.map(function (x) { return x.mute ? X : x.fret; });
      if (inReach(frets) && (!best || Math.max.apply(null, frets) < Math.max.apply(null, best))) best = frets;
    }
    return best;
  }

  function shapeFor(root, typeId) {
    var f = OPEN[root + ':' + typeId]; if (f) return f;
    var tp = (window.ChordWhisperer || {}).TYPE_BY_ID; var formula = tp && tp[typeId] ? tp[typeId].semis : [0, 4, 7];
    var cands = [];
    if (EFORM[typeId]) { var e = placeMovable(EFORM[typeId], 0, root); if (e) cands.push(e); }
    if (AFORM[typeId]) { var a = placeMovable(AFORM[typeId], 1, root); if (a) cands.push(a); }
    cands = cands.filter(inReach);
    if (cands.length) {
      cands.sort(function (p, q) { return Math.min.apply(null, p.filter(function (v) { return v > 0; }).concat([99])) - Math.min.apply(null, q.filter(function (v) { return v > 0; }).concat([99])); });
      return cands[0];
    }
    return fallback(root, formula) || [X, X, X, X, X, X];
  }

  function el(n, attrs) { var e = document.createElementNS(NS, n); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; }
  function svg(root, typeId) {
    var frets = shapeFor(root, typeId), used = frets.filter(function (f) { return f > 0; });
    var minF = used.length ? Math.min.apply(null, used) : 1, maxF = used.length ? Math.max.apply(null, used) : 1;
    var start = maxF <= 4 ? 1 : minF, rows = 4, W = 62, H = 74, left = 12, top = 16, sg = 7.6, fg = 11.5;
    var s = el('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, 'aria-hidden': 'true' });
    var i;
    for (i = 0; i < 6; i++) s.appendChild(el('line', { x1: left + i * sg, x2: left + i * sg, y1: top, y2: top + rows * fg, stroke: '#A9B6A0', 'stroke-width': 1 }));
    for (i = 0; i <= rows; i++) s.appendChild(el('line', { x1: left, x2: left + 5 * sg, y1: top + i * fg, y2: top + i * fg, stroke: i === 0 && start === 1 ? '#16241F' : '#C9D2C2', 'stroke-width': i === 0 && start === 1 ? 3 : 1 }));
    if (start > 1) { var t = el('text', { x: left + 5 * sg + 4, y: top + fg * 0.8, 'font-size': 8, fill: '#E85A3B', 'font-family': 'IBM Plex Mono' }); t.textContent = start; s.appendChild(t); }
    // barre: 3+ strings share the lowest fretted note, with nothing open in between
    var idx = frets.map(function (f, k) { return f === minF && minF > 0 ? k : -1; }).filter(function (k) { return k >= 0; });
    if (idx.length >= 3 && !frets.slice(idx[0], idx[idx.length - 1] + 1).some(function (f) { return f === 0; })) {
      var y = top + (minF - start + 0.5) * fg;
      s.appendChild(el('line', { x1: left + idx[0] * sg, x2: left + idx[idx.length - 1] * sg, y1: y, y2: y, stroke: '#E85A3B', 'stroke-width': 5.5, 'stroke-linecap': 'round' }));
    }
    frets.forEach(function (f, k) {
      var x = left + k * sg;
      if (f === X) { var m = el('text', { x: x, y: top - 4, 'text-anchor': 'middle', 'font-size': 9, fill: '#8FA08F', 'font-family': 'IBM Plex Mono' }); m.textContent = '×'; s.appendChild(m); }
      else if (f === 0) s.appendChild(el('circle', { cx: x, cy: top - 6, r: 2.6, fill: 'none', stroke: '#16241F', 'stroke-width': 1 }));
      else s.appendChild(el('circle', { cx: x, cy: top + (f - start + 0.5) * fg, r: 3.1, fill: '#E85A3B' }));
    });
    return s;
  }
  window.ChordShapes = { svg: svg, shapeFor: shapeFor };
})();
