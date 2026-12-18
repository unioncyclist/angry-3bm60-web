// 真实浏览器端到端测试：Playwright Core + 本机 Chrome + 仓库自带静态服务器。
// 运行：npm run test:e2e （截图输出到 artifacts/screenshots/）
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = path.join(ROOT, "artifacts", "screenshots");
fs.mkdirSync(SHOTS, { recursive: true });

const PORT = Number(process.env.E2E_PORT || 4399);
const BASE = `http://127.0.0.1:${PORT}/`;
const LEVELS_KEY = "angry3bm60.web.v1.levels";
const BGM_KEY = "angry3bm60.web.v1.bgm";
const FLOAT_LEVEL = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "level-floating-regression.json"), "utf8"));

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].filter(Boolean);
const chromePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!chromePath) {
  console.error("未找到 Chrome/Edge；可用 CHROME_PATH 指定可执行文件。");
  process.exit(2);
}

let server;
const passed = [];
const allErrors = [];

async function waitServer() {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(BASE, { signal: AbortSignal.timeout(1000) });
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error("本地静态服务器未能启动");
}

async function startServer() {
  server = spawn(process.execPath, ["scripts/serve.mjs", String(PORT), "127.0.0.1"], {
    cwd: ROOT, stdio: "ignore", windowsHide: true,
  });
  await waitServer();
}

function attachErrorTracking(page, label) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(`[${label}] pageerror: ${e.stack || e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`[${label}] console.error: ${m.text()}`);
  });
  page.on("requestfailed", (r) => {
    const f = r.failure()?.errorText || "";
    if (!f.includes("ERR_ABORTED")) errors.push(`[${label}] requestfailed: ${r.url()} ${f}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(`[${label}] HTTP ${r.status()}: ${r.url()}`);
  });
  return errors;
}

async function openPage(context, label) {
  const page = await context.newPage();
  const errors = attachErrorTracking(page, label);
  await page.goto(BASE, { waitUntil: "load" });
  await page.waitForFunction(() => window.__appReady === true && window.__app, null, { timeout: 10000 });
  await page.waitForTimeout(180);
  return { page, errors };
}

const shot = async (page, name) => {
  await page.screenshot({ path: path.join(SHOTS, name) });
};
const mode = (page) => page.evaluate(() => window.__app.getMode());
const waitMode = (page, m) => page.waitForFunction((v) => window.__app.getMode() === v, m, { timeout: 6000 });
const byTestId = (page, id) => page.locator(`[data-testid="${id}"]`);

