/* CodeFall: a code field for the hero where everything moves straight down.
 *
 * Rebuilt from the motion of two references, with every sideways move turned vertical:
 *   1. Codrops "Animated Code Background", variation 5 "stream" (MIT). There each ROW slides sideways
 *      at its own speed, a soft window follows the pointer, and rows near the pointer brake so they can be read.
 *      Here each COLUMN falls at its own speed; columns near the pointer brake; a downward pointer move drags them.
 *   2. React Bits "Letter Glitch". A resting grid, cells that light up ("heat") in a tint and re-roll while hot,
 *      sideways runs, a slow noise "flow", a cursor spotlight and a click "tear".
 *      Here runs, the tear and the flow all travel down only.
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone. The only moving value is the
 * per-column offset `off[c]`, it is added to y only, and column speed is clamped to >= 0 (never up).
 *
 *   const fall = CodeFall.mount(canvas, {preset: 'blend', theme: 'light'});
 *   fall.set({preset: 'stream'}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 1.4;
  const MAX_WALKERS = 48;
  const MAX_TINTS = 4;

  // Units: speeds in cells per second, sizes in CSS px, times in seconds.
  const PRESETS = {
    // Codrops variation 5, turned 90 degrees.
    stream: {
      speed: [2, 9],        // each column's own fall speed (Codrops: minSpeed 2, maxSpeed 9)
      response: 5,          // how fast a column's speed follows its target, per second
      catchRadius: 170,     // columns this close to the pointer brake
      follow: 0.1,          // window eases to the pointer, per frame at 60fps
      reach: 0.55,          // window radius, as a part of the hero's shorter side
      windowAlpha: 1,       // window strength (calm columns are the brightest)
      paletteMix: 1,        // 1 = colour by calm and window, 0 = flat base colour
      base: 0.07,           // resting visibility outside the window (Codrops: 0, a hero needs an idle state)
      density: 1,
      restRate: 0,          // part of all cells that re-roll per second
      glitch: 0,            // 0..1 ambient glitch amount
      runChance: 0, runLength: [2, 8], longRun: [10, 34],
      flow: 0,
      cursorRadius: 0, cursorReveal: 0,
      click: false
    },
    // Letter Glitch, with every sideways move turned downward. The grid itself stands still.
    glitch: {
      speed: [0, 0],
      response: 5, catchRadius: 0, follow: 0.1, reach: 0.55, windowAlpha: 0, paletteMix: 0,
      base: 0.16,           // Letter Glitch: baseOpacity 0.16 (times the theme's gain: 1.6 on light, 1.25 on dark)
      density: 0.9,         // density 0.9
      restRate: 0.2,        // REST_RATE 0.2
      glitch: 0.5,          // glitchAmount 0.5
      runChance: 0.24,      // 24% of glitch events are runs
      runLength: [2, 8], longRun: [10, 34],
      flow: 0.5,            // flow 0.5
      cursorRadius: 140,    // cursorRadius 140
      cursorReveal: 3.5,    // spotlight lifts rest to base x 3.5
      click: true
    },
    // Both together: slow falling columns, glitch runs racing down them, window + brake + sparks at the pointer.
    blend: {
      speed: [1.2, 5],
      response: 5, catchRadius: 150, follow: 0.1, reach: 0.42, windowAlpha: 0.85, paletteMix: 1,
      base: 0.14, density: 0.9, restRate: 0.08, glitch: 0.45,
      runChance: 0.6, runLength: [4, 14], longRun: [14, 34],
      flow: 0.5, cursorRadius: 150, cursorReveal: 3,
      click: true
    }
  };

  const COMMON = {
    preset: 'blend',
    theme: 'light',
    fontSize: 13, weight: 600,
    gapX: 0.55,     // extra column gap, in font sizes
    lineHeight: 1.5,
    tempo: 1,       // overall speed of the glitch layer
    intro: true,
    still: false,   // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,   // how long a tap on a touch screen holds the effect (Codrops stream: 1.5)
    dpr: 0          // 0 = min(devicePixelRatio, 2)
  };

  // Enterprise palette only: crimson #BC0050, plum #13002D, pink #FCE4EC, white.
  const THEMES = {
    // on white or #FFF0F5
    light: {base: '#BC0050', gain: 1.6, palette: ['#BC0050', '#BC0050', '#13002D'], tints: ['#BC0050', '#13002D']},
    // on #13002D
    dark: {base: '#FFFFFF', gain: 1.25, palette: ['#BC0050', '#BC0050', '#FFFFFF'], tints: ['#FFFFFF', '#BC0050', '#FCE4EC']}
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
uniform sampler2D uState;   // per cell: r glyph, g rest level, b heat, a tint index
uniform sampler2D uCols;    // per column: r fall offset in cells, g calm (1 = standing still)
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uBaseCol;
uniform vec3 uPal[3];
uniform vec3 uTints[${MAX_TINTS}];
uniform float uBase;
uniform float uPalMix;
uniform float uTime;
uniform float uFlow;
uniform float uFlowScale;
uniform vec2 uWindow;
uniform float uReach;
uniform float uWinAlpha;
uniform vec2 uPointer;
uniform float uRadius;
uniform float uReveal;
uniform float uPresence;
out vec4 outColor;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), w.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), w.x), w.y);
}

// cool (fast, far from the pointer) to hot (calm, under the pointer)
vec3 palette(float t) {
  vec3 c = mix(uPal[0], uPal[1], smoothstep(0.3, 0.85, t));
  return mix(c, uPal[2], smoothstep(0.95, 1.45, t));
}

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
      float seed = hash(vec2(float(col), float(stateRow)) + 17.0);
      float lit = step(0.004, state.g);

      // Letter Glitch: the resting field, with a slow shimmer per glyph
      float rest = state.g * uBase * (0.8 + 0.2 * sin(uTime * (0.5 + 1.2 * seed) + seed * 40.0));
      if (uFlow > 0.0) {
        // its noise "flow", drifting straight down
        vec2 p = center / uFlowScale;
        float n = 0.65 * noise(p - vec2(0.0, uTime * 0.05)) + 0.35 * noise(p * 2.03 - vec2(7.3, uTime * 0.09));
        rest *= mix(1.0, 0.1 + 1.7 * smoothstep(0.25, 0.8, n), uFlow);
      }

      // Codrops stream: a soft window around the pointer; calm columns are the brightest
      float reveal = smoothstep(uReach, uReach * 0.15, distance(center, uWindow)) * uPresence;
      float calm = column.g;
      rest = max(rest, reveal * mix(0.45, 1.0, calm) * uWinAlpha * lit);

      // Letter Glitch: the cursor spotlight
      if (uRadius > 0.0) {
        float d = length(center - uPointer) / uRadius;
        float f = clamp(1.0 - d * d, 0.0, 1.0);
        rest = mix(rest, max(rest, uReveal * lit), f * f * uPresence);
      }

      vec3 base = mix(uBaseCol, palette(0.25 + reveal * 0.6 + calm * reveal * 0.55), uPalMix * reveal);
      float heat = state.b;
      rest = min(rest, 1.0) * (1.0 - heat);
      vec3 tint = uTints[int(state.a * 255.0 + 0.5)];
      color = vec4((base * rest + tint * heat) * coverage, (rest + heat) * coverage);
    }
  }
  outColor = color;
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  const resolve = options => {
    const preset = PRESETS[options.preset] || PRESETS[COMMON.preset];
    const theme = typeof options.theme === 'object' ? options.theme : THEMES[options.theme] || THEMES.light;
    return Object.assign({}, COMMON, preset, options, {theme});
  };

  // Browsers without WebGL2: the resting field, drawn once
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
    g.fillStyle = o.theme.base;
    for (let y = chh / 2; y < h + chh; y += chh) {
      for (let x = cw / 2; x < w + cw; x += cw) {
        if (Math.random() > o.density) continue;
        g.globalAlpha = clamp(o.base * o.theme.gain * rand(0.55, 1), 0, 1);
        g.fillText(CHARS[(Math.random() * CHARS.length) | 0], x, y);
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
    // x, y: where the pointer is. sx, sy: smoothed. wx, wy: the window's centre. drag: its downward speed in cells/s
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, wx: 0, wy: 0, inside: false, presence: 0, stir: 0, drag: 0, fresh: true};
    const walkers = [];
    const paletteData = new Float32Array(9);
    const tintData = new Float32Array(MAX_TINTS * 3);
    let tintCount = 1;
    let count = 0;
    let data = new Uint8Array(0);
    let heat, peak, hold, fade, wait, delay, luck, level, born, slot, active;
    let off, speed, own, colData;
    let activeCount = 0;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0, time = 0, restCarry = 0, glitchCarry = 0, cursorCarry = 0;
    let dirty = true, raf = 0, last = 0, visible = true, alive = true, resizePending = true, tapTimer = 0;
    let typeKey = '';

    const randomGlyph = () => (Math.random() * CHARS.length) | 0;
    const randomTint = () => (Math.random() * tintCount) | 0;
    const wrapRow = r => ((r % grid.rows) + grid.rows) % grid.rows;
    const restValue = (i, appear) => (luck[i] < o.density ? Math.round(level[i] * 255 * (appear === undefined ? 1 : appear)) : 0);
    // the cell under a point (device px); the column's offset decides which of its glyphs is there
    const cellAt = (x, y) => {
      const c = Math.floor(x / grid.cellW);
      if (c < 0 || c >= grid.cols || y < 0 || y >= canvas.height) return -1;
      return wrapRow(Math.floor(y / grid.cellH - off[c])) * grid.cols + c;
    };

    const ignite = (i, strength, holdTime, fadeTime, tint, after) => {
      if (slot[i] < 0) {
        slot[i] = activeCount;
        active[activeCount++] = i;
        heat[i] = 0; hold[i] = holdTime; peak[i] = strength; fade[i] = fadeTime; wait[i] = 0; delay[i] = after || 0;
        data[i * 4 + 3] = tint;
        return;
      }
      if (heat[i] < 0.15) data[i * 4 + 3] = tint;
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

    // A glyph that fell off the bottom comes back in at the top as a new one
    const recycle = (c, r) => {
      const i = r * grid.cols + c;
      if (slot[i] >= 0) release(slot[i]);
      data[i * 4] = randomGlyph();
      luck[i] = Math.random();
      level[i] = 0.55 + 0.45 * Math.random();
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
      const oldOff = off, oldOwn = own, oldSpeed = speed;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; count = n;
      data = new Uint8Array(n * 4);
      heat = new Float32Array(n); peak = new Float32Array(n); hold = new Float32Array(n); fade = new Float32Array(n);
      wait = new Float32Array(n); delay = new Float32Array(n); luck = new Float32Array(n); level = new Float32Array(n);
      born = new Float32Array(n); slot = new Int32Array(n).fill(-1); active = new Int32Array(n);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols);
      colData = new Float32Array(cols * 2);
      activeCount = 0; walkers.length = 0;
      introLeft = o.intro && !still && !introDone;
      for (let c = 0; c < cols; c++) {
        if (c < kept) { own[c] = oldOwn[c]; speed[c] = oldSpeed[c]; off[c] = oldOff[c] % rows; continue; }
        own[c] = o.speed[0] + rnd() * (o.speed[1] - o.speed[0]);
        speed[c] = own[c];
        // columns that never fall, and still frames, sit on whole cells: one aligned grid, glyphs sampled sharp
        off[c] = o.speed[1] > 0 ? (still ? Math.floor(rnd() * rows) : rnd() * rows) : 0;
      }
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          data[i * 4] = (rnd() * CHARS.length) | 0;
          luck[i] = rnd();
          level[i] = 0.55 + 0.45 * rnd();
          // the intro fills the field from the top down
          const screenRow = wrapRow(r + Math.floor(off[c]));
          born[i] = introLeft ? INTRO_SECONDS * (0.5 * screenRow / rows + 0.5 * Math.random() ** 1.3) : -1;
          data[i * 4 + 1] = born[i] >= 0 ? 0 : restValue(i);
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      dirty = false;
    };

    const syncTheme = () => {
      const t = o.theme;
      t.palette.forEach((value, i) => paletteData.set(hex(value), i * 3));
      tintCount = clamp(t.tints.length, 1, MAX_TINTS);
      for (let i = 0; i < MAX_TINTS; i++) tintData.set(hex(t.tints[Math.min(i, tintCount - 1)]), i * 3);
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

    // ----- the glitch layer (Letter Glitch), all of it travelling down -----

    const addWalker = walker => { if (walkers.length < MAX_WALKERS) walkers.push(walker); };

    // A click tears a few neighbouring columns: sparks race DOWN from the click (the reference tears sideways)
    const spawnTear = (x, y) => {
      const center = cellAt(x, y);
      if (center < 0) return;
      ignite(center, 1, 0.08, 0.8, randomTint());
      const c0 = Math.floor(x / grid.cellW);
      for (let dc = -2; dc <= 2; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= grid.cols) continue;
        const weight = 1 - Math.abs(dc) / 3;
        if (dc !== 0 && Math.random() > 0.3 + 0.6 * weight) continue;
        const life = canvas.height * (0.12 + 0.5 * weight * (0.4 + 0.6 * Math.random()));
        addWalker({
          c,
          y: y + (Math.random() - 0.5) * 6 * grid.cellH * (1 - weight),
          life, span: life, carry: 0,
          speed: (2200 + Math.random() * 1200) * view.ratio,
          after: Math.random() * 0.03,   // all columns start together: no sideways spread
          tint: randomTint()
        });
      }
    };

    const stepWalkers = dt => {
      for (let k = walkers.length - 1; k >= 0; k--) {
        const w = walkers[k];
        if (w.after > 0) { w.after -= dt; continue; }
        w.carry += w.speed * dt;
        while (w.carry >= grid.cellH && w.life > 0) {
          w.carry -= grid.cellH;
          w.life -= grid.cellH;
          w.y += grid.cellH;   // down only
          const i = cellAt((w.c + 0.5) * grid.cellW, w.y);
          if (i < 0) { w.life = 0; break; }
          const left = w.life / w.span;
          ignite(i, 0.5 + 0.5 * left, 0.03 + Math.random() * 0.05, 0.5 + 0.5 * left, w.tint);
        }
        if (w.life <= 0) walkers.splice(k, 1);
      }
    };

    const ambient = dt => {
      if (!count) return;
      restCarry += count * o.restRate * o.tempo * dt;
      let changes = Math.min(count, restCarry | 0);
      restCarry -= changes;
      while (changes-- > 0) {
        const i = (Math.random() * count) | 0;
        if (slot[i] < 0) { data[i * 4] = randomGlyph(); dirty = true; }
      }
      const tempo = Math.max(o.tempo, 0.2);
      glitchCarry += count * o.glitch ** 1.6 * 0.1 * o.tempo * dt;
      let events = Math.min(count, glitchCarry | 0);
      glitchCarry -= events;
      while (events-- > 0) {
        const i = (Math.random() * count) | 0;
        const tint = randomTint();
        const strength = 0.45 + 0.55 * Math.random();
        const holdTime = (0.04 + Math.random() * 0.26) / tempo;
        const fadeTime = (0.45 + Math.random() * 0.6) / tempo;
        if (Math.random() < o.runChance) {
          // a run: the cells below light up one after another (the reference runs along a row)
          const c = i % grid.cols, r = (i / grid.cols) | 0;
          const long = Math.random() < 0.06;
          const range = long ? o.longRun : o.runLength;
          // stop at the bottom edge, as the reference stops at the end of its row (never wrap to the top)
          const seam = wrapRow(-1 - Math.floor(off[c]));   // the row just coming in at the top
          const room = wrapRow(seam - r) || grid.rows;     // cells from r down to the bottom edge
          const length = Math.min(room, grid.rows - 2, (rand(range[0], range[1] + 1)) | 0);
          const pace = (long ? 0.012 : 0.028) / tempo;
          for (let k = 0; k < length; k++) ignite(wrapRow(r + k) * grid.cols + c, strength, holdTime, fadeTime, tint, k * pace);
        } else {
          ignite(i, strength, holdTime, fadeTime, tint);
        }
      }
    };

    // Around the pointer: glyphs re-roll and spark, more the faster it moves
    const excite = dt => {
      if (pointer.presence < 0.02 || !count || o.cursorRadius <= 0) return;
      const radius = o.cursorRadius * view.ratio;
      const c0 = Math.max(0, Math.floor((pointer.sx - radius) / grid.cellW));
      const c1 = Math.min(grid.cols - 1, Math.floor((pointer.sx + radius) / grid.cellW));
      const chance = pointer.presence * (3 + 9 * pointer.stir) * dt;
      for (let c = c0; c <= c1; c++) {
        const dx = ((c + 0.5) * grid.cellW - pointer.sx) / radius;
        for (let y = pointer.sy - radius; y <= pointer.sy + radius; y += grid.cellH) {
          const dy = (y - pointer.sy) / radius;
          const d = dx * dx + dy * dy;
          if (d >= 1) continue;
          const i = cellAt((c + 0.5) * grid.cellW, y);
          if (i >= 0 && slot[i] < 0 && Math.random() < (1 - d) * (1 - d) * chance) { data[i * 4] = randomGlyph(); dirty = true; }
        }
      }
      const cells = (Math.PI * radius * radius) / (grid.cellW * grid.cellH);
      cursorCarry += cells * pointer.presence * (0.15 + 4 * pointer.stir) * dt;
      let sparks = Math.min(512, cursorCarry | 0);
      cursorCarry -= sparks;
      while (sparks-- > 0) {
        const angle = Math.random() * Math.PI * 2;
        const distance = Math.sqrt(Math.random());
        if (Math.random() > (1 - distance * distance) ** 2) continue;
        const i = cellAt(pointer.sx + Math.cos(angle) * distance * radius, pointer.sy + Math.sin(angle) * distance * radius);
        if (i < 0) continue;
        ignite(i, (0.3 + 0.7 * Math.random()) * (0.45 + 0.55 * pointer.stir), 0.02 + Math.random() * 0.08, 0.35 + Math.random() * 0.4, randomTint());
      }
    };

    // Heat rises fast, holds, then fades; a hot glyph keeps re-rolling
    const settle = dt => {
      const tempo = Math.max(o.tempo, 0.5);
      const attack = 1 - Math.exp(-dt / 0.05);
      for (let k = 0; k < activeCount;) {
        const i = active[k];
        if (delay[i] > 0) { delay[i] -= dt; k++; continue; }
        let h = heat[i];
        if (hold[i] > 0) { hold[i] -= dt; h += (peak[i] - h) * attack; }
        else h *= Math.exp((-dt * 4) / Math.max(fade[i], 0.05));
        if (h < 0.012 && hold[i] <= 0) { release(k); dirty = true; continue; }
        heat[i] = h;
        wait[i] -= dt;
        if (wait[i] <= 0) {
          data[i * 4] = randomGlyph();
          wait[i] = ((0.045 + 0.45 * (1 - h) * (1 - h)) * (0.6 + 0.8 * Math.random())) / tempo;
        }
        data[i * 4 + 2] = Math.round(h * 255);
        dirty = true;
        k++;
      }
    };

    const reveal = dt => {
      if (!introLeft) return;
      let pending = false;
      for (let i = 0; i < count; i++) {
        const t = born[i];
        if (t < 0) continue;
        const age = clock - t;
        if (age < 0) { pending = true; continue; }
        if (o.glitch > 0 && age < dt && Math.random() < (luck[i] < o.density ? 0.45 : 0.12)) {
          ignite(i, 0.4 + 0.5 * Math.random(), 0.02, 0.35 + Math.random() * 0.35, randomTint());
        }
        const appear = smoother(age / 0.35);
        data[i * 4 + 1] = restValue(i, appear);
        if (appear >= 1) born[i] = -1; else pending = true;
      }
      dirty = true;
      if (!pending) { introLeft = false; introDone = true; }
    };

    // ----- the columns (Codrops stream, turned vertical) -----

    const fallColumns = dt => {
      const maxSpeed = o.speed[1];
      const response = 1 - Math.exp(-o.response * dt);
      const reachX = o.catchRadius * view.ratio;
      const caughtOn = pointer.inside && reachX > 0;
      for (let c = 0; c < grid.cols; c++) {
        let target = own[c];
        if (caughtOn) {
          // near the pointer a column takes the pointer's downward speed: it stops when the pointer rests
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
        colData[c * 2] = off[c];
        colData[c * 2 + 1] = maxSpeed > 0 ? 1 - clamp(speed[c] / maxSpeed, 0, 1) : 1;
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
      gl.uniform3fv(u.uBaseCol, hex(o.theme.base));
      gl.uniform3fv(u.uPal, paletteData);
      gl.uniform3fv(u.uTints, tintData);
      gl.uniform1f(u.uBase, clamp(o.base * o.theme.gain, 0, 1));
      gl.uniform1f(u.uPalMix, o.paletteMix);
      gl.uniform1f(u.uTime, time);
      gl.uniform1f(u.uFlow, o.flow);
      gl.uniform1f(u.uFlowScale, Math.max(canvas.width, canvas.height) * 0.32);
      gl.uniform2f(u.uWindow, pointer.wx, pointer.wy);
      gl.uniform1f(u.uReach, Math.max(1, o.reach * Math.min(canvas.width, canvas.height)));
      gl.uniform1f(u.uWinAlpha, o.windowAlpha);
      gl.uniform2f(u.uPointer, pointer.sx, pointer.sy);
      gl.uniform1f(u.uRadius, o.cursorRadius * view.ratio);
      gl.uniform1f(u.uReveal, Math.min(1, o.base * o.cursorReveal));
      gl.uniform1f(u.uPresence, pointer.presence);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const frame = now => {
      raf = 0;
      if (!alive || lost) return;
      if (resizePending) { resizePending = false; applyResize(); }
      if (!grid.cols) return;
      if (still) {
        // one frame, nothing moving
        for (let c = 0; c < grid.cols; c++) { colData[c * 2] = off[c]; colData[c * 2 + 1] = 1; }
        draw();
        return;
      }
      if (!visible || document.hidden) return;
      const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      clock += dt;
      time += dt * o.tempo;

      // presence fades the pointer's effect in and out
      const goal = pointer.inside ? 1 : 0;
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.18 : 0.35)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      const px = pointer.sx, py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.07);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      const moved = Math.hypot(pointer.sx - px, pointer.sy - py) / view.ratio / dt;
      pointer.stir += (clamp(moved / 1400, 0, 1) - pointer.stir) * (1 - Math.exp(-dt / 0.12));
      if (pointer.stir < 0.001) pointer.stir = 0;
      // the window eases to the pointer; only a DOWNWARD pointer move drags the columns
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      pointer.wx += (pointer.x - pointer.wx) * ease;
      pointer.wy += (pointer.y - pointer.wy) * ease;
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, 30);
      pointer.drag += (down - pointer.drag) * ease;

      fallColumns(dt);
      reveal(dt);
      ambient(dt);
      excite(dt);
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
      if (pointer.inside && o.click && count) spawnTear(pointer.x, pointer.y);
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
        still, active: activeCount, speeds: speed ? [Math.min(...speed), Math.max(...speed)] : [0, 0]})
    };
  }

  root.CodeFall = {mount, PRESETS, THEMES, CHARS};
})(window);
