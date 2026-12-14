// 资产中心 · 1920 · 浅色 — assembled only from layers that already exist in the file
// (资源库 page as the base, profile card / stat items from 作者主页, history cells from the AI pages).
const page = figma.currentPage;
const log = [];
const byName = n => page.children.find(c => c.name === n);
const RES = byName('资源库 · 1920 · 浅色');
const HOME = byName('首页 · 1920 · 浅色');
const AUTHOR = byName('作者主页 · 1920 · 浅色');
const GEN = byName('AI生图 · 1920 · 浅色');
const ROLE = byName('AI角色模型 · 1920 · 浅色');
const SCENE = byName('AI 3D场景 · 1920 · 浅色');
if (!RES || !HOME || !AUTHOR || !GEN || !ROLE || !SCENE) throw new Error('missing source frames');

const old = byName('资产中心 · 1920 · 浅色');
if (old) throw new Error('已有同名资产中心，已停止以保留原画板');

async function setText(t, s) {
  const fonts = t.characters.length ? t.getRangeAllFontNames(0, t.characters.length) : [t.fontName];
  for (const f of fonts) await figma.loadFontAsync(f);
  t.characters = s;
}
const texts = n => n.findAll(x => x.type === 'TEXT');
const firstText = (n, s) => n.findOne(x => x.type === 'TEXT' && (s === undefined || x.characters === s));
const railCells = f => f.findOne(n => n.name === '#a2dGalGrid' || n.name === '#a2dSceneGrid').children;
const imgHash = cell => { const r = cell.findOne(n => n.name === 'im' || n.name === 'img'); return r ? r.fills[0].imageHash : null; };

// ---------- base: duplicate 资源库 ----------
const F = RES.clone();
page.appendChild(F);
F.name = '资产中心 · 1920 · 浅色';
F.x = RES.x + RES.width + 400; F.y = RES.y;
const find = name => F.findOne(n => n.name === name);
const libPage = find('section.craft-library-page');

// collect sources from the ORIGINAL frames before editing the copy
const resCards = {};
for (const c of RES.findAll(n => n.name === 'article.craft-library-card')) resCards[texts(c)[0].characters] = c;
const gen = railCells(GEN), role = railCells(ROLE), scene = railCells(SCENE);

// ---------- top navigation: mark 「AI 生成资产」 as current ----------
const nav = find('nav.desktop-nav');
const homeIndicator = HOME.findOne(n => n.name === 'nav.desktop-nav::before');
const aiItem = nav.children.find(c => texts(c).some(t => t.characters === 'AI 生成资产'));
if (homeIndicator && aiItem) {
  const ind = homeIndicator.clone();
  nav.appendChild(ind);
  ind.layoutPositioning = 'ABSOLUTE';
  ind.resize(aiItem.width, ind.height);
  ind.x = aiItem.x; ind.y = homeIndicator.y;
  log.push('nav indicator');
}

// ---------- heading ----------
const heading = find('header.craft-library-page-heading');
await setText(firstText(heading, '资源库'), '资产中心');
await setText(firstText(heading, '浏览社区资源、管理本地参考与收藏。'), '汇总你用 AI 生成的全部资产，可按类型和项目筛选，收藏或直接导入项目。');

