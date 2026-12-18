// src/renderer.js — 完整场景渲染（Canvas 2D，逻辑坐标 900×600）。
// 视觉方向：战地手册 / 蓝图 × 街机弹道；纸白、蓝图蓝、墨钢、信号橙。
// 约束：
//  - 只读 view / game / level，不修改任何状态，也不推进特效计时（由 engine.stepEffects 负责）。
//  - 模块求值时不访问 document；静态背景层在首次 renderScene 时按 mode 懒生成并缓存。
//  - 不画 HUD / 弹药栏 / 信息面板 / 结果层 / BGM（DOM 覆盖层负责）。
//  - 不联网加载资源；只异步加载本地 BVVD 原图（assets/bvvd.png），中文使用系统字体栈。
//
// play 模式绘制顺序（与 upstream handle_play 一致）：
//   背景/地面/弹弓 → 瞄准预测点(仅 aim，60 步) → 拉弓带+弹丸(ready/aim)
//   → 装甲板(生存 或 ghost>0；悬停高亮) → BVVD → 飞行弹丸(含尾迹)
//   → 悬停材质标注（最上层） → 射流扇形 → 爆炸 → 火花 → 飘字。

import {
  W, H, GROUND, ANCHOR, GRAVITY, POWER_BASE,
  JET_T, JET_GROW, JET_RAYS, BOOM_T, MM2PX, FRAG_T,
} from "./constants.js";
import { Plate } from "./engine.js";
import { drawShellSprite } from "./icons.js";

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

// 系统字体栈（中文显示字体）；不加载任何网络字体
const FONT_UI = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", "Hiragino Sans GB", sans-serif';
const FONT_MONO = '"Cascadia Mono", "Consolas", "SFMono-Regular", "Menlo", "Courier New", monospace';

const PAL = {
  ink: "#1b2430",
  inkDeep: "#111923",
  inkSoft: "#31475c",
  paper: "#f4eddb",
  paperHi: "#fbf7ec",
  orange: "#e67814",
  orangeHi: "#ff961e",
  amber: "#f4b23c",
  cream: "#fff6e3",
  red: "#c82828",
  blue: "#325ac8",
  steelHi: "#c9d2de",
  steelLo: "#2c3442",
};

// 弹弓叉尖位置（用于拉弓带；静态装饰）
const FORK_L = [ANCHOR[0] - 22, ANCHOR[1] - 16];
const FORK_R = [ANCHOR[0] + 22, ANCHOR[1] - 16];

// 封面主视觉用的占位弹种（不依赖 shells.json；仅驱动图标分层）
const HERO_SHELL = {
  name: "__cover_apfsds__", typ: "APFSDS", pen: 578, jet_pen: null, fill: null, mass: 4.6,
  color: [255, 190, 90], top_attack: false,
};

/* ============================ 小工具 ============================ */

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function fmtG(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "0";
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 1000) / 1000);
}

