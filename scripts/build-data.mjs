// 从上游 CSV/JSON 生成浏览器端只读数据。运行：node scripts/build-data.mjs
// 不修改上游仓库；生成结果带来源（上游 commit 与文件哈希）。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  PX_PER_M, SLOWMO, FPS, G_REAL, SPEED_K, G_MULT, GUIDE_TURN, GUIDE_ACC,
  GUIDE_MAXSP, GUIDE_LIFE, JET_T, JET_GROW, JET_SEQ_GAP, JET_RAYS, BOOM_T,
  MAX_DRAG, POWER_BASE, BLAST_MAX_M, BLAST_FILL_K, BLAST_MIN_M, NUM_SHOTS,
  KINETIC_TYPES, FRAG_ANGLE_DEG, FRAG_ANGLE_APCR_DEG, FRAG_RAYS, FRAG_PEN_RATIO, FRAG_PEN_CAP_MM,
  FRAG_RANGE_DEFAULT_M, APHE_DELAY_DEFAULT_M, APHE_BOOM_PEN_BASE,
  APHE_BOOM_PEN_FILL_K, APHE_BLAST_MULT, FRAG_T,
} from "../src/constants.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UP = path.join(ROOT, "upstream-repo");
const OUT = path.join(ROOT, "src", "data");
fs.mkdirSync(OUT, { recursive: true });

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell.length || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  return rows;
}

const numOrNull = (v) => (v === "" || v === "NULL" ? null : Number(v));
const round = (n) => Number(n.toFixed(6));
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const read = (name) => fs.readFileSync(path.join(UP, name));

const shellColorByType = {
  APFSDS: [120, 220, 255], APCR: [200, 230, 255], HE: [255, 220, 70],
  HESH: [255, 200, 90], HEAT: [190, 90, 255], "HEAT-FS": [190, 90, 255],
  ATGM: [90, 220, 110], "ATGM(TC)": [30, 160, 70], "ATGM-T": [200, 60, 60],
  SAP: [255, 170, 80], APHE: [255, 150, 60], APHEBC: [255, 150, 60],
  APHECBC: [230, 90, 40], APC: [200, 110, 30], APCBC: [200, 110, 30],
  APDS: [170, 200, 230],
};

function buildShells() {
  const csv = parseCsv(read("shells.csv").toString("utf8").replace(/^\uFEFF/, ""));
  const out = [];
  for (const r of csv) {
    if (!r || !r[0] || r[0].startsWith("#") || r[0] === "name") continue;
    const [name, typ, img, v0, pen, fill, mass, jetPen, rico, normalize, fuze, jetN, boomAng, trait, intro] = r;
    const v0Ms = Number(v0);
    const d = {
      name, typ, img,
      v0: `${Number(v0)} m/s`,
      v0_ms: v0Ms,
      pen: numOrNull(pen),
      fill: numOrNull(fill),
      mass: numOrNull(mass),
      jet_pen: numOrNull(jetPen),
      rico: numOrNull(rico),
      normalize: Number(normalize),
      fuze_mm: numOrNull(fuze),
      jet_n: jetN === "" || jetN === "NULL" ? 1 : parseInt(jetN, 10),
      guided: ["ATGM", "ATGM(TC)", "ATGM-T"].includes(typ),
      top_attack: typ === "ATGM-T",
    };
    const fillKg = d.fill || 0;
    let rFan = fillKg ? Math.cbrt(fillKg) * BLAST_FILL_K : 0.0;
    if (d.jet_pen) rFan = Math.max(rFan, d.jet_pen / 70.0, BLAST_MIN_M);
    d.blast = Math.min(BLAST_MAX_M, rFan) * PX_PER_M;
    d.boom_pen = d.jet_pen || 0;
    const ba = (boomAng || "").trim();
    const m = /^(\*?)(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)$/.exec(ba === "NULL" ? "" : ba);
    if (m) {
      d.boom_world = m[1] === "*";
      d.boom_ang = [Number(m[2]), Number(m[3])];
    } else if (d.fill) {
      d.boom_ang = [0, 360];
      d.boom_world = false;
    } else {
      d.boom_ang = null;
      d.boom_world = false;
    }
    // 网页版写实毁伤派生字段（不改上游 CSV）：
    // 全部动能穿甲类每次穿板产生破片；带装药的穿甲弹穿板后按米制延时引爆。
    const isKinetic = KINETIC_TYPES.includes(typ);
    const isAphe = isKinetic && d.fill !== null && d.fill > 0;
    d.kinetic = isKinetic;
    d.frag_range_m = isKinetic ? FRAG_RANGE_DEFAULT_M : null;
    d.frag_angle_deg = isKinetic ? (typ === "APCR" ? FRAG_ANGLE_APCR_DEG : FRAG_ANGLE_DEG) : null;
    d.aphe_delay_m = isAphe ? APHE_DELAY_DEFAULT_M : null;
    if (isAphe) {
      d.boom_pen = Math.round((APHE_BOOM_PEN_BASE + APHE_BOOM_PEN_FILL_K * d.fill) * 10) / 10;
      d.blast *= APHE_BLAST_MULT;
    }
    d.color = shellColorByType[typ] || [200, 200, 200];
    d.trait = `特性: ${trait}`;
    d.trait_raw = trait;
    d.intro = intro.split("|");
    d.spd = (v0Ms * SPEED_K) / (MAX_DRAG * POWER_BASE);
    if (d.guided) d.grav = 0.25;
    else if (d.mass) d.grav = Math.max(0.6, Math.min(1.3, 0.7 + d.mass / 40.0));
    else d.grav = 1.0;
    out.push(d);
  }
  return out;
}

