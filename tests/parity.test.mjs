// 上游 Python oracle 对照测试：读取 tests/fixtures/oracle_vectors.json，
// 逐类复算 126 个场景，数值用相对容差比较。生成器见 scripts/oracle_scenarios.py。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  segClosest, segDist, segSegDist, raySegLen, inFan, segRectHit, ricochetVelocity,
} from "../src/geometry.js";
import {
  Plate, Pig, Shell, spawnLevel, stepGame, platesFall, fanDamage, hitPlate,
  pierceSlowK, availableShellIndices,
} from "../src/engine.js";
import { shells, armors, levels } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/oracle_vectors.json"), "utf8"));
const cases = fixture.cases;

function close(actual, expected, pathLabel = "", rel = 1e-7, abs = 1e-9) {
  if (expected === null || expected === undefined) {
    assert.equal(actual, expected, `${pathLabel}: 期望 ${expected}，得到 ${actual}`);
    return;
  }
  if (typeof expected === "number") {
    assert.equal(typeof actual, "number", `${pathLabel}: 期望数字，得到 ${typeof actual}`);
    assert.ok(Number.isFinite(actual), `${pathLabel}: 非法数字 ${actual}`);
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
    assert.ok(Array.isArray(actual), `${pathLabel}: 期望数组，得到 ${typeof actual}`);
    assert.equal(actual.length, expected.length, `${pathLabel}.length`);
    expected.forEach((v, i) => close(actual[i], v, `${pathLabel}[${i}]`, rel, abs));
    return;
  }
  assert.equal(typeof actual, "object", `${pathLabel}: 期望对象，得到 ${typeof actual}`);
  assert.ok(actual !== null, `${pathLabel}: 得到 null`);
  const ak = Object.keys(actual).sort();
  const ek = Object.keys(expected).sort();
  assert.deepEqual(ak, ek, `${pathLabel}: 字段集合不一致`);
  for (const k of ek) close(actual[k], expected[k], `${pathLabel}.${k}`, rel, abs);
}

const byName = new Map(shells.map((d) => [d.name, d]));
const shellOf = (name) => {
  const d = byName.get(name);
  if (!d) throw new Error(`fixture 引用了不存在的弹种 ${name}`);
  return structuredClone(d);
};

function shellSnapshot(sh, cdId = null) {
  return {
    x: sh.x, y: sh.y, px: sh.px, py: sh.py, vx: sh.vx, vy: sh.vy, state: sh.state,
    dist: sh.dist, t: sh.t, ghead: sh.ghead, drop: sh.drop, cooldown: sh.cooldown,
    cd_plate: sh.cd_plate ? cdId ?? sh.cd_plate._id ?? null : null,
    worn: sh.worn, fuz: sh.fuz,
    pending_boom: sh.pending_boom ? [...sh.pending_boom] : null,
    trail: sh.trail.map((p) => [...p]),
    pen: sh.pen(), jet_pen_now: sh.jetPenNow(),
  };
}

function plateSnapshot(pl) {
  return {
    id: pl._id, alive: pl.alive, hits: pl.hits, ghost: pl.ghost, w: pl.w,
    p1: [...pl.p1], p2: [...pl.p2], hp: pl.hp, maxhp: pl.maxhp,
    eff_ke: pl.effKe(), eff_he: pl.effHe(),
  };
}

function pigSnapshot(p) {
  return { id: p._id, x: p.x, y: p.y, r: p.r, alive: p.alive, vx: p.vx, vy: p.vy };
}

function jetSnapshot(j) {
  return {
    x: j[0], y: j[1], r: j[2], span_deg: j[3], color: j[4], a0: j[5],
    start_frame: j[6], reaches: j[7],
  };
}

function makePlates(list) {
  return list.map((p) => {
    const pl = new Plate(p, armors);
    pl._id = p.id;
    return pl;
  });
}

