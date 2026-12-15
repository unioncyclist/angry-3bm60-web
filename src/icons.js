// src/icons.js — 占位美术（战地手册 × 蓝图；纸白 / 墨钢 / 信号橙）。
// 图标三层语义与上游 compose_icon 一致：
//   底层 = 装甲档（按 max(pen, jet_pen)：<100 / ≥100 / ≥250 / ≥450）
//   中层 = 装药爆炸档（按 fill：≥3kg / ≥0.15kg / 更少）或损伤档（无装药按 mass：≥4kg / 更少）
//   顶层 = 弹丸形状（按 typ：钢针 / 硬芯 / 大弹头 / 导弹 / 常规穿甲弹），攻顶弹带向下标记
// 全部为本作 Canvas 矢量占位绘制：不引用上游 pic/ 资源，不加载任何图片或字体。
// 模块求值时不触碰 document；只有 createShellIcon 在调用时才访问 DOM。

const TAU = Math.PI * 2;
const INK = "#1b2430";
const ORANGE = "#e67814";
const ORANGE_HI = "#ff9a2a";
const AMBER = "#f4b23c";
const CREAM = "#fff6e3";

const ARMOR_TIERS = [
  { key: "vsmall", min: -Infinity },
  { key: "small", min: 100 },
  { key: "middle", min: 250 },
  { key: "big", min: 450 },
];

