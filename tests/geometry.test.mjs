import test from "node:test";
import assert from "node:assert/strict";
import {
  segClosest, segDist, segsCross, segSegDist, segRectHit, ricochetVelocity,
  raySegLen, inFan, platePointHit, plateSeg, verticalDropToPlate,
} from "../src/geometry.js";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const nearArr = (a, b, eps = 1e-6) => {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i += 1) near(a[i], b[i], eps);
};

test("segClosest：端点钳制与最近点", () => {
  nearArr(segClosest(5, 5, 0, 0, 10, 0), [5, 0]);
  nearArr(segClosest(-5, 2, 0, 0, 10, 0), [0, 0]);
  nearArr(segClosest(20, -3, 0, 0, 10, 0), [10, 0]);
  nearArr(segClosest(3, 4, 0, 0, 0, 0), [0, 0]);
  near(segDist(5, 5, 0, 0, 10, 0), 5);
});

test("segSegDist：相交为 0，平行/倾斜取端点最小距离", () => {
  near(segSegDist([0, 0], [10, 10], [0, 10], [10, 0]), 0);
  near(segSegDist([0, 0], [10, 0], [0, 3], [10, 3]), 3);
  assert.equal(segsCross([0, 0], [10, 0], [0, 3], [10, 3]), false);
  assert.equal(segsCross([0, 0], [10, 10], [0, 10], [10, 0]), true);
});

test("segRectHit：轴对齐水平板正面穿入，法线朝来弹侧", () => {
  // 板中心 (300,300)，长 100，水平 ang=0，厚 20
  const hit = segRectHit([200, 300], [400, 300], 300, 300, 100, 0, 20, 0);
  assert.ok(hit);
  nearArr(hit.point, [250, 300]);
  nearArr(hit.normal, [-1, 0]);
});

test("segRectHit：起点在板体内返回 null（穿出不重复判定）", () => {
  assert.equal(segRectHit([290, 300], [400, 300], 300, 300, 100, 0, 20, 0), null);
});

test("segRectHit：slack 扩展命中区，错过返回 null", () => {
  assert.equal(segRectHit([200, 312], [400, 312], 300, 300, 100, 0, 20, 0), null);
  assert.ok(segRectHit([200, 312], [400, 312], 300, 300, 100, 0, 20, 8));
});

test("segRectHit：旋转 90° 的竖板从左侧命中", () => {
  const hit = segRectHit([200, 300], [400, 300], 300, 300, 100, -90, 20, 0);
  assert.ok(hit);
  nearArr(hit.point, [290, 300]);
  nearArr(hit.normal, [-1, 0]);
});

test("raySegLen：射线与线段求交、长度上限与 t>2 门槛", () => {
  const p1 = [300, 200];
  const p2 = [300, 400];
  near(raySegLen(100, 300, 1, 0, 500, p1, p2), 200);
  assert.equal(raySegLen(100, 300, 1, 0, 150, p1, p2), null);
  assert.equal(raySegLen(301, 300, 1, 0, 500, p1, p2), null);
  // 距离严格 >2 才算：t=2.0 / 1.5 不算，2.01 算
  assert.equal(raySegLen(298, 300, 1, 0, 500, p1, p2), null);
  assert.equal(raySegLen(298.5, 300, 1, 0, 500, p1, p2), null);
  near(raySegLen(297.99, 300, 1, 0, 500, p1, p2), 2.01, 1e-6);
  near(raySegLen(297, 300, 1, 0, 500, p1, p2), 3);
});

test("inFan：跨 0° 扇形、全圆与外侧", () => {
  assert.equal(inFan(1, 0, 0, Math.PI / 2), true);
  assert.equal(inFan(0, 1, 0, Math.PI / 2), true);
  assert.equal(inFan(-1, 0, 0, Math.PI / 2), false);
  // 跨 0° 的扇形：315° → 45°（屏幕顺时针扫过右侧）
  assert.equal(inFan(1, 0, (7 * Math.PI) / 4, Math.PI / 4), true);
  assert.equal(inFan(0, 1, (7 * Math.PI) / 4, Math.PI / 4), false);
  assert.equal(inFan(0.1, 0.1, -Math.PI / 2, Math.PI / 2), true);
  assert.equal(inFan(-1, 0.01, -Math.PI / 2, Math.PI / 2), false);
  assert.equal(inFan(1, 0, 0, 2 * Math.PI), true);
});

test("跳弹公式：切向保留 85%，法向反向 25%", () => {
  // 法线 (0,-1)，速度 (3,4) → 法向分量 -4；出射 vx=3*.85=2.55, vy=4*.85 + (-4)*? 用公式验证
  const dot = 3 * 0 + 4 * -1; // -4
  const [vx, vy] = ricochetVelocity(3, 4, 0, -1);
  near(vx, 3 * 0.85);
  near(vy, (4 - dot * -1) * 0.85 - dot * -1 * 0.25);
});

test("plateSeg 与 platePointHit", () => {
  const p = { cx: 100, cy: 100, ln: 40, ang: 0, t: 100 };
  nearArr(plateSeg(p)[0], [80, 100]);
  nearArr(plateSeg(p)[1], [120, 100]);
  // platePointHit 用 t 而非显示厚度：t=100 → w=10
  assert.equal(platePointHit(p, 100, 104, 0), true);
  assert.equal(platePointHit(p, 100, 106, 0), false);
  assert.equal(platePointHit(p, 132, 100, 6), false);
  assert.equal(platePointHit(p, 125, 100, 6), true);
});

test("verticalDropToPlate：竖直下落首次接触距离（SAT）", () => {
  const base = { ln: 100, w: 10, ang: 0 };
  // 水平两板：中心距 50，板半厚各 5 → 需下落 40px 才接触
  near(verticalDropToPlate({ ...base, cx: 0, cy: 0 }, { ...base, cx: 0, cy: 50 }), 40);
  // 刚接触/已重叠 → 0
  near(verticalDropToPlate({ ...base, cx: 0, cy: 0 }, { ...base, cx: 0, cy: 10 }), 0);
  near(verticalDropToPlate({ ...base, cx: 0, cy: 0 }, { ...base, cx: 0, cy: 0 }), 0);
  // 支撑板在上方：向下移动只会远离 → null
  assert.equal(verticalDropToPlate({ ...base, cx: 0, cy: 0 }, { ...base, cx: 0, cy: -50 }), null);
  // 水平完全错开：竖直平移永远碰不到 → null
  assert.equal(verticalDropToPlate({ ...base, cx: 0, cy: 0 }, { ...base, cx: 200, cy: 50 }), null);
  // 竖直支撑板（ang=-90）与上方水平板：按凸多边形投影计算最小下落量
  const vbase = { cx: 0, cy: 50, ln: 100, w: 10, ang: -90 };
  // 竖直板占 x∈[-5,5], y∈[0,100]；水平板占 x∈[-50,50], y∈[-5,5]。
  // 当前已相交（y 轴/ x 轴均重叠）→ 0。
  near(verticalDropToPlate({ ...base, cx: 0, cy: 0 }, vbase), 0);
  // 水平板中心 y=-20（占 y∈[-25,-15]），竖直板占 y∈[0,100]；水平板底边到 B 顶边
  // y=0 的竖直距离是 15px → 最小下落 15px。
  near(verticalDropToPlate({ ...base, cx: 0, cy: -20 }, vbase), 15);
});