/** 确定性伪随机（mulberry32），只用于静态纹理生成。 */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function colorTriple(c, fallback) {
  if (Array.isArray(c) && c.length >= 3) {
    return [num(c[0], fallback[0]), num(c[1], fallback[1]), num(c[2], fallback[2])];
  }
  return fallback;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, Math.min(Math.abs(w), Math.abs(h)) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

function polyPath(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

/** 在纸底上撒细小颗粒（只应在静态层里调用）。 */
function sprinkle(ctx, seed, count, x0, y0, x1, y1, palette, rmin, rmax, amin, amax) {
  const r = rng(seed);
  ctx.save();
  for (let i = 0; i < count; i += 1) {
    const x = x0 + r() * (x1 - x0);
    const y = y0 + r() * (y1 - y0);
    const rad = rmin + r() * (rmax - rmin);
    const col = palette[Math.floor(r() * palette.length)];
    ctx.fillStyle = `rgba(${col}, ${(amin + r() * (amax - amin)).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(x, y, rad, rad * (0.5 + r() * 0.7), r() * Math.PI, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawVignette(ctx, strength = 0.16) {
  const g = ctx.createRadialGradient(W / 2, H * 0.46, Math.min(W, H) * 0.34, W / 2, H * 0.5, Math.max(W, H) * 0.74);
  g.addColorStop(0, "rgba(24, 20, 14, 0)");
  g.addColorStop(0.7, `rgba(24, 20, 14, ${(strength * 0.35).toFixed(3)})`);
  g.addColorStop(1, `rgba(24, 20, 14, ${strength.toFixed(3)})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

/** 蓝图底格：60px 细线 + 180px 主线 + 十字标。 */
function drawBlueprintGrid(ctx, x0, y0, x1, y1, opt = {}) {
  const step = opt.step || 60;
  const majorEvery = opt.majorEvery || 180;
  const minor = opt.minor == null ? 0.045 : opt.minor;
  const major = opt.major == null ? 0.07 : opt.major;
  const crossA = opt.cross == null ? 0.14 : opt.cross;
  ctx.save();
  for (let x = 0; x <= W; x += step) {
    ctx.strokeStyle = `rgba(38, 68, 92, ${x % majorEvery === 0 ? major : minor})`;
    ctx.lineWidth = x % majorEvery === 0 ? 1.1 : 0.8;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, y0);
    ctx.lineTo(x + 0.5, y1);
    ctx.stroke();
  }
  for (let y = 60; y <= H; y += step) {
    if (y < y0 || y > y1) continue;
    ctx.strokeStyle = `rgba(38, 68, 92, ${y % majorEvery === 0 ? major : minor})`;
    ctx.lineWidth = y % majorEvery === 0 ? 1.1 : 0.8;
    ctx.beginPath();
    ctx.moveTo(x0, y + 0.5);
    ctx.lineTo(x1, y + 0.5);
    ctx.stroke();
  }
  // 十字标
  ctx.strokeStyle = `rgba(38, 68, 92, ${crossA})`;
  ctx.lineWidth = 1;
  for (let x = 60; x < x1; x += 120) {
    for (let y = 60; y < y1; y += 120) {
      if (x < x0 || y < y0) continue;
      ctx.beginPath();
      ctx.moveTo(x - 3.5, y + 0.5);
      ctx.lineTo(x + 3.5, y + 0.5);
      ctx.moveTo(x + 0.5, y - 3.5);
      ctx.lineTo(x + 0.5, y + 3.5);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawCloudBars(ctx, x, y, w, rows, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  for (let r = 0; r < rows; r += 1) {
    const taper = 1 - (Math.abs(r - (rows - 1) / 2) / (rows + 1)) * 0.6;
    const ww = w * taper * (0.74 + 0.26 * (((r * 7) % 3) / 2));
    const xx = x - ww / 2 + (r % 2 ? 9 : -5);
    ctx.lineWidth = 3.4 - r * 0.4;
    ctx.beginPath();
    ctx.moveTo(xx, y + r * 6.5);
    ctx.lineTo(xx + ww, y + r * 6.5);
    ctx.stroke();
  }
  ctx.restore();
}

/* ============================ 静态背景层缓存 ============================ */

const LAYER_CACHE = new Map();
// 主画布 backing store 至少 2×（高 DPR 下最多 3×）。静态层按 ctx 当前缩放取整档位缓存，
// 最多保留 4 个档位组合（≈ 每档 900×600×scale²×4 字节），避免长时间浏览后显存堆积。
const LAYER_CACHE_MAX = 4;
const LAYER_SCALE_MAX = 3;

function layerScaleOf(ctx) {
  let scale = 1;
  try {
    const m = typeof ctx.getTransform === "function" ? ctx.getTransform() : null;
    if (m && Number.isFinite(m.a) && m.a > 0) scale = m.a;
  } catch (err) {
    scale = 1;
  }
  return Math.max(1, Math.min(LAYER_SCALE_MAX, Math.round(scale * 2) / 2));
}

/** 取得（必要时生成）对应模式 / 设备像素比的离线背景层；无 DOM 时返回 null。 */
function getStaticLayer(mode, ctx) {
  if (typeof document === "undefined") return null;
  // 无 document 但有 globalThis.OffscreenCanvas 的环境（Worker / 测试）也能缓存
  const scale = layerScaleOf(ctx);
  const key = `${mode}@${scale}`;
  const hit = LAYER_CACHE.get(key);
  if (hit) {
    LAYER_CACHE.delete(key);
    LAYER_CACHE.set(key, hit);
    return hit;
  }
  let cv = null;
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    cv = document.createElement("canvas");
  } else if (typeof OffscreenCanvas !== "undefined") {
    cv = new OffscreenCanvas(W, H);
  }
  if (!cv) return null;
  cv.width = Math.round(W * scale);
  cv.height = Math.round(H * scale);
  const g = cv.getContext("2d");
  if (!g) return null;
  g.scale(cv.width / W, cv.height / H);
  drawBackdrop(g, mode);
  LAYER_CACHE.set(key, cv);
  while (LAYER_CACHE.size > LAYER_CACHE_MAX) {
    LAYER_CACHE.delete(LAYER_CACHE.keys().next().value);
  }
  return cv;
}

function paintStatic(ctx, mode) {
  const layer = getStaticLayer(mode, ctx);
  if (layer) ctx.drawImage(layer, 0, 0, layer.width, layer.height, 0, 0, W, H);
  else drawBackdrop(ctx, mode);
}

/** 仅供测试 / 主题切换：清空静态背景缓存。 */
export function __clearRendererCache() {
  LAYER_CACHE.clear();
}

/* ============================ BVVD 原图（异步加载） ============================ */
// 上游 pic/bvvd.png，MIT；放在随站发布的 assets/ 下。原仓库按正方形边长 int(r×2.2)
// 居中绘制。加载完成前继续用旧占位靶标，完成后清掉静态背景缓存让菜单/选关也换图。
let bvvdSprite = null;
let bvvdSpriteState = "idle";

function getBvvdSprite() {
  if (bvvdSpriteState === "idle") {
    if (typeof Image === "undefined") {
      bvvdSpriteState = "unavailable";
      return null;
    }
    bvvdSpriteState = "loading";
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      bvvdSprite = img;
      bvvdSpriteState = "ready";
      if (typeof document !== "undefined" && document.documentElement) {
        document.documentElement.dataset.bvvdSprite = "ready";
      }
      LAYER_CACHE.clear();
    };
    img.onerror = () => {
      bvvdSpriteState = "failed";
      if (typeof document !== "undefined" && document.documentElement) {
        document.documentElement.dataset.bvvdSprite = "failed";
      }
    };
    img.src = new URL("../assets/bvvd.png", import.meta.url).href;
  }
  return bvvdSpriteState === "ready" ? bvvdSprite : null;
}

/* ============================ 背景元素 ============================ */

/** 日光光晕 + 测距刻度盘（天空右上，play 用）。 */
function drawSunDial(ctx, cx, cy, alpha = 1) {
  const rg = ctx.createRadialGradient(cx, cy, 4, cx, cy, 214);
  rg.addColorStop(0, `rgba(255, 208, 132, ${0.62 * alpha})`);
  rg.addColorStop(0.3, `rgba(255, 198, 122, ${0.3 * alpha})`);
  rg.addColorStop(1, "rgba(255, 198, 122, 0)");
  ctx.fillStyle = rg;
  ctx.beginPath();
  ctx.arc(cx, cy, 214, 0, TAU);
  ctx.fill();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = `rgba(38, 66, 90, ${0.2 * alpha})`;
  ctx.lineWidth = 1;
  for (const r of [58, 88, 126]) {
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.stroke();
  }
  ctx.setLineDash([2, 7]);
  ctx.beginPath();
  ctx.arc(0, 0, 106, -2.5, 0.35);
  ctx.stroke();
  ctx.setLineDash([]);
  for (let i = 0; i < 48; i += 1) {
    const a = i * 7.5 * DEG;
    const major = i % 4 === 0;
    ctx.strokeStyle = `rgba(38, 66, 90, ${(major ? 0.28 : 0.16) * alpha})`;
    ctx.lineWidth = major ? 1.3 : 0.8;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * (major ? 121 : 125), Math.sin(a) * (major ? 121 : 125));
    ctx.lineTo(Math.cos(a) * 132, Math.sin(a) * 132);
    ctx.stroke();
  }
  // 信号橙扫掠弧
  ctx.strokeStyle = `rgba(230, 120, 20, ${0.62 * alpha})`;
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(0, 0, 106, 0.16, 0.86);
  ctx.stroke();
  // 日轮
  ctx.beginPath();
  ctx.arc(0, 0, 36, 0, TAU);
  ctx.fillStyle = `rgba(247, 196, 110, ${0.94 * alpha})`;
  ctx.fill();
  ctx.strokeStyle = `rgba(184, 102, 24, ${0.55 * alpha})`;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 46, 0, TAU);
  ctx.strokeStyle = `rgba(184, 102, 24, ${0.3 * alpha})`;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

/** 远山（两层剪影 + 等高线）。 */
function drawRidges(ctx) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, 486);
  ctx.bezierCurveTo(90, 446, 180, 458, 264, 482);
  ctx.bezierCurveTo(350, 452, 450, 444, 548, 470);
  ctx.bezierCurveTo(650, 440, 760, 452, 900, 472);
  ctx.lineTo(900, GROUND);
  ctx.lineTo(0, GROUND);
  ctx.closePath();
  ctx.fillStyle = "rgba(84, 118, 144, 0.28)";
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(0, 505);
  ctx.bezierCurveTo(110, 478, 190, 492, 300, 504);
  ctx.bezierCurveTo(420, 486, 520, 492, 640, 506);
  ctx.bezierCurveTo(760, 486, 840, 492, 900, 500);
  ctx.lineTo(900, GROUND);
  ctx.lineTo(0, GROUND);
  ctx.closePath();
  ctx.fillStyle = "rgba(54, 88, 114, 0.3)";
  ctx.fill();

  ctx.strokeStyle = "rgba(255, 246, 228, 0.3)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, 505);
  ctx.bezierCurveTo(110, 478, 190, 492, 300, 504);
  ctx.bezierCurveTo(420, 486, 520, 492, 640, 506);
  ctx.bezierCurveTo(760, 486, 840, 492, 900, 500);
  ctx.stroke();

  // 更远的山脊线（装饰等高线）
  ctx.strokeStyle = "rgba(50, 84, 110, 0.16)";
  ctx.beginPath();
  ctx.moveTo(0, 462);
  ctx.bezierCurveTo(120, 414, 220, 430, 330, 452);
  ctx.bezierCurveTo(470, 414, 600, 424, 700, 448);
  ctx.bezierCurveTo(780, 424, 850, 430, 900, 440);
  ctx.stroke();
  ctx.restore();
}

/** 远处设施剪影（雷达、罐体、吊臂）——低对比，保证不抢玩法元素。 */
function drawFarOutpost(ctx) {
  ctx.save();
  const sil = "rgba(34, 58, 82, 0.3)";
  ctx.fillStyle = sil;
  ctx.beginPath();
  ctx.moveTo(742, 500);
  ctx.quadraticCurveTo(790, 486, 842, 488);
  ctx.quadraticCurveTo(872, 482, 900, 486);
  ctx.lineTo(900, GROUND);
  ctx.lineTo(742, GROUND);
  ctx.closePath();
  ctx.fill();

  // 无线电桅杆
  ctx.beginPath();
  ctx.moveTo(777, 490);
  ctx.lineTo(786, 424);
  ctx.lineTo(789, 424);
  ctx.lineTo(798, 490);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = sil;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(786.5, 436);
  ctx.lineTo(770, 486);
  ctx.moveTo(788, 436);
  ctx.lineTo(804, 486);
  ctx.moveTo(780, 464);
  ctx.lineTo(795, 464);
  ctx.moveTo(782, 450);
  ctx.lineTo(792, 450);
  ctx.stroke();

  // 雷达碟
  ctx.strokeStyle = sil;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.ellipse(786, 442, 11.5, 8, -0.5, Math.PI * 0.95, Math.PI * 2.15);
  ctx.stroke();
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(786, 442);
  ctx.lineTo(798, 431);
  ctx.stroke();

  // 罐体 / 烟囱 / 水塔 / 吊臂
  ctx.fillStyle = sil;
  roundRectPath(ctx, 812, 466, 34, 24, 5);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(827, 466);
  ctx.quadraticCurveTo(829, 449, 840, 449);
  ctx.lineTo(842, 466);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(860, 442, 3, 48);
  ctx.fillRect(871, 452, 2.4, 38);
  roundRectPath(ctx, 858, 435, 17, 8, 2);
  ctx.fill();
  ctx.strokeStyle = sil;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(842, 500);
  ctx.lineTo(842, 452);
  ctx.lineTo(880, 466);
  ctx.moveTo(842, 452);
  ctx.lineTo(854, 472);
  ctx.stroke();

  // 信号灯
  ctx.fillStyle = "rgba(238, 126, 26, 0.85)";
  ctx.beginPath();
  ctx.arc(787.5, 423, 2, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(864.5, 434, 1.6, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** play 模式地面（y ∈ [525, 600]）。 */
function drawGround(ctx) {
  const g = ctx.createLinearGradient(0, GROUND, 0, H);
  g.addColorStop(0, "#cfaa77");
  g.addColorStop(0.3, "#b58c5a");
  g.addColorStop(0.72, "#8f6a40");
  g.addColorStop(1, "#6d4e2d");
  ctx.fillStyle = g;
  ctx.fillRect(0, GROUND, W, H - GROUND);

  const rnd = rng(90211);
  ctx.save();
  // 地层等高线
  for (const [dy, amp, ph] of [[17, 4.5, 0.0155], [36, 6, 0.0105], [56, 4.5, 0.017]]) {
    ctx.strokeStyle = "rgba(74, 46, 20, 0.22)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 12) {
      const y = GROUND + dy + Math.sin(x * ph + ph * 500) * amp + Math.sin(x * ph * 2.3 + 1) * amp * 0.35;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // 土粒 / 小石子
  for (let i = 0; i < 72; i += 1) {
    const x = rnd() * W;
    const y = GROUND + 8 + rnd() * (H - GROUND - 14);
    const light = rnd() > 0.5;
    ctx.fillStyle = light
      ? `rgba(244, 222, 182, ${(0.08 + rnd() * 0.12).toFixed(3)})`
      : `rgba(58, 38, 20, ${(0.1 + rnd() * 0.14).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(x, y, 1.2 + rnd() * 3.4, 0.6 + rnd() * 1.1, rnd() * 3, 0, TAU);
    ctx.fill();
  }
  // 草刺
  for (let i = 0; i < 44; i += 1) {
    const x = rnd() * W;
    ctx.strokeStyle = `rgba(58, 80, 48, ${(0.26 + rnd() * 0.28).toFixed(3)})`;
    ctx.lineWidth = 1.1;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, GROUND + 1);
    ctx.lineTo(x + (rnd() - 0.5) * 5, GROUND - 2.5 - rnd() * 5);
    ctx.stroke();
  }
  ctx.restore();

  // 上沿：纸白高光 + 墨线 + 信号橙虚线
  ctx.fillStyle = "rgba(255, 247, 231, 0.55)";
  ctx.fillRect(0, GROUND, W, 1.6);
  ctx.fillStyle = PAL.ink;
  ctx.fillRect(0, GROUND - 1.8, W, 2.6);
  ctx.save();
  ctx.strokeStyle = "rgba(230, 120, 20, 0.78)";
  ctx.lineWidth = 2;
  ctx.setLineDash([16, 24]);
  ctx.lineCap = "butt";
  ctx.beginPath();
  ctx.moveTo(0, GROUND + 8);
  ctx.lineTo(W, GROUND + 8);
  ctx.stroke();
  ctx.restore();

  // 底部压暗
  const sg = ctx.createLinearGradient(0, H - 34, 0, H);
  sg.addColorStop(0, "rgba(18, 12, 6, 0)");
  sg.addColorStop(1, "rgba(18, 12, 6, 0.42)");
  ctx.fillStyle = sg;
  ctx.fillRect(0, H - 34, W, 34);
}

/** 地面线附近的刻度尺（墨线刻度 + 数字）。 */
function drawRangeRuler(ctx) {
  ctx.save();
  ctx.strokeStyle = "rgba(27, 36, 48, 0.42)";
  ctx.fillStyle = "rgba(27, 36, 48, 0.58)";
  ctx.lineWidth = 1;
  ctx.font = `600 9px ${FONT_MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  for (let x = 0; x <= W; x += 30) {
    const major = x % 150 === 0;
    const mid = x % 60 === 0;
    const h = major ? 9 : mid ? 6 : 3.5;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, GROUND - 3.2);
    ctx.lineTo(x + 0.5, GROUND - 3.2 - h);
    ctx.stroke();
    if (major) ctx.fillText(String(x), clamp(x, 16, W - 18), GROUND - 16);
  }
  ctx.restore();
}

/** 封面 / 选关用的浅色地面（低对比，承托 DOM 文本）。 */
function drawCoverGround(ctx, horizon, strength = 1) {
  const g = ctx.createLinearGradient(0, horizon, 0, H);
  g.addColorStop(0, "#e3cba4");
  g.addColorStop(0.4, "#cfb18a");
  g.addColorStop(1, "#ac8d64");
  ctx.fillStyle = g;
  ctx.fillRect(0, horizon, W, H - horizon);

  ctx.save();
  // 等高线
  ctx.strokeStyle = `rgba(92, 62, 32, ${(0.2 * strength).toFixed(3)})`;
  ctx.lineWidth = 1;
  for (const [dy, amp, ph] of [[17, 3.5, 0.016], [31, 4.5, 0.011]]) {
    ctx.beginPath();
    for (let x = 0; x <= W; x += 14) {
      const y = horizon + dy + Math.sin(x * ph + ph * 260) * amp;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // 斜向排线
  ctx.strokeStyle = `rgba(70, 48, 26, ${(0.1 * strength).toFixed(3)})`;
  for (let x = -20; x < W + 36; x += 26) {
    ctx.beginPath();
    ctx.moveTo(x, horizon + 9);
    ctx.lineTo(x - 15, horizon + 25);
    ctx.stroke();
  }
  ctx.restore();

  // 地平线：纸白高光 + 墨线 + 橙色虚线
  ctx.fillStyle = "rgba(255, 248, 232, 0.55)";
  ctx.fillRect(0, horizon, W, 1.5);
  ctx.fillStyle = "rgba(27, 36, 48, 0.9)";
  ctx.fillRect(0, horizon - 2, W, 2.4);
  ctx.save();
  ctx.strokeStyle = `rgba(230, 120, 20, ${(0.7 * strength).toFixed(3)})`;
  ctx.lineWidth = 2;
  ctx.setLineDash([16, 24]);
  ctx.lineCap = "butt";
  ctx.beginPath();
  ctx.moveTo(0, horizon + 9);
  ctx.lineTo(W, horizon + 9);
  ctx.stroke();
  ctx.restore();

  // 底部压暗
  const sg = ctx.createLinearGradient(0, H - 34, 0, H);
  sg.addColorStop(0, "rgba(40, 26, 12, 0)");
  sg.addColorStop(1, "rgba(40, 26, 12, 0.26)");
  ctx.fillStyle = sg;
  ctx.fillRect(0, H - 34, W, 34);
}

/* ============================ play 背景 ============================ */

function drawPlayBackdrop(ctx) {
  // 1) 暖纸 → 蓝图天空
  const sky = ctx.createLinearGradient(0, 0, 0, GROUND);
  sky.addColorStop(0, "#f3ead6");
  sky.addColorStop(0.16, "#ede4d1");
  sky.addColorStop(0.36, "#d9dcd3");
  sky.addColorStop(0.55, "#bcd0d6");
  sky.addColorStop(0.76, "#96bbd1");
  sky.addColorStop(1, "#7ea9c4");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, GROUND + 2);

  // 2) 日光与测距盘
  drawSunDial(ctx, 760, 126, 0.92);
  drawCloudBars(ctx, 160, 88, 172, 3, "rgba(50, 82, 106, 0.13)");
  drawCloudBars(ctx, 512, 56, 120, 2, "rgba(50, 82, 106, 0.11)");
  drawCloudBars(ctx, 58, 194, 86, 2, "rgba(50, 82, 106, 0.08)");

  // 3) 远山 + 远景设施
  drawRidges(ctx);
  drawFarOutpost(ctx);

  // 4) 飞鸟
  ctx.save();
  ctx.strokeStyle = "rgba(38, 60, 82, 0.38)";
  ctx.lineWidth = 1.4;
  ctx.lineCap = "round";
  for (const [bx, by, s] of [[322, 150, 1], [344, 138, 0.8], [300, 168, 0.7], [590, 100, 0.75]]) {
    ctx.beginPath();
    ctx.moveTo(bx - 6 * s, by);
    ctx.quadraticCurveTo(bx - 2 * s, by - 4 * s, bx, by);
    ctx.quadraticCurveTo(bx + 2 * s, by - 4 * s, bx + 6 * s, by);
    ctx.stroke();
  }
  ctx.restore();

  // 5) 蓝图底格
  drawBlueprintGrid(ctx, 0, 0, W, GROUND, { minor: 0.04, major: 0.065, cross: 0.14 });

  // 6) 地面 + 标尺
  drawGround(ctx);
  drawRangeRuler(ctx);

  // 7) 纸纹颗粒 + 暗角
  sprinkle(ctx, 4021, 760, 0, 0, W, GROUND, ["27,36,48", "255,255,255", "90,70,40"], 0.5, 1.4, 0.02, 0.055);
  drawVignette(ctx, 0.18);
}

/* ============================ edit 背景 ============================ */

function drawEditBackdrop(ctx) {
  // 浅蓝图底纸
  const bg = ctx.createLinearGradient(0, 0, 0, GROUND);
  bg.addColorStop(0, "#f1ebdb");
  bg.addColorStop(0.45, "#e6e7dc");
  bg.addColorStop(0.8, "#d3e0e2");
  bg.addColorStop(1, "#c2d7de");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, GROUND + 2);

  // 暖光
  const warm = ctx.createRadialGradient(180, 160, 20, 180, 160, 420);
  warm.addColorStop(0, "rgba(255, 250, 236, 0.5)");
  warm.addColorStop(1, "rgba(255, 250, 236, 0)");
  ctx.fillStyle = warm;
  ctx.fillRect(0, 0, W, GROUND);

  // 60px 蓝图细线
  ctx.save();
  for (let x = 0; x <= W; x += 60) {
    ctx.strokeStyle = x % 180 === 0 ? "rgba(52, 100, 134, 0.13)" : "rgba(52, 100, 134, 0.075)";
    ctx.lineWidth = x % 180 === 0 ? 1.1 : 0.8;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, GROUND);
    ctx.stroke();
  }
  for (let y = 0; y < GROUND; y += 60) {
    ctx.strokeStyle = y % 180 === 0 ? "rgba(52, 100, 134, 0.13)" : "rgba(52, 100, 134, 0.075)";
    ctx.lineWidth = y % 180 === 0 ? 1.1 : 0.8;
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(W, y + 0.5);
    ctx.stroke();
  }
  ctx.restore();

  // 60px 网格点（与上游 range(0,W,60) × range(0,GROUND,60) 一致）
  for (let gx = 0; gx < W; gx += 60) {
    for (let gy = 0; gy < GROUND; gy += 60) {
      ctx.beginPath();
      ctx.arc(gx, gy, 3.4, 0, TAU);
      ctx.fillStyle = "rgba(246, 242, 230, 0.5)";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(gx, gy, 2.3, 0, TAU);
      ctx.fillStyle = "rgba(44, 92, 128, 0.62)";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(gx, gy, 1.15, 0, TAU);
      ctx.fillStyle = "rgba(30, 68, 98, 0.86)";
      ctx.fill();
    }
  }

  // 地面 + 标尺
  drawGround(ctx);
  drawRangeRuler(ctx);

  // 蓝图角标与注记
  ctx.save();
  ctx.strokeStyle = "rgba(44, 92, 128, 0.42)";
  ctx.lineWidth = 1.4;
  // 左上 / 右上 / 右下 图纸定位角
  for (const [cx, cy, sx, sy] of [[22, 186, 1, 1], [W - 22, 186, -1, 1], [W - 22, GROUND - 20, -1, -1]]) {
    ctx.beginPath();
    ctx.moveTo(cx + sx * 14, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + sy * 14);
    ctx.stroke();
  }
  ctx.font = `600 9px ${FONT_MONO}`;
  ctx.fillStyle = "rgba(30, 68, 98, 0.55)";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("EDIT MODE · 1:1 · BLUEPRINT SHEET", 18, GROUND - 30);
  ctx.textAlign = "right";
  ctx.fillText("GRID 60 · GROUND 525", W - 18, GROUND - 30);
  ctx.restore();

  sprinkle(ctx, 6607, 520, 0, 0, W, GROUND, ["27,36,48", "255,255,255", "52,100,134"], 0.5, 1.4, 0.018, 0.05);
  drawVignette(ctx, 0.14);
}

/* ============================ 封面 / 选关 背景 ============================ */

function drawManualFrame(ctx, alpha = 1) {
  ctx.save();
  roundRectPath(ctx, 13, 13, W - 26, H - 26, 4);
  ctx.strokeStyle = `rgba(27, 36, 48, ${(0.6 * alpha).toFixed(3)})`;
  ctx.lineWidth = 1.8;
  ctx.stroke();
  roundRectPath(ctx, 18.5, 18.5, W - 37, H - 37, 2);
  ctx.strokeStyle = `rgba(27, 36, 48, ${(0.24 * alpha).toFixed(3)})`;
  ctx.lineWidth = 1;
  ctx.stroke();
  // 四角橙色定位块
  for (const [x, y] of [[13, 13], [W - 13, 13], [13, H - 13], [W - 13, H - 13]]) {
    ctx.fillStyle = `rgba(230, 120, 20, ${(0.85 * alpha).toFixed(3)})`;
    ctx.fillRect(x - 3, y - 3, 6, 6);
  }
  // 边缘对中十字
  ctx.strokeStyle = `rgba(27, 36, 48, ${(0.4 * alpha).toFixed(3)})`;
  ctx.lineWidth = 1;
  for (const [x, y] of [[W / 2, 13], [W / 2, H - 13], [13, H / 2], [W - 13, H / 2]]) {
    ctx.beginPath();
    ctx.moveTo(x - 6, y);
    ctx.lineTo(x + 6, y);
    ctx.moveTo(x, y - 6);
    ctx.lineTo(x, y + 6);
    ctx.stroke();
  }
  // 微缩页眉 / 页脚
  ctx.font = `600 9px ${FONT_MONO}`;
  ctx.fillStyle = `rgba(27, 36, 48, ${(0.5 * alpha).toFixed(3)})`;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillText("FIELD MANUAL · 3BM60", 30, 32);
  ctx.textAlign = "right";
  ctx.fillText("PLATE 01 · RANGE STUDY", W - 30, 32);
  ctx.textAlign = "left";
  ctx.fillText("SCALE 1:1 · 900 × 600", 30, H - 25);
  ctx.textAlign = "right";
  ctx.fillText("SIGNAL ORANGE // PAPER // INK STEEL", W - 30, H - 25);
  ctx.restore();
}

function drawCompassRose(ctx, cx, cy, r) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = "rgba(42, 74, 100, 0.34)";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.72, 0, TAU);
  ctx.stroke();
  for (let i = 0; i < 16; i += 1) {
    const a = i * 22.5 * DEG;
    const len = i % 4 === 0 ? r * 0.92 : i % 2 === 0 ? r * 0.66 : r * 0.4;
    ctx.strokeStyle = i % 4 === 0 ? "rgba(230, 120, 20, 0.68)" : "rgba(42, 74, 100, 0.34)";
    ctx.lineWidth = i % 4 === 0 ? 2 : 1.1;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 0.2, Math.sin(a) * r * 0.2);
    ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len);
    ctx.stroke();
  }
  ctx.fillStyle = "rgba(230, 120, 20, 0.82)";
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.96);
  ctx.lineTo(r * 0.13, -r * 0.5);
  ctx.lineTo(-r * 0.13, -r * 0.5);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.07, 0, TAU);
  ctx.fillStyle = "rgba(42, 74, 100, 0.5)";
  ctx.fill();
  ctx.font = `700 10px ${FONT_MONO}`;
  ctx.fillStyle = "rgba(27, 36, 48, 0.5)";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("N", 0, -r - 8);
  ctx.restore();
}

