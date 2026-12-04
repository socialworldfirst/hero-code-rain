/* CodeFall, design "Quiet threads": the hero's code falls as fine, short threads of rain, in two depths.
 *
 * One rule makes the whole picture. Every column has one number, its depth. Near columns are crimson, a little larger,
 * a little faster and clearer; far columns are violet, smaller, slower and fainter. Each column carries threads:
 * a clear head, then a short tail that fades out above it, then empty air. More than half of the field is air.
 * Nothing sparks and nothing blinks. Now and then a soft pulse of light slides down one column (about one every
 * 0.6 s over the whole canvas, so one every couple of seconds in the part the page shows). The pointer is a lamp and
 * a brake: the rain near it slows to a stop, its threads read clearer, and the code standing in the air between
 * them shows faintly. A click lets soft drops of light fall straight down the columns under it.
 *
 * The page is white and stays white: no wash, no tint. The robot picture brings its own white glow, and that glow is
 * the clearing the threads fall behind; field.css only keeps the code off the slogan and fades it at top and bottom.
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone. The only moving value is the
 * per-column offset `off[c]`, it is added to y only, and column speed is clamped to >= 0 (never up).
 *
 *   const fall = CodeFall.mount(canvas);          // the defaults below ARE the design
 *   fall.set({base: 0.3}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 1.6;
  const MAX_WALKERS = 48;

  // Units: speeds in cells per second, sizes in CSS px, times in seconds, alphas 0..1.
  const DESIGN = {
    theme: 'light',
    fontSize: 13, weight: 500,
    gapX: 0.85,           // extra column gap, in font sizes: threads stand apart, with air between them
    lineHeight: 1.4,
    // depth: one number per column, 0 = far, 1 = near
    speed: [0.7, 2.2],    // fall speed, far to near
    split: 0.4,           // columns with a depth below this are the far layer (violet); the rest are near (crimson)
    farGain: 0.45,        // how clear the farthest column is, against the nearest (1)
    farScale: 0.8,        // glyph size of the farthest column, against the nearest (1)
    // threads: a head, a fading tail above it, then a gap
    base: 0.72,           // alpha of the head of the nearest thread; everything else is fainter
    strand: [5, 14],      // thread length in cells (near threads run a little longer): short, so one reads whole
    gap: [5, 16],         // empty cells between two threads
    curve: 1.15,          // how fast a tail fades (1 = straight line, higher = shorter visible tail)
    density: 0.94,        // part of the cells in a thread that hold a glyph (small breaks keep it from being a stripe)
    restRate: 0.012,      // part of all cells that re-roll their glyph per second
    flow: 0.55,           // 0..1: a slow, wide swell of clarity drifting down the field
    // pulses: soft light sliding DOWN one column
    pulseEvery: 0.6,      // mean seconds between pulses over the whole canvas, seen or not (0 = none)
    pulseLength: [8, 18], // cells travelled
    pulseSpeed: [9, 13],
    pulseStrength: 0.7,
    heatGain: 0.45,       // the most alpha a pulse or a click can add to a glyph
    // pointer: a lamp, and a brake
    lampRadius: 230,
    lampLift: 0.8,        // threads under the lamp get this much clearer (0.8 = +80%)
    lampReveal: 0.15,     // the code in the gaps shows at this alpha under the lamp
    catchRadius: 160,     // columns this close to the pointer hold still
    response: 3,          // how fast a column's speed follows its target, per second
    follow: 0.1,          // the lamp eases to the pointer, per frame at 60fps
    dragMax: 8,           // a downward pointer move pulls the columns down, at most this fast
    click: true,          // a click lets a few drops of light fall from it
    tempo: 1,
    intro: true,
    still: false,         // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,         // how long a tap on a touch screen holds the lamp
    dpr: 0                // 0 = min(devicePixelRatio, 2)
  };
  const PRESETS = {threads: DESIGN};

  // Enterprise palette only. A glyph is always exactly one of these two colours, at some alpha: they are never mixed.
  const THEMES = {
    // on white or #FFF0F5: crimson #BC0050 near, violet #32006E far
    light: {near: '#BC0050', far: '#32006E'},
    // on #13002D: white near, pale pink #FCE4EC far
    dark: {near: '#FFFFFF', far: '#FCE4EC'}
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
uniform sampler2D uState;   // per cell: r glyph, g level along its thread (1 = head, 0 = air), b heat
uniform sampler2D uCols;    // per column: r fall offset in cells, g depth (0 far, 1 near)
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uNearCol;
uniform vec3 uFarCol;
uniform float uSplit;
uniform float uFarGain;
uniform float uFarScale;
uniform float uBase;
uniform float uTime;
uniform float uFlow;
uniform float uFlowScale;
uniform float uHeatGain;
uniform vec2 uLamp;
uniform float uRadius;
uniform float uLampLift;
uniform float uLampReveal;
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

void main() {
  // device px from the top left
  vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  // x picks the column and nothing else: there is no sideways offset anywhere
  int col = int(floor(frag.x / uCell.x));
  vec4 color = vec4(0.0);
  if (col < uGrid.x) {
    vec2 column = texelFetch(uCols, ivec2(col, 0), 0).rg;
    float depth = column.g;
    // the column's glyphs, slid DOWN by its offset (rows wrap around)
    float y = frag.y / uCell.y - column.r;
    float row = floor(y);
    int stateRow = min(int(mod(row, float(uGrid.y))), uGrid.y - 1);
    vec4 state = texelFetch(uState, ivec2(col, stateRow), 0);
    int glyph = int(state.r * 255.0 + 0.5);
    vec2 inCell = vec2(frag.x - float(col) * uCell.x, (y - row) * uCell.y);
    // far columns carry smaller glyphs: scaled about the middle of their own cell, so the column stays where it is
    vec2 q = (inCell - 0.5 * uCell) / mix(uFarScale, 1.0, depth) + 0.5 * uCell;
    if (q.x >= 0.0 && q.y >= 0.0 && q.x <= uCell.x && q.y <= uCell.y) {
      vec2 texel = vec2(float(glyph % uAtlasColumns), float(glyph / uAtlasColumns)) * uAtlasCell + uPad + q;
      float coverage = texture(uAtlas, texel / uAtlasSize).a;
      if (coverage > 0.0) {
        // everything below is the same across one glyph: it uses the glyph's centre
        vec2 center = vec2((float(col) + 0.5) * uCell.x, (row + column.r + 0.5) * uCell.y);
        float seed = hash(vec2(float(col), float(stateRow)) + 17.0);
        float level = state.g;
        float gain = mix(uFarGain, 1.0, depth);

        // the thread: clearest at its head, fading up its tail, with a slow shimmer per glyph
        float rest = level * uBase * gain * (0.9 + 0.1 * sin(uTime * (0.3 + 0.6 * seed) + seed * 40.0));
        if (uFlow > 0.0) {
          // a wide swell of clarity, drifting straight down
          vec2 p = center / uFlowScale;
          float n = 0.65 * noise(p - vec2(0.0, uTime * 0.035)) + 0.35 * noise(p * 2.03 - vec2(7.3, uTime * 0.06));
          rest *= mix(1.0, 0.62 + 0.6 * smoothstep(0.25, 0.8, n), uFlow);
        }

        // the lamp: threads under the pointer read clearer, and the code in the gaps shows faintly
        if (uRadius > 0.0) {
          float d = length(center - uLamp) / uRadius;
          float f = clamp(1.0 - d * d, 0.0, 1.0);
          float lamp = f * f * uPresence;
          rest = rest * (1.0 + uLampLift * lamp) + uLampReveal * gain * lamp * (1.0 - smoothstep(0.0, 0.3, level));
        }

        // a pulse or a click: more of the same colour, strongest on a thread, a soft trace of it in the air between
        float heat = state.b * uHeatGain * mix(0.45, 1.0, smoothstep(0.0, 0.4, level)) * mix(0.6, 1.0, depth);

        float alpha = min(rest + heat, 0.8) * coverage;
        vec3 ink = depth < uSplit ? uFarCol : uNearCol;
        color = vec4(ink * alpha, alpha);
      }
    }
  }
  outColor = color;
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  const resolve = options => {
    const theme = Object.assign({}, THEMES.light, typeof options.theme === 'object' ? options.theme : THEMES[options.theme]);
    return Object.assign({}, DESIGN, options, {theme});
  };

  // Browsers without WebGL2: the same threads, drawn once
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
    let seed = 1;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const pick = range => Math.round(range[0] + rnd() * (range[1] - range[0]));
    for (let x = cw / 2; x < w + cw; x += cw) {
      const depth = rnd();
      const gain = o.farGain + (1 - o.farGain) * depth;
      g.font = `${o.weight} ${o.fontSize * (o.farScale + (1 - o.farScale) * depth)}px ${FONT_STACK}`;
      g.fillStyle = depth < o.split ? o.theme.far : o.theme.near;
      // from the bottom up: a head, its tail above it, then air
      let gap = Math.floor(rnd() * o.gap[1]), length = 0, k = 0;
      for (let y = h + chh / 2; y > -chh; y -= chh) {
        if (gap > 0) { gap--; continue; }
        if (k >= length) { length = Math.max(2, pick(o.strand)); k = 0; }
        const level = Math.pow(1 - k / length, o.curve);
        if (++k >= length) gap = pick(o.gap);
        const char = CHARS[(rnd() * CHARS.length) | 0];
        if (rnd() > o.density) continue;
        g.globalAlpha = clamp(o.base * gain * level, 0, 1);
        g.fillText(char, x, y);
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
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, wx: 0, wy: 0, inside: false, presence: 0, stir: 0, drag: 0, fresh: true};
    const walkers = [];
    let count = 0;
    let data = new Uint8Array(0);
    let heat, peak, hold, fade, wait, delay, luck, level, born, slot, active;
    let off, speed, own, depth, colData;
    let runLeft, runLen, gapLeft;   // per column: where its thread generator is
    let activeCount = 0;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0, time = 0, restCarry = 0;
    let dirty = true, raf = 0, last = 0, visible = true, alive = true, resizePending = true, tapTimer = 0;
    let typeKey = '';

    const randomGlyph = () => (Math.random() * CHARS.length) | 0;
    const wrapRow = r => ((r % grid.rows) + grid.rows) % grid.rows;
    const restValue = (i, appear) => (luck[i] < o.density ? Math.round(level[i] * 255 * (appear === undefined ? 1 : appear)) : 0);
    // the cell under a point (device px); the column's offset decides which of its glyphs is there
    const cellAt = (x, y) => {
      const c = Math.floor(x / grid.cellW);
      if (c < 0 || c >= grid.cols || y < 0 || y >= canvas.height) return -1;
      return wrapRow(Math.floor(y / grid.cellH - off[c])) * grid.cols + c;
    };

    // The rule that draws the field. A column hands out its cells from the bottom up, in the order they enter at the
    // top: the head of a thread first (level 1), then its tail fading above it, then a gap of air (level 0).
    const nextLevel = (c, random) => {
      if (gapLeft[c] > 0) { gapLeft[c]--; return 0; }
      if (runLeft[c] <= 0) {
        const length = o.strand[0] + random() * (o.strand[1] - o.strand[0]);
        runLen[c] = Math.max(2, Math.round(length * (0.7 + 0.6 * depth[c])));
        runLeft[c] = runLen[c];
      }
      const k = runLen[c] - runLeft[c];   // 0 at the head
      if (--runLeft[c] <= 0) gapLeft[c] = Math.round(o.gap[0] + random() * (o.gap[1] - o.gap[0]));
      return Math.pow(1 - k / runLen[c], o.curve);
    };

    const ignite = (i, strength, holdTime, fadeTime, after) => {
      if (slot[i] < 0) {
        slot[i] = activeCount;
        active[activeCount++] = i;
        heat[i] = 0; hold[i] = holdTime; peak[i] = strength; fade[i] = fadeTime; wait[i] = 0; delay[i] = after || 0;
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

    // A glyph that fell off the bottom comes back in at the top as the next cell of its column's thread
    const recycle = (c, r) => {
      const i = r * grid.cols + c;
      if (slot[i] >= 0) release(slot[i]);
      data[i * 4] = randomGlyph();
      luck[i] = Math.random();
      level[i] = nextLevel(c, Math.random);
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
      // (a still frame is always laid out again from its seed, so it is the same picture at a given size)
      const kept = restart || !off || still ? 0 : Math.min(cols, off.length);
      const oldOff = off, oldOwn = own, oldSpeed = speed, oldDepth = depth;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; count = n;
      data = new Uint8Array(n * 4);
      heat = new Float32Array(n); peak = new Float32Array(n); hold = new Float32Array(n); fade = new Float32Array(n);
      wait = new Float32Array(n); delay = new Float32Array(n); luck = new Float32Array(n); level = new Float32Array(n);
      born = new Float32Array(n); slot = new Int32Array(n).fill(-1); active = new Int32Array(n);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols); depth = new Float32Array(cols);
      runLeft = new Int16Array(cols); runLen = new Int16Array(cols); gapLeft = new Int16Array(cols);
      colData = new Float32Array(cols * 2);   // per column: fall offset, depth
      activeCount = 0; walkers.length = 0;
      introLeft = o.intro && !still && !introDone;
      for (let c = 0; c < cols; c++) {
        if (c < kept) { own[c] = oldOwn[c]; speed[c] = oldSpeed[c]; depth[c] = oldDepth[c]; off[c] = oldOff[c] % rows; }
        else {
          // one number per column: how near it is. Near = faster, clearer, larger, crimson
          depth[c] = rnd();
          own[c] = (o.speed[0] + Math.pow(depth[c], 1.3) * (o.speed[1] - o.speed[0])) * (0.92 + 0.16 * rnd());
          speed[c] = own[c];
          // columns that never fall, and still frames, sit on whole cells: one aligned grid, glyphs sampled sharp
          off[c] = o.speed[1] > 0 ? (still ? Math.floor(rnd() * rows) : rnd() * rows) : 0;
        }
        // lay the column's threads from the bottom of the screen up, so the generator carries on at the top
        // (a column starts either in the air between two threads or part of the way up a thread)
        gapLeft[c] = 0; runLeft[c] = 0;
        if (rnd() < 0.5) gapLeft[c] = Math.floor(rnd() * (o.gap[1] + 1));
        else { nextLevel(c, rnd); const skip = Math.floor(rnd() * runLeft[c]); for (let k = 0; k < skip; k++) nextLevel(c, rnd); }
        const top = wrapRow(-1 - Math.floor(off[c]));
        for (let k = rows - 1; k >= 0; k--) level[wrapRow(top + k) * cols + c] = nextLevel(c, rnd);
      }
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          data[i * 4] = (rnd() * CHARS.length) | 0;
          luck[i] = rnd();
          // the intro lets the field appear from the top down
          const screenRow = wrapRow(r + Math.floor(off[c]));
          born[i] = introLeft ? INTRO_SECONDS * (0.7 * screenRow / rows + 0.3 * Math.random()) : -1;
          data[i * 4 + 1] = born[i] >= 0 ? 0 : restValue(i);
        }
      }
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

    // ----- light: pulses and drops, all of it travelling down -----

    const addWalker = walker => { if (walkers.length < MAX_WALKERS) walkers.push(walker); };

    // A soft pulse slides DOWN one column, through thread and air alike. Nearer columns are picked more often.
    const spawnPulse = () => {
      let c = (Math.random() * grid.cols) | 0;
      for (let tries = 0; tries < 3 && depth[c] < Math.random(); tries++) c = (Math.random() * grid.cols) | 0;
      const length = rand(o.pulseLength[0], o.pulseLength[1]) * grid.cellH;
      addWalker({
        c, y: Math.random() * canvas.height * 0.55,
        life: length, span: length, carry: 0,
        speed: rand(o.pulseSpeed[0], o.pulseSpeed[1]) * grid.cellH,
        after: 0, strength: o.pulseStrength, fade: 1.1, soft: true
      });
    };

    // A click lets a few soft drops of light fall from it, in up to 7 columns under and beside the click
    const spawnDrop = (x, y) => {
      const center = cellAt(x, y);
      if (center < 0) return;
      ignite(center, 1, 0.1, 1.5);
      const c0 = Math.floor(x / grid.cellW);
      for (let dc = -3; dc <= 3; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= grid.cols) continue;
        const weight = 1 - Math.abs(dc) / 4;
        if (dc !== 0 && Math.random() > 0.45 + 0.5 * weight) continue;
        const life = canvas.height * (0.12 + 0.4 * weight * (0.4 + 0.6 * Math.random()));
        addWalker({
          c,
          y: y + (Math.random() - 0.5) * 4 * grid.cellH * (1 - weight),
          life, span: life, carry: 0,
          speed: (300 + Math.random() * 140) * view.ratio,
          after: Math.random() * 0.03,   // all columns start together: no sideways spread
          strength: 0.7 + 0.3 * weight, fade: 1.5, soft: false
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
          const left = clamp(w.life / w.span, 0, 1);
          // a pulse swells in and thins out; a drop starts at full strength and thins out
          const shape = w.soft ? Math.min(1, (1 - left) * 6) * (0.35 + 0.65 * left) : 0.6 + 0.4 * left;
          ignite(i, w.strength * shape, 0.04 + Math.random() * 0.04, w.fade * (0.6 + 0.4 * left));
        }
        if (w.life <= 0) walkers.splice(k, 1);
      }
    };

    const ambient = dt => {
      if (!count) return;
      // now and then a glyph changes
      restCarry += count * o.restRate * o.tempo * dt;
      let changes = Math.min(count, restCarry | 0);
      restCarry -= changes;
      while (changes-- > 0) {
        const i = (Math.random() * count) | 0;
        if (slot[i] < 0) { data[i * 4] = randomGlyph(); dirty = true; }
      }
      if (o.pulseEvery > 0 && Math.random() < (dt * o.tempo) / o.pulseEvery) spawnPulse();
    };

    // Under the lamp the glyphs re-roll now and then, a little more while the pointer moves. No sparks.
    const excite = dt => {
      if (pointer.presence < 0.02 || !count || o.lampRadius <= 0) return;
      const radius = o.lampRadius * view.ratio;
      const c0 = Math.max(0, Math.floor((pointer.sx - radius) / grid.cellW));
      const c1 = Math.min(grid.cols - 1, Math.floor((pointer.sx + radius) / grid.cellW));
      const chance = pointer.presence * (0.5 + 3 * pointer.stir) * dt;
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
    };

    // Light rises fast, holds, then fades; a lit glyph keeps re-rolling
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
      gl.uniform3fv(u.uNearCol, hex(o.theme.near));
      gl.uniform3fv(u.uFarCol, hex(o.theme.far));
      gl.uniform1f(u.uSplit, o.split);
      gl.uniform1f(u.uFarGain, o.farGain);
      gl.uniform1f(u.uFarScale, clamp(o.farScale, 0.3, 1));
      gl.uniform1f(u.uBase, clamp(o.base, 0, 1));
      gl.uniform1f(u.uTime, time);
      gl.uniform1f(u.uFlow, o.flow);
      gl.uniform1f(u.uFlowScale, Math.max(canvas.width, canvas.height) * 0.32);
      gl.uniform1f(u.uHeatGain, o.heatGain);
      gl.uniform2f(u.uLamp, pointer.wx, pointer.wy);
      gl.uniform1f(u.uRadius, o.lampRadius * view.ratio);
      gl.uniform1f(u.uLampLift, o.lampLift);
      gl.uniform1f(u.uLampReveal, o.lampReveal);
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
        for (let c = 0; c < grid.cols; c++) { colData[c * 2] = off[c]; colData[c * 2 + 1] = depth[c]; }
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
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.3 : 0.6)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      const px = pointer.sx, py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.07);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      const moved = Math.hypot(pointer.sx - px, pointer.sy - py) / view.ratio / dt;
      pointer.stir += (clamp(moved / 1400, 0, 1) - pointer.stir) * (1 - Math.exp(-dt / 0.12));
      if (pointer.stir < 0.001) pointer.stir = 0;
      // the lamp eases to the pointer; only a DOWNWARD pointer move pulls the columns
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      pointer.wx += (pointer.x - pointer.wx) * ease;
      pointer.wy += (pointer.y - pointer.wy) * ease;
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, o.dragMax);
      pointer.drag += (down - pointer.drag) * ease;

      fallColumns(dt);
      reveal();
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
      if (pointer.inside && o.click && count) spawnDrop(pointer.x, pointer.y);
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
