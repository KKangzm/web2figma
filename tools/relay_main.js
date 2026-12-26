
// ---- web2figma：领取本机任务并在当前文件中执行 ----
figma.showUI(__html__, { width: 340, height: 250, title: 'web2figma' });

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