/** 封面右侧的巨型测距盘（低对比，DOM 可覆盖其上）。 */
function drawHeroDial(ctx, cx, cy, R) {
  ctx.save();
  ctx.translate(cx, cy);
  // 纸面圆底
  const bg = ctx.createRadialGradient(0, 0, R * 0.1, 0, 0, R * 1.1);
  bg.addColorStop(0, "rgba(255, 250, 236, 0.56)");
  bg.addColorStop(0.75, "rgba(250, 242, 224, 0.34)");
  bg.addColorStop(1, "rgba(250, 242, 224, 0)");
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(0, 0, R * 1.12, 0, TAU);
  ctx.fill();

  // 同心环
  ctx.strokeStyle = "rgba(42, 74, 100, 0.36)";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = "rgba(42, 74, 100, 0.22)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.82, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([3, 8]);
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.64, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(42, 74, 100, 0.14)";
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.44, 0, TAU);
  ctx.stroke();

  // 十字轴线
  ctx.strokeStyle = "rgba(42, 74, 100, 0.2)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-R - 22, 0);
  ctx.lineTo(R + 22, 0);
  ctx.moveTo(0, -R - 22);
  ctx.lineTo(0, R + 22);
  ctx.stroke();

  // 刻度
  for (let i = 0; i < 72; i += 1) {
    const a = i * 5 * DEG;
    const major = i % 3 === 0;
    const big = i % 6 === 0;
    const r0 = major ? (big ? R * 0.87 : R * 0.9) : R * 0.945;
    ctx.strokeStyle = `rgba(42, 74, 100, ${major ? 0.42 : 0.26})`;
    ctx.lineWidth = big ? 1.8 : major ? 1.3 : 0.8;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * R, Math.sin(a) * R);
    ctx.stroke();
  }
  // 度数
  ctx.font = `600 9.5px ${FONT_MONO}`;
  ctx.fillStyle = "rgba(42, 74, 100, 0.55)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let d = 0; d < 360; d += 30) {
    const a = (d - 90) * DEG;
    ctx.fillText(String(d), Math.cos(a) * R * 0.775, Math.sin(a) * R * 0.775);
  }

  // 信号橙扫掠弧（带箭头）
  const a0 = -138 * DEG;
  const a1 = -58 * DEG;
  ctx.strokeStyle = "rgba(230, 120, 20, 0.82)";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.9, a0, a1);
  ctx.stroke();
  ctx.save();
  ctx.translate(Math.cos(a1) * R * 0.9, Math.sin(a1) * R * 0.9);
  ctx.rotate(a1 + Math.PI / 2);
  ctx.beginPath();
  ctx.moveTo(0, 10);
  ctx.lineTo(6.5, -4);
  ctx.lineTo(-6.5, -4);
  ctx.closePath();
  ctx.fillStyle = "rgba(230, 120, 20, 0.88)";
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  ctx.arc(Math.cos(a0) * R * 0.9, Math.sin(a0) * R * 0.9, 5, 0, TAU);
  ctx.fillStyle = "#e67814";
  ctx.fill();

  // 次弧（虚线）
  ctx.save();
  ctx.strokeStyle = "rgba(230, 120, 20, 0.42)";
  ctx.lineWidth = 2.5;
  ctx.setLineDash([3, 7]);
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.72, 22 * DEG, 96 * DEG);
  ctx.stroke();
  ctx.restore();

  // 轴心
  ctx.beginPath();
  ctx.arc(0, 0, 7, 0, TAU);
  ctx.fillStyle = "#f4eddb";
  ctx.fill();
  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 2.4, 0, TAU);
  ctx.fillStyle = PAL.orange;
  ctx.fill();

  // 盘内注记
  ctx.font = `700 10px ${FONT_MONO}`;
  ctx.fillStyle = "rgba(42, 74, 100, 0.46)";
  ctx.textAlign = "center";
  ctx.fillText("RANGE / DEFLECTION", 0, R * 0.36);
  ctx.restore();
}

/** 虚线弹道（二次贝塞尔上的点列）。 */
function drawBallisticArc(ctx, ctrl, count) {
  const [p0, p1, p2] = ctrl;
  ctx.save();
  for (let i = 1; i <= count; i += 1) {
    const t = i / (count + 1);
    const mt = 1 - t;
    const x = mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0];
    const y = mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1];
    const big = i % 5 === 0;
    const r = big ? 3.6 : 2.1 + 1.1 * Math.sin(Math.PI * t);
    ctx.beginPath();
    ctx.arc(x + 1.1, y + 1.6, r, 0, TAU);
    ctx.fillStyle = "rgba(255, 250, 236, 0.55)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fillStyle = big ? "rgba(230, 120, 20, 0.86)" : "rgba(33, 52, 70, 0.64)";
    ctx.fill();
  }
  ctx.restore();
}

/** 爆破星（封面落点 / 选关角标）。 */
function drawExplosionStar(ctx, x, y, R, alpha = 1) {
  ctx.save();
  ctx.translate(x, y);
  const spikes = 14;
  const jit = [0.06, -0.1, 0.03, -0.05, 0.09, -0.02, 0.04, -0.08, 0.07, -0.04, 0.02, -0.07, 0.05, -0.03];
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i += 1) {
    const a = -Math.PI / 2 + (i * Math.PI) / spikes;
    const rr = (i % 2 === 0 ? R * (1 + jit[((i / 2) | 0) % jit.length]) : R * 0.52);
    const px = Math.cos(a) * rr;
    const py = Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = `rgba(230, 120, 20, ${(0.86 * alpha).toFixed(3)})`;
  ctx.fill();
  ctx.strokeStyle = `rgba(27, 36, 48, ${(0.72 * alpha).toFixed(3)})`;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = "round";
  ctx.stroke();
  // 内层
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i += 1) {
    const a = -Math.PI / 2 + (i * Math.PI) / spikes + 0.11;
    const rr = i % 2 === 0 ? R * 0.6 : R * 0.32;
    const px = Math.cos(a) * rr;
    const py = Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = `rgba(247, 181, 63, ${(0.95 * alpha).toFixed(3)})`;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.2, 0, TAU);
  ctx.fillStyle = "#fff0c8";
  ctx.fill();
  // 速度线
  ctx.strokeStyle = `rgba(27, 36, 48, ${(0.36 * alpha).toFixed(3)})`;
  ctx.lineWidth = 1.4;
  ctx.lineCap = "round";
  for (const a of [-0.95, -0.25, 0.45, 2.5, 3.7]) {
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * R * 1.12, Math.sin(a) * R * 1.12);
    ctx.lineTo(Math.cos(a) * R * 1.42, Math.sin(a) * R * 1.42);
    ctx.stroke();
  }
  ctx.restore();
}

