// 针对真实浏览器反馈的回归测试。
// 现象：HE 炸掉支架后，装甲板以约 7 帧为周期下坠 → 被“吸回”上方 → 再下坠，永久鬼畜抖动。
// 根因：platesFall 本来只用“向下贴合 (0 < gap < 8)”的近似，
//       但上游允许 gap<0 时把整块板上移到支撑板 topEdge，反而使板失去接触范围。
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../src/constants.js";
import {
  Plate, Shell, createGame, stepGame, stepEffects, startAim, updateAim, releaseAim, platesFall,
} from "../src/engine.js";
import { shells, armors, levels } from "./helpers.mjs";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const shellIndex = (name) => shells.findIndex((d) => d.name === name);

function shootAtTheta(g, shellName, thetaDeg) {
  const idx = shellIndex(shellName);
  assert.ok(idx >= 0, `未知弹种 ${shellName}`);
  g.selected = idx;
  g.shell = new Shell(structuredClone(shells[idx]));
  const rad = (thetaDeg * Math.PI) / 180;
  assert.equal(startAim(g, C.ANCHOR[0], C.ANCHOR[1]), true);
  updateAim(g, C.ANCHOR[0] - Math.cos(rad) * C.MAX_DRAG, C.ANCHOR[1] - Math.sin(rad) * C.MAX_DRAG);
  assert.equal(releaseAim(g), true);
}

test("回归：HE 命中后，关卡 2 的装甲板与爆反不再永久上下鬼畜（θ=-10°）", () => {
  const g = createGame(levels[1], { armors, shells, levelIndex: 1 });
  shootAtTheta(g, "M107", -10);
  // 复现链路：HE 炸掉支架 → 板 6 和其上的 3 块 ERA 形成 18px 的坠回循环。
  for (let f = 0; f < 900; f += 1) { stepGame(g); stepEffects(g); }
  const y0 = g.plates.map((p) => p.cy);
  const alive0 = g.plates.map((p) => p.alive);
  for (let f = 0; f < 300; f += 1) { stepGame(g); stepEffects(g); }
  const moving = [];
  g.plates.forEach((p, i) => {
    if (!p.alive || !alive0[i]) return;
    const d = Math.abs(p.cy - y0[i]);
    if (d > 1e-9) moving.push({ i, arn: p.arn, d, from: y0[i], to: p.cy });
  });
  assert.deepEqual(moving, [], "900 帧后仍有装甲板在持续移动（鬼畜抖动未修复）");
  assert.equal(g.plates[6].alive, true, "板 6 应仍在场");
  // 修复前 plate6 的 cy 会在 359.3 ↔ 377.3 之间永久来回；现在是稳定值。
  assert.ok(g.plates[6].cy > 360 && g.plates[6].cy < 390);
});

test("回归：HE 命中后的 4 个曾复现角度（-65/-50/-27.5/-10）全部稳定", () => {
  for (const theta of [-65, -50, -27.5, -10]) {
    const g = createGame(levels[1], { armors, shells, levelIndex: 1 });
    shootAtTheta(g, "M107", theta);
    let sawJet = false;
    for (let f = 0; f < 900; f += 1) {
      stepGame(g); stepEffects(g);
      if (g.jets.length > 0) sawJet = true;
    }
    const y0 = g.plates.map((p) => p.cy);
    let maxMove = 0;
    let movingPlates = 0;
    for (let f = 0; f < 180; f += 1) {
      stepGame(g); stepEffects(g);
      g.plates.forEach((p, i) => {
        if (!p.alive) return;
        const d = Math.abs(p.cy - y0[i]);
        if (d > 1e-9) { movingPlates += 1; maxMove = Math.max(maxMove, d); }
      });
    }
    assert.equal(movingPlates, 0, `θ=${theta}：稳定窗口内仍有板移动（maxMove=${maxMove}）`);
    assert.equal(sawJet, true, `θ=${theta}：应确实发生过爆炸`);
  }
});

test("回归：重叠的支撑面不得把下落板向上弹飞（负 gap 只停住，不上移）", () => {
  // 两块水平板：支撑板中心 y=300；下落板中心 y=302、vy=10.4。
  // 长轴距离 2 < w/2+w/2+2，最低端点 y=302 在支撑面 300 之下（gap=-2）。
  // 上游旧逻辑：cy += -2 → 300（整块向上瞬移）；修复后：cy 保持 302，vy 归零。
  const support = new Plate({ cx: 300, cy: 300, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  const falling = new Plate({ cx: 300, cy: 302, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  falling.vy = 10.4;
  const cyBefore = falling.cy;
  platesFall([support, falling], C.GROUND);
  assert.equal(falling.cy, cyBefore, "负 gap 时不应向上移动");
  assert.equal(falling.vy, 0, "已找到支撑，应停止下落速度");
  // 下一帧应继续被识别为支撑并保持静止，不能重新开始下落。
  platesFall([support, falling], C.GROUND);
  assert.equal(falling.cy, cyBefore);
  assert.equal(falling.vy, 0);
});

test("对照组：正 gap<8 的正常向下贴合仍然生效", () => {
  const support = new Plate({ cx: 300, cy: 300, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  // gap=7：下落板中心/最低端点在 293，应向下贴合 7px → 中心 300。
  const falling = new Plate({ cx: 300, cy: 293, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  falling.vy = 2;
  // 先处理下落板（否则未落地的支撑板会在同一轮里先下坠 0.4px，干扰断言）
  platesFall([falling, support], C.GROUND);
  near(falling.cy, 300);
  assert.equal(falling.vy, 0);
});
