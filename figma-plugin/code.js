// ---- runtime: builds Figma layers from a payload; returns a summary ----
async function w2fBuild(P) {
  const errors = [];
  let created = 0;
  // W2F component library state: variables, styles, components and icons by name (filled by w2fLibrary)
  const LIB = { vars: {}, collection: null, modes: {}, textStyles: {}, effectStyles: {}, comps: {}, icons: {} };
  const ALIGN = { L: 'LEFT', C: 'CENTER', R: 'RIGHT', J: 'JUSTIFIED' };
  const GENERIC = /^(system-ui|sans-serif|serif|monospace|cursive|fantasy|ui-sans-serif|ui-serif|-apple-system|BlinkMacSystemFont)$/i;
  const FALLBACK = ['Microsoft YaHei', 'Microsoft YaHei UI', 'PingFang SC', 'Noto Sans SC', 'Noto Sans CJK SC', 'Source Han Sans SC', 'Source Han Sans CN', 'Inter'];

  function err(where, e) { errors.push(where + ': ' + (e && e.message ? e.message : String(e))); }

  try {
    figma.notify('正在导入「' + P.frameName + '」…', { timeout: 3000 });

    // ---------- fonts ----------
    const avail = await figma.listAvailableFontsAsync();
    const famStyles = new Map();
    for (const f of avail) {
      const k = f.fontName.family;
      if (!famStyles.has(k)) famStyles.set(k, []);
      famStyles.get(k).push(f.fontName.style);
    }
    const lower = new Map();
    for (const k of famStyles.keys()) lower.set(k.toLowerCase(), k);
    const styleInfo = s => {
      const l = s.toLowerCase().replace(/[\s_-]/g, '');
      const italic = /italic|oblique/.test(l);
      let w = 400;
      if (/thin|hairline/.test(l)) w = 100;
      else if (/extralight|ultralight/.test(l)) w = 200;
      else if (/semilight|demilight/.test(l)) w = 350;
      else if (/light/.test(l)) w = 300;
      else if (/medium/.test(l)) w = 500;
      else if (/semibold|demibold/.test(l)) w = 600;
      else if (/extrabold|ultrabold/.test(l)) w = 800;
      else if (/black|heavy/.test(l)) w = 900;
      else if (/bold/.test(l)) w = 700;
      return { w, italic };
    };
    // CSS font-matching algorithm on available weights
    const pickStyle = (styles, weight, italic) => {
      let cands = styles.map(s => Object.assign({ s }, styleInfo(s)));
      const sameIt = cands.filter(c => c.italic === !!italic);
      if (sameIt.length) cands = sameIt;
      const ws = [...new Set(cands.map(c => c.w))];
      let pick;
      if (ws.includes(weight)) pick = weight;
      else if (weight >= 400 && weight <= 500) {
        const up = ws.filter(w => w > weight && w <= 500).sort((a, b) => a - b);
        const down = ws.filter(w => w < weight).sort((a, b) => b - a);
        const above = ws.filter(w => w > 500).sort((a, b) => a - b);
        pick = up.length ? up[0] : down.length ? down[0] : above[0];
      } else if (weight < 400) {
        const down = ws.filter(w => w < weight).sort((a, b) => b - a);
        const up = ws.filter(w => w > weight).sort((a, b) => a - b);
        pick = down.length ? down[0] : up[0];
      } else {
        const up = ws.filter(w => w > weight).sort((a, b) => a - b);
        const down = ws.filter(w => w < weight).sort((a, b) => b - a);
        pick = up.length ? up[0] : down[0];
      }
      const hit = cands.filter(c => c.w === pick);
      hit.sort((a, b) => (b.s === 'Regular' || b.s === 'Bold') - (a.s === 'Regular' || a.s === 'Bold'));
      return hit.length ? hit[0].s : styles[0];
    };
    const fontCache = new Map();
    const missing = new Set();
    const usedFonts = new Set();
    async function getFont(ffIdx, weight, italic) {
      const key = ffIdx + '|' + weight + '|' + italic;
      if (fontCache.has(key)) return fontCache.get(key);
      const fams = (P.fonts[ffIdx] || []).filter(f => !GENERIC.test(f));
      let chosen = null;
      const order = [...fams, ...FALLBACK.filter(f => !fams.includes(f))];
      for (let i = 0; i < order.length; i++) {
        const real = lower.get(String(order[i]).toLowerCase());
        if (!real) { if (i === 0) missing.add(order[i]); continue; }
        const style = pickStyle(famStyles.get(real), weight, italic);
        try { await figma.loadFontAsync({ family: real, style }); chosen = { family: real, style }; break; } catch (e) { /* try next */ }
      }
      if (!chosen) { chosen = { family: 'Inter', style: 'Regular' }; await figma.loadFontAsync(chosen); }
      usedFonts.add(chosen.family + ' ' + chosen.style);
      fontCache.set(key, chosen);
      return chosen;
    }

    // ---------- images ----------
    const hashes = {};
    for (const id of Object.keys(P.images)) {
      try { hashes[id] = figma.createImage(figma.base64Decode(P.images[id])).hash; } catch (e) { err('image ' + id, e); }
    }

    // ---------- helpers ----------
    const rgb = c => ({ r: c.r, g: c.g, b: c.b });
    const rgba = c => ({ r: c.r, g: c.g, b: c.b, a: c.a });
    function toPaint(f) {
      if (f.type === 'SOLID') return { type: 'SOLID', color: rgb(f.color), opacity: f.opacity === undefined ? 1 : f.opacity };
      if (f.type === 'GRADIENT_LINEAR') return { type: 'GRADIENT_LINEAR', gradientTransform: f.gradientTransform, gradientStops: f.gradientStops.map(s => ({ position: s.position, color: rgba(s.color) })) };
      if (f.type === 'IMAGE') {
        if (!hashes[f.ref]) return null;
        if (f.scaleMode === 'TILE') return { type: 'IMAGE', imageHash: hashes[f.ref], scaleMode: 'TILE', scalingFactor: f.scalingFactor || 1 };
        return { type: 'IMAGE', imageHash: hashes[f.ref], scaleMode: 'FILL' };
      }
      return null;
    }
    function toEffect(e, isText) {
      if (e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') {
        const o = { type: e.type, color: rgba(e.color), offset: { x: e.offset.x, y: e.offset.y }, radius: e.radius, visible: true, blendMode: 'NORMAL' };
        if (!isText && e.spread) o.spread = e.spread;
        if (e.type === 'DROP_SHADOW') o.showShadowBehindNode = false;
        return o;
      }
      return { type: e.type, blurType: 'NORMAL', radius: e.radius, visible: true };
    }
    function setEffects(node, list, isText) {
      if (!list || !list.length) return;
      const effects = list.map(e => toEffect(e, isText));
      try { node.effects = effects; return; } catch (e1) {
        // older API versions do not know blurType
        try { node.effects = effects.map(e => { if (!e.type.endsWith('BLUR')) return e; const o = Object.assign({}, e); delete o.blurType; return o; }); return; } catch (e2) {
          try { node.effects = effects.filter(e => !e.type.endsWith('BLUR')); } catch (e3) { err('effects ' + node.name, e3); }
        }
      }
    }
    function setRadius(node, r) {
      if (!r) return;
      if (r[0] === r[1] && r[1] === r[2] && r[2] === r[3]) node.cornerRadius = r[0];
      else { node.topLeftRadius = r[0]; node.topRightRadius = r[1]; node.bottomRightRadius = r[2]; node.bottomLeftRadius = r[3]; }
    }
    function setStroke(node, s) {
      if (!s) return;
      node.strokes = [{ type: 'SOLID', color: s.c, opacity: s.o === undefined ? 1 : s.o }];
      node.strokeAlign = 'INSIDE';
      const [t, r, b, l] = s.w;
      if (t === r && r === b && b === l) node.strokeWeight = t;
      else {
        node.strokeWeight = Math.max(t, r, b, l);
        node.strokeTopWeight = t; node.strokeRightWeight = r; node.strokeBottomWeight = b; node.strokeLeftWeight = l;
      }
      if (s.d) { const w = Math.max(t, r, b, l) || 1; node.dashPattern = s.d === 'dotted' ? [w, w] : [w * 3, w * 2]; }
    }
    function place(node, d, ox, oy) {
      if (d.rt) {
        const r = d.rt, w = d.w, h = d.h;
        const cx = r.cx - ox, cy = r.cy - oy;
        node.relativeTransform = [[r.a, r.c, cx - (r.a * w / 2 + r.c * h / 2)], [r.b, r.d, cy - (r.b * w / 2 + r.d * h / 2)]];
      } else {
        node.x = d.x - ox; node.y = d.y - oy;
      }
    }
    const size = (v) => Math.max(0.01, v);

    // ---------- builders ----------
    async function build(d, parent, ox, oy, parentLayout) {
      let node = null;
      try {
        if (d.t === 'T') node = await buildText(d);
        else if (d.t === 'S') node = buildSvg(d);
        else if (d.t === 'I') node = buildImage(d);
        else if (d.t === 'P') node = buildPattern(d);
        else if (d.t === 'C') node = await buildInstance(d);
        else if (d.t === 'IC') node = buildIconInstance(d);
        else node = await buildFrame(d);
      } catch (e) { err('build ' + (d.n || d.t), e); return null; }
      if (!node) return null;
      parent.appendChild(node);
      created++;
      try {
        if (d.t === 'C' || d.t === 'IC') {
          // the page may stretch or squash an instance (layout classes). Follow the measured size: a fixed axis
          // always, a hugging axis only when it is clearly off (small differences are font metrics), and then that
          // axis becomes fixed so auto layout does not snap it back to the component's own size
          const off = (now, want, hug) => Math.abs(now - want) > (hug ? 2 : 0.5);
          const hh = !!(d.sz && d.sz.h === 'HUG'), hv = !!(d.sz && d.sz.v === 'HUG');
          const rh = off(node.width, d.w, hh), rv = off(node.height, d.h, hv);
          if (rh || rv) {
            node.resize(size(rh ? d.w : node.width), size(rv ? d.h : node.height));
            if (d.sz) d.sz = { h: rh && hh ? 'FIXED' : d.sz.h, v: rv && hv ? 'FIXED' : d.sz.v };
          }
        }
        if (parentLayout) {
          if (d.ab) { node.layoutPositioning = 'ABSOLUTE'; place(node, d, ox, oy); }
          else if (d.sz) {
            if (d.t === 'T') {
              if (d.sz.h === 'HUG') node.textAutoResize = 'WIDTH_AND_HEIGHT';
              else {
                node.textAutoResize = d.ml ? 'NONE' : 'HEIGHT';
                if (d.ml) node.resize(size(d.w), size(d.h));
                node.layoutSizingHorizontal = d.sz.h === 'FILL' ? 'FILL' : 'FIXED';
              }
            } else {
              const canHug = (node.type === 'FRAME' || node.type === 'INSTANCE' || node.type === 'COMPONENT') && node.layoutMode && node.layoutMode !== 'NONE';
              node.layoutSizingHorizontal = d.sz.h === 'HUG' && !canHug ? 'FIXED' : d.sz.h;
              node.layoutSizingVertical = d.sz.v === 'HUG' && !canHug ? 'FIXED' : d.sz.v;
            }
          }
        } else if (d.t === 'T' && d.single) {
          const w = node.width;
          const x = d.al === 'C' ? d.anchor - w / 2 : d.al === 'R' ? d.anchor - w : d.anchor;
          node.x = x - ox; node.y = d.y - oy;
        } else {
          place(node, d, ox, oy);
        }
      } catch (e) { err('place ' + (d.n || d.t), e); }
      return node;
    }

    async function buildFrame(d) {
      const f = figma.createFrame();
      f.name = d.n || 'frame';
      f.fills = (d.f || []).map(toPaint).filter(Boolean);
      f.clipsContent = !!d.c;
      f.resize(size(d.w), size(d.h));
      setStroke(f, d.s);
      setRadius(f, d.r);
      setEffects(f, d.e, false);
      if (d.o !== undefined) f.opacity = d.o;
      const L = d.l;
      if (L) {
        f.layoutMode = L.mode;
        f.primaryAxisSizingMode = 'FIXED';
        f.counterAxisSizingMode = 'FIXED';
        f.itemSpacing = L.gap;
        f.paddingTop = L.pad.t; f.paddingRight = L.pad.r; f.paddingBottom = L.pad.b; f.paddingLeft = L.pad.l;
        f.primaryAxisAlignItems = L.primary;
        f.counterAxisAlignItems = L.counter;
        try { f.strokesIncludedInLayout = false; } catch (e) {}
        f.resize(size(d.w), size(d.h));
      }
      for (const c of d.ch || []) await build(c, f, d.x, d.y, !!L);
      if (L) {
        f.primaryAxisSizingMode = L.sizeMain;
        f.counterAxisSizingMode = L.sizeCross;
      }
      await applyVars(f, d);
      return f;
    }

    async function buildText(d) {
      const t = figma.createText();
      const font = await getFont(d.ff, d.fw, !!d.it);
      t.fontName = font;
      t.fontSize = d.fs;
      t.characters = d.tx;
      t.lineHeight = { value: d.lh, unit: 'PIXELS' };
      if (d.ls) t.letterSpacing = { value: d.ls, unit: 'PIXELS' };
      t.fills = [{ type: 'SOLID', color: rgb(d.col), opacity: d.col.a }];
      t.textAlignHorizontal = ALIGN[d.al] || 'LEFT';
      if (d.deco) t.textDecoration = d.deco;
      if (d.sg) {
        // mixed inline styles inside one paragraph
        for (const g of d.sg) {
          try {
            const f = await getFont(g.ff, g.fw, !!g.it);
            t.setRangeFontName(g.s, g.e, f);
            t.setRangeFontSize(g.s, g.e, g.fs);
            t.setRangeFills(g.s, g.e, [{ type: 'SOLID', color: rgb(g.col), opacity: g.col.a }]);
            if (g.ls) t.setRangeLetterSpacing(g.s, g.e, { value: g.ls, unit: 'PIXELS' });
            t.setRangeTextDecoration(g.s, g.e, g.deco || 'NONE');
          } catch (e) { err('text range ' + (d.n || d.tx.slice(0, 8)), e); }
        }
      }
      if (d.single) t.textAutoResize = 'WIDTH_AND_HEIGHT';
      else {
        t.textAutoResize = 'NONE';
        t.resize(size(d.w), size(d.h));
        if (d.ml) {
          try { t.textTruncation = 'ENDING'; t.maxLines = d.ml; } catch (e) { /* older API */ }
        } else t.textAutoResize = 'HEIGHT';
      }
      if (d.n) t.name = d.n;
      setEffects(t, d.e, true);
      if (d.o !== undefined) t.opacity = d.o;
      await applyVars(t, d);
      return t;
    }

    function buildSvg(d) {
      let s;
      try { s = figma.createNodeFromSvg(d.svg); }
      catch (e) { err('svg ' + d.n, e); s = figma.createFrame(); s.fills = []; s.resize(size(d.w), size(d.h)); }
      s.name = d.n || 'svg';
      s.clipsContent = false;
      if (Math.abs(s.width - d.w) > 0.5 || Math.abs(s.height - d.h) > 0.5) {
        try { s.resize(size(d.w), size(d.h)); } catch (e) {}
      }
      if (d.o !== undefined) s.opacity = d.o;
      return s;
    }

    function buildImage(d) {
      const r = figma.createRectangle();
      r.name = d.n || 'image';
      r.resize(size(d.w), size(d.h));
      const h = hashes[d.img];
      r.fills = h ? [{ type: 'IMAGE', imageHash: h, scaleMode: 'FILL' }] : [{ type: 'SOLID', color: { r: 0.9, g: 0.9, b: 0.9 } }];
      setRadius(r, d.r);
      setEffects(r, d.e, false);
      if (d.o !== undefined) r.opacity = d.o;
      return r;
    }

    function buildPattern(d) {
      const holder = figma.createFrame();
      holder.name = d.n || '背景纹样';
      holder.fills = [];
      holder.clipsContent = true;
      holder.resize(size(d.w), size(d.h));
      if (d.o !== undefined) holder.opacity = d.o;
      const T = d.tile;
      const comp = figma.createComponent();
      comp.name = '背景纹样 / 单元';
      comp.fills = [];
      comp.clipsContent = false;
      comp.resize(T, T);
      for (const m of d.motifs) {
        try {
          const s = figma.createNodeFromSvg(m.svg);
          s.name = m.n || 'motif'; s.clipsContent = false;
          comp.appendChild(s);
          s.x = m.x; s.y = m.y;
          created++;
        } catch (e) { err('motif ' + m.n, e); }
      }
      const cols = Math.ceil((d.w + d.px) / T), rows = Math.ceil((d.h + d.py) / T);
      let first = true;
      for (let r = -1; r <= rows; r++) {
        for (let c = -1; c <= cols; c++) {
          const x = c * T - d.px, y = r * T - d.py;
          let node;
          if (first) { node = comp; first = false; } else node = comp.createInstance();
          holder.appendChild(node);
          node.x = x; node.y = y;
        }
      }
      return holder;
    }


    // ---------- W2F: variables, instances, icons ----------
    const V = name => (name && LIB.vars[name]) || null;
    function bindPaint(paints, name) {
      const v = V(name);
      if (!v || !paints || !paints.length || paints[0].type !== 'SOLID') return paints;
      const out = paints.slice();
      out[0] = figma.variables.setBoundVariableForPaint(out[0], 'color', v);
      return out;
    }
    async function applyVars(node, d) {
      const b = d.vb;
      if (b) {
        try {
          if (b.f && 'fills' in node) node.fills = bindPaint(node.fills, b.f);
          if (b.s && 'strokes' in node) node.strokes = bindPaint(node.strokes, b.s);
          if (b.tc && node.type === 'TEXT') node.fills = bindPaint(node.fills, b.tc);
          if (b.r && V(b.r)) for (const f of ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius']) node.setBoundVariable(f, V(b.r));
          if (node.layoutMode && node.layoutMode !== 'NONE') {
            for (const [k, f] of [['pt', 'paddingTop'], ['pr', 'paddingRight'], ['pb', 'paddingBottom'], ['pl', 'paddingLeft'], ['gap', 'itemSpacing']]) {
              if (b[k] && V(b[k])) node.setBoundVariable(f, V(b[k]));
            }
          }
          if (b.e && LIB.effectStyles[b.e]) await node.setEffectStyleIdAsync(LIB.effectStyles[b.e].id);
        } catch (e) { err('vars ' + node.name, e); }
      }
      if (d.ts && LIB.textStyles[d.ts] && node.type === 'TEXT') {
        try { await node.setTextStyleIdAsync(LIB.textStyles[d.ts].id); } catch (e) { err('text style ' + node.name, e); }
      }
    }
    // recolour every vector of an icon (instance overrides are allowed on fills/strokes)
    function recolor(root, col, varName) {
      if (!col) return;
      let paint = { type: 'SOLID', color: { r: col.r, g: col.g, b: col.b }, opacity: col.a === undefined ? 1 : col.a };
      if (V(varName)) paint = figma.variables.setBoundVariableForPaint(paint, 'color', V(varName));
      for (const n of root.findAll(x => x.type !== 'FRAME' && x.type !== 'INSTANCE' && x.type !== 'GROUP' && x.type !== 'COMPONENT')) {
        try {
          if ('strokes' in n && n.strokes.length && n.strokes[0].type === 'SOLID') n.strokes = [paint];
          if ('fills' in n && n.fills.length && n.fills[0].type === 'SOLID') n.fills = [paint];
        } catch (e) { err('icon colour ' + root.name, e); }
      }
    }
    // a slot layer by name, without looking inside nested instances
    function findSlot(root, name) {
      const q = [...(root.children || [])];
      while (q.length) {
        const n = q.shift();
        if (n.name === name) return n;
        if (n.type !== 'INSTANCE' && n.children) q.push(...n.children);
      }
      return null;
    }
    async function loadFontsOf(t) {
      if (!t || t.type !== 'TEXT') return;
      const fs = t.characters.length ? t.getRangeAllFontNames(0, t.characters.length) : [t.fontName];
      for (const f of fs) await figma.loadFontAsync(f);
    }
    const cap = s => s.slice(0, 1).toUpperCase() + s.slice(1);
    async function applyOverrides(inst, d, entry) {
      const props = {};
      for (const [s, text] of Object.entries(d.texts || {})) {
        const layer = findSlot(inst, s);
        await loadFontsOf(layer);
        if (entry.propKey[s]) props[entry.propKey[s]] = text;
        else if (layer && layer.type === 'TEXT') layer.characters = text;
      }
      for (const [s, on] of Object.entries(d.has || {})) { const k = entry.propKey['has' + cap(s)]; if (k) props[k] = !!on; }
      for (const [s, ic] of Object.entries(d.icons || {})) { const k = entry.propKey[s]; const c = LIB.icons[ic.name]; if (k && c) props[k] = c.id; }
      if (Object.keys(props).length) { try { inst.setProperties(props); } catch (e) { err('properties ' + d.comp, e); } }
      for (const [s, ic] of Object.entries(d.icons || {})) { const layer = findSlot(inst, s); if (layer) recolor(layer, ic.col, ic.vb); }
      for (const [s, ref] of Object.entries(d.imgs || {})) {
        const layer = findSlot(inst, s);
        if (layer && hashes[ref]) { try { layer.fills = [{ type: 'IMAGE', imageHash: hashes[ref], scaleMode: 'FILL' }]; } catch (e) { err('image ' + s, e); } }
      }
      for (const [s, nd] of Object.entries(d.nested || {})) {
        const layer = findSlot(inst, s), e2 = LIB.comps[nd.comp];
        if (!layer || layer.type !== 'INSTANCE' || !e2) continue;
        if (e2.isSet && nd.v) {
          const vp = {};
          for (const part of nd.v.split(', ')) { const i = part.indexOf('='); vp[part.slice(0, i)] = part.slice(i + 1); }
          try { layer.setProperties(vp); } catch (e) { err('variant ' + nd.comp, e); }
        }
        await applyOverrides(layer, nd, e2);
      }
    }
    async function buildInstance(d) {
      const entry = LIB.comps[d.comp];
      if (!entry) { errors.push('缺少组件：' + d.comp); return null; }
      let main = entry.variants[d.v || ''];
      if (!main) { errors.push('缺少变体：' + d.comp + ' ' + d.v); main = entry.first; }
      const inst = main.createInstance();
      inst.name = d.n || d.comp;
      await applyOverrides(inst, d, entry);
      if (d.o !== undefined) inst.opacity = d.o;
      applyInstanceOv(inst, d.ov);
      return inst;
    }
    // look the page gave an instance on top of its component (background, border, radius, shadow, opacity, text colour)
    function applyInstanceOv(inst, ov) {
      if (!ov) return;
      const r = ov.root || {}, vb = r.vb || {};
      try {
        if ('f' in r) inst.fills = bindPaint((r.f || []).map(toPaint).filter(Boolean), vb.f);
        if ('s' in r) { if (r.s) { setStroke(inst, r.s); inst.strokes = bindPaint(inst.strokes, vb.s); } else inst.strokes = []; }
        if ('r' in r) setRadius(inst, r.r || [0, 0, 0, 0]);
        if ('e' in r) { if (r.e && r.e.length) setEffects(inst, r.e, false); else inst.effects = []; }
        if ('o' in r) inst.opacity = r.o === null || r.o === undefined ? 1 : r.o;
      } catch (e) { err('override ' + inst.name, e); }
      for (const [s, col] of Object.entries(ov.tc || {})) {
        const t = findSlot(inst, s);
        if (t && t.type === 'TEXT') {
          try { t.fills = bindPaint([{ type: 'SOLID', color: rgb(col), opacity: col.a }], (ov.tcv || {})[s]); } catch (e) { err('text colour ' + s, e); }
        }
      }
    }
    const INK = { r: 0.11, g: 0.11, b: 0.13 };
    function wrapRow(frame, maxW, gap, pad) {
      frame.layoutMode = 'HORIZONTAL';
      frame.layoutWrap = 'WRAP';
      frame.itemSpacing = gap;
      frame.counterAxisSpacing = gap;
      frame.paddingTop = pad; frame.paddingRight = pad; frame.paddingBottom = pad; frame.paddingLeft = pad;
      frame.clipsContent = false;  // shadows of the variants stay visible
      const kids = frame.children;
      // +1: a row exactly as wide as its content would wrap on sub-pixel rounding
      const total = kids.reduce((a, c) => a + c.width, 0) + gap * Math.max(0, kids.length - 1) + 2 * pad + 1;
      frame.primaryAxisSizingMode = 'FIXED';
      frame.resize(size(Math.min(maxW, total)), size(frame.height));
      frame.counterAxisSizingMode = 'AUTO';
    }
    function makeIconComponent(ic) {
      const comp = figma.createComponent();
      comp.name = 'name=' + ic.name;
      comp.fills = [];
      comp.clipsContent = false;
      comp.setSharedPluginData('w2f', 'project', P.project || '');
      comp.setSharedPluginData('w2f', 'kind', 'icon');
      comp.setSharedPluginData('w2f', 'icon', ic.name);
      fillIcon(comp, ic);
      return comp;
    }
    function buildIconInstance(d) {
      const comp = LIB.icons[d.icon];
      if (!comp) { errors.push('缺少图标：' + d.icon); return null; }
      const inst = comp.createInstance();
      inst.name = d.n || d.icon;
      recolor(inst, d.col, d.vb && d.vb.ic);
      if (d.o !== undefined) inst.opacity = d.o;
      return inst;
    }

    // ---------- W2F: component library (payload kind = 'library') ----------
    // ---------- W2F: in-place sync of an existing component with a freshly built frame (M4) ----------
    const isMixed = v => typeof v === 'symbol';
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    // values read back from Figma carry more float precision than the payload (0.30980393 vs 0.3098)
    const near = (a, b) => (typeof a === 'number' && typeof b === 'number') ? Math.abs(a - b) < 0.002
      : (a && b && typeof a === 'object' && typeof b === 'object') ? Object.keys(b).every(k => near(a[k], b[k])) : a === b;
    const BIND_FIELDS = ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius',
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'itemSpacing', 'counterAxisSpacing'];
    const FRAME_PROPS = ['strokeAlign', 'strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight', 'dashPattern',
      'topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius', 'opacity', 'clipsContent'];
    const LAYOUT_PROPS = ['itemSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
      'primaryAxisAlignItems', 'counterAxisAlignItems', 'layoutWrap', 'counterAxisSpacing', 'strokesIncludedInLayout'];
    // the layer tree as a shape: types and names, not looking inside instances
    function shapeOf(n) {
      if (n.type === 'INSTANCE') return 'I:' + n.name;
      if (n.type === 'TEXT' && isMixed(n.fontName)) return 'T:mixed';
      return n.type + ':' + n.name + '[' + ('children' in n ? n.children.map(shapeOf).join(',') : '') + ']';
    }
    const sameShape = (a, b) => a.children.length === b.children.length && a.children.every((c, i) => shapeOf(c) === shapeOf(b.children[i]));
    function copyProps(dst, src, keys) {
      for (const k of keys) {
        if (!(k in src) || !(k in dst)) continue;
        const v = src[k];
        if (isMixed(v) || same(dst[k], v)) continue;
        try { dst[k] = v; } catch (e) { /* not settable on this node type */ }
      }
    }
    async function copyBindings(dst, src) {
      const sb = src.boundVariables || {}, db = dst.boundVariables || {};
      for (const f of BIND_FIELDS) {
        if (!(f in dst)) continue;
        try {
          if (sb[f]) { if (!db[f] || db[f].id !== sb[f].id) dst.setBoundVariable(f, await figma.variables.getVariableByIdAsync(sb[f].id)); }
          else if (db[f]) dst.setBoundVariable(f, null);
        } catch (e) { err('binding ' + f + ' ' + dst.name, e); }
      }
    }
    async function copyEffects(dst, src) {
      if (!('effects' in src)) return;
      const sid = typeof src.effectStyleId === 'string' ? src.effectStyleId : '';
      if (sid) { if (dst.effectStyleId !== sid) await dst.setEffectStyleIdAsync(sid); }
      else { if (dst.effectStyleId) await dst.setEffectStyleIdAsync(''); if (!same(dst.effects, src.effects)) dst.effects = src.effects; }
    }
    async function copyBox(dst, src) {
      for (const k of ['fills', 'strokes']) if (k in src && k in dst && !isMixed(src[k]) && !same(dst[k], src[k])) dst[k] = src[k];
      copyProps(dst, src, FRAME_PROPS);
      await copyEffects(dst, src);
      if ('layoutMode' in src) {
        if (dst.layoutMode !== src.layoutMode) dst.layoutMode = src.layoutMode;
        if (src.layoutMode !== 'NONE') {
          copyProps(dst, src, LAYOUT_PROPS);
          dst.primaryAxisSizingMode = 'FIXED';
          dst.counterAxisSizingMode = 'FIXED';
        }
      }
      if (Math.abs(dst.width - src.width) > 0.01 || Math.abs(dst.height - src.height) > 0.01) dst.resize(size(src.width), size(src.height));
      if ('layoutMode' in src && src.layoutMode !== 'NONE') {
        dst.primaryAxisSizingMode = src.primaryAxisSizingMode;
        dst.counterAxisSizingMode = src.counterAxisSizingMode;
      }
      await copyBindings(dst, src);
    }
    function copyChildLayout(dst, src) {
      const al = dst.parent && dst.parent.layoutMode && dst.parent.layoutMode !== 'NONE';
      try {
        if (al) {
          if (dst.layoutPositioning !== src.layoutPositioning) dst.layoutPositioning = src.layoutPositioning;
          if (src.layoutPositioning === 'ABSOLUTE') dst.relativeTransform = src.relativeTransform;
          else {
            if (dst.layoutSizingHorizontal !== src.layoutSizingHorizontal) dst.layoutSizingHorizontal = src.layoutSizingHorizontal;
            if (dst.layoutSizingVertical !== src.layoutSizingVertical) dst.layoutSizingVertical = src.layoutSizingVertical;
          }
        } else if (!same(dst.relativeTransform, src.relativeTransform)) dst.relativeTransform = src.relativeTransform;
      } catch (e) { err('layout ' + dst.name, e); }
    }
    // overrides inside instances (icon colours, image fills, text colours): same shape, copy what differs
    function copyOverrides(dst, src) {
      for (const k of ['fills', 'strokes']) {
        if (k in src && k in dst && !isMixed(src[k]) && !same(dst[k], src[k])) { try { dst[k] = src[k]; } catch (e) { err('override ' + dst.name, e); } }
      }
      if (!('children' in dst) || !('children' in src) || dst.children.length !== src.children.length) return;
      for (let i = 0; i < dst.children.length; i++) copyOverrides(dst.children[i], src.children[i]);
    }
    async function syncInstance(dst, src) {
      const sm = await src.getMainComponentAsync(), dm = await dst.getMainComponentAsync();
      if (sm && (!dm || dm.id !== sm.id)) dst.swapComponent(sm);
      const props = {};
      for (const [k, v] of Object.entries(src.componentProperties || {})) if (v.type !== 'VARIANT') props[k] = v.value;
      if (Object.keys(props).length) {
        for (const t of dst.findAll(n => n.type === 'TEXT')) await loadFontsOf(t);
        try { dst.setProperties(props); } catch (e) { err('properties ' + dst.name, e); }
      }
      if (src.opacity !== dst.opacity) dst.opacity = src.opacity;
      if (Math.abs(dst.width - src.width) > 0.01 || Math.abs(dst.height - src.height) > 0.01) { try { dst.resize(size(src.width), size(src.height)); } catch (e) {} }
      copyOverrides(dst, src);
    }
    async function syncText(dst, src) {
      await loadFontsOf(dst);
      await loadFontsOf(src);
      const sid = typeof src.textStyleId === 'string' ? src.textStyleId : '';
      if (sid) { if (dst.textStyleId !== sid) await dst.setTextStyleIdAsync(sid); }
      else {
        if (dst.textStyleId) await dst.setTextStyleIdAsync('');
        copyProps(dst, src, ['fontName', 'fontSize', 'lineHeight', 'letterSpacing']);
      }
      // a text linked to a component property gets its default through the property
      if (!(dst.componentPropertyReferences && dst.componentPropertyReferences.characters) && dst.characters !== src.characters) dst.characters = src.characters;
      if (!same(dst.fills, src.fills)) dst.fills = src.fills;
      copyProps(dst, src, ['textAlignHorizontal', 'textAutoResize', 'textDecoration', 'opacity']);
      try { copyProps(dst, src, ['textTruncation', 'maxLines']); } catch (e) {}
      if (src.textAutoResize !== 'WIDTH_AND_HEIGHT' && (Math.abs(dst.width - src.width) > 0.01 || Math.abs(dst.height - src.height) > 0.01)) dst.resize(size(src.width), size(src.height));
      await copyEffects(dst, src);
    }
    async function syncNode(dst, src, root) {
      if (dst.type === 'INSTANCE') await syncInstance(dst, src);
      else if (dst.type === 'TEXT') await syncText(dst, src);
      else if ('layoutMode' in dst || dst.type === 'RECTANGLE') await copyBox(dst, src);
      else for (const k of ['fills', 'strokes']) if (k in src && !isMixed(src[k]) && !same(dst[k], src[k])) dst[k] = src[k];
      if (!root) copyChildLayout(dst, src);
      if (dst.type !== 'INSTANCE' && 'children' in dst) for (let i = 0; i < dst.children.length; i++) await syncNode(dst.children[i], src.children[i], false);
    }
    // a different structure: the component node stays (instances keep pointing at it), its layers are replaced
    async function replaceContent(dst, src) {
      for (const ch of [...dst.children]) ch.remove();
      await copyBox(dst, src);
      for (const ch of [...src.children]) {
        const lay = { lp: ch.layoutPositioning, h: ch.layoutSizingHorizontal, v: ch.layoutSizingVertical, rt: ch.relativeTransform };
        dst.appendChild(ch);
        try {
          if (dst.layoutMode && dst.layoutMode !== 'NONE') {
            ch.layoutPositioning = lay.lp;
            if (lay.lp === 'ABSOLUTE') ch.relativeTransform = lay.rt;
            else { ch.layoutSizingHorizontal = lay.h; ch.layoutSizingVertical = lay.v; }
          } else ch.relativeTransform = lay.rt;
        } catch (e) { err('layout ' + ch.name, e); }
      }
    }
    function fillIcon(comp, ic) {
      for (const ch of [...comp.children]) ch.remove();
      comp.resize(size(ic.w), size(ic.h));
      try {
        const svg = figma.createNodeFromSvg(ic.svg);
        comp.appendChild(svg);
        svg.x = 0; svg.y = 0;
        if (Math.abs(svg.width - ic.w) > 0.5 || Math.abs(svg.height - ic.h) > 0.5) svg.resize(size(ic.w), size(ic.h));
        for (const n of [svg, ...svg.findAll(() => true)]) { try { n.constraints = { horizontal: 'SCALE', vertical: 'SCALE' }; } catch (e) {} }
        // neutral ink on the main component; every instance sets its own colour
        recolor(comp, Object.assign({ a: 1 }, INK));
      } catch (e) { err('icon ' + ic.name, e); }
      comp.setSharedPluginData('w2f', 'hash', ic.hash || '');
    }

    // ---------- W2F: component library (payload kind = 'library'), created or updated in place ----------
    async function w2fLibrary() {
      const project = P.project;
      const tag = (n, kind) => { n.setSharedPluginData('w2f', 'project', project); n.setSharedPluginData('w2f', 'kind', kind); };
      const mine = n => n.getSharedPluginData('w2f', 'project') === project;
      const counts = { variables: 0, textStyles: 0, effectStyles: 0, icons: 0, components: 0, variants: 0, properties: 0, propertyBindings: 0 };
      const changes = { unchanged: 0, updated: [], restructured: [], added: [], deprecated: [], revived: [], icons: [], tokens: [] };
      const DEP = '⚠ 已废弃 · ';

      let section = figma.currentPage.children.find(n => n.type === 'SECTION' && mine(n) && n.getSharedPluginData('w2f', 'kind') === 'library');
      const isUpdate = !!section;
      if (isUpdate) await loadLibrary(project);
      else {
        section = figma.createSection();
        section.name = P.frameName;
        // explicit light background: the default section colour can be dark, which hides the labels
        section.fills = [{ type: 'SOLID', color: { r: 0.965, g: 0.965, b: 0.97 } }];
        tag(section, 'library');
      }
      section.setSharedPluginData('w2f', 'version', P.manifestVersion || '');

      // 1. variables: one collection with Light + Dark modes; existing variables keep their id (bindings stay)
      let coll = (await figma.variables.getLocalVariableCollectionsAsync()).find(c => mine(c));
      let light, dark;
      if (!coll) {
        coll = figma.variables.createVariableCollection('W2F Tokens · ' + project);
        tag(coll, 'tokens');
        light = coll.modes[0].modeId;
        coll.renameMode(light, 'Light');
        dark = coll.addMode('Dark');
      } else {
        light = coll.modes[0].modeId;
        const dm = coll.modes.find(m => m.name === 'Dark');
        dark = dm ? dm.modeId : coll.addMode('Dark');
      }
      LIB.collection = coll;
      LIB.modes = { light, dark };
      const oldVars = {};
      for (const id of coll.variableIds) { const v = await figma.variables.getVariableByIdAsync(id); if (v) oldVars[v.name] = v; }
      const keepVars = new Set();
      // a variable or style marked deprecated earlier gets its name back when the manifest has it again
      function revive(map, name) {
        const old = map['已废弃/' + name];
        if (map[name] || !old) return map[name];
        old.name = name;
        map[name] = old;
        delete map['已废弃/' + name];
        changes.tokens.push('恢复 ' + name);
        return old;
      }
      function upsertVar(name, type, lv, dv, scopes) {
        let v = revive(oldVars, name);
        if (v && v.resolvedType !== type) { v.name = '已废弃/' + name; v = null; }
        if (!v) { v = figma.variables.createVariable(name, coll, type); if (isUpdate) changes.tokens.push('新增 ' + name); }
        else if (!near(v.valuesByMode[light], lv) || !near(v.valuesByMode[dark], dv)) changes.tokens.push('修改 ' + name);
        v.setValueForMode(light, lv);
        v.setValueForMode(dark, dv);
        if (scopes) { try { if (!same(v.scopes, scopes)) v.scopes = scopes; } catch (e) {} }
        keepVars.add(v.id);
        LIB.vars[name] = v;
        counts.variables++;
        return v;
      }
      for (const t of P.tokens.colors) upsertVar(t.name, 'COLOR', rgba(t.light), rgba(t.dark));
      for (const t of P.tokens.floats) {
        upsertVar(t.name, 'FLOAT', t.value, t.value, t.name.startsWith('radius/') ? ['CORNER_RADIUS'] : t.name.startsWith('spacing/') ? ['GAP'] : ['ALL_SCOPES']);
      }
      // 2. text styles (updated in place, so text layers keep their style)
      const oldText = {}, oldEffect = {};
      for (const st of await figma.getLocalTextStylesAsync()) if (mine(st)) oldText[st.name] = st;
      for (const st of await figma.getLocalEffectStylesAsync()) if (mine(st)) oldEffect[st.name] = st;
      for (const s of P.textStyles) {
        let st = revive(oldText, s.name);
        if (!st) { st = figma.createTextStyle(); st.name = s.name; tag(st, 'style'); }
        delete oldText[s.name];
        const font = await getFont(s.ff, s.fw, false);
        if (!same(st.fontName, font)) st.fontName = font;
        if (st.fontSize !== s.fs) st.fontSize = s.fs;
        st.lineHeight = { value: s.lh, unit: 'PIXELS' };
        st.letterSpacing = { value: s.ls || 0, unit: 'PIXELS' };
        LIB.textStyles[s.name] = st; counts.textStyles++;
      }
      // 3. shadow styles: every layer colour is a variable, so Dark mode switches it
      for (const s of P.effectStyles) {
        let st = revive(oldEffect, s.name);
        if (!st) { st = figma.createEffectStyle(); st.name = s.name; tag(st, 'style'); }
        delete oldEffect[s.name];
        st.effects = s.light.map((e, i) => {
          const v = upsertVar(s.name + '/' + (i + 1), 'COLOR', rgba(e.color), rgba((s.dark[i] || e).color), ['EFFECT_COLOR']);
          return figma.variables.setBoundVariableForEffect(toEffect(e, false), 'color', v);
        });
        LIB.effectStyles[s.name] = st; counts.effectStyles++;
      }
      // whatever the manifest no longer has is marked, never deleted (layers may still use it)
      for (const [name, v] of Object.entries(oldVars)) if (!keepVars.has(v.id) && !name.startsWith('已废弃/')) { v.name = '已废弃/' + name; changes.tokens.push('废弃 ' + name); }
      for (const [name, st] of Object.entries(Object.assign({}, oldText, oldEffect))) if (!name.startsWith('已废弃/')) { st.name = '已废弃/' + name; changes.tokens.push('废弃样式 ' + name); }

      // 4. icons: one component set, one variant per icon; a changed svg is redrawn inside the same component
      const newIcons = [];
      for (const ic of P.icons) {
        let comp = LIB.icons[ic.name];
        if (!comp) {
          comp = makeIconComponent(ic);
          section.appendChild(comp);
          newIcons.push(comp);
          LIB.icons[ic.name] = comp;
        } else {
          const h = comp.getSharedPluginData('w2f', 'hash');
          if (h && ic.hash && h !== ic.hash) { fillIcon(comp, ic); changes.icons.push(ic.name); }
          else comp.setSharedPluginData('w2f', 'hash', ic.hash || '');
        }
        counts.icons++;
      }
      let iconSet = LIB.iconSet || null;
      const loose = Object.values(LIB.icons).filter(c => c.parent && c.parent.type !== 'COMPONENT_SET');
      if (iconSet) for (const c of loose) iconSet.appendChild(c);
      else if (loose.length) {
        iconSet = figma.combineAsVariants(loose, section);
        iconSet.name = 'Icon';
        tag(iconSet, 'component');
        iconSet.setSharedPluginData('w2f', 'icons', '1');
      }
      if (iconSet) wrapRow(iconSet, 640, 16, 16);

      // 5. components: variants -> component set, slots -> component properties
      async function bindProps(c, entry, comps) {
        const owner = entry.owner;
        const defs = owner.componentPropertyDefinitions;
        const byName = {};
        for (const k of Object.keys(defs)) if (k.includes('#')) byName[k.split('#')[0]] = { key: k, def: defs[k] };
        const wanted = new Set();
        for (const p of c.props) {
          let def = p.default;
          if (p.type === 'INSTANCE_SWAP') { if (!LIB.icons[p.default]) continue; def = LIB.icons[p.default].id; }
          wanted.add(p.name);
          const ex = byName[p.name];
          let key;
          try {
            if (ex && ex.def.type === p.type) {
              key = ex.key;
              if (!same(ex.def.defaultValue, def)) owner.editComponentProperty(key, { defaultValue: def });
            } else {
              if (ex) owner.deleteComponentProperty(ex.key);
              key = owner.addComponentProperty(p.name, p.type, def);
            }
          } catch (e) { err('property ' + c.name + '.' + p.name, e); continue; }
          entry.propKey[p.name] = key;
          counts.properties++;
          for (const comp of comps) {
            const layer = findSlot(comp, p.slot);
            if (!layer) continue;
            const refs = Object.assign({}, layer.componentPropertyReferences || {});
            if (p.type === 'TEXT') { if (layer.type !== 'TEXT') continue; refs.characters = key; }
            else if (p.type === 'BOOLEAN') refs.visible = key;
            else if (p.type === 'INSTANCE_SWAP') {
              if (layer.type !== 'INSTANCE') continue;
              const mc = await layer.getMainComponentAsync();
              if (!mc || mc.id !== def) continue;  // e.g. the loading variant keeps its spinner
              refs.mainComponent = key;
            }
            if (same(refs, layer.componentPropertyReferences || {})) continue;
            try { layer.componentPropertyReferences = refs; counts.propertyBindings++; } catch (e) { err('bind ' + c.name + '.' + p.name, e); }
          }
        }
        for (const [n, ex] of Object.entries(byName)) {
          if (!wanted.has(n)) { try { owner.deleteComponentProperty(ex.key); delete entry.propKey[n]; } catch (e) { err('delete property ' + n, e); } }
        }
      }
      function markVariant(comp, c, v) {
        comp.setSharedPluginData('w2f', 'component', c.name);
        comp.setSharedPluginData('w2f', 'variant', v.key);
        comp.setSharedPluginData('w2f', 'hash', v.hash || '');
        comp.setSharedPluginData('w2f', 'sig', v.sig || '');
        comp.setSharedPluginData('w2f', 'deprecated', '');
      }
      function deprecate(node, label) {
        if (node.getSharedPluginData('w2f', 'deprecated') === '1') return;
        node.setSharedPluginData('w2f', 'deprecated', '1');
        node.setSharedPluginData('w2f', 'kind', 'deprecated');
        node.setSharedPluginData('w2f', 'project', project);
        if (node.parent && node.parent.type === 'COMPONENT_SET') { try { section.appendChild(node); } catch (e) { err('move ' + label, e); } }
        node.name = DEP + label;
        changes.deprecated.push(label);
      }
      async function createComponent(c) {
        const comps = [], entry = { variants: {}, propKey: {}, isSet: false, first: null, owner: null };
        const hasAxes = Object.keys(c.axes || {}).length > 0;
        for (const v of c.variants) {
          const f = await buildFrame(v.tree);
          section.appendChild(f);
          const comp = figma.createComponentFromNode(f);
          comp.name = hasAxes ? v.key : c.name;
          markVariant(comp, c, v);
          comps.push(comp);
          entry.variants[v.key] = comp;
          counts.variants++;
        }
        if (!comps.length) return null;
        entry.first = comps[0];
        let owner = comps[0];
        if (hasAxes) {
          owner = figma.combineAsVariants(comps, section);
          owner.name = c.name;
          entry.isSet = true;
        }
        tag(owner, 'component');
        owner.setSharedPluginData('w2f', 'component', c.name);
        entry.owner = owner;
        await bindProps(c, entry, comps);
        if (isUpdate) changes.added.push(c.name);
        return entry;
      }
      async function updateComponent(c, entry) {
        const owner = entry.owner;
        const hasAxes = entry.isSet;
        if (owner.getSharedPluginData('w2f', 'deprecated') === '1') {
          owner.setSharedPluginData('w2f', 'deprecated', '');
          owner.setSharedPluginData('w2f', 'kind', 'component');
          owner.name = c.name;
          changes.revived.push(c.name);
        }
        const keep = new Set();
        for (const v of c.variants) {
          const label = c.name + (v.key ? ' · ' + v.key : '');
          let comp = entry.variants[v.key];
          const back = !comp && entry.retired && entry.retired[v.key];
          if (back) {  // a variant that was marked deprecated earlier comes back
            owner.appendChild(back);
            back.name = v.key;
            comp = back;
            changes.revived.push(label);
          }
          if (!comp) {
            const f = await buildFrame(v.tree);
            section.appendChild(f);
            comp = figma.createComponentFromNode(f);
            comp.name = hasAxes ? v.key : c.name;
            if (hasAxes) owner.appendChild(comp);
            changes.added.push(label);
          } else if (!back && v.hash && comp.getSharedPluginData('w2f', 'hash') === v.hash) {
            changes.unchanged++;
          } else {
            const f = await buildFrame(v.tree);
            const sig = comp.getSharedPluginData('w2f', 'sig');
            if ((!sig || sig === v.sig) && sameShape(comp, f)) { await syncNode(comp, f, true); changes.updated.push(label); }
            else { await replaceContent(comp, f); changes.restructured.push(label); }
            f.remove();
          }
          markVariant(comp, c, v);
          entry.variants[v.key] = comp;
          keep.add(comp);
          counts.variants++;
        }
        for (const [k, comp] of Object.entries(entry.variants)) {
          if (!keep.has(comp)) { deprecate(comp, c.name + (k ? ' · ' + k : '')); delete entry.variants[k]; }
        }
        entry.first = [...keep][0];
        await bindProps(c, entry, [...keep]);
        return entry;
      }
      const placed = [];
      for (const c of P.components) {
        const hasAxes = Object.keys(c.axes || {}).length > 0;
        let entry = LIB.comps[c.name];
        if (entry && entry.isSet !== hasAxes) {  // single component <-> variant set: a new node, the old one is kept as deprecated
          deprecate(entry.owner, c.name);
          entry = null;
        }
        entry = entry ? await updateComponent(c, entry) : await createComponent(c);
        if (!entry) continue;
        entry.owner.description = c.description || '';
        if (entry.isSet) wrapRow(entry.owner, 1400, 24, 24);
        LIB.comps[c.name] = entry;
        if (c.deprecated) { deprecate(entry.owner, c.name); continue; }
        placed.push({ group: c.group, name: c.name, description: c.description, node: entry.owner });
        counts.components++;
      }
      const names = new Set(P.components.map(c => c.name));
      for (const [name, entry] of Object.entries(LIB.comps)) if (!names.has(name)) deprecate(entry.owner, name);

      // 6. everything else in the section is rebuilt and laid out again (nothing refers to it)
      const keepKinds = new Set(['component', 'deprecated', 'icon']);
      for (const n of [...section.children]) if (!keepKinds.has(n.getSharedPluginData('w2f', 'kind'))) n.remove();
      const X = 80;
      let y = 80, maxX = 0;
      const put = (n, x, yy) => { section.appendChild(n); n.x = x; n.y = yy; maxX = Math.max(maxX, x + n.width); return n; };
      const MUTED = { r: 0.42, g: 0.44, b: 0.5 };
      async function label(text, px, weight, color) {
        const t = figma.createText();
        t.fontName = await getFont(P.labelFont, weight, false);
        t.fontSize = px;
        t.characters = text;
        t.fills = [{ type: 'SOLID', color: color || INK }];
        return t;
      }
      const wrap = wrapRow;
      const swatchPaint = name => {
        const p = { type: 'SOLID', color: { r: 1, g: 1, b: 1 } };
        return V(name) ? figma.variables.setBoundVariableForPaint(p, 'color', V(name)) : p;
      };

      const title = put(await label(P.frameName + '   v' + (P.manifestVersion || ''), 32, 700), X, y);
      y += title.height + 8;
      const st = P.stack || {};
      const info = [st.framework, st.styling, st.uiLibrary, st.icons].filter(x => x && x !== 'none').join(' · ')
        + '   ·   ' + (P.viewports || [P.viewport]).filter(Boolean).map(v => v.name + ' ' + v.width + 'px').join(' / ');
      y += put(await label(info, 14, 400, MUTED), X, y).height + 48;

      // token board: every colour in Light and Dark, numbers, text and shadow styles
      const board = figma.createFrame();
      board.name = 'Tokens';
      board.fills = [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }];
      board.layoutMode = 'VERTICAL';
      board.itemSpacing = 8;
      board.paddingTop = 24; board.paddingRight = 24; board.paddingBottom = 24; board.paddingLeft = 24;
      board.cornerRadius = 12;
      const row = () => {
        const r = figma.createFrame();
        r.fills = []; r.layoutMode = 'HORIZONTAL'; r.itemSpacing = 12; r.counterAxisAlignItems = 'CENTER';
        board.appendChild(r);
        return r;
      };
      const fitRow = r => { r.primaryAxisSizingMode = 'AUTO'; r.counterAxisSizingMode = 'AUTO'; };
      board.appendChild(await label('Light   Dark   颜色', 13, 700, MUTED));
      for (const t of P.tokens.colors) {
        const r = row();
        for (const id of [light, dark]) {
          const sw = figma.createFrame();
          sw.name = t.name + (id === light ? ' · Light' : ' · Dark');
          sw.resize(40, 28);
          sw.cornerRadius = 6;
          sw.fills = [swatchPaint(t.name)];
          sw.strokes = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 0.1 }];
          sw.strokeAlign = 'INSIDE';
          sw.setExplicitVariableModeForCollection(coll, id);
          r.appendChild(sw);
        }
        r.appendChild(await label(t.name, 13, 400));
        fitRow(r);
      }
      if (P.tokens.floats.length) board.appendChild(await label(P.tokens.floats.map(t => t.name + ' = ' + t.value).join('    '), 13, 400, MUTED));
      for (const s of P.textStyles) {
        const r = row();
        const sample = await label('Aa 0123', 14, 400);
        await sample.setTextStyleIdAsync(LIB.textStyles[s.name].id);
        r.appendChild(sample);
        r.appendChild(await label(s.name + '  ' + s.fs + '/' + s.lh + ' · ' + s.fw, 13, 400, MUTED));
        fitRow(r);
      }
      for (const s of P.effectStyles) {
        const r = row();
        for (const id of [light, dark]) {
          const sw = figma.createFrame();
          sw.name = s.name + (id === light ? ' · Light' : ' · Dark');
          sw.resize(64, 40);
          sw.cornerRadius = 8;
          sw.fills = [swatchPaint(P.pageBg)];
          await sw.setEffectStyleIdAsync(LIB.effectStyles[s.name].id);
          sw.setExplicitVariableModeForCollection(coll, id);
          r.appendChild(sw);
        }
        r.appendChild(await label(s.name, 13, 400));
        fitRow(r);
      }
      board.primaryAxisSizingMode = 'AUTO';
      board.counterAxisSizingMode = 'AUTO';
      put(board, X, y);
      y += board.height + 64;

      // containers: styled frames only (an instance cannot hold arbitrary content)
      const contFrames = [];
      for (const c of P.containers || []) {
        for (const v of c.variants) {
          const f = await buildFrame(v.tree);
          f.name = c.name + (v.key ? ' · ' + v.key : '');
          tag(f, 'container');
          section.appendChild(f);
          contFrames.push(f);
        }
      }

      // groups of component sets, icons, containers
      for (const g of [...new Set(placed.map(p => p.group))]) {
        y += put(await label(g, 24, 700), X, y).height + 20;
        for (const it of placed.filter(p => p.group === g)) {
          y += put(await label(it.name, 18, 700), X, y).height + 4;
          if (it.description) y += put(await label(it.description, 13, 400, MUTED), X, y).height + 12;
          put(it.node, X, y);
          y += it.node.height + 40;
        }
        y += 24;
      }
      if (iconSet) {
        y += put(await label('Icon', 18, 700), X, y).height + 12;
        put(iconSet, X, y);
        y += iconSet.height + 64;
      }
      if (contFrames.length) {
        y += put(await label('容器（普通画板，不生成组件）', 18, 700), X, y).height + 12;
        let x = X, rowH = 0;
        for (const f of contFrames) { put(f, x, y); x += f.width + 40; rowH = Math.max(rowH, f.height); }
        y += rowH + 64;
      }

      // previews: every variant as an instance, once in Light and once in Dark mode
      async function preview(name, modeId) {
        const fr = figma.createFrame();
        fr.name = name;
        fr.layoutMode = 'VERTICAL';
        fr.itemSpacing = 24;
        fr.paddingTop = 32; fr.paddingRight = 32; fr.paddingBottom = 32; fr.paddingLeft = 32;
        fr.cornerRadius = 16;
        fr.clipsContent = false;
        fr.fills = [swatchPaint(P.pageBg)];
        for (const it of placed) {
          const r = figma.createFrame();
          r.name = it.name;
          r.fills = [];
          fr.appendChild(r);
          for (const comp of Object.values(LIB.comps[it.name].variants)) r.appendChild(comp.createInstance());
          wrap(r, 1200, 16, 0);
        }
        if (contFrames.length) {
          const r = figma.createFrame();
          r.name = '容器';
          r.fills = [];
          fr.appendChild(r);
          for (const f of contFrames) r.appendChild(f.clone());
          wrap(r, 1200, 24, 0);
        }
        fr.primaryAxisSizingMode = 'AUTO';
        fr.counterAxisSizingMode = 'AUTO';
        fr.setExplicitVariableModeForCollection(coll, modeId);
        tag(fr, 'preview');
        return fr;
      }
      const lightPrev = await preview('Preview · Light', light);
      const darkPrev = await preview('Preview · Dark', dark);
      const lh = put(await label('预览 · Light', 18, 700), X, y).height + 12;
      put(lightPrev, X, y + lh);
      const dx = X + lightPrev.width + 80;
      put(await label('预览 · Dark（同一批实例，变量模式切到 Dark）', 18, 700), dx, y);
      put(darkPrev, dx, y + lh);
      y += lh + Math.max(lightPrev.height, darkPrev.height) + 80;

      // deprecated components and variants: kept (instances may still use them), shown at the end
      const dep = section.children.filter(n => n.getSharedPluginData('w2f', 'kind') === 'deprecated');
      if (dep.length) {
        y += put(await label('已废弃（清单里已经没有，保留是因为页面可能还在用）', 18, 700, MUTED), X, y).height + 12;
        let x = X, rowH = 0;
        for (const n of dep) {
          if (x > X && x + n.width > X + 1400) { x = X; y += rowH + 32; rowH = 0; }
          put(n, x, y); x += n.width + 32; rowH = Math.max(rowH, n.height);
        }
        y += rowH + 64;
      }

      section.resizeWithoutConstraints(Math.max(400, maxX + 80), y);
      if (!isUpdate) {
        const others = figma.currentPage.children.filter(n => n !== section && 'width' in n);
        if (others.length) {
          section.x = Math.max(...others.map(n => n.x + n.width)) + 400;
          section.y = Math.min(...others.map(n => n.y));
        }
      }
      figma.currentPage.selection = [section];
      figma.viewport.scrollAndZoomIntoView([section]);
      let msg;
      if (isUpdate) {
        msg = '已更新组件库「' + project + '」：变体未变 ' + changes.unchanged + ' 个，原位更新 ' + changes.updated.length + ' 个，结构替换 '
          + changes.restructured.length + ' 个，新增 ' + changes.added.length + ' 个，废弃 ' + changes.deprecated.length + ' 个，变量/样式变化 ' + changes.tokens.length + ' 处';
        if (changes.restructured.length || changes.icons.length) msg += '；结构变了的组件或改过的图标，已导入页面里实例上的覆盖项可能丢失，建议重新导入页面';
      } else {
        msg = '已导入组件库「' + project + '」：变量 ' + counts.variables + ' 个，组件 ' + counts.components + ' 个（变体 ' + counts.variants
          + '），组件属性 ' + counts.properties + ' 个，图标 ' + counts.icons + ' 个';
      }
      if (missing.size) msg += '；本机缺少字体 ' + [...missing].join('、') + '，已用 ' + [...usedFonts].join('、') + ' 代替';
      if (errors.length) { msg += '；' + errors.length + ' 处未能还原（详见结果）'; console.warn('[W2F] 未能还原：\n' + errors.join('\n')); }
      return Object.assign({ ok: true, message: msg, kind: 'library', update: isUpdate, changes, frameId: section.id, page: figma.currentPage.name,
        x: section.x, y: section.y, w: section.width, h: section.height, created, errors, fonts: [...usedFonts], missing: [...missing] }, counts);
    }

    // ---------- W2F: pages (payload kind = 'page') ----------
    // the library already in this file: component sets, Icon set, variables and styles of the project
    async function loadLibrary(project) {
      const mine = n => n.getSharedPluginData('w2f', 'project') === project;
      const lib = figma.currentPage.children.find(n => n.type === 'SECTION' && mine(n) && n.getSharedPluginData('w2f', 'kind') === 'library');
      if (!lib) return null;
      const retired = [];
      for (const n of lib.children) {
        const name = n.getSharedPluginData('w2f', 'component');
        const kind = n.getSharedPluginData('w2f', 'kind');
        if (n.type === 'COMPONENT_SET' && !name && (n.getSharedPluginData('w2f', 'icons') === '1' || n.name === 'Icon')) {
          LIB.iconSet = n;
          for (const v of n.children) LIB.icons[v.name.replace(/^name=/, '')] = v;
          continue;
        }
        if (n.type === 'COMPONENT' && kind === 'icon') { LIB.icons[n.getSharedPluginData('w2f', 'icon') || n.name.replace(/^name=/, '')] = n; continue; }
        if (!name || (n.type !== 'COMPONENT_SET' && n.type !== 'COMPONENT')) continue;
        // a variant moved out of its set when it was deprecated (single components have an empty variant key)
        if (n.type === 'COMPONENT' && kind === 'deprecated' && n.getSharedPluginData('w2f', 'variant')) { retired.push(n); continue; }
        const entry = { variants: {}, propKey: {}, isSet: n.type === 'COMPONENT_SET', first: null, owner: n,
          deprecated: n.getSharedPluginData('w2f', 'deprecated') === '1', retired: {} };
        if (entry.isSet) { for (const v of n.children) entry.variants[v.getSharedPluginData('w2f', 'variant') || v.name] = v; entry.first = n.children[0]; }
        else { entry.variants[''] = n; entry.first = n; }
        for (const k of Object.keys(n.componentPropertyDefinitions)) if (k.includes('#')) entry.propKey[k.split('#')[0]] = k;
        if (!LIB.comps[name] || LIB.comps[name].deprecated) LIB.comps[name] = entry;
      }
      for (const n of retired) {
        const e = LIB.comps[n.getSharedPluginData('w2f', 'component')];
        if (e && e.isSet) e.retired[n.getSharedPluginData('w2f', 'variant')] = n;
      }
      const coll = (await figma.variables.getLocalVariableCollectionsAsync()).find(mine);
      if (coll) {
        LIB.collection = coll;
        LIB.modes = { light: coll.modes[0].modeId, dark: (coll.modes.find(m => m.name === 'Dark') || coll.modes[0]).modeId };
        for (const id of coll.variableIds) {
          const v = await figma.variables.getVariableByIdAsync(id);
          if (v) LIB.vars[v.name] = v;
        }
      }
      for (const st of await figma.getLocalTextStylesAsync()) if (mine(st)) LIB.textStyles[st.name] = st;
      for (const st of await figma.getLocalEffectStylesAsync()) if (mine(st)) LIB.effectStyles[st.name] = st;
      return lib;
    }

    async function w2fPage() {
      const project = P.project;
      const mine = n => n.getSharedPluginData('w2f', 'project') === project;
      const lib = await loadLibrary(project);
      if (!lib) return { ok: false, message: '当前页面没有组件库「' + project + '」，请先导入 组件库.json', created, errors };
      const lacking = ((P.requires && P.requires.components) || []).filter(c => !LIB.comps[c]);
      if (lacking.length) return { ok: false, message: '组件库里缺少组件：' + lacking.join('、') + '，请重新生成并导入组件库', created, errors };
      const retiredUse = ((P.requires && P.requires.components) || []).filter(c => LIB.comps[c].deprecated);
      if (retiredUse.length) errors.push('页面用到了已废弃的组件：' + retiredUse.join('、'));
      const libVer = lib.getSharedPluginData('w2f', 'version');
      if (P.libraryVersion && libVer && libVer !== P.libraryVersion) errors.push('Figma 里的组件库是 v' + libVer + '，页面按 v' + P.libraryVersion + ' 的组件库生成');
      // icons the page uses that the Icon set does not have yet
      const addedIcons = [];
      for (const ic of P.icons || []) {
        if (LIB.icons[ic.name]) continue;
        const comp = makeIconComponent(ic);
        if (LIB.iconSet) LIB.iconSet.appendChild(comp); else lib.appendChild(comp);
        LIB.icons[ic.name] = comp;
        addedIcons.push(ic.name);
      }
      if (addedIcons.length && LIB.iconSet) wrapRow(LIB.iconSet, 640, 16, 16);
      const noIcon = ((P.requires && P.requires.icons) || []).filter(n => !LIB.icons[n]);
      if (noIcon.length) errors.push('缺少图标：' + noIcon.join('、'));

      // the pages section sits right of the library
      let section = figma.currentPage.children.find(n => n.type === 'SECTION' && mine(n) && n.getSharedPluginData('w2f', 'kind') === 'pages');
      if (!section) {
        section = figma.createSection();
        section.name = '页面 · ' + project;
        section.fills = [{ type: 'SOLID', color: { r: 0.965, g: 0.965, b: 0.97 } }];
        section.setSharedPluginData('w2f', 'project', project);
        section.setSharedPluginData('w2f', 'kind', 'pages');
        section.x = lib.x + lib.width + 400;
        section.y = lib.y;
        section.resizeWithoutConstraints(400, 400);
      }
      // one row per page: every viewport in Light, then Dark (Dark = the Light frame in the Dark variable mode)
      const ofPage = n => (n.getSharedPluginData('w2f', 'page') || '').split('|')[0] === P.frameName;
      // frames an earlier version left on the page itself (clone() lands on the page) are replaced too
      const stray = figma.currentPage.children.filter(n => n.type === 'FRAME' && mine(n) && ofPage(n));
      for (const n of stray) n.remove();
      const oldItems = section.children.filter(ofPage);
      const posByKey = {};
      for (const n of oldItems) if (n.type === 'FRAME') posByKey[n.getSharedPluginData('w2f', 'page')] = { x: n.x, y: n.y };
      const oldFrames = oldItems.filter(n => n.type === 'FRAME');
      let rowY = oldFrames.length ? Math.min(...oldFrames.map(n => n.y)) : null;
      for (const n of oldItems) n.remove();
      if (rowY === null) {
        const rest = section.children;
        rowY = rest.length ? Math.max(...rest.map(n => n.y + n.height)) + 220 : 140;
      }
      const frames = [];
      let nextX = 80;
      for (const fr of P.frames) {
        const t = fr.tree;
        const light = figma.createFrame();
        light.fills = (t.f || []).map(toPaint).filter(Boolean);
        light.clipsContent = true;
        light.resize(fr.page.w, fr.page.h);
        section.appendChild(light);
        for (const c of t.ch || []) await build(c, light, 0, 0, false);
        await applyVars(light, t);
        const themes = fr.themes && fr.themes.length ? fr.themes : ['light'];
        for (const theme of themes) {
          const f = theme === 'dark' ? light.clone() : light;
          if (f.parent !== section) section.appendChild(f);  // clone() puts the copy on the page, not in the section
          if (LIB.collection) {
            try { f.setExplicitVariableModeForCollection(LIB.collection, theme === 'dark' ? LIB.modes.dark : LIB.modes.light); } catch (e) { err('variable mode ' + theme, e); }
          }
          const key = P.frameName + '|' + fr.viewport + '|' + theme;
          f.name = P.frameName + ' · ' + fr.viewport + ' · ' + (theme === 'dark' ? 'Dark' : 'Light');
          const pos = posByKey[key] || { x: nextX, y: rowY };
          f.x = pos.x;
          f.y = pos.y;
          nextX = Math.max(nextX, f.x + f.width + 160);
          f.setSharedPluginData('w2f', 'project', project);
          f.setSharedPluginData('w2f', 'kind', 'page');
          f.setSharedPluginData('w2f', 'page', key);
          const cap = figma.createText();
          cap.fontName = await getFont(0, 700, false);
          cap.fontSize = 28;
          cap.characters = f.name;
          cap.fills = [{ type: 'SOLID', color: INK }];
          section.appendChild(cap);
          cap.x = f.x;
          cap.y = f.y - 56;
          cap.setSharedPluginData('w2f', 'page', key);
          frames.push(f);
        }
        if (!themes.includes('light')) light.remove();
      }
      const kids = section.children;
      section.resizeWithoutConstraints(Math.max(...kids.map(n => n.x + n.width)) + 80, Math.max(...kids.map(n => n.y + n.height)) + 80);
      figma.currentPage.selection = frames;
      figma.viewport.scrollAndZoomIntoView(frames);
      const rep = P.report || {};
      let msg = '已导入页面「' + P.frameName + '」：实例覆盖率 ' + Math.round((rep.coverage || 0) * 100) + '%，实例 ' + (rep.instances || 0) + ' 个';
      if ((rep.fallbacks || []).length) msg += '，' + rep.fallbacks.length + ' 处退回普通图层';
      if (addedIcons.length) msg += '，新增图标 ' + addedIcons.join('、');
      if (missing.size) msg += '；本机缺少字体 ' + [...missing].join('、') + '，已用 ' + [...usedFonts].join('、') + ' 代替';
      if (errors.length) { msg += '；' + errors.length + ' 处未能还原（详见结果）'; console.warn('[W2F] 未能还原：\n' + errors.join('\n')); }
      return { ok: true, message: msg, kind: 'page', frameId: frames[0] && frames[0].id, frameIds: frames.map(f => f.id), page: figma.currentPage.name,
        coverage: rep.coverage, instances: rep.instances, plain: rep.plain, overrides: rep.overrides, fallbacks: rep.fallbacks, frameReports: rep.frames,
        addedIcons, created, errors, fonts: [...usedFonts], missing: [...missing] };
    }

    if (P.kind === 'library') return await w2fLibrary();
    if (P.kind === 'page') return await w2fPage();

    // ---------- placement ----------
    let host = figma.currentPage;
    let pos = null;
    if (P.target) {
      try {
        const t = await figma.getNodeByIdAsync(P.target);
        if (t) {
          if (t.type === 'PAGE') { await figma.setCurrentPageAsync(t); host = t; }
          else {
            let pg = t; while (pg && pg.type !== 'PAGE') pg = pg.parent;
            if (pg && pg !== figma.currentPage) await figma.setCurrentPageAsync(pg);
            if (t.type === 'SECTION') host = t;
            else {
              // place beside the outermost container of the target (never inside a clipping frame)
              let anchor = t;
              while (anchor.parent && anchor.parent.type !== 'PAGE' && anchor.parent.type !== 'SECTION') anchor = anchor.parent;
              host = anchor.parent && anchor.parent.type !== 'DOCUMENT' ? anchor.parent : figma.currentPage;
              pos = { x: anchor.x + anchor.width + 200, y: anchor.y };
            }
          }
        }
      } catch (e) { err('target', e); }
    }
    const tree = P.tree;
    const root = figma.createFrame();
    root.name = P.frameName;
    root.fills = (tree.f || []).map(toPaint).filter(Boolean);
    root.clipsContent = true;
    root.resize(tree.w, tree.h);
    host.appendChild(root);
    if (!pos) {
      const others = host.children.filter(n => n !== root);
      if (host.type === 'SECTION') {
        const right = others.length ? Math.max(...others.map(n => n.x + n.width)) : 0;
        pos = { x: others.length ? right + 200 : 80, y: 80 };
      } else {
        const right = others.length ? Math.max(...others.map(n => n.x + n.width)) : 0;
        const top = others.length ? Math.min(...others.map(n => n.y)) : 0;
        pos = { x: others.length ? right + 400 : 0, y: top };
      }
    }
    // never land on top of earlier imports: move right past anything occupying the same row
    for (let guard = 0; guard < 50; guard++) {
      const hit = host.children.find(n => n !== root && n.visible !== false && 'width' in n &&
        pos.x < n.x + n.width && n.x < pos.x + tree.w && pos.y < n.y + n.height && n.y < pos.y + tree.h);
      if (!hit) break;
      pos = { x: hit.x + hit.width + 200, y: pos.y };
    }
    root.x = pos.x; root.y = pos.y;
    for (const c of tree.ch || []) await build(c, root, 0, 0, false);
    if (host.type === 'SECTION') {
      try { host.resizeWithoutConstraints(Math.max(host.width, root.x + root.width + 80), Math.max(host.height, root.y + root.height + 80)); } catch (e) { err('section resize', e); }
    }
    figma.currentPage.selection = [root];
    figma.viewport.scrollAndZoomIntoView([root]);
    let msg = '已导入「' + P.frameName + '」：' + created + ' 个图层';
    if (missing.size) msg += '；本机缺少字体 ' + [...missing].join('、') + '，已用 ' + [...usedFonts].join('、') + ' 代替';
    if (errors.length) { msg += '；' + errors.length + ' 处未能还原（详见控制台）'; console.warn('[网页导入] 未能还原：\n' + errors.join('\n')); }
    console.log('[网页导入] 使用字体：' + [...usedFonts].join(', '));
    return { ok: true, message: msg, created, errors, frameId: root.id, frameName: P.frameName, page: figma.currentPage.name,
             x: root.x, y: root.y, w: root.width, h: root.height, host: host.type + ':' + host.name, fonts: [...usedFonts], missing: [...missing] };
  } catch (e) {
    console.error(e);
    return { ok: false, message: '导入失败：' + (e && e.message ? e.message : e), created, errors };
  }
}