/** 封面：完整场景（纸面 + 巨型测距盘 + 弹弓 + 弹道 + 靶标）。 */
function drawMenuBackdrop(ctx) {
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#f8f1e1");
  bg.addColorStop(0.48, "#efe5cf");
  bg.addColorStop(1, "#dfd3ba");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const warm = ctx.createRadialGradient(230, 170, 30, 230, 170, 540);
  warm.addColorStop(0, "rgba(255, 250, 234, 0.55)");
  warm.addColorStop(0.55, "rgba(255, 250, 234, 0.12)");
  warm.addColorStop(1, "rgba(255, 250, 234, 0)");
  ctx.fillStyle = warm;
  ctx.fillRect(0, 0, W, H);

  drawBlueprintGrid(ctx, 0, 0, W, H, { minor: 0.035, major: 0.06, cross: 0.1 });
  drawHeroDial(ctx, 676, 318, 184);
  drawCompassRose(ctx, 96, 252, 38);

  // 左缘手册批注
  ctx.save();
  ctx.fillStyle = "rgba(27, 36, 48, 0.42)";
  ctx.font = `600 9px ${FONT_MONO}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const notes = ["DOC. 3BM60 / REV. C", "RANGE TABLE — 60 STEPS", "GRAVITY 1.0 × MUZZLE 1.0", "PEN. 650 mm @ 0 m", "SIGNAL ORANGE // 255 · 150 · 30"];
  notes.forEach((t, i) => ctx.fillText(t, 34, 336 + i * 14));
  ctx.restore();

  // 地平线 & 地面
  drawCoverGround(ctx, GROUND, 1);

  // 靶场目标（蓝图线稿化的 BVVD 圆靶）
  for (const [px, pr, seed] of [[612, 14, 1], [690, 18, 2], [838, 15, 3]]) {
    drawPig(ctx, px, GROUND - pr - 0.5, pr, { seed, static: true, muted: 0.9 });
  }

  // 弹道
  drawBallisticArc(ctx, [[178, 426], [418, 56], [792, 352]], 30);

  // 弹弓 + 弹丸
  drawSlingshot(ctx);
  drawShellSprite(ctx, HERO_SHELL, ANCHOR[0], ANCHOR[1], -90, 44);

  // 落点
  drawExplosionStar(ctx, 792, 352, 25, 0.95);
  ctx.save();
  ctx.strokeStyle = "rgba(27, 36, 48, 0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(742, 396);
  ctx.lineTo(788, 366);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(788, 366, 2.2, 0, TAU);
  ctx.fillStyle = "rgba(27, 36, 48, 0.5)";
  ctx.fill();
  ctx.font = `700 10px ${FONT_MONO}`;
  ctx.fillStyle = "rgba(230, 120, 20, 0.8)";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("IMPACT + TUNGSTEN CORE", 700, 408);
  ctx.font = `600 9.5px ${FONT_MONO}`;
  ctx.fillStyle = "rgba(27, 36, 48, 0.42)";
  ctx.fillText("θ 42° · t 60 STEPS · APEX 232", 318, 178);
  ctx.restore();

  // 手册页框 + 颗粒 + 暗角
  drawManualFrame(ctx, 0.82);
  sprinkle(ctx, 7719, 960, 0, 0, W, H, ["27,36,48", "255,255,255", "110,80,40"], 0.5, 1.5, 0.02, 0.05);
  drawVignette(ctx, 0.16);
}

/** 选关背景的一角弧盘（右上，被卡牌区覆盖也不影响）。 */
function drawPartialDial(ctx, cx, cy, R) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = "rgba(42, 74, 100, 0.26)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = "rgba(42, 74, 100, 0.16)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.82, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([3, 8]);
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.64, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([]);
  for (let i = 0; i < 72; i += 1) {
    const a = i * 5 * DEG;
    const major = i % 3 === 0;
    ctx.strokeStyle = `rgba(42, 74, 100, ${major ? 0.3 : 0.16})`;
    ctx.lineWidth = major ? 1.4 : 0.8;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * (major ? R * 0.9 : R * 0.95), Math.sin(a) * (major ? R * 0.9 : R * 0.95));
    ctx.lineTo(Math.cos(a) * R, Math.sin(a) * R);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(230, 120, 20, 0.5)";
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.9, 95 * DEG, 172 * DEG);
  ctx.stroke();
  ctx.restore();
}

/** 选关：低对比纸面 + 边角装饰，给卡牌网格留出干净区域。 */
function drawSelectBackdrop(ctx) {
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#f8f2e4");
  bg.addColorStop(0.55, "#eee5d1");
  bg.addColorStop(1, "#dfd3bb");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const warm = ctx.createRadialGradient(120, 60, 20, 120, 60, 480);
  warm.addColorStop(0, "rgba(255,250,238,0.55)");
  warm.addColorStop(1, "rgba(255,250,238,0)");
  ctx.fillStyle = warm;
  ctx.fillRect(0, 0, W, H);

  drawBlueprintGrid(ctx, 0, 0, W, 548, { minor: 0.028, major: 0.05, cross: 0.085 });

  // 淡地图等高线（右侧，环状）
  ctx.save();
  ctx.strokeStyle = "rgba(46, 80, 106, 0.07)";
  ctx.lineWidth = 1.1;
  for (let i = 0; i < 6; i += 1) {
    ctx.beginPath();
    const r = 208 + i * 34;
    for (let a = 0; a <= 48; a += 1) {
      const ang = (a / 48) * TAU;
      const wob = 1 + 0.035 * Math.sin(ang * 3 + i) + 0.02 * Math.sin(ang * 5 + i * 2);
      const x = 880 + Math.cos(ang) * r * wob;
      const y = 60 + Math.sin(ang) * r * wob * 0.8;
      if (a === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.restore();

  drawPartialDial(ctx, 828, 36, 172);

  // 顶部虚线弹道 + 落点
  drawBallisticArc(ctx, [[70, 170], [330, 42], [838, 128]], 26);
  drawExplosionStar(ctx, 838, 128, 14, 0.8);

  // 底部地面条
  drawCoverGround(ctx, 548, 0.55);

  // 左下小弹弓（线稿）
  drawMiniSling(ctx, 84, 586, 0.6);

  // 右下靶标群
  for (const [px, pr, seed] of [[744, 12, 4], [790, 15, 5], [842, 11, 6]]) {
    drawPig(ctx, px, 548 - pr, pr, { seed, static: true, muted: 0.72 });
  }

  // 左缘索引注记
  ctx.save();
  ctx.font = `600 9px ${FONT_MONO}`;
  ctx.fillStyle = "rgba(27,36,48,0.38)";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ["INDEX 01 — 08", "SORTIE ROSTER", "LOCAL BUILD"].forEach((t, i) => ctx.fillText(t, 34, 252 + i * 13));
  ctx.restore();

  drawManualFrame(ctx, 0.55);
  sprinkle(ctx, 5513, 760, 0, 0, W, H, ["27,36,48", "255,255,255", "110,80,40"], 0.5, 1.4, 0.018, 0.045);
  drawVignette(ctx, 0.13);
}

/** 封面 / 选关的轻微动态（不参与判定；只画几根线，开销极小）。 */
function drawMenuMotion(ctx, time) {
  const cx = 676;
  const cy = 318;
  // 外圈游标
  const a = time * 0.32 - Math.PI * 0.62;
  ctx.save();
  ctx.translate(cx + Math.cos(a) * 203, cy + Math.sin(a) * 203);
  ctx.rotate(a + Math.PI / 2);
  ctx.beginPath();
  ctx.moveTo(0, -7.5);
  ctx.lineTo(5.5, 3);
  ctx.lineTo(-5.5, 3);
  ctx.closePath();
  ctx.fillStyle = PAL.orange;
  ctx.fill();
  ctx.restore();
  // 扫掠弧起点的呼吸点
  const sa = -138 * DEG;
  const px = cx + Math.cos(sa) * 184 * 0.9;
  const py = cy + Math.sin(sa) * 184 * 0.9;
  const pulse = 0.5 + 0.5 * Math.sin(time * 2.2);
  ctx.save();
  ctx.beginPath();
  ctx.arc(px, py, 7 + pulse * 6, 0, TAU);
  ctx.strokeStyle = `rgba(230, 120, 20, ${(0.12 + 0.35 * (1 - pulse)).toFixed(3)})`;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(px, py, 3.4, 0, TAU);
  ctx.fillStyle = PAL.orange;
  ctx.fill();
  // 落点星环（很淡）
  ctx.beginPath();
  ctx.arc(792, 352, 33 + pulse * 4, 0, TAU);
  ctx.strokeStyle = `rgba(230, 120, 20, ${(0.16 * (1 - pulse) + 0.04).toFixed(3)})`;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.restore();
}

function drawSelectMotion(ctx, time) {
  const pulse = 0.5 + 0.5 * Math.sin(time * 2);
  ctx.save();
  ctx.beginPath();
  ctx.arc(838, 128, 20 + pulse * 5, 0, TAU);
  ctx.strokeStyle = `rgba(230, 120, 20, ${(0.1 + 0.22 * (1 - pulse)).toFixed(3)})`;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // 页脚尘光（fixed 小点）
  ctx.beginPath();
  ctx.arc(838, 128, 2.6, 0, TAU);
  ctx.fillStyle = "rgba(230, 120, 20, 0.9)";
  ctx.fill();
  ctx.restore();
}

/* ============================ 弹弓与拉弓带 ============================ */

/** 弹弓：Y 形木叉（墨线描边）+ 金属叉尖 + 橙色握把。坐标基于 ANCHOR / GROUND。 */
function drawSlingshot(ctx) {
  const ax = ANCHOR[0];
  const ay = ANCHOR[1];
  const jointY = ay + 47; // 把手与叉臂的交汇点
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  // 地面阴影 + 底座钢板
  ctx.fillStyle = "rgba(20, 16, 10, 0.28)";
  ctx.beginPath();
  ctx.ellipse(ax, GROUND + 2, 46, 7, 0, 0, TAU);
  ctx.fill();
  roundRectPath(ctx, ax - 27, GROUND - 7, 54, 11, 4.5);
  ctx.fillStyle = "#2b333f";
  ctx.fill();
  roundRectPath(ctx, ax - 24, GROUND - 6, 48, 6, 3);
  ctx.fillStyle = "rgba(160, 176, 194, 0.45)";
  ctx.fill();

  const wood = ctx.createLinearGradient(ax - 26, ay - 20, ax + 26, GROUND);
  wood.addColorStop(0, "#bb894a");
  wood.addColorStop(0.5, "#8d6132");
  wood.addColorStop(1, "#60401f");

  // 把手（中柱）
  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = 20;
  ctx.beginPath();
  ctx.moveTo(ax, GROUND - 2);
  ctx.lineTo(ax, jointY - 2);
  ctx.stroke();
  ctx.strokeStyle = wood;
  ctx.lineWidth = 13;
  ctx.beginPath();
  ctx.moveTo(ax, GROUND - 2);
  ctx.lineTo(ax, jointY - 2);
  ctx.stroke();

  // 两条叉臂：从把手顶端向两侧上方张开（Y 形）
  const arms = [
    [[ax - 2, jointY], [ax - 22, jointY - 16], [FORK_L[0], FORK_L[1]]],
    [[ax + 2, jointY], [ax + 22, jointY - 16], [FORK_R[0], FORK_R[1]]],
  ];
  for (const pts of arms) {
    ctx.strokeStyle = PAL.ink;
    ctx.lineWidth = 15;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.quadraticCurveTo(pts[1][0], pts[1][1], pts[2][0], pts[2][1]);
    ctx.stroke();
    ctx.strokeStyle = wood;
    ctx.lineWidth = 9.5;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.quadraticCurveTo(pts[1][0], pts[1][1], pts[2][0], pts[2][1]);
    ctx.stroke();
    // 木纹高光
    ctx.strokeStyle = "rgba(255, 236, 196, 0.28)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pts[0][0] - 2.2, pts[0][1] - 1);
    ctx.quadraticCurveTo(pts[1][0] - 2.2, pts[1][1], pts[2][0] - 2.2, pts[2][1]);
    ctx.stroke();
  }

  // 橙色握把缠带（在交汇点下方）
  ctx.lineCap = "butt";
  for (let i = 0; i < 3; i += 1) {
    const yy = jointY + 11 + i * 10.5;
    ctx.strokeStyle = i === 1 ? "#f08a22" : "#d96c12";
    ctx.lineWidth = 14.2;
    ctx.beginPath();
    ctx.moveTo(ax, yy);
    ctx.lineTo(ax, yy + 6.5);
    ctx.stroke();
  }
  ctx.lineCap = "round";

  // 交汇处金属箍 + 铆钉
  roundRectPath(ctx, ax - 16, jointY - 5.5, 32, 11, 5);
  ctx.fillStyle = "#3a4350";
  ctx.fill();
  ctx.strokeStyle = "#141b24";
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(ax - 1, jointY - 1, 2.2, 0, TAU);
  ctx.fillStyle = "#c9d2de";
  ctx.fill();

  // 叉尖金属帽与橙色识别环
  for (const tip of [FORK_L, FORK_R]) {
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 8.4, 0, TAU);
    ctx.fillStyle = "#3a4350";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 5.6, 0, TAU);
    ctx.fillStyle = "#8b99ac";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.42)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 4.2, Math.PI * 1.1, Math.PI * 1.6);
    ctx.stroke();
    ctx.strokeStyle = "rgba(230, 120, 20, 0.92)";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], 10.8, 0.18, Math.PI - 0.18);
    ctx.stroke();
  }
  ctx.restore();
}

/** 选关页左下角的小弹弓线稿。 */
function drawMiniSling(ctx, x, baseY, scale = 0.6) {
  ctx.save();
  ctx.translate(x, baseY);
  ctx.scale(scale, scale);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(27, 36, 48, 0.5)";
  // 把手
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, -64);
  ctx.stroke();
  // 叉臂
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.moveTo(0, -62);
  ctx.quadraticCurveTo(-24, -96, -32, -132);
  ctx.moveTo(0, -62);
  ctx.quadraticCurveTo(24, -96, 32, -132);
  ctx.stroke();
  // 皮筋
  ctx.strokeStyle = "rgba(230, 120, 20, 0.7)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(-32, -132);
  ctx.quadraticCurveTo(0, -104, 32, -132);
  ctx.stroke();
  // 叉尖圆点
  ctx.fillStyle = "rgba(230, 120, 20, 0.8)";
  for (const sx of [-32, 32]) {
    ctx.beginPath();
    ctx.arc(sx, -132, 5.4, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** 拉弓带：两根皮筋从叉尖拉到弹丸位置（ready/aim）。 */
function drawBand(ctx, b) {
  const tx = Number(b.x) || 0;
  const ty = Number(b.y) || 0;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const tip of [FORK_L, FORK_R]) {
    ctx.strokeStyle = "rgba(24, 17, 10, 0.92)";
    ctx.lineWidth = 8.5;
    ctx.beginPath();
    ctx.moveTo(tip[0], tip[1]);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.strokeStyle = "#d96c12";
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.moveTo(tip[0], tip[1]);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255, 214, 150, 0.5)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(tip[0], tip[1] - 1.3);
    ctx.lineTo(tx, ty - 1.3);
    ctx.stroke();
  }
  // 瞄准时：锚点 → 弹丸 的细虚线，帮助读出拉距/发射方向（对应上游 ANCHOR→shell 线）
  if (b.state === "aim") {
    ctx.strokeStyle = "rgba(27, 36, 48, 0.52)";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 6]);
    ctx.beginPath();
    ctx.moveTo(ANCHOR[0], ANCHOR[1]);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

/* ============================ 瞄准预测 ============================ */

/**
 * 上游 handle_play 的 60 步瞄准预测（只读 shell 的 d/x/y）。
 * vx=(anchor.x-b.x)*POWER_BASE*b.d.spd；每步先 vy += GRAVITY*grav 再位移；越过地面即停。
 * @returns {Array<[number, number]>}
 */
export function previewTrajectory(b, ground = GROUND) {
  const pts = [];
  if (!b || !b.d) return pts;
  const d = b.d;
  let vx = (ANCHOR[0] - b.x) * POWER_BASE * num(d.spd);
  let vy = (ANCHOR[1] - b.y) * POWER_BASE * num(d.spd);
  let tx = num(b.x);
  let ty = num(b.y);
  for (let i = 0; i < 60; i += 1) {
    vy += GRAVITY * num(d.grav);
    tx += vx;
    ty += vy;
    if (ty > ground) break;
    pts.push([tx, ty]);
  }
  return pts;
}

function drawAimPreview(ctx, b) {
  const pts = previewTrajectory(b);
  ctx.save();
  const n = pts.length;
  for (let i = 0; i < n; i += 1) {
    const k = n > 1 ? i / (n - 1) : 0;
    const [tx, ty] = pts[i];
    const r = 3.1 - k * 0.9;
    // 细墨圈让白点在任何天空色上都清晰
    ctx.beginPath();
    ctx.arc(tx, ty, r + 1.15, 0, TAU);
    ctx.fillStyle = "rgba(18, 30, 44, 0.34)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(tx, ty, r, 0, TAU);
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.97 - k * 0.22).toFixed(3)})`;
    ctx.fill();
  }
  ctx.restore();
}

