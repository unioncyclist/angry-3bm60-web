// 几何与碰撞基础函数：逐行移植自 upstream-repo/angry3bm60.py。
// 坐标方向沿用屏幕坐标系：x 向右、y 向下，角度单位为度、屏幕顺时针为正。
import { MM2PX, RICO_K } from "./constants.js";

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const hypot = (x, y) => Math.hypot(x, y);

/** 点 (px,py) 到线段 (x1,y1)-(x2,y2) 的最近点 */
export function segClosest(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : clamp(((px - x1) * dx + (py - y1) * dy) / l2, 0, 1);
  return [x1 + t * dx, y1 + t * dy];
}

export function segDist(px, py, x1, y1, x2, y2) {
  const [cx, cy] = segClosest(px, py, x1, y1, x2, y2);
  return Math.hypot(px - cx, py - cy);
}

export function cross(ox, oy, ax, ay, bx, by) {
  return (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);
}

export function segsCross(a, b, c, d) {
  const d1 = cross(c[0], c[1], d[0], d[1], a[0], a[1]);
  const d2 = cross(c[0], c[1], d[0], d[1], b[0], b[1]);
  const d3 = cross(a[0], a[1], b[0], b[1], c[0], c[1]);
  const d4 = cross(a[0], a[1], b[0], b[1], d[0], d[1]);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export function segSegDist(a, b, c, d) {
  if (segsCross(a, b, c, d)) return 0;
  return Math.min(
    segDist(c[0], c[1], a[0], a[1], b[0], b[1]),
    segDist(d[0], d[1], a[0], a[1], b[0], b[1]),
    segDist(a[0], a[1], c[0], c[1], d[0], d[1]),
    segDist(b[0], b[1], c[0], c[1], d[0], d[1]),
  );
}

/**
 * 运动线段 p0→p1 与旋转长方形（中心 cx,cy / 长 ln / 角 ang° / 厚 w）的扫掠碰撞。
 * 返回 { point:[x,y], normal:[nx,ny] } 或 null。起点已在扩展板内时返回 null。
 */
export function segRectHit(p0, p1, cx, cy, ln, ang, w, slack = 0) {
  const a = (ang * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const hl = ln / 2;
  const hw = w / 2;
  const toLocal = (px, py) => {
    const dx = px - cx;
    const dy = py - cy;
    return [dx * ca + dy * sa, -dx * sa + dy * ca];
  };
  const l0 = toLocal(p0[0], p0[1]);
  const l1 = toLocal(p1[0], p1[1]);
  const ddx = l1[0] - l0[0];
  const ddy = l1[1] - l0[1];
  let tmin = 0;
  let tmax = 1;
  let nx = 0;
  let ny = 0;
  for (const [o, dd, half, isX] of [
    [l0[0], ddx, hl, true],
    [l0[1], ddy, hw, false],
  ]) {
    if (Math.abs(dd) < 1e-9) {
      if (o < -half - slack || o > half + slack) return null;
      continue;
    }
    let t1 = (-half - slack - o) / dd;
    let t2 = (half + slack - o) / dd;
    let sn = isX ? [-1, 0] : [0, -1];
    if (t1 > t2) {
      [t1, t2] = [t2, t1];
      sn = isX ? [1, 0] : [0, 1];
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = sn[0];
      ny = sn[1];
    }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (nx === 0 && ny === 0) return null;
  const lx = l0[0] + ddx * tmin;
  const ly = l0[1] + ddy * tmin;
  const wx = cx + lx * ca - ly * sa;
  const wy = cy + lx * sa + ly * ca;
  const wnx = nx * ca - ny * sa;
  const wny = nx * sa + ny * ca;
  return { point: [wx, wy], normal: [wnx, wny] };
}

/**
 * 射线从板体外部沿 (dx,dy) 穿入后，与旋转矩形**实际**背面的穿出点。
 * 只用于穿板后的破片起点；与 segRectHit 的 slack 扩大命中区无关。
 * 返回世界坐标 [x,y]，射线不穿过矩形时返回 null。
 */
export function rayRectExit(px, py, dx, dy, cx, cy, ln, ang, w) {
  const a = (ang * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const ox = (px - cx) * ca + (py - cy) * sa;
  const oy = -(px - cx) * sa + (py - cy) * ca;
  const lx = dx * ca + dy * sa;
  const ly = -dx * sa + dy * ca;
  let tExit = Infinity;
  for (const [o, d, half] of [
    [ox, lx, ln / 2],
    [oy, ly, w / 2],
  ]) {
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(o) > half) return null;
      continue;
    }
    let t1 = (-half - o) / d;
    let t2 = (half - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tExit = Math.min(tExit, t2);
  }
  if (!Number.isFinite(tExit) || tExit <= 0) return null;
  return [px + dx * tExit, py + dy * tExit];
}

/** 跳弹速度更新（返回新速度，不修改传入对象；引擎内会写回 sh.vx/vy） */
export function ricochetVelocity(vx, vy, nx, ny) {
  const dot = vx * nx + vy * ny;
  return [
    (vx - dot * nx) * 0.85 - dot * nx * 0.25,
    (vy - dot * ny) * 0.85 - dot * ny * 0.25,
  ];
}

/** 原地跳弹（与上游 ricochet(sh,nx,ny) 等价） */
export function ricochet(sh, nx, ny) {
  [sh.vx, sh.vy] = ricochetVelocity(sh.vx, sh.vy, nx, ny);
}

/** 射线 (x0,y0)+t*(dx,dy) 与线段 p1-p2 的交点距离；要求 t>2 且 t<=maxlen */
export function raySegLen(x0, y0, dx, dy, maxlen, p1, p2) {
  const sx = p1[0];
  const sy = p1[1];
  const rx = p2[0] - sx;
  const ry = p2[1] - sy;
  const det = rx * dy - dx * ry;
  if (Math.abs(det) < 1e-9) return null;
  const t = (-(sx - x0) * ry + rx * (sy - y0)) / det;
  const s = (dx * (sy - y0) - dy * (sx - x0)) / det;
  if (t > 2 && s >= 0 && s <= 1 && t <= maxlen) return t;
  return null;
}

/**
 * 计算矩形板 a 纯竖直下落时，与另一矩形板 b 首次接触所需的“向下位移”。
 * 返回 t ≥ 0；若竖直平移永远无法使两者相交则返回 null。
 *
 * 方法：对两块旋转矩形做 SAT（分离轴）投影；把 a 向下平移 t 后，每个轴上的
 * 投影区间重叠条件给出一个关于 t 的闭区间，所有轴的交集即所有可行的 t。
 * 与我们物理模型一致：板只竖直平移、不旋转。用于替代上游用 topEdge 高度
 * 近似接触面的做法，避免出现“判定有支撑、实际还隔着 5~8px 的浮空板”。
 *
 * 参数是 Plate 形状（cx,cy,ln,w,ang 或 p1/p2 请用 cx/cy/ln/w/ang）。
 */
export function verticalDropToPlate(a, b) {
  const aa = ((a.ang ?? 0) * Math.PI) / 180;
  const ab = ((b.ang ?? 0) * Math.PI) / 180;
  const au = [Math.cos(aa), Math.sin(aa)];
  const av = [-Math.sin(aa), Math.cos(aa)];
  const bu = [Math.cos(ab), Math.sin(ab)];
  const bv = [-Math.sin(ab), Math.cos(ab)];
  const ahx = a.ln / 2;
  const ahy = a.w / 2;
  const bhx = b.ln / 2;
  const bhy = b.w / 2;
  const axes = [au, av, bu, bv];
  let lo = -Infinity;
  let hi = Infinity;
  const EPS = 1e-9;
  for (const n of axes) {
    const nx = n[0];
    const ny = n[1];
    const ac = a.cx * nx + a.cy * ny;
    const ar = ahx * Math.abs(au[0] * nx + au[1] * ny) + ahy * Math.abs(av[0] * nx + av[1] * ny);
    const bc = b.cx * nx + b.cy * ny;
    const br = bhx * Math.abs(bu[0] * nx + bu[1] * ny) + bhy * Math.abs(bv[0] * nx + bv[1] * ny);
    const amin = ac - ar;
    const amax = ac + ar;
    const bmin = bc - br;
    const bmax = bc + br;
    if (Math.abs(ny) < 1e-12) {
      // 竖直平移不改变该轴上的投影；此轴已经分离则永远无法接触。
      if (amin > bmax + EPS || amax < bmin - EPS) return null;
      continue;
    }
    const q1 = (bmax - amin) / ny;
    const q2 = (bmin - amax) / ny;
    lo = Math.max(lo, Math.min(q1, q2));
    hi = Math.min(hi, Math.max(q1, q2));
    if (lo > hi + EPS) return null;
  }
  // 可行区间全在 t<0：向下移动只会继续远离，不会接触。
  if (hi < -EPS) return null;
  return Math.max(0, lo);
}

/** 角度落在扇形 [a0,a1] 内（弧度，屏幕系顺时针为正） */
export function inFan(dx, dy, a0, a1) {
  const ang = Math.atan2(dy, dx);
  const span = (((a1 - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const off = (((ang - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return off <= span;
}

/** 关卡板条目（或 Plate）的长轴两端点 */
export function plateSeg(p) {
  const ang = p.ang ?? 0;
  const cx = p.cx;
  const cy = p.cy;
  const ln = p.ln;
  const a = (ang * Math.PI) / 180;
  const dx = Math.cos(a) * ln / 2;
  const dy = Math.sin(a) * ln / 2;
  return [[cx - dx, cy - dy], [cx + dx, cy + dy]];
}

/** 关卡板条目 → 中心到端点的偏移；也用于几何换算 */
export function plateEndXy(p) {
  const a = ((p.ang ?? 0) * Math.PI) / 180;
  return [Math.cos(a) * p.ln / 2, Math.sin(a) * p.ln / 2];
}

/** 编辑器删除/悬停命中：注意上游按 t 直接换算，未乘装甲倍率 */
export function platePointHit(p, px, py, pad = 6) {
  const a = ((p.ang ?? 0) * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const dx = px - p.cx;
  const dy = py - p.cy;
  const lx = dx * ca + dy * sa;
  const ly = -dx * sa + dy * ca;
  const w = Math.max(2, p.t * MM2PX);
  return Math.abs(lx) <= p.ln / 2 + pad && Math.abs(ly) <= w / 2 + pad;
}

/** 世界线段是否穿过/贴住旋转矩形板体（用于悬停高亮和冷却解除） */
export function pointDistanceToPlate(px, py, plate) {
  return segDist(px, py, plate.p1[0], plate.p1[1], plate.p2[0], plate.p2[1]);
}

export function degToRad(d) { return (d * Math.PI) / 180; }
export function radToDeg(r) { return (r * 180) / Math.PI; }
export function normalizeDeg180(d) { return ((d % 180) + 180) % 180 - 180; }
export function mod2pi(x) { return ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); }

export { RICO_K };