function numeric(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function tracerColor(d) {
  const c = d && d.color;
  if (Array.isArray(c) && c.length >= 3) {
    return `rgb(${Math.round(numeric(c[0]))}, ${Math.round(numeric(c[1]))}, ${Math.round(numeric(c[2]))})`;
  }
  return AMBER;
}

/** 弹丸形状族（仅用于占位美术区分，不参与任何判定）。 */
function projectileKind(d) {
  const typ = String((d && d.typ) || "").toUpperCase();
  if (typ === "APFSDS") return "apfsds";
  if (typ === "APDS") return "apds";
  if (typ === "APCR") return "apcr";
  if (typ === "ATGM" || typ === "ATGM-T") return "atgm";
  if (typ === "HE") return "he";
  if (typ === "HEAT" || typ === "HEAT-FS" || typ === "HEATFS") return "heat";
  if (typ === "HESH") return "hesh";
  return "ap";
}

/**
 * 图标分层规格（纯函数，可在 Node 中测试 / 供 UI 做图例）。
 * @returns {{pen:number, armorLevel:number, armorTier:string, mid:null|{type:'blast'|'damage',tier:string}, kind:string, topAttack:boolean}}
 */
export function shellIconSpec(shellDef) {
  const d = shellDef || {};
  const pen = Math.max(numeric(d.pen), numeric(d.jet_pen));
  let armorLevel = 0;
  for (let i = 0; i < ARMOR_TIERS.length; i += 1) {
    if (pen >= ARMOR_TIERS[i].min) armorLevel = i;
  }
  const fill = numeric(d.fill);
  const mass = numeric(d.mass);
  let mid = null;
  if (fill > 0) {
    mid = { type: "blast", tier: fill >= 3 ? "big" : fill >= 0.15 ? "middle" : "small" };
  } else if (mass > 0) {
    mid = { type: "damage", tier: mass >= 4 ? "big" : "small" };
  }
  return {
    pen,
    armorLevel,
    armorTier: ARMOR_TIERS[armorLevel].key,
    mid,
    kind: projectileKind(d),
    topAttack: !!d.top_attack,
  };
}

/* ============================ 基础路径工具 ============================ */

function addPoly(ctx, pts) {
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

function polyPath(ctx, pts) {
  ctx.beginPath();
  addPoly(ctx, pts);
}

function mirrorPts(pts) {
  return pts.map(([x, y]) => [-x, y]);
}

function paintPath(ctx, fill, lw, stroke = INK) {
  ctx.fillStyle = fill;
  ctx.fill();
  if (lw > 0) {
    ctx.lineWidth = lw;
    ctx.strokeStyle = stroke;
    ctx.lineJoin = "round";
    ctx.stroke();
  }
}

function vGrad(ctx, y0, y1, stops) {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  for (const [o, c] of stops) g.addColorStop(o, c);
  return g;
}

function steelFill(ctx, half) {
  const g = ctx.createLinearGradient(-half, 0, half, 0);
  g.addColorStop(0, "#2f3947");
  g.addColorStop(0.2, "#8b98ab");
  g.addColorStop(0.42, "#e0e7f0");
  g.addColorStop(0.62, "#92a0b3");
  g.addColorStop(0.86, "#4c5869");
  g.addColorStop(1, "#28313e");
  return g;
}

/* ============================ 弹丸（朝上，归一化坐标） ============================ */
// 所有形状都画在 x∈[-0.5,0.5], y∈[-0.5,0.5] 的框内，弹头朝 -y。
// 调用方负责 translate/scale；绘制旋转由 drawShellSprite 完成。

function drawApfsds(ctx, d, o) {
  const lw = o.lw;
  // 尾翼
  ctx.beginPath();
  addPoly(ctx, [[-0.04, 0.15], [-0.152, 0.43], [-0.092, 0.43], [-0.04, 0.3]]);
  addPoly(ctx, [[0.04, 0.15], [0.152, 0.43], [0.092, 0.43], [0.04, 0.3]]);
  paintPath(ctx, "#3d4859", lw * 0.9);
  // 尾焰/曳光
  ctx.beginPath();
  ctx.ellipse(0, 0.43, 0.034, 0.048, 0, 0, TAU);
  paintPath(ctx, o.tracer, lw * 0.65);
  // 细长弹芯
  polyPath(ctx, [[0, -0.5], [0.033, -0.42], [0.044, -0.33], [0.044, 0.24], [0.03, 0.375],
    [-0.03, 0.375], [-0.044, 0.24], [-0.044, -0.33], [-0.033, -0.42]]);
  paintPath(ctx, steelFill(ctx, 0.05), lw);
  // 钨芯尖端
  polyPath(ctx, [[0, -0.5], [0.033, -0.42], [0.044, -0.33], [0.02, -0.295],
    [-0.02, -0.295], [-0.044, -0.33], [-0.033, -0.42]]);
  paintPath(ctx, vGrad(ctx, -0.5, -0.29, [[0, "#6c7c92"], [0.5, "#3a475a"], [1, "#222b38"]]), lw * 0.75);
  // 曳光带 + 高光
  ctx.beginPath();
  ctx.rect(-0.03, 0.325, 0.06, 0.045);
  paintPath(ctx, o.tracer, lw * 0.55);
  ctx.beginPath();
  ctx.moveTo(0.012, -0.28);
  ctx.lineTo(0.012, 0.23);
  ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.lineWidth = lw * 0.65;
  ctx.lineCap = "round";
  ctx.stroke();
}

function drawSabot(ctx, d, o, blunt) {
  const lw = o.lw;
  // 尾翼 / 尾裙
  ctx.beginPath();
  addPoly(ctx, [[-0.066, 0.29], [-0.135, 0.44], [-0.086, 0.44], [-0.06, 0.36]]);
  addPoly(ctx, [[0.066, 0.29], [0.135, 0.44], [0.086, 0.44], [0.06, 0.36]]);
  paintPath(ctx, "#3d4859", lw * 0.9);
  // 曳光
  ctx.beginPath();
  ctx.ellipse(0, 0.432, 0.03, 0.036, 0, 0, TAU);
  paintPath(ctx, o.tracer, lw * 0.6);
  if (!blunt) {
    // APDS：次口径硬芯 + 脱壳弹托
    polyPath(ctx, [[-0.08, 0.42], [-0.095, 0.33], [-0.095, -0.1], [-0.062, -0.25], [-0.03, -0.385],
      [0, -0.49], [0.03, -0.385], [0.062, -0.25], [0.095, -0.1], [0.095, 0.33], [0.08, 0.42]]);
    paintPath(ctx, steelFill(ctx, 0.1), lw);
    polyPath(ctx, [[0, -0.49], [0.03, -0.385], [0.062, -0.25], [0.08, -0.13],
      [-0.08, -0.13], [-0.062, -0.25], [-0.03, -0.385]]);
    paintPath(ctx, vGrad(ctx, -0.5, -0.1, [[0, "#5d6e84"], [0.55, "#364354"], [1, "#1f2834"]]), lw * 0.72);
    // 弹托分瓣缝
    ctx.strokeStyle = "rgba(27,36,48,0.5)";
    ctx.lineWidth = lw * 0.55;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-0.09, 0.02);
    ctx.lineTo(-0.035, 0.2);
    ctx.moveTo(0.09, 0.02);
    ctx.lineTo(0.035, 0.2);
    ctx.stroke();
  } else {
    // APCR：钢质弹体 + 外露钨芯
    polyPath(ctx, [[-0.078, 0.42], [-0.09, 0.33], [-0.09, -0.05], [-0.062, -0.18], [-0.058, -0.27],
      [-0.028, -0.375], [0, -0.43], [0.028, -0.375], [0.058, -0.27], [0.062, -0.18],
      [0.09, -0.05], [0.09, 0.33], [0.078, 0.42]]);
    paintPath(ctx, steelFill(ctx, 0.1), lw);
    ctx.beginPath();
    ctx.moveTo(-0.03, -0.385);
    ctx.lineTo(-0.04, -0.28);
    ctx.lineTo(-0.04, 0.02);
    ctx.lineTo(0.04, 0.02);
    ctx.lineTo(0.04, -0.28);
    ctx.lineTo(0.03, -0.385);
    ctx.lineTo(0, -0.43);
    ctx.closePath();
    paintPath(ctx, vGrad(ctx, -0.45, 0.03, [[0, "#586980"], [0.6, "#2c3848"], [1, "#1c2531"]]), lw * 0.72);
    ctx.beginPath();
    ctx.moveTo(0.014, -0.36);
    ctx.lineTo(0.014, -0.02);
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = lw * 0.55;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  // 弹带
  ctx.beginPath();
  ctx.rect(-0.097, 0.225, 0.194, 0.055);
  paintPath(ctx, ORANGE, lw * 0.6);
}

function drawAp(ctx, d, o) {
  const lw = o.lw;
  const typ = String(d.typ || "").toUpperCase();
  // 曳光底
  ctx.beginPath();
  ctx.ellipse(0, 0.405, 0.05, 0.055, 0, 0, TAU);
  paintPath(ctx, o.tracer, lw * 0.65);
  // 弹体
  ctx.beginPath();
  ctx.moveTo(0, -0.485);
  ctx.bezierCurveTo(0.055, -0.405, 0.135, -0.29, 0.135, -0.12);
  ctx.lineTo(0.135, 0.27);
  ctx.lineTo(0.1, 0.415);
  ctx.lineTo(-0.1, 0.415);
  ctx.lineTo(-0.135, 0.27);
  ctx.lineTo(-0.135, -0.12);
  ctx.bezierCurveTo(-0.135, -0.29, -0.055, -0.405, 0, -0.485);
  ctx.closePath();
  paintPath(ctx, steelFill(ctx, 0.14), lw);
  // 风帽分离线
  ctx.beginPath();
  ctx.moveTo(-0.122, -0.15);
  ctx.quadraticCurveTo(0, -0.105, 0.122, -0.15);
  ctx.strokeStyle = "rgba(27,36,48,0.35)";
  ctx.lineWidth = lw * 0.55;
  ctx.stroke();
  // 被帽（APC / APCBC 等）
  if (typ.startsWith("APC")) {
    ctx.beginPath();
    ctx.rect(-0.126, -0.265, 0.252, 0.075);
    paintPath(ctx, vGrad(ctx, -0.27, -0.18, [[0, "#d7dfea"], [1, "#8c99ac"]]), lw * 0.7);
  }
  // 装药腔（APHE / APHEBC）
  if (typ.includes("HE")) {
    ctx.beginPath();
    ctx.arc(0, -0.035, 0.048, 0, TAU);
    paintPath(ctx, ORANGE, lw * 0.65);
    ctx.beginPath();
    ctx.arc(-0.013, -0.052, 0.014, 0, TAU);
    ctx.fillStyle = "rgba(255,255,255,0.6)";
    ctx.fill();
  }
  // 弹带
  ctx.beginPath();
  ctx.rect(-0.137, 0.215, 0.274, 0.055);
  paintPath(ctx, ORANGE, lw * 0.65);
  // 高光
  ctx.beginPath();
  ctx.moveTo(0.048, -0.3);
  ctx.lineTo(0.048, 0.2);
  ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.lineWidth = lw * 0.7;
  ctx.lineCap = "round";
  ctx.stroke();
}

function drawHe(ctx, d, o) {
  const lw = o.lw;
  // 底部曳光
  ctx.beginPath();
  ctx.ellipse(0, 0.41, 0.07, 0.055, 0, 0, TAU);
  paintPath(ctx, o.tracer, lw * 0.65);
  // 大弹头
  ctx.beginPath();
  ctx.moveTo(-0.128, 0.43);
  ctx.lineTo(-0.172, 0.32);
  ctx.lineTo(-0.172, -0.135);
  ctx.bezierCurveTo(-0.172, -0.25, -0.11, -0.345, -0.072, -0.38);
  ctx.lineTo(-0.072, -0.43);
  ctx.lineTo(0.072, -0.43);
  ctx.lineTo(0.072, -0.38);
  ctx.bezierCurveTo(0.11, -0.345, 0.172, -0.25, 0.172, -0.135);
  ctx.lineTo(0.172, 0.32);
  ctx.lineTo(0.128, 0.43);
  ctx.closePath();
  paintPath(ctx, steelFill(ctx, 0.18), lw);
  // 弹口环
  ctx.beginPath();
  ctx.rect(-0.075, -0.418, 0.15, 0.034);
  paintPath(ctx, vGrad(ctx, -0.42, -0.38, [[0, "#ffd48c"], [1, "#d97a1f"]]), lw * 0.55);
  // 引信
  ctx.beginPath();
  ctx.rect(-0.043, -0.5, 0.086, 0.078);
  paintPath(ctx, ORANGE, lw * 0.8);
  ctx.beginPath();
  ctx.rect(-0.018, -0.5, 0.036, 0.03);
  ctx.fillStyle = "#ffe1a8";
  ctx.fill();
  // 弹带
  ctx.beginPath();
  ctx.rect(-0.175, 0.245, 0.35, 0.06);
  paintPath(ctx, vGrad(ctx, 0.245, 0.305, [[0, "#f6a23c"], [0.5, "#d76f14"], [1, "#9d4c0c"]]), lw * 0.65);
  // 高光 / 识别刻线
  ctx.beginPath();
  ctx.moveTo(0.065, -0.25);
  ctx.lineTo(0.065, 0.21);
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.lineWidth = lw * 0.7;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-0.12, 0.1);
  ctx.lineTo(-0.05, 0.1);
  ctx.strokeStyle = "rgba(27,36,48,0.4)";
  ctx.lineWidth = lw * 0.55;
  ctx.stroke();
}

function drawHeat(ctx, d, o) {
  const lw = o.lw;
  const fin = /FS/i.test(String(d.typ || "")) || /FS/i.test(String(d.name || ""));
  if (fin) {
    ctx.beginPath();
    addPoly(ctx, [[-0.15, 0.31], [-0.212, 0.435], [-0.152, 0.43], [-0.12, 0.37]]);
    addPoly(ctx, [[0.15, 0.31], [0.212, 0.435], [0.152, 0.43], [0.12, 0.37]]);
    paintPath(ctx, "#3d4859", lw * 0.9);
  }
  ctx.beginPath();
  ctx.ellipse(0, 0.418, 0.065, 0.05, 0, 0, TAU);
  paintPath(ctx, o.tracer, lw * 0.65);
  // 钝头大弹体
  ctx.beginPath();
  ctx.moveTo(-0.12, 0.43);
  ctx.lineTo(-0.172, 0.315);
  ctx.lineTo(-0.172, -0.2);
  ctx.bezierCurveTo(-0.172, -0.33, -0.095, -0.43, 0, -0.455);
  ctx.bezierCurveTo(0.095, -0.43, 0.172, -0.33, 0.172, -0.2);
  ctx.lineTo(0.172, 0.315);
  ctx.lineTo(0.12, 0.43);
  ctx.closePath();
  paintPath(ctx, steelFill(ctx, 0.175), lw);
  // 聚能装药药型罩（倒 V 铜罩）
  polyPath(ctx, [[-0.098, -0.345], [0, -0.205], [0.098, -0.345], [0.098, -0.275], [0, -0.12], [-0.098, -0.275]]);
  paintPath(ctx, vGrad(ctx, -0.35, -0.12, [[0, "#ffc266"], [0.55, "#f08a22"], [1, "#b9540e"]]), lw * 0.72);
  ctx.beginPath();
  ctx.moveTo(-0.05, -0.295);
  ctx.lineTo(0, -0.205);
  ctx.lineTo(0.05, -0.295);
  ctx.strokeStyle = "rgba(255,244,214,0.8)";
  ctx.lineWidth = lw * 0.55;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
  // 弹带
  ctx.beginPath();
  ctx.rect(-0.175, 0.225, 0.35, 0.06);
  paintPath(ctx, vGrad(ctx, 0.225, 0.285, [[0, "#f6a23c"], [0.5, "#d76f14"], [1, "#9d4c0c"]]), lw * 0.65);
  ctx.beginPath();
  ctx.moveTo(0.068, -0.08);
  ctx.lineTo(0.068, 0.19);
  ctx.strokeStyle = "rgba(255,255,255,0.42)";
  ctx.lineWidth = lw * 0.65;
  ctx.lineCap = "round";
  ctx.stroke();
}

function drawHesh(ctx, d, o) {
  const lw = o.lw;
  ctx.beginPath();
  ctx.ellipse(0, 0.39, 0.08, 0.05, 0, 0, TAU);
  paintPath(ctx, o.tracer, lw * 0.65);
  // 矮胖碎甲弹
  ctx.beginPath();
  ctx.moveTo(-0.14, 0.41);
  ctx.lineTo(-0.2, 0.25);
  ctx.lineTo(-0.2, -0.1);
  ctx.bezierCurveTo(-0.2, -0.3, -0.12, -0.415, 0, -0.43);
  ctx.bezierCurveTo(0.12, -0.415, 0.2, -0.3, 0.2, -0.1);
  ctx.lineTo(0.2, 0.25);
  ctx.lineTo(0.14, 0.41);
  ctx.closePath();
  paintPath(ctx, steelFill(ctx, 0.2), lw);
  // 碎甲帽弧带
  ctx.beginPath();
  ctx.moveTo(-0.172, -0.27);
  ctx.quadraticCurveTo(0, -0.36, 0.172, -0.27);
  ctx.strokeStyle = "#e68120";
  ctx.lineWidth = 0.06;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-0.172, -0.27);
  ctx.quadraticCurveTo(0, -0.36, 0.172, -0.27);
  ctx.strokeStyle = "rgba(255, 226, 170, 0.55)";
  ctx.lineWidth = 0.02;
  ctx.stroke();
  // 弹带
  ctx.beginPath();
  ctx.rect(-0.202, 0.18, 0.404, 0.06);
  paintPath(ctx, vGrad(ctx, 0.18, 0.24, [[0, "#f6a23c"], [0.5, "#d76f14"], [1, "#9d4c0c"]]), lw * 0.65);
  ctx.beginPath();
  ctx.moveTo(0.08, -0.13);
  ctx.lineTo(0.08, 0.14);
  ctx.strokeStyle = "rgba(255,255,255,0.42)";
  ctx.lineWidth = lw * 0.65;
  ctx.lineCap = "round";
  ctx.stroke();
}