/* ============================ 装甲板 ============================ */

/**
 * 悬停判定（与上游一致）：板局部坐标内，长轴 ±ln/2、法向 ±w/2+4。
 * 局部坐标：lx = dx·cos + dy·sin；ly = -dx·sin + dy·cos。
 */
export function plateHoverAt(pl, mx, my) {
  if (!pl || !pl.alive) return false;
  const a = num(pl.ang) * DEG;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const dx = mx - pl.cx;
  const dy = my - pl.cy;
  const lx = dx * ca + dy * sa;
  const ly = -dx * sa + dy * ca;
  return Math.abs(lx) <= pl.ln / 2 && Math.abs(ly) <= pl.w / 2 + 4;
}

function drawRivets(ctx, L, h, fill, hi) {
  if (h < 2.6 || L < 22) return;
  const n = Math.max(2, Math.floor(L / 34));
  const rr = clamp(h * 0.24, 1, 2);
  for (let i = 1; i < n; i += 1) {
    const x = -L / 2 + (L * i) / n;
    ctx.beginPath();
    ctx.arc(x, 0, rr, 0, TAU);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x - rr * 0.3, -rr * 0.34, rr * 0.36, 0, TAU);
    ctx.fillStyle = hi;
    ctx.fill();
  }
}

function materialRHA(ctx, pl, L, h, rad, rnd) {
  const g = ctx.createLinearGradient(0, -h, 0, h);
  g.addColorStop(0, "#9aa6b8");
  g.addColorStop(0.16, "#808c9e");
  g.addColorStop(0.58, "#606b7c");
  g.addColorStop(0.88, "#495364");
  g.addColorStop(1, "#3a4454");
  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.fillStyle = g;
  ctx.fill();

  ctx.save();
  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.clip();
  // 轧制拉丝
  const rows = clamp(Math.floor((h * 2) / 3.2), 1, 9);
  for (let i = 0; i < rows; i += 1) {
    const y = -h + ((i + 0.5) / rows) * h * 2;
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.04 + rnd() * 0.05).toFixed(3)})`;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(-L / 2 + 3 + rnd() * 8, y);
    ctx.lineTo(L / 2 - 3 - rnd() * 12, y + (rnd() - 0.5) * 1.2);
    ctx.stroke();
  }
  // 斜向轧纹
  if (h > 2.5) {
    ctx.strokeStyle = "rgba(255,255,255,0.035)";
    ctx.lineWidth = 1;
    for (let x = -L / 2 + 8; x < L / 2; x += 22) {
      ctx.beginPath();
      ctx.moveTo(x, h);
      ctx.lineTo(x + Math.min(14, h * 2.2), -h);
      ctx.stroke();
    }
  }
  ctx.restore();

  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.strokeStyle = "#19222e";
  ctx.lineWidth = clamp(h * 0.5, 1.1, 2.3);
  ctx.stroke();
  // 上沿高光
  if (h > 2) {
    const yy = -h + clamp(h * 0.36, 1.4, 3.2);
    ctx.strokeStyle = "rgba(224, 234, 247, 0.42)";
    ctx.lineWidth = clamp(h * 0.22, 1, 1.8);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-L / 2 + 5, yy);
    ctx.lineTo(L / 2 - 5, yy);
    ctx.stroke();
  }
  drawRivets(ctx, L, h, "rgba(30, 38, 50, 0.9)", "rgba(214, 225, 240, 0.55)");
}

function materialCast(ctx, pl, L, h, rad, rnd) {
  const g = ctx.createLinearGradient(0, -h, 0, h);
  g.addColorStop(0, "#c5ccd8");
  g.addColorStop(0.2, "#a6afbe");
  g.addColorStop(0.6, "#8791a1");
  g.addColorStop(0.9, "#6b7585");
  g.addColorStop(1, "#5a6473");
  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.fillStyle = g;
  ctx.fill();

  ctx.save();
  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.clip();
  if (h > 2.6) {
    // 砂型铸造的麻点与云斑
    const count = clamp(Math.floor((L * h) / 26), 8, 70);
    for (let i = 0; i < count; i += 1) {
      const x = -L / 2 + rnd() * L;
      const y = (rnd() * 2 - 1) * h * 0.8;
      const rr = 0.7 + rnd() * 1.8;
      ctx.fillStyle = rnd() > 0.45
        ? `rgba(40, 52, 66, ${(0.1 + rnd() * 0.12).toFixed(3)})`
        : `rgba(255,255,255,${(0.06 + rnd() * 0.08).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(x, y, rr * (1 + rnd() * 0.6), rr * 0.72, rnd() * 2, 0, TAU);
      ctx.fill();
    }
    // 铸造流纹
    ctx.strokeStyle = "rgba(40, 52, 66, 0.16)";
    ctx.lineWidth = 1;
    for (let k = 0; k < 3; k += 1) {
      const y = -h + ((k + 0.6) * h * 2) / 3.6 + (rnd() - 0.5) * 2;
      ctx.beginPath();
      ctx.moveTo(-L / 2 + 4, y);
      ctx.bezierCurveTo(-L / 6, y - 2, L / 6, y + 2, L / 2 - 4, y + (rnd() - 0.5));
      ctx.stroke();
    }
  }
  ctx.restore();

  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.strokeStyle = "#1a2330";
  ctx.lineWidth = clamp(h * 0.46, 1.1, 2.2);
  ctx.stroke();
  if (h > 2) {
    ctx.strokeStyle = "rgba(245, 250, 255, 0.42)";
    ctx.lineWidth = clamp(h * 0.2, 1, 1.6);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-L / 2 + 6, -h + clamp(h * 0.3, 1.2, 2.6));
    ctx.lineTo(L / 2 - 6, -h + clamp(h * 0.3, 1.2, 2.6));
    ctx.stroke();
  }
}

