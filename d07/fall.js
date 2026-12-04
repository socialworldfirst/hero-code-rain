/* CodeFall, design d07 "Silk threads": the code hangs behind the hero like fine silk threads on a white ground,
 * in one ink (crimson #BC0050 at low opacity). Each column is one thread: a still hairline, one CSS px wide, with
 * short phrases of code strung on it like beads. The hairline shows in the gaps between phrases and is cut where a
 * glyph sits. Threads sit at different depths (far ones smaller, paler, softer, slower, their hairline almost gone)
 * and end at different heights, like a fringe. The only event is light: it slides down a thread now and then, and
 * it pools softly under the pointer, where the threads stand still.
 *
 * Everything moves straight down or stands still: a glyph's x comes from its column index alone, the only moving
 * value is the per-column offset off[c], it is added to y only, and column speed is clamped to >= 0 (never up).
 * The hairlines do not move at all; light on them travels down only.
 *
 *   const fall = CodeFall.mount(canvas);          // the defaults are the design
 *   fall.set({base: 0.3}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 1.8;
  const MAX_WALKERS = 24;

  // Units: speeds in cells per second, sizes in CSS px, times in seconds, opacities 0..1.
  const PRESETS = {
    silk: {
      // the threads
      speed: [0.45, 1.9],   // fall speed: far threads at the low end, near threads at the high end
      base: 0.44,           // opacity of the lowest glyph of a phrase on a near thread; everything else is less
      line: 0.12,           // opacity of the hairline of a near thread (about the page's own pale pink rules)
      lineFar: 0.12,        // a far thread's hairline keeps this share of it: almost gone
      farScale: 0.76,       // a far thread's glyphs are drawn at 76% size
      farAlpha: 0.5,        // and at half the opacity
      farBlur: 0.8,         // and out of focus by this many px
      fringe: [0.58, 0.07], // threads end between 58% and 100% of the height; each fades out over 7% of it
      restRate: 0.004,      // part of all glyphs that change per second (a quiet sign of life)
      // the light
      fold: 0.8,            // slow drapes of light and shade drifting down, 0..1
      glint: 0.22,          // opacity added where light slides down a thread
      glintShare: 0.3,      // part of the threads that carry light at all
      glintSpeed: 6,        // how fast it slides down
      glintTail: 11,        // cells of fading trail above it
      // the pointer: a pool of light. Threads under it stand still so they can be read
      lightRadius: 300,     // wide and soft: a light, not a spotlight
      lightGain: 0.36,      // opacity added to the glyphs at the centre of the pool
      lightLine: 1.6,       // and the hairlines there catch the light: up to 1 + this, times their own opacity
      follow: 0.07,         // the pool eases to the pointer, per frame at 60fps
      catchRadius: 200,     // threads this close to the pointer brake
      response: 3,          // how fast a thread's speed follows its target, per second
      dragMax: 8,           // a downward stroke of the pointer pulls threads down, up to this speed
      // a click lets one drop of light fall from the pointer down a few threads
      click: true,
      drop: 0.62,           // its opacity
      dropSpeed: 300        // px per second: slow enough to watch it fall
    }
  };

  const COMMON = {
    preset: 'silk',
    theme: 'light',
    fontSize: 12, fontSizeSmall: 11,   // small = heroes narrower than 640px
    weight: 500,
    gapX: 0.95,     // extra column gap, in font sizes: wide
    lineHeight: 1.25, // and tight, so each column reads as one thread
    tempo: 1,       // overall speed of the light
    intro: true,
    still: false,   // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,   // how long a tap on a touch screen holds the pool of light
    dpr: 0          // 0 = min(devicePixelRatio, 2)
  };

  // One ink per ground. Enterprise palette only: crimson #BC0050 on white, pale pink #FCE4EC on plum.
  const THEMES = {
    light: {ink: '#BC0050', gain: 1},
    dark: {ink: '#FCE4EC', gain: 1.1}
  };

  // a thread is made of phrases (2 to 13 glyphs) and gaps (3 to 22 cells, where the hairline shows); a full
  // thread (1) has long phrases and short gaps. About 4 cells in 10 carry a glyph
  const phraseLength = (on, fullness, r) => (on ? 2 + Math.floor(r * (3 + 9 * fullness)) : 3 + Math.floor(r * (6 + 14 * (1 - fullness))));
  // a far thread's hairline is almost gone, a near one's is full
  const lineLevel = (z, far) => far + (1 - far) * Math.pow(z, 1.3);
  // 1 at the lowest glyph of a phrase, feathering to 0.36 at its top
  const phraseLevel = (k, span) => 1 - 0.64 * Math.pow(k / Math.max(1, span - 1), 0.8);

  const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAtlas;   // the glyphs
uniform sampler2D uState;   // per cell: r glyph, g level along its phrase (0 = a gap), b heat (the click drop)
uniform sampler2D uCols;    // per column: r fall offset in cells, g depth (0 far, 1 near)
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uInk;
uniform float uBase;
uniform float uTime;
uniform vec3 uPlane;        // the far plane: glyph scale, opacity, blur in device px
uniform vec3 uLine;         // the hairline: opacity on a near thread, share of it on a far one, width in device px
uniform float uLineLight;   // how much the hairlines gain in the pool of light
uniform float uLet;         // how far down the hairlines have been let: 0 at the start of the intro, 1 after it
uniform float uFold;
uniform float uFoldScale;
uniform vec4 uGlint;        // opacity, share of threads, speed in cells per second, tail in cells
uniform vec2 uFringe;       // where the shortest thread ends, and how long each fades (parts of the height)
uniform vec2 uLight;        // the pool of light at the pointer
uniform float uLightRadius;
uniform float uLightGain;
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

float ink(vec2 texel) {
  return textureLod(uAtlas, texel / uAtlasSize, 0.0).a;
}

// drapes: tall soft folds of light and shade, drifting straight down. 0.5 in the shade, 1.3 in the light
float drape(vec2 at) {
  vec2 p = vec2(at.x / (uFoldScale * 0.42), at.y / (uFoldScale * 1.9) - uTime * 0.018);
  float n = 0.7 * noise(p) + 0.3 * noise(p * vec2(2.1, 1.3) + vec2(7.3, 0.0));
  return mix(1.0, 0.5 + 0.8 * smoothstep(0.22, 0.78, n), uFold);
}

// light sliding down a thread, at a height given in cells: a soft head with a long fading trail above it.
// It only travels down
float glintAt(float col, float cells) {
  float h1 = hash(vec2(col, 5.3));
  if (h1 >= uGlint.y) return 0.0;
  float h2 = hash(vec2(col + 0.5, 91.7));
  float span = float(uGrid.y) * 5.0;
  float head = mod(uTime * uGlint.z * (0.75 + 0.5 * h2) + h1 / uGlint.y * span, span) - uGlint.w * 3.0;
  float d = cells - head;
  return (d > 0.0 ? 1.0 - smoothstep(0.0, 2.5, d) : exp(d / uGlint.w)) * uGlint.x;
}

// the pointer: a pool of light that sits on it, 0..1
float poolAt(vec2 at) {
  float d = length(at - uLight) / uLightRadius;
  float p = clamp(1.0 - d * d, 0.0, 1.0);
  return p * sqrt(p) * uPresence;
}

void main() {
  // device px from the top left
  vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  // x picks the column and nothing else: there is no sideways offset anywhere
  int col = int(floor(frag.x / uCell.x));
  float a = 0.0;
  if (col < uGrid.x) {
    float fcol = float(col);
    vec2 column = texelFetch(uCols, ivec2(col, 0), 0).rg;
    float z = clamp(column.g, 0.0, 1.0);
    // the column's glyphs, slid DOWN by its offset (rows wrap around)
    float y = frag.y / uCell.y - column.r;
    float row = floor(y);
    int stateRow = min(int(mod(row, float(uGrid.y))), uGrid.y - 1);
    vec4 state = texelFetch(uState, ivec2(col, stateRow), 0);
    vec2 inCell = vec2(frag.x - fcol * uCell.x, (y - row) * uCell.y);
    // each thread ends at its own height
    float tip = uRes.y * mix(uFringe.x, 1.0, hash(vec2(fcol, 12.9)));
    float tail = uFringe.y * uRes.y;

    // the thread itself: a hairline down the middle of the column, on whole pixels. It stands still
    float mid = floor(0.5 * uCell.x) + 0.5 * mod(uLine.z, 2.0);
    float wire = clamp(0.5 * uLine.z + 0.5 - abs(inCell.x - mid), 0.0, 1.0);
    if (wire > 0.0 && uLine.x > 0.0) {
      float hang = 1.0 - smoothstep(tip - tail, tip, frag.y);
      // the intro lets it down from the top
      float edge = uLet * 1.25 * uRes.y;
      hang *= 1.0 - smoothstep(edge - 0.25 * uRes.y, edge, frag.y);
      float strand = uLine.x * mix(uLine.y, 1.0, pow(z, 1.3)) * drape(frag) * (1.0 + uLineLight * poolAt(frag));
      // light slides down the hairline too
      strand += 0.5 * mix(0.6, 1.0, z) * glintAt(fcol, frag.y / uCell.y);
      // the hairline is cut where a glyph sits: the code is strung on it
      a = min(strand, 0.9) * hang * wire * (1.0 - smoothstep(0.0, 0.12, state.g));
    }

    if (state.g > 0.003 || state.b > 0.003) {
      int glyph = int(state.r * 255.0 + 0.5);
      // depth: a far thread is drawn smaller, about the centre of its own cell (so its x is still the column's)
      vec2 q = (inCell - 0.5 * uCell) / mix(uPlane.x, 1.0, z) + 0.5 * uCell;
      if (q.x >= 0.0 && q.y >= 0.0 && q.x <= uCell.x && q.y <= uCell.y) {
        vec2 texel = vec2(float(glyph % uAtlasColumns), float(glyph / uAtlasColumns)) * uAtlasCell + uPad + q;
        float coverage = ink(texel);
        // and out of focus
        float blur = uPlane.z * (1.0 - z) * (1.0 - z);
        if (blur > 0.2) {
          coverage = 0.4 * coverage + 0.15 * (ink(texel + vec2(blur, 0.0)) + ink(texel - vec2(blur, 0.0))
                                            + ink(texel + vec2(0.0, blur)) + ink(texel - vec2(0.0, blur)));
        }
        if (coverage > 0.0) {
          // everything below is the same across one glyph: it uses the glyph's centre
          vec2 center = vec2((fcol + 0.5) * uCell.x, (row + column.r + 0.5) * uCell.y);
          float seed = hash(vec2(fcol, float(stateRow)) + 17.0);
          float lit = step(0.004, state.g);
          float plane = mix(uPlane.y, 1.0, z);

          // the resting glyph: one ink, its opacity set by the phrase, the depth, a slow breath and the drapes
          float rest = state.g * uBase * plane * (0.92 + 0.08 * sin(uTime * (0.4 + 0.9 * seed) + seed * 40.0));
          rest *= drape(center);

          float glint = glintAt(fcol, center.y / uCell.y);
          float pool = poolAt(center) * uLightGain;
          float hang = 1.0 - smoothstep(tip - tail, tip, center.y);

          float front = mix(0.6, 1.0, z);
          float g = rest + (glint + pool) * lit * (0.35 + 0.65 * state.g) * front;
          g = min(g, 0.9) * hang;
          // a click's drop of light also shows the glyphs waiting in the gaps, fainter
          float heat = state.b * mix(0.45, 1.0, lit) * front * hang;
          g = g * (1.0 - heat) + heat;
          a = max(a, g * coverage);
        }
      }
    }
  }
  outColor = vec4(uInk * a, a);
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  const resolve = options => {
    const preset = PRESETS[options.preset] || PRESETS[COMMON.preset];
    const picked = typeof options.theme === 'object' && options.theme ? options.theme : THEMES[options.theme] || THEMES.light;
    const theme = {ink: picked.ink || picked.base || THEMES.light.ink, gain: picked.gain || 1};
    return Object.assign({}, COMMON, preset, options, {theme});
  };

  // Browsers without WebGL2: the resting threads, drawn once (the same picture on every load)
  const drawStatic = (canvas, o) => {
    const g = canvas.getContext('2d');
    if (!g) return;
    const ratio = Math.min(o.dpr || root.devicePixelRatio || 1, 2);
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    const size = w < 640 ? o.fontSizeSmall : o.fontSize;
    let s = 1;
    const r01 = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
    g.font = `${o.weight} ${size}px ${FONT_STACK}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    const cw = Math.ceil(g.measureText('0').width + size * o.gapX), chh = Math.ceil(size * o.lineHeight);
    g.fillStyle = o.theme.ink;
    for (let x = cw / 2; x < w + cw; x += cw) {
      const z = Math.pow(r01(), 1.35), fullness = r01();
      const end = h * (o.fringe[0] + (1 - o.fringe[0]) * r01());
      g.font = `${o.weight} ${size * (o.farScale + (1 - o.farScale) * z)}px ${FONT_STACK}`;
      const wire = o.line * o.theme.gain * lineLevel(z, o.lineFar);
      const lineX = Math.floor(x);
      let on = r01() < 0.5, left = 0, span = 1;
      for (let y = h + chh / 2; y > -chh; y -= chh) {
        if (left <= 0) { on = !on; span = phraseLength(on, fullness, r01()); left = span; }
        const k = span - left;
        left--;
        const char = CHARS[(r01() * CHARS.length) | 0];
        const hang = clamp((end - y) / Math.max(1, o.fringe[1] * h), 0, 1);
        if (!on) {
          // a gap: the hairline shows
          g.globalAlpha = clamp(wire * hang, 0, 1);
          if (g.globalAlpha > 0.004) g.fillRect(lineX, y - chh / 2, 1, chh);
          continue;
        }
        g.globalAlpha = clamp(o.base * o.theme.gain * phraseLevel(k, span) * (o.farAlpha + (1 - o.farAlpha) * z) * hang, 0, 1);
        if (g.globalAlpha > 0.004) g.fillText(char, x, y);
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
    const PAD = 4;   // room around each glyph in the atlas: the far plane's blur samples into it

    const prefersStill = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)').matches : false;
    let still = prefersStill || o.still;
    const view = {width: 1, height: 1, ratio: 1};
    const grid = {cols: 0, rows: 0, cellW: 0, cellH: 0, atlasColumns: 1, atlasCellW: 0, atlasCellH: 0};
    // x, y: where the pointer is. sx, sy: smoothed. wx, wy: the pool of light. drag: its downward speed in cells/s
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, wx: 0, wy: 0, inside: false, presence: 0, drag: 0, fresh: true};
    const walkers = [];
    let count = 0;
    let data = new Uint8Array(0);
    // per cell
    let heat, peak, hold, fade, delay, level, born, slot, active;
    // per column: fall offset, speed now, own speed, depth (0 far, 1 near), fullness, and where its phrase stands
    let off, speed, own, depth, full, runLeft, runSpan, runOn, colData;
    let activeCount = 0;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0, time = 0, restCarry = 0;
    let letDown = 1;   // how far down the hairlines have been let (the intro), 0..1
    let dirty = true, raf = 0, last = 0, visible = true, alive = true, resizePending = true, tapTimer = 0;
    let typeKey = '';

    const randomGlyph = () => (Math.random() * CHARS.length) | 0;
    const wrapRow = r => ((r % grid.rows) + grid.rows) % grid.rows;
    const typeSize = () => (view.width < 640 ? o.fontSizeSmall : o.fontSize);
    const restValue = (i, appear) => Math.round(level[i] * 255 * (appear === undefined ? 1 : appear));
    // the cell under a point (device px); the column's offset decides which of its glyphs is there
    const cellAt = (x, y) => {
      const c = Math.floor(x / grid.cellW);
      if (c < 0 || c >= grid.cols || y < 0 || y >= canvas.height) return -1;
      return wrapRow(Math.floor(y / grid.cellH - off[c])) * grid.cols + c;
    };

    // The next glyph of column c's thread, in the order glyphs come in at the top: its level, or 0 inside a gap.
    // The first glyph of a phrase comes in first, so it hangs lowest; the phrase feathers upward from it.
    const strand = (c, random) => {
      if (runLeft[c] <= 0) {
        runOn[c] = runOn[c] ? 0 : 1;
        runSpan[c] = phraseLength(runOn[c] === 1, full[c], random());
        runLeft[c] = runSpan[c];
      }
      const k = runSpan[c] - runLeft[c];
      runLeft[c]--;
      return runOn[c] ? phraseLevel(k, runSpan[c]) : 0;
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

    // A glyph that fell off the bottom comes back in at the top as the next glyph of its thread
    const recycle = (c, r) => {
      const i = r * grid.cols + c;
      if (slot[i] >= 0) release(slot[i]);
      data[i * 4] = randomGlyph();
      level[i] = strand(c, Math.random);
      born[i] = -1;
      data[i * 4 + 1] = restValue(i);
      dirty = true;
    };

    const buildType = () => {
      const size = typeSize() * view.ratio;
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
      const oldOff = off, oldOwn = own, oldSpeed = speed, oldDepth = depth, oldFull = full;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; count = n;
      data = new Uint8Array(n * 4);
      heat = new Float32Array(n); peak = new Float32Array(n); hold = new Float32Array(n); fade = new Float32Array(n);
      delay = new Float32Array(n); level = new Float32Array(n);
      born = new Float32Array(n); slot = new Int32Array(n).fill(-1); active = new Int32Array(n);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols);
      depth = new Float32Array(cols); full = new Float32Array(cols);
      runLeft = new Int16Array(cols); runSpan = new Int16Array(cols); runOn = new Uint8Array(cols);
      colData = new Float32Array(cols * 2);
      activeCount = 0; walkers.length = 0;
      introLeft = o.intro && !still && !introDone;
      for (let c = 0; c < cols; c++) {
        if (c < kept) {
          depth[c] = oldDepth[c]; full[c] = oldFull[c]; own[c] = oldOwn[c]; speed[c] = oldSpeed[c]; off[c] = oldOff[c] % rows;
        } else {
          // more far threads than near ones
          depth[c] = Math.pow(rnd(), 1.35);
          full[c] = rnd();
          // parallax: a near thread falls faster than a far one
          own[c] = (o.speed[0] + depth[c] * (o.speed[1] - o.speed[0])) * (0.85 + 0.3 * rnd());
          speed[c] = own[c];
          // threads that never fall, and still frames, sit on whole cells: one aligned grid, glyphs sampled sharp
          off[c] = o.speed[1] > 0 ? (still ? Math.floor(rnd() * rows) : rnd() * rows) : 0;
        }
        runOn[c] = rnd() < 0.5 ? 1 : 0;
        runLeft[c] = 0;
        // fill the column in the order its glyphs would have come in: from the bottom of the screen up to the top
        const seam = wrapRow(-1 - Math.floor(off[c]));   // the row just above the top edge
        for (let j = rows - 1; j >= 0; j--) {
          const i = wrapRow(seam + j) * cols + c;
          data[i * 4] = (rnd() * CHARS.length) | 0;
          level[i] = strand(c, rnd);
          // the intro lets the threads down from the top
          born[i] = introLeft ? INTRO_SECONDS * (0.55 * j / rows + 0.45 * Math.pow(Math.random(), 1.3)) : -1;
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
      const key = [typeSize() * view.ratio, o.weight, o.gapX, o.lineHeight].join('|');
      const sized = width !== canvas.width || height !== canvas.height;
      if (sized) { canvas.width = width; canvas.height = height; }
      if (key !== typeKey) { typeKey = key; buildType(); }
      if (sized || !grid.cols || key !== grid.key) { grid.key = key; buildGrid(); }
    };

    // ----- the click: one drop of light, falling -----

    const addWalker = walker => { if (walkers.length < MAX_WALKERS) walkers.push(walker); };

    // A click lets a drop of light fall from the pointer down the threads under it. All of them start together
    // and each only travels down: nothing spreads sideways. The middle thread carries it furthest.
    const spawnDrop = (x, y) => {
      const c0 = Math.floor(x / grid.cellW);
      for (let dc = -2; dc <= 2; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= grid.cols) continue;
        const weight = 1 - Math.abs(dc) / 3;
        const life = canvas.height * (0.14 + 0.34 * weight);
        addWalker({
          c,
          y: y - grid.cellH,
          life, span: life, carry: 0,
          speed: o.dropSpeed * (0.8 + 0.2 * weight) * view.ratio,
          strength: o.drop * (0.4 + 0.6 * weight)
        });
      }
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
          const left = Math.max(0, w.life / w.span);
          ignite(i, w.strength * (0.3 + 0.7 * left), 0.16, 1.8 + 0.8 * left);
        }
        if (w.life <= 0) walkers.splice(k, 1);
      }
    };

    // A quiet sign of life: now and then one glyph changes, in place
    const ambient = dt => {
      if (!count || o.restRate <= 0) return;
      restCarry += count * o.restRate * o.tempo * dt;
      let changes = Math.min(count, restCarry | 0);
      restCarry -= changes;
      while (changes-- > 0) {
        const i = (Math.random() * count) | 0;
        if (slot[i] < 0 && level[i] > 0) { data[i * 4] = randomGlyph(); dirty = true; }
      }
    };

    // The drop's light comes up softly, holds for a moment, then fades slowly. The glyph itself does not change.
    const settle = dt => {
      const attack = 1 - Math.exp(-dt / 0.09);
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

    const reveal = dt => {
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

    // ----- the threads -----

    const fallColumns = dt => {
      const response = 1 - Math.exp(-o.response * dt);
      const reachX = o.catchRadius * view.ratio;
      const caughtOn = pointer.inside && reachX > 0;
      for (let c = 0; c < grid.cols; c++) {
        let target = own[c];
        if (caughtOn) {
          // near the pointer a thread takes the pointer's downward speed: it stands still when the pointer rests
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
      gl.uniform3fv(u.uInk, hex(o.theme.ink));
      gl.uniform1f(u.uBase, clamp(o.base * o.theme.gain, 0, 1));
      gl.uniform1f(u.uTime, time);
      gl.uniform3f(u.uPlane, clamp(o.farScale, 0.3, 1), clamp(o.farAlpha, 0, 1), clamp(o.farBlur * view.ratio, 0, PAD - 1));
      gl.uniform3f(u.uLine, clamp(o.line * o.theme.gain, 0, 1), clamp(o.lineFar, 0, 1), Math.max(1, Math.round(view.ratio)));
      gl.uniform1f(u.uLineLight, Math.max(0, o.lightLine));
      gl.uniform1f(u.uLet, letDown);
      gl.uniform1f(u.uFold, clamp(o.fold, 0, 1));
      gl.uniform1f(u.uFoldScale, Math.max(canvas.width, canvas.height) * 0.32);
      gl.uniform4f(u.uGlint, o.glint, clamp(o.glintShare, 0, 1), o.glintSpeed, Math.max(1, o.glintTail));
      gl.uniform2f(u.uFringe, clamp(o.fringe[0], 0, 1), Math.max(0.01, o.fringe[1]));
      gl.uniform2f(u.uLight, pointer.wx, pointer.wy);
      gl.uniform1f(u.uLightRadius, Math.max(1, o.lightRadius * view.ratio));
      gl.uniform1f(u.uLightGain, o.lightGain);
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
        letDown = 1;
        for (let c = 0; c < grid.cols; c++) { colData[c * 2] = off[c]; colData[c * 2 + 1] = depth[c]; }
        draw();
        return;
      }
      if (!visible || document.hidden) return;
      const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      clock += dt;
      time += dt * o.tempo;

      // presence brings the pool of light up and down like a dimmer
      const goal = pointer.inside ? 1 : 0;
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.3 : 0.9)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      const py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.07);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      // the pool eases to the pointer; only a DOWNWARD pointer move pulls the threads
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      pointer.wx += (pointer.x - pointer.wx) * ease;
      pointer.wy += (pointer.y - pointer.wy) * ease;
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, o.dragMax);
      pointer.drag += (down - pointer.drag) * ease;

      // the intro lets the hairlines down from the top, then the glyphs come in on them
      letDown = introLeft ? smoother(clock / INTRO_SECONDS) : 1;
      fallColumns(dt);
      reveal(dt);
      ambient(dt);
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