function makePigs(list) {
  return list.map((q) => {
    const p = new Pig(q.x, q.r, q.y);
    if (q.vx !== undefined) p.vx = q.vx;
    if (q.vy !== undefined) p.vy = q.vy;
    if (q.alive !== undefined) p.alive = q.alive;
    p._id = q.id;
    return p;
  });
}

function applyShellState(sh, state, plateMap) {
  for (const [k, v] of Object.entries(state)) {
    if (k === "cd_plate") sh.cd_plate = v ? plateMap.get(v) ?? null : null;
    else if (k === "trail") sh.trail = v.map((pt) => [...pt]);
    else if (k === "pending_boom") sh.pending_boom = v ? [...v] : null;
    else if (k in sh || k === "fuz") sh[k] = v;
  }
}

const geometryCases = cases.filter((c) => c.kind === "geometry");
const kinds = [...new Set(geometryCases.map((c) => c.name.split(".")[1]))];

for (const sub of kinds) {
  test(`oracle · geometry · ${sub}`, () => {
    for (const c of geometryCases.filter((x) => x.name.startsWith(`geometry.${sub}.`))) {
      const inp = c.input;
      let actual;
      if (sub === "seg_closest") {
        const [x, y] = segClosest(inp.px, inp.py, inp.x1, inp.y1, inp.x2, inp.y2);
        actual = { x, y };
      } else if (sub === "seg_dist") {
        actual = { distance: segDist(inp.px, inp.py, inp.x1, inp.y1, inp.x2, inp.y2) };
      } else if (sub === "seg_seg_dist") {
        actual = { distance: segSegDist(inp.a[0], inp.a[1], inp.b[0], inp.b[1]) };
      } else if (sub === "ray_seg_len") {
        actual = { length: raySegLen(inp.x0, inp.y0, inp.dx, inp.dy, inp.maxlen, inp.p1, inp.p2) };
      } else if (sub === "in_fan") {
        actual = { results: inp.samples.map((s) => inFan(s.dx, s.dy, inp.a0, inp.a1)) };
      } else if (sub === "seg_rect_hit") {
        const hit = segRectHit(inp.p0, inp.p1, inp.cx, inp.cy, inp.ln, inp.ang, inp.w, inp.slack);
        actual = hit === null ? null : { point: [...hit.point], normal: [...hit.normal] };
      } else {
        throw new Error(`未知 geometry 子类 ${sub}`);
      }
      close(actual, c.expected, c.name);
    }
  });
}

test("oracle · ricochet", () => {
  for (const c of cases.filter((x) => x.kind === "ricochet")) {
    const actual = {
      results: c.input.samples.map((s) => {
        const [vx, vy] = ricochetVelocity(s.vx, s.vy, s.nx, s.ny);
        return { vx, vy };
      }),
    };
    close(actual, c.expected, c.name);
  }
});

test("oracle · pierce_slow_k", () => {
  for (const c of cases.filter((x) => x.kind === "pierce_slow_k")) {
    const actual = {
      results: c.input.samples.map((s) => pierceSlowK(s.pen_now, s.eff, s.chem)),
    };
    close(actual, c.expected, c.name);
  }
});

test("oracle · shell_pen", () => {
  for (const c of cases.filter((x) => x.kind === "shell_pen")) {
    const sh = new Shell(shellOf(c.input.shell));
    sh.dist = c.input.state.dist;
    sh.worn = c.input.state.worn;
    close({ pen: sh.pen(), jet_pen_now: sh.jetPenNow() }, c.expected, c.name);
  }
});

test("oracle · shell_angle", () => {
  for (const c of cases.filter((x) => x.kind === "shell_angle")) {
    const sh = new Shell(shellOf(c.input.shell));
    applyShellState(sh, c.input.state, new Map());
    close({ angle: sh.angle() }, c.expected, c.name);
  }
});

