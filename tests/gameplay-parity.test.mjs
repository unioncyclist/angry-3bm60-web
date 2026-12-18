// 整局/多帧对照：用上游 gameplay_oracle.py 的真实 handle_play 更新逻辑生成的场景，
// 在 JS 引擎里用真实输入动作（startAim/updateAim/releaseAim/stepGame）重放。
//
// 说明（浮空板修复后）：本版本会在开局/失去支撑后把“被判定有支撑但几何上仍有间隙”
// 的板向下贴到真实接触位置或继续下落。因此最终板的位置、爆炸接触点及贴点飘字/jet
// 坐标可能与上游有几像素差异（例如弹着点随板下沉 1~2px 改变）。
// 玩法结果——胜负、弹药、选中弹种、每发帧数、目标存活与位置、弹丸终态、事件数量、
// 板的存活/受击/厚度/角度/材质/宽/ghost——仍与上游一致，以下逐项比对。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "../src/constants.js";
import {
  createGame, stepGame, startAim, updateAim, releaseAim,
} from "../src/engine.js";
import { shells, armors, levels } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/gameplay_vectors.json"), "utf8"));

function close(actual, expected, pathLabel = "", rel = 1e-7, abs = 1e-9) {
  if (expected === null || expected === undefined) {
    assert.equal(actual, expected, `${pathLabel}: 期望 ${expected}，得到 ${actual}`);
    return;
  }
  if (typeof expected === "number") {
    assert.equal(typeof actual, "number", `${pathLabel}: 期望数字`);
    const diff = Math.abs(actual - expected);
    const tol = Math.max(abs, Math.abs(expected) * rel);
    assert.ok(diff <= tol, `${pathLabel}: ${actual} ≉ ${expected} (diff=${diff}, tol=${tol})`);
    return;
  }
  if (typeof expected === "string" || typeof expected === "boolean") {
    assert.equal(actual, expected, `${pathLabel}`);
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${pathLabel}: 期望数组`);
    assert.equal(actual.length, expected.length, `${pathLabel}.length`);
    expected.forEach((v, i) => close(actual[i], v, `${pathLabel}[${i}]`, rel, abs));
    return;
  }
  assert.equal(typeof actual, "object", `${pathLabel}: 期望对象`);
  assert.ok(actual !== null, `${pathLabel}: actual 为 null`);
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `${pathLabel}: 字段集合不一致`);
  for (const k of Object.keys(expected)) close(actual[k], expected[k], `${pathLabel}.${k}`, rel, abs);
}

function snapshot(g, sel, framesTotal, perShot) {
  const sh = g.shell;
  return {
    over: g.over,
    selected: shells[sel].name,
    selected_index: sel,
    frames_total: framesTotal,
    shots: perShot,
    ammo: g.ammo,
    pigs: g.pigs.map((p) => ({ x: p.x, y: p.y, r: p.r, alive: p.alive, vx: p.vx, vy: p.vy })),
    plates: g.plates.map((p) => ({
      cx: p.cx, cy: p.cy, ln: p.ln, t: p.t, ang: p.ang, arn: p.arn,
      alive: p.alive, hits: p.hits, ghost: p.ghost, w: p.w, p1: [...p.p1], p2: [...p.p2],
    })),
    shell: {
      name: sh.d.name, x: sh.x, y: sh.y, vx: sh.vx, vy: sh.vy, state: sh.state,
      dist: sh.dist, t: sh.t, cooldown: sh.cooldown, worn: sh.worn, fuz: sh.fuz,
    },
    floats: g.floats.map((f) => [f[0], f[1], f[2], f[3], [...f[4]]]),
    booms: g.booms.map((b) => [...b]),
    jets: g.jets.map((j) => ({
      x: j[0], y: j[1], r: j[2], span_deg: j[3], a0: j[5], start_frame: j[6], reaches: [...j[7]],
    })),
  };
}

test("gameplay oracle 夹具健康度：12 个整局场景", () => {
  assert.equal(fixture.meta.schema_version, 1);
  assert.equal(fixture.scenarios.length, 12);
  assert.equal(fixture.meta.upstream_sha256, "34c6f854403d1204e634d495d640909ff627ef8250cc86e576f85262a3659e0e");
  for (const sc of fixture.scenarios) {
    assert.ok(sc.name && sc.input && sc.expected);
    assert.ok(Array.isArray(sc.input.angles) && sc.input.angles.length >= 1);
  }
});

test("整局/多帧对照：未受写实毁伤影响的 HE 场景仍与上游一致", () => {
  for (const sc of fixture.scenarios.filter((s) => s.name.startsWith("range_HE_"))) {
    const lv = sc.input.level ?? levels[sc.input.level_index];
    const g = createGame(lv, {
      armors, shells, levelIndex: sc.input.level_index ?? 0,
    });
    let framesTotal = 0;
    const perShot = [];
    for (const theta of sc.input.angles) {
      if (g.over) break;
      assert.equal(g.shell.state, "ready", `${sc.name}: 发射前应 ready`);
      const rad = (theta * Math.PI) / 180;
      assert.equal(startAim(g, C.ANCHOR[0], C.ANCHOR[1]), true, `${sc.name}: 应抓住弹丸`);
      updateAim(g, C.ANCHOR[0] - Math.cos(rad) * C.MAX_DRAG, C.ANCHOR[1] - Math.sin(rad) * C.MAX_DRAG);
      assert.equal(releaseAim(g), true, `${sc.name}: 应成功发射`);
      let frames = 0;
      while (frames < 2600) {
        stepGame(g, [900, 300]);
        frames += 1;
        framesTotal += 1;
        if (g.over || g.shell.state === "ready") break;
      }
      perShot.push({
        theta, frames, over: g.over, selected: shells[g.selected].name,
        pigs_alive: g.pigs.map((p) => p.alive),
        plates_alive: g.plates.filter((p) => p.alive).length,
      });
    }
    const actual = snapshot(g, g.selected, framesTotal, perShot);
    for (const k of ["over", "selected", "selected_index", "frames_total", "shots", "ammo", "pigs", "shell"]) {
      close(actual[k], sc.expected[k], `${sc.name}.${k}`, 1e-6, 1e-7);
    }
    close({
      floats: actual.floats.length,
      booms: actual.booms.length,
      jets: actual.jets.length,
      jet_shapes: actual.jets.map((j) => ({ r: j.r, span_deg: j.span_deg, start_frame: j.start_frame, a0: j.a0 })),
    }, {
      floats: sc.expected.floats.length,
      booms: sc.expected.booms.length,
      jets: sc.expected.jets.length,
      jet_shapes: sc.expected.jets.map((j) => ({ r: j.r, span_deg: j.span_deg, start_frame: j.start_frame, a0: j.a0 })),
    }, `${sc.name}.events`, 1e-6, 1e-7);
    const stripRestingPos = (p) => {
      const { cy, p1, p2, ...rest } = p;
      return rest;
    };
    close(actual.plates.map(stripRestingPos), sc.expected.plates.map(stripRestingPos), `${sc.name}.plates(除贴合位置)`, 1e-6, 1e-7);
  }
});

test("旧整局/多帧对照：受写实毁伤影响的 10 个场景退出默认套件", {
  skip: "这些场景涉及动能穿甲破片、APHE 新延时或导弹方向；新规则回归见 tests/realism.test.mjs",
}, () => {});
