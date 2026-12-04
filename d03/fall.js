/* CodeFall, design d03 "One slow beat": a pale, sparse rain of code in violet that falls at credit-roll speed.
 * Once every 14 seconds one soft band of crimson light travels down it, then the fall eases almost to rest and holds.
 * The pointer holds the frame: columns under it stop, a soft light sits there, and a click lets one slow drop of light fall.
 * The hero stays white: there is no tint behind the field. field.css keeps the field clear of the slogan, the form
 * and the robot's own white disc, so the code reads as a quiet frame around the robot.
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone. The only moving value is the
 * per-column offset `off[c]`, it is added to y only, and column speed is clamped to >= 0 (never up).
 * The light band has one position, a y, and that y only grows inside a bar.
 *
 *   const fall = CodeFall.mount(canvas);          // the defaults are the design
 *   fall.set({bar: 20}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const MAX_WALKERS = 24;

  // Units: speeds in cells per second, sizes in CSS px, times in seconds.
  const PRESETS = {
    beat: {
      // the fall
      speed: [0.8, 2],      // each column's own fall speed: 13 to 32 px a second, a credit roll
      response: 3,          // how fast a column's speed follows its target, per second
      slow: 0.4,            // the fall's tempo during the hold (1 = no slowing)
      // the ink
      base: 0.38,           // opacity of a phrase's leading glyph at rest; the tail fades to 40% of it (0.15)
      phrase: [3, 9],       // glyphs in a phrase
      gap: [3, 8],          // empty cells between two phrases (about half of all cells hold ink; today's field: 90%)
      quiet: 0.22,          // share of columns that are mostly empty (their gaps are 2 to 4 times longer)
      restRate: 0.006,      // part of all cells that change glyph per second
      // the beat: one band of light, top to bottom, once a bar
      bar: 14,              // seconds from one beat to the next
      travel: 8.5,          // seconds the light takes to cross; the rest of the bar is the hold
      leadIn: 0.5,          // seconds before the first beat
      bandLead: 0.08,       // the light's leading edge, as a part of the hero's height (a 0.5 s rise)
      bandTrail: 0.42,      // its tail above (a 2.7 s release)
      bandJitter: 3,        // each column meets the light up to this many rows early or late
      lift: 0.65,           // how much the light adds to a glyph's opacity (0.38 becomes 0.63 at the light's core)
      tick: 0.3,            // chance a glyph changes once as the light crosses it
      stillBand: 0.36,      // where the light is held in a still frame, as a part of the height
      // the pointer
      catchRadius: 150,     // columns this close to the pointer brake
      follow: 0.08,         // the pointer's light eases to the pointer, per frame at 60fps
      reach: 0.38,          // radius of that light, as a part of the hero's shorter side (about 310 px on a laptop)
      pointerLift: 0.9,     // how much it adds to a glyph's opacity
      ghost: 0.2,           // opacity of the glyphs it finds in the gaps
      dragMax: 5,           // a downward pointer move pulls nearby columns along, up to this speed
      click: true,
      dropSpeed: [420, 560],// px a second: a click's drop of light
      dropReach: 0.45,      // how far it runs, as a part of the hero's height
      heat: 0.7             // its opacity at full strength
    }
  };

  const COMMON = {
    preset: 'beat',
    theme: 'light',
    fontSize: 12, weight: 500,
    gapX: 1.1,      // extra column gap, in font sizes: columns stand apart, so they read as threads
    lineHeight: 1.3,
    intro: true,
    still: false,   // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,   // how long a tap on a touch screen holds the effect
    dpr: 0          // 0 = min(devicePixelRatio, 2)
  };

  // Enterprise palette only. Colour tells the time: violet at rest, crimson where the light is.
  const THEMES = {
    // on white or #FFF0F5
    light: {rest: '#32006E', light: '#BC0050', gain: 1},
    // on #13002D
    dark: {rest: '#FCE4EC', light: '#FFFFFF', gain: 0.8}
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
uniform sampler2D uState;   // per cell: r glyph, g rest level (0 in a gap), b heat, a ghost level (gaps only)
uniform sampler2D uCols;    // per column: r fall offset in cells, g calm (1 = standing still), b band jitter in px, a band response
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uRestCol;
uniform vec3 uLightCol;
uniform float uBase;
uniform float uTime;
uniform float uBandY;       // the light band's centre, device px from the top
uniform float uBandLead;
uniform float uBandTrail;
uniform float uBandGain;
uniform float uLift;
uniform vec2 uWindow;       // the pointer's light
uniform float uReach;
uniform float uPresence;
uniform float uPointerLift;
uniform float uGhost;
uniform float uHeat;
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
      // everything below is the same across one glyph: it uses the glyph's centre
      vec2 center = vec2((float(col) + 0.5) * uCell.x, (row + column.r + 0.5) * uCell.y);
      float seed = hash(vec2(float(col), float(stateRow)) + 17.0);

      // at rest: a whisper, breathing very slowly per glyph
      float rest = state.g * uBase * (0.9 + 0.1 * sin(uTime * (0.4 + 0.8 * seed) + seed * 40.0));

      // the beat: one band of light on its way down. Below its centre a short rise, above it a long release.
      float d = uBandY + column.b - center.y;
      float band = d < 0.0 ? smoothstep(-uBandLead, 0.0, d) : 1.0 - smoothstep(0.0, uBandTrail, d);
      band = band * band * uBandGain * column.a;

      // the pointer's light; columns it has braked are a little brighter
      float p = (1.0 - smoothstep(uReach * 0.12, uReach, distance(center, uWindow))) * uPresence;
      float alpha = rest * (1.0 + uLift * band + uPointerLift * p * mix(0.7, 1.0, column.g));
      // and it finds the glyphs that sit unseen in the gaps
      alpha += uGhost * state.a * p * p;
      alpha = min(alpha, 0.9);

      // violet at rest, crimson where the light is
      vec3 ink = mix(uRestCol, uLightCol, clamp(max(band, p) * 1.25, 0.0, 1.0));
      float heat = state.b;
      alpha *= 1.0 - heat;
      float hot = heat * uHeat;
      color = vec4((ink * alpha + uLightCol * hot) * coverage, (alpha + hot) * coverage);
    }
  }
  outColor = color;
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const smooth = (lo, hi, v) => { const x = clamp((v - lo) / (hi - lo), 0, 1); return x * x * (3 - 2 * x); };
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  const resolve = options => {
    const preset = PRESETS[options.preset] || PRESETS[COMMON.preset];
    const theme = typeof options.theme === 'object' ? options.theme : THEMES[options.theme] || THEMES.light;
    return Object.assign({}, COMMON, preset, options, {theme});
  };

  // how bright the k-th glyph of a phrase of n is: the leading (lowest) one is full, the tail above it fades
  const taper = (k, n) => 1 - 0.6 * Math.pow(k / Math.max(1, n - 1), 0.8);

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
    g.fillStyle = o.theme.rest;
    for (let x = cw / 2; x < w + cw; x += cw) {
      const wide = Math.random() < o.quiet ? 2 + 2 * Math.random() : 1;
      let y = h + chh * Math.random() * o.gap[1];
      while (y > -chh) {
        const n = Math.round(o.phrase[0] + Math.random() * (o.phrase[1] - o.phrase[0]));
        for (let k = 0; k < n; k++, y -= chh) {
          g.globalAlpha = clamp(o.base * o.theme.gain * taper(k, n), 0, 1);
          g.fillText(CHARS[(Math.random() * CHARS.length) | 0], x, y);
        }
        y -= chh * Math.round((o.gap[0] + Math.random() * (o.gap[1] - o.gap[0])) * wide);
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
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, wx: 0, wy: 0, inside: false, presence: 0, drag: 0, fresh: true};
    const walkers = [];
    const band = {y: -1e6, gain: 0, tempo: 1, last: -1e6};   // the light band, this frame
    let restColor = [0, 0, 0], lightColor = [0, 0, 0];
    let count = 0;
    let data = new Uint8Array(0);
    let heat, peak, hold, fade, delay, level, born, slot, active;
    let off, speed, own, colData;
    // per column: jit = rows it meets the light early or late, voice = how long its gaps are, resp = how much light it takes;
    // run/runLen/inPhrase = where it is in its current phrase or gap
    let jit, voice, resp, run, runLen, inPhrase;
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
    const restValue = (i, appear) => Math.round(level[i] * 255 * (appear === undefined ? 1 : appear));
    // The next cell a column makes. Columns write in phrases: the first glyph made leads (it is the lowest on screen)
    // and is the brightest, the ones after it fade, then comes a gap. Returns the cell's rest level, 0 in a gap.
    const nextLevel = (c, random) => {
      if (run[c] <= 0) {
        inPhrase[c] = inPhrase[c] ? 0 : 1;
        const range = inPhrase[c] ? o.phrase : o.gap;
        run[c] = Math.max(1, Math.round((range[0] + random() * (range[1] - range[0])) * (inPhrase[c] ? 1 : voice[c])));
        runLen[c] = run[c];
      }
      const k = runLen[c] - run[c];
      run[c]--;
      return inPhrase[c] ? taper(k, runLen[c]) : 0;
    };
    // a gap is not empty: about half its cells hold a glyph only the pointer's light can find
    const ghostValue = (lvl, random) => (lvl > 0 || random() > 0.55 ? 0 : Math.round(255 * (0.35 + 0.65 * random())));
    // the cell under a point (device px); the column's offset decides which of its glyphs is there
    const cellAt = (x, y) => {
      const c = Math.floor(x / grid.cellW);
      if (c < 0 || c >= grid.cols || y < 0 || y >= canvas.height) return -1;
      return wrapRow(Math.floor(y / grid.cellH - off[c])) * grid.cols + c;
    };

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

    // A glyph that fell off the bottom comes back in at the top as a new one
    const recycle = (c, r) => {
      const i = r * grid.cols + c;
      if (slot[i] >= 0) release(slot[i]);
      data[i * 4] = randomGlyph();
      level[i] = nextLevel(c, Math.random);
      born[i] = -1;
      data[i * 4 + 1] = restValue(i);
      data[i * 4 + 3] = ghostValue(level[i], Math.random);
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
      const oldOff = off, oldOwn = own, oldSpeed = speed, oldJit = jit, oldVoice = voice, oldResp = resp;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; count = n;
      data = new Uint8Array(n * 4);
      heat = new Float32Array(n); peak = new Float32Array(n); hold = new Float32Array(n); fade = new Float32Array(n);
      delay = new Float32Array(n); level = new Float32Array(n);
      born = new Float32Array(n); slot = new Int32Array(n).fill(-1); active = new Int32Array(n);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols);
      jit = new Float32Array(cols); voice = new Float32Array(cols); resp = new Float32Array(cols);
      run = new Int16Array(cols); runLen = new Int16Array(cols); inPhrase = new Uint8Array(cols);
      colData = new Float32Array(cols * 4);
      activeCount = 0; walkers.length = 0;
      introLeft = o.intro && !still && !introDone;
      for (let c = 0; c < cols; c++) {
        if (c < kept) {
          own[c] = oldOwn[c]; speed[c] = oldSpeed[c]; off[c] = oldOff[c] % rows;
          jit[c] = oldJit[c]; voice[c] = oldVoice[c]; resp[c] = oldResp[c];
        } else {
          own[c] = o.speed[0] + rnd() * (o.speed[1] - o.speed[0]);
          speed[c] = own[c];
          // columns that never fall, and still frames, sit on whole cells: one aligned grid, glyphs sampled sharp
          off[c] = o.speed[1] > 0 ? (still ? Math.floor(rnd() * rows) : rnd() * rows) : 0;
          jit[c] = (rnd() * 2 - 1) * o.bandJitter;
          voice[c] = rnd() < o.quiet ? 2 + 2 * rnd() : 1;
          resp[c] = 0.45 + 0.55 * rnd();
        }
        // start somewhere inside a gap, then make the column's cells in the order they would have come in:
        // the lowest on screen first, the one at the top edge last
        inPhrase[c] = 1; run[c] = 0;
        nextLevel(c, rnd);
        run[c] = Math.floor((run[c] + 1) * rnd());
        const top = wrapRow(-1 - Math.floor(off[c]));
        for (let k = rows - 1; k >= 0; k--) {
          const i = wrapRow(top + k) * cols + c;
          level[i] = nextLevel(c, rnd);
          data[i * 4] = (rnd() * CHARS.length) | 0;
          data[i * 4 + 3] = ghostValue(level[i], rnd);
          // the intro fills the field from the top down, with no sparks
          born[i] = introLeft ? 0.15 + 1.5 * k / rows + 0.5 * Math.random() ** 1.3 : -1;
          data[i * 4 + 1] = born[i] >= 0 ? 0 : restValue(i);
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      dirty = false;
    };

    const syncTheme = () => {
      restColor = hex(o.theme.rest);
      lightColor = hex(o.theme.light);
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

    // ----- the beat: one band of light a bar, travelling down, then a hold -----

    // where the light is at second t, and how fast the field falls (it eases almost to rest once the light has left)
    const beatAt = t => {
      const s = t - o.leadIn;
      if (s < 0 || o.bar <= 0 || o.travel <= 0) { band.y = -1e6; band.gain = 0; band.tempo = 1; return; }
      const phase = s % o.bar;
      const k = phase / o.travel;
      band.y = (-0.06 + 1.3 * Math.min(k, 1)) * canvas.height;   // only ever grows inside a bar: the light goes down
      band.gain = k < 1 ? smooth(0, 0.1, k) * (1 - smooth(0.72, 1, k)) : 0;
      const slowing = smooth(o.travel - 1.5, o.travel + 1, phase) * (1 - smooth(o.bar - 1.6, o.bar, phase));
      band.tempo = 1 - (1 - o.slow) * slowing;
    };

    // as the light's centre crosses a glyph, the glyph may change once: the code is read as the light passes
    const tick = () => {
      const y0 = band.last, y1 = band.y;
      band.last = y1;
      if (y1 <= y0 || band.gain < 0.2 || o.tick <= 0 || !count) return;
      for (let c = 0; c < grid.cols; c++) {
        const shift = jit[c] * grid.cellH;
        if (Math.floor((y0 + shift) / grid.cellH) === Math.floor((y1 + shift) / grid.cellH) || Math.random() > o.tick) continue;
        const i = cellAt((c + 0.5) * grid.cellW, y1 + shift);
        if (i >= 0 && level[i] > 0 && slot[i] < 0) { data[i * 4] = randomGlyph(); dirty = true; }
      }
    };

    const addWalker = walker => { if (walkers.length < MAX_WALKERS) walkers.push(walker); };

    // A click lets one slow drop of light run DOWN from the pointer, in its column and the two beside it
    const spawnDrop = (x, y) => {
      const center = cellAt(x, y);
      if (center < 0) return;
      ignite(center, 0.9, 0.12, 1.6);
      const c0 = Math.floor(x / grid.cellW);
      for (let dc = -1; dc <= 1; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= grid.cols) continue;
        const main = dc === 0;
        const life = canvas.height * o.dropReach * (main ? 1 : 0.35 + 0.3 * Math.random());
        addWalker({
          c, y, life, span: life, carry: 0,
          power: main ? 0.9 : 0.4,
          speed: (o.dropSpeed[0] + Math.random() * (o.dropSpeed[1] - o.dropSpeed[0])) * view.ratio * (main ? 1 : 0.8),
          after: 0   // all three start together: no sideways spread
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
          ignite(i, w.power * (0.3 + 0.7 * left), 0.05, 1 + 0.6 * left);
        }
        if (w.life <= 0) walkers.splice(k, 1);
      }
    };

    // now and then one glyph quietly changes
    const ambient = dt => {
      if (!count) return;
      restCarry += count * o.restRate * dt;
      let changes = Math.min(count, restCarry | 0);
      restCarry -= changes;
      while (changes-- > 0) {
        const i = (Math.random() * count) | 0;
        if (slot[i] < 0) { data[i * 4] = randomGlyph(); dirty = true; }
      }
    };

    // Heat (a click's drop) rises fast, holds, then fades slowly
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
        const appear = smoother(age / 0.7);
        data[i * 4 + 1] = restValue(i, appear);
        if (appear >= 1) born[i] = -1; else pending = true;
      }
      dirty = true;
      if (!pending) { introLeft = false; introDone = true; }
    };

    // ----- the columns -----

    const fallColumns = dt => {
      const maxSpeed = o.speed[1];
      const response = 1 - Math.exp(-o.response * dt);
      const reachX = o.catchRadius * view.ratio;
      const caughtOn = pointer.inside && reachX > 0;
      for (let c = 0; c < grid.cols; c++) {
        // the whole field shares one tempo: it eases almost to rest in the hold after the light
        let target = own[c] * band.tempo;
        if (caughtOn) {
          // near the pointer a column takes the pointer's downward speed: it stops when the pointer rests
          const near = 1 - clamp(Math.abs((c + 0.5) * grid.cellW - pointer.sx) / reachX, 0, 1);
          target += (pointer.drag - target) * near * near * (3 - 2 * near);
        }
        // never below zero: a column can stop, it cannot run upward
        speed[c] = Math.max(0, speed[c] + (target - speed[c]) * response);
        const before = Math.floor(off[c]);
        off[c] += speed[c] * dt;
        const after = Math.floor(off[c]);
        for (let step = before + 1; step <= after; step++) recycle(c, wrapRow(-1 - step));
        if (off[c] >= grid.rows) off[c] -= grid.rows;
        colData[c * 4] = off[c];
        colData[c * 4 + 1] = maxSpeed > 0 ? 1 - clamp(speed[c] / maxSpeed, 0, 1) : 1;
        colData[c * 4 + 2] = jit[c] * grid.cellH;
        colData[c * 4 + 3] = resp[c];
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
      gl.uniform3fv(u.uRestCol, restColor);
      gl.uniform3fv(u.uLightCol, lightColor);
      gl.uniform1f(u.uBase, clamp(o.base * o.theme.gain, 0, 1));
      gl.uniform1f(u.uTime, time);
      gl.uniform1f(u.uBandY, band.y);
      gl.uniform1f(u.uBandLead, Math.max(1, o.bandLead * canvas.height));
      gl.uniform1f(u.uBandTrail, Math.max(1, o.bandTrail * canvas.height));
      gl.uniform1f(u.uBandGain, band.gain);
      gl.uniform1f(u.uLift, o.lift);
      gl.uniform2f(u.uWindow, pointer.wx, pointer.wy);
      gl.uniform1f(u.uReach, Math.max(1, o.reach * Math.min(canvas.width, canvas.height)));
      gl.uniform1f(u.uPresence, pointer.presence);
      gl.uniform1f(u.uPointerLift, o.pointerLift);
      gl.uniform1f(u.uGhost, o.ghost);
      gl.uniform1f(u.uHeat, o.heat);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const frame = now => {
      raf = 0;
      if (!alive || lost) return;
      if (resizePending) { resizePending = false; applyResize(); }
      if (!grid.cols) return;
      if (still) {
        // one frame, nothing moving: the light is held part of the way down
        for (let c = 0; c < grid.cols; c++) {
          colData[c * 4] = off[c]; colData[c * 4 + 1] = 1; colData[c * 4 + 2] = jit[c] * grid.cellH; colData[c * 4 + 3] = resp[c];
        }
        band.y = o.stillBand * canvas.height; band.gain = 0.85; band.tempo = 1;
        draw();
        return;
      }
      if (!visible || document.hidden) return;
      const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      clock += dt;
      time += dt;

      const goal = pointer.inside ? 1 : 0;
      // the pointer's light comes up gently and lets go slowly
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.3 : 0.8)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      const py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.07);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      // the window eases to the pointer; only a DOWNWARD pointer move drags the columns
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      pointer.wx += (pointer.x - pointer.wx) * ease;
      pointer.wy += (pointer.y - pointer.wy) * ease;
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, o.dragMax);
      pointer.drag += (down - pointer.drag) * ease;

      beatAt(clock);
      fallColumns(dt);
      reveal();
      ambient(dt);
      tick();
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
    syncTheme();
    resize();

    return {
      // change any setting; the field is rebuilt
      set(next) {
        asked = Object.assign({}, asked, next);
        o = resolve(asked);
        still = prefersStill || o.still;
        syncTheme();
        restart = true; introDone = false; clock = 0; band.last = -1e6;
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