test("oracle · shell_launch / guided step", () => {
  for (const c of cases.filter((x) => x.kind === "shell_launch")) {
    const d = shellOf(c.input.shell);
    const sh = new Shell(d);
    if (c.input.initial_state) {
      applyShellState(sh, c.input.initial_state, new Map());
      sh.step(c.input.mouse);
      close(shellSnapshot(sh), c.expected.shell, c.name);
    } else {
      sh.launch(c.input.launch[0], c.input.launch[1]);
      close(shellSnapshot(sh), c.expected.shell, c.name);
      close({ spd: d.spd, guided: d.guided, top_attack: d.top_attack }, {
        spd: c.expected.spd, guided: c.expected.guided, top_attack: c.expected.top_attack,
      }, `${c.name}.meta`);
    }
  }
});

test("oracle · hit_plate（20 个场景）", {
  skip: "旧 APHE 引信 / 导弹命中方向 / 动能穿甲无破片规则已被写实毁伤替换；新规则见 tests/realism.test.mjs",
}, () => {
  for (const c of cases.filter((x) => x.kind === "hit_plate")) {
    const inp = c.input;
    const plates = makePlates(inp.plates);
    const plateMap = new Map(plates.map((p) => [p._id, p]));
    const pigs = makePigs(inp.pigs || []);
    const g = { plates, pigs, booms: [], jets: [], floats: [], parts: [] };
    const sh = new Shell(shellOf(inp.shell));
    applyShellState(sh, inp.shell_state, plateMap);
    let stepFloats = [];
    let allFloats = [];
    let explodeCalls = [];
    let currentTarget = null;
    const mode = inp.explode_mode;
    const hooks = {
      onFloat(text, x, y, color) {
        const rec = { text, x, y, color: [...color] };
        stepFloats.push(rec);
        allFloats.push(rec);
      },
      explode(x, y, d, baseDir, jetN) {
        explodeCalls.push({
          x, y, base_dir: baseDir, jet_n: jetN, d_name: d.name,
          plate_alive: currentTarget ? currentTarget.alive : null,
          plates_alive: g.plates.map((p) => p.alive),
        });
        if (mode === "fan_damage_g") fanDamage(g, x, y, d, baseDir, jetN, hooks);
      },
    };
    const results = [];
    inp.steps.forEach((st, idx) => {
      stepFloats = [];
      explodeCalls = [];
      const boomsBefore = g.booms.length;
      const jetsBefore = g.jets.length;
      for (const pl of g.plates) { pl.ghost = 0; } // oracle 每个 step 的快照基准
      const target = plateMap.get(st.plate);
      currentTarget = target;
      const returned = hitPlate(g, sh, target, st.seg[0], st.seg[1], hooks);
      const actual = {
        plate: st.plate,
        returned,
        shell: shellSnapshot(sh),
        plates: g.plates.map((p) => ({
          id: p._id, alive: p.alive, hits: p.hits, ghost: p.ghost, w: p.w,
          p1: [...p.p1], p2: [...p.p2], hp: p.hp, maxhp: p.maxhp,
          eff_ke: p.effKe(), eff_he: p.effHe(),
        })),
        floats_added: stepFloats,
        booms_added: g.booms.slice(boomsBefore),
        jets_added: g.jets.slice(jetsBefore).map(jetSnapshot),
        explode_calls: explodeCalls,
      };
      close(actual, c.expected.steps[idx], `${c.name}.step[${idx}]`);
      results.push(actual);
    });
    const finalActual = {
      shell: shellSnapshot(sh),
      plates: g.plates.map((p) => ({
        id: p._id, alive: p.alive, hits: p.hits, ghost: p.ghost, w: p.w,
        p1: [...p.p1], p2: [...p.p2], hp: p.hp, maxhp: p.maxhp,
        eff_ke: p.effKe(), eff_he: p.effHe(),
      })),
      pigs: g.pigs.map(pigSnapshot),
      floats_added: allFloats,
      booms: g.booms,
      jets: g.jets.map(jetSnapshot),
    };
    // 注意 final.ghost 在 oracle 里是最后一次 step 后尚未被 draw 递减的值
    close(finalActual, c.expected.final, `${c.name}.final`);
  }
});

