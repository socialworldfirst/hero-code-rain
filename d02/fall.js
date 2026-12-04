/* CodeFall, "Banknote watermark" (designer d02), second pass.
 *
 * The code is printed into the paper, not projected onto it. It is set as 10px microtype in ledger columns
 * (ragged lines, word spaces, a clear gutter) in a two-ink tint that runs violet at the top to crimson at the foot.
 * Each column drifts straight down like slow paper tape; now and then a soft wash of deeper ink slides down one of them.
 * Rest the pointer on it and the watermark comes up as if held to the light (deeper ink, half way to plum), and the
 * column under it stops to be read. A click lets one wash go from the pointer straight down.
 * The canvas draws ink only, never a background: the paper stays the page's own white (see field.css).
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone. The only moving values are a
 * column's offset and the head of its wash; both are added to y only and both only ever grow (never up).
 *
 *   const fall = CodeFall.mount(canvas);            // the design is the defaults
 *   fall.set({preset: 'whisper'}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 1.2;   // the sheet is printed line by line from the top
  const INTRO_FADE = 0.5;

  // Units: speeds in cells per second, sizes in CSS px, times in seconds, ink as opacity 0..1.
  const PRESETS = {
    watermark: {
      speed: [0.6, 1.5],     // each ledger column's own drift (the old field ran 1.2 to 5 on cells twice as tall)
      response: 3.5,         // how fast a column's speed follows its target, per second
      catchRadius: 110,      // columns this close to the pointer slow down; the one under it stops
      follow: 0.08,          // the light eases to the pointer, per frame at 60fps
      base: 0.22,            // resting ink
      coarseGain: 1.3,       // on 1x screens hairline strokes lose ink: print a little heavier there
      flow: 0.5,             // 0..1 how unevenly the paper takes the ink (slow, drifting down)
      galley: [4, 10],       // a ledger column is this many characters wide, then one empty gutter
      blankLine: 0.12,       // part of the lines left empty
      fullLine: 0.5,         // part of the lines set to the full measure; the rest stop short (ragged right)
      wordSpace: 0.14,       // part of the characters left out inside a line
      washInk: 0.13,         // ink a wash adds at its head
      washEvery: [5, 22],    // seconds between two washes in one column
      washSpeed: [4.5, 7],   // how fast a wash slides down, on top of the column's own drift
      washLength: [12, 24],  // the soft tail above the head, in lines
      reprint: 0.5,          // part of the characters the head of a wash sets anew
      lens: 210,             // radius of the light under the pointer
      lensInk: 0.5,          // ink at its centre
      click: true            // a click lets one wash go, from the pointer down
    },
    // the same sheet with nothing passing through it
    whisper: {
      speed: [0.4, 1], response: 3.5, catchRadius: 110, follow: 0.08, base: 0.16, coarseGain: 1.3, flow: 0.5,
      galley: [4, 10], blankLine: 0.16, fullLine: 0.45, wordSpace: 0.16,
      washInk: 0, washEvery: [5, 22], washSpeed: [4.5, 7], washLength: [12, 24], reprint: 0,
      lens: 190, lensInk: 0.44, click: false
    }
  };

  const COMMON = {
    preset: 'watermark',
    theme: 'light',
    fontSize: 10, weight: 500,
    gapX: 0.34,     // extra column gap, in font sizes
    lineHeight: 1.4,
    tempo: 1,       // overall speed
    intro: true,
    still: false,   // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,   // how long a tap on a touch screen holds the light
    dpr: 0          // 0 = min(devicePixelRatio, 2)
  };

  // Enterprise palette only: violet #32006E, crimson #BC0050, plum #13002D, pink #FCE4EC, white.
  // top and foot are the two inks of the split fountain; deep is what they darken to under the light.
  const THEMES = {
    // on white or #FFF0F5. Violet is the darker ink, so it is printed a little lighter (topGain).
    light: {top: '#32006E', foot: '#BC0050', deep: '#13002D', gain: 1, topGain: 0.82},
    // on #13002D
    dark: {top: '#FCE4EC', foot: '#BC0050', deep: '#FFFFFF', gain: 1.5, topGain: 0.9}
  };

  const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAtlas;        // the glyphs
uniform sampler2D uState;        // per cell: r glyph, g ink level (0 = nothing printed here)
uniform highp sampler2D uCols;   // row 0, per column: r fall offset in cells, g calm (1 = standing still),
                                 //                    b head of its wash in screen lines, a power of the wash
                                 // row 1, per column: r screen line the wash started on, g its length in lines
uniform vec2 uRes;               // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uInk[3];            // top ink, foot ink, deep ink
uniform float uBase;
uniform float uTopGain;
uniform float uTime;
uniform float uFlow;
uniform float uFlowScale;
uniform float uWashInk;
uniform vec2 uLight;             // the light under the pointer, device px from the top left
uniform float uLens;
uniform float uLensInk;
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
    vec4 column = texelFetch(uCols, ivec2(col, 0), 0);
    vec4 wash = texelFetch(uCols, ivec2(col, 1), 0);
    // the column's glyphs, slid DOWN by its offset (rows wrap around)
    float y = frag.y / uCell.y - column.r;
    float row = floor(y);
    int stateRow = min(int(mod(row, float(uGrid.y))), uGrid.y - 1);
    vec4 state = texelFetch(uState, ivec2(col, stateRow), 0);
    int glyph = int(state.r * 255.0 + 0.5);
    vec2 inCell = vec2(frag.x - float(col) * uCell.x, (y - row) * uCell.y);
    vec2 texel = vec2(float(glyph % uAtlasColumns), float(glyph / uAtlasColumns)) * uAtlasCell + uPad + inCell;
    float coverage = texture(uAtlas, texel / uAtlasSize).a;
    if (coverage > 0.0 && state.g > 0.0) {
      // everything below is the same across one glyph: it uses the glyph's centre
      vec2 center = vec2((float(col) + 0.5) * uCell.x, (row + column.r + 0.5) * uCell.y);
      float line = center.y / uCell.y;
      float printed = smoothstep(0.0, 0.5, state.g);

      // split fountain: one ink at the top of the sheet, the other at the foot, blended down the page
      float grade = smoothstep(0.06, 0.86, center.y / uRes.y);
      vec3 ink = mix(uInk[0], uInk[1], grade);
      float level = state.g * uBase * mix(uTopGain, 1.0, grade);

      // the paper takes the ink a little unevenly; the unevenness drifts straight down
      if (uFlow > 0.0) {
        vec2 p = center / uFlowScale;
        float n = 0.65 * noise(p - vec2(0.0, uTime * 0.03)) + 0.35 * noise(p * 2.03 - vec2(7.3, uTime * 0.05));
        level *= mix(1.0, 0.62 + 0.62 * smoothstep(0.2, 0.8, n), uFlow);
      }

      // a wash of deeper ink sliding down this column: fullest at its head, a long soft tail above it
      if (column.a > 0.0) {
        float behind = column.b - line;
        float tail = clamp(1.0 - behind / max(wash.g, 1.0), 0.0, 1.0);
        float amount = tail * tail * smoothstep(-1.5, 0.5, behind) * smoothstep(wash.r - 0.5, wash.r + 2.5, line);
        level += column.a * amount * uWashInk * printed;
      }

      // held to the light: under the pointer the watermark comes up, darkest where the column stands still
      float d = clamp(1.0 - distance(center, uLight) / uLens, 0.0, 1.0);
      float light = d * d * (3.0 - 2.0 * d) * uPresence;
      float lit = uLensInk * (0.72 + 0.28 * column.g) * (0.55 + 0.45 * state.g);
      level = mix(level, max(level, lit), light * printed);
      ink = mix(ink, uInk[2], 0.5 * light);

      level = min(level, 1.0);
      color = vec4(ink * level * coverage, level * coverage);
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

  // how many characters one line of a ledger column holds
  const lineLength = (o, width, random) => {
    if (random() < o.blankLine) return 0;
    return random() < o.fullLine ? width : 2 + Math.floor(random() * (width - 1));
  };

  // Browsers without WebGL2: the resting sheet, drawn once (the same picture on every load)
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
    let s = 1;
    const random = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
    const top = hex(o.theme.top), foot = hex(o.theme.foot);
    const base = o.base * o.theme.gain * (ratio < 1.5 ? o.coarseGain : 1);
    for (let x = 0; x < w;) {
      const width = o.galley[0] + Math.floor(random() * (o.galley[1] - o.galley[0] + 1));
      for (let y = chh / 2; y < h + chh; y += chh) {
        const length = lineLength(o, width, random);
        const t = smoother((y / h - 0.06) / 0.8);
        g.fillStyle = `rgb(${top.map((v, i) => Math.round((v + (foot[i] - v) * t) * 255)).join(',')})`;
        for (let k = 0; k < width; k++) {
          const glyph = CHARS[(random() * CHARS.length) | 0];
          const amount = 0.68 + 0.32 * random();
          if (k >= length || (k > 0 && random() < o.wordSpace)) continue;
          g.globalAlpha = clamp(base * amount * (o.theme.topGain + (1 - o.theme.topGain) * t), 0, 1);
          g.fillText(glyph, x + (k + 0.5) * cw, y);
        }
      }
      x += (width + 1) * cw;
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
    // x, y: where the pointer is. sx, sy: smoothed. wx, wy: the light's centre. drag: its downward speed in cells/s.
    // press: a click deepens the light for a moment
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, wx: 0, wy: 0, inside: false, presence: 0, drag: 0, press: 0, fresh: true};
    // A galley is one ledger column: a block of character columns that share one offset and one speed, so its lines
    // stay lines. c0..c1 hold type, the column at c1 is its gutter, end = c1 + 1.
    const galleys = [];
    const inkData = new Float32Array(9);
    let count = 0;
    let data = new Uint8Array(0);
    let level, born, colData;
    let washes = 0;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0, time = 0;
    let dirty = true, raf = 0, last = 0, visible = true, alive = true, resizePending = true, tapTimer = 0;
    let typeKey = '';

    const randomGlyph = () => (Math.random() * CHARS.length) | 0;
    const wrapRow = r => ((r % grid.rows) + grid.rows) % grid.rows;

    // Set one line of a galley: flush left, ragged right, with word spaces. The gutter stays empty.
    const setLine = (g, r, random) => {
      const length = lineLength(o, g.c1 - g.c0, random);
      const lastCol = Math.min(g.end, grid.cols);
      for (let c = g.c0; c < lastCol; c++) {
        const i = r * grid.cols + c, k = c - g.c0;
        const glyph = (random() * CHARS.length) | 0;
        const amount = 0.68 + 0.32 * random();
        const space = random() < o.wordSpace;
        const on = k < length && (k === 0 || !space);
        data[i * 4] = glyph;
        level[i] = on ? amount : 0;
        born[i] = -1;
        data[i * 4 + 1] = Math.round(level[i] * 255);
      }
    };

    const startWash = (g, head, power, from, pace) => {
      g.head = head; g.power = power; g.from = from; g.pace = pace;
      g.length = rand(o.washLength[0], o.washLength[1]);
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
      // one spare row: a line is set anew while it sits just above the top edge
      const rows = Math.ceil(canvas.height / grid.cellH) + 1;
      const n = cols * rows;
      // a resize keeps the galleys it already has (no jump, no replayed intro); a still frame is always set from scratch
      const fresh = restart || still || !galleys.length;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; count = n;
      data = new Uint8Array(n * 4);
      level = new Float32Array(n);
      born = new Float32Array(n).fill(-1);
      colData = new Float32Array(cols * 8);
      if (fresh) galleys.length = 0;
      while (galleys.length && galleys[galleys.length - 1].c0 >= cols) galleys.pop();
      for (let k = 0; k < galleys.length; k++) galleys[k].off %= rows;
      let next = galleys.length ? galleys[galleys.length - 1].end : 0;
      while (next < cols) {
        const width = o.galley[0] + Math.floor(rnd() * (o.galley[1] - o.galley[0] + 1));
        const own = o.speed[0] + rnd() * (o.speed[1] - o.speed[0]);
        const start = rnd() * rows;
        const g = {
          c0: next, c1: next + width, end: next + width + 1,
          own, speed: own,
          // columns that never fall, and still frames, sit on whole cells: one aligned grid, glyphs sampled sharp
          off: o.speed[1] > 0 ? (still ? Math.floor(start) : start) : 0,
          head: 0, power: 0, from: -1000, length: 1, pace: 0, wait: 0
        };
        // some columns begin with a wash already on its way down, so the sheet is never empty of them
        const chance = rnd(), where = rnd(), power = rnd(), length = rnd();
        if (o.washInk > 0 && chance < 0.36) {
          g.power = 0.55 + 0.45 * power;
          g.head = where * (rows + o.washLength[0]);
          g.length = o.washLength[0] + length * (o.washLength[1] - o.washLength[0]);
          g.pace = o.washSpeed[0] + power * (o.washSpeed[1] - o.washSpeed[0]);
        } else {
          g.wait = where * o.washEvery[1];
        }
        galleys.push(g);
        next = g.end;
      }
      introLeft = o.intro && !still && !introDone;
      for (let k = 0; k < galleys.length; k++) {
        const g = galleys[k];
        const lastCol = Math.min(g.end, cols);
        for (let r = 0; r < rows; r++) {
          setLine(g, r, rnd);
          if (!introLeft) continue;
          // the intro prints the sheet line by line from the top
          const screenRow = wrapRow(r + Math.floor(g.off));
          const at = clock + INTRO_SECONDS * (0.6 * screenRow / rows + 0.4 * Math.random());
          for (let c = g.c0; c < lastCol; c++) {
            const i = r * cols + c;
            born[i] = at;
            data[i * 4 + 1] = 0;
          }
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      dirty = false;
    };

    const syncTheme = () => {
      const t = o.theme;
      inkData.set(hex(t.top), 0);
      inkData.set(hex(t.foot), 3);
      inkData.set(hex(t.deep), 6);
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

    // what the shader needs to know about one galley, written to each of its columns
    const writeColumns = (g, calm) => {
      const lastCol = Math.min(g.end, grid.cols);
      for (let c = g.c0; c < lastCol; c++) {
        const a = c * 4, b = (grid.cols + c) * 4;
        colData[a] = g.off; colData[a + 1] = calm; colData[a + 2] = g.head; colData[a + 3] = g.power;
        colData[b] = g.from; colData[b + 1] = g.length;
      }
    };

    // A click lets a wash go from the pointer DOWN the column under it, and a fainter one in each neighbour.
    // They all start on the same line at the same moment: nothing spreads sideways.
    const dropWash = (x, y) => {
      const c = Math.floor(x / grid.cellW);
      const line = y / grid.cellH;
      for (let k = 0; k < galleys.length; k++) {
        const g = galleys[k];
        if (c < g.c0 || c >= g.end) continue;
        for (let j = Math.max(0, k - 1); j <= Math.min(galleys.length - 1, k + 1); j++) {
          startWash(galleys[j], line, j === k ? 1.7 : 0.8, line, o.washSpeed[1] * (j === k ? 2 : 1.6));
        }
        return;
      }
    };

    // ----- the ledger columns: each drifts down as one block; a wash slides down it now and then -----

    const fallGalleys = dt => {
      const maxSpeed = Math.max(o.speed[1], 0.001);
      const response = 1 - Math.exp(-o.response * dt);
      const reach = o.catchRadius * view.ratio;
      const caught = pointer.inside && reach > 0;
      washes = 0;
      for (let k = 0; k < galleys.length; k++) {
        const g = galleys[k];
        if (g.c0 >= grid.cols) break;
        let target = g.own;
        if (caught) {
          // near the pointer a galley takes the pointer's downward speed: it stops when the pointer rests on it
          const gap = Math.max(g.c0 * grid.cellW - pointer.sx, pointer.sx - g.c1 * grid.cellW, 0);
          const near = 1 - clamp(gap / reach, 0, 1);
          target += (pointer.drag - g.own) * near * near * (3 - 2 * near);
        }
        // never below zero: a galley can stop, it cannot run upward
        g.speed = Math.max(0, g.speed + (target - g.speed) * response);
        const offBefore = g.off;
        const before = Math.floor(g.off);
        g.off += g.speed * dt;
        const after = Math.floor(g.off);
        // a line that fell off the bottom comes back in at the top as a new one
        for (let step = before + 1; step <= after; step++) { setLine(g, wrapRow(-1 - step), Math.random); dirty = true; }

        if (g.power > 0) {
          washes++;
          // the head moves down the screen faster than the type, so it passes over the lines one by one
          const was = Math.floor(g.head - offBefore);
          g.head += (g.pace + g.speed) * dt;
          const now = Math.floor(g.head - g.off);
          if (o.reprint > 0 && g.head >= 0 && g.head < grid.rows && now - was < 4) {
            const lastCol = Math.min(g.c1, grid.cols);
            for (let row = was + 1; row <= now; row++) {
              const r = wrapRow(row);
              for (let c = g.c0; c < lastCol; c++) {
                const i = r * grid.cols + c;
                if (level[i] > 0 && Math.random() < o.reprint) { data[i * 4] = randomGlyph(); dirty = true; }
              }
            }
          }
          if (g.head - g.length > grid.rows) { g.power = 0; g.wait = rand(o.washEvery[0], o.washEvery[1]); }
        } else if (o.washInk > 0) {
          g.wait -= dt;
          if (g.wait <= 0) startWash(g, -1, rand(0.55, 1), -1000, rand(o.washSpeed[0], o.washSpeed[1]));
        }

        if (g.off >= grid.rows) g.off -= grid.rows;
        writeColumns(g, 1 - clamp(g.speed / maxSpeed, 0, 1));
      }
    };

    // the intro: lines come up in the order they were given, top first
    const reveal = () => {
      if (!introLeft) return;
      let pending = false;
      for (let i = 0; i < count; i++) {
        const t = born[i];
        if (t < 0) continue;
        const age = clock - t;
        if (age < 0) { pending = true; continue; }
        const appear = smoother(age / INTRO_FADE);
        data[i * 4 + 1] = Math.round(level[i] * 255 * appear);
        if (appear >= 1) born[i] = -1; else pending = true;
      }
      dirty = true;
      if (!pending) { introLeft = false; introDone = true; }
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
      const coarse = view.ratio < 1.5 ? o.coarseGain : 1;
      gl.uniform1f(u.uBase, clamp(o.base * o.theme.gain * coarse, 0, 1));
      gl.uniform1f(u.uTopGain, o.theme.topGain);
      gl.uniform1f(u.uTime, time);
      gl.uniform1f(u.uFlow, o.flow);
      gl.uniform1f(u.uFlowScale, Math.max(canvas.width, canvas.height) * 0.32);
      gl.uniform1f(u.uWashInk, o.washInk * o.theme.gain * coarse);
      gl.uniform2f(u.uLight, pointer.wx, pointer.wy);
      gl.uniform1f(u.uLens, Math.max(1, o.lens * view.ratio));
      gl.uniform1f(u.uLensInk, clamp(o.lensInk * o.theme.gain * (1 + 0.35 * pointer.press), 0, 1));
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
        for (let k = 0; k < galleys.length; k++) writeColumns(galleys[k], 1);
        draw();
        return;
      }
      if (!visible || document.hidden) return;
      const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      clock += dt;
      time += dt * o.tempo;

      // presence fades the light in and out
      const goal = pointer.inside ? 1 : 0;
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.3 : 0.6)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      pointer.press *= Math.exp(-dt / 0.5);
      if (pointer.press < 0.002) pointer.press = 0;
      const py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.07);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      // the light eases to the pointer; only a DOWNWARD pointer move drags the columns
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      pointer.wx += (pointer.x - pointer.wx) * ease;
      pointer.wy += (pointer.y - pointer.wy) * ease;
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, 12);
      pointer.drag += (down - pointer.drag) * ease;

      fallGalleys(dt * o.tempo);
      reveal();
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
      if (pointer.inside && o.click && count) { pointer.press = 1; dropWash(pointer.x, pointer.y); }
      wake();
    };
    // a finger can't hover: the light holds for a moment after it lifts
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
      info: () => {
        let slow = Infinity, fast = 0;
        for (let k = 0; k < galleys.length; k++) { slow = Math.min(slow, galleys[k].speed); fast = Math.max(fast, galleys[k].speed); }
        return {gl: true, cols: grid.cols, rows: grid.rows, cell: [grid.cellW, grid.cellH], ratio: view.ratio,
          still, active: washes, galleys: galleys.length, speeds: galleys.length ? [slow, fast] : [0, 0]};
      }
    };
  }

  root.CodeFall = {mount, PRESETS, THEMES, CHARS};
})(window);