// ---------- overview card (white card of the creator profile, emptied) ----------
const hero = AUTHOR.findOne(n => n.name === 'header.craft-profile-hero');
const card = hero.clone();
libPage.appendChild(card);
for (const c of [...card.children]) c.remove();
card.name = '资产概览';
const PAD = 28, CARD_W = heading.width;
const statSrc = AUTHOR.findOne(n => n.name === 'craft-profile-statbar');
const statSpan = statSrc.children.find(c => c.type === 'FRAME' && c.name === 'span');
const titleSrc = statSpan.findOne(n => n.type === 'TEXT');           // 16 Bold
// title
const title = titleSrc.clone(); card.appendChild(title);
await setText(title, '资产概览'); title.name = '资产概览';
title.x = PAD; title.y = 24;
// stat row: auto layout container holding copies of the profile stat items
const statbar = statSrc.clone(); card.appendChild(statbar);
for (const c of [...statbar.children]) c.remove();
statbar.name = 'asset-statbar';
statbar.fills = [];
statbar.layoutMode = 'HORIZONTAL'; statbar.itemSpacing = 32; statbar.counterAxisAlignItems = 'CENTER';
statbar.primaryAxisSizingMode = 'AUTO'; statbar.counterAxisSizingMode = 'AUTO';
for (const [num, label] of [['128', '全部资产'], ['23', '本周新生成'], ['41', '已用于项目'], ['16', '已收藏'], ['2.4 GB', '已用空间']]) {
  const s = statSpan.clone(); statbar.appendChild(s);
  const [a, b] = texts(s);
  await setText(a, num); await setText(b, label);
  s.name = label;
}
statbar.x = PAD; statbar.y = 62;
// 「最近生成」 label + link
const subSrc = texts(resCards['玩偶鼠少年'])[0];                       // 13 Bold card title
const sub = subSrc.clone(); card.appendChild(sub);
await setText(sub, '最近生成'); sub.name = '最近生成';
sub.textAutoResize = 'WIDTH_AND_HEIGHT';
sub.x = PAD; sub.y = 116;
const linkSrc = GEN.findOne(n => n.name.startsWith('button.#a2dStyleBtn'));
const link = linkSrc.clone(); card.appendChild(link);
await setText(texts(link)[0], '查看全部');
link.name = 'button · 查看全部';
// recent strip: copies of the rail history cells, normal (unselected) state
const strip = statbar.clone(); card.appendChild(strip);
for (const c of [...strip.children]) c.remove();
strip.name = '最近生成列表'; strip.itemSpacing = 12;
const plainLike = (cell, ref) => {
  // drop the selected outline by copying the unselected look of a sibling cell
  for (const k of ['strokes', 'strokeWeight', 'effects', 'fills']) { try { cell[k] = ref[k]; } catch (e) {} }
  const a = cell.findOne(n => n.name.endsWith('::after')), b = ref.findOne(n => n.name.endsWith('::after'));
  if (a && b) { try { a.strokes = b.strokes; a.effects = b.effects; a.fills = b.fills; } catch (e) {} }
};
const recent = [
  [gen[1], gen[0], '好大大鸭牌'], [role[2], role[0], '玩偶鼠少年'], [scene[14], scene[15], '森林湖畔场景 V1'],
  [role[2], role[2], '鹿角小德鲁伊'], [gen[1], gen[3], '星辉宝石'], [scene[13], scene[14], '古风小镇 V1'],
  [role[4], role[4], '白色小机器人'], [gen[1], gen[2], '小动物私房菜'],
];
for (const [tpl, src, nm] of recent) {
  const c = tpl.clone(); strip.appendChild(c);
  const im = c.findOne(n => n.name === 'im');
  im.fills = [{ type: 'IMAGE', imageHash: imgHash(src), scaleMode: 'FILL' }];
  plainLike(c, tpl.parent.children[3]);
  if (nm === '森林湖畔场景 V1') { const lab = c.findOne(n => n.name === 'ci-lab'); if (lab) lab.remove(); }
  c.name = 'recent · ' + nm;
}
strip.x = PAD; strip.y = 146;
link.x = CARD_W - PAD - link.width; link.y = sub.y + (sub.height - link.height) / 2;
card.resize(CARD_W, 146 + 120 + PAD);
card.x = heading.x; card.y = heading.y + heading.height + 24;
log.push('overview card h=' + card.height);

// ---------- toolbar ----------
const content = find('craft-library-content');
const DY = card.y + card.height + 24 - content.y;
content.y += DY;
const tabs = find('nav.craft-feed-nav');
const tabBtns = tabs.children.filter(c => !c.name.endsWith('::before'));
const tabNames = ['全部资产', '已收藏', '已用于项目'];
for (let i = 0; i < tabBtns.length; i++) { await setText(texts(tabBtns[i])[0], tabNames[i]); tabBtns[i].name = (i ? 'button · ' : 'button.active · ') + tabNames[i]; }
const tabInd = tabs.children.find(c => c.name.endsWith('::before'));
if (tabInd) { tabInd.resize(tabBtns[0].width, tabInd.height); tabInd.x = tabBtns[0].x; }
const search = find('label.search-box');
for (const t of texts(search)) if (t.characters.startsWith('搜索')) await setText(t, '搜索资产名称或描述词');
for (const t of texts(find('craft-resource-toolbar-actions'))) {
  if (t.characters === 'AI 生成新资源') await setText(t, 'AI 生成新资产');
  if (t.characters === '上传资源') await setText(t, '上传资产');
}
// type filter: the AI asset types
const chips = find('filter-tabs');
const chipBtns = chips.children.filter(c => !c.name.endsWith('::before'));
const TYPES = ['全部', '图片', '2D动效', '静态模型', '角色模型', '角色动画', '3D场景', '粒子特效', '音频', '视频'];
for (let i = 0; i < chipBtns.length; i++) {
  if (i < TYPES.length) { await setText(texts(chipBtns[i])[0], TYPES[i]); chipBtns[i].name = (i ? 'button · ' : 'button.active · ') + TYPES[i]; }
  else chipBtns[i].remove();
}
// side list: by project
const kinds = find('nav.resource-kinds');
const kindBtns = kinds.children.filter(c => !c.name.endsWith('::before'));
const PROJECTS = ['全部项目', '云朵蹦蹦岛', '云端猫旅馆', '街角快递员', '未加入项目'];
for (let i = 0; i < kindBtns.length; i++) {
  if (i < PROJECTS.length) { await setText(texts(kindBtns[i])[0], PROJECTS[i]); kindBtns[i].name = (i ? 'button · ' : 'button.active · ') + PROJECTS[i]; }
  else kindBtns[i].remove();
}
kinds.name = 'nav.asset-projects';