test("oracle · fan_damage（6 个场景）", () => {
  for (const c of cases.filter((x) => x.kind === "fan_damage")) {
    const inp = c.input;
    const plates = makePlates(inp.plates);
    const pigs = makePigs(inp.pigs || []);
    const g = { plates, pigs, booms: [], jets: [], floats: [], parts: [] };
    const floatsAdded = [];
    const hooks = { onFloat(text, x, y, color) { floatsAdded.push({ text, x, y, color: [...color] }); } };
    fanDamage(g, inp.x, inp.y, shellOf(inp.shell), inp.base_dir, inp.jet_n, hooks);
    const actual = {
      plates: g.plates.map((p) => ({
        id: p._id, alive: p.alive, hits: p.hits, ghost: p.ghost, w: p.w,
        p1: [...p.p1], p2: [...p.p2], hp: p.hp, maxhp: p.maxhp,
        eff_ke: p.effKe(), eff_he: p.effHe(),
      })),
      pigs: g.pigs.map(pigSnapshot),
      floats_added: floatsAdded,
      jets: g.jets.map(jetSnapshot),
    };
    close(actual, c.expected, c.name);
  }
});

test("oracle · plates_fall（3 个场景）", () => {
  for (const c of cases.filter((x) => x.kind === "plates_fall")) {
    const plates = makePlates(c.input.plates);
    c.input.plates.forEach((pd, i) => {
      if (pd.vy !== undefined) plates[i].vy = pd.vy;
    });
    const snapPlate = (p) => ({ id: p._id, cy: p.cy, vy: p.vy, p1: [...p.p1], p2: [...p.p2], alive: p.alive });
    close(plates.map(snapPlate), c.expected.initial, `${c.name}.initial`);
    c.expected.frames.forEach((f) => {
      platesFall(plates);
      close(plates.map(snapPlate), f.plates, `${c.name}.frame[${f.frame}]`);
    });
  }
});

test("oracle · pig_physics（6 个场景）", () => {
  for (const c of cases.filter((x) => x.kind === "pig_physics")) {
    const inp = c.input;
    const plates = makePlates(inp.plates);
    const plateMap = new Map(plates.map((p) => [p._id, p]));
    const q = inp.pig;
    const pig = new Pig(q.x, q.r, q.y);
    pig.vx = q.vx ?? 0; pig.vy = q.vy ?? 0; pig.alive = q.alive ?? true;
    const pigSnap = (p) => ({ x: p.x, y: p.y, r: p.r, vx: p.vx, vy: p.vy, alive: p.alive });
    const mapSupport = (arr) => arr.map((s) => (s && s._id ? s._id : null));
    const [cy, cpl] = pig.contact(plates);
    const [ax, ay, sup] = pig.contactForces(plates);
    close({
      pig: pigSnap(pig),
      contact: cy === null ? null : [cy, cpl ? cpl._id : null],
      support: pig.support(plates),
      contact_forces: { ax, ay, support: mapSupport(sup) },
    }, c.expected.initial, `${c.name}.initial`);

    const floats = [];
    c.expected.frames.forEach((f) => {
      const before = floats.length;
      pig.physics(plates, floats, null);
      const added = floats.slice(before).map((x) => ({ text: x[0], x: x[1], y: x[2], size: x[3], color: x[4] }));
      close({
        frame: f.frame,
        pig: { x: pig.x, y: pig.y, vx: pig.vx, vy: pig.vy, alive: pig.alive },
        floats_added: added,
      }, f, `${c.name}.frame[${f.frame}]`);
    });
  }
});