async function stageBox(page) {
  return page.evaluate(() => {
    const r = document.querySelector("#stage").getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
}

/** 逻辑 900×600 坐标 → 客户端像素 */
async function pt(page, lx, ly) {
  const b = await stageBox(page);
  return { x: b.x + (lx * b.w) / 900, y: b.y + (ly * b.h) / 600 };
}

async function dragLogical(page, fromX, fromY, toX, toY, steps = 12) {
  const a = await pt(page, fromX, fromY);
  const b = await pt(page, toX, toY);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.move(b.x, b.y, { steps });
  await page.waitForTimeout(90);
  await page.mouse.up();
}

async function clickLogical(page, x, y) {
  const p = await pt(page, x, y);
  await page.mouse.click(p.x, p.y);
}

async function waitShotSettled(page, timeout = 12000) {
  await page.waitForFunction(() => {
    const g = window.__app.getGame();
    return g && (g.over || g.shell.state === "ready");
  }, null, { timeout });
  await page.waitForTimeout(160);
}

/** 在弹弓上按住弹丸 → 拖到发射方向的反向 pull 点；theta 是发射角（0=向右，-90=向上）。 */
async function launchAtAngle(page, thetaDeg) {
  const rad = (thetaDeg * Math.PI) / 180;
  const pullX = 150 - Math.cos(rad) * 80;
  const pullY = 435 - Math.sin(rad) * 80;
  await dragLogical(page, 150, 435, pullX, pullY);
  await page.waitForFunction(() => window.__app.getGame()?.shell.state === "fly", null, { timeout: 2500 });
}

// ============================================================================
// 场景 A：默认关卡 / 菜单 / 选关 / 信息面板 / 弹种切换 / 真实拖拽射击 / BGM
// ============================================================================
async function scenarioDefault(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const { page, errors } = await openPage(context, "default");
  assert.equal(await mode(page), "menu", "初始应为主菜单");
  assert.match(await page.title(), /愤怒的3BM60/);
  assert.equal(await page.locator('[data-testid="menu-start"]').isVisible(), true);
  assert.equal(await page.locator('[data-testid="menu-editor"]').isVisible(), true);
  assert.equal(await page.evaluate(() => document.querySelector("#stage-world").dataset.renderer), "ready", "真实渲染器应已载入");
  await page.waitForFunction(() => document.documentElement.dataset.bvvdSprite === "ready", null, { timeout: 4000 });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.bvvdSprite), "ready", "BVVD 原图应从 assets/bvvd.png 加载成功");
  assert.ok(await byTestId(page, "menu-start").innerText());
  await shot(page, "01-menu.png");
  passed.push("初始加载：真实渲染器就绪，无 console/page 错误");

  await byTestId(page, "menu-start").click();
  await waitMode(page, "select");
  assert.equal(await byTestId(page, "level-card").count(), 2, "默认应有 2 张关卡卡牌");
  assert.match(await page.locator("#select-meta").innerText(), /共 2 关/);
  await shot(page, "02-select.png");
  passed.push("主菜单 → 选择关卡（2 张默认卡牌）");

  await page.keyboard.press("Escape");
  await waitMode(page, "menu");
  await page.keyboard.press("Enter");
  await waitMode(page, "select");
  passed.push("选关 ESC 返回主菜单；Enter 重新进入选关");

  await page.locator('[data-testid="level-card"][data-level-index="0"]').click();
  await waitMode(page, "play");
  await page.waitForFunction(() => window.__app.getGame() !== null);
  const initial = await page.evaluate(() => {
    const g = window.__app.getGame();
    return {
      shell: g.shell.d.name, state: g.shell.state, ammo: g.ammo, pigs: g.pigs.length,
      plates: g.plates.length, hudLevel: document.querySelector("#hud-level").textContent,
      hudAmmo: document.querySelector("#ammo-total").textContent,
      hudEnemies: document.querySelector("#enemies-left").textContent,
      slots: [...document.querySelectorAll('[data-testid="ammo-slot"]')].map((b) => b.getAttribute("data-shell-name")),
    };
  });
  assert.equal(initial.shell, "M62 shell", "首弹应按弹种表顺序选中 M62 shell");
  assert.equal(initial.state, "ready");
  assert.equal(initial.pigs, 3);
  assert.equal(initial.plates, 35);
  assert.equal(initial.hudLevel, "关卡1");
  assert.equal(initial.hudAmmo, "5");
  assert.equal(initial.hudEnemies, "3");
  assert.deepEqual(initial.slots, ["M62 shell", "M93 shot", "M79 shot", "BR-365K"]);
  await shot(page, "03-play.png");
  passed.push("进入默认关卡 1：35 板 / 3 目标 / 5 发，HUD 与可用弹种正确");

  // 信息面板
  await byTestId(page, "shell-info-btn").click();
  await page.waitForFunction(() => window.__app.getGame()?.infoOpen === true);
  assert.equal(await byTestId(page, "info-panel").isVisible(), true);
  const infoText = await byTestId(page, "info-panel").innerText();
  assert.match(infoText, /M62 shell/);
  assert.match(infoText, /动能穿深/);
  assert.match(infoText, /初速/);
  assert.match(infoText, /装药/);
  assert.match(infoText, /转正角/);
  assert.match(infoText, /爆炸穿深:\s*3\.5 mm/, "APHE 爆炸穿深应显示装药公式值 3.5mm");
  assert.match(infoText, /穿板延时:\s*5 m/, "APHE 详情应显示 5m 穿板延时");
  assert.match(infoText, /穿甲破片:\s*60° · 射程 5 m/, "动能弹详情应显示 60° 破片参数");
  await shot(page, "04-info-panel.png");
  await clickLogical(page, 60, 260); // 点面板外关闭
  await page.waitForFunction(() => window.__app.getGame()?.infoOpen === false);
  assert.equal(await byTestId(page, "info-panel").isVisible(), false);
  passed.push("弹种详情面板：参数卡显示正确；点击面板外关闭");

  // 点击弹种格切换：M93 shot
  const idxM93 = await page.evaluate(() => window.__app.getGame().shells.findIndex((d) => d.name === "M93 shot"));
  await page.locator(`[data-testid="ammo-slot"][data-shell-index="${idxM93}"]`).click();
  await page.waitForFunction(() => window.__app.getGame().shell.d.name === "M93 shot");
  // 数字键 4 → BR-365K（可用弹种顺序中的第 4 个）
  await page.keyboard.press("4");
  await page.waitForFunction(() => window.__app.getGame().shell.d.name === "BR-365K");
  await page.keyboard.press("1");
  await page.waitForFunction(() => window.__app.getGame().shell.d.name === "M62 shell");
  // 滚轮换弹对齐 Pygame：向上滚（deltaY<0）→ e.y=+1 → 可用列表上一发（M62→BR-365K）；
  // 向下滚 → e.y=-1 → 下一发（M62→M93）。
  const c = await pt(page, 500, 260);
  await page.mouse.move(c.x, c.y);
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => window.__app.getGame().shell.d.name === "BR-365K");
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => window.__app.getGame().shell.d.name === "M62 shell");
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => window.__app.getGame().shell.d.name === "M93 shot");
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => window.__app.getGame().shell.d.name === "M62 shell");
  passed.push("弹种切换：底栏点击 / 数字键 / 滚轮（循环可用弹种）均生效");

  // 真实拖拽：θ=-15° 发射 M62；用引擎的确定性同一帧序列，预期击杀 1 个目标
  await page.mouse.move(10, 10);
  await launchAtAngle(page, -15);
  await page.waitForTimeout(360);
  await shot(page, "05-shot-in-flight.png");
  assert.equal(await page.evaluate(() => window.__app.getGame().ammo["M62 shell"]), 0, "松手发射后应扣 1 发");
  // 命中后进入表现层慢放：只缩放主循环时间，固定 60Hz 逻辑不变。
  await page.waitForFunction(() => window.__app.getSlowMo().active === true, null, { timeout: 3000 });
  const slowAtHit = await page.evaluate(() => window.__app.getSlowMo());
  assert.equal(slowAtHit.active, true, "命中装甲/目标后应进入慢放窗口");
  assert.ok(slowAtHit.scale < 1, `慢放中时间倍率应小于 1，实际 ${slowAtHit.scale}`);
  assert.equal(slowAtHit.interpolating, true, "慢放期间应启用 60Hz 帧间插值代理，避免一卡一卡");
  assert.ok(slowAtHit.triggerCount >= 1, "命中事件应触发过慢放");
  await waitShotSettled(page);
  const afterShot = await page.evaluate(() => {
    const g = window.__app.getGame();
    return {
      state: g.shell.state, selected: g.shell.d.name, over: g.over,
      pigs: g.pigs.map((p) => p.alive), ammoTotal: document.querySelector("#ammo-total").textContent,
      enemies: document.querySelector("#enemies-left").textContent,
      floatsSeen: g.floats.map((f) => f[0]),
    };
  });
  assert.deepEqual(afterShot.pigs, [false, false, true], "θ=-15° 首发在 60° 破片 + 5m APHE 延时下应击杀 2 个目标（与引擎离线结果一致）");
  assert.equal(afterShot.over, null);
  assert.equal(afterShot.selected, "M93 shot", "弹尽后自动换到下一个仍有弹的弹种");
  assert.equal(afterShot.ammoTotal, "4");
  assert.equal(afterShot.enemies, "1");
  assert.equal(afterShot.state, "ready");
  await shot(page, "06-after-hit.png");
  passed.push("真实 Pointer 拖拽瞄准 → 松手发射 → 命中后慢放 → 物理击杀 2 目标，弹药 5→4、自动换弹");

  // BGM 开关
  const bgmBefore = await byTestId(page, "bgm-toggle").getAttribute("aria-pressed");
  await byTestId(page, "bgm-toggle").click();
  const bgmAfter = await byTestId(page, "bgm-toggle").getAttribute("aria-pressed");
  assert.notEqual(bgmAfter, bgmBefore);
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), BGM_KEY), bgmAfter === "true" ? "1" : "0");
  await byTestId(page, "bgm-toggle").click();
  assert.equal(await byTestId(page, "bgm-toggle").getAttribute("aria-pressed"), bgmBefore);
  passed.push("BGM 开关：aria-pressed 与 localStorage 持久化同步");

  // 帮助层
  await page.keyboard.press("F1");
  await page.waitForFunction(() => {
    const el = document.querySelector("#shortcut-help");
    return el && !el.hidden;
  });
  assert.equal(await page.locator("#shortcut-help").isVisible(), true);
  await shot(page, "07-shortcut-help.png");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector("#shortcut-help").hidden === true);
  assert.equal(await mode(page), "play", "F1 打开的帮助层 ESC 只关帮助层");
  passed.push("F1 快捷键帮助层可打开，ESC 关闭且不退出战斗");

  await page.keyboard.press("Escape");
  await waitMode(page, "select");
  await page.keyboard.press("Escape");
  await waitMode(page, "menu");
  passed.push("作战 ESC → 选关；再 ESC → 主菜单");

  assert.deepEqual(errors, [], "场景 A 不应有浏览器错误");
  await context.close();
}

