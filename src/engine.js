// 核心物理/战斗引擎。所有公式与判定顺序移植自 upstream-repo/angry3bm60.py。
// 这里不依赖 DOM / Canvas：可在 Node 里做确定性单元测试与上游对照测试。
import {
  GROUND, ANCHOR, W, H, GRAVITY, GUIDED_G_K, DIST_K, MAXD_M, BLAST_MIN_M,
  PX_PER_M, CRUSH_SPD, PIG_G, FRICTION_MU, PIG_TISSUE_MM, ARMOR_HP_K,
  CHEM_PIERCE_SLOW, PENE_KEEP_FRAC, PENE_LOSS_K, MM2PX, PROX_R, RICO_K,
  RICO_K_PIG, MAX_DRAG, POWER_BASE, GUIDE_TURN, GUIDE_ACC, GUIDE_MAXSP,
  GUIDE_LIFE, JET_T, JET_GROW, JET_SEQ_GAP, JET_RAYS, BOOM_T, JET_KILL,
  NUM_SHOTS, ERA_LN, ERA_BODY_MM, ERA_T_DEFAULT,
  MAX_LEVELS, FAN_COL, COLORS,
  KINETIC_TYPES, FRAG_ANGLE_DEG, FRAG_RAYS, FRAG_PEN_RATIO, FRAG_PEN_CAP_MM,
  FRAG_RANGE_DEFAULT_M, APHE_DELAY_DEFAULT_M, FRAG_T, FRAG_COL,
} from "./constants.js";
import {
  segClosest, segDist, segSegDist, segRectHit, ricochet, raySegLen,
  inFan, plateSeg, plateEndXy, platePointHit, clamp, verticalDropToPlate,
  rayRectExit,
} from "./geometry.js";

export { platePointHit, plateEndXy, segRectHit, segSegDist };

const C_RED = [200, 40, 40];
const C_BLUE = [50, 90, 200];

export function addFloat(g, text, x, y, color = C_RED, hooks = null) {
  g.floats.push([text, x, y, 60, color]);
  if (hooks?.onFloat) hooks.onFloat(text, x, y, color);
}

// ================= 网页版写实毁伤辅助 =================
/** 全部动能穿甲类型（AP/APC/APHE/APCR/APDS/APFSDS 等）。 */
export function isKineticShell(d) {
  return !!d && KINETIC_TYPES.includes(d.typ);
}

/** 带装药的动能穿甲弹：14 发，走“穿板后按距离延时 360° 爆炸”。 */
export function isApheShell(d) {
  return isKineticShell(d) && d.fill !== null && d.fill !== undefined && Number(d.fill) > 0;
}

/** 非攻顶导弹：命中板时扇形中轴取起爆瞬间速度方向。 */
export function isNonTopAttackMissile(d) {
  return !!d && !!d.guided && !d.top_attack;
}

export function fragRangePx(d) {
  const m = d && d.frag_range_m !== null && d.frag_range_m !== undefined
    ? Number(d.frag_range_m)
    : FRAG_RANGE_DEFAULT_M;
  return Math.max(0, Number.isFinite(m) ? m : FRAG_RANGE_DEFAULT_M) * PX_PER_M;
}

/** 每发弹的破片扇形总角；APCR 保持 45°，其余动能弹默认 60°。 */
export function fragAngleDegFor(d) {
  const a = d && d.frag_angle_deg;
  return Number.isFinite(Number(a)) && a !== null && a !== undefined ? Number(a) : FRAG_ANGLE_DEG;
}

export function apheDelayPx(d) {
  const m = d && d.aphe_delay_m !== null && d.aphe_delay_m !== undefined
    ? Number(d.aphe_delay_m)
    : APHE_DELAY_DEFAULT_M;
  return Math.max(0, Number.isFinite(m) ? m : APHE_DELAY_DEFAULT_M) * PX_PER_M;
}

export function fragmentPenForPlate(pl) {
  return Math.min(pl.effKe() * FRAG_PEN_RATIO, FRAG_PEN_CAP_MM);
}

// ================= 装甲板 =================
export class Plate {
  /** @param {{cx:number,cy:number,ln:number,t:number,ang?:number,arn?:string,eq?:number|null}} p */
  constructor(p, armors) {
    this.cx = Number(p.cx);
    this.cy = Number(p.cy);
    this.ln = Number(p.ln);
    this.t = Number(p.t);
    this.eq = p.eq !== null && p.eq !== undefined ? Number(p.eq) : null;
    this.ang = Number(p.ang ?? 0);
    this.arn = armors[p.arn] ? p.arn : "轧压均质";
    this.ar = armors[this.arn];
    const a = (this.ang * Math.PI) / 180;
    const dx = (Math.cos(a) * this.ln) / 2;
    const dy = (Math.sin(a) * this.ln) / 2;
    this.p1 = [this.cx - dx, this.cy - dy];
    this.p2 = [this.cx + dx, this.cy + dy];
    const dispMm = this.ar.mul_fixed !== null ? this.ar.mul_fixed : this.t * this.ar.mul;
    this.w = Math.max(2.0, dispMm * MM2PX);
    this.hp = this.maxhp = this.t * ARMOR_HP_K;
    this.hits = this.ar.hits;
    this.alive = true;
    this.ghost = 0;
    this.host = null;
    this.hoff = null;
    this.vy = 0;
  }

  refreshGeometry() {
    const a = (this.ang * Math.PI) / 180;
    const dx = (Math.cos(a) * this.ln) / 2;
    const dy = (Math.sin(a) * this.ln) / 2;
    this.p1 = [this.cx - dx, this.cy - dy];
    this.p2 = [this.cx + dx, this.cy + dy];
  }

  effK() { return this.ar.mul; }

  /** 动能等效厚度(mm)。爆反使用 eq，其余直接使用滚轮等效厚度 t。 */
  effKe() { return this.eq !== null && this.eq !== undefined ? this.eq : this.t; }

  /** 爆炸等效厚度(mm) = 动能等效 × he_pen 倍率（空值按 1）。 */
  effHe() {
    const v = this.ar.he_pen;
    if (v === null || v === undefined) return this.effKe();
    return this.effKe() * v;
  }

  /** 为避免旧测试调用，保留上游命名。 */
  effMm() { return this.effKe(); }

  consumeHit() {
    if (this.hits < 0) return;
    this.hits -= 1;
    if (this.hits <= 0) {
      this.hits = 0;
      this.alive = false;
    }
  }

  closest(px, py) {
    return segClosest(px, py, this.p1[0], this.p1[1], this.p2[0], this.p2[1]);
  }

