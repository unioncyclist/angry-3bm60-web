import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../src/constants.js";
import { shells, armors, levels, provenance } from "./helpers.mjs";

const KINETIC = new Set(C.KINETIC_TYPES);

test("数据表：字段完整、名称唯一、数值有限", () => {
  const names = new Set();
  for (const d of shells) {
    assert.ok(d.name, "空弹名");
    assert.equal(typeof d.name, "string");
    assert.ok(!names.has(d.name), `重复弹名 ${d.name}`);
    names.add(d.name);
    assert.equal(typeof d.typ, "string");
    assert.ok(d.v0_ms > 0);
    assert.ok(d.spd > 0);
    assert.ok(d.grav >= 0.25 && d.grav <= 1.3);
    assert.ok(Number.isFinite(d.blast));
    assert.ok(d.blast >= 0 && d.blast <= C.BLAST_MAX + 1e-9);
    assert.ok(Array.isArray(d.boom_ang) || d.boom_ang === null);
    assert.ok(Number.isInteger(d.jet_n) && d.jet_n >= 0 && d.jet_n <= 3);
    assert.ok(Array.isArray(d.intro) && d.intro.length >= 1);
    assert.ok(d.trait.startsWith("特性: "));
    assert.ok(Array.isArray(d.color) && d.color.length === 3);
    for (const k of ["pen", "fill", "mass", "jet_pen", "rico", "fuze_mm"]) {
      assert.ok(d[k] === null || Number.isFinite(d[k]), `${d.name}.${k} 非法：${d[k]}`);
    }
    if (d.typ === "HESH") assert.ok(d.fill > 0 && d.boom_ang !== null);
    if (d.guided) assert.ok(["ATGM", "ATGM(TC)", "ATGM-T"].includes(d.typ));
    if (d.top_attack) assert.equal(d.typ, "ATGM-T");
    // 写实毁伤派生字段：全部动能穿甲类有破片射程；14 发带装药穿甲弹有延时和装药拟合穿深。
    assert.equal(d.kinetic, KINETIC.has(d.typ));
    if (d.kinetic) {
      assert.equal(d.frag_range_m, C.FRAG_RANGE_DEFAULT_M);
      assert.equal(d.frag_angle_deg, d.typ === "APCR" ? C.FRAG_ANGLE_APCR_DEG : C.FRAG_ANGLE_DEG);
    } else {
      assert.equal(d.frag_range_m, null);
      assert.equal(d.frag_angle_deg, null);
    }
    const isAphe = d.kinetic && d.fill !== null && d.fill > 0;
    if (isAphe) {
      assert.equal(d.aphe_delay_m, C.APHE_DELAY_DEFAULT_M);
      const expected = Math.round((C.APHE_BOOM_PEN_BASE + C.APHE_BOOM_PEN_FILL_K * d.fill) * 10) / 10;
      assert.ok(Math.abs(d.boom_pen - expected) < 1e-9, `${d.name}: boom_pen=${d.boom_pen}, 期望 ${expected}`);
      const rawBlast = Math.min(
        C.BLAST_MAX_M,
        Math.max(Math.cbrt(d.fill) * C.BLAST_FILL_K, d.jet_pen / 70, C.BLAST_MIN_M),
      ) * C.PX_PER_M;
      assert.ok(
        Math.abs(d.blast - rawBlast * C.APHE_BLAST_MULT) < 1e-6,
        `${d.name}: APHE blast 应翻倍，实际 ${d.blast}，期望 ${rawBlast * C.APHE_BLAST_MULT}`,
      );
    } else {
      assert.equal(d.aphe_delay_m, null);
      assert.equal(d.boom_pen, d.jet_pen || 0);
    }
  }
  for (const [name, a] of Object.entries(armors)) {
    assert.equal(a.name, name);
    assert.ok(Number.isFinite(a.mul));
    assert.ok(Array.isArray(a.color) && a.color.length === 3);
    assert.ok(Number.isInteger(a.hits));
    assert.equal(typeof a.snap, "boolean");
    if (name === "爆反") {
      assert.equal(a.snap, true);
      assert.equal(a.hits, 1);
      assert.equal(a.mul_fixed, 50);
      assert.equal(a.he_pen, 5);
    }
  }
});

test("弹种分类覆盖：54 弹包含 APFSDS / HE / HEAT-FS / HESH / ATGM / ATGM-T", () => {
  const types = new Set(shells.map((d) => d.typ));
  for (const t of ["APFSDS", "APCR", "APDS", "AP", "APC", "APCBC", "APHE", "APHEBC", "HE", "HEAT-FS", "HESH", "ATGM", "ATGM-T"]) {
    assert.ok(types.has(t), `缺少类型 ${t}`);
  }
  assert.equal(shells.filter((d) => d.typ === "ATGM-T").length, 1);
  assert.equal(shells.find((d) => d.typ === "ATGM-T").name, "TOW-2B");
  assert.equal(shells.filter((d) => d.jet_n === 2).length, 4);
  assert.ok(shells.every((d) => d.boom_world === false || d.name === "TOW-2B"));
});