// ============================================================================
// 场景 B：编辑器完整流程 → 自建关卡 → 真实鼠标通关 → 重打/下一关 → 持久化
// ============================================================================
async function scenarioEditor(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const { page, errors } = await openPage(context, "editor");
  await byTestId(page, "menu-editor").click();
  await waitMode(page, "edit");
  assert.equal(await byTestId(page, "level-slot").count(), 2);
  assert.match(await byTestId(page, "editor-param").innerText(), /T=100mm/);
  assert.equal(await byTestId(page, "material-chip").count(), 4);
  await shot(page, "08-editor-default.png");
  passed.push("进入编辑器：2 槽位、4 材质、默认 T=100mm");

  // 新建关卡
  await byTestId(page, "new-level-btn").click();
  await page.waitForFunction(() => window.__app.getLevels().length === 3 && window.__app.getCurrentLevelIndex() === 2);
  assert.equal(await byTestId(page, "level-slot").count(), 3);
  let lv = await page.evaluate(() => JSON.parse(JSON.stringify(window.__app.getLevels()[2])));
  assert.equal(lv.name, "新关卡");
  assert.deepEqual(lv.bay, []);
  assert.equal(lv.plates.length, 0);
  assert.equal(lv.pigs.length, 0);
  passed.push("新建关卡：levels 2→3，自动保存并切到空关卡");

  // 画 RHA 板：按当前 T=100
  await page.locator('[data-testid="material-chip"][data-material="轧压均质"]').click();
  await dragLogical(page, 300, 200, 430, 260);
  await page.waitForFunction(() => window.__app.getLevels()[2].plates.length === 1);
  lv = await page.evaluate(() => JSON.parse(JSON.stringify(window.__app.getLevels()[2])));
  let p = lv.plates[0];
  assert.equal(p.arn, "轧压均质");
  assert.equal(p.t, 100);
  // 浏览器 clientX/Y 为小数像素，经舞台缩放换算回逻辑坐标会有 ~1e-5 的舍入
  assert.ok(Math.abs(p.cx - 365) < 1e-3 && Math.abs(p.cy - 230) < 1e-3, `画板中心偏差过大：${p.cx},${p.cy}`);
  assert.ok(Math.abs(p.ln - (Math.hypot(130, 60) + 8)) < 1e-3);
  const degRaw = (Math.atan2(60, 130) * 180) / Math.PI;
  const expectedAng = (((degRaw % 180) + 180) % 180) - 180;
  assert.ok(Math.abs(p.ang - expectedAng) < 1e-3, `画板角度应为 ${expectedAng}，得到 ${p.ang}`);
  assert.ok(p.ang >= -180 && p.ang < 0, `上游角度规范应落在 [-180,0)，得到 ${p.ang}`);
  assert.equal(await page.evaluate(() => window.__app.getEditorState().dirty), true, "画板后应标脏");
  passed.push("拖拽画 RHA 装甲板：中心/长度(+8)/厚度 100/负角规范/标脏 正确");

  // 切木头材质画板，再删除两块板
  await page.locator('[data-testid="material-chip"][data-material="木头"]').click();
  await dragLogical(page, 300, 300, 400, 300);
  await page.waitForFunction(() => window.__app.getLevels()[2].plates.length === 2);
  assert.equal(await page.evaluate(() => window.__app.getLevels()[2].plates[1].arn), "木头");
  await byTestId(page, "tool-erase").click();
  await clickLogical(page, 365, 230);
  await page.waitForFunction(() => window.__app.getLevels()[2].plates.length === 1);
  await clickLogical(page, 350, 300);
  await page.waitForFunction(() => window.__app.getLevels()[2].plates.length === 0);
  passed.push("材质切换（木头）与删除工具：两块板依次删除");

  // 画水平 RHA 宿主，预览并放置爆反（默认 eq=T=100）
  await byTestId(page, "tool-plate").click();
  await page.locator('[data-testid="material-chip"][data-material="轧压均质"]').click();
  await dragLogical(page, 360, 330, 460, 330);
  await page.waitForFunction(() => window.__app.getLevels()[2].plates.length === 1);
  await page.locator('[data-testid="material-chip"][data-material="爆反"]').click();
  const hp = await pt(page, 410, 340);
  await page.mouse.move(hp.x, hp.y);
  await page.waitForFunction(() => window.__app.getEditorState().eraPreview !== null, null, { timeout: 2500 });
  const preview = await page.evaluate(() => window.__app.getEditorState().eraPreview);
  assert.equal(preview.arn, "爆反");
  assert.ok(Math.abs(preview.cx - 410) < 0.2 && Math.abs(preview.cy - 337.5) < 0.2, "ERA 应贴到钢板下方表面");
  await shot(page, "09-editor-era-preview.png");
  await clickLogical(page, 410, 340);
  await page.waitForFunction(() => window.__app.getLevels()[2].plates.length === 2);
  lv = await page.evaluate(() => JSON.parse(JSON.stringify(window.__app.getLevels()[2])));
  const era = lv.plates[1];
  assert.equal(era.arn, "爆反");
  assert.equal(era.t, 50);
  assert.equal(era.ln, 34);
  assert.equal(era.eq, 100, "上游初始 T=100 → 新放 ERA 的 eq=100");
  assert.ok(Math.abs(era.cy - 337.5) < 0.2);
  passed.push("爆反预览 + 点击吸附：贴到 RHA 表面 (cy=337.5)，固定块体 50/ln34，eq=初始 T=100");

  // 删除 ERA 与宿主板
  await byTestId(page, "tool-erase").click();
  await clickLogical(page, 410, 344); // 只落在 ERA 的命中带内
  await page.waitForFunction(() => window.__app.getLevels()[2].plates.length === 1);
  assert.equal(await page.evaluate(() => window.__app.getLevels()[2].plates[0].arn), "轧压均质");
  await clickLogical(page, 410, 330);
  await page.waitForFunction(() => window.__app.getLevels()[2].plates.length === 0);
  passed.push("删除 ERA 时不影响宿主板，再删宿主板 → 空场");

  // BVVD：滚轮调半径 18→20，再放置于 (450,500)
  await byTestId(page, "tool-pig").click();
  const wpt = await pt(page, 450, 300);
  await page.mouse.move(wpt.x, wpt.y);
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => window.__app.getEditorState().r === 20, null, { timeout: 2500 });
  assert.match(await byTestId(page, "editor-param").innerText(), /BVVD半径 r=20/);
  await clickLogical(page, 450, 500);
  await page.waitForFunction(() => window.__app.getLevels()[2].pigs.length === 1);
  lv = await page.evaluate(() => JSON.parse(JSON.stringify(window.__app.getLevels()[2])));
  assert.ok(Math.abs(lv.pigs[0].x - 450) < 1.2 && Math.abs(lv.pigs[0].y - 500) < 1.2);
  assert.equal(lv.pigs[0].r, 20);
  passed.push("BVVD 工具：画布滚轮 r 18→20，点击放置于 (450,500)");

  // 改名：中文、最多 6 字、Enter 确认
  await byTestId(page, "rename-level-btn").click();
  await page.waitForFunction(() => window.__app.getEditorState().renaming === true);
  assert.equal(await byTestId(page, "rename-input").isVisible(), true);
  await byTestId(page, "rename-input").fill("靶场测试");
  await byTestId(page, "rename-input").press("Enter");
  await page.waitForFunction(() => window.__app.getEditorState().renaming === false);
  await page.waitForFunction(() => window.__app.getLevels()[2].name === "靶场测试");
  assert.match(await page.locator('[data-testid="level-slot"][data-level-index="2"]').innerText(), /靶场测试/);
  passed.push("改名输入框：中文「靶场测试」+ Enter 确认，槽位同步更新");

  // 弹药面板：加 2 发 3OF45，删 1 发，悬停 2 秒信息卡，ESC 关闭
  await byTestId(page, "ammo-panel-btn").click();
  await page.waitForFunction(() => window.__app.getEditorState().ammoOpen === true);
  assert.equal(await byTestId(page, "ammo-panel").isVisible(), true);
  assert.equal(await page.locator('[data-testid="ammo-mag-row"]').count(), 54);
  const addRow = page.locator('[data-testid="ammo-mag-row"][data-shell-name="3OF45"]');
  await addRow.scrollIntoViewIfNeeded();
  await addRow.click();
  await page.waitForFunction(() => window.__app.getLevels()[2].bay.length === 1);
  await addRow.click();
  await page.waitForFunction(() => window.__app.getLevels()[2].bay.length === 2);
  assert.deepEqual(await page.evaluate(() => window.__app.getLevels()[2].bay), ["3OF45", "3OF45"]);
  await page.locator('[data-testid="ammo-bay-row"]').first().click();
  await page.waitForFunction(() => window.__app.getLevels()[2].bay.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__app.getLevels()[2].bay), ["3OF45"]);
  const hoverRow = page.locator('[data-testid="ammo-mag-row"][data-shell-name="3BM60"]');
  await hoverRow.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500); // 等滚动稳定，避免滚动事件把悬停计时清零
  const hr = await hoverRow.boundingBox();
  await page.mouse.move(hr.x + 12, hr.y + hr.height / 2);
  await page.mouse.move(hr.x + hr.width / 2, hr.y + hr.height / 2);
  await page.waitForFunction(() => window.__app.getEditorState().hoverShow !== -1, null, { timeout: 4500 });
  assert.equal(await byTestId(page, "ammo-hover-card").isVisible(), true);
  assert.match(await byTestId(page, "ammo-hover-card").innerText(), /3BM60/);
  await shot(page, "10-editor-ammo-panel.png");
  await page.mouse.move(10, 10);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__app.getEditorState().ammoOpen === false);
  assert.equal(await mode(page), "edit", "ESC 先关闭弹药面板，不退出编辑器");
  passed.push("弹药面板：54 行、3OF45 加 2 删 1、悬停 2 秒显示信息卡、ESC 仅关面板");

  // 保存并检查 localStorage
  await byTestId(page, "editor-save").click();
  await page.waitForFunction(() => document.querySelector("#editor-status").dataset.state === "saved");
  assert.match(await byTestId(page, "editor-status").innerText(), /已保存/);
  const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), LEVELS_KEY);
  assert.equal(stored.levels.length, 3);
  assert.equal(stored.levels[2].name, "靶场测试");
  assert.equal(stored.levels[2].bay.length, 1);
  assert.equal(stored.levels[2].pigs.length, 1);
  await shot(page, "11-editor-ready.png");
  passed.push("S 保存 / 保存按钮：localStorage 写入 3 关，自建关名称/弹药/目标正确");

  // 退出编辑器回菜单 → 选关 → 进入自建关卡
  await page.keyboard.press("Escape");
  await waitMode(page, "menu");
  await byTestId(page, "menu-start").click();
  await waitMode(page, "select");
  assert.equal(await byTestId(page, "level-card").count(), 3);
  assert.match(await page.locator('[data-testid="level-card"][data-level-index="2"]').innerText(), /靶场测试/);
  await shot(page, "12-select-with-custom.png");
  await page.locator('[data-testid="level-card"][data-level-index="2"]').click();
  await waitMode(page, "play");
  await page.waitForFunction(() => window.__app.getGame()?.shell.d.name === "3OF45");
  const customStart = await page.evaluate(() => {
    const g = window.__app.getGame();
    return {
      hud: document.querySelector("#play-hud").innerText,
      ammo: g.ammo, pigs: g.pigs.length, plates: g.plates.length,
      shells: [...document.querySelectorAll('[data-testid="ammo-slot"]')].map((b) => b.getAttribute("data-shell-name")),
    };
  });
  assert.match(customStart.hud, /关卡3/);
  assert.match(customStart.hud, /剩余弹药数：1/);
  assert.match(customStart.hud, /剩余bvvd数：1/);
  assert.deepEqual(customStart.ammo, { "3OF45": 1 });
  assert.equal(customStart.pigs, 1);
  assert.equal(customStart.plates, 0);
  assert.deepEqual(customStart.shells, ["3OF45"]);
  await shot(page, "13-custom-level-play.png");
  passed.push("自建关卡在选关出现并进入作战：关卡3 / 1 发 3OF45 / 1 个目标 / 空场");

  // 真实拖拽 θ=0° 水平发射 3OF45，HE 炸死地面目标 → 胜利层
  await launchAtAngle(page, 0);
  await waitShotSettled(page, 8000);
  await page.waitForFunction(() => window.__app.getGame()?.over === "win", null, { timeout: 5000 });
  await page.waitForFunction(() => document.querySelector("#result-overlay").hidden === false);
  assert.equal(await byTestId(page, "result-overlay").isVisible(), true);
  assert.match(await page.locator("#result-title").innerText(), /胜利!\s*BVVD被歼灭/);
  assert.equal(await byTestId(page, "btn-next").isVisible(), true);
  await shot(page, "14-result-win.png");
  passed.push("真实鼠标拖拽通关自建靶场：3OF45 水平发射 → 爆炸击杀 → 胜利结算层");

  // R 重打：恢复弹药和目标
  await page.keyboard.press("r");
  await page.waitForFunction(() => {
    const g = window.__app.getGame();
    return g && g.over === null && g.pigs.length === 1 && g.pigs[0].alive && g.ammo["3OF45"] === 1 && g.shell.state === "ready";
  });
  await page.waitForFunction(() => document.querySelector("#result-overlay").hidden === true);
  assert.equal(await page.locator("#ammo-total").innerText(), "1");
  passed.push("R 重打本关：恢复 1 发弹药、目标复活、结果层关闭");

  // 再次同一发射 → 胜利 → 点击「下一关」循环到关卡 1
  await launchAtAngle(page, 0);
  await waitShotSettled(page, 8000);
  await page.waitForFunction(() => window.__app.getGame()?.over === "win", null, { timeout: 5000 });
  await page.waitForFunction(() => document.querySelector("#result-overlay").hidden === false);
  await byTestId(page, "btn-next").click();
  await page.waitForFunction(() => window.__app.getCurrentLevelIndex() === 0 && window.__app.getGame()?.shell.state === "ready");
  assert.equal(await page.locator("#hud-level").innerText(), "关卡1");
  assert.equal(await page.locator("#ammo-total").innerText(), "5");
  await page.waitForFunction(() => document.querySelector("#result-overlay").hidden === true);
  passed.push("胜利后「下一关」按钮：关卡3→关卡1（取模回绕），重置为新关状态");

  // 刷新后 localStorage 仍在
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => window.__appReady === true && window.__app, null, { timeout: 10000 });
  const afterReload = await page.evaluate(() => {
    const lv = window.__app.getLevels();
    return { count: lv.length, name: lv[2]?.name, bay: lv[2]?.bay, pigs: lv[2]?.pigs?.length, plates: lv[2]?.plates?.length };
  });
  assert.deepEqual(afterReload, { count: 3, name: "靶场测试", bay: ["3OF45"], pigs: 1, plates: 0 });
  passed.push("刷新页面：localStorage 持久化生效，自建关卡仍存在且数据一致");

  // 删关（仅编辑器，至少保留 1 关）
  await byTestId(page, "menu-editor").click();
  await waitMode(page, "edit");
  await page.locator('[data-testid="level-slot"][data-level-index="2"]').click();
  await page.waitForFunction(() => window.__app.getCurrentLevelIndex() === 2);
  await byTestId(page, "delete-level-btn").click();
  await page.waitForFunction(() => window.__app.getLevels().length === 2 && window.__app.getCurrentLevelIndex() === 1);
  const storedAfterDelete = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), LEVELS_KEY);
  assert.equal(storedAfterDelete.levels.length, 2);
  passed.push("删关：删除第 3 关后 levels 3→2，当前索引修正为 1，立即持久化");

  // 移动端/窄屏：完整舞台计时适配、无横向滚动
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(450);
  const mob = await page.evaluate(() => {
    const r = document.querySelector("#stage").getBoundingClientRect();
    return {
      vw: window.innerWidth, vh: window.innerHeight,
      sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight,
      rect: { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom },
      mode: window.__app.getMode(),
    };
  });
  assert.ok(mob.sw <= mob.vw + 1, `窄屏不应横向溢出 scrollWidth=${mob.sw}, vw=${mob.vw}`);
  assert.ok(mob.rect.x >= 0 && mob.rect.right <= mob.vw + 1, "舞台水平完整可见");
  assert.ok(mob.rect.y >= 0 && mob.rect.w > 300 && mob.rect.h > 200, "窄屏舞台应有合理尺寸");
  assert.ok(Math.abs(mob.rect.w / mob.rect.h - 1.5) < 0.03, "舞台保持 3:2 比例");
  await shot(page, "15-mobile-editor.png");
  await page.keyboard.press("Escape");
  await waitMode(page, "menu");
  await shot(page, "16-mobile-menu.png");
  passed.push("390×844 窄屏：无横向溢出，3:2 舞台完整适配，仍可操作 ESC 回菜单");

  assert.deepEqual(errors, [], "场景 B 不应有浏览器错误");
  await context.close();
}

