// 网页版“写实毁伤”规则回归（与上游 1:1 对照有意分离）。
// 覆盖：60° 动能穿甲破片（APCR 保持 45°）、APHE 5m 延时、爆炸半径翻倍、非攻顶导弹入射方向。
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../src/constants.js";
import {
  Plate, Pig, Shell, hitPlate, stepGame, stepEffects, fanDamage, fragmentFanDamage,
  fragmentPenForPlate, fragRangePx, fragAngleDegFor, isApheShell, isKineticShell,
} from "../src/engine.js";
import { rayRectExit } from "../src/geometry.js";
import { shells, armors, shell, blankGame } from "./helpers.mjs";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test("数据辅助：动能/APHE 分类、破片穿深=min(effKe×0.2,30)、射程 5m=150px", () => {
  assert.equal(isKineticShell(shell("3BM60")), true);
  assert.equal(isKineticShell(shell("M51B1 shot")), true); // 无装药 APCBC 仍是动能弹
  assert.equal(isKineticShell(shell("3OF45")), false);
  assert.equal(isApheShell(shell("BR-471")), true);
  assert.equal(isApheShell(shell("M51B1 shot")), false); // 无装药，不延时爆炸
  assert.equal(isApheShell(shell("TOW-2B")), false);
  const thin = new Plate({ cx: 0, cy: 0, ln: 10, t: 60, ang: 0, arn: "轧压均质" }, armors);
  const thick = new Plate({ cx: 0, cy: 0, ln: 10, t: 300, ang: 0, arn: "轧压均质" }, armors);
  near(fragmentPenForPlate(thin), 12);
  near(fragmentPenForPlate(thick), 30); // 60mm→12mm；300mm→封顶 30mm
  near(fragRangePx(shell("3BM60")), 150);
  assert.equal(fragAngleDegFor(shell("M79 shot")), 60);
  assert.equal(fragAngleDegFor(shell("M93 shot")), 45, "APCR 不参与 60° 扩角");
  near(fragAngleDegFor(shell("M62 shell")), 60);
  assert.ok(shells.filter(isKineticShell).every((d) => d.frag_range_m === 5));
});

test("rayRectExit：水平/旋转板取实际背面穿出点，而不是 expanded 命中点", () => {
  // 竖直板（ang=-90）中心 x=300、厚 w=6 → 实际背面 x=303
  const v = rayRectExit(289, 300, 1, 0, 300, 300, 100, -90, 6);
  assert.ok(v);
  near(v[0], 303);
  near(v[1], 300);
  // 水平板中心 y=300、厚 20：从上方 (300,200) 沿 +y 穿出 y=310
  const h = rayRectExit(300, 200, 0, 1, 300, 300, 100, 0, 20);
  assert.ok(h);
  near(h[0], 300);
  near(h[1], 310);
  // 平行于板面、永远不进板 → null
  assert.equal(rayRectExit(200, 300, 0, 1, 300, 300, 100, 0, 20), null);
});

test("动能击穿：AP 产生独立 60°/36 射线破片，起点=背面真实穿出点", () => {
  const plate = new Plate({ cx: 300, cy: 300, ln: 200, t: 60, ang: -90, arn: "轧压均质" }, armors);
  const sh = new Shell(shell("M79 shot")); // AP, pen 132, 无装药
  sh.state = "fly"; sh.x = 250; sh.y = 300; sh.px = 250; sh.py = 300; sh.vx = 10; sh.vy = 0;
  const g = blankGame({ plates: [plate] });
  const res = hitPlate(g, sh, plate, [250, 300], [350, 300]);
  assert.equal(res, false);
  assert.equal(sh.state, "fly");
  assert.equal(plate.alive, true, "击穿不删除装甲板（无打孔机制）");
  assert.equal(sh.apheTimerActive, false, "M79 无装药，不启动 APHE 延时");
  assert.equal(g.jets.length, 0, "动能破片不写入 HE/HEAT 的 jets");
  assert.equal(g.frags.length, 1);
  const ft = g.frags[0];
  // RHA mul 0.9 只影响板厚几何 w=60×0.9×0.1=5.4px；背面 x=300+2.7=302.7
  near(ft[0], 302.7);
  near(ft[1], 300);
  near(ft[2], 150); // 5m
  near(ft[3], 60);
  near(ft[5], -Math.PI / 6); // 中轴 0° 的 60° 扇 = -30°..30°
  assert.equal(ft[6], 0);
  assert.equal(ft[7].length, 36);
  assert.ok(ft[7].every((r) => Math.abs(r - 150) < 1e-6));
  // 冷却导致同板第二次调用不算击穿
  const n = g.frags.length;
  assert.equal(hitPlate(g, sh, plate, [250, 300], [350, 300]), false);
  assert.equal(g.frags.length, n);
});