  topEdge() {
    return this.p1[1] <= this.p2[1] ? this.p1 : this.p2;
  }
}

export function makePlate(p, armors) {
  return new Plate(p, armors);
}

// ================= BVVD（圆形目标） =================
export class Pig {
  constructor(x, r, y = null, ground = GROUND) {
    this.x = Number(x);
    this.r = Number(r);
    this.y = y === null || y === undefined ? ground - r : Number(y);
    this.alive = true;
    this.vy = 0;
    this.vx = 0;
    this._ground = ground;
  }

  /** 脚下接触的支撑面：[支撑面 y, 支撑板或 null]；无则 [null,null]。 */
  contact(plates, ground = this._ground ?? GROUND) {
    const bottom = this.y + this.r;
    let bestY = null;
    let bestPl = null;
    for (const pl of plates) {
      if (!pl.alive) continue;
      if (pl.host === this) continue;
      if (pl.ar.snap) continue;
      const [cxp, cyp] = pl.closest(this.x, this.y);
      const dx = this.x - cxp;
      const dy = this.y - cyp;
      const dist = Math.hypot(dx, dy);
      const minD = this.r + pl.w / 2;
      if (dist <= minD + 2.0) {
        if (dy > -2.0 && (bestY === null || cyp - pl.w / 2 < bestY)) {
          bestY = cyp - pl.w / 2;
          bestPl = pl;
        }
      }
    }
    if (bottom >= ground - 3) {
      if (bestY === null || ground < bestY) {
        bestY = ground;
        bestPl = null;
      }
    }
    return [bestY, bestPl];
  }

  support(plates, ground = this._ground ?? GROUND) {
    return this.contact(plates, ground)[0];
  }

  /** 合力 [ax, ay, 支撑板列表] */
  contactForces(plates, ground = this._ground ?? GROUND) {
    const gx = 0.0;
    const gy = PIG_G;
    const contacts = [];
    for (const pl of plates) {
      if (!pl.alive || pl.host === this) continue;
      if (pl.ar.snap) continue;
      const [cxp, cyp] = pl.closest(this.x, this.y);
      const dx = this.x - cxp;
      const dy = this.y - cyp;
      const dist = Math.hypot(dx, dy);
      const minD = this.r + pl.w / 2;
      if (dist <= minD + 2.0 && dy > -2.0) {
        const n = dist > 1e-6 ? [dx / dist, dy / dist] : [0.0, -1.0];
        contacts.push([pl, [cxp, cyp], n]);
      }
    }
    const onGround = this.y + this.r >= ground - 3;
    if (contacts.length === 0 && !onGround) return [0.0, PIG_G, []];
    if (contacts.length === 0) return [0.0, 0.0, [null]];
    let main = contacts[0];
    for (const c of contacts) if (c[2][1] > main[2][1]) main = c;
    const [nmx, nmy] = main[2];
    const N = Math.max(0.0, -(gx * nmx + gy * nmy));
    const tx = -nmy;
    const ty = nmx;
    const ft = gx * tx + gy * ty;
    const fric = Math.max(-N * FRICTION_MU, Math.min(N * FRICTION_MU, ft));
    const ax = gx + N * nmx - fric * tx;
    const ay = gy + N * nmy - fric * ty;
    return [ax, ay, [main[0]]];
  }

  physics(plates, floats, pigs = null, ground = this._ground ?? GROUND) {
    if (!this.alive) return;
    const [ax, ay, sup] = this.contactForces(plates, ground);
    if (ay <= 1e-9 && sup) {
      const [supY, supPl] = this.contact(plates, ground);
      if (this.vy > CRUSH_SPD) {
        this.alive = false;
        floats.push(["砸死!", this.x, this.y - 30, 60, C_RED]);
      }
      if (supY !== null) this.y = supY - this.r;
      this.vy = 0.0;
      this.vx += ax;
      this.x += this.vx;
      if (supPl !== null && Math.abs(this.vx) > 0.01) {
        const [, cyp] = supPl.closest(this.x, this.y);
        if (this.y + this.r > cyp + 2) this.y = cyp - this.r;
      }
      return;
    }
    this.vy += ay;
    this.y += this.vy;
    this.vx = this.vx * 0.98 + ax;
    this.x += this.vx;
    for (const pl of plates) {
      if (!pl.alive || pl.ar.snap) continue;
      const [cxp, cyp] = pl.closest(this.x, this.y);
      const dx = this.x - cxp;
      const dy = this.y - cyp;
      const dist = Math.hypot(dx, dy);
      const minD = this.r + pl.w / 2;
      if (dist < minD && dist > 0.01) {
        if (this.vy > CRUSH_SPD) {
          this.alive = false;
          floats.push(["砸死!", this.x, this.y - 30, 60, C_RED]);
          return;
        }
        const push = (minD - dist) / dist;
        this.x += dx * push;
        this.y += dy * push;
        if (dy < 0) this.vy = Math.min(this.vy, 0.0);
      } else if (dist <= 0.01) {
        this.y -= minD;
      }
    }
    if (!this.alive) return;
    if (pigs) {
      for (const q of pigs) {
        if (q === this || !q.alive) continue;
        if (Math.hypot(this.x - q.x, this.y - q.y) < this.r + q.r) {
          const rel = Math.abs(this.vy - q.vy);
          if (rel > CRUSH_SPD) {
            this.alive = false;
            q.alive = false;
            floats.push(["砸死!", this.x, this.y - 30, 60, C_RED]);
          }
          break;
        }
      }
    }
    if (!this.alive) return;
    if (this.y + this.r > ground) {
      this.y = ground - this.r;
      if (this.vy > CRUSH_SPD) {
        this.alive = false;
        floats.push(["砸死!", this.x, this.y - 30, 60, C_RED]);
      }
      this.vy = 0.0;
    }
  }
}

// ================= 弹丸 =================
export class Shell {
  constructor(d, anchor = ANCHOR) {
    this.d = d;
    this.anchor = [anchor[0], anchor[1]];
    this.x = this.anchor[0];
    this.y = this.anchor[1];
    this.px = this.anchor[0];
    this.py = this.anchor[1];
    this.vx = 0;
    this.vy = 0;
    this.state = "ready"; // ready → aim → fly → done
    this.dist = 0.0;
    this.t = 0;
    this.ghead = 0.0;
    this.drop = 0.0;
    this.trail = [];
    this.cooldown = 0;
    this.cd_plate = null;
    this.worn = 0.0;
    // APHE 不再使用上游的“碰撞时按 mm 扣引信”规则，改走穿板后米制延时。
    this.fuz = isApheShell(d)
      ? null
      : (d.fuze_mm === null || d.fuze_mm === undefined ? null : d.fuze_mm);
    this.apheDelayPx = apheDelayPx(d);
    this.apheTimerActive = false;
    this.penTravel = 0.0;
    this.pending_boom = null;
  }