// ============================================================================
// 场景 C：弹舱为空 / 持久化回退 / 攻顶 TOW-2B UI 冒烟
// ============================================================================
async function scenarioEdge(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  // 1) 损坏的存档应回退默认
  await context.addInitScript(() => {
    try {
      if (!sessionStorage.getItem("e2e-init")) {
        localStorage.setItem("angry3bm60.web.v1.levels", "{broken json");
        sessionStorage.setItem("e2e-init", "1");
      }
    } catch { /* ignore */ }
  });
  const { page, errors } = await openPage(context, "edge");
  assert.equal(await page.evaluate(() => window.__app.getLevels().length), 2, "损坏存档应回退默认 2 关");
  passed.push("持久化健壮性：损坏 JSON 回退默认 2 关");

  // 2) 用 localStorage 种子替换为自定义攻顶关卡，刷新后进入
  await page.evaluate(() => {
    const shells = window.__app.data.shells;
    const level = { name: "攻顶验证", shots: 10, shells: null, ammo: null, magazine: [], bay: ["TOW-2B"], plates: [], pigs: [{ x: 470, y: 500, r: 18 }] };
    localStorage.setItem("angry3bm60.web.v1.levels", JSON.stringify({ levels: [level] }));
  });
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => window.__appReady === true && window.__app, null, { timeout: 10000 });
  await byTestId(page, "menu-start").click();
  await waitMode(page, "select");
  assert.equal(await byTestId(page, "level-card").count(), 1);
  await byTestId(page, "level-card").first().click();
  await waitMode(page, "play");
  await page.waitForFunction(() => window.__app.getGame()?.shell.d.name === "TOW-2B");
  assert.equal(await page.evaluate(() => window.__app.getGame().shell.d.top_attack), true);
  // 发射：水平向右完全拉满（θ=0）；导弹速度上限 5px/帧，会在空中持续飞行
  await launchAtAngle(page, 0);
  await page.waitForFunction(() => window.__app.getGame().shell.t >= 8, null, { timeout: 2500 });
  // 鼠标移向弹头前上方，验证制导会跟随鼠标改变 ghead，而不是仅按弹道重力下坠
  const guide = await pt(page, 700, 200);
  await page.mouse.move(guide.x, guide.y);
  await page.waitForFunction(() => window.__app.getGame().shell.t >= 26, null, { timeout: 4000 });
  const guided = await page.evaluate(() => {
    const g = window.__app.getGame();
    return { state: g.shell.state, ghead: g.shell.ghead, top: g.shell.d.top_attack, t: g.shell.t };
  });
  assert.equal(guided.state, "fly");
  assert.equal(guided.top, true);
  assert.ok(guided.ghead < 0, `鼠标在头上方时 ghead 应转为向上：${guided.ghead}`);
  await shot(page, "17-tow2b-guided.png");
  // 再次点击画布空白 → 触发攻顶爆炸（弹 done，附近目标若在扇内则死；这里至少验证 state 转换与特效）
  await clickLogical(page, 650, 250);
  await page.waitForFunction(() => {
    const g = window.__app.getGame();
    return g && g.shell.state !== "fly"; // 被消耗后自动换弹（无弹则 over=lose）；立即 done 可能同帧换弹
  }, null, { timeout: 3000 });
  await page.waitForTimeout(200);
  const after = await page.evaluate(() => {
    const g = window.__app.getGame();
    return { jets: g.jets.length, over: g.over, pigsAlive: g.pigs.map((p) => p.alive) };
  });
  assert.ok(after.jets >= 1 || after.pigsAlive.some((x) => x === false) || after.over === "win", "点击后应产生攻顶射流/击杀/胜利之一");
  await shot(page, "18-tow2b-top-attack.png");
  passed.push("TOW-2B UI：真实发射 + 鼠标前半球制导改变 ghead + 再点画布触发攻顶射流");

  assert.deepEqual(errors, [], "场景 C 不应有浏览器错误");
  await context.close();
}

