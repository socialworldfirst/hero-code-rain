/* CodeFall, d01 "Set in Columns": the code field set like a page of vertical text instead of a wall of rain.
 * Thin plum type in well-spaced columns of words (4 to 9 glyphs, with real white space between them); each column
 * keeps one tone and one slow tempo, in a fixed rhythm, and the field thins toward the slogan by dropping whole
 * words (field.css adds only a narrow guard, so nothing can sit behind the slogan). Crimson appears once: a quiet
 * "read" that steps down one column, word by word, and the field never runs more than one of them at a time. The
 * pointer holds the columns under it still and brings their type up to one even tone; a click starts a read
 * downward from that point. Only columns that fit whole are drawn, so no type is cut at the right edge.
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone. The only moving value is the
 * per-column offset `off[c]`, it is added to y only (in whole device px, so type stays sharp), and column speed is
 * clamped to >= 0 (never up). The read only ever moves to cells lower in the same column.
 *
 *   const fall = CodeFall.mount(canvas);        // the defaults are the design
 *   fall.set({theme: 'dark'}); fall.destroy();
 */
(function (root) {
  'use strict';

  const CHARS = '0123456789ABCDEF{}[]<>/=+*$¥€£#;:';
  // figures carry the texture (3 in 5 glyphs): even widths and heights, like tabular numerals
  const PICK = [];
  for (let i = 0; i < CHARS.length; i++) for (let k = i < 10 ? 3 : 1; k > 0; k--) PICK.push(i);
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 1.8;
  const MAX_READERS = 24;

  // Units: speeds in cells per second, sizes in CSS px, times in seconds.
  const DESIGN = {
    theme: 'light',
    fontSize: 12, weight: 400,
    gapX: 1.2,               // column gap, in font sizes: wide, so each column reads as one vertical line of type
    lineHeight: 1.25,        // tight, for the same reason
    speeds: [0.6, 0.9, 1.2], // three tempi (2 : 3 : 4), about 9 to 18 px a second, one for each tone
    rhythm: [0, 1, 0, 2, 1, 0, 1, 0, 1, 2],   // the tone and tempo of each column, repeated across the page:
                             // 0 light and slow, 1 regular, 2 strong and quickest (4 : 4 : 2, never two strong together)
    response: 4,             // how fast a column's speed follows its target, per second
    word: [4, 9],            // glyphs in a word: long enough to read as a line of type, never a stray glyph or two
    gap: [2, 4],             // empty cells between words
    pause: 0.15,             // part of the gaps that are long ones
    pauseGap: [5, 9],
    thin: [0.47, 0.68],      // wide hero: no words left of 47% of the width, all of them from 68%
    thinEdge: 0.02,          // wide hero: a word is there or it is not (0.1 would let one word in nine stand half grey)
    thinNarrow: [0.36, 0.60],// one-column hero: the same, top to bottom
    narrowBelow: 1024,
    restRate: 0.004,         // part of all glyphs that change per second
    readRest: 2.0,           // plain plum between one read and the next; there is never more than one
    readPeak: 0.5,           // crimson opacity of a word being read
    clickPeak: 0.8,          // ... and of the word under a click (its two neighbours read at readPeak: clean crimson, no mauve)
    readStep: 0.045,         // the word lights glyph by glyph, top to bottom
    readDwell: 0.4,          // pause before the next word down
    readHold: 0.34, readFade: 1.4,
    stillEvery: 9,           // still frame: one word stands in crimson in every ninth column, so never two together
    stillSpan: [0.12, 0.78], // ... between these heights of the hero,
    stillSpanNarrow: [0.46, 0.80],   // (one-column hero)
    stillStep: 0.618034,     // ... each a golden-ratio step from the last, so the marks never line up or clump
    pointerRadius: 150,      // focus around the pointer
    pointerLift: 0.55,       // the one even tone all type comes up to at the pointer's centre
    pointerFind: 0.35,       // thinned-out words that come back under the pointer
    catchRadius: 130,        // columns this close to the pointer hold still
    dragMax: 4,              // a downward pointer move can pull them along, this fast at most
    follow: 0.1,
    click: true,
    intro: true,
    still: false,            // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,            // how long a tap on a touch screen holds the effect
    dpr: 0                   // 0 = min(devicePixelRatio, 2)
  };
  const PRESETS = {columns: DESIGN};

  // Enterprise palette only: plum #13002D for the type, crimson #BC0050 for the one accent.
  const THEMES = {
    // on white or #FFF0F5
    // three tones close enough to read as one even grey of type, far enough apart to give the columns a rhythm
    light: {ink: '#13002D', accent: '#BC0050', tones: [0.20, 0.30, 0.42]},
    // on #13002D
    dark: {ink: '#FFFFFF', accent: '#FCE4EC', tones: [0.17, 0.26, 0.38]}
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
uniform sampler2D uState;   // per cell: r glyph, g tone (the opacity it rests at), b heat, a the word's lot
uniform sampler2D uCols;    // per column: r fall offset in cells
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uInk;
uniform vec3 uAccent;
uniform vec3 uThin;         // x: 1 = thin along the width, 0 = along the height; y, z: from, to
uniform float uSoft;        // how softly a word comes in at its place in the thinning (small = whole or absent)
uniform vec2 uPointer;
uniform float uRadius;
uniform float uLift;
uniform float uFind;
uniform float uPresence;
out vec4 outColor;

void main() {
  // device px from the top left
  vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  // x picks the column and nothing else: there is no sideways offset anywhere
  int col = int(floor(frag.x / uCell.x));
  vec4 color = vec4(0.0);
  if (col < uGrid.x) {
    // the column's glyphs, slid DOWN by its offset in whole device px (rows wrap around)
    float shift = floor(texelFetch(uCols, ivec2(col, 0), 0).r * uCell.y);
    float py = frag.y - shift;
    float row = floor(py / uCell.y);
    int stateRow = clamp(int(mod(row, float(uGrid.y))), 0, uGrid.y - 1);
    vec4 state = texelFetch(uState, ivec2(col, stateRow), 0);
    if (state.g > 0.0) {
      int glyph = int(state.r * 255.0 + 0.5);
      vec2 inCell = vec2(frag.x - float(col) * uCell.x, py - row * uCell.y);
      vec2 texel = vec2(float(glyph % uAtlasColumns), float(glyph / uAtlasColumns)) * uAtlasCell + uPad + inCell;
      float coverage = texture(uAtlas, texel / uAtlasSize).a;
      if (coverage > 0.0) {
        // everything below is the same across one glyph: it uses the glyph's centre
        vec2 center = vec2((float(col) + 0.5) * uCell.x, (row + 0.5) * uCell.y + shift);
        float d = length(center - uPointer) / max(uRadius, 1.0);
        float focus = clamp(1.0 - d * d, 0.0, 1.0);
        focus = focus * focus * uPresence;
        // the gradient is made of white space: toward the slogan whole words drop out, by lot
        float along = mix(center.y / uRes.y, center.x / uRes.x, uThin.x);
        float fill = smoothstep(uThin.y, uThin.z, along) - state.a * 0.9;
        // ... and the pointer brings some of them back, softly
        float shown = max(clamp(fill / uSoft, 0.0, 1.0), clamp((fill + uFind * focus) / 0.1, 0.0, 1.0));
        // under the pointer every tone comes up toward one even tone (never down, and never ahead of the intro)
        float lifted = max(state.g, min(state.g * 3.0, uLift));
        float rest = mix(state.g, lifted, focus) * shown;
        float heat = state.b * shown;
        rest *= 1.0 - heat;
        color = vec4((uInk * rest + uAccent * heat) * coverage, (rest + heat) * coverage);
      }
    }
  }
  outColor = color;
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const smooth = (a, b, v) => { const x = clamp((v - a) / Math.max(b - a, 1e-6), 0, 1); return x * x * (3 - 2 * x); };
  const pickInt = (range, random) => range[0] + ((random() * (range[1] - range[0] + 1)) | 0);
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

  const resolve = options => {
    const preset = PRESETS[options.preset] || DESIGN;
    const theme = options.theme && typeof options.theme === 'object' ? Object.assign({}, THEMES.light, options.theme) : THEMES[options.theme] || THEMES.light;
    return Object.assign({}, preset, options, {theme});
  };

  // Browsers without WebGL2: the same page of columns, drawn once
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
    const narrow = w <= o.narrowBelow, thin = narrow ? o.thinNarrow : o.thin;
    let seed = 7;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    g.fillStyle = o.theme.ink;
    const ink = cw - o.fontSize * o.gapX;
    for (let c = 0, x = cw / 2; x + ink / 2 <= w; x += cw, c++) {
      const tone = o.theme.tones[o.rhythm[c % o.rhythm.length]];
      let y = chh / 2 + ((random() * 4) | 0) * chh;
      while (y < h + chh) {
        const lot = random();
        for (let n = pickInt(o.word, random); n > 0; n--, y += chh) {
          const glyph = CHARS[PICK[(random() * PICK.length) | 0]];
          const shown = clamp((smooth(thin[0], thin[1], narrow ? y / h : x / w) - lot * 0.9) / (narrow ? 0.1 : Math.max(o.thinEdge, 0.001)), 0, 1);
          if (shown <= 0) continue;
          g.globalAlpha = clamp(tone * shown, 0, 1);
          g.fillText(glyph, x, y);
        }
        y += chh * (random() < o.pause ? pickInt(o.pauseGap, random) : pickInt(o.gap, random));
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
      // columns move in whole device px, so every glyph is sampled on its own texels and stays sharp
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
    const readers = [];
    let count = 0;
    let data = new Uint8Array(0);
    let heat, peak, hold, fade, delay, tone, born, slot, active;
    let off, speed, own, colData, colFill, colTone;
    let runLeft, gapLeft, runLot, runMark, markAt;
    let fillRow = -1;     // the screen row being set while a still frame is built, else -1
    let activeCount = 0;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0, restCarry = 0, readWait = o.readRest;
    let dirty = true, raf = 0, last = 0, visible = true, alive = true, resizePending = true, tapTimer = 0;
    let typeKey = '';

    const wrapRow = r => ((r % grid.rows) + grid.rows) % grid.rows;
    const restValue = (i, appear) => Math.round(tone[i] * 255 * (appear === undefined ? 1 : appear));
    // the row that is coming in at the top of a column; the rows below it follow in order, down to the bottom edge
    const seamOf = c => wrapRow(-1 - Math.floor(off[c]));
    // does the shader show this cell's word (see `shown` there)
    const shownAt = (i, c, r) => {
      const fill = grid.narrow
        ? smooth(o.thinNarrow[0], o.thinNarrow[1], ((wrapRow(r + Math.floor(off[c])) + 0.5) * grid.cellH) / canvas.height)
        : colFill[c];
      return fill - (data[i * 4 + 3] / 255) * 0.9 > 0.05;
    };

    // The next cell of a column, going up: a word, then white space, then the next word
    const setCell = (c, i, random) => {
      data[i * 4] = PICK[(random() * PICK.length) | 0];
      data[i * 4 + 2] = 0;
      if (gapLeft[c] > 0) { gapLeft[c]--; tone[i] = 0; data[i * 4 + 3] = 0; return; }
      if (runLeft[c] <= 0) {
        runLeft[c] = pickInt(o.word, random);
        runLot[c] = 1 + ((random() * 254) | 0);
        // still frame only: going up a column, the first word that reaches its marked row stands in crimson,
        // and is never thinned out
        runMark[c] = markAt[c] >= 0 && fillRow >= 0 && fillRow - runLeft[c] + 1 <= markAt[c] ? 1 : 0;
        if (runMark[c]) { markAt[c] = -1; runLot[c] = 1; }
      }
      tone[i] = colTone[c];
      data[i * 4 + 3] = runLot[c];
      if (runMark[c]) data[i * 4 + 2] = Math.round(o.readPeak * 255);
      if (--runLeft[c] <= 0) gapLeft[c] = random() < o.pause ? pickInt(o.pauseGap, random) : pickInt(o.gap, random);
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
      setCell(c, i, Math.random);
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
      grid.inkW = Math.ceil(advance);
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
      // only columns whose glyphs fit whole: no sliver of cut type at the right edge
      const cols = Math.max(1, Math.floor((canvas.width - (grid.cellW + grid.inkW) / 2) / grid.cellW) + 1);
      // one spare row: a glyph is recycled while it sits just above the top edge
      const rows = Math.ceil(canvas.height / grid.cellH) + 1;
      const n = cols * rows;
      // a resize keeps the columns it already has (no jump, no replayed intro)
      const kept = restart || !off ? 0 : Math.min(cols, off.length);
      const oldOff = off, oldSpeed = speed;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; count = n;
      grid.narrow = view.width <= o.narrowBelow;
      data = new Uint8Array(n * 4);
      heat = new Float32Array(n); peak = new Float32Array(n); hold = new Float32Array(n); fade = new Float32Array(n);
      delay = new Float32Array(n); tone = new Float32Array(n);
      born = new Float32Array(n); slot = new Int32Array(n).fill(-1); active = new Int32Array(n);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols);
      colData = new Float32Array(cols * 2); colFill = new Float32Array(cols); colTone = new Float32Array(cols);
      runLeft = new Int16Array(cols); gapLeft = new Int16Array(cols);
      runLot = new Uint8Array(cols); runMark = new Uint8Array(cols); markAt = new Int16Array(cols).fill(-1);
      activeCount = 0; readers.length = 0;
      introLeft = o.intro && !still && !introDone;
      for (let c = 0; c < cols; c++) {
        colFill[c] = grid.narrow ? 1 : smooth(o.thin[0], o.thin[1], ((c + 0.5) * grid.cellW) / canvas.width);
        // one tone and one tempo per column, in a fixed rhythm across the page
        const voice = o.rhythm[c % o.rhythm.length];
        colTone[c] = o.theme.tones[voice];
        own[c] = o.speeds[voice];
        if (c < kept) { speed[c] = oldSpeed[c]; off[c] = oldOff[c] % rows; }
        else {
          speed[c] = own[c];
          // a still frame sits on whole cells
          off[c] = still ? Math.floor(rnd() * rows) : rnd() * rows;
        }
        gapLeft[c] = (rnd() * 4) | 0;
        // still frame: the read stands still, as one word in every ninth column; only where the type is already
        // dense, so a crimson word never stands alone in the white next to the slogan
        if (still && o.stillEvery > 1 && c % o.stillEvery === o.stillEvery - 2 && colFill[c] > 0.5) {
          const span = grid.narrow ? o.stillSpanNarrow : o.stillSpan;
          const step = (((c / o.stillEvery) | 0) * o.stillStep) % 1;
          markAt[c] = Math.round((span[0] + (span[1] - span[0]) * step) * (rows - 2));
        }
        const shift = Math.floor(off[c]);
        // the intro sets each column from the top down, the columns a little apart in time
        const lag = introLeft ? Math.random() : 0;
        // from the bottom row up to the spare row, in the order new rows will keep coming in
        for (let j = 0; j < rows; j++) {
          const i = wrapRow(rows - 2 - shift - j) * cols + c;
          fillRow = still ? rows - 2 - j : -1;
          setCell(c, i, rnd);
          born[i] = introLeft ? INTRO_SECONDS * (0.72 * Math.max(0, rows - 2 - j) / rows + 0.28 * lag) : -1;
          data[i * 4 + 1] = born[i] >= 0 ? 0 : restValue(i);
        }
      }
      fillRow = -1;
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      dirty = false;
    };

    let inkColor = [0, 0, 0], accentColor = [0, 0, 0];
    const syncTheme = () => { inkColor = hex(o.theme.ink); accentColor = hex(o.theme.accent); };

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

    // ----- the read: one crimson word at a time, stepping DOWN a column -----

    const addReader = (c, r, strength, ambient) => {
      for (let k = readers.length - 1; k >= 0; k--) if (readers[k].c === c) readers.splice(k, 1);
      if (readers.length >= MAX_READERS) readers.shift();
      readers.push({c, r, strength, ambient: !!ambient, wait: 0, room: grid.rows});
    };

    // the field's own read starts near the top of a column that has words to show; true if it found one
    const spawnRead = () => {
      const top = grid.narrow ? o.thinNarrow[0] : 0;
      for (let tries = 0; tries < 12; tries++) {
        const c = (Math.random() * grid.cols) | 0;
        if (Math.random() > colFill[c]) continue;
        const seam = seamOf(c);
        let r = wrapRow(seam + 1 + (((top + Math.random() * 0.35) * (grid.rows - 1)) | 0));
        // start at a word's first glyph: step down past the word we landed in
        for (let guard = 0; guard < grid.rows && r !== seam && tone[r * grid.cols + c] > 0; guard++) r = wrapRow(r + 1);
        if (r === seam) continue;
        addReader(c, r, o.readPeak, true);
        return true;
      }
      return false;
    };

    // a click (or tap) starts a read at that point, in that column and its two neighbours, all at once
    const readFrom = (x, y) => {
      const c0 = Math.floor(x / grid.cellW);
      if (c0 < 0 || c0 >= grid.cols || y < 0 || y >= canvas.height) return;
      for (let dc = -1; dc <= 1; dc++) {
        const c = c0 + dc;
        if (c < 0 || c >= grid.cols) continue;
        const seam = seamOf(c), top = wrapRow(seam + 1);
        let r = wrapRow(Math.floor(y / grid.cellH - off[c]));
        if (r === seam) r = top;
        // the whole word under the pointer: back to its first glyph
        for (let up = 0; up < 12 && r !== top && tone[r * grid.cols + c] > 0 && tone[wrapRow(r - 1) * grid.cols + c] > 0; up++) r = wrapRow(r - 1);
        addReader(c, r, dc ? o.readPeak : o.clickPeak);
      }
    };

    const stepReaders = dt => {
      for (let k = readers.length - 1; k >= 0; k--) {
        const w = readers[k];
        w.wait -= dt;
        if (w.wait > 0) continue;
        const c = w.c;
        let r = w.r;
        // cells from r down to the bottom edge; it only ever shrinks, so a read can never wrap to the top
        let room = wrapRow(seamOf(c) - r);
        if (room > w.room) { readers.splice(k, 1); continue; }
        // down to the next word that is on show
        while (room > 0 && !(tone[r * grid.cols + c] > 0 && shownAt(r * grid.cols + c, c, r))) { r = wrapRow(r + 1); room--; }
        let n = 0;
        while (room > 0 && tone[r * grid.cols + c] > 0) {
          ignite(r * grid.cols + c, w.strength, o.readHold, o.readFade, n * o.readStep);
          r = wrapRow(r + 1); room--; n++;
        }
        if (!n) { readers.splice(k, 1); continue; }
        w.r = r; w.room = room;
        w.wait = n * o.readStep + o.readDwell;
      }
    };

    const ambient = dt => {
      if (!count) return;
      // a few glyphs change where they stand
      restCarry += count * o.restRate * dt;
      let changes = Math.min(count, restCarry | 0);
      restCarry -= changes;
      while (changes-- > 0) {
        const i = (Math.random() * count) | 0;
        if (slot[i] < 0 && tone[i] > 0) { data[i * 4] = PICK[(Math.random() * PICK.length) | 0]; dirty = true; }
      }
      // one read at a time: when it has run out at the bottom there is a rest, then the next one starts
      if (introLeft) return;
      for (let k = 0; k < readers.length; k++) if (readers[k].ambient) return;
      readWait -= dt;
      if (readWait <= 0 && spawnRead()) readWait = o.readRest;
    };

    // Heat (the crimson of a read) rises softly, holds, then fades
    const settle = dt => {
      const attack = 1 - Math.exp(-dt / 0.12);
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

    // the intro: every column is set from the top down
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

    // ----- the columns -----

    const fallColumns = dt => {
      const response = 1 - Math.exp(-o.response * dt);
      const reachX = o.catchRadius * view.ratio;
      const caught = reachX > 0 ? pointer.presence : 0;
      for (let c = 0; c < grid.cols; c++) {
        let target = own[c];
        if (caught > 0) {
          // near the pointer a column takes the pointer's downward speed: it holds still when the pointer rests
          const near = 1 - clamp(Math.abs((c + 0.5) * grid.cellW - pointer.sx) / reachX, 0, 1);
          target += (pointer.drag - own[c]) * near * near * (3 - 2 * near) * caught;
        }
        // never below zero: a column can stop, it cannot run upward
        speed[c] = Math.max(0, speed[c] + (target - speed[c]) * response);
        const before = Math.floor(off[c]);
        off[c] += speed[c] * dt;
        const after = Math.floor(off[c]);
        for (let step = before + 1; step <= after; step++) recycle(c, wrapRow(-1 - step));
        if (off[c] >= grid.rows) off[c] -= grid.rows;
        colData[c * 2] = off[c];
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
      gl.uniform3fv(u.uInk, inkColor);
      gl.uniform3fv(u.uAccent, accentColor);
      const thin = grid.narrow ? o.thinNarrow : o.thin;
      gl.uniform3f(u.uThin, grid.narrow ? 0 : 1, thin[0], thin[1]);
      // one-column hero: words fall through the thinning, so they come in softly there
      gl.uniform1f(u.uSoft, grid.narrow ? 0.1 : Math.max(o.thinEdge, 0.001));
      gl.uniform2f(u.uPointer, pointer.sx, pointer.sy);
      gl.uniform1f(u.uRadius, o.pointerRadius * view.ratio);
      gl.uniform1f(u.uLift, o.pointerLift);
      gl.uniform1f(u.uFind, o.pointerFind);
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
        for (let c = 0; c < grid.cols; c++) colData[c * 2] = off[c];
        draw();
        return;
      }
      if (!visible || document.hidden) return;
      const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      clock += dt;

      // presence fades the pointer's effect in and out
      const goal = pointer.inside ? 1 : 0;
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.3 : 0.5)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      const py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.1);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      // only a DOWNWARD pointer move pulls the columns along
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, o.dragMax);
      pointer.drag += (down - pointer.drag) * ease;

      fallColumns(dt);
      reveal();
      ambient(dt);
      stepReaders(dt);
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
      if (pointer.inside && o.click && count && !introLeft) readFrom(pointer.x, pointer.y);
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
        restart = true; introDone = false; clock = 0; readWait = o.readRest;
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
