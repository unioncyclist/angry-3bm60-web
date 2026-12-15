// 关卡与设置持久化：localStorage 读写 + 结构校验 + 默认回退。
// 数据结构：{ levels: LevelObject[] }，每关至少含 plates / pigs 数组。
// 损坏、为空或不是对象时回退到默认关卡；超过 8 关截断；缺失的元字段自动补齐。
// 所有 localStorage 访问都包在 try/catch 里（隐私模式 / 配额满 / 禁用存储时游戏照常运行）。

export const LEVELS_KEY = "angry3bm60.web.v1.levels";
export const BGM_KEY = "angry3bm60.web.v1.bgm";
export const MAX_LEVELS = 8;

const ARMOR_FALLBACK = ["轧压均质", "铸造", "木头", "爆反"];
const DEFAULT_SHOTS = 10;

function getStore() {
  try {
    if (typeof localStorage !== "undefined" && localStorage) return localStorage;
  } catch {
    /* 存储被禁用时静默降级为内存模式 */
  }
  return null;
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** 深拷贝纯 JSON 数据（关卡、默认表都是 JSON 兼容对象）。 */
export function cloneLevels(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizePlate(raw, armorSet) {
  if (!isObj(raw)) return null;
  const cx = Number(raw.cx);
  const cy = Number(raw.cy);
  const ln = Number(raw.ln);
  const t = Number(raw.t);
  if (![cx, cy, ln, t].every(Number.isFinite) || ln <= 0 || t <= 0) return null;
  const angRaw = Number(raw.ang);
  const ang = Number.isFinite(angRaw) ? angRaw : 0;
  const arn = typeof raw.arn === "string" && armorSet.has(raw.arn) ? raw.arn : "轧压均质";
  const out = { cx, cy, ln, t, ang, arn };
  if (raw.eq !== null && raw.eq !== undefined && Number.isFinite(Number(raw.eq))) {
    out.eq = Number(raw.eq);
  }
  return out;
}

function normalizePig(raw) {
  if (!isObj(raw)) return null;
  const x = Number(raw.x);
  const r = Number(raw.r);
  if (!Number.isFinite(x) || !Number.isFinite(r) || r <= 0) return null;
  const out = { x, r };
  if (raw.y !== null && raw.y !== undefined && Number.isFinite(Number(raw.y))) {
    out.y = Number(raw.y);
  }
  return out;
}

/**
 * 校验并补齐单关。缺少 plates / pigs 数组视为损坏，返回 null。
 * @param {unknown} raw
 * @param {number} index 用于缺省名
 * @param {object|null} armors armors.json 的 armors（可省略）
 */
export function normalizeLevel(raw, index = 0, armors = null) {
  if (!isObj(raw) || !Array.isArray(raw.plates) || !Array.isArray(raw.pigs)) return null;
  const armorSet = new Set(
    armors && isObj(armors) && Object.keys(armors).length ? Object.keys(armors) : ARMOR_FALLBACK,
  );
  const rawName = typeof raw.name === "string" ? raw.name.trim() : "";
  const name = rawName ? Array.from(rawName).slice(0, 6).join("") : `关卡${index + 1}`;
  const bay = Array.isArray(raw.bay)
    ? raw.bay.filter((n) => typeof n === "string" && n.length > 0)
    : [];
  const plates = raw.plates.map((p) => normalizePlate(p, armorSet)).filter(Boolean);
  const pigs = raw.pigs.map((q) => normalizePig(q)).filter(Boolean);
  let shots = DEFAULT_SHOTS;
  if (Number.isFinite(Number(raw.shots)) && Number(raw.shots) > 0) shots = Math.trunc(Number(raw.shots));
  return {
    name,
    shots,
    shells: raw.shells === undefined ? null : cloneLevels(raw.shells ?? null),
    ammo: raw.ammo === undefined ? null : cloneLevels(raw.ammo ?? null),
    magazine: Array.isArray(raw.magazine) ? cloneLevels(raw.magazine) : [],
    bay,
    plates,
    pigs,
  };
}

/**
 * 读取关卡：无存档 / JSON 损坏 / levels 非数组或为空 / 全部条目不合法 → 返回默认关卡的深拷贝。
 * 合法条目最多保留 8 关。
 * @param {Array} defaults levels-default.json 的 levels 数组
 * @param {object|null} armors
 */
export function loadLevels(defaults, armors = null) {
  const fallback = () => cloneLevels(Array.isArray(defaults) ? defaults : []);
  const store = getStore();
  if (!store) return fallback();

  let raw = null;
  try {
    raw = store.getItem(LEVELS_KEY);
  } catch {
    return fallback();
  }
  if (raw === null || raw === undefined || raw === "") return fallback();

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback();
  }

  // 契约格式 {levels:[...]}；顺手兼容历史裸数组写法。
  const list = Array.isArray(parsed) ? parsed : isObj(parsed) && Array.isArray(parsed.levels) ? parsed.levels : null;
  if (!list || list.length === 0) return fallback();

  const out = [];
  for (const entry of list.slice(0, MAX_LEVELS)) {
    const lv = normalizeLevel(entry, out.length, armors);
    if (lv) out.push(lv);
  }
  if (out.length === 0) return fallback();
  return out;
}

/** 保存关卡；最多写入 8 关。成功返回 true，失败返回 false（不抛错）。 */
export function saveLevels(levels) {
  const store = getStore();
  if (!store || !Array.isArray(levels) || levels.length === 0) return false;
  try {
    store.setItem(LEVELS_KEY, JSON.stringify({ levels: levels.slice(0, MAX_LEVELS) }));
    return true;
  } catch {
    return false;
  }
}

/** 背景音乐开关：默认开。存 "1" / "0"。 */
export function loadBgm() {
  try {
    const store = getStore();
    if (!store) return true;
    const v = store.getItem(BGM_KEY);
    if (v === null || v === undefined) return true;
    return !(v === "0" || v === "false" || v === "off" || v === '"off"');
  } catch {
    return true;
  }
}

export function saveBgm(on) {
  try {
    const store = getStore();
    if (!store) return false;
    store.setItem(BGM_KEY, on ? "1" : "0");
    return true;
  } catch {
    return false;
  }
}