function drawAtgm(ctx, d, o) {
  const lw = o.lw;
  // 尾焰
  polyPath(ctx, [[-0.038, 0.395], [0.038, 0.395], [0, 0.54]]);
  ctx.fillStyle = "#f58b22";
  ctx.fill();
  polyPath(ctx, [[-0.018, 0.395], [0.018, 0.395], [0, 0.475]]);
  ctx.fillStyle = "#ffe7a8";
  ctx.fill();
  // 尾翼
  ctx.beginPath();
  addPoly(ctx, [[-0.055, 0.26], [-0.165, 0.43], [-0.102, 0.44], [-0.05, 0.35]]);
  addPoly(ctx, [[0.055, 0.26], [0.165, 0.43], [0.102, 0.44], [0.05, 0.35]]);
  paintPath(ctx, "#3f4b5d", lw * 0.9);
  // 弹体
  ctx.beginPath();
  ctx.moveTo(0, -0.49);
  ctx.bezierCurveTo(0.05, -0.465, 0.07, -0.4, 0.07, -0.31);
  ctx.lineTo(0.07, 0.295);
  ctx.lineTo(0.052, 0.395);
  ctx.lineTo(-0.052, 0.395);
  ctx.lineTo(-0.07, 0.295);
  ctx.lineTo(-0.07, -0.31);
  ctx.bezierCurveTo(-0.07, -0.4, -0.05, -0.465, 0, -0.49);
  ctx.closePath();
  paintPath(ctx, steelFill(ctx, 0.075), lw);
  // 中段弹翼
  ctx.beginPath();
  const wing = [[-0.06, 0.015], [-0.195, 0.115], [-0.195, 0.175], [-0.06, 0.095]];
  addPoly(ctx, wing);
  addPoly(ctx, mirrorPts(wing));
  paintPath(ctx, vGrad(ctx, 0.0, 0.18, [[0, "#c2cedd"], [0.5, "#78879b"], [1, "#3b4759"]]), lw * 0.9);
  // 导引头
  ctx.beginPath();
  ctx.rect(-0.072, -0.355, 0.144, 0.062);
  paintPath(ctx, "#22324a", lw * 0.6);
  ctx.beginPath();
  ctx.arc(0, -0.324, 0.017, 0, TAU);
  ctx.fillStyle = "#ffc766";
  ctx.fill();
  // 色带
  ctx.beginPath();
  ctx.rect(-0.072, 0.07, 0.144, 0.045);
  paintPath(ctx, ORANGE, lw * 0.55);
  // 高光
  ctx.beginPath();
  ctx.moveTo(0.032, -0.25);
  ctx.lineTo(0.032, 0.05);
  ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.lineWidth = lw * 0.65;
  ctx.lineCap = "round";
  ctx.stroke();
}

