// 慢放平滑用帧间插值（纯渲染代理）：验证在两次 60Hz 逻辑步之间按 alpha 线性补帧，
// 不移动/修改真实引擎对象，新生成的特效从出生值开始补帧。
import test from "node:test";
import assert from "node:assert/strict";
import { Plate, Pig, Shell } from "../src/engine.js";
import { snapshotRenderState, buildInterpolatedGame } from "../src/interpolate.js";
import { shell, armors, blankGame } from "./helpers.mjs";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

function setup() {
  const plate = new Plate({ cx: 300, cy: 300, ln: 200, t: 60, ang: -90, arn: "轧压均质" }, armors);
  const pig = new Pig(500, 18, 300);
  const sh = new Shell(shell("3BM60"));
  sh.state = "fly"; sh.x = 100; sh.y = 200; sh.px = 100; sh.py = 200;
  sh.vx = 10; sh.vy = 0; sh.trail = [[96, 200], [100, 200]];
  const g = blankGame({
    plates: [plate], pigs: [pig], shell: sh,
    jets: [[0, 0, 100, 20, [255, 140, 0], 0, 2, new Array(36).fill(100)]],
    frags: [[100, 100, 150, 60, [255, 224, 160], 0, 3, new Array(36).fill(150)]],
    booms: [[50, 50, 24, 4]],
    parts: [[10, 20, 2, 3, 20, 30, [255, 140, 0], 2]],
    floats: [["old", 10, 20, 50, [200, 40, 40]]],
  });
  return { g, plate, pig, sh };
}

test("帧间插值：alpha=0.5 在上一逻辑步与当前步之间取中点；不改写真实引擎对象", () => {
  const { g, plate, pig, sh } = setup();
  const prev = snapshotRenderState(g);

  // 模拟一次 60Hz 逻辑步对渲染可见字段的修改（与 engine 内实际变化同型）。
  plate.cy += 2; plate.p1[1] += 2; plate.p2[1] += 2;
  pig.x += 4;
  sh.x += 10; sh.y += 1; sh.trail.push([sh.x, sh.y]);
  g.jets[0][6] += 1;
  g.frags[0][6] += 1;
  g.booms[0][3] += 1;
  const pa = g.parts[0];
  pa[0] += pa[2]; pa[1] += pa[3]; pa[3] += 0.15; pa[4] -= 1;
  g.floats[0][3] -= 1;

  // 本步新生成的特效（出生后同一步 stepEffects 已推进一次）
  g.jets.push([1, 2, 150, 60, [255, 140, 0], 0, 1, new Array(36).fill(150)]);
  g.floats.push(["new", 30, 30, 59, [40, 80, 200]]);

  const mid = buildInterpolatedGame(g, prev, 0.5);
  assert.notEqual(mid, g, "应返回只读代理，而不是真实 game");
  assert.notEqual(mid.plates[0], plate, "板代理应独立");
  near(mid.plates[0].cy, plate.cy - 1); // prev 300 → cur 302 → mid 301
  near(mid.plates[0].p1[1], plate.p1[1] - 1);
  near(mid.plates[0].p2[1], plate.p2[1] - 1);
  near(mid.pigs[0].x, pig.x - 2);
  near(mid.shell.x, sh.x - 5);
  near(mid.shell.y, sh.y - 0.5);
  near(mid.shell.trail.at(-1)[0], sh.x - 5, 1e-9);
  // 真实对象仍是步后值，没有被渲染代理写回
  near(plate.cy, 302);
  near(pig.x, 504);
  near(sh.x, 110, 1e-9);
  // 已有特效：age 2→3 中点 2.5；3→4 中点 3.5；boom 4→5 中点 4.5
  near(mid.jets[0][6], 2.5);
  near(mid.frags[0][6], 3.5);
  near(mid.booms[0][3], 4.5);
  // 本步新特效：上一帧逻辑上是新建值（cur-1）
  near(mid.jets[1][6], 0.5);
  near(mid.floats[1][3], 59.5); // 新建 float 生命 60，stepEffects 后 59 → 中点 59.5
  // 粒子：prev x=10,cur x=12 → mid 11；life 20→19? prev 20, cur 19 → 19.5
  near(mid.parts[0][0], pa[0] - 1);
  near(mid.parts[0][1], 21.5); // prev 20 → cur 23 的中点（本步位移沿旧 vy=3）
  near(mid.parts[0][4], pa[4] + 0.5);
  // 飘字：life 50→49 → 49.5
  near(mid.floats[0][3], 49.5);
  // 代理仍可通过原型使用壳体 angle() 等方法
  assert.equal(typeof mid.shell.angle, "function");
  assert.ok(Number.isFinite(mid.shell.angle()));
});

test("帧间插值：alpha=0/1 分别回到上一步/当前步；prev 缺失时直接返回原对象；壳换弹不插值", () => {
  const { g, sh } = setup();
  const prev = snapshotRenderState(g);
  sh.x += 10;
  g.jets[0][6] += 1;
  const a0 = buildInterpolatedGame(g, prev, 0);
  const a1 = buildInterpolatedGame(g, prev, 1);
  near(a0.shell.x, 100);
  near(a1.shell.x, 110);
  near(a0.jets[0][6], 2);
  near(a1.jets[0][6], 3);
  assert.equal(buildInterpolatedGame(g, null, 0.5), g);
  // 换弹后 shell 引用不同：不插值，直接用当前 ready 壳体
  const next = new Shell(shell("M93 shot"));
  next.state = "ready";
  g.shell = next;
  const switched = buildInterpolatedGame(g, prev, 0.5);
  assert.equal(switched.shell, next);
});
