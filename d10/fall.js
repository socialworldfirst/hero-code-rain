/* CodeFall, "depth of field": the robot is the one thing in sharp focus, and the code hangs behind it at many depths.
 * Far columns are a little smaller, soft, pale crimson and almost still; near columns are full size, sharp, plum and
 * a little faster. No sparks, no glitches: now and then one soft crimson pulse runs down a column, and the glyphs it
 * passes sharpen a little as it goes. The pointer pulls focus where it rests (the code there sharpens, turns plum and
 * holds still; a downward move pulls it down), and a click lets one crimson drop fall straight down from the pointer,
 * down up to five columns.
 * field.css keeps the code to a soft oval behind the robot and leaves the slogan side empty.
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone (a far glyph is drawn smaller
 * around the centre of its own cell). The only moving value is the per-column offset `off[c]`, it is added to y only,
 * and column speed is clamped to >= 0 (never up). Pulses and click drops step down the rows, never up or across.
 *
 *   const fall = CodeFall.mount(canvas);          // the defaults are the design
 *   fall.set({theme: 'dark'}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 1.8;
  const MAX_WALKERS = 24;
  const MAX_TINTS = 4;
  const PAD = 8;   // clear texels around each glyph in the atlas, so a blurred glyph never picks up its neighbour

  // Units: speeds in cells per second, sizes in CSS px, times in seconds. Pairs are [far plane, near plane].
  const PRESETS = {
    depth: {
      speed: [0.35, 1.6],     // fall speed: far columns drift, near columns fall (parallax)
      scale: [0.78, 1],       // glyph size, times fontSize: 9.4px far, 12px near (the robot's own glyphs are larger)
      blur: 0.45,             // softness of the far plane in CSS px (soft, but still read as glyphs); near is sharp
      alpha: [0.62, 0.48],    // ink strength (the far plane is thinned again by its blur)
      farShare: 1.5,          // depth = random ^ farShare: six columns in ten crimson, one in seven fully plum
      nearInk: 0.85,          // how far the near plane goes from the far colour to the near colour
      phrase: [3, 12],        // glyphs in one phrase on the far plane (half as long on the near plane)
      gap: [3, 10],           // empty cells between phrases on the far plane (twice as long on the near plane)
      tail: 0.5,              // a phrase is strongest at its leading (lowest) glyph and eases to this at its last
      restRate: 0.012,        // part of all cells that change character per second
      flow: 0.6,              // slow uneven density, drifting down
      pulse: 0.45,            // soft pulses per second, per 1000 cells (most of them fall outside the mask)
      pulseLength: [5, 12],   // cells one pulse runs down
      pulseHeat: [0.2, 0.38],  // its strength
      response: 3,            // how fast a column's speed follows its target, per second
      catchRadius: 150,       // columns this close to the pointer hold still
      dragMax: 8,             // a downward pointer move can pull them down, up to this speed
      follow: 0.1,            // focus eases to the pointer, per frame at 60fps
      focus: [170, 380],      // the focus pull: a tall soft ellipse around the pointer (radius x, radius y)
      focusAlpha: 0.66,       // ink strength at its centre
      focusInk: 0.9,          // colour at its centre, 0 = far colour, 1 = near colour
      click: true             // a click lets one crimson drop fall from the pointer, down up to five columns
    }
  };

  const COMMON = {
    preset: 'depth',
    theme: 'light',
    fontSize: 12, weight: 500,
    gapX: 0.55,     // extra column gap, in font sizes
    lineHeight: 1.5,
    tempo: 1,       // overall speed of the light (shimmer, flow, pulses); the fall has its own speeds
    intro: true,
    still: false,   // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,   // how long a tap on a touch screen holds the focus
    dpr: 0          // 0 = min(devicePixelRatio, 2)
  };

  // Enterprise palette only: crimson #BC0050, plum #13002D, pale pink #FCE4EC, white.
  const THEMES = {
    // on white or #FFF0F5: far code in crimson, near code and the focus pull in plum, pulses in crimson
    light: {far: '#BC0050', near: '#13002D', tints: ['#BC0050'], gain: 1},
    // on #13002D
    dark: {far: '#FCE4EC', near: '#FFFFFF', tints: ['#FCE4EC'], gain: 0.8}
  };

  const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAtlas;   // the glyphs, with mipmaps (a blurred glyph reads a smaller mip)
uniform sampler2D uState;   // per cell: r glyph, g level (0 = empty), b heat, a tint index
uniform sampler2D uCols;    // per column: r fall offset in cells, g depth (0 = far, 1 = near)
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uFar;
uniform vec3 uNear;
uniform vec3 uTints[${MAX_TINTS}];
uniform vec2 uScale;        // far, near
uniform vec2 uAlpha;        // far, near
uniform float uBlur;        // device px on the far plane
uniform float uNearInk;
uniform float uTime;
uniform float uFlow;
uniform float uFlowScale;
uniform vec2 uPointer;
uniform vec2 uFocus;        // radius x, radius y in device px
uniform float uFocusAlpha;
uniform float uFocusInk;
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
    float z = column.g;
    // the column's glyphs, slid DOWN by its offset (rows wrap around)
    float y = frag.y / uCell.y - column.r;
    float row = floor(y);
    int stateRow = min(int(mod(row, float(uGrid.y))), uGrid.y - 1);
    vec4 state = texelFetch(uState, ivec2(col, stateRow), 0);
    float level = state.g;
    // a cell shows if it holds a glyph, or if a pulse is passing through it
    if (level > 0.0 || state.b > 0.0) {
      // everything below is the same across one glyph: it uses the glyph's centre
      vec2 center = vec2((float(col) + 0.5) * uCell.x, (row + column.r + 0.5) * uCell.y);

      // the focus pull: 1 at the pointer, 0 outside a tall soft ellipse
      float focus = (1.0 - smoothstep(0.25, 1.0, length((center - uPointer) / uFocus))) * uPresence;

      // depth: a far glyph is smaller (around the centre of its own cell) and softer
      float scale = mix(uScale.x, uScale.y, z);
      // (the pointer's focus, and a pulse passing through, bring a glyph into focus)
      float soft = uBlur * pow(max(1.0 - z, 0.0), 1.5) * (1.0 - focus) * (1.0 - state.b);
      vec2 inCell = vec2(frag.x - float(col) * uCell.x, (y - row) * uCell.y);
      vec2 q = (inCell - 0.5 * uCell) / scale + 0.5 * uCell;
      if (all(greaterThan(q, vec2(1.0 - uPad))) && all(lessThan(q, uCell + uPad - 1.0))) {
        int glyph = int(state.r * 255.0 + 0.5);
        vec2 texel = vec2(float(glyph % uAtlasColumns), float(glyph / uAtlasColumns)) * uAtlasCell + uPad + q;
        float coverage = textureLod(uAtlas, texel / uAtlasSize, log2((1.0 + soft) / scale)).a;
        if (coverage > 0.0) {
          float seed = hash(vec2(float(col), float(stateRow)) + 17.0);
          // resting ink, breathing slowly per glyph
          float ink = level * mix(uAlpha.x, uAlpha.y, z) * (0.88 + 0.12 * sin(uTime * (0.35 + 0.6 * seed) + seed * 40.0));
          if (uFlow > 0.0) {
            // slow uneven density, drifting straight down
            vec2 p = center / uFlowScale;
            float n = 0.65 * noise(p - vec2(0.0, uTime * 0.045)) + 0.35 * noise(p * 2.03 - vec2(7.3, uTime * 0.08));
            ink *= mix(1.0, 0.45 + smoothstep(0.2, 0.8, n), uFlow);
          }
          // in focus: darker, and in the near colour
          ink = mix(ink, max(ink, uFocusAlpha * (0.6 + 0.4 * level) * step(0.004, level)), focus);
          vec3 base = mix(uFar, uNear, max(uNearInk * smoothstep(0.45, 0.8, z), uFocusInk * focus));
          // a pulse warms the cells it passes, empty ones too; far ones warm a little less
          float heat = state.b * mix(0.75, 1.0, z);
          ink = min(ink, 1.0) * (1.0 - heat);
          vec3 tint = uTints[int(state.a * 255.0 + 0.5)];
          color = vec4((base * ink + tint * heat) * coverage, (ink + heat) * coverage);
        }
      }
    }
  }
  outColor = color;
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const lerp = (pair, t) => pair[0] + (pair[1] - pair[0]) * t;
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  // Code comes in phrases with air between them. Near columns carry shorter phrases and longer gaps, so they stay rare.
  const phraseLength = (o, z, r) => Math.max(1, Math.round(lerp(o.phrase, r) * (1 - 0.5 * z)));
  const gapLength = (o, z, r) => Math.max(1, Math.round(lerp(o.gap, r) * (1 + 1.2 * z)));

  const resolve = options => {
    const preset = PRESETS[options.preset] || PRESETS[COMMON.preset];
    const theme = typeof options.theme === 'object' ? Object.assign({}, THEMES.light, options.theme) : THEMES[options.theme] || THEMES.light;
    return Object.assign({}, COMMON, preset, options, {theme});
  };

  // Browsers without WebGL2: the resting field, drawn once (same depths and phrases, no blur)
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
    for (let x = cw / 2; x < w + cw; x += cw) {
      const z = Math.pow(rnd(), o.farShare);
      g.font = `${o.weight} ${o.fontSize * lerp(o.scale, z)}px ${FONT_STACK}`;
      g.fillStyle = z > 0.62 ? o.theme.near : o.theme.far;
      // no blur here, so the far plane is thinned by hand
      const strength = lerp(o.alpha, z) * o.theme.gain * (0.5 + 0.5 * z);
      let left = 0, length = 1, gap = (rnd() * (o.gap[1] + 1)) | 0;
      // bottom to top: a phrase is strongest at its lowest glyph
      for (let y = h + chh / 2; y > -chh; y -= chh) {
        const glyph = CHARS[(rnd() * CHARS.length) | 0];
        if (gap > 0) { gap--; continue; }
        if (left <= 0) length = left = phraseLength(o, z, rnd());
        const t = length > 1 ? (left - 1) / (length - 1) : 1;
        if (--left === 0) gap = gapLength(o, z, rnd());
        g.globalAlpha = clamp(strength * (o.tail + (1 - o.tail) * t), 0, 1);
        g.fillText(glyph, x, y);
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
      const makeTexture = (minify, magnify) => {
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minify);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magnify);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return texture;
      };
      // linear between pixels (a glyph can sit between two pixel rows while it falls) and between mips (the blur)
      atlasTexture = makeTexture(gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
      stateTexture = makeTexture(gl.NEAREST, gl.NEAREST);
      colsTexture = makeTexture(gl.NEAREST, gl.NEAREST);
    };
    try { initGL(); } catch (error) { console.error('CodeFall could not start:', error && error.message || error); return {set() {}, destroy() {}, info: () => ({gl: false})}; }
    const atlas = document.createElement('canvas');
    const atlasContext = atlas.getContext('2d');

    const prefersStill = root.matchMedia ? root.matchMedia('(prefers-reduced-motion: reduce)').matches : false;
    let still = prefersStill || o.still;
    const view = {width: 1, height: 1, ratio: 1};
    const grid = {cols: 0, rows: 0, cellW: 0, cellH: 0, atlasColumns: 1, atlasCellW: 0, atlasCellH: 0};
    // x, y: where the pointer is. sx, sy: smoothed. fx, fy: the centre of the focus pull. drag: its downward speed in cells/s
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, fx: 0, fy: 0, inside: false, presence: 0, drag: 0, fresh: true};
    const walkers = [];
    const tintData = new Float32Array(MAX_TINTS * 3);
    let farColor = [0, 0, 0], nearColor = [0, 0, 0];
    let tintCount = 1;
    let count = 0;
    let data = new Uint8Array(0);
    let heat, peak, hold, fade, delay, level, born, slot, active;
    let off, speed, own, depth, colData, phraseLeft, phraseSize, gapLeft;
    let activeCount = 0;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0, time = 0, restCarry = 0, pulseCarry = 0;
    let dirty = true, raf = 0, last = 0, visible = true, alive = true, resizePending = true, tapTimer = 0;
    let typeKey = '';

    const randomGlyph = () => (Math.random() * CHARS.length) | 0;
    const randomTint = () => (Math.random() * tintCount) | 0;
    const wrapRow = r => ((r % grid.rows) + grid.rows) % grid.rows;
    const restValue = (i, appear) => Math.round(level[i] * 255 * (appear === undefined ? 1 : appear));
    // the cell under a point (device px); the column's offset decides which of its glyphs is there
    const cellAt = (x, y) => {
      const c = Math.floor(x / grid.cellW);
      if (c < 0 || c >= grid.cols || y < 0 || y >= canvas.height) return -1;
      return wrapRow(Math.floor(y / grid.cellH - off[c])) * grid.cols + c;
    };

    // The next cell of a column, in the order cells arrive at the top: 0 for air, else the glyph's level.
    // A phrase is strongest at its first glyph (the lowest on screen) and eases toward its last.
    const nextLevel = c => {
      if (gapLeft[c] > 0) { gapLeft[c]--; return 0; }
      if (phraseLeft[c] <= 0) phraseSize[c] = phraseLeft[c] = phraseLength(o, depth[c], rnd());
      const t = phraseSize[c] > 1 ? (phraseLeft[c] - 1) / (phraseSize[c] - 1) : 1;
      if (--phraseLeft[c] === 0) gapLeft[c] = gapLength(o, depth[c], rnd());
      return (o.tail + (1 - o.tail) * t) * (0.82 + 0.18 * rnd());
    };

    const ignite = (i, strength, holdTime, fadeTime, tint, after) => {
      if (slot[i] < 0) {
        slot[i] = activeCount;
        active[activeCount++] = i;
        heat[i] = 0; hold[i] = holdTime; peak[i] = strength; fade[i] = fadeTime; delay[i] = after || 0;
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
      level[i] = nextLevel(c);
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
      gl.generateMipmap(gl.TEXTURE_2D);
    };

    const buildGrid = () => {
      const cols = Math.ceil(canvas.width / grid.cellW);
      // one spare row: a glyph is recycled while it sits just above the top edge
      const rows = Math.ceil(canvas.height / grid.cellH) + 1;
      const n = cols * rows;
      // a resize keeps the columns it already has (no jump, no replayed intro)
      const kept = restart || !off ? 0 : Math.min(cols, off.length);
      const oldOff = off, oldOwn = own, oldSpeed = speed, oldDepth = depth;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; count = n;
      data = new Uint8Array(n * 4);
      heat = new Float32Array(n); peak = new Float32Array(n); hold = new Float32Array(n); fade = new Float32Array(n);
      delay = new Float32Array(n); level = new Float32Array(n);
      born = new Float32Array(n); slot = new Int32Array(n).fill(-1); active = new Int32Array(n);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols); depth = new Float32Array(cols);
      phraseLeft = new Int16Array(cols); phraseSize = new Int16Array(cols); gapLeft = new Int16Array(cols);
      colData = new Float32Array(cols * 2);
      activeCount = 0; walkers.length = 0;
      introLeft = o.intro && !still && !introDone;
      for (let c = 0; c < cols; c++) {
        if (c < kept) { own[c] = oldOwn[c]; speed[c] = oldSpeed[c]; depth[c] = oldDepth[c]; off[c] = oldOff[c] % rows; continue; }
        // most columns are far away; a column's size, softness, colour and speed all come from this one number
        depth[c] = Math.pow(rnd(), o.farShare);
        own[c] = Math.max(0, lerp(o.speed, depth[c]) * (0.88 + 0.24 * rnd()));
        speed[c] = own[c];
        // every column starts at its own height, so the eye reads threads, not rows; a still frame sits on whole pixels
        off[c] = still ? (Math.round(rnd() * rows * grid.cellH) / grid.cellH) % rows : rnd() * rows;
      }
      for (let c = 0; c < cols; c++) {
        phraseLeft[c] = 0; phraseSize[c] = 1;
        gapLeft[c] = (rnd() * (o.gap[1] + 1)) | 0;
        // the row just above the top edge; from there k rows down. Filled from the bottom up, the order cells arrive in
        const top = wrapRow(-1 - Math.floor(off[c]));
        for (let k = rows - 1; k >= 0; k--) {
          const i = wrapRow(top + k) * cols + c;
          data[i * 4] = (rnd() * CHARS.length) | 0;
          level[i] = nextLevel(c);
          // the intro lets the field settle in from the top down
          born[i] = introLeft ? INTRO_SECONDS * (0.6 * k / rows + 0.4 * Math.random()) : -1;
          data[i * 4 + 1] = born[i] >= 0 ? 0 : restValue(i);
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      dirty = false;
    };

    const syncTheme = () => {
      const t = o.theme;
      farColor = hex(t.far); nearColor = hex(t.near);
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

    // ----- the light: soft pulses and click drops, all of it travelling down -----

    const addWalker = walker => { if (walkers.length < MAX_WALKERS) walkers.push(walker); };

    // A click lets one crimson drop fall from the pointer down up to five neighbouring columns; it cools in about 2 s
    const spawnDrop = (x, y) => {
      const c0 = Math.floor(x / grid.cellW);
      for (let dc = -2; dc <= 2; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= grid.cols) continue;
        const weight = 1 - Math.abs(dc) / 3;
        if (dc !== 0 && Math.random() > 0.35 + 0.6 * weight) continue;
        const life = canvas.height * (0.14 + 0.42 * weight * (0.4 + 0.6 * Math.random()));
        addWalker({
          c,
          y: y - grid.cellH,             // every column starts at the pointer's height: no sideways spread
          life, span: life, carry: 0,
          speed: (300 + Math.random() * 120) * view.ratio,   // an unhurried fall, so the eye can follow it
          after: Math.random() * 0.04,
          strength: 0.5 + 0.3 * weight,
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
          ignite(i, w.strength * (0.35 + 0.65 * left), 0.3, 2.2 + 0.8 * left, w.tint);
        }
        if (w.life <= 0) walkers.splice(k, 1);
      }
    };

    const ambient = dt => {
      if (!count) return;
      // a few glyphs quietly change character
      restCarry += count * o.restRate * o.tempo * dt;
      let changes = Math.min(count, restCarry | 0);
      restCarry -= changes;
      while (changes-- > 0) {
        const i = (Math.random() * count) | 0;
        if (slot[i] < 0) { data[i * 4] = randomGlyph(); dirty = true; }
      }
      // now and then one soft pulse runs down a column: its cells warm one after another, then cool together
      pulseCarry += (count / 1000) * o.pulse * o.tempo * dt;
      while (pulseCarry >= 1) {
        pulseCarry -= 1;
        const i = (Math.random() * count) | 0;
        const c = i % grid.cols, r = (i / grid.cols) | 0;
        // stop at the bottom edge (never wrap to the top)
        const top = wrapRow(-1 - Math.floor(off[c]));
        const room = wrapRow(top - r) || grid.rows;
        const length = Math.min(room, grid.rows - 2, rand(o.pulseLength[0], o.pulseLength[1] + 1) | 0);
        const strength = rand(o.pulseHeat[0], o.pulseHeat[1]);
        const pace = rand(0.055, 0.085);
        const fadeTime = rand(1.6, 2.2);
        const tint = randomTint();
        for (let k = 0; k < length; k++) {
          ignite(wrapRow(r + k) * grid.cols + c, strength * (1 - 0.45 * k / length), 0.2, fadeTime, tint, k * pace);
        }
      }
    };

    // Heat rises softly, holds, then fades
    const settle = dt => {
      const attack = 1 - Math.exp(-dt / 0.1);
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
        const appear = smoother(age / 0.8);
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
          // near the pointer a column takes the pointer's downward speed: it holds still when the pointer rests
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
      gl.uniform3fv(u.uFar, farColor);
      gl.uniform3fv(u.uNear, nearColor);
      gl.uniform3fv(u.uTints, tintData);
      gl.uniform2f(u.uScale, clamp(o.scale[0], 0.3, 1), clamp(o.scale[1], 0.3, 1));
      gl.uniform2f(u.uAlpha, clamp(o.alpha[0] * o.theme.gain, 0, 1), clamp(o.alpha[1] * o.theme.gain, 0, 1));
      gl.uniform1f(u.uBlur, Math.max(0, o.blur) * view.ratio);
      gl.uniform1f(u.uNearInk, clamp(o.nearInk, 0, 1));
      gl.uniform1f(u.uTime, time);
      gl.uniform1f(u.uFlow, o.flow);
      gl.uniform1f(u.uFlowScale, Math.max(canvas.width, canvas.height) * 0.32);
      gl.uniform2f(u.uPointer, pointer.fx, pointer.fy);
      gl.uniform2f(u.uFocus, Math.max(1, o.focus[0] * view.ratio), Math.max(1, o.focus[1] * view.ratio));
      gl.uniform1f(u.uFocusAlpha, clamp(o.focusAlpha * o.theme.gain, 0, 1));
      gl.uniform1f(u.uFocusInk, clamp(o.focusInk, 0, 1));
      gl.uniform1f(u.uPresence, o.focus[0] > 0 && o.focus[1] > 0 ? pointer.presence : 0);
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

      // presence fades the focus pull in and out, slowly
      const goal = pointer.inside ? 1 : 0;
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.3 : 0.6)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      const py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.07);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      // the focus eases to the pointer; only a DOWNWARD pointer move pulls the columns
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      pointer.fx += (pointer.x - pointer.fx) * ease;
      pointer.fy += (pointer.y - pointer.fy) * ease;
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, o.dragMax);
      pointer.drag += (down - pointer.drag) * ease;

      fallColumns(dt);
      reveal();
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
        pointer.sx = pointer.fx = pointer.x;
        pointer.sy = pointer.fy = pointer.y;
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
    // a finger can't hover: the focus holds for a moment after it lifts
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
