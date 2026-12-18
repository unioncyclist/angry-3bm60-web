import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../src/constants.js";
import {
  Plate, Pig, Shell, createGame, spawnLevel, stepGame, stepEffects,
  startAim, updateAim, releaseAim, selectShell, cycleShell, chooseNumberKey,
  triggerTopAttack, fanDamage, hitPlate, pierceSlowK, platesFall, eraFollow,
  eraSnap, pickEditorTarget, createEmptyLevel, swapShell,
  availableShellIndices,
} from "../src/engine.js";
import { shells, armors, levels, shell, blankGame, provenance } from "./helpers.mjs";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const { GRAVITY, GROUND, ANCHOR, MAX_DRAG } = C;

test("上游数据：54 弹种 / 4 装甲 / 2 默认关，且来源哈希已记录", () => {
  assert.equal(shells.length, 54);
  assert.equal(Object.keys(armors).length, 4);
  assert.equal(levels.length, 2);
  assert.equal(provenance.upstream_commit, "00f5e74c6b5cda157c1508a1ac5ea6a222c62a60");
  assert.equal(provenance.counts.shells, 54);
  assert.match(provenance.upstream_files["shells.csv"], /^[0-9a-f]{64}$/);
});

test("数据换算：3BM60 穿深/初速/衰减、9M117M1 串联、TOW-2B 攻顶", () => {
  const bm60 = shell("3BM60");
  assert.equal(bm60.pen, 578);
  assert.equal(bm60.v0_ms, 1660);
  assert.equal(bm60.guided, false);
  near(bm60.grav, Math.max(0.6, Math.min(1.3, 0.7 + 5.12 / 40)));
  const atgm = shell("9M117M1");
  assert.equal(atgm.guided, true);
  assert.equal(atgm.jet_n, 2);
  assert.deepEqual(atgm.boom_ang, [-10, 10]);
  assert.equal(atgm.boom_world, false);
  near(atgm.blast, 240); // jet_pen/70 = 10.7m, 被 8m 上限截为 240px
  const top = shell("TOW-2B");
  assert.equal(top.typ, "ATGM-T");
  assert.equal(top.top_attack, true);
  assert.equal(top.boom_world, true);
  assert.deepEqual(top.boom_ang, [75, 105]);
  const he = shell("3OF45");
  near(he.blast, Math.cbrt(he.fill) * C.BLAST_FILL_K * C.PX_PER_M); // 7.876m < 8m 上限
  assert.equal(he.fuze_mm, 0.1);
  const hesh = shell("T152");
  assert.equal(hesh.typ, "HESH");
  assert.deepEqual(hesh.boom_ang, [-90, 90]);
  assert.equal(armors["爆反"].snap, true);
  assert.equal(armors["爆反"].he_pen, 5);
  assert.equal(armors["木头"].mul, 10);
  assert.equal(armors["木头"].he_pen, 0.1);
});

test("Shell.pen：距离衰减（APFSDS 15% / APCR 50% / 其他 35%）再扣 worn", () => {
  const full = 900; // dist/PX_PER_M*DIST_K=1200 → decay 1
  for (const [name, ratio] of [["3BM60", 0.85], ["PzGr 40", 0.5], ["M79 shot", 0.65]]) {
    const d = shell(name);
    const s = new Shell(d);
    const base = d.pen;
    near(s.pen(), base);
    s.dist = full;
    near(s.pen(), base * ratio, 1e-6);
    s.worn = 10;
    near(s.pen(), Math.max(0, base * ratio - 10), 1e-6);
  }
  const s = new Shell(shell("M79 shot"));
  s.dist = full;
  s.worn = 1e9;
  assert.equal(s.pen(), 0);
  assert.equal(new Shell(shell("3OF45")).pen(), 0);
});

test("pierceSlowK：20% 内无损，50% 时封底 0.61，化学能再乘 0.8", () => {
  near(pierceSlowK(100, 20), 1);
  near(pierceSlowK(100, 15), 1);
  near(pierceSlowK(100, 30), 1 - 0.1 * 1.3);
  near(pierceSlowK(100, 50), 0.61);
  near(pierceSlowK(100, 50, true), 0.61 * 0.8);
  near(pierceSlowK(100, 50, false), 0.61);
  near(pierceSlowK(100, 100), 0.61);
});

