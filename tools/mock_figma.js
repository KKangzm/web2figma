// Strict-ish mock of the Figma plugin API, used to run code.js in Node and dump the resulting tree.
// usage: node mock_figma.js <code.js> <out.json> [targetType]
const fs = require('fs');
const vm = require('vm');
const [, , CODE, OUT, TARGET_TYPE = 'FRAME'] = process.argv;

const problems = [];
function fail(msg) { const e = new Error(msg); problems.push(msg); throw e; }
const isNum = v => typeof v === 'number' && Number.isFinite(v);
function checkKeys(obj, allowed, where) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) fail(`${where}: unrecognized key '${k}'`);
}
function checkRGB(c, where, alpha) {
  checkKeys(c, alpha ? ['r', 'g', 'b', 'a'] : ['r', 'g', 'b'], where);
  for (const k of alpha ? ['r', 'g', 'b', 'a'] : ['r', 'g', 'b']) if (!isNum(c[k]) || c[k] < 0 || c[k] > 1) fail(`${where}: bad ${k}=${c[k]}`);
}
function checkPaints(ps, where) {
  if (!Array.isArray(ps)) fail(where + ': paints not array');
  for (const p of ps) {
    if (p.type === 'SOLID') { checkKeys(p, ['type', 'color', 'opacity', 'visible', 'blendMode'], where); checkRGB(p.color, where + '.color'); if (p.opacity !== undefined && (!isNum(p.opacity) || p.opacity < 0 || p.opacity > 1)) fail(where + ': opacity'); }
    else if (p.type === 'GRADIENT_LINEAR') {
      checkKeys(p, ['type', 'gradientTransform', 'gradientStops', 'opacity', 'visible', 'blendMode'], where);
      const t = p.gradientTransform; if (!Array.isArray(t) || t.length !== 2 || t.some(r => r.length !== 3 || r.some(v => !isNum(v)))) fail(where + ': gradientTransform');
      for (const s of p.gradientStops) { checkKeys(s, ['position', 'color'], where + '.stop'); checkRGB(s.color, where + '.stop.color', true); if (!(s.position >= 0 && s.position <= 1)) fail(where + ': stop pos'); }
    } else if (p.type === 'IMAGE') { checkKeys(p, ['type', 'imageHash', 'scaleMode', 'scalingFactor', 'opacity', 'visible', 'blendMode'], where); if (typeof p.imageHash !== 'string') fail(where + ': imageHash'); if (!['FILL', 'FIT', 'CROP', 'TILE'].includes(p.scaleMode)) fail('scaleMode'); if (p.scalingFactor !== undefined && (p.scaleMode !== 'TILE' || !(p.scalingFactor > 0))) fail('scalingFactor'); }
    else fail(where + ': paint type ' + p.type);
  }
}
function checkEffects(es, node) {
  for (const e of es) {
    if (e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') {
      checkKeys(e, ['type', 'color', 'offset', 'radius', 'spread', 'visible', 'blendMode', 'showShadowBehindNode'], 'effect');
      checkRGB(e.color, 'effect.color', true);
      if (!isNum(e.radius) || e.radius < 0) fail('effect radius');
      if (e.type === 'INNER_SHADOW' && 'showShadowBehindNode' in e) fail('inner shadow showShadowBehindNode');
      if (node.type === 'TEXT' && e.spread) fail('spread on text');
    } else if (e.type === 'BACKGROUND_BLUR' || e.type === 'LAYER_BLUR') {
      checkKeys(e, ['type', 'radius', 'visible', 'blurType'], 'blur');
    } else fail('effect type ' + e.type);
  }
}

let nid = 1;
const allFonts = [
  ['Microsoft YaHei', 'Regular'], ['Microsoft YaHei', 'Bold'], ['Microsoft YaHei', 'Light'],
  ['Microsoft YaHei UI', 'Regular'], ['Microsoft YaHei UI', 'Bold'], ['Inter', 'Regular'], ['Inter', 'Bold'], ['Inter', 'Medium'],
  ['Noto Sans SC', 'Regular'], ['Noto Sans SC', 'Bold'],
];
const loaded = new Set();

