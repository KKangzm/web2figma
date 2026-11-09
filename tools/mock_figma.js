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
    if (p.type === 'SOLID') { checkKeys(p, ['type', 'color', 'opacity', 'visible', 'blendMode', 'boundVariables'], where); checkAlias(p.boundVariables, ['color'], where); checkRGB(p.color, where + '.color'); if (p.opacity !== undefined && (!isNum(p.opacity) || p.opacity < 0 || p.opacity > 1)) fail(where + ': opacity'); }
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
      checkKeys(e, ['type', 'color', 'offset', 'radius', 'spread', 'visible', 'blendMode', 'showShadowBehindNode', 'boundVariables'], 'effect'); checkAlias(e.boundVariables, ['color', 'radius', 'spread', 'offsetX', 'offsetY'], 'effect');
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

// ---------- registries: variables, styles, components ----------
const VARS = { collections: [], byId: new Map() };
const STYLES = { text: [], effect: [], byId: new Map() };
const NODES = new Map();  // every created node by id (for INSTANCE_SWAP defaults and swaps)
let vid = 1, pid = 1;
function checkAlias(bv, fields, where) {
  if (bv === undefined) return;
  for (const k of Object.keys(bv)) {
    if (!fields.includes(k)) fail(where + ': cannot bind ' + k);
    const a = bv[k];
    if (!a || a.type !== 'VARIABLE_ALIAS' || !VARS.byId.has(a.id)) fail(where + ': bad variable alias for ' + k);
  }
}
function isVar(v) { return v && VARS.byId.get(v.id) === v; }
class VariableCollection {
  constructor(name) { this.id = 'VariableCollectionId:' + (vid++); this.name = name; this.modes = [{ modeId: this.id + '/m1', name: 'Mode 1' }]; this.variableIds = []; this._pd = {}; }
  get defaultModeId() { return this.modes[0].modeId; }
  addMode(name) { if (typeof name !== 'string' || !name) fail('addMode name'); const id = this.id + '/m' + (this.modes.length + 1); this.modes.push({ modeId: id, name }); return id; }
  renameMode(id, name) { const m = this.modes.find(x => x.modeId === id); if (!m) fail('renameMode: unknown mode'); m.name = name; }
  remove() { VARS.collections.splice(VARS.collections.indexOf(this), 1); for (const id of this.variableIds) VARS.byId.delete(id); this._removed = true; }
  setSharedPluginData(ns, k, v) { this._pd[ns + '/' + k] = String(v); }
  getSharedPluginData(ns, k) { return this._pd[ns + '/' + k] || ''; }
}
const SCOPES = { COLOR: ['ALL_SCOPES', 'ALL_FILLS', 'FRAME_FILL', 'SHAPE_FILL', 'TEXT_FILL', 'STROKE_COLOR', 'EFFECT_COLOR'],
  FLOAT: ['ALL_SCOPES', 'TEXT_CONTENT', 'CORNER_RADIUS', 'WIDTH_HEIGHT', 'GAP', 'OPACITY', 'STROKE_FLOAT', 'EFFECT_FLOAT', 'FONT_SIZE', 'LINE_HEIGHT', 'LETTER_SPACING'] };