test("APCR 破片不加强：仍为 45°/36 射线/5m，穿深仍按同一小 AP 公式", () => {
  const plate = new Plate({ cx: 300, cy: 300, ln: 200, t: 60, ang: -90, arn: "轧压均质" }, armors);
  const sh = new Shell(shell("M93 shot")); // APCR, pen 186, 无装药
  sh.state = "fly"; sh.x = 250; sh.y = 300; sh.px = 250; sh.py = 300; sh.vx = 10; sh.vy = 0;
  const g = blankGame({ plates: [plate] });
  assert.equal(hitPlate(g, sh, plate, [250, 300], [350, 300]), false);
  assert.equal(g.frags.length, 1);
  const ft = g.frags[0];
  near(ft[3], 45, 1e-9);
  near(ft[5], -Math.PI / 8, 1e-9); // -22.5°
  near(ft[2], 150);
  assert.equal(ft[7].length, 36);
  // 穿深仍 = effKe 60×0.2=12mm：一根 0° 射线打到 6mm 等效木头可毁
  const wood = new Plate({ cx: 390, cy: 300, ln: 240, t: 60, ang: -90, arn: "木头" }, armors);
  const g2 = blankGame({ plates: [wood] });
  fragmentFanDamage(g2, 303, 300, 0, fragmentPenForPlate(plate), 150, fragAngleDegFor(shell("M93 shot")));
  assert.equal(wood.alive, false);
});

test("破片判定：12mm 破片可毁木头(6mm 等效)→剩 6mm；严格 > 使第二块 6mm 木头挡下", () => {
  const first = new Plate({ cx: 180, cy: 300, ln: 240, t: 60, ang: -90, arn: "木头" }, armors);
  const second = new Plate({ cx: 220, cy: 300, ln: 240, t: 60, ang: -90, arn: "木头" }, armors);
  const pigMid = new Pig(200, 12, 300);
  const pigBehindSecond = new Pig(235, 12, 300);
  const g = blankGame({ plates: [first, second], pigs: [pigMid, pigBehindSecond] });
  fragmentFanDamage(g, 100, 300, 0, 12, 150);
  assert.equal(first.alive, false, "12 > 6 → 第一块木头整块毁");
  assert.equal(second.alive, true, "减为 6 后 6 > 6 不成立 → 第二块挡住");
  assert.equal(pigMid.alive, false, "第一块木头后的 BVVD 被破片射线杀死");
  assert.equal(pigBehindSecond.alive, true, "第二块存活木头挡住后面的 BVVD");
  assert.equal(g.frags.length, 1);
  assert.equal(g.jets.length, 0);
  // 所有射线都在第二块木头处被截断：沿射线距离 120..120/cos(30°)
  const maxRay = 120 / Math.cos((C.FRAG_ANGLE_DEG * Math.PI) / 360);
  assert.ok(g.frags[0][7].every((r) => r >= 120 - 1e-6 && r <= maxRay + 1e-6));
});

