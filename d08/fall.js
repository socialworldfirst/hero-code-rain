/* CodeFall, "Quiet threads": a code field for the hero where everything moves straight down.
 *
 * Drawn the way a chart is: pale context, a little signal. Each column carries short threads of figures; a thread has
 * a head (its strongest figure, at the bottom) and a lighter tail that fades upward, so even a still frame shows
 * which way it falls. Two inks only, the same two as the headline and the robot: pale plum threads at rest, a few
 * live ones in crimson. Now and then a light runs down one thread and it turns crimson; nothing else flickers.
 * The pointer holds the columns under it still and brings their threads forward in their own ink; a click turns the
 * thread under it crimson from the top down, or in a gap sends one faint light straight down to the next thread.
 * The hero behind it stays plain white: field.css only masks the canvas (clear behind the slogan and form, and a
 * tall soft oval clear around the robot).
 *
 * The no-sideways rule is structural: a glyph's x comes from its column index alone. The only moving value is the
 * per-column offset `off[c]`, it is added to y only, and column speed is clamped to >= 0 (never up).
 *
 *   const fall = CodeFall.mount(canvas);          // the defaults are the design
 *   fall.set({still: true}); fall.destroy();
 */
(function (root) {
  'use strict';

  // figures first (twice as likely), then money signs and a few operators: generic glyphs, no words
  const CHARS = '01234567890123456789$¥€£+=#/<>:';
  const FONT_STACK = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  const INTRO_SECONDS = 1.6;
  const MAX_WALKERS = 12;

  // Units: speeds in cells per second, sizes in CSS px, times in seconds.
  const PRESETS = {
    thread: {
      speed: [0.6, 1.8],    // each column's own fall speed: a slow drift (the old field ran 1.2 to 5)
      response: 4,          // how fast a column's speed follows its target, per second
      streak: [7, 20],      // a thread's length in cells: head at the bottom, tail fading upward
      gap: [4, 14],         // empty cells between two threads
      curve: 1,             // how the tail fades (1 = a straight line to nothing)
      body: 0.75,           // the tail starts at this share of the head, so the head reads as the thread's end point
      base: 0.46,           // opacity of a resting thread's head, in plum
      live: 0.85,           // opacity of a live thread's head, in crimson
      depth: 0.6,           // the slowest column is this strong; the fastest is 1 (fast = near = stronger)
      liveShare: 0.085,     // part of the threads that are live when the field is built (and in the still frame)
      liveBorn: 0.02,       // part of new threads that come in live
      clearRate: 0.75,      // threads that turn live per second, per 100 columns (keeps the live share near 9%)
      clearMin: 0.12,       // ... and never fewer than this (very narrow screens)
      clearPeak: 0.8,       // how bright the light is as it runs down a thread
      clearPace: 0.05,      // seconds the light takes per cell on its way down
      clearHold: 0.14, clearFade: 2.2,
      catchRadius: 80,      // columns this close to the pointer slow to a stop
      lens: [100, 260],     // the pointer's lens: narrow and tall, like the rule on a chart
      lift: 1.4,            // threads at the centre of the lens come forward by this much (1 = twice as strong)
      dropSpeed: 900,       // a click's light, in CSS px per second
      dropTrail: 0.3,
      click: true
    }
  };

  const COMMON = {
    preset: 'thread',
    theme: 'light',
    fontSize: 12, weight: 500,
    gapX: 0.9,      // extra column gap, in font sizes: wide, so each column reads as its own line
    lineHeight: 1.3,
    tempo: 1,       // overall speed of the lights
    follow: 0.1,    // how fast the columns pick up a downward pointer move, per frame at 60fps
    intro: true,
    still: false,   // true = one static frame (also used for prefers-reduced-motion)
    tapHold: 1.5,   // how long a tap on a touch screen holds the effect
    dpr: 0          // 0 = min(devicePixelRatio, 2)
  };

  // Enterprise palette only. ink = threads at rest, live = the signal.
  const THEMES = {
    // on white or #FFF0F5
    light: {ink: '#13002D', live: '#BC0050', gain: 1},
    // on #13002D
    dark: {ink: '#FCE4EC', live: '#FFFFFF', gain: 1.15}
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
uniform sampler2D uState;   // per cell: r glyph, g level in its thread (head = 1, gap = 0), b light, a ink (0 rest, 1 live)
uniform sampler2D uCols;    // per column: r fall offset in cells, g strength (fast = near = stronger)
uniform vec2 uRes;          // device px
uniform vec2 uCell;
uniform vec2 uAtlasCell;
uniform vec2 uAtlasSize;
uniform float uPad;
uniform ivec2 uGrid;
uniform int uAtlasColumns;
uniform vec3 uInk;
uniform vec3 uLiveInk;
uniform float uBase;
uniform float uLive;
uniform vec2 uPointer;
uniform vec2 uLens;
uniform float uLift;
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
    // the column's glyphs, slid DOWN by its offset, on whole device px so small type stays sharp (rows wrap around)
    float drop = floor(column.r * uCell.y + 0.5);
    float row = floor((frag.y - drop) / uCell.y);
    int stateRow = min(int(mod(row, float(uGrid.y))), uGrid.y - 1);
    vec4 state = texelFetch(uState, ivec2(col, stateRow), 0);
    float level = state.g;
    float heat = state.b;
    if (level + heat > 0.0) {
      int glyph = int(state.r * 255.0 + 0.5);
      vec2 inCell = vec2(frag.x - float(col) * uCell.x, frag.y - drop - row * uCell.y);
      vec2 texel = vec2(float(glyph % uAtlasColumns), float(glyph / uAtlasColumns)) * uAtlasCell + uPad + inCell;
      float coverage = textureLod(uAtlas, texel / uAtlasSize, 0.0).a;
      if (coverage > 0.0) {
        // everything below is the same across one glyph: it uses the glyph's centre
        vec2 center = vec2((float(col) + 0.5) * uCell.x, (row + 0.5) * uCell.y + drop);
        // the pointer's lens: threads inside it come forward, in their own ink
        vec2 away = (center - uPointer) / uLens;
        float lens = clamp(1.0 - dot(away, away), 0.0, 1.0);
        lens *= lens * uPresence;
        float live = step(0.5, state.a);
        float rest = level * column.g * mix(uBase, uLive, live) * (1.0 + uLift * lens);
        rest = min(rest, 1.0) * (1.0 - heat);
        color = vec4((mix(uInk, uLiveInk, live) * rest + uLiveInk * heat) * coverage, (rest + heat) * coverage);
      }
    }
  }
  outColor = color;
}`;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const smoother = v => { const x = clamp(v, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
  const hex = value => { const n = parseInt(String(value).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
  // a whole number in [range[0], range[1]]
  const span = (range, random) => range[0] + Math.floor(random() * (range[1] - range[0] + 1));
  // strength of the cell k places above a thread's head: the head is 1, the tail starts at `body` and fades upward
  const tail = (k, length, o) => (k <= 0 ? 1 : o.body * Math.pow(Math.max(0, 1 - k / length), o.curve));

  const resolve = options => {
    const preset = PRESETS[options.preset] || PRESETS[COMMON.preset];
    const picked = options.theme && typeof options.theme === 'object' ? options.theme : THEMES[options.theme] || THEMES.light;
    const theme = {ink: picked.ink || picked.base || THEMES.light.ink, live: picked.live || THEMES.light.live, gain: picked.gain > 0 ? picked.gain : 1};
    return Object.assign({}, COMMON, preset, options, {theme});
  };

  // Browsers without WebGL2: the resting field, drawn once (the same picture on every load)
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
      const strength = o.depth + (1 - o.depth) * rnd();
      // from below the bottom edge upward: head first, then its tail, then a gap
      let y = h + chh * span(o.gap, rnd) * rnd();
      while (y > -chh) {
        const length = span(o.streak, rnd);
        const live = rnd() < o.liveShare;
        g.fillStyle = live ? o.theme.live : o.theme.ink;
        for (let k = 0; k < length; k++, y -= chh) {
          g.globalAlpha = clamp(tail(k, length, o) * strength * (live ? o.live : o.base) * o.theme.gain, 0, 1);
          g.fillText(CHARS[(rnd() * CHARS.length) | 0], x, y);
        }
        y -= chh * span(o.gap, rnd);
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
      // glyphs are drawn on whole device px, so they are sampled sharp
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
    // x, y: where the pointer is. sx, sy: smoothed (the lens sits here). drag: its downward speed in cells/s
    const pointer = {x: 0, y: 0, sx: 0, sy: 0, inside: false, presence: 0, drag: 0, fresh: true};
    const walkers = [];
    let inkData = [0, 0, 0], liveData = [0, 0, 0];
    let count = 0;
    let data = new Uint8Array(0);
    // per cell. level: strength in its thread (head 1, gap 0). place: cells above the head. reach: the thread's length
    let heat, peak, hold, fade, turned, delay, level, place, reach, born, slot, active;
    // per column. seg*: the thread or gap now coming in at the top
    let off, speed, own, nearness, colData, segKind, segLeft, segLen, segLive;
    let activeCount = 0;
    let introLeft = false, introDone = false;
    let restart = true;   // true = the next build starts from scratch (first build, or set())
    // a still frame is the same picture on every load
    let seed = 1;
    const rnd = () => (still ? (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 : Math.random());
    let clock = 0, clearWait = INTRO_SECONDS + 1.2;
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

    // The next cell to come in at the top of column c. A thread comes in head first, then its fading tail, then a gap.
    const nextCell = (c, i, random, share) => {
      if (segLeft[c] <= 0) {
        if (segKind[c]) { segKind[c] = 0; segLen[c] = segLeft[c] = span(o.gap, random); }
        else { segKind[c] = 1; segLen[c] = segLeft[c] = span(o.streak, random); segLive[c] = random() < share ? 1 : 0; }
      }
      if (segKind[c]) {
        const k = segLen[c] - segLeft[c];
        level[i] = tail(k, segLen[c], o);
        place[i] = k; reach[i] = segLen[c];
        data[i * 4 + 3] = segLive[c] ? 255 : 0;
      } else {
        level[i] = 0; place[i] = 0; reach[i] = 0;
        data[i * 4 + 3] = 0;
      }
      segLeft[c]--;
    };

    // light a cell: it rises to `strength`, holds, then fades back to rest
    const ignite = (i, strength, holdTime, fadeTime, after) => {
      if (slot[i] < 0) {
        slot[i] = activeCount;
        active[activeCount++] = i;
        heat[i] = 0; hold[i] = holdTime; peak[i] = strength; fade[i] = fadeTime; turned[i] = 0; delay[i] = after || 0;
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
      nextCell(c, i, Math.random, o.liveBorn);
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
      // A resize keeps the columns it already has, thread for thread (no jump, no reshuffle, no replayed intro).
      // A still frame is always built from scratch, so it is the same picture on every load.
      const sameType = grid.builtW === grid.cellW && grid.builtH === grid.cellH;
      const kept = restart || still || !off || !sameType ? 0 : Math.min(cols, off.length);
      const old = kept ? {cols: grid.cols, rows: grid.rows, data, level, place, reach, off, own, speed, nearness, segKind, segLeft, segLen, segLive} : null;
      // a light that was on its way down has passed: its cells keep the live ink
      if (old) for (let k = 0; k < activeCount; k++) data[active[k] * 4 + 3] = 255;
      restart = false;
      seed = 1;
      grid.cols = cols; grid.rows = rows; grid.builtW = grid.cellW; grid.builtH = grid.cellH; count = n;
      data = new Uint8Array(n * 4);
      heat = new Float32Array(n); peak = new Float32Array(n); hold = new Float32Array(n); fade = new Float32Array(n);
      delay = new Float32Array(n); level = new Float32Array(n); born = new Float32Array(n);
      turned = new Uint8Array(n); place = new Uint8Array(n); reach = new Uint8Array(n);
      slot = new Int32Array(n).fill(-1); active = new Int32Array(n);
      off = new Float32Array(cols); speed = new Float32Array(cols); own = new Float32Array(cols);
      nearness = new Float32Array(cols); colData = new Float32Array(cols * 2);
      segKind = new Uint8Array(cols); segLeft = new Int16Array(cols); segLen = new Int16Array(cols); segLive = new Uint8Array(cols);
      activeCount = 0; walkers.length = 0;
      introLeft = o.intro && !still && !introDone;
      const threadMean = (o.streak[0] + o.streak[1]) / 2, gapMean = (o.gap[0] + o.gap[1]) / 2;
      for (let c = 0; c < cols; c++) {
        if (c < kept) {
          own[c] = old.own[c]; speed[c] = old.speed[c]; nearness[c] = old.nearness[c];
          segKind[c] = old.segKind[c]; segLeft[c] = old.segLeft[c]; segLen[c] = old.segLen[c]; segLive[c] = old.segLive[c];
          off[c] = old.off[c] % rows;
          const was = Math.floor(old.off[c]), now = Math.floor(off[c]);
          const shared = Math.min(old.rows, rows);
          let above = -1, gapLeft = -1;
          // screen rows, from the one coming in at the top (s = -1) down to the bottom edge
          for (let s = -1; s < rows - 1; s++) {
            const i = wrapRow(s - now) * cols + c;
            if (s < shared - 1) {
              const j = ((((s - was) % old.rows) + old.rows) % old.rows) * old.cols + c;
              data[i * 4] = old.data[j * 4]; data[i * 4 + 3] = old.data[j * 4 + 3];
              level[i] = old.level[j]; place[i] = old.place[j]; reach[i] = old.reach[j];
            } else {
              // the hero grew taller: carry the pattern on downward (a thread ends in its head, then a gap, then a new tail)
              if (above >= 0 && reach[above] && place[above] > 0) {
                place[i] = place[above] - 1; reach[i] = reach[above]; data[i * 4 + 3] = data[above * 4 + 3];
              } else {
                if (gapLeft < 0) gapLeft = above >= 0 && reach[above] ? span(o.gap, rnd) : Math.floor(rnd() * (o.gap[1] + 1));
                if (gapLeft > 0) { gapLeft--; place[i] = 0; reach[i] = 0; data[i * 4 + 3] = 0; }
                else { reach[i] = span(o.streak, rnd); place[i] = reach[i] - 1; data[i * 4 + 3] = rnd() < o.liveShare ? 255 : 0; gapLeft = -1; }
              }
              level[i] = reach[i] ? tail(place[i], reach[i], o) : 0;
              data[i * 4] = (rnd() * CHARS.length) | 0;
            }
            born[i] = -1;
            data[i * 4 + 1] = restValue(i);
            above = i;
          }
          continue;
        }
        // one draw decides both: a fast column reads as near, so it is also the stronger one
        const t = rnd();
        own[c] = o.speed[0] + t * (o.speed[1] - o.speed[0]);
        speed[c] = own[c];
        nearness[c] = o.depth + (1 - o.depth) * t;
        // columns that never fall, and still frames, sit on whole cells
        off[c] = o.speed[1] > 0 ? (still ? Math.floor(rnd() * rows) : rnd() * rows) : 0;
        // the column starts part-way through a thread or a gap
        segKind[c] = rnd() < threadMean / (threadMean + gapMean) ? 1 : 0;
        segLen[c] = span(segKind[c] ? o.streak : o.gap, rnd);
        segLeft[c] = 1 + Math.floor(rnd() * segLen[c]);
        segLive[c] = rnd() < o.liveShare ? 1 : 0;
        // fill it in the order the cells came in: the bottom row is the oldest, the row at the top edge the newest
        const fallen = Math.floor(off[c]);
        for (let j = 0; j < rows; j++) {
          const r = wrapRow(-fallen - 2 - j);
          const i = r * cols + c;
          data[i * 4] = (rnd() * CHARS.length) | 0;
          nextCell(c, i, rnd, o.liveShare);
          // the intro lets the field in from the top down
          const screenRow = wrapRow(r + fallen);
          born[i] = introLeft ? INTRO_SECONDS * (0.7 * screenRow / rows + 0.3 * Math.random()) : -1;
          data[i * 4 + 1] = born[i] >= 0 ? 0 : restValue(i);
        }
      }
      gl.bindTexture(gl.TEXTURE_2D, stateTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      dirty = false;
    };

    const syncTheme = () => {
      inkData = hex(o.theme.ink);
      liveData = hex(o.theme.live);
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

    // ----- the lights: all of them travel down -----

    // A light runs down the thread that cell i belongs to, from its faint top to its head. As it passes, each cell
    // takes the live ink: the thread stays crimson until it falls off the bottom.
    const clearThread = (i, power) => {
      const length = reach[i];
      if (!length) return false;
      const c = i % grid.cols, r = (i / grid.cols) | 0;
      const seam = wrapRow(-1 - Math.floor(off[c]));                 // the row just coming in at the top
      const up = Math.min(length - 1 - place[i], wrapRow(r - seam)); // cells of this thread above i that are in already
      const top = wrapRow(r - up);
      const room = wrapRow(seam - top) || grid.rows;                 // cells from there down to the bottom edge
      const cells = Math.min(up + place[i] + 1, room);
      const pace = o.clearPace / Math.max(o.tempo, 0.2);
      for (let k = 0; k < cells; k++) {
        const cell = wrapRow(top + k) * grid.cols + c;
        if (!reach[cell]) break;
        ignite(cell, power * (0.4 + 0.6 * level[cell]), o.clearHold, o.clearFade, k * pace);
      }
      return true;
    };

    // A click: on a thread, that thread clears. In a gap, a faint light drops straight down to the next thread.
    const spawnDrop = (x, y) => {
      const i = cellAt(x, y);
      if (i < 0) return;
      if (reach[i]) { clearThread(i, 1); return; }
      ignite(i, o.dropTrail, 0.05, 0.5, 0);
      if (walkers.length < MAX_WALKERS) {
        walkers.push({c: Math.floor(x / grid.cellW), y, carry: 0, life: canvas.height - y, speed: o.dropSpeed * view.ratio});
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
          if (reach[i]) { clearThread(i, 1); w.life = 0; break; }
          ignite(i, o.dropTrail, 0.05, 0.5, 0);
        }
        if (w.life <= 0) walkers.splice(k, 1);
      }
    };

    // Now and then one resting thread clears. That is the only thing the field does by itself, besides falling.
    const ambient = dt => {
      if (!count || o.clearRate <= 0 || introLeft) return;
      clearWait -= dt * o.tempo;
      if (clearWait > 0) return;
      const rate = Math.max(o.clearMin, o.clearRate * grid.cols / 100);
      clearWait = (0.5 + Math.random()) / rate;
      for (let tries = 0; tries < 12; tries++) {
        const i = (Math.random() * count) | 0;
        if (!reach[i] || data[i * 4 + 3] || slot[i] >= 0) continue;
        clearThread(i, o.clearPeak);
        break;
      }
    };

    // A lit cell rises fast, holds, then fades. The moment the light arrives the figure ticks over once and takes
    // the live ink; it does not keep changing.
    const settle = dt => {
      const attack = 1 - Math.exp(-dt / 0.04);
      for (let k = 0; k < activeCount;) {
        const i = active[k];
        if (delay[i] > 0) { delay[i] -= dt; k++; continue; }
        if (!turned[i]) {
          turned[i] = 1;
          data[i * 4] = randomGlyph();
          data[i * 4 + 3] = 255;
        }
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
        colData[c * 2 + 1] = nearness[c];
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
      gl.uniform3fv(u.uInk, inkData);
      gl.uniform3fv(u.uLiveInk, liveData);
      gl.uniform1f(u.uBase, clamp(o.base * o.theme.gain, 0, 1));
      gl.uniform1f(u.uLive, clamp(o.live * o.theme.gain, 0, 1));
      gl.uniform2f(u.uPointer, pointer.sx, pointer.sy);
      gl.uniform2f(u.uLens, Math.max(1, o.lens[0] * view.ratio), Math.max(1, o.lens[1] * view.ratio));
      gl.uniform1f(u.uLift, o.lift);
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
        for (let c = 0; c < grid.cols; c++) { colData[c * 2] = off[c]; colData[c * 2 + 1] = nearness[c]; }
        draw();
        return;
      }
      if (!visible || document.hidden) return;
      const dt = last ? clamp((now - last) / 1000, 0.0005, 0.05) : 1 / 60;
      last = now;
      clock += dt;

      // presence fades the pointer's lens in and out
      const goal = pointer.inside ? 1 : 0;
      pointer.presence += (goal - pointer.presence) * (1 - Math.exp(-dt / (goal ? 0.25 : 0.6)));
      if (Math.abs(goal - pointer.presence) < 0.002) pointer.presence = goal;
      const py = pointer.sy;
      const follow = 1 - Math.exp(-dt / 0.09);
      pointer.sx += (pointer.x - pointer.sx) * follow;
      pointer.sy += (pointer.y - pointer.sy) * follow;
      // only a DOWNWARD pointer move drags the columns under it
      const ease = 1 - Math.pow(1 - o.follow, dt * 60);
      const down = clamp((pointer.sy - py) / grid.cellH / dt, 0, 12);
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
        restart = true; introDone = false; clock = 0; clearWait = INTRO_SECONDS + 1.2;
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
