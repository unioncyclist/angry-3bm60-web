import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));

export const shellsData = readJson("src/data/shells.json");
export const armorsData = readJson("src/data/armors.json");
export const levelsData = readJson("src/data/levels-default.json");
export const provenance = readJson("src/data/provenance.json");

export const shells = shellsData.shells;
export const armors = armorsData.armors;
export const levels = levelsData.levels;
export const shell = (name) => {
  const d = shells.find((s) => s.name === name);
  if (!d) throw new Error(`missing shell ${name}`);
  return structuredClone(d);
};

/** 独立的测试用游戏 g（不自动生成关卡）。 */
export function blankGame(overrides = {}) {
  return {
    plates: [], pigs: [], ammo: {}, booms: [], floats: [], jets: [], frags: [], parts: [],
    hooks: {}, ground: 525, mouse: [900, 300], ...overrides,
  };
}