// ============================================================================
// 场景 D：真实浏览器回归 —— HE（M107）炸塌支架后，装甲不再鬼畜抖动
// ============================================================================
async function scenarioHeStability(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const { page, errors } = await openPage(context, "he-stability");
  await byTestId(page, "menu-start").click();
  await waitMode(page, "select");
  await page.locator('[data-testid="level-card"][data-level-index="1"]').click();
  await waitMode(page, "play");
  // 关卡 2 可用弹种按弹种表序：M456, M392A2, M107, TOW-2A, TOW-2B → 数字键 3 选 M107 (HE)
  await page.keyboard.press("3");
  await page.waitForFunction(() => window.__app.getGame()?.shell.d.name === "M107");
  await launchAtAngle(page, -10);
  await waitShotSettled(page, 8000);
  // 等抖振本应进入稳定循环的窗口（上游旧逻辑此时会以 ~7 帧周期无限 359↔377 弹跳）
  await page.waitForTimeout(2300);
  const series = [];
  for (let i = 0; i < 9; i += 1) {
    series.push(await page.evaluate(() => {
      const g = window.__app.getGame();
      return g.plates.map((p) => (p.alive ? p.cy : null));
    }));
    await page.waitForTimeout(100);
  }
  const alive = series[0].map((v) => v !== null);
  assert.ok(alive.filter(Boolean).length >= 30, "HE 命中后应仍有大部分装甲板存活");
  let maxRange = 0;
  let worst = -1;
  for (let i = 0; i < alive.length; i += 1) {
    if (!alive[i]) continue;
    const ys = series.map((row) => row[i]);
    const range = Math.max(...ys) - Math.min(...ys);
    if (range > maxRange) { maxRange = range; worst = i; }
  }
  assert.ok(maxRange < 1e-6, `HE 命中后仍有装甲板在持续移动：plate[${worst}] 0.8 秒内 y 波动 ${maxRange}`);
  const state = await page.evaluate(() => {
    const g = window.__app.getGame();
    return {
      over: g.over, plate6Alive: g.plates[6].alive, plate6Y: g.plates[6].cy,
      pigsAlive: g.pigs.filter((p) => p.alive).length,
    };
  });
  assert.equal(state.plate6Alive, true, "曾参与循环的板 6 应存活且稳定");
  assert.equal(state.pigsAlive, 3, "该 HE 弹道不应带走任何 BVVD，便于锁定纯装甲稳定性");
  await shot(page, "19-he-stable.png");
  passed.push("HE 抖动回归：真实浏览器中 M107 命中关卡 2 支架后，全部存活装甲板 0.8s 内零位移（修复前板 6 永久 18px 上下弹跳）");
  assert.deepEqual(errors, [], "场景 D 不应有浏览器错误");
  await context.close();
}