test("oracle · level_spawn（2 个默认关）", () => {
  for (const c of cases.filter((x) => x.kind === "level_spawn")) {
    const level = levels.find((l) => l.name === c.input.level.name) || c.input.level;
    const { plates, pigs, ammo } = spawnLevel(level, armors, shells);
    const expected = c.expected;
    assert.equal(expected.name, level.name, c.name);
    assert.equal(expected.counts.plates, plates.length, `${c.name}: plates 数量`);
    assert.equal(expected.counts.pigs, pigs.length, `${c.name}: pigs 数量`);
    assert.equal(expected.counts.era_plates, plates.filter((p) => p.ar.snap).length, `${c.name}: ERA 数量`);
    close(ammo, expected.ammo, `${c.name}.ammo`);
    const totalRounds = Object.values(ammo).reduce((s, v) => s + Math.max(0, v), 0);
    assert.equal(totalRounds, expected.total_rounds, `${c.name}: total_rounds`);

    expected.pigs.forEach((ep, i) => {
      const p = pigs[i];
      close({ i, x: p.x, y: p.y, r: p.r, alive: p.alive, vx: p.vx, vy: p.vy }, ep, `${c.name}.pig[${i}]`);
    });
    expected.plates.forEach((ep, i) => {
      const p = plates[i];
      let hostKind = null, hostIndex = null, hoff = null;
      if (p.host) {
        if (p.host instanceof Plate) {
          hostKind = "plate"; hostIndex = plates.indexOf(p.host); hoff = [...p.hoff];
        } else {
          hostKind = "pig"; hostIndex = pigs.indexOf(p.host); hoff = [...p.hoff];
        }
      }
      close({
        i, cx: p.cx, cy: p.cy, ln: p.ln, t: p.t, ang: p.ang, arn: p.arn, eq: p.eq,
        w: p.w, hp: p.hp, maxhp: p.maxhp, hits: p.hits, alive: p.alive,
        eff_ke: p.effKe(), eff_he: p.effHe(),
        host_kind: hostKind, host_index: hostIndex, hoff,
      }, ep, `${c.name}.plate[${i}]`);
    });
    // era_hosts 是 plates 中 ERA 的摘要；逐项从实际数据重新构造后比较。
    const actualHosts = [];
    plates.forEach((p, idx) => {
      if (!p.ar.snap) return;
      let hostKind = null, hostIndex = null, hoff = null;
      if (p.host) {
        if (p.host instanceof Plate) {
          hostKind = "plate"; hostIndex = plates.indexOf(p.host); hoff = [...p.hoff];
        } else {
          hostKind = "pig"; hostIndex = pigs.indexOf(p.host); hoff = [...p.hoff];
        }
      }
      actualHosts.push({
        plate_index: idx, cx: p.cx, cy: p.cy, ang: p.ang, t: p.t, eq: p.eq, w: p.w,
        eff_ke: p.effKe(), eff_he: p.effHe(), host_kind: hostKind, host_index: hostIndex, hoff,
      });
    });
    close(actualHosts, expected.era_hosts, `${c.name}.era_hosts`);
    const withHost = plates.filter((p) => p.ar.snap && p.host).length;
    assert.equal(withHost, expected.eff_summary.counts.era_plates_with_host, `${c.name}: era with host`);
    assert.equal(plates.filter((p) => p.ar.snap).length - withHost, expected.eff_summary.counts.era_plates_without_host);
    close({ min_eff_ke: Math.min(...plates.map((p) => p.effKe())), max_eff_ke: Math.max(...plates.map((p) => p.effKe())) },
      { min_eff_ke: expected.eff_summary.min_eff_ke, max_eff_ke: expected.eff_summary.max_eff_ke }, `${c.name}.eff_summary`);
  }
});

test("oracle 夹具健康度：126 个用例、校验和与元数据", () => {
  assert.equal(cases.length, fixture.meta.total_cases);
  assert.equal(cases.length, 126);
  assert.equal(fixture.meta.schema_version, 1);
  assert.equal(fixture.meta.upstream.sha256, "34c6f854403d1204e634d495d640909ff627ef8250cc86e576f85262a3659e0e");
  assert.deepEqual(fixture.meta.case_counts, {
    geometry: 51, ricochet: 1, pierce_slow_k: 1, shell_pen: 18, shell_angle: 12,
    shell_launch: 6, hit_plate: 20, fan_damage: 6, plates_fall: 3, pig_physics: 6, level_spawn: 2,
  });
  for (const c of cases) assert.ok(c.name && c.kind && c.expected !== undefined);
});