// ---- Web2Figma：领取本机任务并在当前文件中执行 ----
figma.showUI(__html__, { width: 340, height: 250, title: 'Web2Figma' });

function sendInfo() {
  figma.ui.postMessage({ type: 'info', info: { file: figma.root.name, page: figma.currentPage.name, pageId: figma.currentPage.id } });
}
sendInfo();
figma.on('currentpagechange', sendInfo);

function plain(v, depth) {
  // results must survive JSON: turn nodes into small descriptors
  depth = depth || 0;
  if (v === null || v === undefined || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (depth > 6) return String(v);
  if (Array.isArray(v)) return v.slice(0, 500).map(x => plain(x, depth + 1));
  if (typeof v === 'object' && 'id' in v && 'type' in v && typeof v.type === 'string') {
    const o = { id: v.id, type: v.type, name: v.name };
    if ('x' in v) { o.x = v.x; o.y = v.y; o.w = v.width; o.h = v.height; }
    return o;
  }
  if (typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).slice(0, 200)) o[k] = plain(v[k], depth + 1);
    return o;
  }
  return String(v);
}

let running = false;
figma.ui.onmessage = async (m) => {
  if (!m || m.type !== 'job') return;
  const job = m.job || {};
  let result;
  running = true;
  try {
    if (job.type === 'import') {
      const P = job.payload;
      if (job.target !== undefined) P.target = job.target;
      result = await w2fBuild(P);
    } else if (job.type === 'script') {
      const fn = new Function('figma', 'return (async () => {\n' + job.code + '\n})();');
      const value = await fn(figma);
      result = { ok: true, message: job.title || '脚本已执行', value: plain(value) };
    } else {
      result = { ok: false, message: '未知任务类型：' + job.type };
    }
  } catch (e) {
    result = { ok: false, message: '执行出错：' + (e && e.message ? e.message : String(e)), stack: e && e.stack ? String(e.stack) : '' };
  }
  running = false;
  if (result && result.message) figma.notify(result.message, { timeout: 6000, error: !result.ok });
  figma.ui.postMessage({ type: 'result', id: job.id, result });
  sendInfo();
};
