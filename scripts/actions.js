// Async function body. request is injected as JSON by run.py.
const q = request, page = figma.currentPage;
async function lookup(id, writable) {
  const n = await figma.getNodeByIdAsync(id);
  if (!n || n.id !== id || n.type === "PAGE" || n.type === "DOCUMENT") throw Error("Invalid node " + id);
  let p = n;
  while (p && p.id !== page.id) {
    if (writable && p.locked) throw Error("Locked " + p.id);
    p = p.parent;
  }
  if (!p) throw Error("Outside current page " + id);
  return n;
}
function describe(n) {
  const fill = Array.isArray(n.fills) ? n.fills[0] : null;
  return {nid:n.id, kind:n.type, name:n.name, x:n.x, y:n.y, w:n.width, h:n.height,
    visible:n.visible, locked:n.locked, children:n.children && n.children.length,
    text:n.characters, font:typeof n.fontName === "object" ? n.fontName : undefined,
    size:typeof n.fontSize === "number" ? n.fontSize : undefined,
    radius:typeof n.cornerRadius === "number" ? n.cornerRadius : undefined,
    layout:n.layoutMode, fill:fill && {kind:fill.type, rgb:fill.color, hash:fill.imageHash}};
}
function dimension(v) {
  if (!Number.isFinite(v) || v <= 0) throw Error("Expected positive size");
  return v;
}
if (q.action === "inspect") {
  const parent = q.id ? await lookup(q.id) : page;
  const list = parent.children || [], offset = q.offset || 0;
  return {parent:describe(parent), count:list.length, nodes:list.slice(offset,offset+100).map(describe)};
}
if (q.action === "preview") {
  const n = await lookup(q.id);
  return figma.base64Encode(await n.exportAsync({format:"PNG",constraint:{type:"SCALE",value:dimension(q.scale === undefined ? 0.5 : q.scale)}}));
}
if (q.action === "frame" || q.action === "clone") {
  if (!q.name || typeof q.name !== "string" || page.children.some(c=>c.name===q.name)) throw Error("Missing or duplicate name");
  const source = q.action === "clone" ? await lookup(q.id,true) : null;
  if (source && (source.type !== "FRAME" || source.parent.id !== page.id)) throw Error("Clone a top-level frame");
  if (!source) { dimension(q.width); dimension(q.height); }
  const x = page.children.reduce((right,c)=>Math.max(right,c.x+c.width+200),0);
  const f = source ? source.clone() : figma.createFrame();
  page.appendChild(f);
  f.name=q.name; f.x=x; f.y=source ? source.y : 0;
  if (!source) f.resize(q.width,q.height);
  return describe(f);
}
if (q.action !== "edit" || !Array.isArray(q.changes) || !q.changes.length || q.changes.length>100) throw Error("Expected 1-100 edits");
const pending = [];
for (const c of q.changes) {
  const n = await lookup(c.id,true);
  if (n.name !== c.beforeName || pending.some(item=>item.n.id===n.id)) throw Error("Name changed or duplicate ID " + c.id);
  const patch = c.set;
  if (!patch || !Object.keys(patch).length) throw Error("Empty patch");
  for (const key of Object.keys(patch)) {
    const v = patch[key];
    if (key==="name" && typeof v==="string") continue;
    if (key==="visible" && typeof v==="boolean") continue;
    if ((key==="x" || key==="y") && Number.isFinite(v)) continue;
    if (key==="cornerRadius" && key in n && Number.isFinite(v) && v>=0) continue;
    if (key==="characters" && n.type==="TEXT" && typeof v==="string" && n.characters===c.beforeText) {
      const fonts=n.characters.length ? n.getRangeAllFontNames(0,n.characters.length) : [n.fontName];
      for (const font of fonts) await figma.loadFontAsync(font);
      continue;
    }
    if (key==="fill" && "fills" in n && typeof v==="string" && /^#[0-9a-f]{6}$/i.test(v)) continue;
    if (key==="imageHash" && "fills" in n && typeof v==="string" && figma.getImageByHash(v)) continue;
    throw Error("Invalid property or stale value " + key + " on " + c.id);
  }
  if (patch.fill && patch.imageHash) throw Error("Choose one fill");
  pending.push({n,patch});
}
if (q.apply !== true) return {applied:false, targets:pending.map(item=>describe(item.n))};
for (const {n,patch} of pending) {
  for (const [key,v] of Object.entries(patch)) {
    if (key==="imageHash") n.fills=[{type:"IMAGE",imageHash:v,scaleMode:"FILL"}];
    else if (key==="fill") {
      const [r,g,b]=v.slice(1).match(/../g).map(x=>parseInt(x,16)/255);
      n.fills=[{type:"SOLID",color:{r,g,b}}];
    } else n[key]=v;
  }
}
return {applied:true, nodes:pending.map(item=>describe(item.n))};