function buildArmors() {
  const csv = parseCsv(read("armors.csv").toString("utf8").replace(/^\uFEFF/, ""));
  const out = {};
  for (const r of csv) {
    if (!r || !r[0] || r[0].startsWith("#") || r[0] === "name") continue;
    const [name, mul, color, hits, snap, kePen, hePen, trait, intro] = r;
    const m = mul.trim();
    const fixed = m.startsWith("*");
    const mulV = Number(m.replace(/^\*/, ""));
    out[name] = {
      name,
      mul: mulV,
      mul_fixed: fixed ? mulV : null,
      color: color.split(",").map(Number),
      hits: parseInt(hits, 10),
      snap: Boolean(Number(snap)),
      ke_pen: numOrNull(kePen),
      he_pen: numOrNull(hePen),
      trait: `特性: ${trait}`,
      intro: intro.split("|"),
    };
  }
  return out;
}

const meta = {
  generated_by: "scripts/build-data.mjs",
  upstream_repo: "https://github.com/Neo-tang283/Angry-3bm60",
  upstream_file: "angry3bm60.py",
  fixed_fps: FPS,
  slowmo: SLOWMO,
  runtime_constants: {
    G_REAL, PX_PER_M, G_MULT, GUIDE_TURN, GUIDE_ACC, GUIDE_MAXSP, GUIDE_LIFE,
    JET_T, JET_GROW, JET_SEQ_GAP, JET_RAYS, BOOM_T, NUM_SHOTS,
    FRAG_ANGLE_DEG, FRAG_ANGLE_APCR_DEG, FRAG_RAYS, FRAG_PEN_RATIO, FRAG_PEN_CAP_MM,
    FRAG_RANGE_DEFAULT_M, APHE_DELAY_DEFAULT_M, APHE_BOOM_PEN_BASE,
    APHE_BOOM_PEN_FILL_K, APHE_BLAST_MULT, FRAG_T,
  },
  gameplay_overrides: {
    kinetic_fragment_fan: "all KINETIC_TYPES, every normal plate penetration, per-shell frag_angle_deg (60deg; APCR stays 45deg)/36 rays, effKe*0.2 cap 30mm, -effHe per destroyed plate, range from frag_range_m",
    aphe: "14 filled kinetic shells: boom_pen=round(2.1+21*fill,0.1), blast*2, delay from first penetration in meters (aphe_delay_m=5), 360deg explosion",
    missile_direction: "non-top-attack missiles use velocity direction for plate detonation; TOW-2B unchanged",
  },
};

const shells = buildShells();
const armors = buildArmors();
const levelsFile = read("levels.json").toString("utf8");
const defaults = JSON.parse(levelsFile);
const files = ["angry3bm60.py", "shells.csv", "armors.csv", "levels.json", "README.md", "LICENSE"];
const sources = Object.fromEntries(files.map((f) => [f, sha256(read(f))]));
let commit = "unknown";
try {
  commit = fs.readFileSync(path.join(UP, ".git", "HEAD"), "utf8").trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    const ref = commit.replace(/^ref:\s*/, "");
    commit = fs.readFileSync(path.join(UP, ".git", ref), "utf8").trim();
  }
} catch { /* optional at runtime */ }

fs.writeFileSync(path.join(OUT, "shells.json"), JSON.stringify({ meta, shells }, null, 1) + "\n");
fs.writeFileSync(path.join(OUT, "armors.json"), JSON.stringify({ meta, armors }, null, 1) + "\n");
fs.writeFileSync(path.join(OUT, "levels-default.json"), JSON.stringify({ ...defaults, meta: { source: "levels.json", count: defaults.levels.length } }, null, 1) + "\n");
fs.writeFileSync(path.join(OUT, "provenance.json"), JSON.stringify({
  ...meta, upstream_commit: commit, upstream_files: sources,
  counts: { shells: shells.length, armors: Object.keys(armors).length, levels: defaults.levels.length },
}, null, 2) + "\n");

console.log(`shells=${shells.length} armors=${Object.keys(armors).length} levels=${defaults.levels.length} commit=${commit}`);