// ============================================================================
// 场景 E：真实浏览器回归 —— 用户关卡 3 的 100mm 铸造钢板不再悬空
// ============================================================================
async function readFloatingState(page) {
  return page.evaluate(() => {
    const eng = window.__app.engine;
    const g = window.__app.getGame();
    const segSegDist = eng.segSegDist;
    const corners = (p) => {
      const a = (p.ang * Math.PI) / 180;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const hl = p.ln / 2;
      const hw = p.w / 2;
      return [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]].map(([x, y]) => [
        p.cx + x * ca - y * sa, p.cy + x * sa + y * ca,
      ]);
    };
    const polyDist = (a, b) => {
      let best = Infinity;
      for (let i = 0; i < 4; i += 1) {
        const a1 = a[i];
        const a2 = a[(i + 1) % 4];
        for (let j = 0; j < 4; j += 1) {
          best = Math.min(best, segSegDist(a1, a2, b[j], b[(j + 1) % 4]));
        }
      }
      return best;
    };
    const alive = g.plates.map((p, i) => ({ p, i })).filter(({ p }) => p.alive && !p.ar.snap);
    const polys = new Map(alive.map(({ p, i }) => [i, corners(p)]));
    const floating = [];
    for (const { p, i } of alive) {
      const c = polys.get(i);
      const bottom = Math.max(...c.map((q) => q[1]));
      if (bottom >= 525 - 0.8) continue;
      let nearest = Infinity;
      for (const { i: j } of alive) {
        if (j === i) continue;
        nearest = Math.min(nearest, polyDist(c, polys.get(j)));
      }
      if (nearest > 1.0) floating.push({ i, arn: p.arn, t: p.t, cy: p.cy, nearest });
    }
    return {
      floating,
      ys: g.plates.map((p) => (p.alive ? p.cy : null)),
      alive: g.plates.map((p) => p.alive),
      pigsAlive: g.pigs.filter((p) => p.alive).length,
      selected: g.shell.d.name,
      over: g.over,
      plate2: { arn: g.plates[2].arn, t: g.plates[2].t, cy: g.plates[2].cy, alive: g.plates[2].alive },
    };
  });
}

