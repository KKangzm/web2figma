// In-page DOM -> layer tree extractor for Figma import.
// Returns { page:{w,h,bg}, tree, jobs, warnings }.
(async () => {
  const SX = window.scrollX, SY = window.scrollY;
  const DOC = document.documentElement;
  const PAGE_W = DOC.clientWidth;
  const PAGE_H = window.__fxPageH || Math.max(DOC.scrollHeight, document.body.scrollHeight);
  const warnings = [];
  const jobs = [];
  let idc = 0;
  // W2F: remember the source of every node so colours can be re-read after a theme switch (window.__w2fColors)
  const REFS = window.__w2fRefs = new Map();

  const px = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
  const r2 = n => Math.round(n * 100) / 100;

  // ---------- colors ----------
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const colorCache = new Map();
  function parseColor(s) {
    if (!s) return null;
    s = String(s).trim();
    if (s === 'transparent' || s === 'none' || s === 'currentcolor') return null;
    if (colorCache.has(s)) return colorCache.get(s);
    let out = null;
    const m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/);
    if (m) out = { r: +m[1] / 255, g: +m[2] / 255, b: +m[3] / 255, a: m[4] === undefined ? 1 : (m[5] ? +m[4] / 100 : +m[4]) };
    else {
      cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = s; cx.fillRect(0, 0, 1, 1);
      const d = cx.getImageData(0, 0, 1, 1).data;
      out = { r: d[0] / 255, g: d[1] / 255, b: d[2] / 255, a: d[3] / 255 };
    }
    if (out) { out.r = r4(out.r); out.g = r4(out.g); out.b = r4(out.b); out.a = r4(out.a); }
    if (out && out.a <= 0.002) out = null;
    colorCache.set(s, out);
    return out;
  }
  function r4(n) { return Math.round(n * 10000) / 10000; }

  function splitTop(s, sep = ',') {
    const out = []; let depth = 0, cur = '';
    for (const ch of s) {
      if (ch === '(') depth++; else if (ch === ')') depth--;
      if (ch === sep && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  // ---------- gradients ----------
  function toDeg(t) {
    const m = t.match(/^(-?[\d.]+)(deg|rad|turn|grad)$/); if (!m) return null;
    const v = +m[1];
    return m[2] === 'deg' ? v : m[2] === 'rad' ? v * 180 / Math.PI : m[2] === 'turn' ? v * 360 : v * 0.9;
  }
  function sideAngle(t, w, h) {
    const a = Math.atan2(h, w) * 180 / Math.PI;
    const s = t.replace(/^to\s+/, '').trim().split(/\s+/).sort().join(' ');
    switch (s) {
      case 'top': return 0; case 'right': return 90; case 'bottom': return 180; case 'left': return 270;
      case 'right top': return a; case 'bottom right': return 180 - a;
      case 'bottom left': return 180 + a; case 'left top': return 360 - a;
    }
    return 180;
  }
  function parseLinear(str, w, h) {
    if (!/^linear-gradient\(/.test(str)) return null;
    const inner = str.slice(str.indexOf('(') + 1, str.lastIndexOf(')'));
    const parts = splitTop(inner);
    let angle = 180;
    const d = toDeg(parts[0]);
    if (d !== null) { angle = d; parts.shift(); }
    else if (/^to\s/.test(parts[0])) { angle = sideAngle(parts[0], w, h); parts.shift(); }
    const th = angle * Math.PI / 180;
    const dir = { x: Math.sin(th), y: -Math.cos(th) };
    const L = Math.abs(w * Math.sin(th)) + Math.abs(h * Math.cos(th)) || 1;
    const stops = [];
    for (const p of parts) {
      const toks = splitTop(p, ' ');
      const col = parseColor(toks[0]) || (toks[0].startsWith('rgba(') ? { r: 0, g: 0, b: 0, a: 0 } : null);
      let c = col;
      if (!c) {
        // transparent stop or color hint
        if (/transparent/.test(toks[0])) c = { r: 0, g: 0, b: 0, a: 0 };
        else if (toks.length === 1 && /[\d.]+(%|px)$/.test(toks[0])) continue; // color hint
        else { const cc = parseColorAlpha0(toks[0]); if (!cc) continue; c = cc; }
      }
      const pos = toks.slice(1).map(t => t.endsWith('%') ? px(t) / 100 : t.endsWith('px') ? px(t) / L : null);
      if (!pos.length) stops.push({ c, p: null });
      else for (const q of pos) stops.push({ c, p: q });
    }
    if (stops.length < 2) return null;
    if (stops[0].p === null) stops[0].p = 0;
    if (stops[stops.length - 1].p === null) stops[stops.length - 1].p = 1;
    for (let i = 1; i < stops.length - 1; i++) {
      if (stops[i].p === null) {
        let j = i; while (stops[j].p === null) j++;
        const a = stops[i - 1].p, b = stops[j].p;
        for (let k = i; k < j; k++) stops[k].p = a + (b - a) * (k - i + 1) / (j - i + 1);
      }
    }
    for (let i = 1; i < stops.length; i++) stops[i].p = Math.max(stops[i].p, stops[i - 1].p);
    const cxp = w / 2, cyp = h / 2;
    const S = { x: cxp - dir.x * L / 2, y: cyp - dir.y * L / 2 };
    const a = w * dir.x / L, b = h * dir.y / L, tx = -(S.x * dir.x + S.y * dir.y) / L;
    const c2 = w * (-dir.y) / L, d2 = h * dir.x / L, ty = 0.5 - (S.x * (-dir.y) + S.y * dir.x) / L;
    return {
      type: 'GRADIENT_LINEAR',
      transform: [[r4(a), r4(b), r4(tx)], [r4(c2), r4(d2), r4(ty)]],
      stops: stops.map(s => ({ position: Math.min(1, Math.max(0, r4(s.p))), color: s.c })),
      css: str,
    };
  }
  function parseColorAlpha0(t) {
    cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = t; cx.fillRect(0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data;
    return { r: d[0] / 255, g: d[1] / 255, b: d[2] / 255, a: d[3] / 255 };
  }

  // ---------- shadows / filters ----------
  function parseShadows(str, isText) {
    if (!str || str === 'none') return [];
    const out = [];
    for (const part of splitTop(str)) {
      const toks = splitTop(part, ' ');
      let inset = false, color = null; const lens = [];
      for (const t of toks) {
        if (t === 'inset') inset = true;
        else if (/^-?[\d.]+(px)?$/.test(t)) lens.push(px(t));
        else color = parseColor(t);
      }
      if (!color) continue;
      out.push({
        type: inset ? 'INNER_SHADOW' : 'DROP_SHADOW', color,
        x: lens[0] || 0, y: lens[1] || 0, blur: lens[2] || 0, spread: isText ? 0 : (lens[3] || 0),
      });
    }
    return out;
  }
  function parseFilterBlur(str) {
    if (!str || str === 'none') return 0;
    const m = str.match(/blur\(([\d.]+)px\)/); return m ? +m[1] : 0;
  }

  // ---------- naming ----------
  const SEM = new Set(['header', 'nav', 'aside', 'section', 'footer', 'main', 'button', 'a', 'input', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'p', 'label', 'form', 'article', 'details', 'summary', 'figure']);
  function nameOf(el) {
    const tag = el.tagName.toLowerCase();
    let n = '';
    if (el.id) n = '#' + el.id;
    else {
      const cls = (typeof el.className === 'string' ? el.className : (el.getAttribute && el.getAttribute('class')) || '').trim().split(/\s+/).filter(c => c && !/^(is-|has-|js-)/.test(c));
      n = cls[0] || '';
    }
    let base = SEM.has(tag) ? (n ? tag + '.' + n.replace(/^#/, '#') : tag) : (n || tag);
    if (tag === 'button' || tag === 'a') {
      const lab = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 14);
      if (lab) base += ' · ' + lab;
    }
    return base;
  }

  function parseMatrix(t) {
    if (!t || t === 'none') return null;
    let m = t.match(/^matrix\(([^)]+)\)$/);
    if (m) { const v = m[1].split(',').map(Number); return { a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] }; }
    m = t.match(/^matrix3d\(([^)]+)\)$/);
    if (m) { const v = m[1].split(',').map(Number); return { a: v[0], b: v[1], c: v[4], d: v[5], e: v[12], f: v[13] }; }
    return null;
  }

  function radiusOf(cs, w, h) {
    return ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map(k => {
      const v = cs['border' + k + 'Radius'];
      const t = String(v).split(/\s+/)[0];
      let r = t.endsWith('%') ? px(t) / 100 * Math.min(w, h) : px(t);
      return r2(Math.min(r, Math.min(w, h) / 2 + 0.01) > 0 ? Math.min(r, Math.max(w, h)) : 0);
    });
  }

  function bordersOf(cs) {
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    const ws = sides.map(s => (cs['border' + s + 'Style'] === 'none' || cs['border' + s + 'Style'] === 'hidden') ? 0 : px(cs['border' + s + 'Width']));
    return ws;
  }

  function strokeOf(cs) {
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    const ws = bordersOf(cs);
    if (!ws.some(v => v > 0)) return null;
    let best = -1, color = null, style = 'solid';
    const colors = new Set();
    sides.forEach((s, i) => {
      if (ws[i] > 0) {
        const c = parseColor(cs['border' + s + 'Color']);
        if (c) colors.add(JSON.stringify(c));
        if (c && ws[i] > best) { best = ws[i]; color = c; style = cs['border' + s + 'Style']; }
      }
    });
    if (!color) return null;
    const vis = ws.map((w, i) => (w > 0 && parseColor(cs['border' + sides[i] + 'Color'])) ? r2(w) : 0);
    if (colors.size > 1) warnings.push('mixed border colors simplified');
    return { color, weights: vis, dashed: style === 'dashed' || style === 'dotted' ? style : null };
  }

  // ---------- svg serialization ----------
  const SVG_SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'g', 'svg', 'use', 'symbol']);
  function hex(c) { const h = n => Math.round(n * 255).toString(16).padStart(2, '0'); return '#' + h(c.r) + h(c.g) + h(c.b); }
  function svgIsComplex(svg) {
    if (svg.querySelector('filter, mask, pattern, foreignObject, image, animate, animateTransform, animateMotion')) return true;
    const cp = svg.querySelector('clipPath');
    if (cp && svg.querySelector('[clip-path]')) return true;
    if (svg.querySelectorAll('*').length > 500) return true;
    // css clip-path on descendants
    for (const e of svg.querySelectorAll('*')) { const cs = getComputedStyle(e); if (cs.clipPath !== 'none' || cs.mask !== 'none' && cs.maskImage && cs.maskImage !== 'none' || cs.filter !== 'none') return true; }
    return false;
  }
  function serializeSvg(svg, w, h) {
    const root = svg.getRootNode();
    const clone = svg.cloneNode(true);
    const origs = [svg, ...svg.querySelectorAll('*')];
    const clones = [clone, ...clone.querySelectorAll('*')];
    const remove = [];
    for (let i = 0; i < origs.length; i++) {
      const o = origs[i], c = clones[i];
      const tag = o.tagName.toLowerCase();
      if (!SVG_SHAPES.has(tag)) continue;
      const cs = getComputedStyle(o);
      if (cs.display === 'none' || (cs.visibility !== 'visible' && tag !== 'svg' && tag !== 'g')) { remove.push(c); continue; }
      const set = (k, v) => c.setAttribute(k, v);
      const paint = (prop) => {
        const v = cs.getPropertyValue(prop);
        if (!v || v === 'none') { set(prop, 'none'); return; }
        if (v.startsWith('url(')) return; // gradient refs, keep attribute as is
        const col = parseColor(v);
        if (!col) { set(prop, 'none'); return; }
        set(prop, hex(col));
        const op = parseFloat(cs.getPropertyValue(prop + '-opacity')) || 1;
        if (col.a < 1 || op < 1) set(prop + '-opacity', String(r4(col.a * op)));
        else c.removeAttribute(prop + '-opacity');
      };
      if (tag !== 'svg' || true) {
        paint('fill'); paint('stroke');
        const sw = cs.getPropertyValue('stroke-width'); if (sw) set('stroke-width', String(px(sw)));
        for (const p of ['stroke-linecap', 'stroke-linejoin', 'fill-rule', 'clip-rule', 'stroke-miterlimit']) { const v = cs.getPropertyValue(p); if (v) set(p, v); }
        const da = cs.getPropertyValue('stroke-dasharray'); if (da && da !== 'none') set('stroke-dasharray', da.replace(/px/g, ''));
        const op = cs.opacity; if (op && +op < 1) set('opacity', op); else c.removeAttribute('opacity');
        if (tag !== 'svg') {
          const t = cs.transform;
          if (t && t !== 'none' && o.style && o.style.transform) {
            const m = parseMatrix(t); if (m) set('transform', `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`);
          }
        }
      }
      c.removeAttribute('class');
      c.removeAttribute('style');
    }
    for (const r of remove) r.remove();
    // resolve <use>
    for (const u of [...clone.querySelectorAll('use')]) {
      const href = u.getAttribute('href') || u.getAttribute('xlink:href');
      if (!href || !href.startsWith('#')) continue;
      const ref = (root.getElementById ? root.getElementById(href.slice(1)) : null) || document.getElementById(href.slice(1));
      if (!ref) continue;
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      for (const ch of ref.childNodes) g.appendChild(ch.cloneNode(true));
      for (const a of ['fill', 'stroke', 'stroke-width', 'opacity', 'transform']) if (u.hasAttribute(a)) g.setAttribute(a, u.getAttribute(a));
      const ux = px(u.getAttribute('x')), uy = px(u.getAttribute('y'));
      if (ux || uy) g.setAttribute('transform', `translate(${ux} ${uy}) ` + (g.getAttribute('transform') || ''));
      u.replaceWith(g);
    }
    clone.setAttribute('width', String(r2(w)));
    clone.setAttribute('height', String(r2(h)));
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${r2(w)} ${r2(h)}`);
    clone.removeAttribute('style'); clone.removeAttribute('class');
    for (const t of clone.querySelectorAll('title, desc')) t.remove();
    return new XMLSerializer().serializeToString(clone);
  }

  async function svgFromImg(img, w, h) {
    try {
      const txt = await (await fetch(img.currentSrc || img.src)).text();
      const doc = new DOMParser().parseFromString(txt, 'image/svg+xml');
      const s = doc.documentElement;
      if (!s || s.tagName.toLowerCase() !== 'svg') return null;
      if (s.querySelector('filter, mask, pattern, foreignObject, image, style')) return null;
      const color = s.getAttribute('color') || '#000000';
      for (const e of [s, ...s.querySelectorAll('*')]) {
        for (const a of ['fill', 'stroke']) if ((e.getAttribute(a) || '').toLowerCase() === 'currentcolor') e.setAttribute(a, color);
      }
      s.removeAttribute('color');
      if (!s.getAttribute('viewBox')) {
        const vw = px(s.getAttribute('width')) || img.naturalWidth, vh = px(s.getAttribute('height')) || img.naturalHeight;
        s.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
      }
      s.setAttribute('width', String(r2(w))); s.setAttribute('height', String(r2(h)));
      // keep the svg's own aspect handling (default meet); object-fit: cover crops instead
      const fit = getComputedStyle(img).objectFit;
      if (fit === 'cover') s.setAttribute('preserveAspectRatio', 'xMidYMid slice');
      for (const t of s.querySelectorAll('title, desc')) t.remove();
      return new XMLSerializer().serializeToString(s);
    } catch (e) { warnings.push('svg fetch failed ' + e.message); return null; }
  }

  // ---------- helpers ----------
  const SKIP = new Set(['script', 'style', 'template', 'noscript', 'link', 'meta', 'head', 'title', 'source', 'track', 'br', 'wbr']);
  function absRect(r) { return { x: r2(r.left + SX), y: r2(r.top + SY), w: r2(r.width), h: r2(r.height) }; }
  function contentBox(el, cs) {
    const r = el.getBoundingClientRect();
    const bl = px(cs.borderLeftWidth), br = px(cs.borderRightWidth), bt = px(cs.borderTopWidth), bb = px(cs.borderBottomWidth);
    return {
      x0: r.left + SX + bl + px(cs.paddingLeft), x1: r.right + SX - br - px(cs.paddingRight),
      y0: r.top + SY + bt + px(cs.paddingTop), y1: r.bottom + SY - bb - px(cs.paddingBottom),
    };
  }
  function blockAncestor(el) {
    let e = el;
    while (e && e !== document.body) {
      const d = getComputedStyle(e).display;
      if (!/^inline$|^contents$/.test(d)) return e;
      e = e.parentElement;
    }
    return document.body;
  }
  function cssInfo(el, cs) {
    return {
      display: cs.display, position: cs.position, zIndex: cs.zIndex,
      flexDirection: cs.flexDirection, flexWrap: cs.flexWrap, justifyContent: cs.justifyContent, alignItems: cs.alignItems,
      alignSelf: cs.alignSelf, flexGrow: px(cs.flexGrow),
      rowGap: cs.rowGap === 'normal' ? 0 : px(cs.rowGap), columnGap: cs.columnGap === 'normal' ? 0 : px(cs.columnGap),
      pad: [px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)].map(r2),
      border: bordersOf(cs).map(r2),
      margin: [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft].map(px).map(r2),
      textAlign: cs.textAlign,
      radius: cs.borderTopLeftRadius,
      stacking: (cs.opacity !== '1' || cs.transform !== 'none' || cs.filter !== 'none' || cs.isolation === 'isolate' || cs.mixBlendMode !== 'normal' || (cs.backdropFilter && cs.backdropFilter !== 'none')),
    };
  }
  function hugTest(el) {
    const r0 = el.getBoundingClientRect();
    const saved = {};
    const props = ['width', 'flex', 'height'];
    for (const p of props) saved[p] = [el.style.getPropertyValue(p), el.style.getPropertyPriority(p)];
    const restore = p => { if (saved[p][0]) el.style.setProperty(p, saved[p][0], saved[p][1]); else el.style.removeProperty(p); };
    el.style.setProperty('flex', '0 0 auto', 'important');
    el.style.setProperty('width', 'max-content', 'important');
    const r1 = el.getBoundingClientRect();
    restore('width');
    el.style.setProperty('height', 'auto', 'important');
    const r2_ = el.getBoundingClientRect();
    restore('height'); restore('flex');
    return { hugW: Math.abs(r1.width - r0.width) < 0.6, hugH: Math.abs(r2_.height - r0.height) < 0.6 };
  }

  const range = document.createRange();

  function textNodeLayer(tn, el, cs) {
    const data = tn.data;
    const ws = cs.whiteSpace;
    const pre = ws === 'pre' || ws === 'pre-wrap' || ws === 'break-spaces';
    if (!/\S/.test(data)) return null;
    if (cs.visibility !== 'visible') return null;
    let i0 = data.search(/\S/);
    let i1 = data.length; while (i1 > 0 && /\s/.test(data[i1 - 1])) i1--;
    range.setStart(tn, i0); range.setEnd(tn, i1);
    const rects = [...range.getClientRects()].filter(r => r.width > 0.3 && r.height > 0.3);
    if (!rects.length) return null;
    let text = data.slice(i0, i1);
    if (!pre) text = text.replace(/[ \t\n\r\f]+/g, ' ');
    const tt = cs.textTransform;
    if (tt === 'uppercase') text = text.toUpperCase(); else if (tt === 'lowercase') text = text.toLowerCase();
    else if (tt === 'capitalize') text = text.replace(/\b\p{L}/gu, c => c.toUpperCase());
    return makeTextNode(rects, text, el, cs);
  }

  function makeTextNode(rects, text, el, cs) {
    rects.sort((a, b) => a.top - b.top || a.left - b.left);
    const lines = [];
    for (const r of rects) {
      const L = lines.find(l => Math.abs(l.top - r.top) < r.height * 0.5);
      if (L) { L.left = Math.min(L.left, r.left); L.right = Math.max(L.right, r.right); L.bottom = Math.max(L.bottom, r.bottom); }
      else lines.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
    }
    const U = { left: Math.min(...lines.map(l => l.left)) + SX, right: Math.max(...lines.map(l => l.right)) + SX, top: lines[0].top + SY, bottom: lines[lines.length - 1].bottom + SY };
    let color = parseColor(cs.webkitTextFillColor) || parseColor(cs.color);
    if (!color) return null;
    const contentH = lines[0].bottom - lines[0].top;
    const LH = cs.lineHeight === 'normal' ? contentH : px(cs.lineHeight);
    const blk = blockAncestor(el);
    const bcs = getComputedStyle(blk);
    const cb = contentBox(blk, bcs);
    const fam = splitTop(cs.fontFamily).map(f => f.replace(/^["']|["']$/g, ''));
    const node = {
      kind: 'text', id: ++idc, text,
      font: { families: fam, weight: +cs.fontWeight || 400, italic: cs.fontStyle !== 'normal', size: px(cs.fontSize) },
      lh: r2(LH), lhNormal: cs.lineHeight === 'normal', ls: cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing),
      color, deco: /underline/.test(cs.textDecorationLine) ? 'UNDERLINE' : /line-through/.test(cs.textDecorationLine) ? 'STRIKETHROUGH' : null,
      effects: parseShadows(cs.textShadow, true),
      lines: lines.length,
      y: r2(lines[0].top + SY - (LH - contentH) / 2),
      h: r2(lines.length * LH),
      rect: { x: r2(U.left), y: r2(U.top), w: r2(U.right - U.left), h: r2(U.bottom - U.top) },
      css: { position: 'static', display: 'inline' },
    };
    REFS.set(node.id, { el, k: 'text' });
    const ta = bcs.textAlign;
    let align = (ta === 'center' || ta === '-webkit-center') ? 'C' : (ta === 'right' || ta === 'end' || ta === '-webkit-right') ? 'R' : ta === 'justify' ? 'J' : 'L';
    // flex container centering of anonymous text
    if (el === blk && /flex/.test(cs.display)) {
      const jc = cs.justifyContent;
      if (cs.flexDirection.startsWith('row')) { if (jc === 'center') align = 'C'; else if (jc === 'flex-end' || jc === 'end' || jc === 'right') align = 'R'; }
      else { const ai = cs.alignItems; if (ai === 'center') align = 'C'; else if (ai === 'flex-end' || ai === 'end') align = 'R'; }
    }
    const gl = U.left - cb.x0, gr = cb.x1 - U.right;
    if (align === 'L' && lines.length === 1 && gl > 1 && Math.abs(gl - gr) < 1.2) align = 'C';
    node.align = align;
    const trunc = (bcs.textOverflow === 'ellipsis' && bcs.overflowX !== 'visible' && /nowrap|pre/.test(bcs.whiteSpace));
    const clamp = parseInt(bcs.webkitLineClamp || cs.webkitLineClamp) || 0;
    if (lines.length === 1 && !trunc && !clamp) {
      node.single = true;
      node.x = r2(U.left); node.w = r2(U.right - U.left);
      node.anchor = align === 'C' ? r2((U.left + U.right) / 2) : align === 'R' ? r2(U.right) : r2(U.left);
    } else {
      node.single = false;
      if (trunc) { node.maxLines = 1; node.x = r2(U.left); node.w = r2(Math.max(4, Math.min(cb.x1, U.right + 9999) - U.left)); node.w = r2(cb.x1 - U.left); }
      else if (clamp) { node.maxLines = clamp; node.x = r2(cb.x0); node.w = r2(cb.x1 - cb.x0); }
      else if (align === 'C' || align === 'J') { node.x = r2(cb.x0); node.w = r2(cb.x1 - cb.x0); }
      else if (align === 'R') { node.x = r2(cb.x0); node.w = r2(U.right - cb.x0); }
      else { node.x = r2(U.left); node.w = r2(Math.max(U.right, cb.x1) - U.left); }
      if (trunc) { node.h = r2(LH); }
    }
    return node;
  }


  // ---------- rich inline text (one Figma text with styled ranges) ----------
  const INLINE_BAD = new Set(['img', 'svg', 'video', 'canvas', 'input', 'textarea', 'select', 'button', 'iframe', 'object', 'embed', 'picture']);
  function inlineCheck(el) {
    let hasEl = false;
    for (const ch of el.childNodes) {
      if (ch.nodeType === 3 || ch.nodeType === 8) continue;
      if (ch.nodeType !== 1) return { ok: false };
      const tag = ch.tagName.toLowerCase();
      if (tag === 'br') { hasEl = true; continue; }
      if (SKIP.has(tag)) continue;
      if (INLINE_BAD.has(tag) || ch.shadowRoot) return { ok: false };
      const c = getComputedStyle(ch);
      if (c.display === 'none') continue;
      if (c.display !== 'inline') return { ok: false };
      if (c.visibility !== 'visible' || +c.opacity < 1 || c.transform !== 'none' || c.verticalAlign !== 'baseline') return { ok: false };
      if (parseColor(c.backgroundColor) || c.backgroundImage !== 'none' || bordersOf(c).some(v => v > 0) || c.boxShadow !== 'none') return { ok: false };
      if (px(c.paddingLeft) + px(c.paddingRight) + Math.abs(px(c.marginLeft)) + Math.abs(px(c.marginRight)) > 0.5) return { ok: false };
      if (c.position !== 'static' && !(c.position === 'relative' && /^(0px|auto)$/.test(c.top) && /^(0px|auto)$/.test(c.left))) return { ok: false };
      for (const p of ['::before', '::after']) { const pc = getComputedStyle(ch, p).content; if (pc && pc !== 'none' && pc !== 'normal') return { ok: false }; }
      const sub = inlineCheck(ch); if (!sub.ok) return { ok: false };
      hasEl = true;
    }
    return { ok: true, hasEl };
  }
  function runStyle(c) {
    return {
      font: { families: splitTop(c.fontFamily).map(f => f.replace(/^["']|["']$/g, '')), weight: +c.fontWeight || 400, italic: c.fontStyle !== 'normal', size: px(c.fontSize) },
      color: parseColor(c.webkitTextFillColor) || parseColor(c.color) || { r: 0, g: 0, b: 0, a: 1 },
      ls: c.letterSpacing === 'normal' ? 0 : px(c.letterSpacing),
      deco: /underline/.test(c.textDecorationLine) ? 'UNDERLINE' : /line-through/.test(c.textDecorationLine) ? 'STRIKETHROUGH' : null,
    };
  }
  function richTextLayer(el, cs) {
    if (cs.visibility !== 'visible') return null;
    const pre = /^(pre|pre-wrap|break-spaces)$/.test(cs.whiteSpace);
    const chars = [];  // {c, k}
    const styles = new Map();
    (function collect(n) {
      for (const ch of n.childNodes) {
        if (ch.nodeType === 3) {
          const pcs = getComputedStyle(ch.parentElement);
          let t = ch.data; if (!pre) t = t.replace(/[ \t\n\r\f]+/g, ' ');
          if (pcs.textTransform === 'uppercase') t = t.toUpperCase(); else if (pcs.textTransform === 'lowercase') t = t.toLowerCase();
          const st = runStyle(pcs); const k = JSON.stringify(st); styles.set(k, st);
          for (const c of t) {
            if (!pre && c === ' ' && (!chars.length || chars[chars.length - 1].c === ' ' || chars[chars.length - 1].c === '\n')) continue;
            chars.push({ c, k });
          }
        } else if (ch.nodeType === 1) {
          const tag = ch.tagName.toLowerCase();
          if (tag === 'br') { while (chars.length && chars[chars.length - 1].c === ' ') chars.pop(); chars.push({ c: '\n', k: chars.length ? chars[chars.length - 1].k : JSON.stringify(runStyle(cs)) }); continue; }
          if (SKIP.has(tag) || getComputedStyle(ch).display === 'none') continue;
          collect(ch);
        }
      }
    })(el);
    while (chars.length && /[ \n]/.test(chars[chars.length - 1].c)) chars.pop();
    if (!chars.some(c => /\S/.test(c.c))) return null;
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter(r => r.width > 0.3 && r.height > 0.3);
    if (!rects.length) return null;
    const text = chars.map(c => c.c).join('');
    const node = makeTextNode(rects, text, el, cs);
    if (!node) return null;
    const runs = [];
    let i = 0;
    for (const ch of chars) {
      const last = runs[runs.length - 1];
      const len = ch.c.length;
      if (last && last.k === ch.k) last.e += len; else runs.push({ s: i, e: i + len, k: ch.k });
      i += len;
    }
    const first = styles.get(runs[0].k);
    node.font = first.font; node.color = first.color; node.ls = first.ls; node.deco = first.deco;
    if (runs.length > 1) node.segs = runs.map(r => Object.assign({ s: r.s, e: r.e }, styles.get(r.k)));
    node.name = undefined;
    return node;
  }

  // ---------- mask-image (svg) -> recoloured vector ----------
  function maskSvg(c, w, h) {
    const m = (c.maskImage && c.maskImage !== 'none') ? c.maskImage : ((c.webkitMaskImage && c.webkitMaskImage !== 'none') ? c.webkitMaskImage : '');
    if (!m) return undefined;
    let txt = null;
    let mm = m.match(/^url\("data:image\/svg\+xml(?:;charset=[^,;]*)?(?:;utf8)?,([\s\S]*)"\)$/);
    if (mm) { try { txt = decodeURIComponent(mm[1]); } catch (e) { txt = mm[1]; } }
    else { mm = m.match(/^url\("data:image\/svg\+xml;base64,([\s\S]*)"\)$/); if (mm) { try { txt = atob(mm[1]); } catch (e) {} } }
    if (!txt) return null;
    const col = parseColor(c.backgroundColor); if (!col) return null;
    const doc = new DOMParser().parseFromString(txt, 'image/svg+xml');
    const sv = doc.documentElement;
    if (!sv || sv.tagName.toLowerCase() !== 'svg' || sv.querySelector('image, foreignObject, filter, mask, pattern, style')) return null;
    const hx = hex(col);
    for (const e of [sv, ...sv.querySelectorAll('*')]) {
      for (const a of ['fill', 'stroke']) { const v = e.getAttribute(a); if (v && v !== 'none' && !v.startsWith('url(')) e.setAttribute(a, hx); }
      const st = e.getAttribute('style'); if (st) e.setAttribute('style', st.replace(/(fill|stroke)\s*:\s*(?!none)[^;]+/g, '$1:' + hx));
    }
    if (!sv.hasAttribute('fill')) sv.setAttribute('fill', hx);
    if (col.a < 1) sv.setAttribute('opacity', String(r4(col.a)));
    const size = String(c.maskSize || c.webkitMaskSize || 'auto').trim();
    const par = size === 'cover' ? 'xMidYMid slice' : (size === '100% 100%' ? 'none' : 'xMidYMid meet');
    if (!sv.getAttribute('viewBox')) { const vw = px(sv.getAttribute('width')) || w, vh = px(sv.getAttribute('height')) || h; sv.setAttribute('viewBox', `0 0 ${vw} ${vh}`); }
    sv.setAttribute('width', String(r2(w))); sv.setAttribute('height', String(r2(h)));
    sv.setAttribute('preserveAspectRatio', par);
    sv.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    return new XMLSerializer().serializeToString(sv);
  }

  // ---------- in-flow pseudo elements: measure through a temporary real element ----------
  let psStyle = null;
  function materializePseudo(el, which, ps) {
    if (!psStyle) {
      psStyle = document.createElement('style');
      // :is(#id, …) borrows ID specificity so the suppression outranks the site's own !important rules
      const boost = v => Array.from({ length: 10 }, (_, i) => ':is(#fx-ps-' + i + ',[data-fx-ps="' + v + '"])').join('');
      psStyle.textContent = boost('b') + '::before{content:none!important;display:none!important}' + boost('a') + '::after{content:none!important;display:none!important}';
      document.head.appendChild(psStyle);
    }
    const span = document.createElement('fx-pseudo');
    for (let i = 0; i < ps.length; i++) { const p = ps[i]; if (p === 'content') continue; span.style.setProperty(p, ps.getPropertyValue(p), 'important'); }
    const tm = ps.content.match(/^"([\s\S]*)"$/);
    if (tm && tm[1]) span.textContent = tm[1].replace(/\\([0-9a-fA-F]{1,6}) ?/g, (q, hh) => String.fromCodePoint(parseInt(hh, 16))).replace(/\\(.)/g, '$1');
    const prevAttr = el.getAttribute('data-fx-ps');
    el.setAttribute('data-fx-ps', which === '::before' ? 'b' : 'a');
    if (which === '::before') el.insertBefore(span, el.firstChild); else el.appendChild(span);
    return () => { span.remove(); if (prevAttr === null) el.removeAttribute('data-fx-ps'); else el.setAttribute('data-fx-ps', prevAttr); };
  }
  function inflowPseudo(el, which, ownerNode, ps) {
    const undo = materializePseudo(el, which, ps);
    const span = (which === '::before') ? el.firstChild : el.lastChild;
    try {
      const r = span.getBoundingClientRect();
      if (r.width < 0.05 || r.height < 0.05) return null;
      const R = absRect(r);
      const node = { kind: 'frame', id: ++idc, name: (ownerNode.name || 'el') + which, x: R.x, y: R.y, w: R.w, h: R.h, children: [], pseudo: which };
      REFS.set(node.id, { el, k: 'pseudo', which });
      if (+ps.opacity < 1) node.opacity = +ps.opacity;
      const scs = getComputedStyle(span);
      const msvg = maskSvg(scs, R.w, R.h);
      if (msvg) { node.kind = 'svg'; node.svg = msvg; node.fills = []; node.effects = []; node.radius = [0, 0, 0, 0]; node.stroke = null; }
      else {
        visuals(node, scs, R.w, R.h, null);
        if (msvg === null) warnings.push('mask not converted on ' + node.name);
        if (span.firstChild && span.firstChild.nodeType === 3) { const t = textNodeLayer(span.firstChild, span, scs); if (t) node.children.push(t); }
      }
      node.css = { position: scs.position, zIndex: scs.zIndex, display: scs.display, margin: [scs.marginTop, scs.marginRight, scs.marginBottom, scs.marginLeft].map(px).map(r2) };
      if (node.kind === 'frame' && !node.fills.length && !node.stroke && !node.effects.length && !node.children.length) return null;
      return node;
    } finally { undo(); }
  }

  function placeholderLayer(el, cs) {
    const val = el.value || '';
    const ph = el.getAttribute('placeholder') || '';
    const text = val || ph; if (!text) return null;
    const pcs = val ? cs : getComputedStyle(el, '::placeholder');
    const color = parseColor(pcs.color) || parseColor(cs.color);
    if (!color) return null;
    const cb = contentBox(el, cs);
    const fs = px(cs.fontSize);
    const LH = cs.lineHeight === 'normal' ? Math.round(fs * 1.4) : px(cs.lineHeight);
    const area = el.tagName.toLowerCase() === 'textarea';
    const phNode = {
      kind: 'text', id: ++idc, text, single: !area, align: 'L',
      font: { families: splitTop(cs.fontFamily).map(f => f.replace(/^["']|["']$/g, '')), weight: +cs.fontWeight || 400, italic: false, size: fs },
      lh: r2(LH), ls: cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing), color, effects: [], lines: 1,
      // a textarea starts its text at the top of the content box, an input centres one line
      x: r2(cb.x0), y: r2(area ? cb.y0 : cb.y0 + (cb.y1 - cb.y0 - LH) / 2), w: r2(cb.x1 - cb.x0), h: r2(LH), anchor: r2(cb.x0),
      rect: { x: r2(cb.x0), y: r2(area ? cb.y0 : cb.y0 + (cb.y1 - cb.y0 - LH) / 2), w: r2(cb.x1 - cb.x0), h: r2(LH) },
      css: { position: 'static', display: 'inline' }, name: val ? '输入内容' : '占位文字',
    };
    REFS.set(phNode.id, { el, k: 'ph' });
    return phNode;
  }

  function pseudoLayer(el, which, ownerNode) {
    const ps = getComputedStyle(el, which);
    if (!ps.content || ps.content === 'none' || ps.content === 'normal' || ps.display === 'none') return null;
    if (+ps.opacity <= 0.001 || ps.visibility !== 'visible') return null;
    if (ps.position !== 'absolute' && ps.position !== 'fixed') return inflowPseudo(el, which, ownerNode, ps);
    // containing block
    let cb = ps.position === 'fixed' ? null : el;
    if (cb) { while (cb && cb !== document.documentElement && getComputedStyle(cb).position === 'static' && getComputedStyle(cb).transform === 'none') cb = cb.parentElement; }
    let ox, oy, ow, oh;
    if (!cb || cb === document.documentElement) { ox = SX; oy = SY; ow = innerWidth; oh = innerHeight; if (!cb) { ox = 0; oy = 0; } }
    else {
      const r = cb.getBoundingClientRect(); const ccs = getComputedStyle(cb);
      ox = r.left + SX + px(ccs.borderLeftWidth); oy = r.top + SY + px(ccs.borderTopWidth);
      ow = r.width - px(ccs.borderLeftWidth) - px(ccs.borderRightWidth); oh = r.height - px(ccs.borderTopWidth) - px(ccs.borderBottomWidth);
    }
    const bs = ps.boxSizing;
    let w = px(ps.width), h = px(ps.height);
    if (bs !== 'border-box') {
      w += px(ps.paddingLeft) + px(ps.paddingRight) + px(ps.borderLeftWidth) + px(ps.borderRightWidth);
      h += px(ps.paddingTop) + px(ps.paddingBottom) + px(ps.borderTopWidth) + px(ps.borderBottomWidth);
    }
    let x = ps.left !== 'auto' ? ox + px(ps.left) + px(ps.marginLeft) : (ps.right !== 'auto' ? ox + ow - px(ps.right) - w - px(ps.marginRight) : ox);
    let y = ps.top !== 'auto' ? oy + px(ps.top) + px(ps.marginTop) : (ps.bottom !== 'auto' ? oy + oh - px(ps.bottom) - h - px(ps.marginBottom) : oy);
    const m = parseMatrix(ps.transform);
    if (m) {
      const to = ps.transformOrigin.split(' ').map(px);
      const ocx = x + (to[0] || 0), ocy = y + (to[1] || 0);
      const pts = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([X, Y]) => {
        const dx = X - ocx, dy = Y - ocy;
        return [ocx + m.a * dx + m.c * dy + m.e, ocy + m.b * dx + m.d * dy + m.f];
      });
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      x = Math.min(...xs); y = Math.min(...ys); w = Math.max(...xs) - x; h = Math.max(...ys) - y;
    }
    if (w <= 0.05 || h <= 0.05) return null;
    const node = { kind: 'frame', id: ++idc, name: (ownerNode.name || 'el') + which, x: r2(x), y: r2(y), w: r2(w), h: r2(h), children: [], pseudo: which };
    REFS.set(node.id, { el, k: 'pseudo', which });
    node.opacity = +ps.opacity;
    const msvg = maskSvg(ps, w, h);
    if (msvg) { node.kind = 'svg'; node.svg = msvg; node.css = { position: 'absolute', zIndex: ps.zIndex, display: 'block' }; return node; }
    visuals(node, ps, w, h, null);
    node.css = { position: 'absolute', zIndex: ps.zIndex, display: 'block' };
    if (!node.fills.length && !node.stroke && !node.effects.length) return null;
    if (ps.content && ps.content !== '""' && /^".+"$/.test(ps.content)) warnings.push('pseudo text content ignored: ' + ps.content);
    return node;
  }

  function visuals(node, cs, w, h, el) {
    node.fills = [];
    const bgc = parseColor(cs.backgroundColor);
    if (bgc) node.fills.push({ type: 'SOLID', color: bgc });
    if (cs.backgroundImage && cs.backgroundImage !== 'none') {
      const layers = splitTop(cs.backgroundImage);
      const reps = splitTop(cs.backgroundRepeat || 'repeat');
      const bsz = splitTop(cs.backgroundSize || 'auto');
      const tm = layers.length === 1 && /^repeat( repeat)?$/.test(reps[0]) && (bsz[0] || '').match(/^([\d.]+)px ([\d.]+)px$/);
      if (el && tm && +tm[1] <= 512 && +tm[2] <= 512 && (w > +tm[1] * 2 || h > +tm[2] * 2)) {
        // small repeating pattern (e.g. dot grid): capture one tile, Figma tiles it
        node.tileBg = { image: layers[0], tw: +tm[1], th: +tm[2], pos: cs.backgroundPosition };
        if (!/^0px 0px$/.test(cs.backgroundPosition)) warnings.push('tile offset ignored on ' + node.name + ': ' + cs.backgroundPosition);
        layers.length = 0;
      }
      const allLinear = layers.length && layers.every(l => /^linear-gradient\(/.test(l));
      const sizes = splitTop(cs.backgroundSize || 'auto');
      const simple = sizes.every(s => s === 'auto' || s === 'auto auto' || s === '100% 100%' || s === 'cover');
      if (!layers.length) { /* handled as tile */ }
      else if (allLinear && simple) {
        for (const l of layers.slice().reverse()) { const g = parseLinear(l, w, h); if (g) node.fills.push(g); }
      } else if (el) {
        node.rasterBg = true;
      }
    }
    node.stroke = strokeOf(cs);
    node.radius = radiusOf(cs, w, h);
    node.effects = parseShadows(cs.boxShadow, false);
    const bb = parseFilterBlur(cs.backdropFilter);
    if (bb) node.effects.push({ type: 'BACKGROUND_BLUR', blur: bb });
    const lb = parseFilterBlur(cs.filter);
    if (lb) node.effects.push({ type: 'LAYER_BLUR', blur: lb });
    if (cs.filter && cs.filter !== 'none' && !/^blur\([^)]*\)$/.test(cs.filter)) warnings.push('filter ignored: ' + cs.filter + ' on ' + node.name);
    node.clip = (cs.overflowX !== 'visible' || cs.overflowY !== 'visible');
    if (cs.mixBlendMode && cs.mixBlendMode !== 'normal') node.blend = cs.mixBlendMode;
  }

  function addJob(node, el, mode, extra) {
    const id = 'img' + node.id;
    (window.__fxEls = window.__fxEls || new Map()).set(String(node.id), el);
    if (node.rot) el.setAttribute('data-fx-rot', '1');
    jobs.push(Object.assign({ id, node: node.id, mode, rot: !!node.rot, rect: { x: node.x, y: node.y, w: node.w, h: node.h } }, extra || {}));
    return id;
  }

  const pending = [];

  function patternLayer(layer, cs, parentNode) {
    const host = layer.parentElement;
    const section = document.querySelector('#view-discover #games');
    if (!section) return null;
    const sr = absRect(section.getBoundingClientRect());
    const tile = +layer.dataset.tilePx || 729.6;
    const phaseX = +layer.dataset.phaseX || 0, phaseY = +layer.dataset.phaseY || 0;
    const items = new Map();
    for (const img of layer.querySelectorAll('img.ab-pattern-motif')) {
      const [col, row] = (img.dataset.tile || '0,0').split(',').map(Number);
      const left = parseFloat(img.style.left), top = parseFloat(img.style.top);
      const ox = left - col * tile + phaseX, oy = top - row * tile + phaseY;
      const key = img.dataset.itemId + '@' + Math.round(ox) + ',' + Math.round(oy);
      if (!items.has(key)) items.set(key, { item: img.dataset.itemId, src: img.currentSrc || img.src, x: r2(ox), y: r2(oy), w: r2(parseFloat(img.style.width)), h: r2(parseFloat(img.style.height)), img });
    }
    const node = { kind: 'pattern', id: ++idc, name: '背景纹样', x: 0, y: sr.y, w: PAGE_W, h: sr.h, tile, phaseX: r2(phaseX), phaseY: r2(phaseY), opacity: +cs.opacity, motifs: [], css: { position: 'fixed', zIndex: '-1' } };
    for (const it of items.values()) {
      const m = { item: it.item, x: it.x, y: it.y, w: it.w, h: it.h, svg: null };
      pending.push(svgFromImg(it.img, it.w, it.h).then(s => { m.svg = s; }));
      node.motifs.push(m);
    }
    return node;
  }

  // ---------- main walker ----------
  function walkChildren(el, node, ctx) {
    const kids = el.shadowRoot ? [...el.shadowRoot.childNodes] : [...el.childNodes];
    const before = pseudoLayer(el, '::before', node); if (before) node.children.push(before);
    if (!el.shadowRoot && el !== document.body) {
      const ecs = getComputedStyle(el);
      if (ecs.display !== 'inline' && inlineCheck(el).hasEl && inlineCheck(el).ok) {
        const rt = richTextLayer(el, ecs);
        if (rt) {
          node.children.push(rt);
          const after = pseudoLayer(el, '::after', node); if (after) node.children.push(after);
          return;
        }
      }
    }
    for (const ch of kids) {
      if (ch.nodeType === 3) {
        const cs = getComputedStyle(el);
        const t = textNodeLayer(ch, el, cs); if (t) node.children.push(t);
      } else if (ch.nodeType === 1) {
        if (ch.tagName.toLowerCase() === 'slot') {
          for (const a of ch.assignedNodes({ flatten: true })) {
            if (a.nodeType === 1) walk(a, node, ctx);
            else if (a.nodeType === 3) { const t = textNodeLayer(a, el, getComputedStyle(el)); if (t) node.children.push(t); }
          }
        } else walk(ch, node, ctx);
      }
    }
    const after = pseudoLayer(el, '::after', node); if (after) node.children.push(after);
  }

  function walk(el, parent, ctx) {
    const tag = el.tagName.toLowerCase();
    if (SKIP.has(tag)) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return;
    if (cs.display === 'contents') { walkChildren(el, parent, ctx); return; }
    if (el.checkVisibility && !el.checkVisibility()) return;
    const op = +cs.opacity;
    if (op <= 0.001) return;
    if (cs.visibility !== 'visible' && (tag === 'svg' || tag === 'img' || tag === 'video' || tag === 'canvas' || tag === 'iframe')) return;
    if (el.classList && el.classList.contains('ab-fixed-patterns')) {
      const p = patternLayer(el, cs, parent); if (p) parent.children.push(p); return;
    }
    let rect = el.getBoundingClientRect();
    // rotation / flip
    let m = parseMatrix(cs.transform), rot = null, restoreT = null;
    if (m) {
      const sx = Math.hypot(m.a, m.b), sy = Math.hypot(m.c, m.d);
      const ortho = Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02 && Math.abs(m.a * m.c + m.b * m.d) < 0.02;
      const isRot = Math.abs(m.b) > 0.002 || Math.abs(m.c) > 0.002 || m.a < 0 || m.d < 0;
      if (ortho && isRot) {
        const cxp = rect.left + rect.width / 2 + SX, cyp = rect.top + rect.height / 2 + SY;
        const prev = [el.style.getPropertyValue('transform'), el.style.getPropertyPriority('transform')];
        el.style.setProperty('transform', 'none', 'important');
        rect = el.getBoundingClientRect();
        rot = { a: r4(m.a), b: r4(m.b), c: r4(m.c), d: r4(m.d), cx: r2(cxp), cy: r2(cyp) };
        restoreT = () => { if (prev[0]) el.style.setProperty('transform', prev[0], prev[1]); else el.style.removeProperty('transform'); };
      } else if (!ortho || isRot) {
        if (Math.abs(sx - 1) > 0.02 || Math.abs(sy - 1) > 0.02) warnings.push('scaled element kept as bbox: ' + nameOf(el) + ' ' + cs.transform);
      }
    }
    const R = absRect(rect);
    const node = { kind: 'frame', id: ++idc, name: nameOf(el), tag, x: R.x, y: R.y, w: R.w, h: R.h, children: [] };
    if (rot) node.rot = rot;
    if (op < 1) node.opacity = r4(op);
    node.css = cssInfo(el, cs);
    if (cs.visibility === 'visible') visuals(node, cs, R.w, R.h, el);
    else { node.fills = []; node.effects = []; node.radius = [0, 0, 0, 0]; node.clip = (cs.overflowX !== 'visible' || cs.overflowY !== 'visible'); }
    const iconName = el.getAttribute && (el.getAttribute('data-icon') || el.getAttribute('data-a2d-icon') || el.getAttribute('data-lucide'));
    if (iconName) node.icon = iconName;
    // W2F markers (docs/W2F组件开发规范.md §6)
    if (el.hasAttribute('data-w2f')) node.w2f = { c: el.getAttribute('data-w2f'), v: el.getAttribute('data-w2f-v') || '' };
    for (const [a, k] of [['data-w2f-slot', 'w2fSlot'], ['data-w2f-icon', 'w2fIcon'], ['data-w2f-specimen', 'w2fSpec']]) { const v = el.getAttribute(a); if (v) node[k] = v; }
    REFS.set(node.id, { el, k: 'el' });

    const finish = () => { if (restoreT) restoreT(); parent.children.push(node); };

    if (R.w < 0.05 && R.h < 0.05 && !node.clip) {
      // zero box: still walk children (abs-positioned content)
    }
    if (cs.visibility === 'visible') {
      if (tag === 'img') {
        const src = el.currentSrc || el.src || '';
        if (!src || !el.complete || !el.naturalWidth) { if (!src) { finish(); return; } }
        if (/\.svg(\?|#|$)/i.test(src) || src.startsWith('data:image/svg')) {
          node.kind = 'svg'; node.name = node.name === 'img' ? (el.alt ? 'img · ' + el.alt : 'svg') : node.name;
          pending.push(svgFromImg(el, R.w, R.h).then(s => { if (s) node.svg = s; else { node.kind = 'image'; node.image = addJob(node, el, 'iso'); } }));
        } else {
          node.kind = 'image'; node.image = addJob(node, el, 'iso');
          if (el.alt) node.name = 'img · ' + el.alt;
        }
        node.fills = []; node.stroke = null; // painted into raster
        finish(); return;
      }
      if (tag === 'video') {
        node.kind = 'image'; node.name = 'video' + (el.id ? ' #' + el.id : '');
        if (el.poster) node.image = addJob(node, el, 'poster', { src: el.poster, fit: cs.objectFit, pos: cs.objectPosition });
        else node.image = addJob(node, el, 'iso');
        finish(); return;
      }
      if (tag === 'canvas' || tag === 'iframe' || tag === 'object' || tag === 'embed') {
        node.kind = 'image'; node.image = addJob(node, el, 'iso', { trim: true }); finish(); return;
      }
      if (tag === 'svg') {
        node.name = node.icon ? 'icon/' + node.icon : (el.getAttribute('data-a2d-icon') ? 'icon/' + el.getAttribute('data-a2d-icon') : (el.parentElement && el.parentElement.getAttribute('data-icon') ? 'icon/' + el.parentElement.getAttribute('data-icon') : (el.getAttribute('class') ? 'svg.' + el.getAttribute('class').split(' ')[0] : 'svg')));
        if (svgIsComplex(el)) { node.kind = 'image'; node.image = addJob(node, el, 'iso', { trim: true }); }
        else { node.kind = 'svg'; node.svg = serializeSvg(el, R.w, R.h); }
        node.fills = []; node.stroke = null; node.effects = node.effects || [];
        finish(); return;
      }
      const emask = maskSvg(cs, R.w, R.h);
      if (emask && !el.children.length && !/\S/.test(el.textContent || '')) {
        node.kind = 'svg'; node.svg = emask; node.fills = []; node.stroke = null; node.effects = [];
        finish(); return;
      } else if (emask === null || (emask && (el.children.length || /\S/.test(el.textContent || '')))) {
        node.kind = 'image'; node.image = addJob(node, el, 'iso'); node.fills = []; node.stroke = null;
        warnings.push('masked element rasterised: ' + node.name);
        finish(); return;
      }
      if (node.rasterBg) { node.bgImage = addJob(node, el, 'bg'); }
      if (node.tileBg) {
        const id = 'img' + node.id + 't';
        jobs.push({ id, node: node.id, mode: 'tile', rot: false, image: node.tileBg.image, tw: node.tileBg.tw, th: node.tileBg.th, rect: { x: 0, y: 0, w: node.tileBg.tw, h: node.tileBg.th } });
        node.tileImage = id;
      }
      if (tag === 'input' || tag === 'textarea') {
        const t = placeholderLayer(el, cs); if (t) node.children.push(t);
        finish(); return;
      }
    }
    // hug test for auto-layout candidates
    const isFlex = /flex/.test(cs.display);
    const elemKids = el.shadowRoot ? 0 : el.children.length;
    const onlyText = (!elemKids && [...el.childNodes].some(n => n.nodeType === 3 && /\S/.test(n.data))) || (elemKids > 0 && !el.shadowRoot && cs.display !== 'inline' && inlineCheck(el).ok && inlineCheck(el).hasEl);
    if ((isFlex && elemKids <= 24) || onlyText) Object.assign(node.css, hugTest(el));
    walkChildren(el, node, ctx);
    finish();
  }

  // W2F: current colours of every node, by node id (called once per theme after extraction)
  window.__w2fColors = () => {
    const out = {};
    const pick = cs => {
      let bd = null, bw = 0;
      for (const s of ['Top', 'Right', 'Bottom', 'Left']) {
        const w = parseFloat(cs['border' + s + 'Width']) || 0;
        if (w > bw && cs['border' + s + 'Style'] !== 'none' && cs['border' + s + 'Style'] !== 'hidden') { bw = w; bd = cs['border' + s + 'Color']; }
      }
      return { bg: cs.backgroundColor, bd, fg: cs.color, sh: cs.boxShadow };
    };
    for (const [id, r] of REFS) {
      if (!r.el.isConnected) continue;
      if (r.k === 'el') out[id] = pick(getComputedStyle(r.el));
      else if (r.k === 'pseudo') out[id] = pick(getComputedStyle(r.el, r.which));
      else if (r.k === 'text') { const cs = getComputedStyle(r.el); const f = cs.webkitTextFillColor; out[id] = { fg: f && f !== 'rgba(0, 0, 0, 0)' ? f : cs.color }; }
      else if (r.k === 'ph') out[id] = { fg: (r.el.value ? getComputedStyle(r.el) : getComputedStyle(r.el, '::placeholder')).color };
    }
    return out;
  };

  // root
  const htmlCS = getComputedStyle(DOC), bodyCS = getComputedStyle(document.body);
  const rootBg = parseColor(htmlCS.backgroundColor) || parseColor(bodyCS.backgroundColor) || { r: 1, g: 1, b: 1, a: 1 };
  const root = { kind: 'frame', id: 0, name: 'body', x: 0, y: 0, w: PAGE_W, h: PAGE_H, children: [], fills: [{ type: 'SOLID', color: rootBg }], css: cssInfo(document.body, bodyCS), clip: true, radius: [0, 0, 0, 0], effects: [] };
  walkChildren(document.body, root, {});
  await Promise.all(pending);
  return { page: { w: PAGE_W, h: PAGE_H, bg: rootBg, title: document.title, url: location.href }, tree: root, jobs, warnings: [...new Set(warnings)] };
})()