/**
 * 在归一化坐标系（弹头朝上，约 [-0.5,0.5]²）中绘制弹丸剪影。
 * 导出仅给同文件使用；外部请用 drawShellSprite。
 */
function drawProjectile(ctx, kind, d, opt = {}) {
  const lw = opt.lw ?? 1;
  const o = { lw: lw * 0.028, tracer: tracerColor(d) };
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  switch (kind) {
    case "apfsds": drawApfsds(ctx, d, o); break;
    case "apds": drawSabot(ctx, d, o, false); break;
    case "apcr": drawSabot(ctx, d, o, true); break;
    case "atgm": drawAtgm(ctx, d, o); break;
    case "he": drawHe(ctx, d, o); break;
    case "heat": drawHeat(ctx, d, o); break;
    case "hesh": drawHesh(ctx, d, o); break;
    default: drawAp(ctx, d, o); break;
  }
}

/* ============================ 图标版式（48 单位设计稿） ============================ */

const ICON_UNIT = 48;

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

function shieldPath(ctx, cx, ty, by, hw) {
  const r = Math.min(5, hw * 0.45);
  const belly = by - hw * 0.62;
  ctx.beginPath();
  ctx.moveTo(cx - hw, ty + r);
  ctx.quadraticCurveTo(cx - hw, ty, cx - hw + r, ty);
  ctx.lineTo(cx + hw - r, ty);
  ctx.quadraticCurveTo(cx + hw, ty, cx + hw, ty + r);
  ctx.lineTo(cx + hw, belly);
  ctx.quadraticCurveTo(cx + hw, by - hw * 0.22, cx, by);
  ctx.quadraticCurveTo(cx - hw, by - hw * 0.22, cx - hw, belly);
  ctx.closePath();
}