async function scenarioFloatingPlate(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  await context.addInitScript((level) => {
    try { localStorage.setItem("angry3bm60.web.v1.levels", JSON.stringify({ levels: [level] })); } catch { /* ignore */ }
  }, FLOAT_LEVEL);
  const { page, errors } = await openPage(context, "floating-plate");
  await byTestId(page, "menu-start").click();
  await waitMode(page, "select");
  await page.locator('[data-testid="level-card"][data-level-index="0"]').click();
  await waitMode(page, "play");
  await page.waitForFunction(() => window.__app.getGame()?.shell.d.name === "3OF45");
  // 开局先让重力把原本被“判定有支撑”却几何悬空的板落定
  await page.waitForTimeout(2600);
  const before = await readFloatingState(page);
  assert.deepEqual(before.floating, [], "开局后仍存在真实几何上悬空的板");
  assert.equal(before.plate2.arn, "铸造");
  assert.equal(before.plate2.t, 100);
  assert.equal(before.pigsAlive, 3);
  // 真实拖拽用 3OF45 (HE) 在原先会触发浮空的 θ=-27.5° 发射
  await launchAtAngle(page, -27.5);
  await waitShotSettled(page, 8000);
  await page.waitForTimeout(2300);
  const after1 = await readFloatingState(page);
  assert.deepEqual(after1.floating, [], "HE 命中并稳定后仍存在真实几何上悬空的板");
  await page.waitForTimeout(600);
  const after2 = await readFloatingState(page);
  let maxMove = 0;
  after1.ys.forEach((y, i) => {
    if (y !== null && after2.ys[i] !== null) maxMove = Math.max(maxMove, Math.abs(y - after2.ys[i]));
  });
  assert.ok(maxMove < 1e-6, `HE 命中后仍有存活板在移动：maxMove=${maxMove}`);
  await shot(page, "20-floating-fixed.png");
  passed.push("浮空板回归：真实浏览器载入用户关卡 3；开局与实际发射 3OF45(HE) 后，几何检测均无悬空板，0.6s 内全部存活板零位移");
  assert.deepEqual(errors, [], "场景 E 不应有浏览器错误");
  await context.close();
}