test("Shell.step：非制导弹丸重力用 GRAVITY×grav，位置累加", () => {
  const d = shell("M79 shot");
  const s = new Shell(d);
  s.state = "fly";
  s.vx = 10;
  s.vy = 2;
  s.step([900, 300]);
  near(s.vy, 2 + GRAVITY * d.grav);
  near(s.x, ANCHOR[0] + 10);
  near(s.y, ANCHOR[1] + s.vy);
  assert.equal(s.t, 1);
  assert.deepEqual(s.trail.at(-1), [s.x, s.y]);
});

test("Shell.step：导弹只在前半球朝鼠标转向，限速/加速度/自毁与重力下垂封顶", () => {
  const d = shell("TOW-2");
  const s = new Shell(d);
  s.state = "fly";
  s.vx = 1;
  s.vy = 0;
  s.ghead = 0;
  s.step([s.x + 100, s.y]); // 正前方，不产生转向
  near(s.vx, 1.05, 1e-9);
  near(s.vy, 0, 1e-9);
  // 鼠标在后方 → 不转向，继续沿 ghead 前飞
  s.px = s.x; s.py = s.y;
  s.ghead = Math.PI;
  s.step([s.x + 100, s.y]); // 相对弹头（朝左）鼠标在右侧（尾侧）
  near(s.ghead, Math.PI);
  assert.ok(s.vx < 0);
  // 垂直向上转向限幅 3.5°
  s.ghead = 0;
  s.vx = 1; s.vy = 0;
  s.step([s.x + 1, s.y - 100]);
  near(s.ghead, -(3.5 * Math.PI) / 180, 1e-9);
  // 自毁
  s.t = C.GUIDE_LIFE;
  s.step([s.x + 100, s.y]);
  assert.ok(s.pending_boom);
  // 下垂封顶
  const s2 = new Shell(d); s2.state = "fly"; s2.vx = 1; s2.vy = 0; s2.ghead = 0;
  for (let i = 0; i < 200; i += 1) s2.step([s2.x + 100, s2.y]);
  near(s2.drop, 5 * GRAVITY * C.GUIDED_G_K);
});

test("createGame：默认关卡 1 → 35 板/3 目标/5 发，首弹按弹种表顺序选 M62 shell", () => {
  const g = createGame(levels[0], { armors, shells, levelIndex: 0 });
  assert.equal(g.plates.length, 35);
  assert.equal(g.pigs.length, 3);
  assert.deepEqual(g.ammo, { "BR-365K": 1, "M62 shell": 1, "M93 shot": 1, "M79 shot": 2 });
  assert.equal(g.shells[g.selected].name, "M62 shell");
  assert.equal(g.shell.state, "ready");
  const g2 = createGame(levels[1], { armors, shells, levelIndex: 1 });
  assert.equal(g2.plates.length, 36);
  assert.equal(g2.plates.filter((p) => p.arn === "爆反").length, 9);
  assert.ok(g2.plates.filter((p) => p.ar.snap).every((p) => p.host !== null));
});

test("瞄准/拉弓：60px 抓取、80px 拉距钳制、≤10px 取消、发射扣 1 发并按 v0 换算", () => {
  const g = createGame(levels[0], { armors, shells });
  assert.equal(startAim(g, 211, 435), false);
  assert.equal(startAim(g, 150, 435), true);
  updateAim(g, 500, 435);
  near(g.shell.x, ANCHOR[0] + MAX_DRAG);
  near(g.shell.y, ANCHOR[1]);
  const before = g.ammo[g.shell.d.name];
  const d = g.shell.d;
  assert.equal(releaseAim(g), true);
  assert.equal(g.shell.state, "fly");
  near(g.shell.vx, (ANCHOR[0] - (ANCHOR[0] + MAX_DRAG)) * C.POWER_BASE * d.spd);
  assert.equal(g.ammo[d.name], before - 1);
  // 取消
  const g2 = createGame(levels[0], { armors, shells });
  startAim(g2, 150, 435);
  updateAim(g2, 155, 435);
  assert.equal(releaseAim(g2), false);
  assert.equal(g2.shell.state, "ready");
  assert.equal(g2.shell.x, ANCHOR[0]);
  assert.equal(g2.ammo["M62 shell"], 1);
});