function drawArmorEmblem(ctx, level) {
  const cx = 24;
  const by = 42.2;
  const h = 21 + level * 4.2;
  const ty = by - h;
  const hw = 10 + level * 1.75;
  ctx.save();
  // 盾形钢板：档位越高，盾越大越厚
  shieldPath(ctx, cx, ty + 1.6, by + 1.4, hw + 0.8);
  ctx.fillStyle = "rgba(15, 22, 32, 0.22)";
  ctx.fill();
  shieldPath(ctx, cx, ty, by, hw);
  const g = ctx.createLinearGradient(0, ty, 0, by);
  g.addColorStop(0, "#a7b4c6");
  g.addColorStop(0.42, "#69798f");
  g.addColorStop(1, "#314158");
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.stroke();
  // 盾面内部：斜线铆合纹 + 分档横筋
  ctx.save();
  shieldPath(ctx, cx, ty, by, hw);
  ctx.clip();
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.lineWidth = 1.2;
  for (let k = -5; k <= 5; k += 1) {
    ctx.beginPath();
    ctx.moveTo(cx + k * 6 - 18, by + 4);
    ctx.lineTo(cx + k * 6 + 18, ty - 4);
    ctx.stroke();
  }
  ctx.strokeStyle = "rgba(15,22,32,0.35)";
  ctx.lineWidth = 1;
  const bandY = ty + h * 0.4;
  ctx.beginPath();
  ctx.moveTo(cx - hw, bandY);
  ctx.lineTo(cx + hw, bandY);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.beginPath();
  ctx.moveTo(cx - hw + 2, ty + 3.2);
  ctx.lineTo(cx + hw - 2, ty + 3.2);
  ctx.stroke();
  ctx.restore();
  // 顶部铆钉
  ctx.fillStyle = "rgba(226, 234, 244, 0.75)";
  for (const dx of [-1, 1]) {
    ctx.beginPath();
    ctx.arc(cx + dx * (hw - 3), ty + 3.6, 0.95, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function burstPath(ctx, cx, cy, R, spikes, innerK, jitter) {
  ctx.beginPath();
  const n = spikes * 2;
  for (let i = 0; i < n; i += 1) {
    const a = -Math.PI / 2 + (i * Math.PI) / spikes;
    const j = i % 2 === 0 ? 1 + jitter[(i / 2) % jitter.length] : 1;
    const rr = (i % 2 === 0 ? R : R * innerK) * j;
    const x = cx + Math.cos(a) * rr;
    const y = cy + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawMidLayer(ctx, mid) {
  const cx = 24;
  const cy = 23.4;
  if (mid.type === "blast") {
    const R = mid.tier === "big" ? 14.6 : mid.tier === "middle" ? 12.2 : 9.8;
    const jitter = [0.04, -0.07, 0.05, -0.03, 0.08, -0.05, 0.02, -0.06, 0.06, -0.04, 0.03, -0.05];
    ctx.save();
    burstPath(ctx, cx, cy, R, 12, 0.56, jitter);
    ctx.fillStyle = "rgba(230, 120, 20, 0.95)";
    ctx.fill();
    ctx.lineWidth = 1.15;
    ctx.strokeStyle = INK;
    ctx.lineJoin = "round";
    ctx.stroke();
    burstPath(ctx, cx, cy, R * 0.62, 12, 0.58, jitter.map((v) => -v * 0.7));
    ctx.fillStyle = "#f7b53f";
    ctx.fill();
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = "rgba(27,36,48,0.55)";
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.2, 0, TAU);
    ctx.fillStyle = "#ffe9b4";
    ctx.fill();
    ctx.restore();
  } else {
    // 无装药 → 损伤/破片层（沙色崩裂 + 钢屑）
    const R = mid.tier === "big" ? 12.8 : 9.6;
    const jitter = [0.16, -0.12, 0.08, -0.15, 0.1, -0.07, 0.14, -0.1, 0.06];
    ctx.save();
    burstPath(ctx, cx, cy, R, 9, 0.6, jitter);
    ctx.fillStyle = "rgba(232, 200, 144, 0.95)";
    ctx.fill();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = INK;
    ctx.lineJoin = "round";
    ctx.stroke();
    burstPath(ctx, cx, cy, R * 0.56, 9, 0.55, jitter.map((v) => -v * 0.6));
    ctx.fillStyle = "rgba(166, 106, 54, 0.92)";
    ctx.fill();
    // 崩裂纹
    ctx.strokeStyle = "rgba(27, 36, 48, 0.55)";
    ctx.lineWidth = 0.75;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx - R * 0.72, cy - R * 0.5);
    ctx.lineTo(cx - R * 0.34, cy - R * 0.14);
    ctx.lineTo(cx - R * 0.58, cy + R * 0.26);
    ctx.moveTo(cx + R * 0.66, cy - R * 0.42);
    ctx.lineTo(cx + R * 0.3, cy - R * 0.02);
    ctx.lineTo(cx + R * 0.55, cy + R * 0.38);
    ctx.stroke();
    ctx.restore();
  }
}

function drawTopAttackBadge(ctx, cx, cy, r) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx + 0.7, cy + 0.9, r, 0, TAU);
  ctx.fillStyle = "rgba(15, 22, 32, 0.28)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.fillStyle = ORANGE;
  ctx.fill();
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = INK;
  ctx.stroke();
  ctx.strokeStyle = "#fff7e6";
  ctx.lineWidth = r * 0.3;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // 顶部横杠 + 向下双折箭头 = 攻顶
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.4, cy - r * 0.52);
  ctx.lineTo(cx + r * 0.4, cy - r * 0.52);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.46, cy - r * 0.1);
  ctx.lineTo(cx, cy + r * 0.38);
  ctx.lineTo(cx + r * 0.46, cy - r * 0.1);
  ctx.stroke();
  ctx.restore();
}

