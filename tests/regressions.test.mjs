// 针对真实浏览器反馈的回归测试。
// 现象：HE 炸掉支架后，装甲板以约 7 帧为周期下坠 → 被“吸回”上方 → 再下坠，永久鬼畜抖动。
// 根因：platesFall 本来只用“向下贴合 (0 < gap < 8)”的近似，
//       但上游允许 gap<0 时把整块板上移到支撑板 topEdge，反而使板失去接触范围。
import test from "node:test";
import fs from "node:fs";
import assert from "node:assert/strict";
import * as C from "../src/constants.js";
import {
  Plate, Shell, createGame, stepGame, stepEffects, startAim, updateAim, releaseAim, platesFall,
} from "../src/engine.js";
import { segSegDist, verticalDropToPlate } from "../src/geometry.js";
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

test("静止时 0<gap<8 也会向下贴到真实接触（避免浮空板）", () => {
  const support = new Plate({ cx: 300, cy: 525, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  // 支撑板落在地面（cy=525 与 GROUND 齐平，不会自己下坠）；两板各厚 9px，
  // 上板 cy=514.5 → 中心距 10.5、真实几何间隙 1.5px；上板静止 vy=0。
  // 旧逻辑因 vy==0 不贴合，会永远留 1.5px 缝隙（上方桥接板被炸掉后即“浮空”）。
  const upper = new Plate({ cx: 300, cy: 514.5, ln: 100, t: 100, ang: 0, arn: "轧压均质" }, armors);
  assert.equal(upper.vy, 0);
  platesFall([upper, support], C.GROUND);
  near(upper.cy, 516); // 中心距变为 9px = 两板厚度和，真实贴合
  assert.equal(upper.vy, 0);
  // 下一帧保持贴合，不抖动
  platesFall([upper, support], C.GROUND);
  near(upper.cy, 516);
});

// ---------------------------------------------------------------------------
// “浮空钢板”回归 —— 数据来自用户在 GitHub Pages 上实际游玩的关卡 3。
// 板 2（100mm 铸造，initial cy=393.91）原来是靠 100mm 铸造板 1 的“topEdge 支撑”
// 判定悬在空中（长轴距 8.56 < 12，但竖直下落永远碰不到板 1）；HE 炸掉上方
// 屋顶连接板后即暴露成一块 8px 浮空的 100mm 铸造钢板。
// 新解算器要求候选支撑必须存在有限竖直接触位移，否则该候选无效并继续下落。
// ---------------------------------------------------------------------------
const FLOAT_LEVEL = JSON.parse(
  fs.readFileSync(new URL("./fixtures/level-floating-regression.json", import.meta.url), "utf8"),
);

function cornersOf(pl) {
  const a = (pl.ang * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const hl = pl.ln / 2;
  const hw = pl.w / 2;
  return [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]].map(([x, y]) => [
    pl.cx + x * ca - y * sa, pl.cy + x * sa + y * ca,
  ]);
}
function polygonDistance(a, b) {
  let best = Infinity;
  for (let i = 0; i < 4; i += 1) {
    const a1 = a[i];
    const a2 = a[(i + 1) % 4];
    for (let j = 0; j < 4; j += 1) {
      best = Math.min(best, segSegDist(a1, a2, b[j], b[(j + 1) % 4]));
    }
  }
  return best;
}
/** 返回真实几何上既不接触任何其它板、也不接触地面的存活板（排除爆反）。 */
function physicallyFloatingPlates(g) {
  const alive = g.plates.map((p, i) => ({ p, i })).filter(({ p }) => p.alive && !p.ar.snap);
  const polys = new Map(alive.map(({ p, i }) => [i, cornersOf(p)]));
  const floating = [];
  for (const { p, i } of alive) {
    const corners = polys.get(i);
    const bottom = Math.max(...corners.map((c) => c[1]));
    if (bottom >= C.GROUND - 0.8) continue; // 落在地面上
    let nearest = Infinity;
    for (const { i: j } of alive) {
      if (j === i) continue;
      nearest = Math.min(nearest, polygonDistance(corners, polys.get(j)));
    }
    if (nearest > 1.0) floating.push({ i, arn: p.arn, t: p.t, cy: p.cy, nearest });
  }
  return floating;
}

test("浮空钢板回归：用户关卡 3 开局 300 帧后，所有 100mm 铸造板都真实接触或落地", () => {
  const g = createGame(FLOAT_LEVEL, { armors, shells });
  for (let f = 0; f < 300; f += 1) { stepGame(g); stepEffects(g); }
  assert.deepEqual(physicallyFloatingPlates(g), [], "开局后不应有真实几何上悬空的装甲板");
  assert.equal(g.pigs.every((p) => p.alive), true);
});

test("浮空钢板回归：HE 命中（3OF45，θ=-27.5/-17.5/-2.5）后，存活板全部接触或落地且静止", () => {
  for (const theta of [-27.5, -17.5, -2.5]) {
    const g = createGame(FLOAT_LEVEL, { armors, shells });
    shootAtTheta(g, "3OF45", theta);
    for (let f = 0; f < 900; f += 1) { stepGame(g); stepEffects(g); }
    assert.deepEqual(physicallyFloatingPlates(g), [], `θ=${theta}：命中后存在悬空装甲板`);
    const y0 = g.plates.map((p) => p.cy);
    for (let f = 0; f < 120; f += 1) { stepGame(g); stepEffects(g); }
    const moved = g.plates
      .map((p, i) => (p.alive && Math.abs(p.cy - y0[i]) > 1e-9 ? i : -1))
      .filter((i) => i >= 0);
    assert.deepEqual(moved, [], `θ=${theta}：稳定窗口内仍有板在移动`);
  }
});

test("根因锁定：板 2 与板 1 的长轴距虽 < 门限，但竖直下落永远无法接触（drop=null）", () => {
  // 两个 100mm 铸造板（w=10），位置取用户关卡原始数据。
  const p1 = new Plate({ cx: 341.9, cy: 437.1, ln: 57.6, t: 100, ang: -40.3, arn: "铸造" }, armors);
  const p2 = new Plate({ cx: 392.7, cy: 393.9, ln: 58.6, t: 100, ang: -42.5, arn: "铸造" }, armors);
  const axisDist = segSegDist(p2.p1, p2.p2, p1.p1, p1.p2);
  assert.ok(axisDist < p2.w / 2 + p1.w / 2 + 2, "旧逻辑会把板 1 当作板 2 的支撑候选");
  assert.equal(verticalDropToPlate(p2, p1), null, "板 2 竖直下落不会碰到板 1，候选必须被拒绝");
  // 两个板真实矩形间隙确实存在（约 8px），所以旧显示看起来就是悬空。
  const gap = polygonDistance(cornersOf(p2), cornersOf(p1));
  assert.ok(gap > 5, `原始摆放的真实间隙应 >5px，实际 ${gap}`);
});