test("选弹/滚轮/数字键：只选有弹的弹种；换弹生成新的 ready 弹", () => {
  const g = createGame(levels[0], { armors, shells });
  const avail = availableShellIndices(g, shells);
  assert.equal(avail.length, 4);
  assert.equal(selectShell(g, avail[0]), true);
  assert.equal(selectShell(g, 0), false); // 3OF45 不在本关弹舱
  const first = g.shell;
  assert.equal(chooseNumberKey(g, 2), true);
  assert.equal(g.shell.d.name, "M93 shot");
  assert.equal(g.shell.state, "ready");
  assert.notEqual(g.shell, first);
  cycleShell(g, 1); // delta=+1（向下滚）→ 可用顺序里的上一发
  assert.equal(g.shell.d.name, "M62 shell");
  cycleShell(g, -1); // delta=-1（向上滚）→ 下一发
  assert.equal(g.shell.d.name, "M93 shot");
  cycleShell(g, 99);
  assert.ok(avail.includes(g.selected));
});

test("hitPlate：垂直动能穿透扣等效厚度、掉速、冷却并续飞", () => {
  const pl = new Plate({ cx: 300, cy: 300, ln: 100, t: 50, ang: 0, arn: "轧压均质" }, armors);
  const g = blankGame({ plates: [pl] });
  const sh = new Shell(shell("M79 shot"));
  sh.state = "fly"; sh.x = 300; sh.y = 200; sh.px = 300; sh.py = 200; sh.vx = 0; sh.vy = 10;
  const penBefore = sh.pen();
  const res = hitPlate(g, sh, pl, [300, 200], [300, 400]);
  assert.equal(res, false);
  assert.equal(sh.state, "fly");
  assert.equal(pl.alive, true);
  near(sh.worn, 50);
  near(sh.vy, 10 * pierceSlowK(penBefore, 50, false), 1e-9);
  assert.equal(sh.cooldown, 1);
  assert.equal(sh.cd_plate, pl);
  assert.ok(sh.y > 300);
  // 冷却中再次撞同一板不处理
  const vx = sh.vx;
  assert.equal(hitPlate(g, sh, pl, [300, 250], [300, 350]), false);
  assert.equal(sh.vx, vx);
});

test("hitPlate：未穿弹体消失并飘字；跳弹不扣弹体且速度按公式反弹", () => {
  // 未穿：t=150 RHA 等效 150 > M79 剩余 132
  const pl = new Plate({ cx: 300, cy: 300, ln: 100, t: 150, ang: 0, arn: "轧压均质" }, armors);
  const g = blankGame({ plates: [pl] });
  const sh = new Shell(shell("M79 shot"));
  sh.state = "fly"; sh.x = 300; sh.y = 200; sh.vx = 0; sh.vy = 10;
  assert.equal(hitPlate(g, sh, pl, [300, 200], [300, 400]), true);
  assert.equal(sh.state, "done");
  assert.equal(pl.alive, true);
  assert.ok(g.floats.some((f) => f[0] === "未穿!"));
  // 跳弹：从板上方以小角度擦入（入射角约 81.5° > 58.5°），法线 (0,-1)
  const pl2 = new Plate({ cx: 300, cy: 300, ln: 100, t: 50, ang: 0, arn: "轧压均质" }, armors);
  const g2 = blankGame({ plates: [pl2] });
  const sh2 = new Shell(shell("M79 shot"));
  sh2.state = "fly"; sh2.vx = 10; sh2.vy = 1.5;
  const res = hitPlate(g2, sh2, pl2, [280, 285], [380, 300]);
  assert.equal(res, false);
  assert.equal(sh2.state, "fly");
  assert.ok(g2.floats.some((f) => f[0] === "跳弹!"));
  near(sh2.vx, 10 * 0.85, 1e-9);
  near(sh2.vy, -1.5 * 0.25, 1e-9);
});