function drawTierPips(ctx, armorLevel, mid) {
  // 左下：装甲档（1–4 格）
  const x0 = 6.2;
  const y = 41.2;
  for (let i = 0; i < 4; i += 1) {
    const x = x0 + i * 3.15;
    roundRectPath(ctx, x, y, 2.4, 2.4, 0.6);
    if (i <= armorLevel) {
      ctx.fillStyle = ORANGE;
      ctx.fill();
    } else {
      ctx.fillStyle = "rgba(27, 36, 48, 0.12)";
      ctx.fill();
    }
    ctx.lineWidth = 0.55;
    ctx.strokeStyle = "rgba(27, 36, 48, 0.55)";
    ctx.stroke();
  }
  // 右下：装药/损伤档（1–3 点）
  if (mid) {
    const n = mid.type === "blast" ? (mid.tier === "big" ? 3 : mid.tier === "middle" ? 2 : 1) : (mid.tier === "big" ? 2 : 1);
    const col = mid.type === "blast" ? ORANGE : "#8a5a2c";
    for (let i = 0; i < n; i += 1) {
      ctx.beginPath();
      ctx.arc(41.8 - i * 3.1, 42.4, 1.15, 0, TAU);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.lineWidth = 0.5;
      ctx.strokeStyle = "rgba(27, 36, 48, 0.6)";
      ctx.stroke();
    }
  }
}