class Variable {
  constructor(name, coll, type) {
    if (!(coll instanceof VariableCollection)) fail('createVariable: pass the collection object (dynamic-page)');
    if (!['COLOR', 'FLOAT', 'STRING', 'BOOLEAN'].includes(type)) fail('createVariable type ' + type);
    if (!name || /[.{}]/.test(name)) fail('bad variable name ' + name);
    for (const id of coll.variableIds) if (VARS.byId.get(id).name === name) fail('duplicate variable name ' + name);
    this.id = 'VariableID:' + (vid++); this.name = name; this.resolvedType = type; this.variableCollectionId = coll.id; this.valuesByMode = {}; this._coll = coll; this._scopes = ['ALL_SCOPES'];
    coll.variableIds.push(this.id); VARS.byId.set(this.id, this);
  }
  setValueForMode(modeId, v) {
    if (!this._coll.modes.some(m => m.modeId === modeId)) fail('setValueForMode: unknown mode for ' + this.name);
    if (this.resolvedType === 'COLOR') { checkKeys(v, ['r', 'g', 'b', 'a'], 'variable ' + this.name); for (const k of ['r', 'g', 'b']) if (!(v[k] >= 0 && v[k] <= 1)) fail('variable colour ' + this.name); }
    if (this.resolvedType === 'FLOAT' && !isNum(v)) fail('variable float ' + this.name + ' = ' + v);
    this.valuesByMode[modeId] = v;
  }
  set scopes(v) { for (const sc of v) if (!(SCOPES[this.resolvedType] || []).includes(sc)) fail('scope ' + sc + ' not valid for ' + this.resolvedType); this._scopes = v; }
  get scopes() { return this._scopes; }
  remove() { VARS.byId.delete(this.id); }
}
const alias = v => ({ type: 'VARIABLE_ALIAS', id: v.id });
const BINDABLE = ['width', 'height', 'itemSpacing', 'counterAxisSpacing', 'paddingLeft', 'paddingRight', 'paddingTop', 'paddingBottom',
  'topLeftRadius', 'topRightRadius', 'bottomLeftRadius', 'bottomRightRadius', 'strokeWeight', 'opacity', 'visible', 'characters', 'minWidth', 'maxWidth'];