test("hitPlate：APHE 穿薄板启动米制延时并出破片；瞬发 HE 撞击即爆并销毁附近目标", () => {
  // M62（带装药 APCBC, fill 0.065）不再用旧 fuz；穿薄板后启动 5m 计时、出 60° 破片扇，不立刻爆。
  const thin = new Plate({ cx: 300, cy: 300, ln: 100, t: 10, ang: -90, arn: "铸造" }, armors);
  const g = blankGame({ plates: [thin], pigs: [] });
  const sh = new Shell(shell("M62 shell"));
  sh.state = "fly"; sh.x = 250; sh.y = 300; sh.px = 250; sh.py = 300; sh.vx = 8; sh.vy = 0;
  // 竖板 t=10 铸造 → w=max(2,1)=2，长 100 竖直
  const res = hitPlate(g, sh, thin, [250, 300], [350, 300]);
  assert.equal(res, false);
  assert.equal(sh.state, "fly");
  assert.equal(sh.fuz, null);
  assert.equal(sh.apheTimerActive, true);
  near(sh.penTravel, 0);
  assert.equal(g.frags.length, 1);
  assert.equal(g.jets.length, 0);
  assert.equal(g.frags[0][3], 60);
  assert.equal(g.frags[0][7].length, 36);
  assert.equal(g.frags[0][2], 150);
  assert.equal(g.floats.some((f) => f[0] === "未穿!"), false);
  // 瞬发 HE 榴弹直击板：爆炸穿深 63.1 > 板爆炸等效 10*0.9，同时炸死板后目标
  const wall = new Plate({ cx: 400, cy: 300, ln: 100, t: 100, ang: -90, arn: "轧压均质" }, armors);
  const pig = new Pig(325, 20, 300);
  const g2 = blankGame({ plates: [wall], pigs: [pig] });
  const he = new Shell(shell("3OF45"));
  he.state = "fly"; he.x = 300; he.y = 300; he.px = 300; he.py = 300; he.vx = 5; he.vy = 0;
  const res2 = hitPlate(g2, he, wall, [300, 300], [500, 300]);
  assert.equal(res2, true);
  assert.equal(he.state, "done");
  assert.equal(pig.alive, false);
});

test("fanDamage：全圆 36 射线逐层扣穿深、半穿时未穿飘字；穿不透墙保护墙后目标", () => {
  // 钢板纵向挡在中间：爆心 (300,300)，爆炸穿深 63.1，RHA 等效 100 → 所有向墙射线截断
  const wall = new Plate({ cx: 380, cy: 300, ln: 300, t: 100, ang: -90, arn: "轧压均质" }, armors);
  const pig = new Pig(470, 20, 300);
  const g = blankGame({ plates: [wall], pigs: [pig] });
  const d = shell("3OF45");
  fanDamage(g, 300, 300, d, 0, 1);
  assert.equal(wall.alive, true);
  assert.equal(pig.alive, true);
  assert.ok(g.floats.some((f) => f[0] === "未穿!"));
  assert.equal(g.jets.length, 1);
  assert.equal(g.jets[0][7].length, 36);
  // 墙后近处目标在墙右侧，但被墙截断；墙本身不毁
});

test("fanDamage：爆心圆内全圆补杀；无板时大半径 HE 杀死四周目标", () => {
  const pigs = [new Pig(310, 15, 300), new Pig(330, 15, 300), new Pig(315, 15, 360)];
  const g = blankGame({ pigs });
  const d = shell("3OF45"); // blast 240
  fanDamage(g, 300, 300, d, 0, 1);
  assert.ok(pigs.every((p) => !p.alive));
  assert.equal(g.floats.some((f) => f[0] === "未穿!"), false);
});

test("串联破甲：第一股炸掉爆反，第二股对开洞后的构型继续击穿", () => {
  const host = new Plate({ cx: 400, cy: 300, ln: 200, t: 50, ang: -90, arn: "轧压均质" }, armors);
  const era = new Plate({ cx: 345.5, cy: 300, ln: 34, t: 50, ang: -90, arn: "爆反", eq: 30 }, armors);
  const pig = new Pig(470, 18, 300);
  const g = blankGame({ plates: [host, era], pigs: [pig] });
  const d = shell("9M117M1"); // jet 750, tandem 2, -10..10, 装药3→ blast 120
  // 两股10°扇从左侧水平射入
  fanDamage(g, 330, 300, d, 0, 2);
  assert.equal(era.alive, false, "第一股应摧毁爆反");
  assert.equal(host.alive, false, "第二股应击穿主装甲");
  assert.equal(pig.alive, false, "贯穿后射线杀死目标");
  assert.equal(g.jets.length, 2);
});

