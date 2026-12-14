const page = figma.currentPage;
const selected = page.selection;
const nodes = selected.length ? selected : page.children;
return {
  file: figma.root.name, page: page.name, pageId: page.id,
  scope: selected.length ? 'selection' : 'top-level',
  count: nodes.length,
  nodes: nodes.slice(0, 50).map(n => ({
    nid: n.id, kind: n.type, name: n.name,
    x: n.x, y: n.y, w: n.width, h: n.height,
    locked: n.locked, visible: n.visible
  }))
};