async function main() {
  await startServer();
  const browser = await chromium.launch({
    executablePath: chromePath, headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--mute-audio"],
  });
  try {
    const started = Date.now();
    for (const [name, fn] of [
      ["A 默认关卡与真实射击", scenarioDefault],
      ["B 编辑器 / 自建关卡 / 通关 / 持久化", scenarioEditor],
      ["C 边界与攻顶导弹", scenarioEdge],
      ["D HE 命中后的装甲稳定性回归", scenarioHeStability],
      ["E 浮空钢板回归（用户关卡 3）", scenarioFloatingPlate],
    ]) {
      process.stdout.write(`\n▶ ${name}\n`);
      await fn(browser);
    }
    console.log(`\nE2E PASS：${passed.length} 项检查，用时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
    for (const p of passed) console.log(`  ✓ ${p}`);
    const summary = {
      passed: passed.length, checks: passed, browser: chromePath,
      viewport: "1280x900 + mobile 390x844",
      screenshots: fs.readdirSync(SHOTS).filter((f) => f.endsWith(".png")).sort(),
      generatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(ROOT, "artifacts", "e2e-summary.json"), JSON.stringify(summary, null, 2));
  } finally {
    await browser.close().catch(() => {});
  }
}

try {
  await main();
} catch (err) {
  console.error("\nE2E FAIL：", err && err.stack ? err.stack : err);
  allErrors.push(String(err));
} finally {
  if (server && !server.killed) {
    try { server.kill(); } catch { /* ignore */ }
  }
}
if (allErrors.length) process.exit(1);