test("写实毁伤数据：40 动能弹有破片字段（APCR 45°、其余 60°），APHE 延时 5m 且杀伤半径翻倍", () => {
  const kinetic = shells.filter((d) => d.kinetic);
  assert.equal(kinetic.length, 40);
  assert.ok(kinetic.every((d) => d.frag_range_m === 5));
  assert.equal(shells.filter((d) => d.typ === "APCR").length, 6);
  assert.ok(shells.filter((d) => d.typ === "APCR").every((d) => d.frag_angle_deg === 45));
  assert.ok(kinetic.filter((d) => d.typ !== "APCR").every((d) => d.frag_angle_deg === 60));
  const aphe = shells.filter((d) => d.aphe_delay_m !== null);
  assert.equal(aphe.length, 14);
  assert.ok(aphe.every((d) => d.aphe_delay_m === 5));
  assert.ok(aphe.every((d) => ["APC", "APHE", "APHEBC", "APCBC"].includes(d.typ) && d.fill > 0));
  const br471 = shells.find((d) => d.name === "BR-471");
  assert.equal(br471.fill, 0.16);
  assert.equal(br471.boom_pen, 5.5);
  assert.equal(br471.jet_pen, 5.5); // 原始上游数值保留，仅 boom_pen 是拟合后的判定值
  assert.ok(Math.abs(br471.blast - 65.14602279827776 * 2) < 1e-6);
  const pzgr = shells.find((d) => d.name === "PzGr 39 (88)");
  assert.equal(pzgr.boom_pen, 3.4);
  assert.ok(Math.abs(pzgr.blast - 48 * 2) < 1e-6);
  const m62 = shells.find((d) => d.name === "M62 shell");
  assert.ok(Math.abs(m62.blast - 48.2487091030687 * 2) < 1e-6);
  const m51 = shells.find((d) => d.name === "M51B1 shot");
  assert.equal(m51.kinetic, true);
  assert.equal(m51.fill, null);
  assert.equal(m51.aphe_delay_m, null);
});

test("默认关卡：2 关、名字与板/目标/弹舱引用均合法", () => {
  assert.equal(levels.length, 2);
  assert.deepEqual(levels.map((l) => l.name), ["猛虎末路", "俄联邦的力量"]);
  const names = new Set(shells.map((d) => d.name));
  for (const lv of levels) {
    assert.ok(Array.isArray(lv.plates) && lv.plates.length > 0);
    assert.ok(Array.isArray(lv.pigs) && lv.pigs.length > 0);
    assert.ok(Array.isArray(lv.bay) && lv.bay.length === 5);
    for (const p of lv.plates) {
      assert.ok(armors[p.arn], `未知装甲 ${p.arn}`);
      assert.ok(p.ln > 0 && p.t > 0);
      assert.ok(Number.isFinite(p.cx) && Number.isFinite(p.cy) && Number.isFinite(p.ang));
      if (p.arn === "爆反") assert.ok(p.eq > 0);
    }
    for (const q of lv.pigs) {
      assert.ok(q.r >= 10 && q.r <= 30);
      assert.ok(Number.isFinite(q.x));
    }
    for (const b of lv.bay) assert.ok(names.has(b), `弹舱引用不存在弹种 ${b}`);
  }
  assert.equal(levels[0].plates.length, 35);
  assert.equal(levels[1].plates.length, 36);
  assert.equal(levels[1].plates.filter((p) => p.arn === "爆反").length, 9);
});

test("来源清单：上游 commit、文件哈希、计数与运行时生成时间解耦", () => {
  assert.equal(provenance.upstream_commit, "00f5e74c6b5cda157c1508a1ac5ea6a222c62a60");
  assert.equal(provenance.counts.shells, shells.length);
  assert.equal(provenance.counts.armors, Object.keys(armors).length);
  assert.equal(provenance.counts.levels, levels.length);
  assert.equal(provenance.upstream_repo, "https://github.com/Neo-tang283/Angry-3bm60");
  for (const f of ["angry3bm60.py", "shells.csv", "armors.csv", "levels.json", "README.md", "LICENSE"]) {
    assert.match(provenance.upstream_files[f], /^[0-9a-f]{64}$/);
  }
});

test("关键换算常量与上游默认值一致", () => {
  assert.equal(C.W, 900);
  assert.equal(C.H, 600);
  assert.equal(C.GROUND, 525);
  assert.deepEqual(C.ANCHOR, [150, 435]);
  assert.equal(C.MAX_DRAG, 80);
  assert.equal(C.G_MULT, 1400);
  assert.equal(C.SLOWMO, 30);
  assert.equal(C.PIG_G, 0.4);
  assert.equal(C.CRUSH_SPD, 9);
  assert.equal(C.JET_RAYS, 36);
  assert.equal(C.JET_T, 40);
  assert.equal(C.JET_GROW, 12);
  assert.equal(C.JET_SEQ_GAP, 10);
  assert.equal(C.BOOM_T, 22);
  assert.equal(C.FRICTION_MU, 0.17);
  assert.equal(C.ERA_LN, 34);
  assert.equal(C.ERA_BODY_MM, 50);
  assert.equal(C.ERA_T_DEFAULT, 30);
  assert.equal(C.MAX_LEVELS, 8);
  // 派生重力：9.81×30×(1/1800)^2×1400
  const expected = 9.81 * 30 * (1 / 1800) ** 2 * 1400;
  assert.ok(Math.abs(C.GRAVITY - expected) < 1e-15);
});