function drawCornerTicks(ctx) {
  ctx.save();
  ctx.strokeStyle = "rgba(230, 120, 20, 0.9)";
  ctx.lineWidth = 1.3;
  ctx.lineCap = "round";
  // 左上 & 右上 角标（留出徽章位置）
  ctx.beginPath();
  ctx.moveTo(6.8, 10.4);
  ctx.lineTo(6.8, 7.6);
  ctx.lineTo(9.8, 7.6);
  ctx.moveTo(41.2, 6.8);
  ctx.lineTo(41.2, 4.4);
  ctx.stroke();
  ctx.restore();
}

/** 在 48 单位设计坐标中绘制完整图标（调用方负责按目标尺寸缩放）。 */
function drawIcon(ctx, d, top) {
  const spec = shellIconSpec(d);
  // 纸底
  roundRectPath(ctx, 1.5, 1.5, 45, 45, 10.5);
  const bg = ctx.createLinearGradient(2, 2, 44, 47);
  bg.addColorStop(0, "#fbf7ec");
  bg.addColorStop(0.5, "#f2ebda");
  bg.addColorStop(1, "#e1d6bf");
  ctx.fillStyle = bg;
  ctx.fill();

  ctx.save();
  roundRectPath(ctx, 1.5, 1.5, 45, 45, 10.5);
  ctx.clip();
  // 蓝图细格
  ctx.strokeStyle = "rgba(43, 72, 96, 0.075)";
  ctx.lineWidth = 0.55;
  for (let i = 6; i < 48; i += 6) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 48);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(48, i);
    ctx.stroke();
  }
  // 右上角暖光
  const glow = ctx.createRadialGradient(38, 8, 2, 38, 8, 34);
  glow.addColorStop(0, "rgba(255, 214, 140, 0.35)");
  glow.addColorStop(1, "rgba(255, 214, 140, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 48, 48);
  // 装甲档底盾
  drawArmorEmblem(ctx, spec.armorLevel);
  // 装药 / 损伤档
  if (spec.mid) drawMidLayer(ctx, spec.mid);
  // 弹丸剪影
  ctx.save();
  ctx.translate(24, 23.2);
  ctx.scale(30.4, 30.4);
  drawProjectile(ctx, spec.kind, d, { lw: 1.06 });
  ctx.restore();
  // 攻顶向下标记
  if (spec.topAttack) drawTopAttackBadge(ctx, 38.2, 10.6, 6.0);
  ctx.restore();

  // 外框
  roundRectPath(ctx, 1.5, 1.5, 45, 45, 10.5);
  ctx.strokeStyle = INK;
  ctx.lineWidth = top ? 2.3 : 1.85;
  ctx.lineJoin = "round";
  ctx.stroke();
  // 内框（top=true 说明图用橙色描边强调）
  roundRectPath(ctx, 4, 4, 40, 40, 8.4);
  ctx.lineWidth = top ? 1.15 : 0.7;
  ctx.strokeStyle = top ? ORANGE : "rgba(27, 36, 48, 0.2)";
  ctx.stroke();
  // 角标与图例点
  drawCornerTicks(ctx);
  drawTierPips(ctx, spec.armorLevel, spec.mid);
}