class BaseNode {
  constructor(type) { this.id = (nid++) + ':1'; this.type = type; this.name = ''; this.parent = null; this._x = 0; this._y = 0; this.width = 100; this.height = 100; this.opacity = 1; this._rt = null; this.layoutPositioning = 'AUTO'; this._lsh = 'FIXED'; this._lsv = 'FIXED'; }
  get x() { return this._x; } set x(v) { if (!isNum(v)) fail('x NaN on ' + this.name); this._x = v; this._rt = null; }
  get y() { return this._y; } set y(v) { if (!isNum(v)) fail('y NaN on ' + this.name); this._y = v; this._rt = null; }
  set relativeTransform(m) { if (m.length !== 2 || m.some(r => r.length !== 3 || r.some(v => !isNum(v)))) fail('bad relativeTransform'); this._rt = m; this._x = m[0][2]; this._y = m[1][2]; }
  get relativeTransform() { return this._rt || [[1, 0, this._x], [0, 1, this._y]]; }
  resize(w, h) { if (!(w >= 0.01) || !(h >= 0.01)) fail(`resize ${w}x${h} on ${this.type} ${this.name}`); this.width = w; this.height = h; }
  resizeWithoutConstraints(w, h) { this.resize(w, h); }
  set layoutSizingHorizontal(v) {
    if (!['FIXED', 'HUG', 'FILL'].includes(v)) fail('layoutSizingHorizontal ' + v);
    if (v === 'HUG' && !(this.type === 'TEXT' || (this.layoutMode && this.layoutMode !== 'NONE'))) fail('HUG on non-AL ' + this.type + ' ' + this.name);
    if (v === 'FILL' && !(this.parent && this.parent.layoutMode && this.parent.layoutMode !== 'NONE')) fail('FILL without AL parent');
    this._lsh = v;
  }
  get layoutSizingHorizontal() { return this._lsh; }
  set layoutSizingVertical(v) {
    if (!['FIXED', 'HUG', 'FILL'].includes(v)) fail('layoutSizingVertical ' + v);
    if (v === 'HUG' && !(this.type === 'TEXT' || (this.layoutMode && this.layoutMode !== 'NONE'))) fail('HUG(v) on non-AL ' + this.type + ' ' + this.name);
    if (v === 'FILL' && !(this.parent && this.parent.layoutMode && this.parent.layoutMode !== 'NONE')) fail('FILL(v) without AL parent');
    this._lsv = v;
  }
  get layoutSizingVertical() { return this._lsv; }
  set layoutPositioning(v) { if (v === 'ABSOLUTE' && !(this.parent && this.parent.layoutMode && this.parent.layoutMode !== 'NONE')) fail('ABSOLUTE without AL parent'); this._lp = v; }
  get layoutPositioning() { return this._lp || 'AUTO'; }
  set effects(v) { checkEffects(v, this); this._effects = v; }
  get effects() { return this._effects || []; }
  set fills(v) { checkPaints(v, 'fills ' + this.name); this._fills = v; }
  get fills() { return this._fills || []; }
  set strokes(v) { checkPaints(v, 'strokes'); this._strokes = v; }
  get strokes() { return this._strokes || []; }
  dump() {
    const o = { type: this.type, name: this.name, x: this._x, y: this._y, w: this.width, h: this.height };
    for (const k of ['opacity', 'clipsContent', 'cornerRadius', 'topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius', 'strokeWeight', 'strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight', 'strokeAlign', 'dashPattern',
      'layoutMode', 'itemSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'primaryAxisAlignItems', 'counterAxisAlignItems', 'primaryAxisSizingMode', 'counterAxisSizingMode',
      'characters', 'fontSize', 'fontName', 'lineHeight', 'letterSpacing', 'textAlignHorizontal', 'textAutoResize', 'textTruncation', 'maxLines', 'textDecoration', 'svg']) if (this[k] !== undefined) o[k] = this[k];
    if (this._rt) o.rt = this._rt;
    if (this._ranges) o.ranges = this._ranges;
    o.fills = this._fills; o.strokes = this._strokes; o.effects = this._effects;
    o.layoutPositioning = this.layoutPositioning; o.lsh = this._lsh; o.lsv = this._lsv;
    if (this.mainComponent) o.instanceOf = this.mainComponent.id;
    if (this.children) o.children = this.children.map(c => c.dump());
    o.id = this.id;
    return o;
  }
}
class FrameNode extends BaseNode {
  constructor(type = 'FRAME') { super(type); this.children = []; this.clipsContent = true; this._fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }]; this.layoutMode = 'NONE'; }
  appendChild(c) { if (c.parent) c.parent.children.splice(c.parent.children.indexOf(c), 1); this.children.push(c); c.parent = this; }
  set primaryAxisAlignItems(v) { if (!['MIN', 'MAX', 'CENTER', 'SPACE_BETWEEN'].includes(v)) fail('primaryAxisAlignItems ' + v); this._pa = v; }
  get primaryAxisAlignItems() { return this._pa; }
  set counterAxisAlignItems(v) { if (!['MIN', 'MAX', 'CENTER', 'BASELINE'].includes(v)) fail('counterAxisAlignItems ' + v); this._ca = v; }
  get counterAxisAlignItems() { return this._ca; }
  _fillConflict(axisIsPrimary) {
    const horiz = (this.layoutMode === 'HORIZONTAL') === axisIsPrimary;
    for (const c of this.children) if (c.layoutPositioning !== 'ABSOLUTE' && (horiz ? c._lsh : c._lsv) === 'FILL') fail('hug axis with FILL child: ' + this.name + ' > ' + c.name);
  }
  set primaryAxisSizingMode(v) { if (!['FIXED', 'AUTO'].includes(v)) fail('primaryAxisSizingMode ' + v); if (v === 'AUTO') this._fillConflict(true); if (v === 'AUTO' && this._pa === 'SPACE_BETWEEN') problems.push('warn: AUTO + SPACE_BETWEEN on ' + this.name); this._ps = v; }
  get primaryAxisSizingMode() { return this._ps; }
  set counterAxisSizingMode(v) { if (!['FIXED', 'AUTO'].includes(v)) fail('counterAxisSizingMode ' + v); if (v === 'AUTO') this._fillConflict(false); this._cs = v; }
  get counterAxisSizingMode() { return this._cs; }
  set itemSpacing(v) { if (!isNum(v)) fail('itemSpacing'); this._is = v; }
  get itemSpacing() { return this._is; }
  set cornerRadius(v) { if (!isNum(v) || v < 0) fail('cornerRadius ' + v); this._cr = v; }
  get cornerRadius() { return this._cr; }
  createInstance() { if (this.type !== 'COMPONENT') fail('createInstance on non-component'); const i = new FrameNode('INSTANCE'); i.mainComponent = this; i.width = this.width; i.height = this.height; i._fills = this._fills; i.clipsContent = this.clipsContent; return i; }
}
class RectNode extends BaseNode { constructor() { super('RECTANGLE'); this._fills = [{ type: 'SOLID', color: { r: 0.85, g: 0.85, b: 0.85 } }]; } set cornerRadius(v) { if (!isNum(v) || v < 0) fail('cornerRadius'); this._cr = v; } get cornerRadius() { return this._cr; } }
class TextNode extends BaseNode {
  constructor() { super('TEXT'); this._font = { family: 'Inter', style: 'Regular' }; this._chars = ''; this._fills = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }]; this.textAutoResize = 'WIDTH_AND_HEIGHT'; }
  set fontName(f) { checkKeys(f, ['family', 'style'], 'fontName'); if (!loaded.has(f.family + '|' + f.style)) fail('font not loaded ' + f.family + ' ' + f.style); this._font = f; }
  get fontName() { return this._font; }
  set characters(v) { if (!loaded.has(this._font.family + '|' + this._font.style)) fail('characters before font loaded'); this._chars = v; }
  get characters() { return this._chars; }
  set fontSize(v) { if (!(v >= 1)) fail('fontSize ' + v); this._fs = v; }
  get fontSize() { return this._fs; }
  set lineHeight(v) { checkKeys(v, ['value', 'unit'], 'lineHeight'); this._lh = v; }
  get lineHeight() { return this._lh; }
  set letterSpacing(v) { checkKeys(v, ['value', 'unit'], 'letterSpacing'); this._ls = v; }
  get letterSpacing() { return this._ls; }
  set textAutoResize(v) { if (!['NONE', 'WIDTH_AND_HEIGHT', 'HEIGHT', 'TRUNCATE'].includes(v)) fail('textAutoResize ' + v); this._tar = v; }
  get textAutoResize() { return this._tar; }
  set textAlignHorizontal(v) { if (!['LEFT', 'CENTER', 'RIGHT', 'JUSTIFIED'].includes(v)) fail('align ' + v); this._tah = v; }
  get textAlignHorizontal() { return this._tah; }
  set textTruncation(v) { if (!['DISABLED', 'ENDING'].includes(v)) fail('textTruncation'); this._tt = v; }
  get textTruncation() { return this._tt; }
  set maxLines(v) { this._ml = v; } get maxLines() { return this._ml; }
  _rng(s, e) { if (!(Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e <= this._chars.length && s < e)) fail('bad range ' + s + '-' + e + ' len ' + this._chars.length); (this._ranges = this._ranges || []); }
  setRangeFontName(s, e, f) { this._rng(s, e); checkKeys(f, ['family', 'style'], 'rangeFont'); if (!loaded.has(f.family + '|' + f.style)) fail('range font not loaded'); this._ranges.push({ s, e, k: 'font', v: f }); }
  setRangeFontSize(s, e, v) { this._rng(s, e); if (!(v >= 1)) fail('range size'); this._ranges.push({ s, e, k: 'size', v }); }
  setRangeFills(s, e, v) { this._rng(s, e); checkPaints(v, 'rangeFills'); this._ranges.push({ s, e, k: 'fills', v }); }
  setRangeLetterSpacing(s, e, v) { this._rng(s, e); checkKeys(v, ['value', 'unit'], 'rangeLS'); this._ranges.push({ s, e, k: 'ls', v }); }
  setRangeTextDecoration(s, e, v) { this._rng(s, e); if (!['NONE', 'UNDERLINE', 'STRIKETHROUGH'].includes(v)) fail('range deco'); this._ranges.push({ s, e, k: 'deco', v }); }
  // crude width estimate so anchored placement works in the mock
  get width() { if (this._tar === 'WIDTH_AND_HEIGHT') return Math.max(1, [...this._chars].reduce((s, ch) => s + (ch.charCodeAt(0) > 255 ? 1 : 0.55), 0) * (this._fs || 12)); return this._w; }
  set width(v) { this._w = v; }
}
class PageNode { constructor() { this.type = 'PAGE'; this.name = 'Page 1'; this.children = []; this.selection = []; this.parent = { type: 'DOCUMENT' }; this.id = '0:1'; } appendChild(c) { if (c.parent && c.parent.children) c.parent.children.splice(c.parent.children.indexOf(c), 1); this.children.push(c); c.parent = this; } }