function materialWood(ctx, pl, L, h, rad, rnd) {
  const g = ctx.createLinearGradient(0, -h, 0, h);
  g.addColorStop(0, "#c69557");
  g.addColorStop(0.22, "#b07f46");
  g.addColorStop(0.6, "#96683a");
  g.addColorStop(0.88, "#7b5128");
  g.addColorStop(1, "#623f1e");
  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.fillStyle = g;
  ctx.fill();

  ctx.save();
  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.clip();
  // 木纹线（沿长轴起伏）
  const lines = clamp(Math.floor(h * 1.2), 1, 7);
  for (let k = 0; k < lines; k += 1) {
    const y0 = -h + ((k + 0.5) / lines) * h * 2 + (rnd() - 0.5) * 0.7;
    ctx.strokeStyle = k % 2
      ? `rgba(58, 32, 10, ${(0.26 + rnd() * 0.14).toFixed(3)})`
      : `rgba(255, 222, 168, ${(0.14 + rnd() * 0.1).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.8, Math.min(1.5, h * 0.12));
    ctx.beginPath();
    const ph = rnd() * 6.28;
    const amp = Math.min(1.3, h * 0.2);
    for (let x = -L / 2; x <= L / 2; x += 10) {
      const y = y0 + Math.sin(x * 0.065 + ph) * amp + Math.sin(x * 0.13 + ph * 2) * amp * 0.35;
      if (x === -L / 2) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // 木板接缝 + 钉子
  if (L > 44 && h > 2) {
    const first = rnd() * 20 + 34;
    for (let x = -L / 2 + first; x < L / 2 - 10; x += 42 + rnd() * 10) {
      ctx.strokeStyle = "rgba(46, 26, 10, 0.58)";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(x, -h);
      ctx.lineTo(x, h);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255, 226, 178, 0.2)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 1.6, -h);
      ctx.lineTo(x + 1.6, h);
      ctx.stroke();
      if (h > 3.4) {
        for (const yy of [-h * 0.45, h * 0.45]) {
          ctx.beginPath();
          ctx.arc(x + 5.2, yy, 1.1, 0, TAU);
          ctx.fillStyle = "#33251a";
          ctx.fill();
        }
      }
    }
  }
  ctx.restore();

  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.strokeStyle = "#33200f";
  ctx.lineWidth = clamp(h * 0.46, 1.1, 2.2);
  ctx.stroke();
  if (h > 2) {
    ctx.strokeStyle = "rgba(255, 235, 196, 0.3)";
    ctx.lineWidth = clamp(h * 0.18, 1, 1.5);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-L / 2 + 5, -h + clamp(h * 0.3, 1.1, 2.4));
    ctx.lineTo(L / 2 - 5, -h + clamp(h * 0.3, 1.1, 2.4));
    ctx.stroke();
  }
}

function materialERA(ctx, pl, L, h, rad, rnd) {
  const g = ctx.createLinearGradient(0, -h, 0, h);
  g.addColorStop(0, "#a9c26e");
  g.addColorStop(0.2, "#7c9a48");
  g.addColorStop(0.55, "#55752f");
  g.addColorStop(0.9, "#3a5620");
  g.addColorStop(1, "#2c431a");
  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.fillStyle = g;
  ctx.fill();

  ctx.save();
  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.clip();
  const gap = L > 28 ? 2.2 : 1.2;
  ctx.strokeStyle = "rgba(20, 30, 12, 0.55)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-L / 2, -h + gap);
  ctx.lineTo(L / 2, -h + gap);
  ctx.moveTo(-L / 2, h - gap);
  ctx.lineTo(L / 2, h - gap);
  ctx.stroke();
  // 橙黄斜纹（爆反警示）
  if (h > 2.6) {
    ctx.strokeStyle = "rgba(255, 206, 110, 0.72)";
    ctx.lineWidth = clamp(h * 0.22, 1, 2);
    for (let k = -2; k <= 2; k += 1) {
      const xa = clamp(4.5 + k * 6.4, 1, L - 1);
      const xb = clamp(9 + k * 6.4, 1, L - 1);
      ctx.beginPath();
      ctx.moveTo(-L / 2 + xa, h - gap);
      ctx.lineTo(-L / 2 + xb, -h + gap);
      ctx.stroke();
    }
  }
  ctx.restore();

  roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
  ctx.strokeStyle = "#131b0d";
  ctx.lineWidth = clamp(h * 0.42, 1.2, 2.2);
  ctx.stroke();
  // 端部螺栓
  if (h > 2.4 && L > 18) {
    for (const xx of [-L / 2 + 4.2, L / 2 - 4.2]) {
      ctx.beginPath();
      ctx.arc(xx, 0, Math.min(1.5, h * 0.3), 0, TAU);
      ctx.fillStyle = "#1d2a14";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(xx - 0.4, -0.4, Math.min(0.5, h * 0.1), 0, TAU);
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      ctx.fill();
    }
  }
  if (h > 2) {
    ctx.strokeStyle = "rgba(255, 246, 208, 0.35)";
    ctx.lineWidth = clamp(h * 0.18, 1, 1.5);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-L / 2 + 5, -h + clamp(h * 0.3, 1.1, 2.2));
    ctx.lineTo(L / 2 - 5, -h + clamp(h * 0.3, 1.1, 2.2));
    ctx.stroke();
  }
}

/**
 * 绘制一块装甲（Play 模式下传 engine Plate；编辑模式同样用 Plate 构造）。
 * opts.hover 悬停高亮；opts.index 用于稳定的材质纹理种子。
 */
function drawPlate(ctx, pl, opts = {}) {
  const hover = !!opts.hover;
  const L = num(pl.ln);
  const h = Math.max(1, num(pl.w) / 2);
  const arn = pl.arn || "轧压均质";
  const rad = Math.min(arn === "铸造" ? 5 : 3, h);
  const index = Number.isFinite(opts.index) ? opts.index : 0;
  const rnd = rng(1000 + index * 7919 + Math.round(L * 13) + Math.round(num(pl.t) * 29));

  ctx.save();
  ctx.translate(num(pl.cx), num(pl.cy));
  ctx.rotate(num(pl.ang) * DEG);

  if (hover) {
    // 外发光 + 纸白刀线 + 亮橙填充（上游 C_HOVER = 255,150,30）
    roundRectPath(ctx, -L / 2 - 1.5, -h - 2.5, L + 3, h * 2 + 5, rad + 2);
    ctx.strokeStyle = "rgba(255, 150, 30, 0.30)";
    ctx.lineWidth = 9;
    ctx.stroke();
    roundRectPath(ctx, -L / 2 - 2, -h - 2, L + 4, h * 2 + 4, rad + 1.6);
    ctx.strokeStyle = "rgba(255, 249, 236, 0.92)";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
    ctx.fillStyle = "#ff961e";
    ctx.fill();
    ctx.strokeStyle = "#ffe2a8";
    ctx.lineWidth = Math.min(2.2, Math.max(1.2, h * 0.4));
    ctx.stroke();
    // 内部高光条
    if (h > 2) {
      const yy = -h + clamp(h * 0.36, 1.4, 3.2);
      ctx.strokeStyle = "rgba(255, 240, 200, 0.92)";
      ctx.lineWidth = clamp(h * 0.22, 1, 1.8);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-L / 2 + 5, yy);
      ctx.lineTo(L / 2 - 5, yy);
      ctx.stroke();
      drawRivets(ctx, L, h, "rgba(170, 82, 12, 0.85)", "rgba(255, 225, 170, 0.7)");
    }
  } else {
    // 落影
    ctx.fillStyle = "rgba(14, 20, 30, 0.2)";
    roundRectPath(ctx, -L / 2 + 2.4, -h + 3.6, L, h * 2, rad);
    ctx.fill();
    if (arn === "木头") materialWood(ctx, pl, L, h, rad, rnd);
    else if (arn === "爆反") materialERA(ctx, pl, L, h, rad, rnd);
    else if (arn === "铸造") materialCast(ctx, pl, L, h, rad, rnd);
    else materialRHA(ctx, pl, L, h, rad, rnd);

    // 被炸毁但仍有视觉残留（ghost）的板：叠一层淡尘，保持本体可见
    if (opts.ghost) {
      roundRectPath(ctx, -L / 2, -h, L, h * 2, rad);
      ctx.fillStyle = "rgba(255, 240, 214, 0.2)";
      ctx.fill();
    }
  }
  ctx.restore();

  // 损伤条（世界坐标，轴对齐；与上游一致只在受损时出现）
  if (!hover && num(pl.maxhp) > 0 && num(pl.hp) < num(pl.maxhp)) {
    const k = clamp(num(pl.hp) / num(pl.maxhp), 0, 1);
    const bx = Math.max(pl.p1[0], pl.p2[0]) + 8;
    const by = Math.min(pl.p1[1], pl.p2[1]);
    ctx.fillStyle = "rgba(27, 36, 48, 0.9)";
    ctx.fillRect(bx - 1, by - 1, 7, 32);
    ctx.fillStyle = "#3c434f";
    ctx.fillRect(bx, by, 5, 30);
    ctx.fillStyle = k < 0.5 ? "#e04a3a" : "#f0b428";
    ctx.fillRect(bx, by + 30 * (1 - k), 5, 30 * k);
  }
}

/* ============================ BVVD：原仓库贴图 + 占位回退 ============================ */

/**
 * 优先画原仓库 bvvd.png：按上游 int(r×2.2) 的正方形居中，不再叠加靶环、
 * 呼吸或摆动；作战、编辑器、菜单/选关预览全部走这一条路径。
 * 图片仍在加载或加载失败时回退到旧的占位靶标。
 */
function drawPig(ctx, x, y, r, opts = {}) {
  const R = Math.max(4, num(r, 18));
  const img = getBvvdSprite();
  if (img && img.complete && img.naturalWidth > 0) {
    const s = Math.max(2, Math.trunc(R * 2.2));
    const px = num(x);
    const py = num(y);
    const muted = opts.muted == null ? 1 : opts.muted;
    ctx.save();
    ctx.globalAlpha *= muted;
    ctx.drawImage(img, px - s / 2, py - s / 2, s, s);
    ctx.restore();
    return;
  }
  drawPigPlaceholder(ctx, x, y, r, opts);
}

/**
 * 本作原有占位靶标（墨盔 + 八字胡 + 橙靶环 + BVVD 铭牌），仅在原图加载前/失败时使用。
 * 外轮廓圆 = 判定圆 (x, y, r)，轻微呼吸/摆动只为生动。
 */
function drawPigPlaceholder(ctx, x, y, r, opts = {}) {
  const R = Math.max(4, num(r, 18));
  const time = num(opts.time);
  const seed = num(opts.seed);
  const muted = opts.muted == null ? 1 : opts.muted;
  const animate = !opts.static;
  const bob = animate ? Math.sin(time * 2.1 + seed * 1.7 + x * 0.045) * Math.min(1.3, R * 0.05) : 0;
  const tilt = animate ? Math.sin(time * 1.25 + seed * 1.3 + x * 0.02) * 0.028 : 0;
  const px = num(x);
  const py = num(y);

  ctx.save();
  ctx.translate(px, py + bob);
  ctx.rotate(tilt);
  ctx.globalAlpha *= muted;

  // 靶盘底
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, TAU);
  const face = ctx.createRadialGradient(-R * 0.25, -R * 0.32, R * 0.1, 0, 0, R);
  face.addColorStop(0, "#fff9e9");
  face.addColorStop(0.62, "#f4e8cf");
  face.addColorStop(1, "#dfcfae");
  ctx.fillStyle = face;
  ctx.fill();

  // 橙色靶环
  ctx.strokeStyle = "rgba(230, 120, 20, 0.88)";
  ctx.lineWidth = Math.max(1.6, R * 0.115);
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.8, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = "rgba(27, 36, 48, 0.2)";
  ctx.lineWidth = Math.max(0.8, R * 0.03);
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.64, 0, TAU);
  ctx.stroke();

  // —— 头盔（裁剪在命中圆内） ——
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, R * 0.985, 0, TAU);
  ctx.clip();
  const helm = ctx.createLinearGradient(0, -R, 0, -R * 0.2);
  helm.addColorStop(0, "#5a738d");
  helm.addColorStop(0.5, "#3f556e");
  helm.addColorStop(1, "#2b3d52");
  ctx.fillStyle = helm;
  ctx.beginPath();
  ctx.moveTo(-R, -R * 0.42);
  ctx.quadraticCurveTo(-R * 0.92, -R * 1.02, 0, -R * 1.04);
  ctx.quadraticCurveTo(R * 0.92, -R * 1.02, R, -R * 0.42);
  ctx.closePath();
  ctx.fill();
  // 盔沿
  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = Math.max(1.4, R * 0.075);
  ctx.beginPath();
  ctx.moveTo(-R, -R * 0.42);
  ctx.quadraticCurveTo(0, -R * 0.56, R, -R * 0.42);
  ctx.stroke();
  // 盔顶高光 + 盔徽
  ctx.strokeStyle = "rgba(255,255,255,0.32)";
  ctx.lineWidth = Math.max(1, R * 0.06);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-R * 0.46, -R * 0.78);
  ctx.quadraticCurveTo(-R * 0.2, -R * 0.93, R * 0.06, -R * 0.93);
  ctx.stroke();
  ctx.fillStyle = "#f08a22";
  ctx.beginPath();
  ctx.arc(0, -R * 0.66, Math.max(1.2, R * 0.075), 0, TAU);
  ctx.fill();
  ctx.restore();

  // 怒眉
  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = Math.max(1.5, R * 0.078);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-R * 0.48, -R * 0.3);
  ctx.lineTo(-R * 0.13, -R * 0.18);
  ctx.moveTo(R * 0.48, -R * 0.3);
  ctx.lineTo(R * 0.13, -R * 0.18);
  ctx.stroke();

  // 眼睛（瞳孔看向左前方弹弓）
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(s * R * 0.27, -R * 0.03, R * 0.155, R * 0.175, 0, 0, TAU);
    ctx.fillStyle = "#fffaf0";
    ctx.fill();
    ctx.strokeStyle = "rgba(27,36,48,0.85)";
    ctx.lineWidth = Math.max(1, R * 0.045);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(s * R * 0.27 - R * 0.045, -R * 0.015, R * 0.075, 0, TAU);
    ctx.fillStyle = PAL.ink;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(s * R * 0.27 - R * 0.068, -R * 0.045, R * 0.024, 0, TAU);
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.fill();
  }

  // 腮红
  ctx.fillStyle = "rgba(230, 120, 20, 0.3)";
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(s * R * 0.5, R * 0.2, R * 0.12, R * 0.085, 0, 0, TAU);
    ctx.fill();
  }

  // 鼻子
  ctx.beginPath();
  ctx.ellipse(0, R * 0.14, R * 0.125, R * 0.105, 0, 0, TAU);
  ctx.fillStyle = "#e39a6e";
  ctx.fill();
  ctx.strokeStyle = "rgba(27,36,48,0.7)";
  ctx.lineWidth = Math.max(0.9, R * 0.04);
  ctx.stroke();

  // 八字胡
  ctx.strokeStyle = "#232a35";
  ctx.lineWidth = Math.max(1.5, R * 0.085);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(-R * 0.02, R * 0.25);
  ctx.quadraticCurveTo(-R * 0.22, R * 0.2, -R * 0.42, R * 0.3);
  ctx.moveTo(R * 0.02, R * 0.25);
  ctx.quadraticCurveTo(R * 0.22, R * 0.2, R * 0.42, R * 0.3);
  ctx.stroke();

  // 铭牌
  const tagW = R * 0.98;
  const tagH = R * 0.34;
  roundRectPath(ctx, -tagW / 2, R * 0.58, tagW, tagH, tagH * 0.3);
  ctx.fillStyle = opts.muted ? "rgba(230, 120, 20, 0.82)" : "#e67814";
  ctx.fill();
  ctx.strokeStyle = "rgba(27, 36, 48, 0.85)";
  ctx.lineWidth = Math.max(1, R * 0.045);
  ctx.stroke();
  ctx.fillStyle = "#fff6e3";
  ctx.font = `800 ${Math.max(5, R * 0.245)}px ${FONT_UI}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("BVVD", 0, R * 0.58 + tagH * 0.54);

  // 外轮廓（= 命中圆）
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, TAU);
  ctx.strokeStyle = PAL.ink;
  ctx.lineWidth = Math.max(1.8, Math.min(2.8, R * 0.11));
  ctx.stroke();

  // 四向准星刻线（圆内缘）
  ctx.strokeStyle = "rgba(255, 250, 236, 0.85)";
  ctx.lineWidth = Math.max(1.2, R * 0.05);
  ctx.lineCap = "round";
  for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    ctx.beginPath();
    ctx.moveTo(c * R * 0.885, s * R * 0.885);
    ctx.lineTo(c * R * 0.96, s * R * 0.96);
    ctx.stroke();
  }
  ctx.restore();
}