test("破片判定：RHA 用 effHe 严格阈值；efKe 60mm→12mm，300mm 封顶 30mm", () => {
  // 20mm 破片 vs RHA 20mm：20 > 20 为假，挡下
  const eq = new Plate({ cx: 200, cy: 300, ln: 240, t: 20, ang: -90, arn: "轧压均质" }, armors);
  const g = blankGame({ plates: [eq] });
  fragmentFanDamage(g, 100, 300, 0, 20, 150);
  assert.equal(eq.alive, true);
  const maxRay = 100 / Math.cos((C.FRAG_ANGLE_DEG * Math.PI) / 360);
  assert.ok(g.frags[0][7].every((r) => r >= 100 - 1e-6 && r <= maxRay + 1e-6));
  // 20mm 破片 vs RHA 19mm：毁板，剩余 1mm
  const thin = new Plate({ cx: 200, cy: 300, ln: 240, t: 19, ang: -90, arn: "轧压均质" }, armors);
  const g2 = blankGame({ plates: [thin] });
  fragmentFanDamage(g2, 100, 300, 0, 20, 150);
  assert.equal(thin.alive, false);
  assert.ok(g2.frags[0][7].every((r) => Math.abs(r - 150) < 1e-6));
});

test("破片与 APHE 双触发：M62 穿 60mm 钢板时即出 60° 破片并开始 5m 计时", () => {
  const plate = new Plate({ cx: 300, cy: 300, ln: 200, t: 60, ang: -90, arn: "轧压均质" }, armors);
  const wood = new Plate({ cx: 380, cy: 300, ln: 240, t: 60, ang: -90, arn: "木头" }, armors);
  const g = blankGame({ plates: [plate, wood], pigs: [] });
  const sh = new Shell(shell("M62 shell")); // fill .065 → 12mm 破片、5m 延时
  sh.state = "fly"; sh.x = 250; sh.y = 300; sh.px = 250; sh.py = 300; sh.vx = 8; sh.vy = 0;
  assert.equal(hitPlate(g, sh, plate, [250, 300], [350, 300]), false);
  assert.equal(sh.state, "fly");
  assert.equal(sh.apheTimerActive, true);
  near(sh.penTravel, 0);
  assert.equal(sh.fuz, null);
  assert.equal(g.frags.length, 1);
  assert.equal(g.frags[0][3], 60);
  assert.equal(g.jets.length, 0, "穿甲瞬间只有破片扇，不立刻触发 360° 爆炸");
  assert.equal(wood.alive, false, "60mm 钢板的 12mm 破片毁掉 6mm 爆炸等效的木头");
});

test("APHE 计时：首次穿板累计实际飞行路径，5m=150px 走满即在精确点 360° 起爆；后续穿板不重置", () => {
  const plate = new Plate({ cx: 300, cy: 300, ln: 200, t: 60, ang: -90, arn: "轧压均质" }, armors);
  const farPig = new Pig(850, 18, 300);
  const d = shell("BR-471"); // fill .16 → 新 boom_pen 5.5；5m 延时
  d.grav = 0; // 本测只隔离验证路径累计，去掉重力让 15 步各走 10px 整
  const sh = new Shell(d);
  sh.state = "fly"; sh.x = 250; sh.y = 300; sh.px = 250; sh.py = 300; sh.vx = 10; sh.vy = 0;
  const g = blankGame({ plates: [plate], pigs: [farPig], shell: sh });
  assert.equal(hitPlate(g, sh, plate, [250, 300], [350, 300]), false);
  assert.equal(sh.apheTimerActive, true);
  near(sh.penTravel, 0);
  g.plates = []; // 隔离掉落/后续碰撞，只验证计时和爆炸点
  sh.x = 304; sh.y = 300; sh.px = 304; sh.py = 300;
  sh.vx = 10; sh.vy = 0;
  for (let i = 0; i < 14; i += 1) {
    stepGame(g, [900, 300]);
    assert.equal(sh.state, "fly");
    near(sh.penTravel, (i + 1) * 10, 1e-9);
    assert.equal(g.jets.length, 0);
  }
  stepGame(g, [900, 300]);
  assert.equal(sh.state, "done");
  near(sh.x, 454, 1e-9);
  near(sh.y, 300, 1e-9);
  assert.equal(g.jets.length, 1, "走满 150px 触发 360° APHE 爆炸（g.jets）");
  near(sh.penTravel, 150, 1e-9);
  assert.equal(g.plates.some((p) => p.alive), false);
  assert.equal(sh.apheTimerActive, true, "状态字段保留但壳体已 done");
});

