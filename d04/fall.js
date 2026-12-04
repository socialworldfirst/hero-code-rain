/* CodeFall, design d04 "Thin rain": emptiness first. Most columns are left empty; about one column in four holds a
 * thread of plum ink, written in strokes (a dark head, a tail that runs out of ink, then an interval of nothing).
 * Threads fall slowly, straight down. There is one red thing at a time: a short crimson stroke that travels down one thread.
 * The pointer stills the threads beneath it and makes them whole from top to bottom (its field is a tall standing pillar,
 * so it also shows above and below the robot when the pointer rests on the robot); a click writes one crimson line downward.
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone. The only moving value is the
 * per-column offset `off[c]`, it is added to y only, and column speed is clamped to >= 0 (never up).
 *
 *   const fall = CodeFall.mount(canvas);          // the defaults are the design
 *   fall.set({theme: 'dark'}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 2;
  const MAX_WALKERS = 24;
  const TAIL = 0.12;         // ink left at the very end of a stroke
  const SEAL_STILL = 6;      // length of the red stroke in a still frame, in glyphs
  // The intervals between threads, in columns. Pairs, then air: 2 3 5 / 2 3 8 / 2 5 3 / 2 8 3.
  const RHYTHM = [2, 3, 5, 2, 3, 8, 2, 5, 3, 2, 8, 3];

  // Units: speeds in cells per second, sizes in CSS px, times in seconds, ink in 0..1 opacity.
  const PRESETS = {
    ma: {
      speed: [0.7, 1.8],     // far threads fall slowest, near (darker) threads fastest
      response: 4,           // how fast a thread's speed follows its target, per second
      ink: 0.5,              // opacity of the head of a stroke on the nearest thread
      stroke: [5, 15],       // length of a stroke, in glyphs
      interval: [4, 11],     // the empty interval after it, in glyphs
      taper: 1.2,            // how the ink runs out along a stroke (1 = evenly)
      catchRadius: 150,      // threads this close to the pointer (sideways) come to rest
      drag: 6,               // a downward pointer move pulls them down, at most this fast
      cursorRadius: 160,     // the pointer's field: this wide ...
      cursorTall: 5,         // ... and this many times taller: a standing pillar the height of the hero, not a spot
      lift: 0.8,             // inside it a stroke's ink deepens by this much
      latent: 0.2,           // inside it the intervals of a thread fill in at this opacity: the thread becomes whole
      sealEvery: [1.6, 4.2], // pause between two red strokes (there is never more than one)
      sealSpeed: 7,
      sealFade: 1.3,         // how long its tail lingers
      sealInk: 0.9,
      sealFrom: 0.55,        // wide layout: the red keeps to the right of this part of the width (the slogan's side stays empty)
      click: true,
      clickSpeed: 18, clickFade: 2.4, clickReach: 0.42,
      clickHold: 0.12        // long enough for the line to reach full crimson before it fades
    }
  };

  const COMMON = {
    preset: 'ma',
    theme: 'light',
    fontSize: 12, weight: 500,
    gapX: 0.5,      // extra column gap, in font sizes
    lineHeight: 1.6,
    intro: true,
    still: false,   // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,   // how long a tap on a touch screen holds the effect
    dpr: 0          // 0 = min(devicePixelRatio, 2)
  };

  // Enterprise palette only: plum #13002D, violet #32006E, crimson #BC0050, pale pink #FCE4EC, white.
  const THEMES = {
    // on white or #FFF0F5: plum ink that thins into violet, one crimson mark
    light: {head: '#13002D', tail: '#32006E', seal: '#BC0050', gain: 1},
    // on #13002D
    dark: {head: '#FFFFFF', tail: '#FCE4EC', seal: '#BC0050', gain: 0.9}
  };

  const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAtlas;   // the glyphs
uniform sampler2D uState;   // per cell: r glyph, g ink level along its stroke, b red
uniform sampler2D uCols;    // per column: r fall offset in cells, g depth (0 = an empty column)
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uHead;
uniform vec3 uTail;
uniform vec3 uSeal;
uniform float uInk;
uniform vec2 uPointer;
uniform vec2 uRadius;       // the pointer's field, device px: narrow and tall
uniform float uLift;
uniform float uLatent;
uniform float uPresence;
out vec4 outColor;

void main() {
  // device px from the top left
  vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  // x picks the column and nothing else: there is no sideways offset anywhere
  int col = int(floor(frag.x / uCell.x));
  vec4 color = vec4(0.0);
  if (col < uGrid.x) {
    vec2 column = texelFetch(uCols, ivec2(col, 0), 0).rg;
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
      float depth = column.g;
      float level = state.g;
      // a stroke: full ink at its head, thinning toward its tail; far threads are paler
      float rest = level * uInk * depth;
      // the pointer: strokes deepen and the intervals of a thread fill in (empty columns stay empty)
      vec2 q = (center - uPointer) / uRadius;
      float f = clamp(1.0 - dot(q, q), 0.0, 1.0);
      f = f * f * uPresence;
      rest = max(rest * (1.0 + uLift * f), uLatent * f * step(0.001, depth));
      // plum where the ink is full, violet where it has thinned
      vec3 ink = mix(uTail, uHead, smoothstep(0.1, 0.8, level));
      float red = state.b;
      rest = min(rest, 1.0) * (1.0 - red);
      color = vec4((ink * rest + uSeal * red) * coverage, (rest + red) * coverage);
    }
  }
  outColor = color;
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const between = (range, random) => Math.floor(range[0] + random() * (range[1] - range[0] + 1));
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  const resolve = options => {
    const preset = PRESETS[options.preset] || PRESETS[COMMON.preset];
    const theme = typeof options.theme === 'object' ? options.theme : THEMES[options.theme] || THEMES.light;
    return Object.assign({}, COMMON, preset, options, {theme});
  };

  // Which columns hold a thread, and how near each one is (0 = empty, 0.5 far .. 1 near).
  // It depends on the column index alone, so a resize keeps every thread where it was.
  // The first thread is column 2: at 1440 wide no thread then sits on the edge of the robot's card or on the page's side rule.
  const layout = cols => {
    const depth = new Float32Array(cols);
    for (let c = 2, k = 0; c < cols; c += RHYTHM[k++ % RHYTHM.length]) {
      const h = Math.sin((c + 1) * 12.9898) * 43758.5453;
      depth[c] = 0.5 + 0.5 * (h - Math.floor(h));
    }
    return depth;
  };

  // A thread is written in strokes. Each call gives the ink of the next glyph to come in at the top: the head of a
  // stroke comes first (so it sits lowest), the glyphs above it thin out, then an interval of nothing.
  const makeWriter = (o, random) => {
    let run = 0, span = 1, gap = Math.floor(random() * (o.interval[1] + 1));
    return next => {
      if (run <= 0) {
        if (gap > 0) { gap--; return 0; }
        span = run = Math.max(1, between(o.stroke, next));
        gap = between(o.interval, next);
      }
      const k = span - run--;
      return TAIL + (1 - TAIL) * Math.pow(1 - k / span, o.taper);
    };
  };

  // Browsers without WebGL2: the resting threads, drawn once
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
    const cols = Math.ceil(w / cw), rows = Math.ceil(h / chh) + 1;
    const depth = layout(cols);
    let seed = 1;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    g.fillStyle = o.theme.head;
    for (let c = 0; c < cols; c++) {
      if (!depth[c]) continue;
      const write = makeWriter(o, rnd);
      for (let r = rows - 1; r >= 0; r--) {
        const level = write(rnd);
        const glyph = CHARS[(rnd() * CHARS.length) | 0];
        if (!level) continue;
        g.globalAlpha = clamp(level * o.ink * o.theme.gain * depth[c], 0, 1);
        g.fillText(glyph, (c + 0.5) * cw, (r + 0.5) * chh);
      }
    }
  };

  function mount(canvas, options) {
    // what the caller asked for; a preset fills in the rest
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
    // x, y: where the pointer is. sx, sy: smoothed. drag: its downward speed in cells/s
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, inside: false, presence: 0, drag: 0, fresh: true};
    const walkers = [];
    let count = 0;
    let data = new Uint8Array(0);
    let heat, peak, hold, fade, delay, level, born, slot, active;
    let off, speed, own, depth, colData;
    let writers = [], threads = [];
    let activeCount = 0;
    let sealAlive = false, sealWait = INTRO_SECONDS + 0.6, lastSeal = -1;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0;
    let dirty = true, raf = 0, last = 0, visible = true, alive = true, resizePending = true, tapTimer = 0;
    let typeKey = '';

    const randomGlyph = () => (Math.random() * CHARS.length) | 0;
    const wrapRow = r => ((r % grid.rows) + grid.rows) % grid.rows;
    const restValue = (i, appear) => Math.round(level[i] * 255 * (appear === undefined ? 1 : appear));
    // the cell under a point (device px); the column's offset decides which of its glyphs is there
    const cellAt = (x, y) => {
      const c = Math.floor(x / grid.cellW);
      if (c < 0 || c >= grid.cols || y < 0 || y >= canvas.height) return -1;
      return wrapRow(Math.floor(y / grid.cellH - off[c])) * grid.cols + c;
    };

    // Red: a cell warms to `strength`, holds, then cools. Only the crimson strokes use it.
    const ignite = (i, strength, holdTime, fadeTime, after) => {
      if (slot[i] < 0) {
        slot[i] = activeCount;
        active[activeCount++] = i;
        heat[i] = 0; hold[i] = holdTime; peak[i] = strength; fade[i] = fadeTime; delay[i] = after || 0;
        return;
      }
      peak[i] = hold[i] > 0 ? Math.max(peak[i], strength) : strength;
      hold[i] = Math.max(hold[i], holdTime);
      fade[i] = Math.max(fade[i], fadeTime);
      delay[i] = Math.min(delay[i], after || 0);
    };

    const release = k => {
      const i = active[k];
      const moved = active[--activeCount];
      active[k] = moved;
      slot[moved] = k;
      slot[i] = -1;
      heat[i] = 0;
      data[i * 4 + 2] = 0;
    };

    // A glyph that fell off the bottom comes back in at the top as the next glyph of its thread
    const recycle = (c, r) => {
      const i = r * grid.cols + c;
      if (slot[i] >= 0) release(slot[i]);
      data[i * 4] = randomGlyph();
      level[i] = depth[c] > 0 ? writers[c](Math.random) : 0;
      born[i] = -1;
      data[i * 4 + 1] = restValue(i);
      dirty = true;
    };

    // The still frame keeps its one red mark: a short stroke on the thread nearest a fixed point
    const placeSeal = () => {
      if (!threads.length || o.sealInk <= 0) return;
      const wide = view.width > 1024;
      const tx = (wide ? 0.955 : 0.085) * canvas.width, ty = (wide ? 0.34 : 0.62) * canvas.height;
      const centre = c => (c + 0.5) * grid.cellW;
      let best = threads[0];
      threads.forEach(c => { if (Math.abs(centre(c) - tx) < Math.abs(centre(best) - tx)) best = c; });
      for (let k = 0; k < SEAL_STILL; k++) {
        const i = cellAt(centre(best), ty - k * grid.cellH);
        if (i >= 0) data[i * 4 + 2] = Math.round(255 * o.sealInk * Math.pow(1 - k / SEAL_STILL, 1.6));
      }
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
      heat = new Float32Array(n); peak = new Float32Array(n); hold = new Float32Array(n); fade = new Float32Array(n);
      delay = new Float32Array(n); level = new Float32Array(n);
      born = new Float32Array(n); slot = new Int32Array(n).fill(-1); active = new Int32Array(n);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols);
      colData = new Float32Array(cols * 2);
      depth = layout(cols);
      writers = new Array(cols); threads = [];
      activeCount = 0; walkers.length = 0; sealAlive = false;
      introLeft = o.intro && !still && !introDone;
      for (let c = 0; c < cols; c++) {
        const thread = depth[c] > 0;
        // near threads (darker) fall faster than far ones; empty columns keep the slowest pace
        own[c] = o.speed[0] + (o.speed[1] - o.speed[0]) * (thread ? (depth[c] - 0.5) * 2 : 0);
        if (c < kept) { speed[c] = oldSpeed[c]; off[c] = oldOff[c] % rows; }
        else {
          speed[c] = own[c];
          // columns that never fall, and still frames, sit on whole cells: one aligned grid, glyphs sampled sharp
          const start = rnd() * rows;
          off[c] = o.speed[1] > 0 ? (still ? Math.floor(start) : start) : 0;
        }
        if (thread) { threads.push(c); writers[c] = makeWriter(o, rnd); }
        // written from the bottom of the screen up: the order in which the glyphs came in
        const shift = Math.floor(off[c]);
        for (let s = rows - 2; s >= -1; s--) {
          const i = wrapRow(s - shift) * cols + c;
          data[i * 4] = (rnd() * CHARS.length) | 0;
          level[i] = thread ? writers[c](rnd) : 0;
          // the intro lets the threads appear from the top down
          born[i] = introLeft ? INTRO_SECONDS * (0.6 * (s + 1) / rows + 0.4 * Math.random()) : -1;
          data[i * 4 + 1] = born[i] >= 0 ? 0 : restValue(i);
        }
      }
      if (still) placeSeal();
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      dirty = false;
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
      if (key !== typeKey) { typeKey = key; buildType(); }
      if (sized || !grid.cols || key !== grid.key) { grid.key = key; buildGrid(); }
    };

    // ----- the red: one stroke at a time, travelling down only -----

    const addWalker = walker => { if (walkers.length < MAX_WALKERS) walkers.push(walker); };

    // Idle: when the last red stroke has gone, wait, then send one down another thread
    const seal = dt => {
      if (sealAlive || !threads.length || o.sealInk <= 0) return;
      sealWait -= dt;
      if (sealWait > 0) return;
      sealWait = rand(o.sealEvery[0], o.sealEvery[1]);
      const from = view.width > 1024 ? o.sealFrom * canvas.width : 0;
      const pool = threads.filter(c => (c + 0.5) * grid.cellW >= from && c !== lastSeal);
      if (!pool.length) return;
      const c = pool[(Math.random() * pool.length) | 0];
      const life = canvas.height * rand(0.5, 0.9);
      lastSeal = c;
      sealAlive = true;
      addWalker({c, y: -0.5 * grid.cellH, life, span: life, carry: 0, speed: o.sealSpeed * grid.cellH, ink: o.sealInk, hold: 0.1, fade: o.sealFade, ambient: true});
    };

    // A click writes one crimson line, from the click straight down its own column
    const spawnLine = (x, y) => {
      const first = cellAt(x, y);
      if (first < 0) return;
      const c = Math.floor(x / grid.cellW);
      ignite(first, 1, o.clickHold, o.clickFade);
      const life = canvas.height * o.clickReach;
      addWalker({c, y, life, span: life, carry: 0, speed: o.clickSpeed * grid.cellH, ink: 1, hold: o.clickHold, fade: o.clickFade, ambient: false});
    };

    const stepWalkers = dt => {
      for (let k = walkers.length - 1; k >= 0; k--) {
        const w = walkers[k];
        w.carry += w.speed * dt;
        while (w.carry >= grid.cellH && w.life > 0) {
          w.carry -= grid.cellH;
          w.life -= grid.cellH;
          w.y += grid.cellH;   // down only
          const i = cellAt((w.c + 0.5) * grid.cellW, w.y);
          if (i < 0) { w.life = 0; break; }
          // the stroke runs out of ink over its last third
          ignite(i, w.ink * Math.min(1, 0.25 + 2.5 * w.life / w.span), w.hold, w.fade);
        }
        if (w.life <= 0) {
          if (w.ambient) sealAlive = false;
          walkers.splice(k, 1);
        }
      }
    };

    // Red rises fast, holds, then fades; the glyph itself does not change
    const settle = dt => {
      const attack = 1 - Math.exp(-dt / 0.05);
      for (let k = 0; k < activeCount;) {
        const i = active[k];
        if (delay[i] > 0) { delay[i] -= dt; k++; continue; }
        let h = heat[i];
        if (hold[i] > 0) { hold[i] -= dt; h += (peak[i] - h) * attack; }
        else h *= Math.exp((-dt * 4) / Math.max(fade[i], 0.05));
        if (h < 0.012 && hold[i] <= 0) { release(k); dirty = true; continue; }
        heat[i] = h;
        data[i * 4 + 2] = Math.round(h * 255);
        dirty = true;
        k++;
      }
    };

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

    // ----- the threads -----

    const fallColumns = dt => {
      const response = 1 - Math.exp(-o.response * dt);
      const reachX = o.catchRadius * view.ratio;
      const caughtOn = pointer.inside && reachX > 0;
      for (let c = 0; c < grid.cols; c++) {
        let target = own[c];
        if (caughtOn) {
          // near the pointer a thread takes the pointer's downward speed: it stands when the pointer rests.
          // The inner half of the reach is held fully, so standing threads do not creep.
          const near = smoother((1 - Math.abs((c + 0.5) * grid.cellW - pointer.sx) / reachX) / 0.5);
          target += (pointer.drag - own[c]) * near;
        }
        // never below zero: a thread can stop, it cannot run upward
        speed[c] = Math.max(0, speed[c] + (target - speed[c]) * response);
        let next = off[c] + speed[c] * dt;
        if (target < 0.04 && speed[c] < 0.3) {
          // coming to rest: ease DOWN onto the next whole pixel and stay there, so a standing glyph is sharp
          const stop = Math.ceil(off[c] * grid.cellH - 0.001) / grid.cellH;
          next = Math.max(off[c], Math.min(stop, off[c] + Math.max(speed[c], 0.12) * dt));
          if (next >= stop) speed[c] = 0;
        }
        const before = Math.floor(off[c]);
        off[c] = next;
        const after = Math.floor(off[c]);
        for (let step = before + 1; step <= after; step++) recycle(c, wrapRow(-1 - step));
        if (off[c] >= grid.rows) off[c] -= grid.rows;
        colData[c * 2] = off[c];
        colData[c * 2 + 1] = depth[c];
      }
    };

    const draw = () => {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.disable(gl.BLEND);
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, colsTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, grid.cols, 1, 0, gl.RG, gl.FLOAT, colData);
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
      gl.uniform3fv(u.uHead, hex(o.theme.head));
      gl.uniform3fv(u.uTail, hex(o.theme.tail));
      gl.uniform3fv(u.uSeal, hex(o.theme.seal));
      gl.uniform1f(u.uInk, clamp(o.ink * o.theme.gain, 0, 1));
      gl.uniform2f(u.uPointer, pointer.sx, pointer.sy);
      const radius = Math.max(1, o.cursorRadius * view.ratio);
      gl.uniform2f(u.uRadius, radius, radius * Math.max(1, o.cursorTall));
      gl.uniform1f(u.uLift, o.lift);
      gl.uniform1f(u.uLatent, o.cursorRadius > 0 ? o.latent * o.theme.gain : 0);
      gl.uniform1f(u.uPresence, o.cursorRadius > 0 ? pointer.presence : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const frame = now => {
      raf = 0;
      if (!alive || lost) return;
      if (resizePending) { resizePending = false; applyResize(); }
      if (!grid.cols) return;
      if (still) {
        // one frame, nothing moving
        for (let c = 0; c < grid.cols; c++) { colData[c * 2] = off[c]; colData[c * 2 + 1] = depth[c]; }
        draw();
        return;
      }
      if (!visible || document.hidden) return;
      const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      clock += dt;

      // presence fades the pointer's effect in and out, slowly
      const goal = pointer.inside ? 1 : 0;
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.35 : 0.7)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      const py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.09);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      // only a DOWNWARD pointer move pulls the threads, and only gently
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, o.drag);
      pointer.drag += (down - pointer.drag) * (1 - Math.exp(-dt / 0.16));
      if (pointer.drag < 0.01) pointer.drag = 0;

      fallColumns(dt);
      reveal();
      seal(dt);
      stepWalkers(dt);
      settle(dt);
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
        pointer.sx = pointer.x;
        pointer.sy = pointer.y;
        pointer.fresh = false;
      }
    };
    const onMove = event => { if (still) return; clearTimeout(tapTimer); locate(event); wake(); };
    const onDown = event => {
      if (still) return;
      clearTimeout(tapTimer);
      locate(event);
      if (pointer.inside && o.click && count) spawnLine(pointer.x, pointer.y);
      wake();
    };
    // a finger can't hover: the effect holds for a moment after it lifts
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
    resize();

    return {
      // change any setting; the field is rebuilt
      set(next) {
        asked = Object.assign({}, asked, next);
        o = resolve(asked);
        still = prefersStill || o.still;
        restart = true; introDone = false; clock = 0; sealWait = INTRO_SECONDS + 0.6;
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
        still, active: activeCount, speeds: speed ? [Math.min(...speed), Math.max(...speed)] : [0, 0]})
    };
  }

  root.CodeFall = {mount, PRESETS, THEMES, CHARS};
})(window);