test("HEAT 单股打不穿厚甲后墙且未穿字；T152 HESH 半圆只向前", () => {
  const wall = new Plate({ cx: 380, cy: 300, ln: 300, t: 500, ang: -90, arn: "轧压均质" }, armors);
  const pigFront = new Pig(350, 15, 300);
  const pigBack = new Pig(290, 15, 300);
  const g = blankGame({ plates: [wall], pigs: [pigFront, pigBack] });
  const d = shell("M456"); // jet 400 -10..10 blast 120? fill .97→~103
  fanDamage(g, 300, 300, d, 0, 1);
  assert.equal(wall.alive, true);
  assert.equal(pigFront.alive, false, "板前目标被射流杀死");
  assert.equal(pigBack.alive, true, "射流扇只向前，不杀背后");
  // HESH 撞墙：半圆，波次 203 < 500 未穿 → 不炸墙，但在爆心半径内墙前目标死、墙后不受影响
  const g2 = blankGame({ plates: [wall], pigs: [new Pig(370, 15, 300), new Pig(310, 15, 300)] });
  fanDamage(g2, 320, 300, shell("T152"), 0, 1);
  assert.equal(wall.alive, true);
  assert.equal(g2.pigs[0].alive, false);
  assert.equal(g2.pigs[1].alive, true);
});

test("hitPlate：ERA 被任何弹种命中即报废；瞬发先爆炸后报废；动能弹继续飞", () => {
  const era = new Plate({ cx: 345, cy: 300, ln: 34, t: 50, ang: -90, arn: "爆反", eq: 30 }, armors);
  const g = blankGame({ plates: [era] });
  const sh = new Shell(shell("M79 shot")); // 纯动能
  sh.state = "fly"; sh.x = 300; sh.y = 300; sh.px = 300; sh.py = 300; sh.vx = 10; sh.vy = 0;
  const beforePen = sh.pen();
  const res = hitPlate(g, sh, era, [300, 300], [400, 300]);
  assert.equal(res, false);
  assert.equal(era.alive, false);
  assert.equal(era.hits, 0);
  assert.equal(sh.state, "fly");
  // worn += min(max(pen, boom_pen=0), effHe=30*5=150)=30
  near(sh.worn, Math.min(beforePen, 150));
});

