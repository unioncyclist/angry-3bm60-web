// 愤怒的3BM60 网页复刻 —— 入口：模式状态机 / 输入 / DOM HUD / 60Hz 主循环 / 编辑器 / 持久化 / 音频挂钩。
// 纯静态 ESM，零第三方依赖；舞台固定 900×600 逻辑坐标，由 #stage-world 整体缩放适配视口。
// 物理、碰撞、装甲与弹种数据全部来自 src/engine.js 与 src/data/*.json，本文件只做表现与交互。

import * as engine from "./engine.js";
import {
  W, H, GROUND, ANCHOR, PX_PER_M, MAX_LEVELS, FRAG_ANGLE_DEG, APHE_DELAY_DEFAULT_M,
} from "./constants.js";
import {
  loadLevels as loadStoredLevels,
  saveLevels as persistLevelsToStorage,
  loadBgm as loadStoredBgm,
  saveBgm as persistBgmToStorage,
} from "./storage.js";
import { createAudio } from "./audio.js";
import { snapshotRenderState, buildInterpolatedGame } from "./interpolate.js";

/* ==========================================================================
   视觉模块（src/icons.js / src/renderer.js）：按契约动态载入；缺失或报错时使用内置占位兜底。
   ========================================================================== */
let renderSceneImpl = fallbackRenderScene;
let createShellIconImpl = fallbackShellIcon;
let rendererIsReal = false;

async function loadVisualModules() {
  try {
    const [iconsMod, rendererMod] = await Promise.all([import("./icons.js"), import("./renderer.js")]);
    if (iconsMod && typeof iconsMod.createShellIcon === "function") createShellIconImpl = iconsMod.createShellIcon;
    if (rendererMod && typeof rendererMod.renderScene === "function") {
      renderSceneImpl = rendererMod.renderScene;
      rendererIsReal = true;
    }
  } catch (err) {
    console.warn("[3BM60] 视觉模块尚未就绪，暂用内置占位渲染：", err && err.message ? err.message : err);
  }
  if (els.world) els.world.dataset.renderer = rendererIsReal ? "ready" : "fallback";
}