test("APHE：后续穿板不重置计时；未穿硬板提前爆；跳弹不爆也不启动", () => {
  // 两块 60mm 竖直板：第一块开始计时，手动把已走距离设 20px，第二块穿透后仍为 20px
  const p1 = new Plate({ cx: 300, cy: 300, ln: 200, t: 60, ang: -90, arn: "轧压均质" }, armors);
  const p2 = new Plate({ cx: 500, cy: 300, ln: 200, t: 60, ang: -90, arn: "轧压均质" }, armors);
  const g = blankGame({ plates: [p1, p2], pigs: [] });
  const sh = new Shell(shell("BR-471"));
  sh.state = "fly"; sh.x = 250; sh.y = 300; sh.px = 250; sh.py = 300; sh.vx = 10; sh.vy = 0;
  assert.equal(hitPlate(g, sh, p1, [250, 300], [350, 300]), false);
  sh.cooldown = 0; sh.cd_plate = null;
  sh.penTravel = 20;
  sh.x = 450; sh.y = 300; sh.px = 450; sh.py = 300; sh.vx = 10; sh.vy = 0;
  assert.equal(hitPlate(g, sh, p2, [450, 300], [550, 300]), false);
  assert.equal(sh.state, "fly");
  near(sh.penTravel, 20, 1e-9);

  // 未穿硬板：BR-471 pen 201 打 300mm RHA → 接触点提前爆
  const thick = new Plate({ cx: 300, cy: 300, ln: 200, t: 300, ang: -90, arn: "轧压均质" }, armors);
  const g2 = blankGame({ plates: [thick], pigs: [] });
  const sh2 = new Shell(shell("BR-471"));
  sh2.state = "fly"; sh2.x = 250; sh2.y = 300; sh2.vx = 10; sh2.vy = 0;
  assert.equal(hitPlate(g2, sh2, thick, [250, 300], [350, 300]), true);
  assert.equal(sh2.state, "done");
  assert.equal(g2.jets.length, 1);
  assert.equal(g2.frags.length, 0, "未击穿不触发穿甲破片");
  assert.equal(sh2.apheTimerActive, false);

  // 跳弹：水平板，浅角度掠入，入射角 > rico 65×0.9=58.5°
  const flat = new Plate({ cx: 300, cy: 300, ln: 100, t: 50, ang: 0, arn: "轧压均质" }, armors);
  const g3 = blankGame({ plates: [flat], pigs: [] });
  const sh3 = new Shell(shell("BR-471"));
  sh3.state = "fly"; sh3.vx = 10; sh3.vy = 1.5;
  assert.equal(hitPlate(g3, sh3, flat, [280, 285], [380, 300]), false);
  assert.equal(sh3.state, "fly");
  assert.ok(g3.floats.some((f) => f[0] === "跳弹!"));
  assert.equal(g3.jets.length, 0);
  assert.equal(g3.frags.length, 0);
  assert.equal(sh3.apheTimerActive, false);
});