const page = new PageNode();
let targetNode = null;
if (TARGET_TYPE === 'SECTION') { targetNode = new FrameNode('SECTION'); targetNode.name = 'Section'; targetNode.resize(800, 600); page.appendChild(targetNode); }
else if (TARGET_TYPE === 'FRAME') { targetNode = new FrameNode('FRAME'); targetNode.name = 'Existing'; targetNode.resize(1920, 1080); targetNode.x = 100; targetNode.y = 50; page.appendChild(targetNode); }
else if (TARGET_TYPE === 'PAGE') { targetNode = page; }
else if (TARGET_TYPE === 'FRAME2') { targetNode = new FrameNode('FRAME'); targetNode.name = 'Existing'; targetNode.resize(1920, 1080); targetNode.x = 100; targetNode.y = 50; page.appendChild(targetNode); const prev = new FrameNode('FRAME'); prev.name = '首页 · 1920 · 浅色'; prev.resize(1920, 2512); prev.x = 2220; prev.y = 50; page.appendChild(prev); }
else if (TARGET_TYPE === 'NESTED') { const outer = new FrameNode('FRAME'); outer.name = 'Outer'; outer.resize(3000, 2000); outer.x = 10; outer.y = 20; page.appendChild(outer); targetNode = new FrameNode('FRAME'); targetNode.name = 'Inner'; targetNode.resize(100, 100); outer.appendChild(targetNode); }
let closed = null;
const images = {};
const uiMessages = [];
const figma = {
  currentPage: page,
  root: { name: '26年下半年模版设计', type: 'DOCUMENT' },
  showUI: () => {},
  ui: { postMessage: (m) => { uiMessages.push(m); }, onmessage: null },
  on: () => {},
  notify: (m) => { console.log('[notify]', m); },
  closePlugin: (m) => { closed = m || ''; console.log('[closePlugin]', m); },
  listAvailableFontsAsync: async () => allFonts.map(([family, style]) => ({ fontName: { family, style } })),
  loadFontAsync: async (f) => { if (!allFonts.some(([a, b]) => a === f.family && b === f.style)) throw new Error('font missing ' + f.family + ' ' + f.style); loaded.add(f.family + '|' + f.style); },
  createFrame: () => new FrameNode(),
  createComponent: () => new FrameNode('COMPONENT'),
  createRectangle: () => new RectNode(),
  createText: () => new TextNode(),
  createNodeFromSvg: (svg) => {
    if (typeof svg !== 'string' || !svg.startsWith('<svg')) fail('bad svg');
    const f = new FrameNode(); f._fills = []; f.svg = svg;
    const w = +(svg.match(/\swidth="([\d.]+)"/) || [])[1] || 100, h = +(svg.match(/\sheight="([\d.]+)"/) || [])[1] || 100;
    f.width = w; f.height = h; return f;
  },
  createImage: (bytes) => { if (!(bytes instanceof Uint8Array) || bytes.length < 10) fail('bad image bytes'); const hash = 'h' + Object.keys(images).length; images[hash] = Buffer.from(bytes).toString('base64'); return { hash }; },
  base64Decode: (s) => new Uint8Array(Buffer.from(s, 'base64')),
  getNodeByIdAsync: async (id) => targetNode,
  setCurrentPageAsync: async (p) => { figma.currentPage = p; },
  viewport: { scrollAndZoomIntoView: () => {} },
};
const sandbox = { __html__: '<html></html>', figma, console, setTimeout, Math, JSON, Object, Array, Set, Map, Promise, String, Number, Error, isNaN, parseFloat, parseInt };
vm.createContext(sandbox);
const t0 = Date.now();
const codeText = fs.readFileSync(CODE, 'utf8');
sandbox.PAYLOAD_NAME = (codeText.match(/"frameName":"([^"]+)"/) || [])[1];
vm.runInContext(codeText, sandbox, { filename: 'code.js' });
const wait = () => new Promise(r => setTimeout(r, 50));
(async () => {
  if (process.env.RELAY_JOB) {
    const job = JSON.parse(fs.readFileSync(process.env.RELAY_JOB, 'utf8'));
    if (typeof figma.ui.onmessage !== 'function') { console.log('relay: no onmessage handler'); process.exit(2); }
    figma.ui.onmessage({ type: 'job', job });
    for (let i = 0; i < 600 && !uiMessages.some(m => m.type === 'result'); i++) await wait();
    const res = uiMessages.find(m => m.type === 'result');
    fs.writeFileSync(OUT, JSON.stringify({ res, problems, info: uiMessages.filter(m => m.type === 'info').length, page: page.children.map(c => c.dump ? c.dump() : null), images }));
    console.log('relay result:', JSON.stringify(res && res.result).slice(0, 400));
    console.log('problems:', problems.length, problems.slice(0, 10));
    return;
  }
  for (let i = 0; i < 400 && closed === null; i++) await wait();
  const out = { closed, problems, page: page.children.map(c => c.dump ? c.dump() : null), images, ms: Date.now() - t0 };
  const rootNode = (function f(list) { for (const c of list) { if (c.name && c.name === (sandbox.PAYLOAD_NAME || '')) return c; if (c.children) { const r = f(c.children); if (r) return r; } } return null; })(page.children);
  console.log('placed in', rootNode && rootNode.parent ? rootNode.parent.type + ':' + rootNode.parent.name : '?', 'at', rootNode && rootNode.x, rootNode && rootNode.y, 'size', rootNode && rootNode.width, rootNode && rootNode.height, 'sectionSize', targetNode && targetNode.type === 'SECTION' ? targetNode.width + 'x' + targetNode.height : '');
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log('problems:', problems.length, problems.slice(0, 20));
})();