class Style {
  constructor(type) { this.id = 'S:' + (pid++) + ',' + type; this.type = type; this.name = ''; this._pd = {}; (type === 'TEXT' ? STYLES.text : STYLES.effect).push(this); STYLES.byId.set(this.id, this); }
  set fontName(f) { checkKeys(f, ['family', 'style'], 'style fontName'); if (!loaded.has(f.family + '|' + f.style)) fail('style font not loaded ' + f.family); this._font = f; }
  get fontName() { return this._font; }
  set fontSize(v) { if (!(v >= 1)) fail('style fontSize'); this._fs = v; } get fontSize() { return this._fs; }
  set lineHeight(v) { checkKeys(v, ['value', 'unit'], 'style lineHeight'); this._lh = v; } get lineHeight() { return this._lh; }
  set letterSpacing(v) { checkKeys(v, ['value', 'unit'], 'style letterSpacing'); this._ls = v; } get letterSpacing() { return this._ls; }
  set effects(v) { checkEffects(v, { type: 'STYLE' }); this._effects = v; } get effects() { return this._effects || []; }
  remove() { const l = this.type === 'TEXT' ? STYLES.text : STYLES.effect; l.splice(l.indexOf(this), 1); STYLES.byId.delete(this.id); }
  setSharedPluginData(ns, k, v) { this._pd[ns + '/' + k] = String(v); }
  getSharedPluginData(ns, k) { return this._pd[ns + '/' + k] || ''; }
}
function insideOf(n, types) { for (let p = n.parent; p && p.type; p = p.parent) if (types.includes(p.type)) return p; return null; }
function propOwner(main) { return main.parent && main.parent.type === 'COMPONENT_SET' ? main.parent : main; }
function variantProps(name) {
  const o = {};
  for (const part of String(name).split(', ')) { const i = part.indexOf('='); if (i <= 0) return null; o[part.slice(0, i)] = part.slice(i + 1); }
  return o;
}
function cloneNode(n, inInstance) {
  const c = Object.create(Object.getPrototypeOf(n));
  // plain-object state (explicit modes, bindings, property refs) must not be shared with the original
  const own = v => (v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype) ? Object.assign({}, v) : v;
  for (const k of Object.keys(n)) if (k !== 'parent' && k !== 'children' && k !== 'id') c[k] = own(n[k]);
  c.id = (nid++) + (inInstance ? ':I' : ':1');
  c.parent = null;
  c._pd = Object.assign({}, n._pd || {});
  if (n.children) { c.children = []; for (const ch of n.children) { const cc = cloneNode(ch, inInstance); cc.parent = c; c.children.push(cc); } }
  if (inInstance) c._inInstance = true;
  NODES.set(c.id, c);
  return c;
}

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
  setSharedPluginData(ns, k, v) { (this._pd = this._pd || {})[ns + '/' + k] = String(v); }
  getSharedPluginData(ns, k) { return (this._pd || {})[ns + '/' + k] || ''; }
  remove() { if (this.parent && this.parent.children) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; this._removed = true; }
  setBoundVariable(field, v) {
    if (!BINDABLE.includes(field)) fail('setBoundVariable: field ' + field);
    if (v === null) { if (this._bound) delete this._bound[field]; if (this._boundIds) delete this._boundIds[field]; return; }
    if (!isVar(v)) fail('setBoundVariable: not a variable');
    if (field !== 'visible' && field !== 'characters' && v.resolvedType !== 'FLOAT') fail('setBoundVariable ' + field + ' needs FLOAT');
    if (/^padding|itemSpacing|counterAxisSpacing/.test(field) && !(this.layoutMode && this.layoutMode !== 'NONE')) fail('setBoundVariable ' + field + ' without auto layout on ' + this.name);
    (this._bound = this._bound || {})[field] = v.name;
    (this._boundIds = this._boundIds || {})[field] = v.id;
  }
  get boundVariables() {
    const o = {};
    for (const [k, id] of Object.entries(this._boundIds || {})) o[k] = { type: 'VARIABLE_ALIAS', id };
    const f = this._fills || [];
    if (f.some(p => p.boundVariables)) o.fills = f.map(p => (p.boundVariables || {}).color || null);
    return o;
  }
  setExplicitVariableModeForCollection(coll, modeId) {
    if (!['FRAME', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE', 'SECTION'].includes(this.type)) fail('explicit mode on ' + this.type);
    const c = typeof coll === 'string' ? VARS.collections.find(x => x.id === coll) : coll;
    if (!c || !c.modes.some(m => m.modeId === modeId)) fail('explicit mode: unknown collection/mode');
    (this._modes = this._modes || {})[c.name] = c.modes.find(m => m.modeId === modeId).name;
  }
  async setEffectStyleIdAsync(id) {
    if (id === '') { this._effectStyle = undefined; this._effectStyleId = ''; return; }
    const st = STYLES.byId.get(id); if (!st || st.type !== 'EFFECT') fail('setEffectStyleIdAsync: unknown style');
    this._effectStyle = st.name; this._effectStyleId = id; this._effects = st.effects;
  }
  get effectStyleId() { return this._effectStyleId || ''; }
  setEffectStyleId() { fail('setEffectStyleId (sync) is not allowed with dynamic-page'); }
  set componentPropertyReferences(refs) {
    const comp = this.type === 'COMPONENT' ? null : insideOf(this, ['COMPONENT']);
    if (!comp) fail('componentPropertyReferences outside a component: ' + this.name);
    const owner = propOwner(comp);
    for (const [k, key] of Object.entries(refs || {})) {
      const def = (owner._defs || {})[key];
      if (!def) fail('componentPropertyReferences: unknown property ' + key + ' on ' + owner.name);
      if (k === 'characters' && (this.type !== 'TEXT' || def.type !== 'TEXT')) fail('characters ref needs TEXT layer + TEXT property');
      else if (k === 'visible' && def.type !== 'BOOLEAN') fail('visible ref needs BOOLEAN property');
      else if (k === 'mainComponent' && (this.type !== 'INSTANCE' || def.type !== 'INSTANCE_SWAP')) fail('mainComponent ref needs INSTANCE layer + INSTANCE_SWAP property');
      else if (!['characters', 'visible', 'mainComponent'].includes(k)) fail('componentPropertyReferences key ' + k);
    }
    this._cpr = Object.assign({}, refs);
  }
  get componentPropertyReferences() { return this._cpr || null; }
  // like Figma: the duplicate's parent is the current page, not the original's parent
  clone() { const c = cloneNode(this, false); page.appendChild(c); return c; }
  findAll(fn) { const out = []; const rec = n => { for (const c of n.children || []) { if (!fn || fn(c)) out.push(c); rec(c); } }; rec(this); return out; }
  findOne(fn) { return this.findAll(fn)[0] || null; }
  async getMainComponentAsync() { if (this.type !== 'INSTANCE') fail('getMainComponentAsync on ' + this.type); return this._main; }
  get mainComponent() { if (this.type === 'INSTANCE') fail('instance.mainComponent is not allowed with documentAccess dynamic-page (use getMainComponentAsync)'); return undefined; }
  dump() {
    const o = { type: this.type, name: this.name, x: this._x, y: this._y, w: this.width, h: this.height };
    for (const k of ['opacity', 'clipsContent', 'cornerRadius', 'topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius', 'strokeWeight', 'strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight', 'strokeAlign', 'dashPattern',
      'layoutMode', 'itemSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'primaryAxisAlignItems', 'counterAxisAlignItems', 'primaryAxisSizingMode', 'counterAxisSizingMode',
      'characters', 'fontSize', 'fontName', 'lineHeight', 'letterSpacing', 'textAlignHorizontal', 'textAutoResize', 'textTruncation', 'maxLines', 'textDecoration', 'svg']) if (this[k] !== undefined) o[k] = this[k];
    if (this._rt) o.rt = this._rt;
    if (this._ranges) o.ranges = this._ranges;
    o.fills = this._fills; o.strokes = this._strokes; o.effects = this._effects;
    o.layoutPositioning = this.layoutPositioning; o.lsh = this._lsh; o.lsv = this._lsv;
    if (this._main) o.instanceOf = this._main.id;
    for (const k of ['_bound', '_cpr', '_modes', '_textStyle', '_effectStyle', '_props', '_pd', 'description']) if (this[k] !== undefined && this[k] !== '' && !(k === '_pd' && !Object.keys(this[k]).length)) o[k.replace(/^_/, '')] = this[k];
    if (this._defs) o.defs = this._defs;
    if (this.children) o.children = this.children.map(c => c.dump());
    o.id = this.id;
    return o;
  }
}
class FrameNode extends BaseNode {
  constructor(type = 'FRAME') { super(type); this.children = []; this.clipsContent = true; this._fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }]; this.layoutMode = 'NONE'; }
  appendChild(c) {
    if (this.type === 'INSTANCE' || this._inInstance) fail('cannot append into an instance: ' + this.name);
    if (this.type === 'COMPONENT_SET' && c.type !== 'COMPONENT') fail('a component set only holds components, got ' + c.type);
    if (c.type === 'COMPONENT_SET' && this.type === 'COMPONENT_SET') fail('component set inside a component set');
    if (c.type === 'SECTION' && this.type !== 'SECTION') fail('a section can only live on a page or in a section');
    if (c.parent && c.parent.children) c.parent.children.splice(c.parent.children.indexOf(c), 1);
    this.children.push(c); c.parent = this;
  }
  addComponentProperty(name, type, dflt) {
    if (this.type === 'COMPONENT' && this.parent && this.parent.type === 'COMPONENT_SET') fail('addComponentProperty on a variant (use the component set): ' + this.name);
    if (!['COMPONENT', 'COMPONENT_SET'].includes(this.type)) fail('addComponentProperty on ' + this.type);
    if (!['TEXT', 'BOOLEAN', 'INSTANCE_SWAP', 'VARIANT'].includes(type)) fail('property type ' + type);
    if (type === 'TEXT' && typeof dflt !== 'string') fail('TEXT default must be a string');
    if (type === 'BOOLEAN' && typeof dflt !== 'boolean') fail('BOOLEAN default must be a boolean');
    if (type === 'INSTANCE_SWAP' && !(NODES.get(dflt) && NODES.get(dflt).type === 'COMPONENT')) fail('INSTANCE_SWAP default must be a component id');
    this._defs = this._defs || {};
    for (const k of Object.keys(this._defs)) if (k.split('#')[0] === name) fail('duplicate property name ' + name);
    const key = type === 'VARIANT' ? name : name + '#' + (pid++) + ':0';
    this._defs[key] = { type, defaultValue: dflt };
    return key;
  }
  editComponentProperty(key, val) {
    const d = (this._defs || {})[key];
    if (!d) fail('editComponentProperty: unknown property ' + key + ' on ' + this.name);
    checkKeys(val, ['name', 'defaultValue', 'preferredValues'], 'editComponentProperty');
    if ('defaultValue' in val) {
      if (d.type === 'TEXT' && typeof val.defaultValue !== 'string') fail('TEXT default must be a string');
      if (d.type === 'BOOLEAN' && typeof val.defaultValue !== 'boolean') fail('BOOLEAN default must be a boolean');
      if (d.type === 'INSTANCE_SWAP' && !(NODES.get(val.defaultValue) && NODES.get(val.defaultValue).type === 'COMPONENT')) fail('INSTANCE_SWAP default must be a component id');
      d.defaultValue = val.defaultValue;
    }
    return key;
  }
  deleteComponentProperty(key) {
    const d = (this._defs || {})[key];
    if (!d) fail('deleteComponentProperty: unknown property ' + key);
    if (d.type === 'VARIANT') fail('deleteComponentProperty on a variant property');
    delete this._defs[key];
    const scrub = n => { if (n._cpr) for (const [k, v] of Object.entries(n._cpr)) if (v === key) delete n._cpr[k]; for (const c of n.children || []) scrub(c); };
    scrub(this);
  }
  get componentProperties() {
    if (this.type !== 'INSTANCE') fail('componentProperties on ' + this.type);
    const owner = propOwner(this._main);
    const out = {};
    for (const [k, d] of Object.entries(owner.componentPropertyDefinitions)) {
      let v = d.type === 'VARIANT' ? (variantProps(this._main.name) || {})[k] : d.defaultValue;
      if (this._props && k in this._props) v = this._props[k];
      out[k] = { type: d.type, value: v };
    }
    return out;
  }
  swapComponent(c) {
    if (this.type !== 'INSTANCE') fail('swapComponent on ' + this.type);
    if (!c || c.type !== 'COMPONENT') fail('swapComponent needs a component');
    this._main = c;
  }
  get componentPropertyDefinitions() {
    if (this.type === 'COMPONENT' && this.parent && this.parent.type === 'COMPONENT_SET') fail('componentPropertyDefinitions on a variant');
    const out = Object.assign({}, this._defs || {});
    if (this.type === 'COMPONENT_SET') {
      const axes = {};
      for (const v of this.children) for (const [k, x] of Object.entries(variantProps(v.name) || {})) (axes[k] = axes[k] || new Set()).add(x);
      for (const [k, set] of Object.entries(axes)) out[k] = { type: 'VARIANT', defaultValue: [...set][0], variantOptions: [...set] };
    }
    return out;
  }
  setProperties(props) {
    if (this.type !== 'INSTANCE') fail('setProperties on ' + this.type);
    let main = this._main;
    const owner = propOwner(main);
    const defs = owner.componentPropertyDefinitions;
    const want = Object.assign({}, variantProps(main.name) || {});
    let variantChange = false;
    for (const [k, v] of Object.entries(props)) {
      const d = defs[k];
      if (!d) fail('setProperties: unknown property ' + k + ' on ' + owner.name);
      if (d.type === 'VARIANT') { if (!d.variantOptions.includes(v)) fail('setProperties: ' + k + '=' + v + ' is not a variant of ' + owner.name); want[k] = v; variantChange = true; }
      else if (d.type === 'TEXT') {
        if (typeof v !== 'string') fail('TEXT property needs a string');
        for (const t of this.findAll(n => n.type === 'TEXT' && n._cpr && n._cpr.characters === k)) { if (!loaded.has(t._font.family + '|' + t._font.style)) fail('setProperties: font not loaded for ' + t.name); t._chars = v; }
      }
      else if (d.type === 'BOOLEAN') { if (typeof v !== 'boolean') fail('BOOLEAN property needs a boolean'); for (const n of this.findAll(n => n._cpr && n._cpr.visible === k)) n.visible = v; }
      else if (d.type === 'INSTANCE_SWAP') {
        const c = NODES.get(v);
        if (!c || c.type !== 'COMPONENT') fail('INSTANCE_SWAP value must be a component id');
        for (const n of this.findAll(n => n.type === 'INSTANCE' && n._cpr && n._cpr.mainComponent === k)) n._main = c;
      }
    }
    if (variantChange) {
      const target = owner.children.find(v => { const vp = variantProps(v.name); return vp && Object.keys(want).every(k => vp[k] === want[k]); });
      if (!target) fail('setProperties: no variant ' + JSON.stringify(want));
      this._main = target;
    }
    this._props = Object.assign(this._props || {}, props);
  }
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
  createInstance() {
    if (this.type !== 'COMPONENT') fail('createInstance on non-component');
    const i = cloneNode(this, true);
    i.type = 'INSTANCE'; i._inInstance = false; i._main = this;
    for (const k of ['_defs', '_cpr', '_pd', 'description']) delete i[k];
    return i;
  }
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
  getRangeAllFontNames(s, e) { return [this._font].concat((this._ranges || []).filter(r => r.k === 'font').map(r => r.v)); }
  async setTextStyleIdAsync(id) {
    if (id === '') { this._textStyle = undefined; this._textStyleId = ''; return; }
    const st = STYLES.byId.get(id); if (!st || st.type !== 'TEXT') fail('setTextStyleIdAsync: unknown style');
    if (!loaded.has(st._font.family + '|' + st._font.style)) fail('text style font not loaded');
    this._textStyle = st.name; this._textStyleId = id; this._font = st._font; this._fs = st._fs; this._lh = st._lh;
  }
  get textStyleId() { return this._textStyleId || ''; }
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
  createComponentFromNode: (n) => {
    if (insideOf(n, ['COMPONENT', 'INSTANCE', 'COMPONENT_SET']) || n.type === 'INSTANCE' || n._inInstance) fail('createComponentFromNode: node is inside a component or instance');
    if (!['FRAME', 'GROUP', 'RECTANGLE', 'TEXT'].includes(n.type)) fail('createComponentFromNode on ' + n.type);
    const c = new FrameNode('COMPONENT');
    for (const k of Object.keys(n)) if (!['id', 'type', 'parent', 'children'].includes(k)) c[k] = n[k];
    c.children = [];
    for (const ch of n.children || []) { ch.parent = c; c.children.push(ch); }
    const par = n.parent;
    if (par && par.children) { const i = par.children.indexOf(n); par.children.splice(i, 1, c); c.parent = par; }
    n.parent = null; n._removed = true;
    NODES.set(c.id, c);
    return c;
  },
  combineAsVariants: (nodes, parent) => {
    if (!nodes.length) fail('combineAsVariants: empty');
    let keys = null;
    const seen = new Set();
    for (const n of nodes) {
      if (n.type !== 'COMPONENT') fail('combineAsVariants: ' + n.type);
      const vp = variantProps(n.name);
      if (!vp) fail('combineAsVariants: variant name must look like "a=b, c=d": ' + n.name);
      const k = Object.keys(vp).join(',');
      if (keys === null) keys = k; else if (keys !== k) fail('combineAsVariants: variants have different properties: ' + n.name);
      if (seen.has(n.name)) fail('combineAsVariants: duplicate variant ' + n.name);
      seen.add(n.name);
    }
    const set = new FrameNode('COMPONENT_SET');
    set._fills = [];
    parent.appendChild(set);
    for (const n of nodes) set.appendChild(n);
    NODES.set(set.id, set);
    return set;
  },
  createSection: () => { const s = new FrameNode('SECTION'); s._fills = []; page.appendChild(s); return s; },
  createTextStyle: () => new Style('TEXT'),
  createEffectStyle: () => new Style('EFFECT'),
  getLocalTextStylesAsync: async () => STYLES.text.slice(),
  getLocalEffectStylesAsync: async () => STYLES.effect.slice(),
  getLocalTextStyles: () => fail('getLocalTextStyles is not allowed with dynamic-page (use the Async version)'),
  variables: {
    createVariableCollection: (name) => { const c = new VariableCollection(name); VARS.collections.push(c); return c; },
    createVariable: (name, coll, type) => new Variable(name, coll, type),
    getLocalVariableCollectionsAsync: async () => VARS.collections.slice(),
    getLocalVariablesAsync: async () => [...VARS.byId.values()],
    getVariableByIdAsync: async (id) => VARS.byId.get(id) || null,
    getVariableById: () => fail('getVariableById is not allowed with dynamic-page (use getVariableByIdAsync)'),
    setBoundVariableForPaint: (paint, field, v) => {
      if (paint.type !== 'SOLID' || field !== 'color') fail('setBoundVariableForPaint: only SOLID colour');
      if (!isVar(v) || v.resolvedType !== 'COLOR') fail('setBoundVariableForPaint: needs a COLOR variable');
      return Object.assign({}, paint, { boundVariables: { color: alias(v) } });
    },
    setBoundVariableForEffect: (effect, field, v) => {
      if (!['DROP_SHADOW', 'INNER_SHADOW'].includes(effect.type)) fail('setBoundVariableForEffect on ' + effect.type);
      if (!isVar(v) || (field === 'color') !== (v.resolvedType === 'COLOR')) fail('setBoundVariableForEffect: wrong variable type for ' + field);
      return Object.assign({}, effect, { boundVariables: Object.assign({}, effect.boundVariables || {}, { [field]: alias(v) }) });
    },
  },
  createFrame: () => new FrameNode(),
  createComponent: () => { const c = new FrameNode('COMPONENT'); NODES.set(c.id, c); return c; },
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
    // RELAY_JOB may list several job files (comma separated): they run one after another in the same document
    if (typeof figma.ui.onmessage !== 'function') { console.log('relay: no onmessage handler'); process.exit(2); }
    const results = [];
    for (const jf of process.env.RELAY_JOB.split(',')) {
      const job = JSON.parse(fs.readFileSync(jf, 'utf8'));
      const before = uiMessages.filter(m => m.type === 'result').length;
      figma.ui.onmessage({ type: 'job', job });
      for (let i = 0; i < 1200 && uiMessages.filter(m => m.type === 'result').length <= before; i++) await wait();
      const r = uiMessages.filter(m => m.type === 'result')[before];
      results.push(r);
      if (process.env.RELAY_JOB.includes(',')) console.log('job', jf, '->', JSON.stringify(r && r.result).slice(0, 300));
    }
    const res = results[results.length - 1];
    fs.writeFileSync(OUT, JSON.stringify({ res, results, problems, info: uiMessages.filter(m => m.type === 'info').length, page: page.children.map(c => c.dump ? c.dump() : null), images }));
    console.log('relay result:', JSON.stringify(res && res.result).slice(0, 400));
    console.log('problems:', problems.length, problems.slice(0, 10));
    fs.writeFileSync(OUT.replace(/\.json$/, '') + '.registry.json', JSON.stringify({
      collections: VARS.collections.map(c => ({ name: c.name, modes: c.modes.map(m => m.name), variables: c.variableIds.map(id => { const v = VARS.byId.get(id); return { name: v.name, type: v.resolvedType, values: v.valuesByMode, scopes: v.scopes }; }) })),
      textStyles: STYLES.text.map(s => ({ name: s.name, font: s._font, size: s._fs, lh: s._lh })), effectStyles: STYLES.effect.map(s => ({ name: s.name, effects: s._effects })) }));
    return;
  }
  for (let i = 0; i < 400 && closed === null; i++) await wait();
  const out = { closed, problems, page: page.children.map(c => c.dump ? c.dump() : null), images, ms: Date.now() - t0 };
  const rootNode = (function f(list) { for (const c of list) { if (c.name && c.name === (sandbox.PAYLOAD_NAME || '')) return c; if (c.children) { const r = f(c.children); if (r) return r; } } return null; })(page.children);
  console.log('placed in', rootNode && rootNode.parent ? rootNode.parent.type + ':' + rootNode.parent.name : '?', 'at', rootNode && rootNode.x, rootNode && rootNode.y, 'size', rootNode && rootNode.width, rootNode && rootNode.height, 'sectionSize', targetNode && targetNode.type === 'SECTION' ? targetNode.width + 'x' + targetNode.height : '');
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log('problems:', problems.length, problems.slice(0, 20));
})();
