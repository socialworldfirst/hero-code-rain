/* CodeFall, "Quiet ledger", colour version 11 "Dusk, finance figures": the hero's code field as a faint printed ledger instead of rain.
 * Short entries of figures sit in airy columns and drift straight down, slowly, in the page's own two inks:
 * diluted violet for the body, crimson for a growing share of entries toward the columns where the robot stands,
 * and for the one event, a soft light that now and then runs down a single column. The light turns the entries it
 * passes crimson and, for a moment, shows the faint figures that sit in the gaps between them. The pointer holds
 * the columns under it still and inks them in, gaps included, like hovering a column in a table; a click sends
 * one light down that column.
 *
 * The ink is fullest in a wide pool around the robot and thins toward the corners. The robot picture hides the
 * middle of that pool behind its own white disc, so the pool stays level well past the disc's edge: what shows
 * above, below and beside the robot is at full ink. There is no wash and no tint, so the disc leaves no ring.
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone. The only moving values are
 * the per-column offset `off[c]` (added to y only, speed clamped to >= 0, never up) and a light's head, which only
 * ever gains y. Offsets are snapped to whole device pixels, so the small type stays sharp while it drifts.
 *
 *   const fall = CodeFall.mount(canvas);          // the defaults are the design
 *   fall.set({theme: 'dark'}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:,.%-₩₹USNYRGPJHKW';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 1.6;
  const MAX_PULSES = 16;

  // Units: speeds in cells per second, sizes in CSS px, times in seconds, inks as alpha 0..1.
  const DESIGN = {
    theme: 'light',
    fontSize: 12, weight: 500,
    gapX: 1.1,            // extra column gap, in font sizes: wide, so columns read as columns
    lineHeight: 1.3,      // tight, so an entry reads as one figure
    base: 0.34,           // ink of the strongest resting glyph (most sit near half of it)
    entry: [2, 7],        // glyphs in one entry
    gap: [2, 5],          // empty cells between entries in the busiest columns
    lead: 0.4,            // part of all entries that open with a currency sign or a mark
    density: 1,           // 1 = as designed; lower leaves longer gaps
    quiet: 0.2,           // part of all columns that are left nearly empty
    speed: [0.5, 1.5],    // each column's own fall speed; fuller columns fall a little faster
    response: 4,          // how fast a column's speed follows its target, per second
    warm: [0.04, 0.6],    // share of crimson entries: far from the robot, and in the robot's own columns
    focus: null,          // [x, y] 0..1 where the robot stands; null = worked out from the hero layout
    wide: {pool: [0.44, 0.72], warmSpan: 0.3, from: 0.5},   // pool: radii of the ink around the robot, in hero sizes
    plateau: [0.6, 1.12], // the pool is level out to the first value and gone at the second, in pool radii.
                          // The robot's white disc covers about the first 0.45 to 0.5, so the level part reaches past it
    narrow: {pool: [0.95, 0.5], warmSpan: 0.6, from: 0},    // 1024px and below: one column, robot under the slogan
    edge: 0.2,            // ink left in the far corners, as a part of the ink next to the robot
    restRate: 0.004,      // part of all cells whose figure changes per second
    pulseEvery: [2, 3.8],     // seconds between two lights
    pulseSpeed: [7, 11],  // a light's speed down its column
    pulseSpan: [22, 44],  // how far it runs, in cells
    pulseAlpha: 0.62,     // crimson at its head, on an entry
    gapLit: 0.4,          // the same light on the faint figures in the gaps, as a part of that
    tail: 6,              // cells of afterglow behind the head
    settle: 0.5,          // chance that a figure changes as the light passes it
    catchRadius: 80,      // columns this close to the pointer are held still
    dragMax: 6,           // a downward pointer move pulls them along, at most this fast
    follow: 0.12,         // the pointer's band eases to the pointer, per frame at 60fps
    lens: [72, 0.34],     // the band: half width in px, half height as a part of the hero's height
    lensInk: 0.55,        // ink of the strongest glyph inside the band
    lensGap: 0.18,        // ink of the figures in the gaps inside the band, as a part of lensInk
    click: true,
    tempo: 1,             // overall speed of the lights and the changing figures
    intro: true,
    still: false,         // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,         // how long a tap on a touch screen holds the band
    dpr: 0                // 0 = min(devicePixelRatio, 2)
  };

  // Older callers pass a preset name. Every name gives this one design.
  const PRESETS = {ledger: {}, blend: {}, stream: {}, glitch: {}};

  // Enterprise palette only: violet #32006E, crimson #BC0050, pale pink #FCE4EC, white.
  const THEMES = {
    // on white or #FFF0F5
    light: {ink: '#32006E', warm: '#BC0050', pulse: '#BC0050', gain: 1},
    // on #13002D
    dark: {ink: '#FFFFFF', warm: '#FCE4EC', pulse: '#FFFFFF', gain: 0.8}
  };

  // Colour version 11 of 05, "Dusk, finance figures"
  Object.assign(DESIGN, {"warm": [0.02, 0.3], "gap": [3, 7]});
  THEMES.light = {"ink": "#32006E", "inkEnd": "#BC0050", "warm": "#BC0050", "pulse": "#BC0050", "gain": 0.9, "grad": ["down", 0.12, 0.92]};

  const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAtlas;   // the glyphs
uniform sampler2D uState;   // per cell: r glyph, g ink level (0 = a gap: its figure shows only under the light or the pointer), b 1 = a crimson entry
uniform sampler2D uCols;    // per column: r fall offset in cells, g where its light started, b the light's head, a its strength
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uInk;          // the body ink
uniform vec3 uWarm;         // the ink of the warm entries
uniform vec3 uLight;        // the travelling light
uniform vec3 uInkEnd;       // the body ink at the far end of the gradient
uniform vec3 uWarmEnd;      // the warm ink at the far end of the gradient
uniform vec3 uGrad;         // x: 0 = top to bottom, 1 = left to right; y, z: where it starts and ends, 0..1
uniform float uBase;
uniform float uTime;
uniform vec2 uFocus;        // where the robot stands
uniform vec2 uFocusR;       // radii of the pool of ink around it
uniform vec2 uPool;         // the pool is level out to x and gone at y, in those radii
uniform float uEdge;
uniform vec2 uPointer;
uniform vec2 uLens;         // radii of the pointer's band
uniform float uLensInk;
uniform float uLensGap;
uniform float uPresence;
uniform float uTail;
uniform float uPulse;
uniform float uGapLit;
out vec4 outColor;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

void main() {
  // device px from the top left
  vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  // x picks the column and nothing else: there is no sideways offset anywhere
  int col = int(floor(frag.x / uCell.x));
  vec4 color = vec4(0.0);
  if (col < uGrid.x) {
    vec4 column = texelFetch(uCols, ivec2(col, 0), 0);
    // the column's glyphs, slid DOWN by its offset (rows wrap around)
    float y = frag.y / uCell.y - column.r;
    float row = floor(y);
    int stateRow = min(int(mod(row, float(uGrid.y))), uGrid.y - 1);
    vec4 state = texelFetch(uState, ivec2(col, stateRow), 0);
    int glyph = int(state.r * 255.0 + 0.5);
    vec2 inCell = vec2(frag.x - float(col) * uCell.x, (y - row) * uCell.y);
    vec2 texel = vec2(float(glyph % uAtlasColumns), float(glyph / uAtlasColumns)) * uAtlasCell + uPad + inCell;
    float coverage = texture(uAtlas, texel / uAtlasSize).a;
    if (coverage > 0.0) {
      // 1 = part of an entry, 0 = a gap (its figure has no ink of its own)
      float on = step(0.002, state.g);
      // ink is the same across one glyph: it uses the glyph's centre
      vec2 center = vec2((float(col) + 0.5) * uCell.x, (row + column.r + 0.5) * uCell.y);
      float seed = hash(vec2(float(col), float(stateRow)) + 17.0);

      // the pool: level around the robot and past its white disc, thinning toward the corners
      float pool = 1.0 - smoothstep(uPool.x, uPool.y, length((center - uFocus) / uFocusR));
      float field = mix(uEdge, 1.0, pool);

      // the resting entry, with a very slow breath per glyph
      float rest = state.g * uBase * (0.93 + 0.07 * sin(uTime * (0.25 + 0.5 * seed) + seed * 40.0));

      // the pointer: a tall soft band on the columns under it, like hovering a column in a table.
      // Entries ink in; the figures in the gaps show faintly, so the band reads as one column
      vec2 d = (center - uPointer) / uLens;
      float lens = exp(-dot(d, d)) * uPresence;
      float held = uLensInk * mix(uLensGap, 0.55 + 0.45 * state.g, on);
      float ink = mix(rest, max(rest, held), lens) * field;

      // the light: its head only ever moves down; the glow trails above it and never reaches above its start
      float lit = 0.0;
      if (column.a > 0.0) {
        float behind = (column.b - frag.y) / uCell.y;
        float shape = behind >= 0.0 ? exp(-behind / uTail) : exp(-behind * behind * 1.6);
        float below = clamp((frag.y - column.g) / uCell.y + 0.5, 0.0, 1.0);
        lit = min(0.85, column.a * shape * below * uPulse * mix(uGapLit, 0.6 + 0.4 * state.g, on) * field);
      }

      // the light takes the place of the entry's own ink instead of piling on top of it:
      // an entry turns crimson as the light passes, it does not get heavier
      float gp = mix(center.y / uRes.y, center.x / uRes.x, uGrad.x);
      float gt = clamp((gp - uGrad.y) / max(0.001, uGrad.z - uGrad.y), 0.0, 1.0);
      vec3 own = mix(mix(uInk, uInkEnd, gt), mix(uWarm, uWarmEnd, gt), step(0.5, state.b));
      float under = ink * (1.0 - min(1.0, 2.0 * lit));
      color = vec4((own * under + uLight * lit) * coverage, (under + lit) * coverage);
    }
  }
  outColor = color;
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smooth = v => { const x = clamp(v, 0, 1); return x * x * (3 - 2 * x); };
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const mixHex = (a, b, t) => { const p = hex(a), q = hex(b); return 'rgb(' + p.map((v, i) => Math.round(255 * (v + (q[i] - v) * t))).join(',') + ')'; };
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  // The glyphs by kind: a ledger is mostly digits.
  const DIGITS = [], LETTERS = [], MARKS = [], LEADS = [];
  Array.from(CHARS).forEach((char, i) => {
    if (char >= '0' && char <= '9') DIGITS.push(i);
    else if (char >= 'A' && char <= 'F') LETTERS.push(i);
    else if ('{}[]<>/=+*$¥€£#;:'.indexOf(char) >= 0) { MARKS.push(i); if ('$¥€£#+'.indexOf(char) >= 0) LEADS.push(i); }
  });
  const IDX = {}; Array.from(CHARS).forEach((char, i) => { IDX[char] = i; });
  const IS_DIGIT = new Uint8Array(CHARS.length); DIGITS.forEach(i => { IS_DIGIT[i] = 1; });
  // Finance entries, written top to bottom. r is the random source (seeded for a still frame).
  const SIGNS = ['US$', '$', '$', '¥', '¥', '€', '£', 'HK$', 'S$', 'A$', '₩', '₹'];
  const CODES = ['USD', 'CNY', 'EUR', 'GBP', 'JPY', 'HKD', 'SGD', 'AUD', 'KRW'];
  const grouped = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const digitsOf = (r, k) => { let t = ''; for (let j = 0; j < k; j++) t += (r() * 10) | 0; return t; };
  const amountOf = r => {
    const k = r();
    if (k < 0.52) {   // an amount: sign, grouped figures, sometimes cents
      const size = 2 + ((r() * 4) | 0), v = Math.floor(Math.pow(10, size - 1) * (1 + 9 * r()));
      return pick(SIGNS, r()) + grouped(v) + (r() < 0.42 ? '.' + digitsOf(r, 2) : '');
    }
    if (k < 0.64) return pick(CODES, r());                                                          // a currency code
    if (k < 0.76) return (r() < 0.62 ? '+' : '-') + (r() * 9).toFixed(r() < 0.5 ? 1 : 2) + '%';     // a rate
    if (k < 0.85) return (0.1 + 8 * r()).toFixed(4);                                                   // an FX rate
    if (k < 0.92) return grouped(Math.floor(1000 + r() * 98000));                                      // a plain figure
    return '';                                                                                          // an old code fragment
  };
  const pick = (list, r) => list[Math.min(list.length - 1, (r * list.length) | 0)];
  const figure = r => (r < 0.74 ? pick(DIGITS, r / 0.74) : r < 0.88 ? pick(LETTERS, (r - 0.74) / 0.14) : pick(MARKS, (r - 0.88) / 0.12));

  // One column is a run of entries and gaps. w is the column's weight: 1 = busiest, near 0 = nearly empty.
  const entryLength = (o, r) => o.entry[0] + Math.min(o.entry[1] - o.entry[0], (r * (o.entry[1] - o.entry[0] + 1)) | 0);
  const entryLevel = (w, r) => (0.5 + 0.5 * Math.pow(r, 1.5)) * (0.68 + 0.32 * w);
  const gapLength = (o, w, r, r2) => {
    const cells = (o.gap[0] + r * (o.gap[1] - o.gap[0])) * (1 + 3.2 * (1 - w) * (1 - w)) * (r2 < 0.12 ? 2.5 : 1);
    return Math.max(1, Math.round(cells / Math.max(o.density, 0.1)));
  };
  const columnWeight = (o, r, r2) => (r < o.quiet ? 0.08 + 0.12 * r2 : 0.4 + 0.6 * r2);
  const warmShare = (o, near) => o.warm[0] + (o.warm[1] - o.warm[0]) * smooth(near);

  // Where the robot stands in the hero, in CSS px: the right column on wide screens, under the slogan at 1024px and below.
  const place = (o, w, h) => {
    const narrow = w <= 1024;
    const n = narrow ? o.narrow : o.wide;
    const fx = o.focus ? o.focus[0] * w : narrow ? w * 0.5 : w / 2 + Math.min(304, w * 0.247);
    const fy = o.focus ? o.focus[1] * h : h * (narrow ? 0.66 : 0.5);
    return {fx, fy, rx: Math.max(1, n.pool[0] * w), ry: Math.max(1, n.pool[1] * h), warmHalf: Math.max(1, n.warmSpan * w), from: n.from * w};
  };

  const themeOf = value => {
    const t = value && typeof value === 'object' ? value : THEMES[value] || THEMES.light;
    const ink = t.ink || t.base || THEMES.light.ink;
    const warm = t.warm || ink;
    return {ink, warm, pulse: t.pulse || warm, gain: t.gain == null ? 1 : t.gain,
      inkEnd: t.inkEnd || ink, warmEnd: t.warmEnd || warm, grad: t.grad || ['down', 0, 1]};
  };

  const resolve = options => {
    const merged = Object.assign({}, DESIGN, PRESETS[options.preset] || null, options);
    merged.theme = themeOf(options.theme == null ? DESIGN.theme : options.theme);
    return merged;
  };

  // Browsers without WebGL2: the resting ledger, drawn once (the same picture on every load)
  const drawStatic = (canvas, o) => {
    const g = canvas.getContext('2d');
    if (!g) return;
    const ratio = Math.min(o.dpr || root.devicePixelRatio || 1, 2);
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.font = `${o.weight} ${o.fontSize}px ${FONT_STACK}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const cw = Math.ceil(g.measureText('0').width + o.fontSize * o.gapX), chh = Math.ceil(o.fontSize * o.lineHeight);
    const at = place(o, w, h);
    let seed = 1;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    for (let x = cw / 2; x < w + cw; x += cw) {
      const weight = columnWeight(o, rnd(), rnd());
      const share = warmShare(o, 1 - clamp(Math.abs(x - at.fx) / at.warmHalf, 0, 1));
      let y = chh / 2 - rnd() * 4 * chh;
      while (y < h + chh) {
        const text = amountOf(rnd);
        const length = text ? text.length : entryLength(o, rnd());
        const level = entryLevel(weight, rnd());
        const warmOne = rnd() < share;
        for (let k = 0; k < length; k++, y += chh) {
          const pool = 1 - smooth((Math.hypot((x - at.fx) / at.rx, (y - at.fy) / at.ry) - o.plateau[0]) / Math.max(0.01, o.plateau[1] - o.plateau[0]));
          g.globalAlpha = clamp(o.base * o.theme.gain * level * (o.edge + (1 - o.edge) * pool), 0, 1);
          const gr = o.theme.grad, gp = gr[0] === 'across' ? x / w : y / h, gt = clamp((gp - gr[1]) / Math.max(0.001, gr[2] - gr[1]), 0, 1);
          g.fillStyle = mixHex(warmOne ? o.theme.warm : o.theme.ink, warmOne ? o.theme.warmEnd : o.theme.inkEnd, gt);
          g.fillText(text ? text[k] : CHARS[figure(rnd())], x, y);
        }
        y += chh * gapLength(o, weight, rnd(), rnd());
      }
    }
  };

  function mount(canvas, options) {
    // what the caller asked for; the design fills in the rest
    let asked = Object.assign({}, options);
    let o = resolve(asked);
    const gl = canvas.getContext('webgl2', {alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false});
    if (!gl) {
      drawStatic(canvas, o);
      return {set() {}, destroy() {}, info: () => ({gl: false})};
    }

    let program, u, vao, atlasTexture, stateTexture, colsTexture;
    let lost = false;
    // everything that lives on the GPU; built again if the browser drops and restores the context
    const initGL = () => {
      const compile = (type, source) => {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader');
        return shader;
      };
      program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'link');
      u = {};
      for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
        const name = gl.getActiveUniform(program, i).name;
        u[name.replace(/\[0\]$/, '')] = gl.getUniformLocation(program, name);
      }
      vao = gl.createVertexArray();
      const makeTexture = filter => {
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return texture;
      };
      atlasTexture = makeTexture(gl.LINEAR);
      stateTexture = makeTexture(gl.NEAREST);
      colsTexture = makeTexture(gl.NEAREST);
    };
    try { initGL(); } catch (error) { console.error('CodeFall could not start:', error && error.message || error); return {set() {}, destroy() {}, info: () => ({gl: false})}; }
    const atlas = document.createElement('canvas');
    const atlasContext = atlas.getContext('2d');
    const PAD = 2;

    const prefersStill = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)').matches : false;
    let still = prefersStill || o.still;
    const view = {width: 1, height: 1, ratio: 1};
    const grid = {cols: 0, rows: 0, cellW: 0, cellH: 0, atlasColumns: 1, atlasCellW: 0, atlasCellH: 0};
    // the robot's place, in device px
    const stage = {fx: 0, fy: 0, rx: 1, ry: 1, warmHalf: 1, from: 0};
    // x, y: where the pointer is. sx, sy: smoothed. wx, wy: the band's centre. drag: its downward speed in cells/s
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, wx: 0, wy: 0, inside: false, presence: 0, drag: 0, fresh: true};
    // the lights: {c, y0, y, v, span, s, rampIn, rampOut}, y in device px from the top
    const pulses = [];
    const inkData = new Float32Array(3), warmData = new Float32Array(3), lightData = new Float32Array(3);
    const inkEndData = new Float32Array(3), warmEndData = new Float32Array(3), gradData = new Float32Array(3);
    let count = 0;
    let data = new Uint8Array(0);
    let level, born;
    let off, speed, own, wgt, warmP, segLeft, segOn, segLevel, segWarm, segStr, colData;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0, time = 0, restCarry = 0, nextPulse = 0;
    let dirty = true, raf = 0, last = 0, visible = true, alive = true, resizePending = true, tapTimer = 0;
    let typeKey = '';

    const wrapRow = r => ((r % grid.rows) + grid.rows) % grid.rows;
    const restValue = (i, appear) => Math.round(level[i] * 255 * (appear === undefined ? 1 : appear));
    // the cell under a point (device px); the column's offset decides which of its glyphs is there
    const cellAt = (x, y) => {
      const c = Math.floor(x / grid.cellW);
      if (c < 0 || c >= grid.cols || y < 0 || y >= canvas.height) return -1;
      return wrapRow(Math.floor(y / grid.cellH - off[c])) * grid.cols + c;
    };

    // The next cell of a column, coming in above the one before it: part of an entry, or part of a gap.
    // r is the random source (seeded for a still frame).
    const nextCell = (c, i, r) => {
      if (segLeft[c] <= 0) {
        const w = wgt[c];
        segOn[c] = segOn[c] ? 0 : 1;
        segStr[c] = '';
        if (segOn[c]) {
          segStr[c] = amountOf(r);
          segLeft[c] = segStr[c] ? segStr[c].length : entryLength(o, r());
          segLevel[c] = entryLevel(w, r());
          segWarm[c] = r() < warmP[c] ? 1 : 0;
        } else {
          segLeft[c] = gapLength(o, w, r(), r());
        }
      }
      segLeft[c]--;
      const on = segOn[c] === 1;
      // the last cell of an entry is its top one: sometimes a currency sign or a mark, as a figure would open
      const lead = on && segLeft[c] === 0 && r() < o.lead;
      // an amount comes in from its last character up, so it reads top to bottom
      data[i * 4] = on && segStr[c] ? IDX[segStr[c][segLeft[c]]] : lead ? pick(LEADS, r()) : figure(r());
      level[i] = on ? segLevel[c] : 0;
      data[i * 4 + 2] = on && segWarm[c] ? 255 : 0;
    };

    // A glyph that fell off the bottom comes back in at the top as the next cell of its column
    const recycle = (c, r) => {
      const i = r * grid.cols + c;
      nextCell(c, i, Math.random);
      born[i] = -1;
      data[i * 4 + 1] = restValue(i);
      dirty = true;
    };

    const buildType = () => {
      const size = o.fontSize * view.ratio;
      const font = `${o.weight} ${size}px ${FONT_STACK}`;
      const chars = Array.from(CHARS);
      atlasContext.font = font;
      let advance = 1;
      chars.forEach(char => { advance = Math.max(advance, atlasContext.measureText(char).width); });
      const metrics = atlasContext.measureText('M');
      grid.cellW = Math.max(2, Math.ceil(advance + size * o.gapX));
      grid.cellH = Math.max(2, Math.ceil(size * o.lineHeight));
      grid.atlasCellW = grid.cellW + PAD * 2;
      grid.atlasCellH = grid.cellH + PAD * 2;
      grid.atlasColumns = Math.min(chars.length, 16);
      atlas.width = grid.atlasColumns * grid.atlasCellW;
      atlas.height = Math.ceil(chars.length / grid.atlasColumns) * grid.atlasCellH;
      atlasContext.font = font;
      atlasContext.textAlign = 'center';
      atlasContext.textBaseline = 'alphabetic';
      atlasContext.fillStyle = '#ffffff';
      // whole pixels, so a glyph that sits on whole pixels is drawn sharp
      const baseline = Math.round(grid.cellH / 2 + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2);
      chars.forEach((char, i) => {
        atlasContext.fillText(char,
          (i % grid.atlasColumns) * grid.atlasCellW + PAD + grid.cellW / 2,
          Math.floor(i / grid.atlasColumns) * grid.atlasCellH + PAD + baseline);
      });
      gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
    };

    const buildGrid = () => {
      const cols = Math.ceil(canvas.width / grid.cellW);
      // one spare row: a glyph is recycled while it sits just above the top edge
      const rows = Math.ceil(canvas.height / grid.cellH) + 1;
      const n = cols * rows;
      // a resize keeps the columns it already has (no jump, no replayed intro); a still frame is always built from its seed
      const kept = restart || !off || still ? 0 : Math.min(cols, off.length);
      const oldOff = off, oldOwn = own, oldSpeed = speed, oldWgt = wgt;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; count = n;
      data = new Uint8Array(n * 4);
      level = new Float32Array(n); born = new Float32Array(n).fill(-1);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols);
      wgt = new Float32Array(cols); warmP = new Float32Array(cols);
      segLeft = new Int32Array(cols); segOn = new Uint8Array(cols); segLevel = new Float32Array(cols); segWarm = new Uint8Array(cols); segStr = new Array(cols).fill('');
      colData = new Float32Array(cols * 4);
      pulses.length = 0;
      introLeft = o.intro && !still && !introDone;
      for (let c = 0; c < cols; c++) {
        if (c < kept) {
          own[c] = oldOwn[c]; speed[c] = oldSpeed[c]; off[c] = oldOff[c] % rows; wgt[c] = oldWgt[c];
        } else {
          wgt[c] = columnWeight(o, rnd(), rnd());
          // fuller columns fall a little faster: near and far, without changing the type
          own[c] = o.speed[0] + (o.speed[1] - o.speed[0]) * clamp(wgt[c] + (rnd() - 0.5) * 0.3, 0, 1);
          speed[c] = own[c];
          // columns that never fall, and still frames, sit on whole cells
          off[c] = o.speed[1] > 0 ? (still ? Math.floor(rnd() * rows) : rnd() * rows) : 0;
        }
        // crimson entries gather in the columns where the robot stands
        warmP[c] = warmShare(o, 1 - clamp(Math.abs((c + 0.5) * grid.cellW - stage.fx) / stage.warmHalf, 0, 1));
        segLeft[c] = 0;
        segOn[c] = rnd() < 0.5 ? 1 : 0;
        // fill the column from the bottom of the screen up, the order in which cells come in
        const top = -1 - Math.floor(off[c]);
        for (let k = rows - 1; k >= 0; k--) {
          const i = wrapRow(top + k) * cols + c;
          nextCell(c, i, rnd);
          // the intro lets the ink come up from the top down
          born[i] = introLeft ? INTRO_SECONDS * (0.6 * k / rows + 0.4 * Math.random()) : -1;
          data[i * 4 + 1] = born[i] >= 0 ? 0 : restValue(i);
        }
      }
      nextPulse = introLeft ? INTRO_SECONDS + 0.4 : 0.8;
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      dirty = false;
    };

    const syncTheme = () => {
      inkData.set(hex(o.theme.ink));
      warmData.set(hex(o.theme.warm));
      lightData.set(hex(o.theme.pulse));
      inkEndData.set(hex(o.theme.inkEnd));
      warmEndData.set(hex(o.theme.warmEnd));
      gradData.set([o.theme.grad[0] === 'across' ? 1 : 0, o.theme.grad[1], o.theme.grad[2]]);
    };

    const applyResize = () => {
      view.width = Math.max(1, canvas.clientWidth);
      view.height = Math.max(1, canvas.clientHeight);
      view.ratio = Math.min(o.dpr || root.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(view.width * view.ratio));
      const height = Math.max(1, Math.round(view.height * view.ratio));
      const key = [o.fontSize * view.ratio, o.weight, o.gapX, o.lineHeight].join('|');
      const sized = width !== canvas.width || height !== canvas.height;
      if (sized) { canvas.width = width; canvas.height = height; }
      const at = place(o, view.width, view.height);
      stage.fx = at.fx * view.ratio; stage.fy = at.fy * view.ratio;
      stage.rx = at.rx * view.ratio; stage.ry = at.ry * view.ratio;
      stage.warmHalf = at.warmHalf * view.ratio; stage.from = at.from * view.ratio;
      if (key !== typeKey) { typeKey = key; buildType(); }
      if (sized || !grid.cols || key !== grid.key) { grid.key = key; buildGrid(); }
    };

    // ----- the lights: one soft crimson pass down one column, head first, never up, never sideways -----

    const addPulse = pulse => {
      for (let k = pulses.length - 1; k >= 0; k--) if (pulses[k].c === pulse.c) pulses.splice(k, 1);
      if (pulses.length < MAX_PULSES) pulses.push(pulse);
    };

    // now and then, on its own: somewhere in the part of the hero the field shows in
    const spawnAmbient = () => {
      const first = clamp(Math.floor(stage.from / grid.cellW), 0, grid.cols - 1);
      for (let tries = 0; tries < 12; tries++) {
        const c = first + ((Math.random() * (grid.cols - first)) | 0);
        if (c >= grid.cols || wgt[c] < 0.45 || pulses.some(p => p.c === c)) continue;
        const y0 = rand(-2 * grid.cellH, canvas.height * 0.35);
        addPulse({
          c, y0, y: y0,
          v: rand(o.pulseSpeed[0], o.pulseSpeed[1]) * grid.cellH,
          span: rand(o.pulseSpan[0], o.pulseSpan[1]) * grid.cellH,
          s: rand(0.55, 1),
          rampIn: 4 * grid.cellH, rampOut: 10 * grid.cellH
        });
        return;
      }
    };

    // a click: one light leaves from the pointer, down its column, with a softer copy on each side.
    // All of them start on the same row at the same moment and share one speed: nothing spreads sideways.
    const spawnDrop = (x, y) => {
      const c0 = Math.floor(x / grid.cellW);
      const v = 12 * grid.cellH;
      const span = clamp(canvas.height - y + o.tail * grid.cellH, 8 * grid.cellH, 38 * grid.cellH);
      [0.18, 0.5, 1.25, 0.5, 0.18].forEach((s, k) => {
        const c = c0 + k - 2;
        if (c >= 0 && c < grid.cols) addPulse({c, y0: y, y, v, span, s, rampIn: 0, rampOut: 12 * grid.cellH});
      });
    };

    const stepPulses = dt => {
      for (let k = pulses.length - 1; k >= 0; k--) {
        const p = pulses[k];
        const before = Math.floor(p.y / grid.cellH);
        p.y += p.v * dt * o.tempo;   // down only
        const gone = p.y - p.y0;
        if (gone >= p.span || p.y - 3 * o.tail * grid.cellH > canvas.height) { pulses.splice(k, 1); continue; }
        // a figure may change as the light passes it, as an amount does when it settles
        if (Math.floor(p.y / grid.cellH) > before && Math.random() < o.settle) {
          const i = cellAt((p.c + 0.5) * grid.cellW, p.y);
          if (i >= 0 && level[i] > 0 && IS_DIGIT[data[i * 4]]) { data[i * 4] = pick(DIGITS, Math.random()); dirty = true; }
        }
        const fadeIn = p.rampIn > 0 ? smooth(gone / p.rampIn) : 1;
        const fadeOut = 1 - smooth((gone - (p.span - p.rampOut)) / p.rampOut);
        colData[p.c * 4 + 1] = p.y0;
        colData[p.c * 4 + 2] = p.y;
        colData[p.c * 4 + 3] = p.s * fadeIn * fadeOut;
      }
    };

    const ambient = dt => {
      if (!count) return;
      // a figure changes here and there
      restCarry += count * o.restRate * o.tempo * dt;
      let changes = Math.min(count, restCarry | 0);
      restCarry -= changes;
      while (changes-- > 0) {
        const i = (Math.random() * count) | 0;
        if (level[i] > 0 && IS_DIGIT[data[i * 4]]) { data[i * 4] = pick(DIGITS, Math.random()); dirty = true; }
      }
      if (introLeft || o.pulseAlpha <= 0 || o.pulseEvery[1] <= 0) return;
      nextPulse -= dt * o.tempo;
      if (nextPulse <= 0) {
        spawnAmbient();
        // a narrow hero shows fewer columns: fewer lights
        nextPulse = rand(o.pulseEvery[0], o.pulseEvery[1]) * clamp(1100 / view.width, 1, 1.6);
      }
    };

    // the ink comes up once, from the top down
    const reveal = () => {
      if (!introLeft) return;
      let pending = false;
      for (let i = 0; i < count; i++) {
        const t = born[i];
        if (t < 0) continue;
        const age = clock - t;
        if (age < 0) { pending = true; continue; }
        const appear = smoother(age / 0.6);
        data[i * 4 + 1] = restValue(i, appear);
        if (appear >= 1) born[i] = -1; else pending = true;
      }
      dirty = true;
      if (!pending) { introLeft = false; introDone = true; }
    };

    // ----- the columns -----

    const fallColumns = dt => {
      const response = 1 - Math.exp(-o.response * dt);
      const reachX = o.catchRadius * view.ratio;
      const caughtOn = pointer.inside && reachX > 0;
      for (let c = 0; c < grid.cols; c++) {
        let target = own[c];
        if (caughtOn) {
          // near the pointer a column takes the pointer's downward speed: it stands still when the pointer rests
          const near = 1 - clamp(Math.abs((c + 0.5) * grid.cellW - pointer.sx) / reachX, 0, 1);
          target += (pointer.drag - own[c]) * near * near * (3 - 2 * near);
        }
        // never below zero: a column can stop, it cannot run upward
        speed[c] = Math.max(0, speed[c] + (target - speed[c]) * response);
        const before = Math.floor(off[c]);
        off[c] += speed[c] * dt;
        const after = Math.floor(off[c]);
        for (let step = before + 1; step <= after; step++) recycle(c, wrapRow(-1 - step));
        if (off[c] >= grid.rows) off[c] -= grid.rows;
        // drawn on whole device pixels (rounded down, so never ahead of the cells that have come in)
        colData[c * 4] = Math.floor(off[c] * grid.cellH) / grid.cellH;
        colData[c * 4 + 3] = 0;
      }
    };

    const draw = () => {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.disable(gl.BLEND);
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, colsTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, grid.cols, 1, 0, gl.RGBA, gl.FLOAT, colData);
      gl.uniform1i(u.uCols, 2);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      if (dirty) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, grid.cols, grid.rows, gl.RGBA, gl.UNSIGNED_BYTE, data);
        dirty = false;
      }
      gl.uniform1i(u.uState, 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
      gl.uniform1i(u.uAtlas, 0);
      gl.uniform2f(u.uRes, canvas.width, canvas.height);
      gl.uniform2f(u.uCell, grid.cellW, grid.cellH);
      gl.uniform2f(u.uAtlasCell, grid.atlasCellW, grid.atlasCellH);
      gl.uniform2f(u.uAtlasSize, atlas.width, atlas.height);
      gl.uniform1f(u.uPad, PAD);
      gl.uniform2i(u.uGrid, grid.cols, grid.rows);
      gl.uniform1i(u.uAtlasColumns, grid.atlasColumns);
      gl.uniform3fv(u.uInk, inkData);
      gl.uniform3fv(u.uWarm, warmData);
      gl.uniform3fv(u.uLight, lightData);
      if (u.uInkEnd) gl.uniform3fv(u.uInkEnd, inkEndData);
      if (u.uWarmEnd) gl.uniform3fv(u.uWarmEnd, warmEndData);
      if (u.uGrad) gl.uniform3fv(u.uGrad, gradData);
      gl.uniform1f(u.uBase, clamp(o.base * o.theme.gain, 0, 1));
      gl.uniform1f(u.uTime, time);
      gl.uniform2f(u.uFocus, stage.fx, stage.fy);
      gl.uniform2f(u.uFocusR, stage.rx, stage.ry);
      gl.uniform2f(u.uPool, o.plateau[0], Math.max(o.plateau[0] + 0.01, o.plateau[1]));
      gl.uniform1f(u.uEdge, clamp(o.edge, 0, 1));
      gl.uniform2f(u.uPointer, pointer.wx, pointer.wy);
      gl.uniform2f(u.uLens, Math.max(1, o.lens[0] * view.ratio), Math.max(1, o.lens[1] * canvas.height));
      gl.uniform1f(u.uLensInk, clamp(o.lensInk, 0, 0.9));
      gl.uniform1f(u.uLensGap, clamp(o.lensGap, 0, 1));
      gl.uniform1f(u.uPresence, pointer.presence);
      gl.uniform1f(u.uTail, Math.max(0.5, o.tail));
      gl.uniform1f(u.uPulse, clamp(o.pulseAlpha, 0, 1));
      gl.uniform1f(u.uGapLit, clamp(o.gapLit, 0, 1));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const frame = now => {
      raf = 0;
      if (!alive || lost) return;
      if (resizePending) { resizePending = false; applyResize(); }
      if (!grid.cols) return;
      if (still) {
        // one frame, nothing moving, no light
        for (let c = 0; c < grid.cols; c++) { colData[c * 4] = off[c]; colData[c * 4 + 3] = 0; }
        draw();
        return;
      }
      if (!visible || document.hidden) return;
      const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      clock += dt;
      time += dt * o.tempo;

      // presence fades the pointer's band in and out, slowly
      const goal = pointer.inside ? 1 : 0;
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.28 : 0.55)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      const py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.07);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      // the band eases to the pointer; only a DOWNWARD pointer move pulls the columns
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      pointer.wx += (pointer.x - pointer.wx) * ease;
      pointer.wy += (pointer.y - pointer.wy) * ease;
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, o.dragMax);
      pointer.drag += (down - pointer.drag) * ease;

      fallColumns(dt);
      reveal();
      ambient(dt);
      stepPulses(dt);
      draw();
      raf = requestAnimationFrame(frame);
    };

    const wake = () => { if (!raf && alive) raf = requestAnimationFrame(frame); };

    const locate = event => {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left, y = event.clientY - rect.top;
      // inside the hero, and not on something lying over it (a sticky header, a dialog)
      const host = canvas.parentElement;
      const over = !host || !(event.target instanceof Node) || host.contains(event.target);
      pointer.inside = over && x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;
      pointer.x = x * view.ratio;
      pointer.y = y * view.ratio;
      if (pointer.fresh || pointer.presence < 0.02) {
        pointer.sx = pointer.wx = pointer.x;
        pointer.sy = pointer.wy = pointer.y;
        pointer.fresh = false;
      }
    };
    const onMove = event => { if (still) return; clearTimeout(tapTimer); locate(event); wake(); };
    const onDown = event => {
      if (still) return;
      clearTimeout(tapTimer);
      locate(event);
      if (pointer.inside && o.click && count) spawnDrop(pointer.x, pointer.y);
      wake();
    };
    // a finger can't hover: the band holds for a moment after it lifts
    const onUp = event => {
      if (event.pointerType === 'mouse') return;
      clearTimeout(tapTimer);
      tapTimer = setTimeout(() => { pointer.inside = false; }, o.tapHold * 1000);
    };
    const onLeave = () => { pointer.inside = false; };
    const onVisibility = () => { last = 0; wake(); };
    const resize = () => { resizePending = true; wake(); };

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
    const intersection = new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting);
      if (visible) { last = 0; wake(); }
    });
    intersection.observe(canvas);
    root.addEventListener('pointermove', onMove, {passive: true});
    root.addEventListener('pointerdown', onDown, {passive: true});
    root.addEventListener('pointerup', onUp, {passive: true});
    root.addEventListener('pointercancel', onUp, {passive: true});
    document.documentElement.addEventListener('pointerleave', onLeave);
    document.addEventListener('visibilitychange', onVisibility);
    const onLost = event => { event.preventDefault(); lost = true; cancelAnimationFrame(raf); raf = 0; };
    const onRestored = () => {
      try { initGL(); } catch (error) { return; }
      lost = false; typeKey = ''; grid.cols = 0; last = 0;
      resize();
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    // moving the window to a screen with another pixel ratio changes no CSS size: watch for it
    let ratioQuery = null;
    const onRatio = () => { resize(); watchRatio(); };
    const watchRatio = () => {
      if (!root.matchMedia) return;
      ratioQuery = root.matchMedia('(resolution: ' + (root.devicePixelRatio || 1) + 'dppx)');
      ratioQuery.addEventListener('change', onRatio, {once: true});
    };
    watchRatio();
    syncTheme();
    resize();

    return {
      // change any setting; the field is rebuilt
      set(next) {
        asked = Object.assign({}, asked, next);
        o = resolve(asked);
        still = prefersStill || o.still;
        syncTheme();
        restart = true; introDone = false; clock = 0;
        grid.cols = 0;
        last = 0;
        resize();
      },
      destroy() {
        alive = false;
        cancelAnimationFrame(raf);
        clearTimeout(tapTimer);
        resizeObserver.disconnect();
        intersection.disconnect();
        root.removeEventListener('pointermove', onMove);
        root.removeEventListener('pointerdown', onDown);
        root.removeEventListener('pointerup', onUp);
        root.removeEventListener('pointercancel', onUp);
        document.documentElement.removeEventListener('pointerleave', onLeave);
        document.removeEventListener('visibilitychange', onVisibility);
        canvas.removeEventListener('webglcontextlost', onLost);
        canvas.removeEventListener('webglcontextrestored', onRestored);
        if (ratioQuery) ratioQuery.removeEventListener('change', onRatio);
        gl.deleteTexture(atlasTexture); gl.deleteTexture(stateTexture); gl.deleteTexture(colsTexture);
        gl.deleteVertexArray(vao); gl.deleteProgram(program);
      },
      info: () => ({gl: true, cols: grid.cols, rows: grid.rows, cell: [grid.cellW, grid.cellH], ratio: view.ratio,
        still, active: pulses.length, speeds: speed ? [Math.min(...speed), Math.max(...speed)] : [0, 0]})
    };
  }

  root.CodeFall = {mount, DESIGN, PRESETS, THEMES, CHARS};
})(window);