/* ============================ 导出 API ============================ */

const ICON_LAYER_CACHE = new Map();
const ICON_LAYER_MAX = 96;

/** 取（或生成）以 DPR=2 渲染的 size×size 离屏图标层；返回的 canvas 会被缓存复用。 */
function iconLayer(shellDef, sizePx, top) {
  const d = shellDef || {};
  const key = `${d.name || "?"}|${sizePx}|${top ? 1 : 0}`;
  const hit = ICON_LAYER_CACHE.get(key);
  if (hit) {
    ICON_LAYER_CACHE.delete(key);
    ICON_LAYER_CACHE.set(key, hit);
    return hit;
  }
  const cv = document.createElement("canvas");
  cv.width = sizePx * 2;
  cv.height = sizePx * 2;
  const g = cv.getContext("2d");
  g.scale((sizePx * 2) / ICON_UNIT, (sizePx * 2) / ICON_UNIT);
  drawIcon(g, d, top);
  ICON_LAYER_CACHE.set(key, cv);
  if (ICON_LAYER_CACHE.size > ICON_LAYER_MAX) {
    ICON_LAYER_CACHE.delete(ICON_LAYER_CACHE.keys().next().value);
  }
  return cv;
}

/**
 * 返回一个 size×size 的 canvas 元素（DPR=2 绘制，CSS 宽高 size px），用于 DOM 内的弹种图标。
 * 每次调用都返回新的 canvas；离屏位图按 name+size+top 缓存（LRU），重复渲染几乎零成本。
 * @param {object} shellDef  shells.json 中的一条弹种数据
 * @param {number} [size=48] CSS 像素尺寸
 * @param {boolean} [top=false] true = 说明图变体（橙内框强调；攻顶弹保留向下标记）
 * @returns {HTMLCanvasElement}
 */
export function createShellIcon(shellDef, size = 48, top = false) {
  if (typeof document === "undefined") {
    throw new Error("createShellIcon requires a DOM document");
  }
  const d = shellDef || {};
  const want = Number(size);
  const cssSize = Number.isFinite(want) && want > 0 ? want : 48;
  const px = Math.max(8, Math.round(cssSize));
  const cv = document.createElement("canvas");
  cv.width = px * 2;
  cv.height = px * 2;
  cv.style.width = `${cssSize}px`;
  cv.style.height = `${cssSize}px`;
  cv.setAttribute("aria-hidden", "true");
  const g = cv.getContext("2d");
  if (g) {
    g.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in g) g.imageSmoothingQuality = "high";
    g.drawImage(iconLayer(d, px, !!top), 0, 0, cv.width, cv.height);
  }
  return cv;
}

/**
 * 在给定 2D context 上画飞行/瞄准弹丸。angleDeg 来自 shell.angle()（上游约定：弹图朝上绘制，
 * 旋转角 = 速度方向 - 90°；pygame 正角为逆时针，Canvas 正角为顺时针，所以这里取 -angleDeg）。
 * 弹丸居中于 (x,y)，size 是弹丸绘制框边长。
 */
export function drawShellSprite(ctx, shellDef, x, y, angleDeg, size = 34) {
  if (!ctx || !shellDef) return;
  const s = Number.isFinite(Number(size)) && Number(size) > 0 ? Number(size) : 34;
  const spec = shellIconSpec(shellDef);
  const ang = Number.isFinite(Number(angleDeg)) ? Number(angleDeg) : -90;
  ctx.save();
  ctx.translate(Number(x) || 0, Number(y) || 0);
  ctx.rotate((-ang * Math.PI) / 180);
  // 轻微投影：让弹丸在暖纸天空和钢板上都保持清晰轮廓
  ctx.save();
  ctx.translate(0.036 * s, 0.05 * s);
  ctx.fillStyle = "rgba(12, 18, 28, 0.14)";
  ctx.beginPath();
  ctx.ellipse(0, 0, s * 0.19, s * 0.4, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.scale(s, s);
  drawProjectile(ctx, spec.kind, shellDef, { lw: 1.04 });
  ctx.restore();
}

/** 仅供测试：清空图标离屏缓存。 */
export function __clearIconCache() {
  ICON_LAYER_CACHE.clear();
}
