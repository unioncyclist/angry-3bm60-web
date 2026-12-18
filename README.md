# 愤怒的3BM60 · 网页复刻

> 把炮弹装进弹弓，对准 BVVD——用 900×600 的静态网页，复刻上游 [Neo-tang283/Angry-3bm60](https://github.com/Neo-tang283/Angry-3bm60) 的弹弓弹甲物理沙盒。

这是面向 **GitHub Pages（纯静态、零运行时依赖）** 的浏览器移植：保留弹种数据、装甲规则、爆炸/射流判定、板与目标的物理、制导/攻顶和关卡编辑器；**美术与音频大部分仍是占位实现**（仅 BVVD 已换用上游原图 `assets/bvvd.png`），后续轮次再替换。自 2026-12-19 起，网页默认还启用了 [写实毁伤覆盖](docs/realism-rules.md)，部分弹种判定有意偏离上游。代码已推送至 <https://github.com/unioncyclist/angry-3bm60-web>（`main` 跟踪 `origin/main`）；GitHub Pages 已上线：<https://unioncyclist.github.io/angry-3bm60-web/>。

![状态](https://img.shields.io/badge/build-static%20ESM-1f4d5c) ![测试](https://img.shields.io/badge/tests-unit%20%2B%20oracle%20%2B%20e2e-e67814)

## 本地运行

运行时不需要安装依赖、不需要打包。

```powershell
# 方式 A：仓库自带的零依赖静态服务器
node scripts/serve.mjs
# → http://127.0.0.1:4173/

# 方式 B：Python 标准库
python -m http.server 4173
# → http://127.0.0.1:4173/
```

必须通过 HTTP 访问（ES Modules 与 `fetch` 不允许 `file://`）。直接用 `index.html` 双击打开会失败。

## 已保留的玩法

- **作战**：主菜单 → 选关 → 拖拽弹弓瞄准 → 松开发射；弹药显示在底栏，可点击、滚轮或数字键 1–9 换弹；右上角大图标打开完整弹种参数卡。
- **物理与弹道**：固定 60Hz 步进、真实初速/质量换算、距离穿深衰减、重力与质量弹道系数、60 步瞄准预览。
- **装甲与引信**：轧压均质 RHA、铸造、木头、爆反 ERA；倍率厚度、等效/爆炸等效区分、有限受击次数。HE/HEAT 保留上游瞬发；HESH 糊板即爆；**网页默认 APHE 不再用旧 `fuze_mm`**，改为穿板后累计实际路径，走满 **5m**（默认，按弹种数据）自动 360° 起爆；撞上穿不透且未跳弹的板会提前爆（详见 [写实毁伤规则](docs/realism-rules.md)）。
- **穿深与跳弹**：动能穿深扣减、贯穿减速曲线、板/BVVD 两套强制跳弹角、BVVD 软组织消耗穿深并续飞。
- **爆炸**：HE/HEAT/导弹仍是 36 条扇形采样射线、逐层 `(剩余穿深-爆炸等效)/2`、严格 `rem > eff`、同股冻结/股间顺序生效、全圆补判与板遮挡、HE 隔板保护、射流可视化按 `reaches` 截断。**动能穿甲破片**是独立 `g.frags` 机制：非 APCR 的 AP 为 **60°**、**APCR 保持 45°**（每发 `frag_angle_deg` 可调）、固定 36 条、每弹独立射程（默认 5m=150px）、每条破片穿深 `min(被穿板 effKe×0.2,30mm)` 不衰减、`rem > effHe` 整块毁板并 `rem -= effHe` 继续，不套逐层减半，只从板背面真实穿出点沿速度方向喷出。
- **APHE 双触发**：14 种带装药的 APC/APHE/APHEBC/APCBC 每次穿板立即出穿甲破片扇，走满 **5m** 后再来一次 360° 全圆爆炸；爆炸穿深改为装药拟合 `round(2.1+21×fill,0.1) mm`，爆炸半径在原 `fill` 立方根公式基础上 **×2（1.5–2.17m → 3.0–4.34m）**。旧 `hit_plate` oracle 与 10 个旧整局场景已按设计退出默认套件。
- **高级弹种**：串联/三连 `jet_n`、HEAT 窄扇、HESH 半圆、制导 ATGM 的鼠标指向前半球转向/加速/极速/寿命自毁、TOW-2B 飞行中点击攻顶（`*75-105` 向下扇）。**非攻顶导弹命中装甲板不再偏转**，−10°～+10° 扇形中轴取起爆瞬间速度方向（爆反/BVVD/地面本来就是速度方向）；TOW-2B 的 `*75-105` 世界向下扇不变。
- **命中慢放**：炮弹接触装甲板或 BVVD、爆炸/射流/穿甲破片击杀 BVVD 时，主循环以 0.35× 时间缩放推进 0.9s（末 0.22s 线性回弹，触发后 0.16s 冷却）；引擎仍是固定 60Hz 步进，单发弹道与伤害结果不变。慢放/卡顿时用 `src/interpolate.js` 在相邻逻辑步之间按 `accumulator/STEP_MS` 做纯渲染插值，60fps 下平滑补帧，不再一格一格跳。最后一击的结算层会等慢放结束再出现。调试用 `window.__app.getSlowMo()` 可查 `{active, scale, remainingMs, triggerCount, interpolating, alpha}`。
- **板/目标物理**：装甲板无支撑下坠与板间支撑、爆炸炸毁与视觉残留、BVVD 坠落、着地/砸落超速死亡、互砸、库仑摩擦、爆反宿主吸附跟随与宿主死亡连带消失。
- **弹药与关卡生命周期**：`bay` 是唯一弹药来源（重复弹名叠加、未知弹名 `-1` 占位不参与计数）；重开本关恢复全部弹药和板；胜利优先于弹尽失败；空弹舱仍可发射首弹后判负（上游同款边界）。
- **关卡编辑器**：装甲拖拽绘制、材质条、滚轮调 T / BVVD 半径、ERA 表面吸附（含预览与不可放置提示）、BVVD 放置、删除、改名（中文，最多 6 字）、新建/删除/切换关卡槽（最多 8 关）、弹药面板（全部 54 种 / 本关弹舱，增删、独立滚动、悬停 2 秒参数卡）、清空、保存。
- **持久化**：浏览器 `localStorage` 替代桌面版 `levels.json`；修改保存在本机，刷新仍保留，可回到默认数据（清站点数据）。
- **BGM 开关**：全模式常驻右下角；当前用 Web Audio 程序合成占位音效/背景节拍，首次用户手势后解锁。

### 操作一览

| 场景 | 操作 |
|---|---|
| 菜单 | 点击「开始作战」「关卡设计」；`Enter` / `Space` 进入选关；`Esc` 回退 |
| 选关 | 点击卡牌进入；滚轮翻页；`Esc` 回主菜单 |
| 作战 | 在弹弓弹丸上按住并向反方向拖拽（≤80px）→ 松开；拉距 ≤10px 取消 |
| 换弹 | 底部图标点击；滚轮；数字键 `1–9`（按本关可用弹种在弹种表中的顺序） |
| 导弹 | 飞行中移动鼠标指向弹头前方；TOW-2B 飞行中在战场空白处再点一次 = 指令起爆 |
| 信息 | 点右上角当前弹种大图标；点面板外任意处关闭 |
| 结算 | `N` 下一关（仅胜利）；`R` 重打；`Esc` 返回选关 |
| 编辑器 | `1` 装甲 / `2` BVVD / `3` 删除；`S` 保存；`X` 清空本关；`Esc` 先关弹药面板，再退出 |
| 改名 | 「改名」→ 输入（≤6 字）→ `Enter` / 点输入框外确认，`Esc` 取消 |

上游机制规格与源码怪癖见 [docs/upstream-analysis.md](docs/upstream-analysis.md)（当前网页默认的偏离以上线说明为准）；**网页默认规则**见 [docs/realism-rules.md](docs/realism-rules.md)。

## 上游来源与许可

- 上游仓库：<https://github.com/Neo-tang283/Angry-3bm60>
- 参考 commit：`00f5e74c6b5cda157c1508a1ac5ea6a222c62a60`
- 上游许可：MIT，`Copyright (c) 2026 neoC`。本仓库的 [LICENSE](LICENSE) 保留原版权声明；移植代码与数据同属 MIT。
- [src/data/provenance.json](src/data/provenance.json) 记录了 `angry3bm60.py`、`shells.csv`、`armors.csv`、`levels.json` 等文件的 SHA-256。
- `scripts/build-data.mjs` 从上游 CSV/JSON 生成 `src/data/shells.json`、`armors.json`、`levels-default.json`；运行时不再解析 CSV。

### 与桌面版/上游的显式差异

1. **美术/音频**：BVVD 已同步为上游原图 [assets/bvvd.png](assets/bvvd.png)（复制自 `pic/bvvd.png`，MIT），按上游 `int(r×2.2)` 居中、去掉占位靶环与摆动；其余弹种图标、装甲、场景仍为 Canvas 占位，声音仍为 Web Audio 占位；不使用上游 `sound/`。后续轮次替换。
2. **存储**：`levels.json` 是桌面版磁盘文件；网页使用 `localStorage`（带读取校验与默认回退）。
3. **窗口缩放**：上游在非 3:2 窗口下存在画面/输入坐标错位；网页统一按舞台等比缩放并换算逻辑坐标。
4. **改名输入**：上游鼠标点击改名后首次按键可能触发 `UnboundLocalError`；网页使用标准输入法/文本输入，避开该 bug。
5. **保存时机**：上游画板/放置/删除/清空/调参后不自动保存、`Esc` 退出会丢失；网页保留 `S 保存`，并在改名/弹药/新建/删关即时保存、对放置/删除/清空等标脏并支持保存，离开编辑器/隐藏/刷新时自动保存（界面明示「已保存 ✓ / 未保存」）。
6. **窗口/输入实现**：Web 端用 Pointer Events、`requestAnimationFrame` 固定 60Hz 累加器；仿真仍是无 `dt` 的逐帧公式，余量与上游完全一致。
7. **装甲板支撑几何修复（不再抖动/浮空）**：上游 `plates_fall` 用对方 `topEdge()` 高度当支撑面，并且只在 `vy≠0` 时上/下贴合；这会同时造成（a）HE 炸掉支架后板 6 + 3 块 ERA 以约 7 帧周期上下弹跳 18px，（b）判定“有支撑”但真实几何仍隔着 5~8px 的板停在半空。网页版改为对候选支撑求**真实竖直下落首次接触位移**（旋转矩形 SAT 求解）：仅当 `0 ≤ drop < 8`（已接触或一帧内能贴到）才认为被支撑，否则继续下落；落地/正常支撑与爆反跟随不变。因此所有板在开局会先落到真实接触位置，部分板/弹着点与上游逐像素位置会有几像素差异；HE 未受影响场景的 oracle 仍一致（详见测试报告与 [写实毁伤规则](docs/realism-rules.md)）。
8. **写实毁伤默认替换（不再 1:1 上游）**：APHE 穿板后 5m 延时 + 360° 爆炸（杀伤半径翻倍）、全部 40 种动能弹每次穿板破片扇（非 APCR 60°、APCR 45°）、非攻顶导弹方向取速度、BVVD 换上游原图；另有命中慢放与渲染帧间插值。旧 `hit_plate` 20 个 oracle 用例与 10 个整局场景显式退出默认套件；其余未受影响 oracle 保留；新规则由 `tests/realism.test.mjs`、`tests/interpolate.test.mjs` 与 E2E 覆盖。完整公式/阈值/取舍见 [docs/realism-rules.md](docs/realism-rules.md)。

除写实毁伤覆盖外，上游一些不那么符合直觉但确实生效的行为仍被保留并用测试锁定，例如：`normalize` 只显示不参与物理；`Plate.hp` 不参与判定；HE/HEAT/导弹射流是“每条射线各自全额穿深”而非共享预算；空弹舱仍可发射首弹；编辑器新放爆反的等效厚度取当前 `T`（初始 100）。详见分析文档。

## 项目结构

```text
index.html            静态入口（GitHub Pages 根目录）
assets/bvvd.png       同步自上游 pic/bvvd.png 的 BVVD 原图（MIT）
styles.css            舞台与 HUD / 编辑器样式
src/
  constants.js        全部手感常量（逐项对照上游）
  geometry.js         线段/旋转矩形/射线/扇形/背板穿出点几何
  engine.js           弹丸、板、BVVD、爆炸射线、穿甲破片、APHE 计时、坠落、编辑器吸附（纯逻辑）
  interpolate.js      纯渲染帧间插值（60Hz 逻辑步之间的只读代理，慢放平滑补帧）
  data/               生成的数据表与来源哈希
  icons.js            占位弹种图标（Canvas）
  renderer.js         战场/编辑器场景渲染（Canvas）
  main.js             状态机、输入、DOM 覆盖层、60Hz 循环
  storage.js          关卡持久化与校验
  audio.js            Web Audio 占位音效/BGM
scripts/
  build-data.mjs      上游数据 → 网页数据
  serve.mjs           零依赖本地静态服务器
  oracle_scenarios.py 上游 Python 对照向量生成器（开发测试用）
  gameplay_oracle.py  上游整局/多帧运行对照向量生成器（开发测试用）
  e2e.mjs             Playwright 真实浏览器端到端测试
tests/                Node 内置测试运行器（node --test）+ fixtures 对照向量
artifacts/            E2E 测试摘要与真实浏览器截图
docs/                 上游分析、模块契约、测试报告、写实毁伤规则
upstream-repo/        上游参考克隆（.gitignore 排除；不参与静态站点发布）
```

## 测试

运行时零依赖；测试需要安装一次开发依赖（`playwright-core` 仅用于驱动本机 Chrome，不下载浏览器）：

```powershell
npm install
npm test             # 86 个测试（84 通过 + 2 个显式跳过的旧规则对照）：数据校验 + 几何 + 引擎 + 未受影响 oracle + 新写实毁伤/60°破片/插值/慢放事件回归 + 抖动/浮空回归
npm run test:e2e     # 真实浏览器 E2E（Chrome，headless），31 项检查，并生成截图
npm run test:all     # 以上两项一起跑
```

上游对照向量可用以下命令重建（需要 Python 3.10+ 与 `pygame`；可把 pygame 安装在仓库外的隔离目录或 `.oracle-deps`）。第二个生成器模拟上游 `handle_play` 的完整每帧更新顺序，重放多发射击并比较弹道飞行后的最终板/目标/弹药/特效状态：

```powershell
git clone --depth 1 https://github.com/Neo-tang283/Angry-3bm60.git upstream-repo   # 若本地还没有参考克隆
python -m pip install --target .oracle-deps pygame==2.6.1
$env:PYTHONPATH = ".oracle-deps"
python scripts/oracle_scenarios.py
py -3.12 scripts/gameplay_oracle.py   # Windows；其它平台用可加载 pygame 的 python 运行
```

完整测试结果、环境与证据索引见 [docs/test-report.md](docs/test-report.md)；截图在 `artifacts/screenshots/`，机器可读摘要见 `artifacts/e2e-summary.json`。本轮写实毁伤的公式、取舍与新测试索引见 [docs/realism-rules.md](docs/realism-rules.md)。

## 部署到 GitHub Pages（已上线）

站点是仓库根目录的纯静态文件，无构建步骤、无后端：

1. 已完成：远端 `origin` 指向 `https://github.com/unioncyclist/angry-3bm60-web.git`，本地 `main` 已推送并跟踪 `origin/main`。
2. 已完成：仓库 `Settings → Pages → Build and deployment` 使用 `Deploy from a branch`、分支 `main`、目录 `/ (root)`；`.nojekyll` 已提供。
3. 在线地址：<https://unioncyclist.github.io/angry-3bm60-web/>（所有资源用相对路径请求；`localStorage` 按站点 origin 隔离）。每次推送 `main` 后由 GitHub Pages 自动重新构建。

2026-12-15 已确认：`2259d3e` 推送后线上 `src/engine.js` 包含 `verticalDropToPlate`，GitHub Pages 实际页面加载新代码并在关卡 3 验证无浮空板。没有额外 GitHub Actions 工作流或自定义域名。

## 下一轮

- 用正式美术资源替换占位弹种图标、装甲材质、场景与界面装饰（BVVD 已同步上游原图）；音频按许可替换/补齐真实 BGM 与音效。
- 对照上游截屏做视觉细调；补更多自动通关回放与极端场景回归。
- 继续在线上地址 <https://unioncyclist.github.io/angry-3bm60-web/> 验证；替换正式美术/音频后再发一次版本。