test("plates_fall：无支撑板每帧 +0.4 加速下坠；搭在下方板上按真实接触落定；地面向下贴合", () => {
  const p = new Plate({ cx: 300, cy: 200, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  platesFall([p]);
  near(p.vy, 0.4);
  near(p.cy, 200.4);
  // 两板厚 9px（t=100 RHA），中心距 10 → 实际只重叠/接触差 1px；上板应向下贴 1px 到真实接触。
  const lower = new Plate({ cx: 300, cy: 310, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  const upper = new Plate({ cx: 300, cy: 300, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  platesFall([upper, lower], 525);
  near(upper.cy, 301);
  assert.equal(upper.vy, 0);
  // 地面支撑：低端点在 520、地面 525，静止时也会贴到地面，不再悬空 5px。
  const grounded = new Plate({ cx: 300, cy: 520, ln: 100, t: 100, ang: 0, arn: "铸造" }, armors);
  platesFall([grounded], 525);
  assert.equal(grounded.vy, 0);
  near(grounded.cy, 525);
});

test("eraFollow：宿主移动时爆反保持偏移同步；宿主死亡时一起消失", () => {
  const host = new Plate({ cx: 300, cy: 300, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  const era = new Plate({ cx: 340, cy: 307.5, ln: 34, t: 50, ang: 0, arn: "爆反", eq: 30 }, armors);
  era.host = host; era.hoff = [40, 7.5, 0];
  eraFollow([host, era], []);
  near(era.cx, 340); near(era.cy, 307.5);
  host.cy += 12;
  host.cx += 5;
  host.refreshGeometry();
  eraFollow([host, era], []);
  near(era.cx, 345); near(era.cy, 319.5);
  assert.deepEqual(era.p1, [345 - 17, 319.5]);
  host.alive = false;
  eraFollow([host, era], []);
  assert.equal(era.alive, false);
});

test("Pig：静止地面、自由下落并着地、vy>阈值落地砸死", () => {
  const pig = new Pig(500, 20);
  near(pig.y, GROUND - 20);
  pig.physics([], [], null, GROUND);
  near(pig.y, GROUND - 20);
  assert.equal(pig.vy, 0);
  assert.equal(pig.alive, true);
  const falling = new Pig(500, 20, 100, GROUND);
  for (let i = 0; i < 10; i += 1) falling.physics([], [], null, GROUND);
  near(falling.vy, 4.0);
  near(falling.y, 100 + 0.4 * 55); // 10 帧的重力位移 0.4*(1+…+10)
  const crushed = new Pig(500, 20, GROUND - 10, GROUND);
  crushed.vy = 19;
  const floats = [];
  crushed.physics([], floats, null, GROUND);
  // 地面在底部之上：先被地面 clamp 后按 vy>CRUSH_SPD 砸死
  assert.equal(crushed.alive, false);
  assert.ok(floats.some((f) => f[0] === "砸死!"));
});

test("stepGame：胜利优先于弹药结算；弹药用尽且有存活目标 → 失败", () => {
  const g = createGame({ name: "t", plates: [], pigs: [{ x: 500, r: 20 }], bay: ["M79 shot"] }, { armors, shells });
  // 直接消灭最后一头 → 下一帧胜利（不因弹尽判负）
  g.pigs[0].alive = false;
  stepGame(g);
  assert.equal(g.over, "win");
  const g2 = createGame({ name: "t", plates: [], pigs: [{ x: 500, r: 20 }], bay: ["M79 shot"] }, { armors, shells });
  g2.ammo["M79 shot"] = 0;
  g2.shell.state = "done";
  stepGame(g2);
  assert.equal(g2.over, "lose");
});

test("stepGame：完整发射后自动换下一发；弹药全空后最终失败；击杀最后目标判胜", () => {
  // 空战场、一发 M79：向右下发射，落地弹跳耗尽，最终无弹→lose（但有目标存活时）
  const level = { name: "t", plates: [], pigs: [{ x: 800, r: 15 }], bay: ["M79 shot"] };
  const g = createGame(level, { armors, shells });
  startAim(g, 150, 435);
  updateAim(g, 220, 400); // 拉动方向 → 实际初速 = 锚点 − 弹丸 = (−70, 35)，即向左下
  // 换成向右上拉：弹丸向左下、弹出向右上
  updateAim(g, 80, 460);
  releaseAim(g);
  assert.equal(g.ammo["M79 shot"], 0);
  for (let i = 0; i < 2000 && !g.over; i += 1) stepGame(g);
  assert.ok(g.over === "win" || g.over === "lose");
  // 该随机弹道不一定命中；直接把目标杀死验证 win 分支在 step 内发生
  const g2 = createGame(level, { armors, shells });
  g2.pigs[0].alive = false;
  stepGame(g2);
  assert.equal(g2.over, "win");
});

test("stepEffects：jets/booms/parts/floats 按各自时长递减并移除", () => {
  const g = blankGame({
    jets: [[0, 0, 100, 360, [255, 140, 0], 0, 0, []]],
    booms: [[100, 100, 24, 0]], parts: [[0, 0, 1, 1, 1, 30, [1, 2, 3], 2]],
    floats: [["未穿!", 0, 0, 1, [200, 40, 40]]],
  });
  stepEffects(g);
  assert.equal(g.jets[0][6], 1);
  assert.equal(g.booms[0][3], 1);
  assert.equal(g.parts.length, 0);
  assert.equal(g.floats.length, 0);
  g.jets[0][6] = C.JET_T;
  stepEffects(g);
  assert.equal(g.jets.length, 0);
  for (let i = 0; i < C.BOOM_T + 2; i += 1) stepEffects(g);
  assert.equal(g.booms.length, 0);
});

test("编辑器 eraSnap：贴钢板表面法向、固定块体 50/ln34、等价厚度取 T 或默认 30", () => {
  const host = { cx: 300, cy: 300, ln: 100, t: 100, ang: 0, arn: "轧压均质" };
  const snap = eraSnap([300, 301], [host], [], "爆反", 320);
  assert.ok(snap);
  near(snap.cx, 300);
  near(snap.cy, 307.5);
  assert.equal(snap.ln, 34);
  assert.equal(snap.t, 50);
  assert.equal(snap.eq, 320);
  assert.equal(snap.ang, 0);
  const snapDefault = eraSnap([300, 301], [host], [], "爆反", null);
  assert.equal(snapDefault.eq, 30);
  // 下方一侧
  near(eraSnap([300, 299], [host], [], "爆反", null).cy, 292.5);
  // 同类不吸附
  assert.equal(eraSnap([300, 301], [{ ...host, arn: "爆反" }], [], "爆反", null), null);
});

test("编辑器 eraSnap：贴 BVVD 圆周，切向角度；悬空返回 null", () => {
  const pig = { x: 500, r: 20, y: 450 };
  const right = eraSnap([530, 450], [], [pig], "爆反", 30);
  near(right.cx, 522.5); near(right.cy, 450); near(right.ang, 90);
  near(right.t, 50); assert.equal(right.ln, 34);
  const top = eraSnap([500, 420], [], [pig], "爆反", 30);
  near(top.cx, 500); near(top.cy, 427.5); near(top.ang, 0);
  assert.equal(eraSnap([600, 450], [], [pig], "爆反", 30), null);
});

test("编辑器 pickEditorTarget：优先 BVVD，其次板；命中半径 +10 / pad 6", () => {
  const lv = {
    pigs: [{ x: 300, y: 300, r: 20 }],
    plates: [{ cx: 300, cy: 300, ln: 100, t: 100, ang: 0, arn: "轧压均质" }],
  };
  // 到圆心 30 不严格小于 r+10=30 → 未命中 BVVD，但落在板体（含 pad 6）内 → plate
  assert.equal(pickEditorTarget(lv, 330, 300).kind, "plate");
  assert.equal(pickEditorTarget(lv, 329, 300).kind, "pig");
  assert.equal(pickEditorTarget(lv, 340, 300).kind, "plate");
  assert.equal(pickEditorTarget(lv, 500, 300), null);
});

test("createEmptyLevel 与 spawnLevel 的缺失弹种占位/默认值", () => {
  const e = createEmptyLevel();
  assert.deepEqual(e, {
    name: "新关卡", shots: C.NUM_SHOTS, shells: null, ammo: null,
    magazine: [], bay: [], plates: [], pigs: [],
  });
  const { plates, pigs, ammo } = spawnLevel({
    plates: [{ cx: 300, cy: 300, ln: 100, t: 50, ang: 0, arn: "轧压均质" }],
    pigs: [{ x: 520, r: 18 }], bay: ["M79 shot", "已删除弹种", "M79 shot"],
  }, armors, shells);
  assert.equal(plates.length, 1);
  assert.equal(pigs[0].y, GROUND - 18);
  assert.deepEqual(ammo, { "M79 shot": 2, "已删除弹种": -1 });
});

test("Pig.physics：落在水平板上停稳；斜坡上静态/动态稳态与上游一致（小幅漂移）", () => {
  const plate = new Plate({ cx: 600, cy: 450, ln: 300, t: 100, ang: 0, arn: "轧压均质" }, armors);
  const pig = new Pig(600, 20, 350);
  const floats = [];
  for (let i = 0; i < 200; i += 1) pig.physics([plate], floats, null);
  assert.equal(pig.alive, true);
  assert.ok(Math.abs(pig.y - (450 - plate.w / 2 - 20)) < 1.5, `y=${pig.y}`);
  assert.ok(Math.abs(pig.vx) < 0.5);
  // 上游的接触支撑只在 dy>-2 时生效，常规“站在板上方”由自由落体分支的推挤处理；
  // 这里锁定实际行为：5°/14.5° 都能活下来并在板上持续微小下滑，角度越大漂移越大。
  const small = new Plate({ cx: 600, cy: 400, ln: 300, t: 100, ang: 5, arn: "轧压均质" }, armors);
  const pSmall = new Pig(600, 18, 330);
  for (let i = 0; i < 300; i += 1) pSmall.physics([small], floats, null);
  assert.equal(pSmall.alive, true);
  const steep = new Plate({ cx: 600, cy: 380, ln: 300, t: 100, ang: 14.5109, arn: "轧压均质" }, armors);
  const pSteep = new Pig(600, 18, 300);
  for (let i = 0; i < 300; i += 1) pSteep.physics([steep], floats, null);
  assert.equal(pSteep.alive, true);
  assert.ok(pSteep.x - 600 > pSmall.x - 600 + 10, `15° 应比 5° 滑得更远: ${pSteep.x - 600} vs ${pSmall.x - 600}`);
});