function fallbackShellIcon(def, size = 48) {
  const cv = document.createElement("canvas");
  cv.width = size * 2;
  cv.height = size * 2;
  cv.style.width = `${size}px`;
  cv.style.height = `${size}px`;
  const c = cv.getContext("2d");
  if (!c) return cv;
  c.scale(2, 2);
  const col = Array.isArray(def && def.color) ? def.color : [120, 130, 140];
  c.fillStyle = `rgb(${col.map((v) => Number(v) || 0).join(",")})`;
  c.beginPath();
  c.arc(size / 2, size / 2, size * 0.36, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = "#10263a";
  c.lineWidth = Math.max(1.5, size * 0.06);
  c.stroke();
  c.fillStyle = "#10263a";
  c.font = `700 ${Math.max(8, Math.round(size * 0.3))}px sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(String((def && def.name) || "?").slice(0, 2), size / 2, size / 2 + size * 0.02);
  return cv;
}

/** 仅当真实 renderer 缺失/抛错时使用的占位渲染，保证页面仍可玩、可测。 */
function fallbackRenderScene(c, view) {
  const { mode, game, level, armors, editor, mouse } = view;
  const sky = c.createLinearGradient(0, 0, 0, GROUND);
  sky.addColorStop(0, mode === "edit" ? "#e8e0cc" : "#5f9fc9");
  sky.addColorStop(1, mode === "edit" ? "#ded4bb" : "#f1d8ad");
  c.fillStyle = sky;
  c.fillRect(0, 0, W, H);
  if (mode === "edit") {
    c.fillStyle = "rgba(21,42,61,0.22)";
    for (let gx = 0; gx < W; gx += 60) for (let gy = 0; gy < GROUND; gy += 60) c.fillRect(gx - 1, gy - 1, 2, 2);
  } else {
    c.strokeStyle = "rgba(255,255,255,0.16)";
    c.lineWidth = 1;
    for (let gx = 0; gx < W; gx += 60) { c.beginPath(); c.moveTo(gx, 0); c.lineTo(gx, GROUND); c.stroke(); }
    for (let gy = 0; gy < GROUND; gy += 60) { c.beginPath(); c.moveTo(0, gy); c.lineTo(W, gy); c.stroke(); }
  }
  c.fillStyle = mode === "edit" ? "#c9b18a" : "#7b5a36";
  c.fillRect(0, GROUND, W, H - GROUND);
  c.fillStyle = "rgba(0,0,0,0.25)";
  c.fillRect(0, GROUND, W, 3);
  const drawBand = (p) => {
    const ar = p.ar || (armors && armors[p.arn]) || { color: [100, 110, 120] };
    const w = Math.max(3, (p.w !== undefined ? p.w : (p.t || 50) * 0.1));
    c.save();
    c.translate(p.cx, p.cy);
    c.rotate(((p.ang || 0) * Math.PI) / 180);
    c.fillStyle = `rgb(${(ar.color || [100, 110, 120]).join(",")})`;
    c.fillRect(-p.ln / 2, -w / 2, p.ln, w);
    c.strokeStyle = "rgba(10,20,30,0.55)";
    c.lineWidth = 1;
    c.strokeRect(-p.ln / 2, -w / 2, p.ln, w);
    c.restore();
  };
  const drawPig = (q) => {
    c.beginPath();
    c.arc(q.x, q.y === undefined || q.y === null ? GROUND - q.r : q.y, q.r, 0, Math.PI * 2);
    c.fillStyle = q.alive === false ? "rgba(120,120,120,0.35)" : "#d9b48d";
    c.fill();
    c.strokeStyle = "#22303c";
    c.lineWidth = 2;
    c.stroke();
  };
  if (mode === "play" && game) {
    c.strokeStyle = "#4a3018";
    c.lineWidth = 6;
    c.beginPath();
    c.moveTo(ANCHOR[0] - 12, GROUND);
    c.lineTo(ANCHOR[0], ANCHOR[1]);
    c.lineTo(ANCHOR[0] + 12, GROUND);
    c.stroke();
    for (const pl of game.plates) if (pl.alive || pl.ghost > 0) drawBand(pl);
    for (const p of game.pigs) drawPig(p);
    const b = game.shell;
    if (b && b.state !== "done") {
      if (b.state === "aim" || b.state === "ready") {
        c.strokeStyle = "rgba(20,20,20,0.7)";
        c.lineWidth = 3;
        c.beginPath();
        c.moveTo(ANCHOR[0], ANCHOR[1]);
        c.lineTo(b.x, b.y);
        c.stroke();
      }
      c.beginPath();
      c.arc(b.x, b.y, 9, 0, Math.PI * 2);
      c.fillStyle = "#22262b";
      c.fill();
      c.strokeStyle = "#ff9a4f";
      c.lineWidth = 2;
      c.stroke();
    }
    c.textAlign = "center";
    c.font = "bold 20px 'Microsoft YaHei', sans-serif";
    for (const f of game.floats || []) {
      c.fillStyle = `rgb(${(f[4] || [200, 40, 40]).join(",")})`;
      c.fillText(String(f[0]), f[1], f[2] - (60 - f[3]));
    }
  } else if (mode === "edit" && level) {
    for (const p of level.plates || []) drawBand(p);
    for (const q of level.pigs || []) drawPig(q);
    if (editor && editor.drag) {
      const [x0, y0, x1, y1] = editor.drag;
      c.strokeStyle = "#ff8a3d";
      c.lineWidth = Math.max(3, (editor.T || 10) * 0.1);
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(x1, y1);
      c.stroke();
    }
    if (editor && editor.eraPreview) drawBand(editor.eraPreview);
    if (mouse && mouse.x >= 0) {
      c.fillStyle = "rgba(238,107,37,0.9)";
      c.beginPath();
      c.arc(mouse.x, mouse.y, 3, 0, Math.PI * 2);
      c.fill();
    }
  } else {
    c.fillStyle = "rgba(8,24,38,0.35)";
    c.fillRect(0, 0, W, H);
    c.strokeStyle = "rgba(255,180,120,0.35)";
    c.lineWidth = 2;
    for (let i = 0; i < 4; i += 1) {
      c.beginPath();
      c.arc(650, 320, 60 + i * 34, 0, Math.PI * 2);
      c.stroke();
    }
  }
}

/* ==========================================================================
   DOM 引用与基础工具
   ========================================================================== */
const els = {};

function collectEls() {
  const ids = [
    "stage", "stage-world", "stage-viewport",
    "screen-menu", "screen-select", "screen-play", "screen-edit",
    "menu-start", "menu-editor", "menu-stat-shells", "menu-stat-levels",
    "select-grid", "select-meta", "select-pager", "select-prev", "select-next", "select-page-indicator",
    "play-hud", "hud-level", "ammo-total", "enemies-left",
    "shell-info-btn", "shell-info-icon", "shell-info-name", "shell-info-typ", "info-panel",
    "ammo-dock", "ammo-bar", "ammo-empty",
    "result-overlay", "result-card", "result-kicker", "result-title", "result-desc", "result-level", "result-ammo", "result-bvvd", "result-hint",
    "btn-next", "btn-retry", "btn-select",
    "level-slots", "rename-level-btn", "delete-level-btn", "ammo-panel-btn", "editor-param", "editor-status",
    "editor-save", "editor-clear", "editor-exit", "tool-plate", "tool-pig", "tool-erase", "editor-tool-tip",
    "material-bar", "rename-box", "rename-input",
    "ammo-modal", "ammo-panel", "ammo-panel-close", "ammo-mag-list", "ammo-bay-list", "ammo-mag-count", "ammo-bay-count", "ammo-hover-card",
    "help-btn", "bgm-toggle", "bgm-sr-text", "shortcut-help", "page-head", "page-foot",
  ];
  for (const id of ids) els[id] = document.getElementById(id);
  els.ammoBackdrop = document.querySelector(".ammo-backdrop");
  els.canvas = els.stage;
  els.world = els["stage-world"];
  els.viewport = els["stage-viewport"];
  els.screenMenu = els["screen-menu"];
  els.screenSelect = els["screen-select"];
  els.screenPlay = els["screen-play"];
  els.screenEdit = els["screen-edit"];
  els.menuStart = els["menu-start"];
  els.menuEditor = els["menu-editor"];
  els.hudLevel = els["hud-level"];
  els.ammoTotal = els["ammo-total"];
  els.enemiesLeft = els["enemies-left"];
  els.shellInfoBtn = els["shell-info-btn"];
  els.shellInfoIcon = els["shell-info-icon"];
  els.shellInfoName = els["shell-info-name"];
  els.shellInfoTyp = els["shell-info-typ"];
  els.infoPanel = els["info-panel"];
  els.ammoBar = els["ammo-bar"];
  els.ammoEmpty = els["ammo-empty"];
  els.resultOverlay = els["result-overlay"];
  els.resultCard = els["result-card"];
  els.resultTitle = els["result-title"];
  els.resultKicker = els["result-kicker"];
  els.resultDesc = els["result-desc"];
  els.resultLevel = els["result-level"];
  els.resultAmmo = els["result-ammo"];
  els.resultBvvd = els["result-bvvd"];
  els.resultHint = els["result-hint"];
  els.btnNext = els["btn-next"];
  els.btnRetry = els["btn-retry"];
  els.btnSelect = els["btn-select"];
  els.selectGrid = els["select-grid"];
  els.selectMeta = els["select-meta"];
  els.selectPager = els["select-pager"];
  els.selectPrev = els["select-prev"];
  els.selectNext = els["select-next"];
  els.selectPageIndicator = els["select-page-indicator"];
  els.levelSlots = els["level-slots"];
  els.renameLevelBtn = els["rename-level-btn"];
  els.deleteLevelBtn = els["delete-level-btn"];
  els.ammoPanelBtn = els["ammo-panel-btn"];
  els.editorParam = els["editor-param"];
  els.editorStatus = els["editor-status"];
  els.editorSave = els["editor-save"];
  els.editorClear = els["editor-clear"];
  els.editorExit = els["editor-exit"];
  els.toolPlate = els["tool-plate"];
  els.toolPig = els["tool-pig"];
  els.toolErase = els["tool-erase"];
  els.editorToolTip = els["editor-tool-tip"];
  els.materialBar = els["material-bar"];
  els.renameBox = els["rename-box"];
  els.renameInput = els["rename-input"];
  els.ammoModal = els["ammo-modal"];
  els.ammoPanel = els["ammo-panel"];
  els.ammoPanelClose = els["ammo-panel-close"];
  els.ammoMagList = els["ammo-mag-list"];
  els.ammoBayList = els["ammo-bay-list"];
  els.ammoMagCount = els["ammo-mag-count"];
  els.ammoBayCount = els["ammo-bay-count"];
  els.ammoHoverCard = els["ammo-hover-card"];
  els.helpBtn = els["help-btn"];
  els.bgmToggle = els["bgm-toggle"];
  els.bgmSrText = els["bgm-sr-text"];
  els.shortcutHelp = els["shortcut-help"];
  els.pageHead = els["page-head"];
  els.pageFoot = els["page-foot"];
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const ARMOR_ORDER = ["轧压均质", "铸造", "木头", "爆反"];
const SLOT_W = 34;
const SLOT_GAP = 6;
const BAR_W = 300;
const STEP_MS = 1000 / 60;
const MAX_STEPS = 4;
// 命中慢放（仅表现层时间缩放）：仿真仍按固定 60Hz 步进，只把真实时间换成更少的步数。
// 可通过这三个常量调时长、倍率与回弹斜坡，不影响任何单发弹道/伤害结果。
const HIT_SLOWMO_SCALE = 0.35;
const HIT_SLOWMO_MS = 900;
const HIT_SLOWMO_RAMP_OUT_MS = 220;
const HIT_SLOWMO_COOLDOWN_MS = 160;

/** HTML 转义（关卡名 / 弹种名可来自用户或存档）。 */
function esc(value) {
  return String(value === null || value === undefined ? "" : value).replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
  ));
}

/** 近似 Python 的 :g（6 位有效数字），供弹种详情与上游文本对齐。 */
function gfmt(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return String(value);
  if (v === 0) return "0";
  const s = v.toPrecision(6);
  return String(Number(s));
}

/* ==========================================================================
   应用状态
   ========================================================================== */
const state = {
  mode: "menu",           // menu | select | play | edit
  levels: [],
  levelIndex: 0,
  shells: [],
  armors: {},
  provenance: null,
  game: null,
  hooks: null,
  bgmOn: true,
  mouse: { x: -1, y: -1 },
  selectPage: 0,
  scale: 1,
  lastLaunchAt: 0,
};

/** 编辑器状态（仅 edit 模式有意义）。 */
const ed = {
  tool: "plate",          // plate | pig | erase
  T: 100,
  r: 18,
  arn: "轧压均质",
  drag: null,             // null | [x0, y0, x1, y1]
  hoverPlateIndex: -1,
  eraPreview: null,       // null | plate dict
  dirty: false,
  renaming: false,
  ammoOpen: false,
  savedUntil: 0,
  magScroll: 0,
  bayScroll: 0,
  hoverRow: null,
  hoverShow: -1,
  hoverTimer: 0,
};

let audioRef = null;
let context2d = null;
let helpOpen = false;
let aimPointerId = null;
let dragPointerId = null;
let lastFrameTime = 0;
let accumulator = 0;
let hitSlowUntil = 0;
let hitSlowCooldownUntil = 0;
let hitSlowTriggerCount = 0;
let hitSlowWasActive = false;
let prevRenderState = null;      // 上一个逻辑步前的渲染快照（帧间插值用）
let renderFrameGame = null;      // 本帧实际交给 renderer 的只读代理 game
let editorStatusTimer = 0;
let fitQueued = false;
let renderErrLogged = false;
let iconErrLogged = false;

// 播放界面 DOM 缓存签名（避免逐帧无谓重建）
let infoUiSig = "";
let infoDefObj = null;
let resultShownFor;
let ammoBarKey = "";
let ammoBarNodes = [];
let lastHudLevel = null;
let lastHudAmmo = null;
let lastHudEnemies = null;

/* ==========================================================================
   命中慢放：性能层时间缩放（不改变引擎的固定步长）
   ========================================================================== */
function resetHitSlowMo() {
  hitSlowUntil = 0;
  hitSlowCooldownUntil = 0;
  hitSlowTriggerCount = 0;
  hitSlowWasActive = false;
  prevRenderState = null;
  renderFrameGame = null;
  if (els.world) els.world.dataset.slowmo = "false";
}

/** 由引擎 onImpact（板接触、BVVD 接触、爆炸/破片击杀）触发；冷却期间忽略重复命中。 */
function triggerHitSlowMo(now = performance.now()) {
  if (state.mode !== "play" || !state.game) return false;
  if (now < hitSlowCooldownUntil) return false;
  hitSlowUntil = now + HIT_SLOWMO_MS;
  hitSlowCooldownUntil = hitSlowUntil + HIT_SLOWMO_COOLDOWN_MS;
  hitSlowTriggerCount += 1;
  hitSlowWasActive = true;
  if (els.world) els.world.dataset.slowmo = "true";
  return true;
}

function hitSlowMoActive(now = performance.now()) {
  return now < hitSlowUntil;
}

/** 0.35× 常速段，末尾 220ms 线性回到 1×，避免踩死刹车的突兀。 */
function hitSlowMoScaleAt(now = performance.now()) {
  if (!(now < hitSlowUntil)) return 1;
  const remain = hitSlowUntil - now;
  if (remain >= HIT_SLOWMO_RAMP_OUT_MS) return HIT_SLOWMO_SCALE;
  const k = Math.max(0, Math.min(1, remain / HIT_SLOWMO_RAMP_OUT_MS));
  return HIT_SLOWMO_SCALE + (1 - HIT_SLOWMO_SCALE) * (1 - k);
}

function currentLevel() {
  return state.levels[state.levelIndex] || null;
}

function screenEl(mode) {
  return { menu: els.screenMenu, select: els.screenSelect, play: els.screenPlay, edit: els.screenEdit }[mode] || null;
}

function focusScreen(mode) {
  const el = screenEl(mode);
  if (!el) return;
  try {
    el.focus({ preventScroll: true });
  } catch {
    try { el.focus(); } catch { /* ignore */ }
  }
}

/* ==========================================================================
   图标
   ========================================================================== */
function makeShellIcon(def, size, top) {
  try {
    const cv = createShellIconImpl(def, size, top);
    if (cv && cv.nodeType === 1) return cv;
  } catch (err) {
    if (!iconErrLogged) {
      console.warn("[3BM60] createShellIcon 失败，使用占位图标：", err);
      iconErrLogged = true;
    }
  }
  try {
    return fallbackShellIcon(def, size, top);
  } catch {
    return document.createElement("span");
  }
}

function appendShellIcon(container, def, size, top = true) {
  if (!container) return;
  container.replaceChildren(makeShellIcon(def, size, top));
}

/* ==========================================================================
   菜单 / 选关
   ========================================================================== */
function updateMenuStats() {
  if (els["menu-stat-levels"]) els["menu-stat-levels"].textContent = String(state.levels.length);
  if (els["menu-stat-shells"]) els["menu-stat-shells"].innerHTML = `${state.shells.length}<small>种</small>`;
}

function selectPageCount() {
  return Math.max(1, Math.ceil(state.levels.length / 8));
}

function renderSelect() {
  if (!els.selectGrid) return;
  const perPage = 8;
  const total = state.levels.length;
  const pages = selectPageCount();
  state.selectPage = clamp(state.selectPage | 0, 0, pages - 1);
  const start = state.selectPage * perPage;
  const validNames = new Set(state.shells.map((d) => d.name));
  const frag = document.createDocumentFragment();
  for (let i = start; i < Math.min(total, start + perPage); i += 1) {
    const lv = state.levels[i];
    const name = lv.name || `关卡${i + 1}`;
    const bayCount = (lv.bay || []).reduce((n, nm) => n + (validNames.has(nm) ? 1 : 0), 0);
    const pigCount = (lv.pigs || []).length;
    const plateCount = (lv.plates || []).length;
    const current = i === state.levelIndex;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `level-card${current ? " is-current" : ""}`;
    btn.setAttribute("data-testid", "level-card");
    btn.setAttribute("data-level-index", String(i));
    btn.dataset.no = String(i + 1).padStart(2, "0");
    if (current) btn.setAttribute("aria-current", "true");
    btn.setAttribute("aria-label", `第 ${i + 1} 关：${name}。弹舱 ${bayCount} 发，BVVD ${pigCount} 个，装甲 ${plateCount} 块。点击开始作战`);
    btn.innerHTML =
      `<span class="card-top"><span>第 ${String(i + 1).padStart(2, "0")} 号</span><span class="card-state">${current ? "当前关卡" : "待命"}</span></span>` +
      `<span class="card-name"><span class="card-no">${i + 1}.</span><span class="card-name-text">${esc(name)}</span></span>` +
      `<span class="card-summary"><span>弹舱 <b>${bayCount}</b> 发</span><span>BVVD <b>${pigCount}</b> 个</span><span>装甲 <b>${plateCount}</b> 块</span></span>` +
      `<span class="card-foot"><span class="card-go">开始作战 <i aria-hidden="true">→</i></span></span>`;
    frag.appendChild(btn);
  }
  els.selectGrid.replaceChildren(frag);
  els.selectMeta.textContent = `共 ${total} 关 · ${pages > 1 ? `第 ${state.selectPage + 1}/${pages} 页` : "点击卡牌出击"}`;
  els.selectPager.hidden = pages <= 1;
  els.selectPageIndicator.textContent = `${state.selectPage + 1} / ${pages}`;
  els.selectPrev.disabled = state.selectPage <= 0;
  els.selectNext.disabled = state.selectPage >= pages - 1;
}

function changeSelectPage(delta) {
  const pages = selectPageCount();
  if (pages <= 1) return false;
  const next = clamp(state.selectPage + delta, 0, pages - 1);
  if (next === state.selectPage) return false;
  state.selectPage = next;
  renderSelect();
  focusScreen("select");
  return true;
}

/* ==========================================================================
   弹种详情面板（文案与上游 handle_play 的详情一致）
   ========================================================================== */
function buildInfoPanel(def) {
  const ba = def.boom_ang;
  const fm = def.fuze_mm;
  const rico = def.rico;
  const hasPen = def.pen !== null && def.pen !== undefined;
  const isAphe = engine.isApheShell(def);
  const isKinetic = engine.isKineticShell(def);
  const boomPen = Number(def.boom_pen) || 0;
  const hasJet = boomPen > 0 && ba !== null && ba !== undefined;
  const lines = [];
  lines.push(`<p class="info-line"><span class="k">种类:</span> <b class="v">${esc(def.typ)}</b><span aria-hidden="true">　　</span><span class="k">初速:</span> <b class="v">${esc(def.v0)}</b></p>`);
  if (hasPen) lines.push(`<p class="info-line info-line--pen"><span class="k">动能穿深:</span> <b class="v">${gfmt(def.pen)} mm</b></p>`);
  if (hasJet) lines.push(`<p class="info-line info-line--pen"><span class="k">爆炸穿深:</span> <b class="v">${gfmt(boomPen)} mm</b></p>`);
  lines.push(`<p class="info-line"><span class="k">装药:</span> <b class="v">${def.fill ? `${gfmt(def.fill)} kg` : "无"}</b></p>`);
  if (def.mass) lines.push(`<p class="info-line"><span class="k">弹头质量:</span> <b class="v">${gfmt(def.mass)} kg</b></p>`);
  lines.push(rico !== null && rico !== undefined
    ? `<p class="info-line info-line--rico"><span class="k">强制跳弹角:</span> <b class="v">${gfmt(rico)}°</b></p>`
    : `<p class="info-line info-line--rico"><span class="k">跳弹:</span> <b class="v">无</b></p>`);
  const norm = Number(def.normalize) || 0;
  lines.push(`<p class="info-line info-line--norm"><span class="k">转正角:</span> <b class="v">${norm >= 0 ? "+" : ""}${gfmt(norm)}°</b></p>`);
  if (isAphe) {
    lines.push(`<p class="info-line info-line--fuse"><span class="k">穿板延时:</span> <b class="v">${gfmt(def.aphe_delay_m ?? APHE_DELAY_DEFAULT_M)} m</b></p>`);
  } else if (fm !== null && fm !== undefined) {
    lines.push(fm > 0
      ? `<p class="info-line info-line--fuse"><span class="k">引信灵敏度:</span> <b class="v">${gfmt(fm)} mm</b></p>`
      : `<p class="info-line info-line--fuse"><span class="k">引信:</span> <b class="v">瞬发</b></p>`);
  }
  if (isKinetic) {
    const fragAngle = def.frag_angle_deg ?? FRAG_ANGLE_DEG;
    lines.push(`<p class="info-line info-line--frag"><span class="k">穿甲破片:</span> <b class="v">${gfmt(fragAngle)}° · 射程 ${gfmt(def.frag_range_m ?? 5)} m · 穿深≤30 mm</b></p>`);
  }
  if (def.blast) {
    let bt = `爆炸半径: ${gfmt(def.blast / PX_PER_M)} m`;
    if (ba !== null && ba !== undefined) bt += ` · 扇形${gfmt(ba[0])}~${gfmt(ba[1])}°${def.boom_world ? "*" : ""}`;
    lines.push(`<p class="info-line info-line--blast"><b class="v">${esc(bt)}</b></p>`);
  }
  const intro = Array.isArray(def.intro) ? def.intro : [];
  const badges = [`<span class="badge">${esc(def.typ)}</span>`];
  if (def.guided) badges.push('<span class="badge badge-warm">制导</span>');
  if (def.top_attack) badges.push('<span class="badge badge-warm">攻顶</span>');
  if (hasPen) badges.push(`<span class="badge badge-soft">动能 ${gfmt(def.pen)} mm</span>`);
  if (hasJet) badges.push(`<span class="badge badge-soft">爆炸 ${gfmt(boomPen)} mm</span>`);

  els.infoPanel.innerHTML =
    `<div class="info-top">` +
      `<div class="info-icon" id="info-panel-icon" aria-hidden="true"></div>` +
      `<div class="info-title"><p class="kicker">弹种档案</p><h3>${esc(def.name)}</h3><div class="info-tags">${badges.join("")}</div></div>` +
      `<button class="icon-btn info-close" type="button" aria-label="关闭弹种详情" title="关闭详情">×</button>` +
    `</div>` +
    `<div class="info-lines">${lines.join("")}</div>` +
    `<p class="info-trait">${esc(def.trait || "")}</p>` +
    `<div class="info-intro">${intro.map((line) => `<p>${esc(line)}</p>`).join("")}</div>` +
    `<p class="info-foot">点击空白处关闭 · 按 ESC 返回选关</p>`;

  const iconBox = els.infoPanel.querySelector("#info-panel-icon");
  if (iconBox) appendShellIcon(iconBox, def, 74, true);
  const closeBtn = els.infoPanel.querySelector(".info-close");
  if (closeBtn) closeBtn.addEventListener("click", () => setInfoOpen(false));
}

function renderInfoUi(force = false) {
  const g = state.game;
  if (!g) return;
  const def = g.shell.d;
  const sig = `${g.selected}|${g.infoOpen ? 1 : 0}|${def.name}`;
  if (!force && sig === infoUiSig && def === infoDefObj) return;
  infoUiSig = sig;
  if (def !== infoDefObj || force) {
    infoDefObj = def;
    els.shellInfoName.textContent = def.name;
    els.shellInfoTyp.textContent = def.typ;
    appendShellIcon(els.shellInfoIcon, def, 66, true);
    els.shellInfoBtn.title = `${def.name}（${def.typ}）· 点击查看弹种详情`;
  }
  els.shellInfoBtn.setAttribute("aria-expanded", g.infoOpen ? "true" : "false");
  els.infoPanel.hidden = !g.infoOpen;
  if (g.infoOpen) buildInfoPanel(def);
}

function setInfoOpen(open) {
  const g = state.game;
  if (!g || state.mode !== "play") return;
  const next = !!open;
  if (g.infoOpen === next) return;
  g.infoOpen = next;
  renderInfoUi(true);
}

function closeInfo() {
  setInfoOpen(false);
}

/* ==========================================================================
   底部弹种选择栏
   ========================================================================== */
function renderAmmoBar(force = false) {
  const g = state.game;
  if (!g) return;
  const shells = state.shells;
  const avail = engine.availableShellIndices(g, shells);
  if (avail.length === 0) {
    if (force || ammoBarKey !== "" || els.ammoBar.hidden) {
      ammoBarKey = "";
      ammoBarNodes = [];
      els.ammoBar.replaceChildren();
      els.ammoBar.hidden = true;
      els.ammoEmpty.hidden = false;
    }
    return;
  }
  let selPos = avail.indexOf(g.selected);
  if (selPos < 0) selPos = 0;
  const visCount = Math.max(1, Math.floor(BAR_W / (SLOT_W + SLOT_GAP))); // 7 个可视格
  let lo = Math.max(0, selPos - Math.floor(visCount / 2));
  let hi = Math.min(avail.length, lo + visCount);
  lo = Math.max(0, Math.min(lo, hi - visCount));
  const visible = avail.slice(lo, hi);
  const key = visible.join(",");

  if (force || key !== ammoBarKey) {
    ammoBarKey = key;
    ammoBarNodes = [];
    const frag = document.createDocumentFragment();
    const totalW = visible.length * SLOT_W + (visible.length - 1) * SLOT_GAP;
    const startX = Math.round((BAR_W - totalW) / 2);
    visible.forEach((idx, j) => {
      const def = shells[idx];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ammo-slot";
      btn.setAttribute("data-testid", "ammo-slot");
      btn.setAttribute("data-shell-index", String(idx));
      btn.setAttribute("data-shell-name", def.name);
      btn.style.left = `${startX + j * (SLOT_W + SLOT_GAP)}px`;
      const cnt = document.createElement("span");
      cnt.className = "ammo-count";
      cnt.textContent = "[0]";
      const ic = document.createElement("span");
      ic.className = "ammo-slot-icon";
      ic.setAttribute("aria-hidden", "true");
      appendShellIcon(ic, def, 26, true);
      btn.append(cnt, ic);
      frag.appendChild(btn);
      ammoBarNodes.push({ idx, btn, cnt, def });
    });
    els.ammoBar.replaceChildren(frag);
    els.ammoBar.hidden = false;
    els.ammoEmpty.hidden = true;
  }

  for (const node of ammoBarNodes) {
    const idx = node.idx;
    const def = shells[idx];
    const n = Math.max(0, Number(g.ammo[def.name]) || 0);
    const countText = `[${n}]`;
    if (node.cnt.textContent !== countText) node.cnt.textContent = countText;
    const isSel = idx === g.selected;
    if (node.btn.classList.contains("is-selected") !== isSel) node.btn.classList.toggle("is-selected", isSel);
    const pressed = isSel ? "true" : "false";
    if (node.btn.getAttribute("aria-pressed") !== pressed) {
      node.btn.setAttribute("aria-pressed", pressed);
      node.btn.setAttribute("aria-label", `${def.name}，剩余 ${n} 发${isSel ? "，当前选中" : ""}，点击换弹`);
      node.btn.title = `${def.name}（${def.typ}）· 剩余 ${n} 发 · 点击换弹`;
    }
  }
}

/* ==========================================================================
   结算层
   ========================================================================== */
function renderResult(force = false) {
  const g = state.game;
  if (!g) return;
  const over = g.over || null;
  // 命中慢放播完再弹结算层，避免最后一击的慢放被结算层盖住。
  if (over && !force && hitSlowMoActive(performance.now())) return;
  if (!force && over === resultShownFor) return;
  resultShownFor = over;
  if (!over) {
    els.resultOverlay.hidden = true;
    els.resultOverlay.removeAttribute("data-result");
    els.resultOverlay.setAttribute("aria-hidden", "true");
    return;
  }
  const win = over === "win";
  let total = 0;
  for (const v of Object.values(g.ammo)) total += Math.max(0, Number(v) || 0);
  const lv = state.levels[state.levelIndex];
  els.resultOverlay.dataset.result = over;
  els.resultCard.dataset.result = over;
  els.resultKicker.textContent = win ? "作战报告 · 目标清除" : "作战报告 · 任务失败";
  els.resultTitle.textContent = win ? "胜利! BVVD被歼灭" : "失败... 还有BVVD存活";
  els.resultDesc.textContent = win
    ? "靶场清空，弹道数据已归档。下一关的工事会更硬。"
    : "弹药耗尽，还有 BVVD 站在场上。换个弹种顺序或换个角度再来一次。";
  els.resultLevel.textContent = `${state.levelIndex + 1} · ${lv ? lv.name : ""}`;
  els.resultAmmo.textContent = `${total} 发`;
  els.resultBvvd.textContent = `${g.pigs.filter((p) => p.alive).length} 个`;
  els.btnNext.hidden = !win;
  els.resultHint.textContent = win ? "按 N 进入下一关 · R 重打本关 · ESC 返回选关" : "按 R 重新开始 · ESC 返回选关";
  els.resultOverlay.removeAttribute("aria-hidden");
  els.resultOverlay.hidden = false;
}

function resetPlayUiTracking() {
  resetHitSlowMo();
  infoUiSig = "";
  infoDefObj = null;
  resultShownFor = undefined;
  ammoBarKey = "";
  ammoBarNodes = [];
  lastHudLevel = null;
  lastHudAmmo = null;
  lastHudEnemies = null;
  els.ammoBar.replaceChildren();
  els.ammoBar.hidden = false;
  els.ammoEmpty.hidden = true;
  els.infoPanel.hidden = true;
  els.infoPanel.replaceChildren();
  els.resultOverlay.hidden = true;
  els.resultOverlay.removeAttribute("data-result");
  els.shellInfoBtn.setAttribute("aria-expanded", "false");
}

/** 每步物理后调用：只在数值变化时写 DOM。 */
function updatePlayHud(force = false) {
  const g = state.game;
  if (state.mode !== "play" || !g) return;
  const levelText = `关卡${state.levelIndex + 1}`;
  let total = 0;
  for (const v of Object.values(g.ammo)) total += Math.max(0, Number(v) || 0);
  let enemies = 0;
  for (const p of g.pigs) if (p.alive) enemies += 1;
  if (force || lastHudLevel !== levelText) { els.hudLevel.textContent = levelText; lastHudLevel = levelText; }
  if (force || lastHudAmmo !== total) { els.ammoTotal.textContent = String(total); lastHudAmmo = total; }
  if (force || lastHudEnemies !== enemies) { els.enemiesLeft.textContent = String(enemies); lastHudEnemies = enemies; }
  renderAmmoBar(force);
  renderInfoUi(force);
  renderResult(force);
}

/* ==========================================================================
   编辑器：槽位 / 工具 / 材质 / 参数 / 状态
   ========================================================================== */
function renderSlots() {
  if (!els.levelSlots) return;
  const frag = document.createDocumentFragment();
  state.levels.forEach((lv, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `level-slot${i === state.levelIndex ? " is-active" : ""}${i === state.levelIndex && ed.dirty ? " is-dirty" : ""}`;
    b.setAttribute("data-testid", "level-slot");
    b.setAttribute("data-level-index", String(i));
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", i === state.levelIndex ? "true" : "false");
    b.textContent = `${i + 1}.${lv.name || `关卡${i + 1}`}`;
    b.title = `第 ${i + 1} 关：${lv.name || ""}（点击切换）`;
    frag.appendChild(b);
  });
  if (state.levels.length < MAX_LEVELS) {
    const nb = document.createElement("button");
    nb.type = "button";
    nb.id = "new-level-btn";
    nb.className = "new-level-btn";
    nb.setAttribute("data-testid", "new-level-btn");
    nb.textContent = "＋新建";
    nb.title = "新建空白关卡（立即保存）";
    frag.appendChild(nb);
  }
  els.levelSlots.replaceChildren(frag);
}

function buildMaterialBar() {
  if (!els.materialBar) return;
  const frag = document.createDocumentFragment();
  for (const name of ARMOR_ORDER) {
    const ar = state.armors[name];
    const b = document.createElement("button");
    b.type = "button";
    b.className = "material-chip";
    b.setAttribute("data-testid", "material-chip");
    b.setAttribute("data-material", name);
    b.setAttribute("aria-pressed", "false");
    b.title = ar && ar.trait ? ar.trait : name;
    const sw = document.createElement("span");
    sw.className = "chip-swatch";
    sw.setAttribute("aria-hidden", "true");
    if (ar && Array.isArray(ar.color)) sw.style.background = `rgb(${ar.color.map((v) => Number(v) || 0).join(",")})`;
    const tx = document.createElement("span");
    tx.textContent = name;
    b.append(sw, tx);
    frag.appendChild(b);
  }
  els.materialBar.replaceChildren(frag);
}

function renderEditorControls() {
  const tools = [["plate", els.toolPlate], ["pig", els.toolPig], ["erase", els.toolErase]];
  for (const [key, el] of tools) {
    if (!el) continue;
    const on = ed.tool === key;
    el.classList.toggle("is-active", on);
    el.setAttribute("aria-pressed", on ? "true" : "false");
  }
  if (els.materialBar) {
    els.materialBar.hidden = ed.tool !== "plate";
    for (const chip of els.materialBar.querySelectorAll(".material-chip")) {
      const on = chip.getAttribute("data-material") === ed.arn;
      chip.classList.toggle("is-active", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }
  if (els.editorParam) {
    els.editorParam.textContent = ed.tool === "plate" ? `T=${ed.T}mm` : `BVVD半径 r=${ed.r}`;
  }
  if (els.editorToolTip) {
    if (ed.tool === "plate") {
      els.editorToolTip.textContent = ed.arn === "爆反"
        ? "爆反：点击贴到装甲板或 BVVD 表面 · 滚轮调等效厚度"
        : `材质「${ed.arn}」：拖拽画板 · 滚轮调厚度 T`;
    } else if (ed.tool === "pig") {
      els.editorToolTip.textContent = "BVVD：点击放置 · 滚轮调半径 r（10–30）";
    } else {
      els.editorToolTip.textContent = "删除：点击移除 BVVD 或装甲板";
    }
  }
  if (els.deleteLevelBtn) {
    els.deleteLevelBtn.disabled = state.levels.length <= 1;
    els.deleteLevelBtn.title = state.levels.length <= 1 ? "至少保留 1 关" : "删除当前关卡（立即保存）";
  }
  if (els.ammoPanelBtn) els.ammoPanelBtn.setAttribute("aria-expanded", ed.ammoOpen ? "true" : "false");
}

function updateDirtyDot() {
  const active = els.levelSlots ? els.levelSlots.querySelector(".level-slot.is-active") : null;
  if (active) active.classList.toggle("is-dirty", ed.dirty);
}

/** 编辑器状态徽标：未保存 → "未保存 · S 保存"；保存 → 短暂 "已保存 ✓" 后转为 "已保存"。 */
function updateEditorStatus(force = false) {
  const el = els.editorStatus;
  if (!el) return;
  const flash = !ed.dirty && performance.now() < ed.savedUntil;
  const st = ed.dirty ? "dirty" : "saved";
  const text = ed.dirty ? "未保存 · S 保存" : flash ? "已保存 ✓" : "已保存";
  if (force || el.dataset.state !== st) el.dataset.state = st;
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle("is-flash", flash);
}

function flashSaved() {
  ed.savedUntil = performance.now() + 2200;
  updateEditorStatus(true);
  if (editorStatusTimer) clearTimeout(editorStatusTimer);
  editorStatusTimer = setTimeout(() => {
    editorStatusTimer = 0;
    updateEditorStatus(true);
  }, 2280);
}

function markDirty() {
  ed.dirty = true;
  ed.savedUntil = 0;
  if (editorStatusTimer) { clearTimeout(editorStatusTimer); editorStatusTimer = 0; }
  updateEditorStatus(true);
  updateDirtyDot();
}

/** 改名 / 弹药增删 / 新建 / 删关后的即时保存（整份 levels 落盘）。 */
function autoSaveLevels() {
  const ok = persistLevelsToStorage(state.levels);
  if (ok) {
    ed.dirty = false;
    flashSaved();
  }
  updateDirtyDot();
  return ok;
}

/** S / 保存按钮：显式保存（绘制、删除、清空、切关后的 dirty 由此落盘）。 */
function explicitSave() {
  const ok = persistLevelsToStorage(state.levels);
  if (ok) {
    ed.dirty = false;
    flashSaved();
  }
  updateDirtyDot();
  return ok;
}

/** 离开编辑器 / 页面隐藏时自动补存未保存改动，避免数据丢失。 */
function flushDirtyOnHide() {
  if (state.mode === "edit" && ed.dirty) {
    if (persistLevelsToStorage(state.levels)) {
      ed.dirty = false;
      ed.savedUntil = 0;
      updateDirtyDot();
      updateEditorStatus(true);
      if (!document.hidden) flashSaved();
    }
  }
}

function resetEditorSession() {
  ed.tool = "plate";
  ed.T = 100;
  ed.r = 18;
  ed.arn = "轧压均质";
  ed.drag = null;
  dragPointerId = null;
  ed.hoverPlateIndex = -1;
  ed.eraPreview = null;
  ed.dirty = false;
  ed.renaming = false;
  ed.ammoOpen = false;
  ed.savedUntil = 0;
  ed.magScroll = 0;
  ed.bayScroll = 0;
  resetHoverInfo();
  if (editorStatusTimer) { clearTimeout(editorStatusTimer); editorStatusTimer = 0; }
  els.renameBox.hidden = true;
  els.renameInput.value = "";
  els.ammoModal.hidden = true;
  els.ammoPanelBtn.setAttribute("aria-expanded", "false");
}

/* ==========================================================================
   编辑器：指针派生状态（悬停高亮 / 爆反预览）
   ========================================================================== */
function refreshEditorHover() {
  if (state.mode !== "edit") return;
  if (ed.ammoOpen || ed.renaming) {
    ed.hoverPlateIndex = -1;
    ed.eraPreview = null;
    return;
  }
  const lv = currentLevel();
  if (!lv) { ed.hoverPlateIndex = -1; ed.eraPreview = null; return; }
  const m = state.mouse;
  const inside = m.x >= 0 && m.x <= W && m.y >= 0 && m.y <= H;
  let hover = -1;
  if (inside) {
    for (let i = 0; i < lv.plates.length; i += 1) {
      if (engine.platePointHit(lv.plates[i], m.x, m.y)) { hover = i; break; }
    }
  }
  ed.hoverPlateIndex = hover;
  let prev = null;
  if (inside && ed.tool === "plate" && ed.arn === "爆反") {
    prev = engine.eraSnap([m.x, m.y], lv.plates, lv.pigs, "爆反", ed.T);
  }
  ed.eraPreview = prev;
}

function cancelDrag() {
  ed.drag = null;
  dragPointerId = null;
}

function setTool(tool) {
  if (!["plate", "pig", "erase"].includes(tool)) return;
  ed.tool = tool;
  cancelDrag();
  renderEditorControls();
  refreshEditorHover();
}

function setEditorMaterial(name) {
  if (!ARMOR_ORDER.includes(name)) return;
  if (ed.arn === name) return;
  ed.arn = name;
  cancelDrag();
  renderEditorControls();
  refreshEditorHover();
}

function adjustEditorParam(up) {
  if (ed.tool === "plate") {
    const step = ed.T >= 20 ? 10 : 1;
    ed.T = Math.max(1, ed.T + (up ? step : -step));
  } else {
    ed.r = clamp(ed.r + (up ? 2 : -2), 10, 30);
  }
  renderEditorControls();
  refreshEditorHover();
}

function scrollActiveSlotIntoView() {
  const active = els.levelSlots ? els.levelSlots.querySelector(".level-slot.is-active") : null;
  if (!active) return;
  const cr = els.levelSlots.getBoundingClientRect();
  const ar = active.getBoundingClientRect();
  if (!cr.width) return;
  if (ar.left < cr.left) els.levelSlots.scrollLeft -= (cr.left - ar.left + 4);
  else if (ar.right > cr.right) els.levelSlots.scrollLeft += (ar.right - cr.right + 4);
}

/* ==========================================================================
   编辑器：改名
   ========================================================================== */
function openRename() {
  if (state.mode !== "edit" || ed.ammoOpen) return;
  const lv = currentLevel();
  if (!lv) return;
  ed.renaming = true;
  els.renameInput.value = Array.from(String(lv.name || "")).slice(0, 6).join("");
  els.renameBox.hidden = false;
  refreshEditorHover();
  setTimeout(() => {
    if (!ed.renaming) return;
    try {
      els.renameInput.focus({ preventScroll: true });
      els.renameInput.select();
    } catch {
      try { els.renameInput.focus(); } catch { /* ignore */ }
    }
  }, 0);
}

function closeRenameBox() {
  ed.renaming = false;
  els.renameBox.hidden = true;
  els.renameInput.value = "";
  refreshEditorHover();
}

/** 确认改名：非空才覆盖；最多 6 个码点；同时保存（空名不覆盖但依然落盘）。 */
function confirmRename() {
  if (!ed.renaming) return;
  const raw = String(els.renameInput.value || "").trim();
  const lv = currentLevel();
  closeRenameBox();
  if (lv) {
    if (raw) lv.name = Array.from(raw).slice(0, 6).join("");
    autoSaveLevels();
    renderSlots();
  }
  if (state.mode === "edit") focusScreen("edit");
}

function cancelRename(refocus = true) {
  if (!ed.renaming) return;
  closeRenameBox();
  if (refocus && state.mode === "edit") focusScreen("edit");
}

function onRenameKeyDown(e) {
  e.stopPropagation();
  if (e.isComposing || e.keyCode === 229) return; // 输入法组词中，回车只用于上屏
  if (e.key === "Enter") {
    e.preventDefault();
    confirmRename();
  } else if (e.key === "Escape") {
    e.preventDefault();
    cancelRename();
  }
}

function onRenameInputEvent() {
  const v = Array.from(els.renameInput.value).slice(0, 6).join("");
  if (v !== els.renameInput.value) els.renameInput.value = v;
}

function onRenameBlur() {
  if (ed.renaming) confirmRename();
}

/* ==========================================================================
   编辑器：弹药配置面板
   ========================================================================== */
function hideHoverCard() {
  if (!els.ammoHoverCard) return;
  els.ammoHoverCard.hidden = true;
  els.ammoHoverCard.replaceChildren();
}

function resetHoverInfo() {
  if (ed.hoverTimer) { clearTimeout(ed.hoverTimer); ed.hoverTimer = 0; }
  ed.hoverRow = null;
  ed.hoverShow = -1;
  hideHoverCard();
}

function showHoverCardFor(idx) {
  const def = state.shells[idx];
  if (!def) return;
  const traitFirst = String(def.trait || "").split("·")[0].trim();
  let html = `<p class="hc-title">${esc(def.name)}<span>(${esc(def.typ)})</span></p>`;
  html += `<p>初速: ${esc(def.v0)}${def.fill ? ` · 装药: ${gfmt(def.fill)}kg` : ""}</p>`;
  if (def.pen !== null && def.pen !== undefined) html += `<p>动能穿深: ${gfmt(def.pen)}mm</p>`;
  if (def.boom_pen !== null && def.boom_pen !== undefined && def.boom_pen > 0) html += `<p>爆炸穿深: ${gfmt(def.boom_pen)}mm</p>`;
  if (engine.isApheShell(def)) html += `<p>穿板延时: ${gfmt(def.aphe_delay_m ?? APHE_DELAY_DEFAULT_M)}m</p>`;
  if (def.blast) html += `<p>爆炸半径: ${gfmt(def.blast / PX_PER_M)}m</p>`;
  if (traitFirst) html += `<p class="hc-trait">${esc(traitFirst)}</p>`;
  els.ammoHoverCard.innerHTML = html;
  els.ammoHoverCard.hidden = false;
}

function onMagPointerOver(e) {
  if (!ed.ammoOpen || state.mode !== "edit") return;
  const t = e.target;
  const row = t instanceof Element ? t.closest('[data-testid="ammo-mag-row"]') : null;
  if (!row || !els.ammoMagList.contains(row)) return;
  const idx = Number(row.getAttribute("data-shell-index"));
  if (!Number.isFinite(idx)) return;
  if (ed.hoverRow === idx) return; // 同一行内移动不重置计时
  if (ed.hoverTimer) clearTimeout(ed.hoverTimer);
  ed.hoverRow = idx;
  ed.hoverShow = -1;
  hideHoverCard();
  ed.hoverTimer = setTimeout(() => {
    ed.hoverTimer = 0;
    if (ed.ammoOpen && state.mode === "edit" && ed.hoverRow === idx) {
      ed.hoverShow = idx;
      showHoverCardFor(idx);
    }
  }, 2000);
}

function onMagPointerOut(e) {
  const t = e.target;
  const row = t instanceof Element ? t.closest('[data-testid="ammo-mag-row"]') : null;
  if (!row) return;
  const to = e.relatedTarget;
  if (to instanceof Node && row.contains(to)) return;
  resetHoverInfo();
}

function renderAmmoPanel() {
  if (!ed.ammoOpen || !els.ammoMagList) return;
  ed.magScroll = els.ammoMagList.scrollTop;
  ed.bayScroll = els.ammoBayList.scrollTop;
  resetHoverInfo();
  const lv = currentLevel();
  if (!lv) return;
  if (!Array.isArray(lv.bay)) lv.bay = [];
  const bay = lv.bay;
  const defs = state.shells;
  const byName = new Map(defs.map((d) => [d.name, d]));
  const counts = new Map();
  for (const nm of bay) if (byName.has(nm)) counts.set(nm, (counts.get(nm) || 0) + 1);

  // 左列：全部弹种（点击加入 1 发；显示本关已有数量）
  const magFrag = document.createDocumentFragment();
  defs.forEach((def, mi) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "ammo-row ammo-mag-row";
    row.setAttribute("data-testid", "ammo-mag-row");
    row.setAttribute("data-shell-index", String(mi));
    row.setAttribute("data-shell-name", def.name);
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "false");
    row.title = `点击加入「${def.name}」×1`;
    const ic = document.createElement("span");
    ic.className = "ammo-ic";
    ic.setAttribute("aria-hidden", "true");
    appendShellIcon(ic, def, 24, true);
    const nm = document.createElement("span");
    nm.className = "ammo-name";
    nm.textContent = def.name;
    const typ = document.createElement("span");
    typ.className = "ammo-typ";
    typ.textContent = def.typ;
    const cnt = document.createElement("span");
    cnt.className = "ammo-cnt";
    const c = counts.get(def.name) || 0;
    cnt.textContent = c > 0 ? `×${c}` : "";
    row.append(ic, nm, typ, cnt);
    magFrag.appendChild(row);
  });
  els.ammoMagList.replaceChildren(magFrag);

  // 右列：本关弹舱（点击移除 1 发；已删除弹种灰显仍可删）
  const bayFrag = document.createDocumentFragment();
  if (bay.length === 0) {
    const empty = document.createElement("div");
    empty.className = "ammo-list-empty";
    empty.textContent = "弹舱为空。点击左侧任意弹种加入 1 发，加入后立即保存。";
    bayFrag.appendChild(empty);
  }
  bay.forEach((nm, bi) => {
    const def = byName.get(nm) || null;
    const row = document.createElement("button");
    row.type = "button";
    row.className = `ammo-row ammo-bay-row${def ? "" : " is-gone"}`;
    row.setAttribute("data-testid", "ammo-bay-row");
    row.setAttribute("data-bay-index", String(bi));
    row.setAttribute("data-shell-name", nm);
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "false");
    row.title = def ? `点击移除「${nm}」×1` : `已删除弹种「${nm}」· 点击移除`;
    const ic = document.createElement("span");
    ic.className = "ammo-ic";
    ic.setAttribute("aria-hidden", "true");
    if (def) appendShellIcon(ic, def, 24, true);
    const nameEl = document.createElement("span");
    nameEl.className = "ammo-name";
    nameEl.textContent = `${bi + 1}.${nm}${def ? "" : "（已删除弹种）"}`;
    row.append(ic, nameEl);
    bayFrag.appendChild(row);
  });
  els.ammoBayList.replaceChildren(bayFrag);

  els.ammoMagList.scrollTop = ed.magScroll || 0;
  els.ammoBayList.scrollTop = ed.bayScroll || 0;
  els.ammoMagCount.textContent = `${defs.length} 种`;
  els.ammoBayCount.textContent = `×${bay.length}`;
}

function focusAmmoRow(kind, index) {
  requestAnimationFrame(() => {
    if (!ed.ammoOpen || state.mode !== "edit") return;
    let target = null;
    if (kind === "mag") {
      const rows = els.ammoMagList.querySelectorAll('[data-testid="ammo-mag-row"]');
      target = rows[index] || rows[rows.length - 1] || null;
    } else {
      const rows = els.ammoBayList.querySelectorAll('[data-testid="ammo-bay-row"]');
      if (rows.length) target = rows[Math.min(index, rows.length - 1)] || null;
      if (!target) target = els.ammoMagList.querySelector('[data-testid="ammo-mag-row"]');
    }
    if (target) {
      try { target.focus({ preventScroll: true }); } catch { try { target.focus(); } catch { /* ignore */ } }
    }
  });
}

function addAmmoAt(mi) {
  if (state.mode !== "edit" || !ed.ammoOpen) return;
  const def = state.shells[mi];
  if (!def) return;
  const lv = currentLevel();
  if (!lv) return;
  if (!Array.isArray(lv.bay)) lv.bay = [];
  // 与上游一致：插入位置 = min(当前弹舱长度, 弹种在 shells 表中的索引)
  lv.bay.splice(Math.min(lv.bay.length, mi), 0, def.name);
  autoSaveLevels();
  renderAmmoPanel();
  focusAmmoRow("mag", mi);
}

function removeBayAt(bi) {
  if (state.mode !== "edit" || !ed.ammoOpen) return;
  const lv = currentLevel();
  if (!lv || !Array.isArray(lv.bay)) return;
  if (bi < 0 || bi >= lv.bay.length) return;
  lv.bay.splice(bi, 1);
  autoSaveLevels();
  renderAmmoPanel();
  focusAmmoRow("bay", bi);
}

function openAmmoPanel() {
  if (state.mode !== "edit") return;
  ed.ammoOpen = true;
  els.ammoModal.hidden = false;
  renderEditorControls();
  renderAmmoPanel();
  refreshEditorHover();
  try { els.ammoPanelClose.focus({ preventScroll: true }); } catch { /* ignore */ }
}

function closeAmmoPanel(refocus = true) {
  if (!ed.ammoOpen) return;
  ed.ammoOpen = false;
  resetHoverInfo();
  els.ammoModal.hidden = true;
  renderEditorControls();
  refreshEditorHover();
  if (refocus && state.mode === "edit") {
    try { els.ammoPanelBtn.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
}

function toggleAmmoPanel() {
  if (state.mode !== "edit") return;
  if (ed.ammoOpen) closeAmmoPanel();
  else openAmmoPanel();
}

/* ==========================================================================
   编辑器：槽位 / 新建 / 删除 / 清空 / 切关
   ========================================================================== */
function newLevel() {
  if (state.mode !== "edit" || state.levels.length >= MAX_LEVELS) return;
  state.levels.push(engine.createEmptyLevel());
  state.levelIndex = state.levels.length - 1;
  cancelDrag();
  ed.hoverPlateIndex = -1;
  ed.eraPreview = null;
  autoSaveLevels();
  renderSlots();
  renderEditorControls();
  refreshEditorHover();
  scrollActiveSlotIntoView();
  updateMenuStats();
  if (ed.ammoOpen) renderAmmoPanel();
}

function deleteCurrentLevel() {
  if (state.mode !== "edit" || state.levels.length <= 1) return;
  if (ed.renaming) cancelRename(false);
  const i = clamp(state.levelIndex, 0, state.levels.length - 1);
  state.levels.splice(i, 1);
  state.levelIndex = Math.min(i, state.levels.length - 1);
  cancelDrag();
  ed.hoverPlateIndex = -1;
  ed.eraPreview = null;
  autoSaveLevels();
  renderSlots();
  renderEditorControls();
  refreshEditorHover();
  scrollActiveSlotIntoView();
  updateMenuStats();
  if (ed.ammoOpen) renderAmmoPanel();
}

function clearCurrentLevel() {
  if (state.mode !== "edit") return;
  const lv = currentLevel();
  if (!lv) return;
  lv.plates.length = 0;
  lv.pigs.length = 0;
  cancelDrag();
  ed.hoverPlateIndex = -1;
  ed.eraPreview = null;
  markDirty();
  refreshEditorHover();
}

function selectSlot(i) {
  if (state.mode !== "edit" || i < 0 || i >= state.levels.length) return;
  if (i === state.levelIndex) return;
  cancelDrag();
  ed.hoverPlateIndex = -1;
  ed.eraPreview = null;
  resetHoverInfo();
  state.levelIndex = i;
  renderSlots();
  renderEditorControls();
  updateEditorStatus(true);
  scrollActiveSlotIntoView();
  refreshEditorHover();
  updateMenuStats();
  if (ed.ammoOpen) renderAmmoPanel();
}

/* ==========================================================================
   模式切换
   ========================================================================== */
function applyMode(mode) {
  state.mode = mode;
  els.world.dataset.mode = mode;
  document.body.dataset.mode = mode;
  closeHelp();
}

/** 离开编辑器前：取消未提交的改名/弹药面板，自动保存 dirty 改动。 */
function finishEditSessionForLeave() {
  if (ed.renaming) cancelRename(false);
  if (ed.ammoOpen) closeAmmoPanel(false);
  if (ed.dirty) autoSaveLevels();
  cancelDrag();
  ed.hoverPlateIndex = -1;
  ed.eraPreview = null;
  resetHoverInfo();
}

function startEditor() {
  if (!state.levels.length) return false;
  if (state.mode === "edit" && ed.dirty) persistLevelsToStorage(state.levels);
  cancelAim();
  cancelDrag();
  state.game = null;
  state.levelIndex = clamp(state.levelIndex | 0, 0, state.levels.length - 1);
  resetEditorSession();
  applyMode("edit");
  renderSlots();
  renderEditorControls();
  updateEditorStatus(true);
  refreshEditorHover();
  scrollActiveSlotIntoView();
  updateMenuStats();
  focusScreen("edit");
  return true;
}

function exitEditToMenu() {
  if (state.mode !== "edit") return;
  finishEditSessionForLeave();
  cancelAim();
  state.game = null;
  applyMode("menu");
  updateMenuStats();
  try { els.menuStart.focus({ preventScroll: true }); } catch { /* ignore */ }
}

/** ESC / 返回按钮的统一出口：改名由输入框自身处理；弹药面板先关；最后退出编辑器。 */
function requestExitEdit() {
  if (state.mode !== "edit") return;
  if (ed.renaming) { cancelRename(); return; }
  if (ed.ammoOpen) { closeAmmoPanel(); return; }
  exitEditToMenu();
}

function enterSelect() {
  if (state.mode === "edit") finishEditSessionForLeave();
  cancelAim();
  cancelDrag();
  state.game = null;
  applyMode("select");
  renderSelect();
  focusScreen("select");
}

function goMenu() {
  if (state.mode === "edit") finishEditSessionForLeave();
  cancelAim();
  cancelDrag();
  state.game = null;
  applyMode("menu");
  updateMenuStats();
  try { els.menuStart.focus({ preventScroll: true }); } catch { /* ignore */ }
}

function newGame(i) {
  const level = state.levels[i];
  const game = engine.createGame(level, {
    armors: state.armors,
    shells: state.shells,
    levelIndex: i,
    hooks: state.hooks,
  });
  game.infoOpen = false;
  state.game = game;
  return game;
}

/** 切换/进入作战：总是用当前 levels 数组重建一局新游戏。 */
function playLevel(index) {
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= state.levels.length) return false;
  if (state.mode === "edit") finishEditSessionForLeave();
  cancelAim();
  cancelDrag();
  state.levelIndex = i;
  applyMode("play");
  newGame(i);
  resetPlayUiTracking();
  accumulator = 0;
  lastFrameTime = 0;
  updatePlayHud(true);
  focusScreen("play");
  return true;
}

function resetLevel() {
  if (state.mode !== "play" || !state.levels.length) return null;
  cancelAim();
  cancelDrag();
  closeHelp();
  newGame(state.levelIndex);
  resetPlayUiTracking();
  accumulator = 0;
  updatePlayHud(true);
  focusScreen("play");
  return state.game;
}

function nextLevel() {
  if (state.mode !== "play" || !state.game || state.game.over !== "win") return false;
  return playLevel((state.levelIndex + 1) % state.levels.length);
}

function backToSelect() {
  cancelAim();
  cancelDrag();
  state.game = null;
  resetPlayUiTracking();
  applyMode("select");
  renderSelect();
  focusScreen("select");
}

/* ==========================================================================
   音频 / BGM
   ========================================================================== */
function createHooks() {
  return {
    playFx(name) {
      try { if (audioRef) audioRef.playFx(name); } catch { /* 音频故障不影响玩法 */ }
    },
    onFloat(text) {
      try {
        if (typeof text !== "string" || !text) return;
        if (text.startsWith("未穿") || text.startsWith("跳弹")) audioRef && audioRef.playFx("nonpen");
        else if (text.startsWith("砸死")) audioRef && audioRef.playFx("bvvdboom");
        else if (text.startsWith("击穿")) audioRef && audioRef.playFx("penetrate");
      } catch { /* ignore */ }
    },
    onLaunch() {
      state.lastLaunchAt = performance.now();
    },
    onImpact() {
      triggerHitSlowMo(performance.now());
    },
  };
}

function applyBgmUi() {
  const on = !!state.bgmOn;
  els.bgmToggle.setAttribute("aria-pressed", on ? "true" : "false");
  els.bgmToggle.title = `背景音乐：${on ? "开" : "关"}（点击切换）`;
  els.bgmToggle.setAttribute("aria-label", `背景音乐开关，当前${on ? "开" : "关"}`);
  els.bgmSrText.textContent = `背景音乐：${on ? "开" : "关"}`;
}

function setBgmOn(on, persist = true) {
  state.bgmOn = !!on;
  if (persist) persistBgmToStorage(state.bgmOn);
  try { if (audioRef) audioRef.setBgm(state.bgmOn); } catch { /* ignore */ }
  applyBgmUi();
  if (state.bgmOn) {
    try { if (audioRef) audioRef.unlock(); } catch { /* ignore */ }
  }
}

function toggleBgm() {
  setBgmOn(!state.bgmOn);
}

/* ==========================================================================
   快捷键说明浮层
   ========================================================================== */
const HELP_ROWS = {
  menu: [["开始作战", ["Enter", "Space"]], ["关卡设计", ["点击按钮"]], ["快捷键说明", ["F1"]]],
  select: [["进入作战", ["点击卡牌", "Enter"]], ["翻页（超过 8 关）", ["滚轮"]], ["返回主菜单", ["Esc"]]],
  play: [
    ["瞄准 / 发射", ["按住弹丸拖拽", "松开"]],
    ["切换弹种", ["点击底栏", "滚轮", "数字 1–9"]],
    ["查看弹种详情", ["点击右上图标"]],
    ["导弹制导", ["飞行中移动鼠标"]],
    ["攻顶起爆", ["飞行中点击空白处"]],
    ["重打本关", ["R"]],
    ["下一关（胜利后）", ["N"]],
    ["返回选关", ["Esc"]],
  ],
  edit: [
    ["切换工具", ["1", "2", "3"]],
    ["画板 / 放置 / 删除", ["画布拖拽 / 点击"]],
    ["调厚度 T / 半径 r", ["画布上滚轮"]],
    ["切换材质 / 横滚槽位", ["材质条 / 槽位滚轮"]],
    ["保存关卡", ["S"]],
    ["清空本关", ["X"]],
    ["弹药配置面板", ["点击「弹药」", "Esc 关闭"]],
    ["返回主菜单", ["Esc"]],
  ],
};

function renderHelp() {
  const rows = HELP_ROWS[state.mode] || HELP_ROWS.menu;
  const titles = { menu: "主菜单", select: "选择关卡", play: "作战", edit: "关卡编辑器" };
  els.shortcutHelp.innerHTML =
    `<h3>快捷键说明</h3><p class="help-mode">当前：${titles[state.mode] || "主菜单"}</p>` +
    rows.map(([label, keys]) => (
      `<div class="help-row"><span>${esc(label)}</span><span class="help-keys">${keys.map((k) => `<kbd>${esc(k)}</kbd>`).join("")}</span></div>`
    )).join("") +
    `<p class="help-foot">伤害、跳弹、穿深衰减与射速逻辑全部由本地 60 赫兹物理引擎逐步推进；编辑器的改动保存在浏览器本地存储。</p>`;
}

function openHelp() {
  helpOpen = true;
  renderHelp();
  els.shortcutHelp.hidden = false;
  els.helpBtn.setAttribute("aria-expanded", "true");
}

function closeHelp() {
  helpOpen = false;
  els.shortcutHelp.hidden = true;
  els.helpBtn.setAttribute("aria-expanded", "false");
}

function toggleHelp() {
  if (helpOpen) closeHelp();
  else openHelp();
}

/* ==========================================================================
   坐标换算 / 指针输入
   ========================================================================== */
function toLogical(clientX, clientY) {
  const rect = els.canvas.getBoundingClientRect();
  const rw = rect.width || 1;
  const rh = rect.height || 1;
  return { x: ((clientX - rect.left) * W) / rw, y: ((clientY - rect.top) * H) / rh };
}

function clampToStage(p) {
  return { x: clamp(p.x, 0, W), y: clamp(p.y, 0, H) };
}

function isInsideStage(p) {
  return p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H;
}

function updateMouseFromEvent(e) {
  const raw = toLogical(e.clientX, e.clientY);
  if (isInsideStage(raw)) state.mouse = { x: clamp(raw.x, 0, W), y: clamp(raw.y, 0, H) };
  else state.mouse = { x: -1, y: -1 };
  return raw;
}

function clearMouse() {
  state.mouse = { x: -1, y: -1 };
  if (state.mode === "edit") refreshEditorHover();
}

function isAimPointer(e) {
  return aimPointerId === null || e.pointerId === aimPointerId || e.pointerType === "mouse";
}

function isDragPointer(e) {
  return dragPointerId === null || e.pointerId === dragPointerId || e.pointerType === "mouse";
}

/** 取消瞄准但不发射（不扣弹、不触发发射钩子）：把弹丸拉回弹弓锚点后走 releaseAim 的回退分支。 */
function cancelAim() {
  const g = state.game;
  if (g && g.shell && g.shell.state === "aim") {
    engine.updateAim(g, ANCHOR[0], ANCHOR[1]);
    engine.releaseAim(g);
    if (state.mode === "play" && state.game === g) updatePlayHud(true);
  }
  aimPointerId = null;
  if (g && g.aim) g.aim = null;
}

function finishPointerCapture(pointerId) {
  try {
    if (els.canvas.hasPointerCapture && els.canvas.hasPointerCapture(pointerId)) els.canvas.releasePointerCapture(pointerId);
  } catch { /* ignore */ }
}

function onCanvasPointerDown(e) {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const raw = updateMouseFromEvent(e);

  if (state.mode === "play") {
    const g = state.game;
    if (!g) return;
    if (g.infoOpen) { closeInfo(); return; }
    if (g.over) return;
    const b = g.shell;
    if (b.state === "ready") {
      if (engine.startAim(g, raw.x, raw.y)) {
        aimPointerId = e.pointerId;
        try { els.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        e.preventDefault();
      }
    } else if (b.state === "fly" && b.d.top_attack) {
      // 攻顶导弹：飞行中再次点击画布空白 → 立即在当前位置向下起爆
      engine.triggerTopAttack(g);
    }
    return;
  }

  if (state.mode !== "edit") return;
  if (ed.renaming || ed.ammoOpen) return;
  const lv = currentLevel();
  if (!lv) return;
  // 顶部控件区与地面以下不处理放置（DOM 控件本身会拦截点击，这里防坐标擦边）
  if (!(raw.y >= 76 && raw.y <= GROUND)) return;
  const p = clampToStage(raw);
  e.preventDefault();

  if (ed.tool === "plate") {
    if (ed.arn === "爆反") {
      const snap = engine.eraSnap([p.x, p.y], lv.plates, lv.pigs, "爆反", ed.T);
      if (snap) {
        lv.plates.push(snap);
        markDirty();
        refreshEditorHover();
      }
    } else {
      ed.drag = [p.x, p.y, p.x, p.y];
      dragPointerId = e.pointerId;
      try { els.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
  } else if (ed.tool === "pig") {
    lv.pigs.push({ x: p.x, y: p.y, r: ed.r });
    markDirty();
    refreshEditorHover();
  } else if (ed.tool === "erase") {
    const hit = engine.pickEditorTarget(lv, p.x, p.y, GROUND);
    if (hit) {
      if (hit.kind === "pig") lv.pigs.splice(hit.index, 1);
      else lv.plates.splice(hit.index, 1);
      markDirty();
      refreshEditorHover();
    }
  }
}

function finishPlateDrag() {
  const d = ed.drag;
  ed.drag = null;
  dragPointerId = null;
  if (!d) return;
  const len = Math.hypot(d[2] - d[0], d[3] - d[1]);
  if (len > 20) {
    const lv = currentLevel();
    if (lv) {
      const deg = (Math.atan2(d[3] - d[1], d[2] - d[0]) * 180) / Math.PI;
      // 与上游一致：((角度 % 180) - 180)，结果落在 [-180, 0)
      const ang = (((deg % 180) + 180) % 180) - 180;
      lv.plates.push({
        cx: (d[0] + d[2]) / 2,
        cy: (d[1] + d[3]) / 2,
        ln: len + 8,
        t: ed.T,
        ang,
        arn: ed.arn,
      });
      markDirty();
    }
  }
  refreshEditorHover();
}

function onPointerMove(e) {
  const raw = updateMouseFromEvent(e);
  if (state.mode === "play" && state.game) {
    const g = state.game;
    if (g.shell && g.shell.state === "aim" && isAimPointer(e)) {
      engine.updateAim(g, raw.x, raw.y); // 窗口级监听：拖出画布仍可瞄准
    }
    return;
  }
  if (state.mode === "edit") {
    if (ed.drag && isDragPointer(e)) {
      const p = clampToStage(raw);
      ed.drag[2] = p.x;
      ed.drag[3] = p.y;
    }
    refreshEditorHover();
  }
}

function onPointerUp(e) {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  if (state.mode === "play" && state.game) {
    const g = state.game;
    if (g.shell && g.shell.state === "aim" && isAimPointer(e)) {
      const raw = toLogical(e.clientX, e.clientY);
      engine.updateAim(g, raw.x, raw.y);
      engine.releaseAim(g); // 拉距 > 10 发射并扣弹；否则回弹弓
      aimPointerId = null;
      finishPointerCapture(e.pointerId);
      updatePlayHud(true);
    }
    return;
  }
  if (state.mode === "edit" && ed.drag && isDragPointer(e)) {
    const raw = toLogical(e.clientX, e.clientY);
    const p = clampToStage(raw);
    ed.drag[2] = p.x;
    ed.drag[3] = p.y;
    finishPointerCapture(e.pointerId);
    finishPlateDrag();
  }
}

function onPointerCancel(e) {
  if (state.mode === "play" && state.game) {
    const g = state.game;
    if (g.shell && g.shell.state === "aim" && isAimPointer(e)) {
      cancelAim();
      finishPointerCapture(e.pointerId);
    }
  }
  if (state.mode === "edit" && ed.drag && isDragPointer(e)) {
    cancelDrag();
    finishPointerCapture(e.pointerId);
    refreshEditorHover();
  }
}

/* ==========================================================================
   滚轮
   ========================================================================== */
function onWindowWheel(e) {
  if (e.ctrlKey) return;
  if (state.mode === "select") {
    const pages = selectPageCount();
    if (pages > 1 && e.deltaY !== 0) {
      e.preventDefault();
      // 与上游 select_scroll = max(0, scroll - e.y) 对齐：上滚（deltaY<0）→ 后一页
      changeSelectPage(e.deltaY < 0 ? 1 : -1);
    }
    return;
  }
  if (state.mode !== "play" || !state.game) return;
  const g = state.game;
  if (g.infoOpen) {
    // 信息面板打开时滚轮只用于滚动面板内容，不换弹
    const t = e.target;
    const inPanel = t instanceof Element && !!t.closest("#info-panel");
    if (!inPanel) e.preventDefault();
    return;
  }
  if (g.over) return;
  if (e.deltaY === 0) return;
  // 对齐 pygame：MOUSEWHEEL e.y>0 = 上滚。DOM 上滚 deltaY<0，故 e.y 等价于 -sign(deltaY)，
  // 而 engine.cycleShell 内部按 (p - delta) 取索引 → 上滚传 +1，下滚传 -1。
  engine.cycleShell(g, e.deltaY < 0 ? 1 : -1);
  e.preventDefault();
  updatePlayHud(true);
}

function onCanvasWheel(e) {
  if (state.mode !== "edit") return;
  if (ed.renaming || ed.ammoOpen) return;
  if (e.deltaY === 0) return;
  e.preventDefault();
  // 浏览器 deltaY<0 = 向上滚；上游编辑器中 e.y>0（上滚）增加 T/r
  adjustEditorParam(e.deltaY < 0);
}

function onSlotsWheel(e) {
  if (state.mode !== "edit" || ed.ammoOpen) return;
  if (e.deltaY === 0 && e.deltaX === 0) return;
  e.preventDefault();
  e.stopPropagation();
  // 与上游 slot_scroll -= e.y 对齐：上滚（deltaY<0）→ 向右查看后面的槽位
  const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? -e.deltaY : e.deltaX;
  els.levelSlots.scrollLeft += delta;
}

function onMaterialWheel(e) {
  if (state.mode !== "edit" || ed.tool !== "plate") return;
  if (e.deltaY === 0) return;
  e.preventDefault();
  e.stopPropagation();
  const idx = Math.max(0, ARMOR_ORDER.indexOf(ed.arn));
  const next = (idx + (e.deltaY < 0 ? 1 : -1) + ARMOR_ORDER.length) % ARMOR_ORDER.length;
  setEditorMaterial(ARMOR_ORDER[next]);
}

/* ==========================================================================
   键盘
   ========================================================================== */
function isTextEntryTarget(t) {
  if (!(t instanceof Element)) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function isButtonTarget(t) {
  return t instanceof Element && !!t.closest('button, a[href], [role="button"], input[type="button"], input[type="submit"]');
}

function onSelectArrow(key) {
  const cards = Array.from(els.selectGrid.querySelectorAll(".level-card"));
  if (!cards.length) return false;
  const ae = document.activeElement;
  let i = cards.indexOf(ae);
  if (i < 0) {
    if (ae === els.screenSelect || ae === document.body) i = 0;
    else return false;
  }
  let next = i;
  if (key === "ArrowLeft") next = i - 1;
  else if (key === "ArrowRight") next = i + 1;
  else if (key === "ArrowUp") next = i - 4;
  else if (key === "ArrowDown") next = i + 4;
  if (next < 0 || next >= cards.length || next === i) return false;
  cards[next].focus();
  return true;
}

function playCardFromKeyboard() {
  const cards = Array.from(els.selectGrid.querySelectorAll(".level-card"));
  if (!cards.length) return;
  const cur = cards.find((c) => Number(c.getAttribute("data-level-index")) === state.levelIndex);
  const target = cur || cards[0];
  playLevel(Number(target.getAttribute("data-level-index")));
}

function onKeyDown(e) {
  if (isTextEntryTarget(e.target)) return; // 改名输入框自行处理 Enter / Esc / 输入法
  if (e.isComposing || e.keyCode === 229) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  const target = e.target;

  if (k === "F1") {
    e.preventDefault();
    toggleHelp();
    return;
  }
  if (k === "Escape" && helpOpen) {
    e.preventDefault();
    closeHelp();
    return;
  }

  if (state.mode === "menu") {
    if (k === "Enter" || k === " ") {
      // 菜单内按钮（开始作战 / 关卡设计）走原生 click；焦点停在 BGM、帮助等常驻按钮时
      // Enter 仍按契约进入选关（Space 保留原生按钮激活，便于键盘切换 BGM）。
      const inMenuScreen = target instanceof Element && !!target.closest("#screen-menu");
      if (inMenuScreen && isButtonTarget(target)) return;
      if (k === " " && isButtonTarget(target)) return;
      e.preventDefault();
      if (!e.repeat) enterSelect();
    }
    return;
  }

  if (state.mode === "select") {
    if (k === "Escape") {
      e.preventDefault();
      goMenu();
      return;
    }
    if (k === "ArrowLeft" || k === "ArrowRight" || k === "ArrowUp" || k === "ArrowDown") {
      if (onSelectArrow(k)) e.preventDefault();
      return;
    }
    if (k === "Enter" || k === " ") {
      const inSelectScreen = target instanceof Element && !!target.closest("#screen-select");
      if (inSelectScreen && isButtonTarget(target)) return; // 卡牌 / 翻页按钮由原生 click 处理
      if (k === " " && isButtonTarget(target)) return;
      e.preventDefault();
      if (!e.repeat) playCardFromKeyboard();
    }
    return;
  }

  if (state.mode === "play") {
    const g = state.game;
    if (!g) return;
    const lower = k.length === 1 ? k.toLowerCase() : k;
    if (k === "Escape") {
      e.preventDefault();
      backToSelect();
      return;
    }
    if (lower === "r") {
      e.preventDefault();
      if (!e.repeat) resetLevel();
      return;
    }
    if (lower === "n") {
      if (g.over === "win") {
        e.preventDefault();
        if (!e.repeat) nextLevel();
      }
      return;
    }
    if (k >= "1" && k <= "9") {
      if (!g.over) {
        engine.chooseNumberKey(g, Number(k));
        updatePlayHud(true);
      }
    }
    return;
  }

  if (state.mode === "edit") {
    if (ed.renaming) return;
    if (k === "Escape") {
      e.preventDefault();
      requestExitEdit();
      return;
    }
    if (k.length === 1 && (k === "s" || k === "S")) {
      e.preventDefault();
      explicitSave();
      return;
    }
    if (k.length === 1 && (k === "x" || k === "X")) {
      e.preventDefault();
      clearCurrentLevel();
      return;
    }
    if (k === "1") { e.preventDefault(); setTool("plate"); return; }
    if (k === "2") { e.preventDefault(); setTool("pig"); return; }
    if (k === "3") { e.preventDefault(); setTool("erase"); return; }
  }
}

/* ==========================================================================
   事件绑定
   ========================================================================== */
function bindEvents() {
  // ---- 菜单 / 选关 ----
  els.menuStart.addEventListener("click", enterSelect);
  els.menuEditor.addEventListener("click", startEditor);
  els.selectGrid.addEventListener("click", (e) => {
    const t = e.target;
    const card = t instanceof Element ? t.closest('[data-testid="level-card"]') : null;
    if (!card) return;
    playLevel(Number(card.getAttribute("data-level-index")));
  });
  els.selectPrev.addEventListener("click", () => changeSelectPage(-1));
  els.selectNext.addEventListener("click", () => changeSelectPage(1));

  // ---- 作战 HUD 控件 ----
  els.shellInfoBtn.addEventListener("click", () => {
    const g = state.game;
    if (state.mode !== "play" || !g) return;
    setInfoOpen(!g.infoOpen);
  });
  els.infoPanel.addEventListener("click", (e) => {
    const t = e.target;
    if (t instanceof Element && t.closest(".info-close")) setInfoOpen(false);
  });
  // 信息面板打开时：点击面板与右上图标以外的 DOM 控件只关闭面板，不触发该控件（与上游一致）
  els.screenPlay.addEventListener("click", (e) => {
    const g = state.game;
    if (state.mode !== "play" || !g || !g.infoOpen || g.over) return;
    const t = e.target;
    if (t instanceof Element && (t.closest("#shell-info-btn") || t.closest("#info-panel") || t.closest("#result-overlay"))) return;
    closeInfo();
    e.preventDefault();
    e.stopPropagation();
  }, true);
  els.ammoBar.addEventListener("click", (e) => {
    const t = e.target;
    const btn = t instanceof Element ? t.closest(".ammo-slot") : null;
    if (!btn) return;
    const g = state.game;
    if (state.mode !== "play" || !g || g.over) return;
    const idx = Number(btn.getAttribute("data-shell-index"));
    if (!Number.isFinite(idx) || idx === g.selected) return;
    if (engine.selectShell(g, idx)) updatePlayHud(true);
  });
  els.btnNext.addEventListener("click", nextLevel);
  els.btnRetry.addEventListener("click", resetLevel);
  els.btnSelect.addEventListener("click", backToSelect);

  // ---- 常驻：BGM / 帮助 ----
  els.bgmToggle.addEventListener("click", toggleBgm);
  els.helpBtn.addEventListener("click", toggleHelp);

  // ---- 编辑器：槽位行 / 第二行 / 工具栏 / 材质条 ----
  els.levelSlots.addEventListener("click", (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest("#new-level-btn")) { newLevel(); return; }
    const slot = t.closest('[data-testid="level-slot"]');
    if (slot) selectSlot(Number(slot.getAttribute("data-level-index")));
  });
  els.levelSlots.addEventListener("wheel", onSlotsWheel, { passive: false });
  els.renameLevelBtn.addEventListener("click", openRename);
  els.deleteLevelBtn.addEventListener("click", deleteCurrentLevel);
  els.ammoPanelBtn.addEventListener("click", toggleAmmoPanel);
  els.editorSave.addEventListener("click", () => explicitSave());
  els.editorClear.addEventListener("click", clearCurrentLevel);
  els.editorExit.addEventListener("click", requestExitEdit);
  for (const [tool, btn] of [["plate", els.toolPlate], ["pig", els.toolPig], ["erase", els.toolErase]]) {
    btn.addEventListener("click", () => setTool(tool));
  }
  els.materialBar.addEventListener("click", (e) => {
    const t = e.target;
    const chip = t instanceof Element ? t.closest('[data-testid="material-chip"]') : null;
    if (chip) setEditorMaterial(chip.getAttribute("data-material"));
  });
  els.materialBar.addEventListener("wheel", onMaterialWheel, { passive: false });

  // ---- 编辑器：改名 ----
  els.renameInput.addEventListener("keydown", onRenameKeyDown);
  els.renameInput.addEventListener("input", onRenameInputEvent);
  els.renameInput.addEventListener("blur", onRenameBlur);

  // ---- 编辑器：弹药面板 ----
  els.ammoBackdrop.addEventListener("click", () => closeAmmoPanel());
  els.ammoPanelClose.addEventListener("click", () => closeAmmoPanel());
  els.ammoMagList.addEventListener("click", (e) => {
    const t = e.target;
    const row = t instanceof Element ? t.closest('[data-testid="ammo-mag-row"]') : null;
    if (!row) return;
    addAmmoAt(Number(row.getAttribute("data-shell-index")));
  });
  els.ammoBayList.addEventListener("click", (e) => {
    const t = e.target;
    const row = t instanceof Element ? t.closest('[data-testid="ammo-bay-row"]') : null;
    if (!row) return;
    removeBayAt(Number(row.getAttribute("data-bay-index")));
  });
  els.ammoMagList.addEventListener("pointerover", onMagPointerOver);
  els.ammoMagList.addEventListener("pointerout", onMagPointerOut);
  els.ammoMagList.addEventListener("pointerleave", resetHoverInfo);
  els.ammoMagList.addEventListener("scroll", () => {
    if (ed.hoverRow !== null || ed.hoverShow !== -1) resetHoverInfo();
  }, { passive: true });
  els.ammoBayList.addEventListener("scroll", () => { /* 右列独立滚动，与左列悬停无关 */ }, { passive: true });

  // ---- 画布指针（真实 canvas 事件） ----
  els.canvas.addEventListener("pointerdown", onCanvasPointerDown);
  els.canvas.addEventListener("wheel", onCanvasWheel, { passive: false });
  els.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerCancel);

  // ---- 滚轮 / 键盘 ----
  window.addEventListener("wheel", onWindowWheel, { passive: false });
  window.addEventListener("keydown", onKeyDown);

  // ---- 指针离开 / 失焦 / 页面隐藏 ----
  document.addEventListener("pointerout", (e) => {
    if (!e.relatedTarget) clearMouse();
  });
  window.addEventListener("blur", () => {
    if (state.mode === "play") cancelAim();
    if (state.mode === "edit") { cancelDrag(); }
    clearMouse();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      flushDirtyOnHide();
      if (state.mode === "play") cancelAim();
      if (state.mode === "edit") cancelDrag();
    }
    accumulator = 0;
    lastFrameTime = 0;
  });
  window.addEventListener("pagehide", flushDirtyOnHide);
  window.addEventListener("beforeunload", flushDirtyOnHide);

  // 点击快捷键浮层以外的地方：收起浮层，但让本次点击继续生效
  document.addEventListener("pointerdown", (e) => {
    if (!helpOpen) return;
    const t = e.target;
    if (t instanceof Element && (t.closest("#shortcut-help") || t.closest("#help-btn"))) return;
    closeHelp();
  }, true);

  // 首次用户手势解锁 WebAudio（capture 阶段先于业务逻辑）
  const unlockAudio = () => {
    try { if (audioRef) audioRef.unlock(); } catch { /* 音频故障静默 */ }
  };
  window.addEventListener("pointerdown", unlockAudio, { capture: true, passive: true });
  window.addEventListener("keydown", unlockAudio, { capture: true });
  window.addEventListener("touchstart", unlockAudio, { capture: true, passive: true });

  // ---- 视口适配 ----
  window.addEventListener("resize", queueFit);
  if (window.visualViewport) window.visualViewport.addEventListener("resize", queueFit);
  window.addEventListener("orientationchange", queueFit);
  if (typeof ResizeObserver !== "undefined") {
    try {
      const ro = new ResizeObserver(queueFit);
      ro.observe(els.pageHead);
      ro.observe(els.pageFoot);
    } catch { /* ignore */ }
  }
  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
    document.fonts.ready.then(queueFit).catch(() => {});
  }
}

/* ==========================================================================
   舞台适配 / 画布尺寸
   ========================================================================== */
function fitStage() {
  if (!els.viewport) return;
  const vw = Math.max(0, document.documentElement.clientWidth || window.innerWidth || 0);
  const vh = Math.max(0, window.innerHeight || document.documentElement.clientHeight || 0);
  const headH = els.pageHead ? els.pageHead.offsetHeight : 0;
  const footH = els.pageFoot ? els.pageFoot.offsetHeight : 0;
  // 与 CSS 对齐：page-main 左右 padding 12 + 舞台边框 5；上下 padding 2 + 6 + 边框 5 + 5 + 2px 余量
  const availW = vw - 2 * (12 + 5);
  const availH = vh - headH - footH - (2 + 6 + 2 * 5 + 2);
  let scale = Math.min(availW / W, availH / H);
  if (!Number.isFinite(scale) || scale <= 0) scale = 0.2;
  scale = Math.max(0.12, Math.floor(scale * 1000) / 1000);
  state.scale = scale;
  els.viewport.style.width = `${Math.floor(W * scale * 100) / 100}px`;
  els.viewport.style.height = `${Math.floor(H * scale * 100) / 100}px`;
  els.world.style.setProperty("--stage-scale", String(scale));
}

function queueFit() {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => {
    fitQueued = false;
    fitStage();
  });
}

function setupCanvas() {
  const dpr = Math.max(1, Number(window.devicePixelRatio) || 1);
  // 至少 2 倍超采样；高 DPR 下最高 3 倍，避免 4K 屏占用过多显存
  const res = Math.min(3, Math.max(2, Math.ceil(dpr * 1.25)));
  els.canvas.width = W * res;
  els.canvas.height = H * res;
  context2d = els.canvas.getContext("2d");
}

/* ==========================================================================
   主循环：rAF + 固定 60Hz 累加器（每帧最多补 4 步）；renderScene 每帧一次
   ========================================================================== */
function draw(now) {
  if (!context2d) return;
  const mode = state.mode;
  const view = {
    mode,
    time: now / 1000,
    mouse: { x: state.mouse.x, y: state.mouse.y },
    // 渲染用只读插值代理：慢放/任意卡顿时按 accumulator 在 60Hz 步之间平滑补帧。
    game: mode === "play" ? (renderFrameGame || state.game) : null,
    level: mode === "edit" ? currentLevel() : null,
    armors: state.armors,
    levelIndex: state.levelIndex,
    editor: mode === "edit" ? {
      tool: ed.tool,
      T: ed.T,
      r: ed.r,
      arn: ed.arn,
      drag: ed.drag ? [ed.drag[0], ed.drag[1], ed.drag[2], ed.drag[3]] : null,
      hoverPlateIndex: ed.hoverPlateIndex,
      eraPreview: ed.eraPreview,
    } : null,
  };
  const c2d = context2d;
  c2d.setTransform(els.canvas.width / W, 0, 0, els.canvas.height / H, 0, 0);
  c2d.globalAlpha = 1;
  c2d.globalCompositeOperation = "source-over";
  c2d.save();
  try {
    renderSceneImpl(c2d, view);
  } catch (err) {
    try { c2d.restore(); } catch { /* ignore */ }
    if (!renderErrLogged) {
      console.error("[3BM60] renderScene 异常，已回退内置占位渲染：", err);
      renderErrLogged = true;
    }
    c2d.save();
    try { fallbackRenderScene(c2d, view); } catch { /* ignore */ }
    try { c2d.restore(); } catch { /* ignore */ }
    return;
  }
  try { c2d.restore(); } catch { /* ignore */ }
}

function loop(now) {
  requestAnimationFrame(loop);
  if (!lastFrameTime) lastFrameTime = now;
  let dt = now - lastFrameTime;
  lastFrameTime = now;
  if (!(dt > 0)) dt = 0;
  if (dt > STEP_MS * MAX_STEPS) dt = STEP_MS * MAX_STEPS; // 切后台/卡顿最多补 4 步，不爆帧

  if (hitSlowWasActive && !(now < hitSlowUntil)) {
    hitSlowWasActive = false;
    if (els.world) els.world.dataset.slowmo = "false";
    // 慢放结束后补一次 HUD 渲染，放出此前被压住的结算层。
    if (state.mode === "play" && state.game) updatePlayHud(false);
  }

  if (state.mode === "play" && state.game && !document.hidden) {
    accumulator += dt * hitSlowMoScaleAt(now);
    let steps = 0;
    while (accumulator >= STEP_MS && steps < MAX_STEPS) {
      const g = state.game;
      if (!g) break;
      // 记下本步之前的渲染状态，步后用 prev→current 的帧间插值。
      prevRenderState = snapshotRenderState(g);
      // 先更新鼠标坐标（state.mouse 已在 pointermove 中更新），再推进物理
      engine.stepGame(g, [state.mouse.x, state.mouse.y]);
      engine.stepEffects(g);
      accumulator -= STEP_MS;
      steps += 1;
      updatePlayHud(false); // step 后同步 DOM HUD / 底栏 / 详情 / 结算
    }
    if (accumulator > STEP_MS * MAX_STEPS) accumulator = 0; // 丢弃异常积压
    const alpha = Math.max(0, Math.min(1, accumulator / STEP_MS));
    renderFrameGame = prevRenderState
      ? buildInterpolatedGame(state.game, prevRenderState, alpha)
      : null;
  } else {
    accumulator = 0;
    renderFrameGame = null;
  }

  draw(now);
}

/* ==========================================================================
   初始化
   ========================================================================== */
async function fetchJson(rel) {
  const url = new URL(`./data/${rel}`, import.meta.url);
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`无法加载 ${rel}（HTTP ${res.status}）`);
  return res.json();
}

function showFatal(err) {
  console.error("[3BM60] 初始化失败：", err);
  let box = document.getElementById("fatal-overlay");
  const host = els.world || document.body;
  if (!box) {
    box = document.createElement("div");
    box.id = "fatal-overlay";
    box.className = "fatal-overlay";
    box.setAttribute("role", "alert");
    box.innerHTML = `<div class="fatal-card paper-card"><h2>加载失败</h2><p class="fatal-msg"></p><p class="fatal-hint">请确认通过 HTTP 静态服务器从仓库根目录打开页面，并检查 src/data 资源是否完整。</p></div>`;
    host.appendChild(box);
  }
  const msg = box.querySelector(".fatal-msg");
  if (msg) msg.textContent = String((err && err.message) || err || "未知错误");
}

function installTestHooks() {
  window.__app = {
    getMode: () => state.mode,
    getGame: () => state.game,
    getLevels: () => state.levels,
    getCurrentLevelIndex: () => state.levelIndex,
    getSlowMo: () => {
      const now = performance.now();
      return {
        active: hitSlowMoActive(now),
        scale: hitSlowMoScaleAt(now),
        remainingMs: Math.max(0, hitSlowUntil - now),
        triggerCount: hitSlowTriggerCount,
        interpolating: !!renderFrameGame,
        alpha: Math.max(0, Math.min(1, accumulator / STEP_MS)),
      };
    },
    getEditorState: () => ({
      mode: state.mode,
      tool: ed.tool,
      T: ed.T,
      r: ed.r,
      arn: ed.arn,
      drag: ed.drag ? ed.drag.slice(0, 4) : null,
      hoverPlateIndex: ed.hoverPlateIndex,
      eraPreview: ed.eraPreview ? { ...ed.eraPreview } : null,
      dirty: ed.dirty,
      saved: !ed.dirty,
      renaming: ed.renaming,
      renameValue: ed.renaming ? els.renameInput.value : "",
      ammoOpen: ed.ammoOpen,
      cur: state.levelIndex,
      levelIndex: state.levelIndex,
      hoverRow: ed.hoverRow,
      hoverShow: ed.hoverShow,
    }),
    playLevel: (i) => playLevel(i),
    startEditor: () => startEditor(),
    saveLevels: () => explicitSave(),
    resetLevel: () => resetLevel(),
    engine,
    data: { shells: state.shells, armors: state.armors, provenance: state.provenance },
  };
}

async function init() {
  collectEls();
  setupCanvas();

  const visualPromise = loadVisualModules();
  const [shellsJson, armorsJson, defaultsJson] = await Promise.all([
    fetchJson("shells.json"),
    fetchJson("armors.json"),
    fetchJson("levels-default.json"),
  ]);
  let provenance = null;
  try { provenance = await fetchJson("provenance.json"); } catch { provenance = null; }
  await visualPromise;

  if (!shellsJson || !Array.isArray(shellsJson.shells) || shellsJson.shells.length === 0) throw new Error("shells.json 数据格式错误");
  if (!armorsJson || !armorsJson.armors || typeof armorsJson.armors !== "object") throw new Error("armors.json 数据格式错误");
  if (!defaultsJson || !Array.isArray(defaultsJson.levels) || defaultsJson.levels.length === 0) throw new Error("levels-default.json 数据格式错误");

  state.shells = shellsJson.shells;
  state.armors = armorsJson.armors;
  state.provenance = provenance;
  state.levels = loadStoredLevels(defaultsJson.levels, state.armors);
  state.bgmOn = loadStoredBgm();
  audioRef = createAudio({ bgmOn: state.bgmOn });
  state.hooks = createHooks();

  buildMaterialBar();
  applyBgmUi();
  renderSelect();
  updateMenuStats();
  renderHelp();
  bindEvents();

  applyMode("menu");
  fitStage();
  queueFit();

  installTestHooks();
  document.documentElement.dataset.appReady = "1";
  window.__appReady = true;

  lastFrameTime = 0;
  requestAnimationFrame(loop);
}

// 顶层 await：模块求值完成（load 事件触发）时 __app 已就绪；失败则展示错误卡片。
try {
  await init();
} catch (err) {
  showFatal(err);
}