  pen() {
    if (this.d.pen === null || this.d.pen === undefined) return 0.0;
    const distM = (this.dist / PX_PER_M) * DIST_K;
    const decay = Math.min(distM / MAXD_M, 1);
    const fall = this.d.typ === "APCR" ? 0.5 : (this.d.typ === "APFSDS" ? 0.15 : 0.35);
    const base = this.d.pen * (1 - fall * decay);
    return Math.max(0.0, base - this.worn);
  }

  jetPenNow() {
    return Math.max(0.0, (this.d.jet_pen || 0.0) - this.worn);
  }

  angle() {
    if (this.state === "fly") return (-Math.atan2(this.vy, this.vx) * 180) / Math.PI - 90;
    const dx = this.anchor[0] - this.x;
    const dy = this.anchor[1] - this.y;
    if (this.state === "aim" && (dx || dy)) {
      return (-Math.atan2(dy, dx) * 180) / Math.PI - 90;
    }
    return -90.0;
  }

  launch(vx, vy) {
    const m = this.d.spd;
    this.vx = vx * m;
    this.vy = vy * m;
    this.ghead = Math.atan2(this.vy, this.vx);
    this.state = "fly";
  }

  step(mouse = [900.0, 300.0]) {
    if (this.state !== "fly") return;
    this.px = this.x;
    this.py = this.y;
    this.t += 1;
    if (this.d.guided) {
      const [mx, my] = mouse;
      const hx = Math.cos(this.ghead);
      const hy = Math.sin(this.ghead);
      const sx = mx - this.x;
      const sy = my - this.y;
      const fwd = hx * sx + hy * sy;
      if (fwd > 0) {
        const des = Math.atan2(sy, sx);
        const dd = ((des - this.ghead + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
        const lim = (GUIDE_TURN * Math.PI) / 180;
        this.ghead += Math.max(-lim, Math.min(lim, dd));
      }
      const sp = Math.min(Math.hypot(this.vx, this.vy) + GUIDE_ACC, GUIDE_MAXSP);
      this.vx = Math.cos(this.ghead) * sp;
      this.vy = Math.sin(this.ghead) * sp;
      this.drop = Math.min(this.drop + GRAVITY * GUIDED_G_K, 5.0 * GRAVITY * GUIDED_G_K);
      if (this.t > GUIDE_LIFE) this.pending_boom = [this.x, this.y];
    } else {
      this.vy += GRAVITY * this.d.grav;
    }
    this.x += this.vx;
    this.y += this.vy + (this.d.guided ? this.drop : 0.0);
    this.dist += Math.hypot(this.vx, this.vy);
    this.trail.push([this.x, this.y]);
    if (this.trail.length > 10) this.trail.shift();
  }
}

// ================= 爆炸 / 射流 =================
export function pierceSlowK(penNow, eff, chem = false) {
  const frac = penNow > 0 ? eff / penNow : 1.0;
  let keep = 1.0 - Math.max(0.0, frac - PENE_KEEP_FRAC) * PENE_LOSS_K;
  keep = Math.max(0.61, Math.min(1.0, keep));
  return keep * (chem ? CHEM_PIERCE_SLOW : 1.0);
}

/** 统一爆炸/射流判定：36 条射线，先统一计算后统一生效；串联股依次生效。 */
export function fanDamage(g, x, y, d, baseDir = 0.0, jetN = 1, hooks = {}) {
  if (d.boom_ang === null || d.boom_ang === undefined || jetN <= 0 || !d.boom_pen) return;
  let r = d.blast;
  if (!(r > 0)) r = BLAST_MIN_M * PX_PER_M;
  const [a0d, a1d] = d.boom_ang;
  const a0 = baseDir + (a0d * Math.PI) / 180;
  const full = a1d - a0d >= 359.9;
  const pen0 = d.boom_pen;
  const plates = g.plates;
  const pigs = g.pigs;
  const deadPigs = [];
  for (let jn = 0; jn < Math.max(0, jetN); jn += 1) {
    const reaches = new Array(JET_RAYS).fill(0.0);
    const roundPlates = [];
    for (let i = 0; i < JET_RAYS; i += 1) {
      const fr = a0d + ((a1d - a0d) * (i + 0.5)) / JET_RAYS;
      const aa = baseDir + (fr * Math.PI) / 180;
      const rdx = Math.cos(aa);
      const rdy = Math.sin(aa);
      const hits = [];
      for (const pl of plates) {
        if (!pl.alive) continue;
        const tt = raySegLen(x, y, rdx, rdy, r, pl.p1, pl.p2);
        if (tt !== null) hits.push([tt, pl]);
      }
      hits.sort((a, b) => a[0] - b[0]);
      let rem = pen0;
      let reach = r;
      for (const [tt, pl] of hits) {
        const eff = pl.effHe();
        if (rem > eff) {
          if (!roundPlates.includes(pl)) roundPlates.push(pl);
          rem = (rem - eff) / 2.0;
        } else {
          reach = tt;
          break;
        }
      }
      reaches[i] = reach;
      const ex = x + rdx * reach;
      const ey = y + rdy * reach;
      for (const p of pigs) {
        if (p.alive && !deadPigs.includes(p) && segDist(p.x, p.y, x, y, ex, ey) < JET_KILL) {
          deadPigs.push(p);
        }
      }
    }
    for (const pl of roundPlates) {
      pl.alive = false;
      pl.ghost = Math.max(pl.ghost, JET_SEQ_GAP * jn + JET_T);
    }
    if (full) {
      for (const p of pigs) {
        if (p.alive && !deadPigs.includes(p) && Math.hypot(p.x - x, p.y - y) < r &&
            !plates.some((pl) => pl.alive && !roundPlates.includes(pl) &&
              segSegDist([x, y], [p.x, p.y], pl.p1, pl.p2) < pl.w / 2)) {
          deadPigs.push(p);
        }
      }
    }
    if (pen0 > 0 && roundPlates.length === 0 && Math.min(...reaches) < r - 1.0) {
      addFloat(g, "未穿!", x, y - 24, C_RED, hooks);
    }
  if (!g.jets) g.jets = [];
  g.jets.push([x, y, r, a1d - a0d, FAN_COL, a0, -JET_SEQ_GAP * jn, reaches]);
  }
  for (const p of deadPigs) p.alive = false;
  if (deadPigs.length && hooks?.onImpact) {
    hooks.onImpact({ kind: "blast", x, y, count: deadPigs.length, shell: d.name });
  }
}

export function explodeAt(g, x, y, d, baseDir = 0.0, jetN = 1, hooks = {}) {
  if (hooks.playFx) hooks.playFx("boom");
  if (hooks.onExplode) hooks.onExplode(x, y, d, baseDir, jetN);
  // 测试/回放钩子：允许替换爆炸实现（上游 hit_plate_g 接收 explode 回调）。
  // 正常游戏与 UI 不会设置 hooks.explode，此时始终走真实 fanDamage。
  if (typeof hooks.explode === "function") {
    hooks.explode(x, y, d, baseDir, jetN);
    return;
  }
  fanDamage(g, x, y, d, baseDir, jetN, hooks);
}

export function boomAngleDir(d, baseAng) {
  return d.boom_world ? 0.0 : baseAng;
}

/**
 * 穿甲破片扇形（网页版新增）：总角按弹种 `frag_angle_deg`（默认 60°，APCR 45°）固定 36 条射线，每条破片独立带穿深。
 * 命中活板时 `rem > effHe` 才整块毁板，继续飞并令 `rem -= effHe`；否则停在板前。
 * 不再套用 HEAT 的逐层减半。只影响 BVVD 时沿用 9px 射线杀伤带。
 * 视觉记录到独立的 g.frags，不污染 HE/HEAT 的 g.jets。
 */
export function fragmentFanDamage(g, x, y, baseDir, fragPen, range, angleDeg = FRAG_ANGLE_DEG, hooks = {}) {
  if (!(range > 0) || !(fragPen > 0)) return;
  const span = (angleDeg * Math.PI) / 180;
  const a0 = baseDir - span / 2;
  const reaches = new Array(FRAG_RAYS).fill(0.0);
  const deadPigs = [];
  const roundPlates = [];
  for (let i = 0; i < FRAG_RAYS; i += 1) {
    const aa = a0 + (span * (i + 0.5)) / FRAG_RAYS;
    const rdx = Math.cos(aa);
    const rdy = Math.sin(aa);
    const hits = [];
    for (const pl of g.plates) {
      if (!pl.alive) continue;
      const tt = raySegLen(x, y, rdx, rdy, range, pl.p1, pl.p2);
      if (tt !== null) hits.push([tt, pl]);
    }
    hits.sort((a, b) => a[0] - b[0]);
    let rem = fragPen;
    let reach = range;
    for (const [tt, pl] of hits) {
      const eff = pl.effHe();
      if (rem > eff) {
        if (!roundPlates.includes(pl)) roundPlates.push(pl);
        rem -= eff;
      } else {
        reach = tt;
        break;
      }
    }
    reaches[i] = reach;
    const ex = x + rdx * reach;
    const ey = y + rdy * reach;
    for (const p of g.pigs) {
      if (p.alive && !deadPigs.includes(p) && segDist(p.x, p.y, x, y, ex, ey) < JET_KILL) {
        deadPigs.push(p);
      }
    }
  }
  for (const pl of roundPlates) {
    pl.alive = false;
    pl.ghost = Math.max(pl.ghost, FRAG_T);
  }
  if (!g.frags) g.frags = [];
  g.frags.push([x, y, range, angleDeg, FRAG_COL, a0, 0, reaches]);
  for (const p of deadPigs) p.alive = false;
  if (deadPigs.length && hooks?.onImpact) {
    hooks.onImpact({ kind: "fragment", x, y, count: deadPigs.length });
  }
}

/** 某块板被普通击穿后，从背面真实穿出点发射本次穿甲破片扇。 */
function spawnKineticFragmentFan(g, sh, pl, exitX, exitY, ux, uy, hooks = {}) {
  if (!isKineticShell(sh.d)) return;
  const fragPen = fragmentPenForPlate(pl);
  fragmentFanDamage(
    g, exitX, exitY, Math.atan2(uy, ux), fragPen, fragRangePx(sh.d),
    fragAngleDegFor(sh.d), hooks,
  );
}

// ================= 粒子/火花 =================
export function sparksLocal(g, x, y, n, color, sp = 3.0) {
  if (!g.parts) return;
  for (let i = 0; i < n; i += 1) {
    const a = Math.random() * Math.PI * 2;
    const v = 0.5 + Math.random() * (sp - 0.5);
    g.parts.push([
      x, y, Math.cos(a) * v, Math.sin(a) * v - 1,
      Math.floor(Math.random() * 17) + 14, 30, color, Math.floor(Math.random() * 2) + 2,
    ]);
  }
}

// ================= 弹体撞板 =================
export function hitPlate(g, sh, pl, segP0, segP1, hooks = {}) {
  if (sh.cooldown > 0 && sh.cd_plate === pl) return false;
  const hit = segRectHit(segP0, segP1, pl.cx, pl.cy, pl.ln, pl.ang, pl.w, 8);
  if (hit === null) return false;
  const [cx, cy] = hit.point;
  let [nx, ny] = hit.normal;
  const sp = Math.hypot(sh.vx, sh.vy) || 1;
  if (sh.vx * nx + sh.vy * ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  const ux = sh.vx / sp;
  const uy = sh.vy / sp;
  const eff = pl.effKe();
  const instant = (sh.fuz !== null && sh.fuz <= 1.0) || sh.d.typ === "HESH";
  const hasFan = sh.d.boom_ang !== null && sh.d.boom_ang !== undefined && sh.d.boom_pen > 0;
  if (hooks?.onImpact) {
    hooks.onImpact({ kind: "plate", x: cx, y: cy, arn: pl.arn, shell: sh.d.name, typ: sh.d.typ });
  }

  if (pl.arn === "爆反") {
    sparksLocal(g, cx, cy, 8, [255, 170, 60]);
    if (g.booms) g.booms.push([cx, cy, 18, 0]);
    if (instant) {
      sh.state = "done";
      const boomDir = sh.d.boom_world ? 0.0 : Math.atan2(uy, ux);
      explodeAt(g, cx, cy, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
      pl.consumeHit();
      return true;
    }
    sh.worn += Math.min(Math.max(sh.pen(), sh.d.boom_pen), pl.effHe());
    pl.consumeHit();
    return false;
  }

  if (pl.hits !== 0) pl.consumeHit();
  const pa = (pl.ang * Math.PI) / 180;
  let pnx = -Math.sin(pa);
  let pny = Math.cos(pa);
  if (sh.vx * pnx + sh.vy * pny > 0) {
    pnx = -pnx;
    pny = -pny;
  }
  const angDeg = (Math.acos(Math.max(0.0, Math.min(1.0, -(sh.vx * pnx + sh.vy * pny) / sp))) * 180) / Math.PI;
  const fwdNx = -pnx;
  const fwdNy = -pny;
  let ricoA = sh.d.rico !== null && sh.d.rico !== undefined ? sh.d.rico * RICO_K : null;
  const chem = (sh.d.fill || 0) > 0 || sh.d.boom_pen > 0;

  // 1) 引信判定
  if (instant) {
    sh.state = "done";
    // 网页版：非攻顶导弹命中装甲板不再偏转，扇形中轴改取起爆瞬间速度方向；
    // 其他瞬发弹（HE/HEAT/HESH）保留上游的板内法线基准。
    const boomDir = sh.d.boom_world
      ? 0.0
      : (isNonTopAttackMissile(sh.d) ? Math.atan2(uy, ux) : Math.atan2(fwdNy, fwdNx));
    if (hasFan) explodeAt(g, cx, cy, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
    return true;
  }
  // 2) 跳弹判定
  if (ricoA !== null && angDeg > ricoA) {
    ricochet(sh, nx, ny);
    sh.x = cx + nx * (pl.w / 2 + 14);
    sh.y = cy + ny * (pl.w / 2 + 14);
    addFloat(g, "跳弹!", cx, cy - 24, C_BLUE, hooks);
    sparksLocal(g, cx, cy, 6, [210, 225, 255]);
    return false;
  }
  // 3) 击穿判定
  const penNow = sh.pen();
  if (penNow >= eff) {
    sh.worn += eff;
    if (sh.fuz !== null) sh.fuz -= eff;
    const sk = pierceSlowK(penNow, eff, chem);
    sh.vx *= sk;
    sh.vy *= sk;
    const ns = Math.hypot(sh.vx, sh.vy) || 1;
    sh.x = cx + (sh.vx / ns) * (pl.w / 2 + 12);
    sh.y = cy + (sh.vy / ns) * (pl.w / 2 + 12);
    sh.cooldown = 1;
    sh.cd_plate = pl;
    // 网页版：任何动能穿甲弹每次普通击穿都在板背面真实穿出点撒破片扇（角度按弹种）。
    const exit = rayRectExit(cx, cy, ux, uy, pl.cx, pl.cy, pl.ln, pl.ang, pl.w);
    const exitX = exit ? exit[0] : cx + ux * (pl.w / 2 + 12);
    const exitY = exit ? exit[1] : cy + uy * (pl.w / 2 + 12);
    spawnKineticFragmentFan(g, sh, pl, exitX, exitY, ux, uy, hooks);
    // APHE：首次击穿启动米制延时；后续击穿不重置计时（累计在 stepGame 中）。
    if (isApheShell(sh.d) && !sh.apheTimerActive) {
      sh.apheTimerActive = true;
      sh.penTravel = 0.0;
    }
    return false;
  }
  // 4) 未击穿
  addFloat(g, "未穿!", cx, cy - 24, C_RED, hooks);
  sparksLocal(g, cx, cy, 5, [200, 205, 215]);
  if (chem && sh.fuz !== null && (sh.fuz <= 0 || eff >= sh.fuz)) {
    sh.state = "done";
    const boomDir = sh.d.boom_world ? 0.0 : Math.atan2(uy, ux);
    if (hasFan) explodeAt(g, cx, cy, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
  } else if (isApheShell(sh.d)) {
    // 网页版 APHE：未击穿且未跳弹的硬碰撞在接触点提前起爆（全圆，基准方向不影响结果）。
    sh.state = "done";
    const boomDir = sh.d.boom_world ? 0.0 : Math.atan2(uy, ux);
    if (hasFan) explodeAt(g, cx, cy, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
  } else if (chem) {
    sparksLocal(g, cx, cy, 3, [120, 120, 130]);
  }
  sh.state = "done";
  return true;
}

// ================= 板坠落 / 爆反跟随 =================
export function platesFall(plates, ground = GROUND) {
  for (const pl of plates) {
    if (!pl.alive || pl.ar.snap) continue;
    const seg1 = [pl.p1, pl.p2];
    const half1 = pl.w / 2;
    const low = pl.p1[1] >= pl.p2[1] ? pl.p1 : pl.p2;
    let drop = null; // 本帧可用的最小向下贴合距离；null = 尚无支撑，继续下落
    if (low[1] >= ground - 6) {
      // 地面沿用上游的“最低长轴端点”规则；不再在 vy=0 时豁免贴合。
      drop = Math.max(0, ground - low[1]);
    } else {
      for (const o of plates) {
        if (o === pl || !o.alive || o.ar.snap) continue;
        const seg2 = [o.p1, o.p2];
        if (!(segSegDist(seg1[0], seg1[1], seg2[0], seg2[1]) < half1 + o.w / 2 + 2)) continue;
        // 保留上游“接触点须在圆心/中心以下”的方向门槛，排除被上方板托住。
        const c1 = segClosest(pl.p1[0], pl.p1[1], o.p1[0], o.p1[1], o.p2[0], o.p2[1]);
        const c2 = segClosest(pl.p2[0], pl.p2[1], o.p1[0], o.p1[1], o.p2[0], o.p2[1]);
        const cp = Math.hypot(pl.p1[0] - c1[0], pl.p1[1] - c1[1]) <=
          Math.hypot(pl.p2[0] - c2[0], pl.p2[1] - c2[1]) ? c1 : c2;
        if (cp[1] < pl.cy - 2) continue;
        // 真正的几何接触：本板竖直下落到与 o 的矩形首次接触的位移。
        // 上游用 o.topEdge() 的高度，对倾斜/错位的支撑会把板吸到半空、又因
        // “间隙 <8 才贴合”而停在半空（或反复弹跳）。这里直接求精确接触位移：
        //   0 < drop < 8 → 向下贴到真实接触位置；
        //   drop = 0     → 已经接触/重叠，保持；
        //   drop ≥ 8     → 本帧还够不到，继续加速下落，直到进入 8px 捕获范围。
        const d = verticalDropToPlate(pl, o);
        if (d === null || d >= 8) continue;
        if (drop === null || d < drop) drop = d;
      }
    }
    if (drop !== null) {
      if (drop > 1e-9) {
        pl.cy += drop;
        pl.refreshGeometry();
      }
      pl.vy = 0.0;
    } else {
      pl.vy = (pl.vy || 0.0) + 0.4;
      pl.cy += pl.vy;
      pl.refreshGeometry();
    }
  }
}

export function eraFollow(plates, pigs) {
  for (const pl of plates) {
    if (!pl.alive || !pl.ar.snap || pl.host === null) continue;
    const h = pl.host;
    if (!h.alive) {
      pl.alive = false;
      continue;
    }
    if (h instanceof Plate) {
      pl.cx = h.cx + pl.hoff[0];
      pl.cy = h.cy + pl.hoff[1];
      pl.ang = h.ang + (pl.hoff.length > 2 ? pl.hoff[2] : 0);
    } else {
      pl.cx = h.x + pl.hoff[0];
      pl.cy = h.y + pl.hoff[1];
    }
    pl.refreshGeometry();
  }
}

// ================= 关卡生成 =================
export function createEmptyLevel() {
  return {
    name: "新关卡", shots: NUM_SHOTS, shells: null, ammo: null,
    magazine: [], bay: [], plates: [], pigs: [],
  };
}

/**
 * 关卡 dict → {plates, pigs, ammo}。
 * 爆反按“与宿主线段距离 < 半厚之和+4”绑定到首个钢板，否则绑定圆周半径内的 BVVD。
 */
export function spawnLevel(level, armors, shellDefs, ground = GROUND) {
  const plates = (level.plates || []).map((p) => new Plate(p, armors));
  const pigs = (level.pigs || []).map((q) => new Pig(q.x, q.r, q.y ?? null, ground));
  for (const pl of plates) {
    if (!pl.ar.snap) continue;
    for (const o of plates) {
      if (o === pl || !o.alive || o.ar.snap) continue;
      if (segSegDist(pl.p1, pl.p2, o.p1, o.p2) < pl.w / 2 + o.w / 2 + 4) {
        pl.host = o;
        pl.hoff = [pl.cx - o.cx, pl.cy - o.cy, pl.ang - o.ang];
        break;
      }
    }
    if (pl.host === null) {
      for (const q of pigs) {
        if (Math.hypot(pl.cx - q.x, pl.cy - q.y) < q.r + pl.ln / 2) {
          pl.host = q;
          pl.hoff = [pl.cx - q.x, pl.cy - q.y];
          break;
        }
      }
    }
  }
  const byName = new Map((shellDefs || []).map((d) => [d.name, d]));
  const ammo = {};
  for (const n of level.bay || []) {
    if (byName.has(n)) ammo[n] = (ammo[n] || 0) + 1;
    else ammo[n] = -1;
  }
  return { plates, pigs, ammo };
}

export function availableShellIndices(g, shellDefs) {
  return shellDefs.map((d, i) => (g.ammo[d.name] > 0 ? i : -1)).filter((i) => i >= 0);
}

export function makeShell(def, anchor = ANCHOR) {
  return new Shell(def, anchor);
}

export function createGame(level, opts) {
  const { armors, shells, levelIndex = 0, hooks = {}, ground = GROUND } = opts;
  const { plates, pigs, ammo } = spawnLevel(level, armors, shells, ground);
  const avail = [];
  for (let i = 0; i < shells.length; i += 1) if ((ammo[shells[i].name] || 0) > 0) avail.push(i);
  const selected = avail.length ? avail[0] : 0;
  const g = {
    plates, pigs, ammo, selected, levelIndex, shells, armors, hooks, ground,
    shell: new Shell(shells[selected], ANCHOR),
    over: null, booms: [], floats: [], jets: [], frags: [], parts: [], aim: null,
    mouse: [900.0, 300.0], bgmOn: true, infoOpen: false,
  };
  return g;
}

export function swapShell(g) {
  const shells = g.shells;
  const avail = availableShellIndices(g, shells);
  if (avail.length && (!avail.includes(g.selected) || (g.ammo[shells[g.selected].name] || 0) <= 0)) {
    const start = avail.includes(g.selected) ? avail.indexOf(g.selected) : 0;
    for (let k = 0; k < avail.length; k += 1) {
      const idx = avail[(start + k) % avail.length];
      if ((g.ammo[shells[idx].name] || 0) > 0) {
        g.selected = idx;
        break;
      }
    }
  }
  g.shell = new Shell(shells[g.selected], ANCHOR);
  return g.shell;
}

export function resetGame(g) {
  // 供测试/后续轮次复用：基于已有 g 的关卡索引重建全部状态（由 index 负责替换 g）。
  return g;
}

// ================= 玩法输入动作 =================
export function startAim(g, x, y) {
  const b = g.shell;
  if (b.state === "ready" && Math.hypot(x - b.x, y - b.y) < 60) {
    b.state = "aim";
    g.aim = [x, y];
    return true;
  }
  return false;
}

export function updateAim(g, x, y) {
  const b = g.shell;
  if (!b || b.state !== "aim") return false;
  const dx = x - ANCHOR[0];
  const dy = y - ANCHOR[1];
  const d = Math.hypot(dx, dy) || 1;
  const k = Math.min(d, MAX_DRAG) / d;
  b.x = ANCHOR[0] + dx * k;
  b.y = ANCHOR[1] + dy * k;
  return true;
}

export function releaseAim(g) {
  const b = g.shell;
  if (!b || b.state !== "aim") return false;
  const dx = ANCHOR[0] - b.x;
  const dy = ANCHOR[1] - b.y;
  let launched = false;
  if (Math.hypot(dx, dy) > 10) {
    g.ammo[b.d.name] = Math.max(0, (g.ammo[b.d.name] || 0) - 1);
    b.launch(dx * POWER_BASE, dy * POWER_BASE);
    launched = true;
    if (g.hooks?.onLaunch) g.hooks.onLaunch(b);
    if (g.hooks?.playFx) {
      g.hooks.playFx("launch");
      if (b.d.guided) g.hooks.playFx("missile");
    }
  } else {
    b.x = ANCHOR[0];
    b.y = ANCHOR[1];
    b.state = "ready";
  }
  g.aim = null;
  return launched;
}

export function selectShell(g, globalIndex) {
  const shells = g.shells;
  if (globalIndex < 0 || globalIndex >= shells.length) return false;
  const name = shells[globalIndex].name;
  if (!((g.ammo[name] || 0) > 0)) return false;
  g.selected = globalIndex;
  g.shell = new Shell(shells[globalIndex], ANCHOR);
  return true;
}

export function cycleShell(g, delta) {
  const avail = availableShellIndices(g, g.shells);
  if (!avail.length) return false;
  const p = avail.includes(g.selected) ? avail.indexOf(g.selected) : 0;
  const n = avail.length;
  const next = avail[(((p - delta) % n) + n) % n];
  g.selected = next;
  g.shell = new Shell(g.shells[next], ANCHOR);
  return true;
}

export function chooseNumberKey(g, n) {
  const avail = availableShellIndices(g, g.shells);
  const idx = n - 1;
  if (idx >= 0 && idx < avail.length) {
    g.selected = avail[idx];
    g.shell = new Shell(g.shells[g.selected], ANCHOR);
    return true;
  }
  return false;
}

export function triggerTopAttack(g) {
  const b = g.shell;
  if (b.state === "fly" && b.d.top_attack) {
    explodeAt(g, b.x, b.y, b.d, 0.0, Math.max(0, b.d.jet_n | 0), g.hooks || {});
    b.state = "done";
    return true;
  }
  return false;
}

// ================= 每帧更新 =================
export function stepGame(g, mouse = null) {
  if (mouse) g.mouse = [mouse[0], mouse[1]];
  const hooks = g.hooks || {};
  const ground = g.ground ?? GROUND;
  const sh = g.shell;
  sh.step(g.mouse);

  // 网页版 APHE 米制延时：从首次击穿起累计实际飞行路径，走满 1m（默认 30px）
  // 就在本帧轨迹的精确位置 360° 起爆；后续击穿不重置。硬碰撞提前爆在 hitPlate。
  if (sh.state === "fly" && sh.apheTimerActive) {
    const stepLen = Math.hypot(sh.x - sh.px, sh.y - sh.py);
    if (sh.penTravel + stepLen >= sh.apheDelayPx) {
      const left = Math.max(0.0, sh.apheDelayPx - sh.penTravel);
      const frac = stepLen > 0 ? Math.min(1.0, left / stepLen) : 1.0;
      const bx = sh.px + (sh.x - sh.px) * frac;
      const by = sh.py + (sh.y - sh.py) * frac;
      sh.x = bx;
      sh.y = by;
      if (sh.trail.length) sh.trail[sh.trail.length - 1] = [bx, by];
      const boomDir = sh.d.boom_world ? 0.0 : Math.atan2(sh.vy, sh.vx);
      explodeAt(g, bx, by, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
      sh.state = "done";
      sh.penTravel = sh.apheDelayPx;
    } else {
      sh.penTravel += stepLen;
    }
  }

  if (sh.cd_plate !== null) {
    const cp = sh.cd_plate;
    if (!cp.alive || segSegDist([sh.x, sh.y], [sh.x, sh.y], cp.p1, cp.p2) > cp.w / 2 + 6) {
      sh.cooldown = 0;
      sh.cd_plate = null;
    }
  }

  if (sh.state === "fly" && sh.d.prox && sh.t > 6) {
    const near = sh.y + 8 >= ground ||
      g.plates.some((pl) => pl.alive &&
        segSegDist([sh.px, sh.py], [sh.x, sh.y], pl.p1, pl.p2) < PROX_R + pl.w / 2) ||
      g.pigs.some((p) => p.alive && Math.hypot(sh.x - p.x, sh.y - p.y) < PROX_R + p.r);
    if (near) {
      const boomDir = sh.d.boom_world ? 0.0 : Math.atan2(sh.vy, sh.vx);
      explodeAt(g, sh.x, sh.y, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
      sh.state = "done";
    }
  }

  if (sh.state === "fly" && sh.pending_boom) {
    const [bx, by] = sh.pending_boom;
    const boomDir = sh.d.boom_world ? 0.0 : Math.atan2(sh.vy, sh.vx);
    explodeAt(g, bx, by, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
    sh.state = "done";
  }

  if (sh.state === "fly") {
    for (const pl of g.plates) {
      if (pl.alive && hitPlate(g, sh, pl, [sh.px, sh.py], [sh.x, sh.y], hooks)) break;
    }
    if (sh.state === "fly") {
      for (const p of g.pigs) {
        if (!p.alive) continue;
        if (segSegDist([sh.px, sh.py], [sh.x, sh.y], [p.x, p.y], [p.x, p.y]) < p.r) {
          if (hooks?.onImpact) {
            hooks.onImpact({ kind: "bvvd", x: p.x, y: p.y, shell: sh.d.name, typ: sh.d.typ });
          }
          let nx = sh.px - p.x;
          let ny = sh.py - p.y;
          const nl = Math.hypot(nx, ny) || 1;
          nx /= nl;
          ny /= nl;
          const sp = Math.hypot(sh.vx, sh.vy) || 1;
          const tx = -ny;
          const ty = nx;
          const cosa = Math.abs(sh.vx * tx + sh.vy * ty) / sp;
          const inc = (Math.acos(Math.max(0.0, Math.min(1.0, cosa))) * 180) / Math.PI;
          let ricoA = sh.d.rico !== null && sh.d.rico !== undefined ? sh.d.rico * RICO_K_PIG : null;
          const ricoOk = ricoA !== null && inc + ricoA <= 90.0;
          const instant = (sh.fuz !== null && sh.fuz <= 1.0) || sh.d.typ === "HESH";
          if (ricoOk && !instant) {
            ricochet(sh, nx, ny);
            sh.x = p.x + nx * (p.r + 12);
            sh.y = p.y + ny * (p.r + 12);
            addFloat(g, "跳弹!", p.x, p.y - 30, C_BLUE, hooks);
            sparksLocal(g, p.x, p.y, 5, [210, 225, 255]);
          } else {
            p.alive = false;
            if (hooks.playFx) hooks.playFx("bvvdboom");
            if (instant) {
              sh.state = "done";
              const boomDir = sh.d.boom_world ? 0.0 : Math.atan2(sh.vy, sh.vx);
              if (sh.d.boom_ang !== null && sh.d.boom_pen > 0) {
                explodeAt(g, sh.x, sh.y, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
              }
            } else {
              g.booms.push([p.x, p.y, 24, 0]);
              sh.vx *= 0.75;
              sh.vy *= 0.75;
              const tissue = PIG_TISSUE_MM * (p.r / 18.0);
              sh.worn += tissue;
              if (sh.fuz !== null && sh.fuz > 1.0) sh.fuz -= tissue;
              if (Math.hypot(sh.vx, sh.vy) < 0.6) sh.state = "done";
            }
          }
          break;
        }
      }
    }
    if (sh.state === "fly" && sh.y > ground - 8) {
      const chem = (sh.d.fill || 0) > 0 || sh.d.boom_pen > 0;
      if (sh.d.boom_ang !== null && sh.d.boom_pen > 0) {
        const boomDir = sh.d.boom_world ? 0.0 : Math.atan2(sh.vy, sh.vx);
        explodeAt(g, sh.x, ground - 4, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
        sh.state = "done";
      } else if (!chem) {
        sh.y = ground - 8;
        sh.vy = -sh.vy * 0.45;
        sh.vx *= 0.8;
        sparksLocal(g, sh.x, ground, 4, [120, 80, 40], 2.5);
      } else {
        g.booms.push([sh.x, ground - 6, 24, 0]);
        sh.state = "done";
      }
    }
    if (sh.state === "fly" && (sh.x < 6 || sh.x > W - 6 || sh.y < -60)) {
      if (sh.d.boom_ang !== null && sh.d.boom_pen > 0) {
        const boomDir = sh.d.boom_world ? 0.0 : Math.atan2(sh.vy, sh.vx);
        explodeAt(g, sh.x, sh.y, sh.d, boomDir, Math.max(0, sh.d.jet_n | 0), hooks);
      }
      sh.state = "done";
    }
    if (sh.state === "fly" && (Math.hypot(sh.vx, sh.vy) < 0.6 || sh.x < -80 || sh.x > W + 80)) {
      sh.state = "done";
    }
  }

  for (const p of g.pigs) p.physics(g.plates, g.floats, g.pigs, ground);
  platesFall(g.plates, ground);
  eraFollow(g.plates, g.pigs);

  if (!g.over) {
    if (!g.pigs.some((p) => p.alive)) g.over = "win";
    else if (sh.state === "done") {
      if (Object.values(g.ammo).some((v) => v > 0)) swapShell(g);
      else g.over = "lose";
    }
  }
  return g;
}

/** 视觉层计时（对应上游在 handle_play 绘制段对特效的逐帧推进）。 */
export function stepEffects(g) {
  if (g.jets) {
    for (let i = g.jets.length - 1; i >= 0; i -= 1) {
      g.jets[i][6] += 1;
      if (g.jets[i][6] > JET_T) g.jets.splice(i, 1);
    }
  }
  if (g.frags) {
    for (let i = g.frags.length - 1; i >= 0; i -= 1) {
      g.frags[i][6] += 1;
      if (g.frags[i][6] > FRAG_T) g.frags.splice(i, 1);
    }
  }
  if (g.booms) {
    for (let i = g.booms.length - 1; i >= 0; i -= 1) {
      g.booms[i][3] += 1;
      if (g.booms[i][3] >= BOOM_T) g.booms.splice(i, 1);
    }
  }
  if (g.parts) {
    for (let i = g.parts.length - 1; i >= 0; i -= 1) {
      const pa = g.parts[i];
      pa[4] -= 1;
      if (pa[4] <= 0) { g.parts.splice(i, 1); continue; }
      pa[0] += pa[2];
      pa[1] += pa[3];
      pa[3] += 0.15;
    }
  }
  if (g.floats) {
    for (let i = g.floats.length - 1; i >= 0; i -= 1) {
      g.floats[i][3] -= 1;
      if (g.floats[i][3] <= 0) g.floats.splice(i, 1);
    }
  }
  for (const pl of g.plates) {
    if (!pl.alive && pl.ghost > 0) pl.ghost -= 1;
  }
}

// ================= 编辑器辅助：爆反吸附 =================
export function eraSnap(pos, plates, pigs, arn = "爆反", T = null) {
  const [px, py] = pos;
  let best = null;
  for (const p of plates) {
    if (p.arn === arn) continue;
    const [ex, ey] = plateEndXy(p);
    const [cxp, cyp] = segClosest(px, py, p.cx - ex, p.cy - ey, p.cx + ex, p.cy + ey);
    const d = Math.hypot(px - cxp, py - cyp);
    if (d < 26 && (best === null || d < best[0])) {
      const ang = p.ang || 0;
      const ox = px - p.cx;
      const oy = py - p.cy;
      const ca = Math.cos((ang * Math.PI) / 180);
      const sa = Math.sin((ang * Math.PI) / 180);
      const side = -ox * sa + oy * ca;
      const off = side > 0 ? 1 : -1;
      const hostHw = Math.max(2.0, (p.t || 0) * MM2PX) / 2.0;
      const eraHw = (ERA_BODY_MM * MM2PX) / 2.0;
      const bx = cxp + -sa * off * (hostHw + eraHw);
      const by = cyp + ca * off * (hostHw + eraHw);
      best = [d, {
        cx: Number(bx.toFixed(1)), cy: Number(by.toFixed(1)), ln: ERA_LN,
        t: ERA_BODY_MM, eq: T || ERA_T_DEFAULT, ang, arn,
      }];
    }
  }
  if (best) return best[1];
  for (const q of pigs) {
    const qx = q.x;
    const qy = q.y ?? (GROUND - q.r);
    const d = Math.hypot(px - qx, py - qy);
    if (d > q.r * 0.7 && d < q.r + 24) {
      const angP = Math.atan2(py - qy, px - qx);
      const eraHw = (ERA_BODY_MM * MM2PX) / 2.0; // 2.5px
      const bx = qx + Math.cos(angP) * (q.r + eraHw);
      const by = qy + Math.sin(angP) * (q.r + eraHw);
      const tang = (angP * 180) / Math.PI + 90;
      return {
        cx: Number(bx.toFixed(1)), cy: Number(by.toFixed(1)), ln: ERA_LN,
        t: ERA_BODY_MM, eq: T || ERA_T_DEFAULT, ang: tang, arn,
      };
    }
  }
  return null;
}

/** 编辑器中删除时的拾取命中：优先 BVVD，其次第一块命中的板。 */
export function pickEditorTarget(level, px, py, ground = GROUND) {
  for (const q of level.pigs) {
    const qy = q.y ?? (ground - q.r);
    if (Math.hypot(px - q.x, py - qy) < q.r + 10) return { kind: "pig", item: q, index: level.pigs.indexOf(q) };
  }
  for (const p of level.plates) {
    if (platePointHit(p, px, py)) return { kind: "plate", item: p, index: level.plates.indexOf(p) };
  }
  return null;
}

export {
  GROUND, ANCHOR, W, H, MAX_DRAG, ERA_T_DEFAULT, MAX_LEVELS, JET_T, JET_GROW,
  JET_SEQ_GAP, JET_RAYS, BOOM_T, COLORS,
};