// ---------- asset grid ----------
const grid = find('craft-library-grid');
for (const c of [...grid.children]) c.remove();
const imgTpl = resCards['玩偶鼠少年'], audioTpl = resCards['金币拾取'];
const R = k => imgHash(resCards[k]);
const heroVideo = HOME.findOne(n => n.type === 'RECTANGLE' && n.name.startsWith('video'));
const heroHash = heroVideo ? heroVideo.fills[0].imageHash : R('冒险游戏画面');
const A = null;
const items = [
  ['好大大鸭牌 · 封面', '图片', imgHash(gen[0])], ['玩偶鼠少年', '角色模型', imgHash(role[0])], ['森林湖畔场景 V1', '3D场景', imgHash(scene[15])],
  ['鹿角小德鲁伊', '角色模型', imgHash(role[2])], ['玩偶鼠 · 舒展待机', '角色动画', R('玩偶鼠 · 舒展待机')], ['星辉宝石', '静态模型', R('星光宝石')], ['治愈光环', '粒子特效', R('治愈光环')],
  ['小动物私房菜 · 封面', '图片', imgHash(gen[2])], ['白色小机器人', '角色模型', imgHash(role[4])], ['角色 · 奔跑', '2D动效', R('角色 · 奔跑')], ['晴日海湾 · 背景', '图片', imgHash(gen[4])],
  ['金币拾取', '音频', A], ['古风小镇 V1', '3D场景', imgHash(scene[14])], ['剑光', '粒子特效', R('剑光')],
  ['星月法师 · 立绘', '图片', imgHash(gen[1])], ['中式庭院 V1', '3D场景', imgHash(scene[13])], ['角色 · 跳跃', '2D动效', R('角色 · 跳跃')], ['生命药剂', '静态模型', R('生命药剂')],
  ['野外探险 · 片头视频', '视频', heroHash], ['晨光剑士', '角色模型', imgHash(role[8])], ['关卡完成', '音频', A],
  ['消了个喵喵 · 宣传图标', '图片', imgHash(gen[6])], ['森之守望', '角色模型', imgHash(role[10])], ['聚能光球', '粒子特效', R('聚能光球')], ['霓虹街角 · 背景', '图片', imgHash(gen[8])],
  ['角色 · 近战攻击', '2D动效', R('角色 · 近战攻击')], ['金币奖励', '静态模型', R('金币奖励')], ['苍穹机甲', '角色模型', imgHash(role[12])],
  ['湖畔营地 V1', '3D场景', imgHash(scene[12])], ['小小守护者 · 封面', '图片', imgHash(gen[10])], ['烟尘', '粒子特效', R('烟尘')],
  ['角色跳跃', '音频', A], ['软糖小猫 · 头像', '图片', imgHash(gen[5])], ['秘境钥匙', '静态模型', R('冒险钥匙')], ['遗迹探险 · 宣传图标', '图片', imgHash(gen[12])],
];
const COLS = 7, STEP_X = 172.86, STEP_Y = 239;
for (let i = 0; i < items.length; i++) {
  const [nm, type, hash] = items[i];
  const c = (hash ? imgTpl : audioTpl).clone();
  grid.appendChild(c);
  c.x = 2 + (i % COLS) * STEP_X; c.y = 2 + Math.floor(i / COLS) * STEP_Y;
  const [t1, t2] = texts(c);
  await setText(t1, nm); await setText(t2, type);
  if (hash) { const r = c.findOne(n => n.name === 'img'); r.fills = [{ type: 'IMAGE', imageHash: hash, scaleMode: 'FILL' }]; }
  c.name = 'article.craft-library-card · ' + nm;
}
const rows = Math.ceil(items.length / COLS);
const gridH = 2 + (rows - 1) * STEP_Y + 227 + 2;
const layout = find('craft-resource-layout');
const shrink = layout.height - gridH;
grid.resize(grid.width, gridH);
kinds.resize(kinds.width, gridH);
layout.resize(layout.width, gridH);
content.resize(content.width, content.height - shrink);
log.push('grid rows ' + rows + ' shrink ' + shrink);

// ---------- footer ----------
const footer = find('footer.craft-library-footer');
for (const t of texts(footer)) {
  if (t.characters.startsWith('共')) await setText(t, '共 128 项资产');
  else if (t.characters.startsWith('已选')) await setText(t, '已选 0 项');
  else if (t.characters === '使用') await setText(t, '导入项目');
}
footer.y += DY - shrink;
// ---------- grow the page to fit ----------
const grow = DY - shrink;
libPage.resize(libPage.width, libPage.height + grow);
const view = find('section.#view-secondary'), main = find('main.#main'), shell = find('page-shell');
for (const n of [view, main, shell]) if (n) n.resize(n.width, n.height + grow);
F.resize(F.width, F.height + grow);
log.push('page h=' + F.height);
figma.currentPage.selection = [F];
figma.viewport.scrollAndZoomIntoView([F]);
await new Promise(r => setTimeout(r, 300));
return { frameId: F.id, x: F.x, h: F.height, log };