test("导弹方向：非攻顶导弹命中板取速度方向；TOW-2B 保持固定向下；HEAT 仍按板法线", () => {
  function plateHitBase(shellName, vx, vy, plateAng) {
    const pl = new Plate({ cx: 300, cy: 300, ln: 200, t: 100, ang: plateAng, arn: "轧压均质" }, armors);
    const g = blankGame({ plates: [pl] });
    const sh = new Shell(shell(shellName));
    sh.state = "fly"; sh.x = 250; sh.y = 300; sh.px = 250; sh.py = 300; sh.vx = vx; sh.vy = vy;
    let base = null;
    const hooks = {
      explode(x, y, d, baseDir, jetN) {
        base = { baseDir, jetN, x, y };
      },
    };
    const res = hitPlate(g, sh, pl, [250, 300], [350, 300], hooks);
    assert.equal(res, true);
    assert.equal(sh.state, "done");
    assert.ok(base);
    return base.baseDir;
  }
  // TOW-2：角度 36.87° 的斜入射打竖板 → 中轴也应是 36.87°（旧规则是 0° 板法线）
  near(plateHitBase("TOW-2", 0.8, 0.6, -90), Math.atan2(0.6, 0.8), 1e-9);
  // 串联导弹两股由同一 baseDir 驱动：TOW-2A 同测，jetN=2
  near(plateHitBase("TOW-2A", 0.8, 0.6, -90), Math.atan2(0.6, 0.8), 1e-9);
  // TOW-2B 攻顶：boom_world=true → 无论速度方向，基准固定 0
  near(plateHitBase("TOW-2B", 0.8, 0.6, -90), 0, 1e-9);
  // HEAT-FS（M456）不是导弹：保留板内法线基准。板 -60° → 朝内法线 30°
  near(plateHitBase("M456", 1, 0, -60), Math.PI / 6, 1e-6);
});

test("破片视觉：独立 g.frags 按 FRAG_T 计时移除，不影响 g.jets 的 JET_T", () => {
  const g = blankGame({
    jets: [[0, 0, 100, 20, [255, 140, 0], 0, 0, new Array(36).fill(100)]],
    frags: [[100, 100, 150, 60, [255, 224, 160], 0, 0, new Array(36).fill(150)]],
  });
  stepEffects(g);
  assert.equal(g.frags[0][6], 1);
  assert.equal(g.jets[0][6], 1);
  g.frags[0][6] = C.FRAG_T;
  stepEffects(g);
  assert.equal(g.frags.length, 0);
  assert.equal(g.jets.length, 1, "短命破片计时不影响 40 帧热射流");
});

test("命中慢放事件：板接触、BVVD 接触、爆炸击杀与破片击杀都会触发 onImpact", () => {
  const events = [];
  const hooks = { onImpact(e) { events.push(e); } };
  // 1) 普通装甲板接触（穿透或未穿都算命中）
  const pl = new Plate({ cx: 300, cy: 300, ln: 200, t: 60, ang: -90, arn: "轧压均质" }, armors);
  const g0 = blankGame({ plates: [pl] });
  const sh0 = new Shell(shell("M79 shot"));
  sh0.state = "fly"; sh0.vx = 10; sh0.vy = 0;
  hitPlate(g0, sh0, pl, [250, 300], [350, 300], hooks);
  assert.equal(events.at(-1).kind, "plate");

  // 2) 炮弹直接命中 BVVD：stepGame 的 BVVD 接触分支
  const pigA = new Pig(208, 12, 300);
  const sh1 = new Shell(shell("M79 shot"));
  sh1.state = "fly"; sh1.x = 200; sh1.y = 300; sh1.px = 200; sh1.py = 300; sh1.vx = 10; sh1.vy = 0;
  const g1 = blankGame({ pigs: [pigA], shell: sh1, hooks });
  stepGame(g1, [900, 300]);
  assert.equal(pigA.alive, false);
  assert.ok(events.some((e) => e.kind === "bvvd"));

  // 3) 爆炸扇形击杀（HE/HEAT/导弹走 fanDamage）
  events.length = 0;
  const pigB = new Pig(310, 15, 300);
  const g2 = blankGame({ pigs: [pigB] });
  fanDamage(g2, 300, 300, shell("3OF45"), 0, 1, hooks);
  assert.equal(pigB.alive, false);
  assert.ok(events.some((e) => e.kind === "blast" && e.count >= 1));

  // 4) 穿甲破片击杀
  events.length = 0;
  const pigC = new Pig(220, 15, 300);
  const g3 = blankGame({ pigs: [pigC] });
  fragmentFanDamage(g3, 100, 300, 0, 30, 150, C.FRAG_ANGLE_DEG, hooks);
  assert.equal(pigC.alive, false);
  assert.ok(events.some((e) => e.kind === "fragment" && e.count >= 1));
});