/* ============================ 战斗特效 ============================ */

function drawFlyingShell(ctx, b) {
  const col = colorTriple(b.d && b.d.color, [255, 170, 60]);
  const trail = Array.isArray(b.trail) ? b.trail : [];
  const n = trail.length;
  // 尾迹（上游：trail[:-1]，半径 3*k；这里叠一层暖芯）
  for (let i = 0; i < n - 1; i += 1) {
    const k = (i + 1) / n;
    const tx = num(trail[i][0]);
    const ty = num(trail[i][1]);
    ctx.beginPath();
    ctx.arc(tx, ty, Math.max(1, 3.8 * k), 0, TAU);
    ctx.fillStyle = `rgba(${col[0]}, ${col[1]}, ${col[2]}, ${(0.16 + 0.42 * k).toFixed(3)})`;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(tx, ty, Math.max(0.7, 1.7 * k), 0, TAU);
    ctx.fillStyle = `rgba(255, 244, 214, ${(0.2 + 0.5 * k).toFixed(3)})`;
    ctx.fill();
  }
  const ang = typeof b.angle === "function" ? b.angle() : -90;
  drawShellSprite(ctx, b.d, num(b.x), num(b.y), ang, 36);
}

/** 射流扇形：36 个楔形，按 reaches 截断，按 JET_T/JET_GROW 渐伸渐隐；t<=0 不画。 */
function drawJet(ctx, jt) {
  if (!Array.isArray(jt) || jt.length < 7) return;
  const t = num(jt[6]);
  if (!(t > 0) || t > JET_T) return;
  const x0 = num(jt[0]);
  const y0 = num(jt[1]);
  const rad = num(jt[2]);
  const span = num(jt[3]) * DEG;
  const col = colorTriple(jt[4], [255, 140, 0]);
  const a0 = num(jt[5]);
  const reaches = Array.isArray(jt[7]) ? jt[7] : [];
  const k = Math.min(1, t / JET_GROW);
  const rr = rad * (0.35 + 0.65 * k);
  const grow = 0.35 + 0.65 * k;
  const alpha = (170 / 255) * (1 - k);
  if (!(alpha > 0.004) || rr <= 0) return;

  const segR = (i) => Math.min(rr, Math.max(0, num(reaches[i])) * grow);
  ctx.save();
  // 外焰：36 个楔形（与判定射线 i 的采样区间一致）
  ctx.beginPath();
  for (let i = 0; i < JET_RAYS; i += 1) {
    const sr = segR(i);
    if (sr < 1) continue;
    const aa0 = a0 + (span * i) / JET_RAYS;
    const aa1 = a0 + (span * (i + 1)) / JET_RAYS;
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + Math.cos(aa0) * sr, y0 + Math.sin(aa0) * sr);
    ctx.lineTo(x0 + Math.cos(aa1) * sr, y0 + Math.sin(aa1) * sr);
    ctx.closePath();
  }
  ctx.fillStyle = `rgba(${col[0]}, ${col[1]}, ${col[2]}, ${alpha.toFixed(3)})`;
  ctx.fill();

  // 内焰高光（隔一个楔形，缩短到 55% 截断距离）
  ctx.beginPath();
  for (let i = 0; i < JET_RAYS; i += 2) {
    const sr = segR(i) * 0.55;
    if (sr < 1) continue;
    const aa0 = a0 + (span * i) / JET_RAYS + (span / JET_RAYS) * 0.22;
    const aa1 = a0 + (span * (i + 1)) / JET_RAYS - (span / JET_RAYS) * 0.22;
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + Math.cos(aa0) * sr, y0 + Math.sin(aa0) * sr);
    ctx.lineTo(x0 + Math.cos(aa1) * sr, y0 + Math.sin(aa1) * sr);
    ctx.closePath();
  }
  ctx.fillStyle = `rgba(255, 224, 130, ${(alpha * 0.5).toFixed(3)})`;
  ctx.fill();

  // 中心闪光
  const fr = Math.max(2.5, Math.min(6, rr * 0.15));
  const rg = ctx.createRadialGradient(x0, y0, 0, x0, y0, fr * 2.4);
  rg.addColorStop(0, `rgba(255, 246, 218, ${Math.max(0, alpha - 0.1).toFixed(3)})`);
  rg.addColorStop(0.5, `rgba(255, 214, 120, ${(alpha * 0.8).toFixed(3)})`);
  rg.addColorStop(1, "rgba(255, 214, 120, 0)");
  ctx.fillStyle = rg;
  ctx.beginPath();
  ctx.arc(x0, y0, fr * 2.4, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** 穿甲破片扇：与橙色热射流区分，用短促的细亮线与尖端碎片；按 reaches 截断。 */
function drawFrag(ctx, ft) {
  if (!Array.isArray(ft) || ft.length < 8) return;
  const t = num(ft[6]);
  if (!(t >= 0) || t > FRAG_T) return;
  const x0 = num(ft[0]);
  const y0 = num(ft[1]);
  const span = num(ft[3]) * DEG;
  const col = colorTriple(ft[4], [255, 224, 160]);
  const a0 = num(ft[5]);
  const reaches = Array.isArray(ft[7]) ? ft[7] : [];
  const k = Math.min(1, t / FRAG_T);
  const fade = Math.pow(1 - k, 0.65);
  if (!(fade > 0.01)) return;
  const grow = 0.55 + 0.45 * Math.min(1, t / 5);
  ctx.save();
  ctx.lineCap = "round";
  for (let i = 0; i < JET_RAYS; i += 1) {
    const len = Math.max(0, num(reaches[i], 0)) * grow;
    if (len < 2) continue;
    const aa = a0 + (span * (i + 0.5)) / JET_RAYS;
    const dx = Math.cos(aa);
    const dy = Math.sin(aa);
    const sx = x0 + dx * Math.min(5, len * 0.12);
    const sy = y0 + dy * Math.min(5, len * 0.12);
    const ex = x0 + dx * len;
    const ey = y0 + dy * len;
    ctx.strokeStyle = `rgba(${col[0]}, ${col[1]}, ${col[2]}, ${(0.82 * fade).toFixed(3)})`;
    ctx.lineWidth = 1.0 + 0.75 * fade;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    // 线尖的碎片亮点，让每条射线的截断位置可见
    ctx.fillStyle = `rgba(255, 248, 226, ${(0.9 * fade).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(ex, ey, 1.0 + 0.8 * fade, 0, TAU);
    ctx.fill();
  }
  // 背面穿出点的短促闪光
  const fr = 3 + 5 * (1 - k);
  const rg = ctx.createRadialGradient(x0, y0, 0, x0, y0, fr);
  rg.addColorStop(0, `rgba(255, 250, 234, ${(0.9 * fade).toFixed(3)})`);
  rg.addColorStop(0.45, `rgba(${col[0]}, ${col[1]}, ${col[2]}, ${(0.45 * fade).toFixed(3)})`);
  rg.addColorStop(1, `rgba(${col[0]}, ${col[1]}, ${col[2]}, 0)`);
  ctx.fillStyle = rg;
  ctx.beginPath();
  ctx.arc(x0, y0, fr, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** 爆炸：径向光晕 + 亮环（按 BOOM_T 渐大渐隐）。 */
function drawBoom(ctx, bm) {
  if (!Array.isArray(bm) || bm.length < 4) return;
  const x = num(bm[0]);
  const y = num(bm[1]);
  const rmax = Math.max(1, num(bm[2]));
  const t = num(bm[3]);
  if (!(t >= 0) || t >= BOOM_T) return;
  const k = t / BOOM_T;
  const r = Math.max(1.5, rmax * (0.3 + 0.7 * k));
  const a = (200 / 255) * (1 - k);

  ctx.save();
  const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
  rg.addColorStop(0, `rgba(255, 250, 214, ${Math.min(1, a * 1.15).toFixed(3)})`);
  rg.addColorStop(0.32, `rgba(255, 214, 90, ${(a * 0.95).toFixed(3)})`);
  rg.addColorStop(0.66, `rgba(255, 146, 40, ${(a * 0.8).toFixed(3)})`);
  rg.addColorStop(1, "rgba(255, 120, 30, 0)");
  ctx.fillStyle = rg;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  // 冲击亮环
  ctx.strokeStyle = `rgba(255, 240, 190, ${(a * 0.85).toFixed(3)})`;
  ctx.lineWidth = Math.max(1, 2.4 * (1 - k));
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1, r * 0.9), 0, TAU);
  ctx.stroke();
  // 中心白核
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1, r * 0.28), 0, TAU);
  ctx.fillStyle = `rgba(255, 252, 232, ${Math.min(1, a * 1.2).toFixed(3)})`;
  ctx.fill();
  ctx.restore();
}

/** 火花粒子（不推进生命周期）。 pa = [x,y,vx,vy,life,maxLife,color,size]。 */
function drawSpark(ctx, pa) {
  if (!Array.isArray(pa) || pa.length < 7) return;
  const life = num(pa[4]);
  if (!(life > 0)) return;
  const maxLife = num(pa[5], 30) || 30;
  const k = clamp(life / maxLife, 0, 1);
  const col = colorTriple(pa[6], [255, 200, 120]);
  const rr = Math.max(1, num(pa[7], 2) * k);
  const x = num(pa[0]);
  const y = num(pa[1]);
  ctx.save();
  ctx.fillStyle = `rgba(${col[0]}, ${col[1]}, ${col[2]}, ${(0.26 * k).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x, y, rr * 2.3, 0, TAU);
  ctx.fill();
  ctx.fillStyle = `rgb(${col[0]}, ${col[1]}, ${col[2]})`;
  ctx.beginPath();
  ctx.arc(x, y, rr, 0, TAU);
  ctx.fill();
  ctx.fillStyle = `rgba(255, 250, 230, ${(0.75 * k).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x - rr * 0.25, y - rr * 0.25, rr * 0.42, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** 飘字 f=[text,x,y,life,color]：上浮 (60-life)px，末段淡出；纸白描边保证可读。 */
function drawFloat(ctx, f) {
  if (!Array.isArray(f) || f.length < 4) return;
  const life = num(f[3]);
  if (!(life > 0)) return;
  const col = colorTriple(f[4], [200, 40, 40]);
  const text = String(f[0] == null ? "" : f[0]);
  const x = num(f[1]);
  const y = num(f[2]) - (60 - life);
  const alpha = Math.min(1, life / 14);
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.font = `800 19px ${FONT_UI}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  ctx.strokeStyle = "rgba(255, 248, 234, 0.95)";
  ctx.lineWidth = 4.6;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = `rgb(${col[0]}, ${col[1]}, ${col[2]})`;
  ctx.fillText(text, x, y);
  ctx.restore();
}

/* ============================ 文本标注 ============================ */

/** 带描边的文字（默认纸白描边）。 */
function drawTagText(ctx, text, x, y, color, opts = {}) {
  ctx.save();
  ctx.font = `${opts.weight || 700} ${opts.size || 16}px ${FONT_UI}`;
  ctx.textAlign = opts.align || "left";
  ctx.textBaseline = opts.baseline || "alphabetic";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  ctx.strokeStyle = opts.stroke || "rgba(255, 250, 238, 0.95)";
  ctx.lineWidth = opts.strokeWidth || 4;
  if (opts.alpha != null) ctx.globalAlpha *= opts.alpha;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** 悬停标签：“材质名 等效mm”，18px 粗体橙字 + 纸白描边；靠右越界时自动左移。 */
function drawHoverLabel(ctx, text, x, y, maxX) {
  const size = 18;
  const weight = 800;
  ctx.save();
  ctx.font = `${weight} ${size}px ${FONT_UI}`;
  const w = ctx.measureText(text).width;
  let lx = x;
  if (Number.isFinite(maxX) && lx + w > maxX - 8) lx = Math.max(8, maxX - 8 - w);
  const ly = clamp(y, 24, H - 10);
  ctx.restore();
  drawTagText(ctx, text, lx, ly, "#ff8a12", {
    size, weight, stroke: "rgba(255, 250, 240, 0.97)", strokeWidth: 4.6,
  });
}

/* ============================ edit 场景 ============================ */

function isEditorPointerArea(mouse) {
  return !!mouse && mouse.x >= 0 && mouse.x <= W && mouse.y >= 76 && mouse.y <= GROUND;
}

function drawDragPreview(ctx, ed) {
  const [x0, y0, x1, y1] = ed.drag;
  const T = num(ed.T);
  const thick = Math.max(2, Math.round(T * MM2PX));
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // 柔光 + 墨边 + 橙色粗线（圆头）
  ctx.strokeStyle = "rgba(255, 150, 40, 0.22)";
  ctx.lineWidth = thick + 9;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  ctx.strokeStyle = "rgba(27, 36, 48, 0.82)";
  ctx.lineWidth = thick + 3;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  ctx.strokeStyle = "#ee7a14";
  ctx.lineWidth = thick;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  if (thick >= 5) {
    ctx.strokeStyle = "rgba(255, 216, 146, 0.5)";
    ctx.lineWidth = Math.max(1.2, thick * 0.2);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  // 起点圆手势点（r=5.5，墨边 + 橙芯）
  ctx.beginPath();
  ctx.arc(x0, y0, 6.4, 0, TAU);
  ctx.fillStyle = "#ee7a14";
  ctx.fill();
  ctx.strokeStyle = "rgba(27, 36, 48, 0.88)";
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x0 - 1.6, y0 - 1.6, 1.9, 0, TAU);
  ctx.fillStyle = "rgba(255, 244, 214, 0.85)";
  ctx.fill();
  // 终点小空心环
  ctx.beginPath();
  ctx.arc(x1, y1, 4.4, 0, TAU);
  ctx.strokeStyle = "rgba(255, 247, 231, 0.92)";
  ctx.lineWidth = 3.6;
  ctx.stroke();
  ctx.strokeStyle = "#ee7a14";
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 长 / 厚 / 角 标签
  const len = Math.round(Math.hypot(x1 - x0, y1 - y0));
  const ang = Math.round((Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI);
  const text = `长${len}px 厚${T}mm 角${ang}°`;
  ctx.font = `700 15px ${FONT_UI}`;
  const tw = ctx.measureText(text).width;
  let lx = x1 + 12;
  let ly = y1 - 24;
  if (lx + tw > W - 8) lx = Math.max(8, x1 - 12 - tw);
  ly = clamp(ly, 26, H - 12);
  ctx.restore();
  drawTagText(ctx, text, lx, ly, "#d9670c", {
    size: 15, weight: 700, stroke: "rgba(255, 250, 238, 0.97)", strokeWidth: 4,
  });
}

/** 爆反无法贴附时的红字提示（只在画布有效编辑区域内的鼠标旁显示）。 */
function drawEraHint(ctx, mouse) {
  const text = "✕ 只能贴在装甲板或BVVD上";
  ctx.save();
  ctx.font = `700 15px ${FONT_UI}`;
  const tw = ctx.measureText(text).width;
  let hx = mouse.x + 14;
  let hy = mouse.y - 24;
  if (hx + tw > W - 10) hx = Math.max(10, mouse.x - 14 - tw);
  if (hy < 92) hy = mouse.y + 28;
  if (hy > GROUND - 8) hy = Math.max(92, mouse.y - 26);
  ctx.restore();
  drawTagText(ctx, text, hx, hy, "#c82828", {
    size: 15, weight: 700, stroke: "rgba(255, 249, 236, 0.97)", strokeWidth: 4,
  });
}

function drawEdit(ctx, view) {
  const lv = view.level;
  if (!lv) return;
  const ed = view.editor || null;
  const mouse = view.mouse || { x: -1, y: -1 };
  const armors = view.armors || null;
  const platesSrc = Array.isArray(lv.plates) ? lv.plates : [];
  const pigsSrc = Array.isArray(lv.pigs) ? lv.pigs : [];

  // 只读地由关卡 dict 构造临时 Plate（使用传入的 armors），不修改 level
  let plates = [];
  if (armors) {
    plates = platesSrc.map((p) => {
      try {
        return new Plate(p, armors);
      } catch (err) {
        return null;
      }
    });
  }

  // 1) 全部板（普通态）
  for (let i = 0; i < plates.length; i += 1) {
    if (plates[i]) drawPlate(ctx, plates[i], { hover: false, index: i });
  }
  // 2) 悬停板（高亮重绘在最上层）
  const hoverIdx = ed && Number.isInteger(ed.hoverPlateIndex) ? ed.hoverPlateIndex : -1;
  let hoverPl = null;
  if (hoverIdx >= 0 && hoverIdx < plates.length && plates[hoverIdx]) {
    hoverPl = plates[hoverIdx];
    drawPlate(ctx, hoverPl, { hover: true, index: hoverIdx });
  }
  // 3) BVVD（y 缺省 = GROUND - r）
  for (let i = 0; i < pigsSrc.length; i += 1) {
    const q = pigsSrc[i];
    if (!q) continue;
    const r = num(q.r, 18);
    const qy = q.y === null || q.y === undefined ? GROUND - r : num(q.y);
    drawPig(ctx, num(q.x), qy, r, { seed: i, static: true });
  }
  // 4) 拖拽预览
  if (ed && Array.isArray(ed.drag) && ed.drag.length === 4) drawDragPreview(ctx, ed);
  // 5) 爆反吸附预览 / 红字提示
  if (ed && ed.tool === "plate") {
    if (ed.eraPreview && armors) {
      try {
        const demo = new Plate(ed.eraPreview, armors);
        drawPlate(ctx, demo, { hover: false, index: plates.length + 1 });
      } catch (err) {
        /* 非法预览数据：忽略，不打断渲染 */
      }
    } else if (!ed.eraPreview && ed.arn === "爆反" && isEditorPointerArea(mouse)) {
      drawEraHint(ctx, mouse);
    }
  }
  // 6) 悬停标签（最上层）
  if (hoverPl) {
    const label = `${hoverPl.arn} ${fmtG(hoverPl.effKe())}mm`;
    drawHoverLabel(ctx, label, Math.max(0, mouse.x) + 16, Math.max(0, mouse.y) - 10, W);
  }
}

/* ============================ play 场景 ============================ */

function drawPlay(ctx, view) {
  const g = view.game;
  if (!g) return;
  const time = num(view.time);
  const mouse = view.mouse || { x: -1, y: -1 };
  const b = g.shell || null;

  // 1) 弹弓（背景/地面之上）
  drawSlingshot(ctx);

  // 2) 瞄准预测点：仅 aim，60 步
  if (b && b.state === "aim" && b.d) drawAimPreview(ctx, b);

  // 3) 拉弓带 + 弹丸（ready / aim）
  if (b && b.d && (b.state === "ready" || b.state === "aim")) {
    drawBand(ctx, b);
    const ang = typeof b.angle === "function" ? b.angle() : -90;
    drawShellSprite(ctx, b.d, num(b.x), num(b.y), ang, 36);
  }

  // 4) 装甲板：alive 或 ghost>0 才画；悬停只对 alive
  let hoverPlate = null;
  const onCanvas = mouse.x >= 0 && mouse.y >= 0 && mouse.x <= W && mouse.y <= H;
  const plates = Array.isArray(g.plates) ? g.plates : [];
  for (let i = 0; i < plates.length; i += 1) {
    const pl = plates[i];
    if (!pl) continue;
    if (!pl.alive && !(num(pl.ghost) > 0)) continue;
    const hov = pl.alive && onCanvas && plateHoverAt(pl, mouse.x, mouse.y);
    drawPlate(ctx, pl, { hover: hov, ghost: !pl.alive, index: i });
    if (hov) hoverPlate = pl; // 后画的在上层，标签取最后命中（与上游一致）
  }

  // 5) BVVD 占位角色（仅存活）
  const pigs = Array.isArray(g.pigs) ? g.pigs : [];
  for (let i = 0; i < pigs.length; i += 1) {
    const q = pigs[i];
    if (!q || !q.alive) continue;
    const py = q.y === null || q.y === undefined ? GROUND - num(q.r, 18) : num(q.y);
    drawPig(ctx, num(q.x), py, num(q.r, 18), { time, seed: i });
  }

  // 6) 飞行弹丸（含尾迹）
  if (b && b.d && b.state === "fly") drawFlyingShell(ctx, b);

  // 7) 悬停材质标注：与上游一样在所有活动体之上的最上层绘制
  if (hoverPlate) {
    const label = `${hoverPlate.arn} ${fmtG(hoverPlate.effKe())}mm`;
    drawHoverLabel(ctx, label, Math.max(0, mouse.x) + 16, Math.max(0, mouse.y) - 10, W);
  }

  // 8) 射流扇形
  if (Array.isArray(g.jets)) {
    for (const jt of g.jets) drawJet(ctx, jt);
  }
  // 8b) 动能弹穿甲破片扇（独立特效，和热射流分开画）
  if (Array.isArray(g.frags)) {
    for (const ft of g.frags) drawFrag(ctx, ft);
  }
  // 9) 爆炸
  if (Array.isArray(g.booms)) {
    for (const bm of g.booms) drawBoom(ctx, bm);
  }
  // 10) 火花
  if (Array.isArray(g.parts)) {
    for (const pa of g.parts) drawSpark(ctx, pa);
  }
  // 11) 飘字
  if (Array.isArray(g.floats)) {
    for (const f of g.floats) drawFloat(ctx, f);
  }
}

/* ============================ 背景总入口 ============================ */

function drawBackdrop(ctx, mode) {
  ctx.save();
  if (mode === "play") drawPlayBackdrop(ctx);
  else if (mode === "edit") drawEditBackdrop(ctx);
  else if (mode === "select") drawSelectBackdrop(ctx);
  else drawMenuBackdrop(ctx);
  ctx.restore();
}

/* ============================ 导出 API ============================ */

/**
 * 在已缩放到 900×600 逻辑坐标的 2D context 上绘制完整场景（含清屏/背景）。
 * 每帧由 main.js 调用一次（rAF）。纯只读：不修改 view / game / level，不推进任何计时。
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{
 *   mode: 'menu'|'select'|'play'|'edit',
 *   time: number,
 *   mouse: {x:number,y:number},
 *   game: object|null,
 *   level: object|null,
 *   armors: object,
 *   levelIndex: number,
 *   editor: null|{tool:string,T:number,r:number,arn:string,drag:number[]|null,hoverPlateIndex:number,eraPreview:object|null}
 * }} view
 */
export function renderScene(ctx, view) {
  if (!ctx || !view) return;
  const rawMode = view.mode;
  const mode = rawMode === "play" || rawMode === "edit" || rawMode === "select" ? rawMode : "menu";
  const time = num(view.time);

  ctx.save();
  // 归一化关键状态，避免调用方遗留的半透明/裁剪影响整帧
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);

  // 静态背景（含清屏；模式/像素比缓存于离线层）
  paintStatic(ctx, mode);

  if (mode === "play") drawPlay(ctx, view);
  else if (mode === "edit") drawEdit(ctx, view);
  else if (mode === "menu") drawMenuMotion(ctx, time);
  else if (mode === "select") drawSelectMotion(ctx, time);

  ctx.restore();
}
