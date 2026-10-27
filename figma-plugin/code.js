// ---- runtime: builds Figma layers from a payload; returns a summary ----
async function w2fBuild(P) {
  const errors = [];
  let created = 0;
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
        else node = await buildFrame(d);
      } catch (e) { err('build ' + (d.n || d.t), e); return null; }
      if (!node) return null;
      parent.appendChild(node);
      created++;
      try {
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
              const canHug = node.type === 'FRAME' && node.layoutMode && node.layoutMode !== 'NONE';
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
