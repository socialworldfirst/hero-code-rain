/* CodeFall, design d09 "Sheer curtain".
 *
 * The code hangs behind the robot like a sheer bead curtain in three depths, on a plain white wall.
 * Thin pale threads of glyphs fall slowly, each strand brightest at its lower end and fading upward; the far
 * threads are faint crimson, the few near ones a cool violet. Soft folds run down the curtain, and now and then
 * one slip of light slides down a single thread. The pointer is a lamp behind the cloth: threads near it brighten
 * and hold still, and the finer threads between the strands show faintly. Nothing flashes, nothing moves sideways.
 * All the colour is in the threads: there is no tint behind them (see field.css for why).
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone. The only moving values are the
 * per-column offset `off[c]` and the per-column light position `gy[c]`; both are added to y only and only grow.
 *
 *   const fall = CodeFall.mount(canvas);            // the defaults are the design
 *   fall.set({base: 0.3}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 1.2;
  const TAU = Math.PI * 2;

  // Units: speeds in cells per second, sizes in CSS px, times in seconds.
  const PRESETS = {
    curtain: {
      // type: small and light, in widely spaced columns, so each column reads as one thread
      fontSize: 12,
      fontSizeNarrow: 11,   // used when the hero is narrower than `narrowBelow`
      narrowBelow: 640,
      weight: 500,
      gapX: 1.25,           // extra column gap, in font sizes (threads stand about 23px apart)
      lineHeight: 1.4,

      base: 0.48,           // opacity of the brightest resting glyph on the brightest thread
      ceiling: 0.62,        // nothing in the field ever gets more opaque than this
      tail: 0.28,           // the upper end of a strand, as a part of its lower end
      strandCurve: 1.2,     // how fast a strand thins out upward (1 = evenly, higher = sooner)

      // three depths. share: part of all columns. alpha: its opacity. speed: fall speed.
      // run / gap: strand length and the empty stretch after it, in glyphs. near: drawn in the second ink.
      planes: [
        {share: 0.52, alpha: 0.58, speed: [0.8, 1.1], run: [6, 18], gap: [4, 12], near: false},   // far
        {share: 0.34, alpha: 0.75, speed: [1.2, 1.7], run: [5, 15], gap: [3, 10], near: false},   // middle
        {share: 0.14, alpha: 0.60, speed: [1.9, 2.6], run: [3, 8], gap: [8, 20], near: true}      // near
      ],

      fold: 0.4,                // how much darker the hollow of a fold is than its crest
      foldPeriods: [263, 117],  // two fold widths laid over each other
      wave: 0.2,                // a broad band of daylight that slides down the whole curtain
      waveCount: 0.85,          // bands per hero height
      wavePeriod: 14,           // seconds for one band to pass
      shimmer: 0.08,
      restRate: 0.006,          // part of all glyphs that quietly change per second

      // a slip of light that slides down one thread
      glintRate: 2.2,           // new ones per second, per 100 columns
      glintSpeed: [6, 10],
      glintTravel: [14, 30],    // how far one goes, in cells
      glintTail: 9,             // length of the light behind its head, in cells
      glintGain: 0.32,          // opacity it adds at its head

      // the pointer: a lamp behind the curtain
      lampRadius: 260,
      lampGain: 0.9,            // multiplies what is already there (x 1.9 at the centre)
      lampAdd: 0.13,            // and adds this much opacity to every glyph of a strand at the centre
      lampGap: 0.45,            // part of lampAdd that reaches the gaps: the lamp shows the finer threads between strands
      lampReroll: 1,            // glyphs under the lamp that change per second, at the centre
      follow: 0.07,             // the lamp eases to the pointer, per frame at 60fps
      catchRadius: 170,         // threads this close to the pointer hold still
      dragMax: 10,              // a downward pointer move pulls those threads down, up to this speed
      response: 3,              // how fast a thread's speed follows its target, per second

      // a click lets a few drops of light fall from the pointer
      click: true,
      dropSpeed: [18, 26],
      dropGain: 1.7             // times glintGain
    }
  };

  const COMMON = {
    preset: 'curtain',
    theme: 'light',
    tempo: 1,       // overall speed of the light (not of the fall)
    intro: true,
    still: false,   // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,   // how long a tap on a touch screen holds the lamp
    dpr: 0          // 0 = min(devicePixelRatio, 2)
  };

  // Enterprise palette only: crimson #BC0050, violet #32006E, pale pink #FCE4EC, white.
  const THEMES = {
    // on white or #FFF0F5
    light: {ink: '#BC0050', inkNear: '#32006E', gain: 1},
    // on #13002D
    dark: {ink: '#FCE4EC', inkNear: '#FFFFFF', gain: 1.1}
  };

  const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uAtlas;   // the glyphs
uniform sampler2D uState;   // per cell: r glyph, g level along its strand (0 = a gap between strands)
uniform sampler2D uCols;    // row 0, moving: r fall offset in cells, b light head in cells from the top, a light strength
                            // row 1, fixed:  r thread opacity (depth x fold), g ink (0 = far and middle, 1 = near)
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uInk[2];
uniform float uBase;
uniform float uCeil;
uniform float uTime;
uniform float uShimmer;
uniform vec3 uWave;         // depth, bands per hero height, seconds per band
uniform float uGlint;
uniform float uGlintTail;
uniform vec2 uLamp;
uniform float uRadius;
uniform vec3 uLampLift;     // x multiplies what is there, y adds, z is the part of y that reaches the gaps
uniform float uPresence;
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
  if (col >= 0 && col < uGrid.x) {
    vec4 column = texelFetch(uCols, ivec2(col, 0), 0);
    vec4 thread = texelFetch(uCols, ivec2(col, 1), 0);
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
      // everything below is the same across one glyph: it uses the glyph's centre
      vec2 center = vec2((float(col) + 0.5) * uCell.x, (row + column.r + 0.5) * uCell.y);
      float seed = hash(vec2(float(col), float(stateRow)) + 17.0);
      float level = state.g;
      float lit = step(0.004, level);

      // the resting thread: strand gradient x depth x fold, with a slow shimmer per glyph
      float a = level * uBase * thread.r;
      a *= 1.0 + uShimmer * sin(uTime * (0.25 + 0.5 * seed) + seed * 40.0);
      // a broad band of daylight sliding DOWN the whole curtain
      float h = center.y / uRes.y;
      a *= 1.0 + uWave.x * sin(6.2831853 * (h * uWave.y - uTime / uWave.z));

      // a slip of light on this thread: soft head, long tail above it; it finds a little of the gaps too
      float gd = column.b - center.y / uCell.y;
      float streak = gd >= 0.0 ? pow(max(0.0, 1.0 - gd / uGlintTail), 2.0) : smoothstep(-1.6, 0.0, gd);
      a += column.a * streak * uGlint * mix(0.22, 1.0, lit);

      // the lamp behind the curtain: it lifts the strands that are there, and faintly shows the gaps between them
      float d = distance(center, uLamp) / uRadius;
      float lamp = 1.0 - smoothstep(0.0, 1.0, d);
      lamp *= lamp * uPresence;
      a = a * (1.0 + uLampLift.x * lamp) + uLampLift.y * lamp * mix(uLampLift.z, 1.0, lit);

      a = clamp(a, 0.0, uCeil);
      vec3 ink = thread.g > 0.5 ? uInk[1] : uInk[0];
      color = vec4(ink * a * coverage, a * coverage);
    }
  }
  outColor = color;
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smooth = v => { const x = clamp(v, 0, 1); return x * x * (3 - 2 * x); };
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  // the same number for the same column on every load
  const colHash = (c, salt) => {
    let h = Math.imul(c + 1, 0x9E3779B1) ^ Math.imul(salt + 7, 0x85EBCA6B);
    h ^= h >>> 15; h = Math.imul(h, 0x2C1B3C6D);
    h ^= h >>> 12; h = Math.imul(h, 0x297A2D39);
    h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  };
  // which depth a column hangs in. Golden-ratio steps spread the three depths evenly, with no visible repeat
  const planeOf = (c, planes) => {
    let t = ((c + 1) * 0.6180339887498949) % 1;
    for (let k = 0; k < planes.length; k++) { t -= planes[k].share; if (t < 0) return k; }
    return planes.length - 1;
  };
  // folds of the curtain: a fixed brightness per column (x in CSS px), from 1 - fold in a hollow to 1 on a crest
  const foldAt = (x, o) => {
    const wave = 0.5 + 0.5 * (0.62 * Math.sin(x / o.foldPeriods[0] * TAU + 0.9) + 0.38 * Math.sin(x / o.foldPeriods[1] * TAU + 2.3));
    return 1 - o.fold + o.fold * wave;
  };
  const runLength = (p, random) => Math.max(1, Math.round(p.run[0] + Math.pow(random(), 1.6) * (p.run[1] - p.run[0])));
  const gapLength = (p, random) => Math.round(p.gap[0] + random() * (p.gap[1] - p.gap[0]));
  // k = 0 is the lowest glyph of a strand (the brightest), k = n - 1 its top
  const strandLevel = (k, n, o) => o.tail + (1 - o.tail) * Math.pow(1 - k / n, o.strandCurve);

  const resolve = options => {
    const preset = PRESETS[options.preset] || PRESETS[COMMON.preset];
    const theme = options.theme && typeof options.theme === 'object' ? options.theme : THEMES[options.theme] || THEMES.light;
    return Object.assign({}, COMMON, preset, options, {theme});
  };

  // Browsers without WebGL2: the resting curtain, drawn once
  const drawStatic = (canvas, o) => {
    const g = canvas.getContext('2d');
    if (!g) return;
    const ratio = Math.min(o.dpr || root.devicePixelRatio || 1, 2);
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    const size = w < o.narrowBelow ? o.fontSizeNarrow : o.fontSize;
    g.font = `${o.weight} ${size}px ${FONT_STACK}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const cw = Math.ceil(g.measureText('0').width + size * o.gapX), ch = Math.ceil(size * o.lineHeight);
    let seed = 1;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    for (let c = 0, x = cw / 2; x < w + cw; x += cw, c++) {
      const p = o.planes[planeOf(c, o.planes)];
      const gain = o.base * o.theme.gain * p.alpha * foldAt(x, o);
      g.fillStyle = p.near ? o.theme.inkNear : o.theme.ink;
      let y = h + ch - rnd() * p.gap[1] * ch;
      while (y > -ch) {
        const n = runLength(p, rnd);
        for (let k = 0; k < n && y > -ch; k++, y -= ch) {
          g.globalAlpha = clamp(gain * strandLevel(k, n, o), 0, 1);
          g.fillText(CHARS[(rnd() * CHARS.length) | 0], x, y);
        }
        y -= gapLength(p, rnd) * ch;
      }
    }
  };

  function mount(canvas, options) {
    // what the caller asked for; the preset fills in the rest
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
      // linear, so a glyph can sit between two pixel rows while it falls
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
    // x, y: where the pointer is. sx, sy: smoothed. wx, wy: the lamp's centre. drag: its downward speed in cells/s
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, wx: 0, wy: 0, inside: false, presence: 0, stir: 0, drag: 0, pulse: 0, fresh: true};
    const inkData = new Float32Array(6);
    let count = 0;
    let data = new Uint8Array(0);
    let level, born;
    // per column: fall offset, speed now, own speed, depth, strand state, and its one slip of light
    let off, speed, own, plane, runLeft, runLen, gapLeft, colData;
    let gy, gv, gs, gStart, gEnd, gIn;
    let liveGlints = 0;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0, time = 0, restCarry = 0, glintCarry = 0;
    let dirty = true, raf = 0, last = 0, visible = true, alive = true, resizePending = true, tapTimer = 0;
    let typeKey = '', fontPx = o.fontSize;

    const randomGlyph = () => (Math.random() * CHARS.length) | 0;
    const wrapRow = r => ((r % grid.rows) + grid.rows) % grid.rows;
    const restValue = (i, appear) => Math.round(level[i] * 255 * (appear === undefined ? 1 : appear));
    // the cell under a point (device px); the column's offset decides which of its glyphs is there
    const cellAt = (x, y) => {
      const c = Math.floor(x / grid.cellW);
      if (c < 0 || c >= grid.cols || y < 0 || y >= canvas.height) return -1;
      return wrapRow(Math.floor(y / grid.cellH - off[c])) * grid.cols + c;
    };

    // The next glyph to come in at the top of a column: glyphs enter lowest first, so a strand starts with its
    // bright lower end and thins out behind it, then leaves a gap
    const nextLevel = (c, random) => {
      if (gapLeft[c] > 0) { gapLeft[c]--; return 0; }
      const p = o.planes[plane[c]];
      if (runLeft[c] <= 0) runLen[c] = runLeft[c] = runLength(p, random);
      const k = runLen[c] - runLeft[c];
      runLeft[c]--;
      if (runLeft[c] <= 0) gapLeft[c] = gapLength(p, random);
      return strandLevel(k, runLen[c], o);
    };

    // A glyph that fell off the bottom comes back in at the top as a new one
    const recycle = (c, r) => {
      const i = r * grid.cols + c;
      data[i * 4] = randomGlyph();
      level[i] = nextLevel(c, Math.random);
      born[i] = -1;
      data[i * 4 + 1] = restValue(i);
      dirty = true;
    };

    const buildType = () => {
      const size = fontPx * view.ratio;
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
      const baseline = grid.cellH / 2 + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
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
      // a resize keeps the columns it already has (no jump, no replayed intro)
      const kept = restart || !off ? 0 : Math.min(cols, off.length);
      const oldOff = off, oldSpeed = speed;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; count = n;
      data = new Uint8Array(n * 4);
      level = new Float32Array(n); born = new Float32Array(n);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols);
      plane = new Uint8Array(cols); runLeft = new Int32Array(cols); runLen = new Int32Array(cols); gapLeft = new Int32Array(cols);
      gy = new Float32Array(cols).fill(-1e4); gv = new Float32Array(cols); gs = new Float32Array(cols);
      gStart = new Float32Array(cols); gEnd = new Float32Array(cols); gIn = new Float32Array(cols);
      colData = new Float32Array(cols * 8);
      liveGlints = 0;
      introLeft = o.intro && !still && !introDone;
      for (let c = 0; c < cols; c++) {
        plane[c] = planeOf(c, o.planes);
        const p = o.planes[plane[c]];
        own[c] = p.speed[0] + colHash(c, 2) * (p.speed[1] - p.speed[0]);
        if (c < kept) { speed[c] = oldSpeed[c]; off[c] = oldOff[c] % rows; }
        else {
          speed[c] = own[c];
          // still frames sit on whole cells: one aligned grid, glyphs sampled sharp
          off[c] = still ? Math.floor(rnd() * rows) : rnd() * rows;
        }
        // the fixed row of the column texture: how bright this thread is, and which ink it takes
        colData[(cols + c) * 4] = p.alpha * foldAt((c + 0.5) * grid.cellW / view.ratio, o);
        colData[(cols + c) * 4 + 1] = p.near ? 1 : 0;
        // fill the column from the bottom up, in the order its glyphs came in
        gapLeft[c] = Math.floor(rnd() * (p.gap[1] + 1));
        const seam = wrapRow(-1 - Math.floor(off[c]));   // the row just coming in at the top
        for (let k = rows - 1; k >= 0; k--) {
          const i = wrapRow(seam + k) * cols + c;
          data[i * 4] = (rnd() * CHARS.length) | 0;
          level[i] = nextLevel(c, rnd);
          // the intro lets the curtain down from the top (k is the glyph's row on screen, give or take one)
          born[i] = introLeft ? INTRO_SECONDS * (0.7 * k / rows + 0.3 * Math.pow(Math.random(), 1.3)) : -1;
          data[i * 4 + 1] = born[i] >= 0 ? 0 : restValue(i);
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      dirty = false;
    };

    const syncTheme = () => {
      inkData.set(hex(o.theme.ink), 0);
      inkData.set(hex(o.theme.inkNear || o.theme.ink), 3);
    };

    const applyResize = () => {
      view.width = Math.max(1, canvas.clientWidth);
      view.height = Math.max(1, canvas.clientHeight);
      view.ratio = Math.min(o.dpr || root.devicePixelRatio || 1, 2);
      fontPx = view.width < o.narrowBelow ? o.fontSizeNarrow : o.fontSize;
      const width = Math.max(1, Math.round(view.width * view.ratio));
      const height = Math.max(1, Math.round(view.height * view.ratio));
      const key = [fontPx * view.ratio, o.weight, o.gapX, o.lineHeight].join('|');
      const sized = width !== canvas.width || height !== canvas.height;
      if (sized) { canvas.width = width; canvas.height = height; }
      if (key !== typeKey) { typeKey = key; buildType(); }
      if (sized || !grid.cols || key !== grid.key) { grid.key = key; buildGrid(); }
    };

    // ----- the light, all of it travelling down -----

    // one slip of light per column: it starts at `start` (cells from the top) and slides DOWN to `end`
    const startGlint = (c, start, velocity, strength, end, fadeIn) => {
      gy[c] = start; gStart[c] = start; gEnd[c] = Math.max(end, start + 1);
      gv[c] = Math.max(0, velocity); gs[c] = strength; gIn[c] = fadeIn;
    };

    // A click lets a few drops of light fall from the pointer, all at once, each straight down its own thread
    const spawnDrop = (x, y) => {
      const c0 = Math.floor(x / grid.cellW);
      const row = y / grid.cellH;
      for (let dc = -2; dc <= 2; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= grid.cols) continue;
        const near = 1 - Math.abs(dc) / 3;
        if (Math.abs(dc) === 2 && Math.random() < 0.4) continue;
        startGlint(c, row - (1 - near) * rand(0, 3), rand(o.dropSpeed[0], o.dropSpeed[1]) * (0.7 + 0.3 * near),
          o.dropGain * near, grid.rows + o.glintTail, 0);
      }
    };

    const stepGlints = dt => {
      glintCarry += (grid.cols / 100) * o.glintRate * o.tempo * dt;
      while (glintCarry >= 1) {
        glintCarry -= 1;
        const c = (Math.random() * grid.cols) | 0;
        if (gs[c] > 0) continue;
        const start = rand(-3, grid.rows * 0.55);
        startGlint(c, start, rand(o.glintSpeed[0], o.glintSpeed[1]) * o.tempo, 0.5 + 0.5 * Math.random(),
          start + rand(o.glintTravel[0], o.glintTravel[1]), 3);
      }
      liveGlints = 0;
      for (let c = 0; c < grid.cols; c++) {
        let strength = 0;
        if (gs[c] > 0) {
          const before = Math.floor(gy[c]);
          gy[c] += gv[c] * dt;   // down only
          const after = Math.floor(gy[c]);
          const done = (gy[c] - gStart[c]) / (gEnd[c] - gStart[c]);
          if (done >= 1) gs[c] = 0;
          else {
            // it comes up softly and fades over the second half of its way
            const rise = gIn[c] > 0 ? smooth((gy[c] - gStart[c]) / gIn[c]) : 1;
            strength = gs[c] * rise * (1 - smooth((done - 0.45) / 0.55));
            liveGlints++;
            // the glyph the light is about to land on is rewritten, just before the light reaches it
            if (strength > 0.15) {
              for (let r = before + 1; r <= after; r++) {
                const i = cellAt((c + 0.5) * grid.cellW, (r + 2.5) * grid.cellH);
                if (i >= 0) { data[i * 4] = randomGlyph(); dirty = true; }
              }
            }
          }
        }
        colData[c * 4 + 2] = gy[c];
        colData[c * 4 + 3] = strength;
      }
    };

    // a few glyphs across the field quietly change
    const ambient = dt => {
      if (!count) return;
      restCarry += count * o.restRate * o.tempo * dt;
      let changes = Math.min(count, restCarry | 0);
      restCarry -= changes;
      while (changes-- > 0) {
        const i = (Math.random() * count) | 0;
        if (level[i] > 0) { data[i * 4] = randomGlyph(); dirty = true; }
      }
    };

    // Under the lamp glyphs change a little more often, more so while the pointer moves
    const lampStir = dt => {
      if (pointer.presence < 0.02 || !count || o.lampRadius <= 0 || o.lampReroll <= 0) return;
      const radius = o.lampRadius * view.ratio * 0.6;
      const c0 = Math.max(0, Math.floor((pointer.wx - radius) / grid.cellW));
      const c1 = Math.min(grid.cols - 1, Math.floor((pointer.wx + radius) / grid.cellW));
      const chance = pointer.presence * o.lampReroll * (1 + 2 * pointer.stir) * dt;
      for (let c = c0; c <= c1; c++) {
        const dx = ((c + 0.5) * grid.cellW - pointer.wx) / radius;
        for (let y = pointer.wy - radius; y <= pointer.wy + radius; y += grid.cellH) {
          const dy = (y - pointer.wy) / radius;
          const d = dx * dx + dy * dy;
          if (d >= 1) continue;
          if (Math.random() >= (1 - d) * (1 - d) * chance) continue;
          const i = cellAt((c + 0.5) * grid.cellW, y);
          if (i >= 0 && level[i] > 0) { data[i * 4] = randomGlyph(); dirty = true; }
        }
      }
    };

    // the intro: the curtain comes down from the top, each glyph fading in
    const reveal = () => {
      if (!introLeft) return;
      let pending = false;
      for (let i = 0; i < count; i++) {
        const t = born[i];
        if (t < 0) continue;
        const age = clock - t;
        if (age < 0) { pending = true; continue; }
        const appear = smoother(age / 0.5);
        data[i * 4 + 1] = restValue(i, appear);
        if (appear >= 1) born[i] = -1; else pending = true;
      }
      dirty = true;
      if (!pending) { introLeft = false; introDone = true; }
    };

    // ----- the threads -----

    const fallColumns = dt => {
      const response = 1 - Math.exp(-o.response * dt);
      const reachX = o.catchRadius * view.ratio;
      const caughtOn = pointer.inside && reachX > 0;
      for (let c = 0; c < grid.cols; c++) {
        let target = own[c];
        if (caughtOn) {
          // near the pointer a thread takes the pointer's downward speed: it holds still when the pointer rests
          const near = 1 - clamp(Math.abs((c + 0.5) * grid.cellW - pointer.sx) / reachX, 0, 1);
          target += (pointer.drag - own[c]) * near * near * (3 - 2 * near);
        }
        // never below zero: a thread can stop, it cannot run upward
        speed[c] = Math.max(0, speed[c] + (target - speed[c]) * response);
        const before = Math.floor(off[c]);
        off[c] += speed[c] * dt;
        const after = Math.floor(off[c]);
        for (let step = before + 1; step <= after; step++) recycle(c, wrapRow(-1 - step));
        if (off[c] >= grid.rows) off[c] -= grid.rows;
        colData[c * 4] = off[c];
      }
    };

    const draw = () => {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.disable(gl.BLEND);
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, colsTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, grid.cols, 2, 0, gl.RGBA, gl.FLOAT, colData);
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
      gl.uniform1f(u.uBase, clamp(o.base * (o.theme.gain || 1), 0, 1));
      gl.uniform1f(u.uCeil, clamp(o.ceiling, 0, 1));
      gl.uniform1f(u.uTime, time);
      gl.uniform1f(u.uShimmer, o.shimmer);
      gl.uniform3f(u.uWave, o.wave, o.waveCount, Math.max(0.5, o.wavePeriod));
      gl.uniform1f(u.uGlint, o.glintGain);
      gl.uniform1f(u.uGlintTail, Math.max(1, o.glintTail));
      gl.uniform2f(u.uLamp, pointer.wx, pointer.wy);
      gl.uniform1f(u.uRadius, Math.max(1, o.lampRadius * view.ratio));
      // a click makes the lamp swell for a moment
      gl.uniform3f(u.uLampLift, o.lampGain * (1 + 0.6 * pointer.pulse), o.lampAdd * (1 + pointer.pulse), clamp(o.lampGap, 0, 1));
      gl.uniform1f(u.uPresence, pointer.presence);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const frame = now => {
      raf = 0;
      if (!alive || lost) return;
      if (resizePending) { resizePending = false; applyResize(); }
      if (!grid.cols) return;
      if (still) {
        // one frame, nothing moving, no light on the way
        for (let c = 0; c < grid.cols; c++) { colData[c * 4] = off[c]; colData[c * 4 + 2] = -1e4; colData[c * 4 + 3] = 0; }
        draw();
        return;
      }
      if (!visible || document.hidden) return;
      const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      clock += dt;
      time += dt * o.tempo;

      // presence fades the lamp in and out
      const goal = pointer.inside ? 1 : 0;
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.3 : 0.5)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      pointer.pulse *= Math.exp(-dt / 0.4);
      if (pointer.pulse < 0.003) pointer.pulse = 0;
      const px = pointer.sx, py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.07);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      const moved = Math.hypot(pointer.sx - px, pointer.sy - py) / view.ratio / dt;
      pointer.stir += (clamp(moved / 1400, 0, 1) - pointer.stir) * (1 - Math.exp(-dt / 0.12));
      if (pointer.stir < 0.001) pointer.stir = 0;
      // the lamp eases to the pointer; only a DOWNWARD pointer move pulls the threads
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      pointer.wx += (pointer.x - pointer.wx) * ease;
      pointer.wy += (pointer.y - pointer.wy) * ease;
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, o.dragMax);
      pointer.drag += (down - pointer.drag) * ease;

      fallColumns(dt);
      reveal();
      ambient(dt);
      lampStir(dt);
      stepGlints(dt);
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
      if (pointer.inside && o.click && count) { spawnDrop(pointer.x, pointer.y); pointer.pulse = 1; }
      wake();
    };
    // a finger can't hover: the lamp stays for a moment after it lifts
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
        still, active: liveGlints, speeds: speed && speed.length ? [Math.min(...speed), Math.max(...speed)] : [0, 0]})
    };
  }

  root.CodeFall = {mount, PRESETS, THEMES, CHARS};
})(window);
