# 本地测试报告（Round 1–4）

日期：2026-12-15（Asia/Shanghai）；2026-12-19 追加 Round 4“写实毁伤”覆盖与 BVVD 原图
工作目录：`D:\tigerwebgame`  
状态：**Round 1–4 已推送（`5622e80`）；后续命中慢放、平滑插值与调参（APHE 5m 延时/半径×2、60° 破片/APCR 45°）本地测试通过，最新提交见远端 `main`。**

> Round 4 说明：网页默认已启用 [写实毁伤覆盖](realism-rules.md)（APHE 延时/装药公式、动能穿甲破片、非攻顶导弹方向、BVVD 原图）。旧的 20 个 `hit_plate` oracle 用例与 10 个受影响的整局场景现为显式跳过；下文 §3–§8 保留 Round 1–3 历史记录，其中旧的 APHE 引信/导弹法线/无破片/全 12 场景一致等表述不再代表 Round 4 默认。

## 1. 结论

| 检验 | 结果 | 用时 | 说明 |
|---|---:|---:|---|
| `npm test`（Node 内置 runner） | **86 项：84 通过，2 显式跳过** | ~0.8s | Round 4 + 慢放/插值/调参：6 数据 + 11 几何 + 28 引擎 + 12 写实毁伤/事件 + 2 插值 + 17 上游单点组 + 3 整局组 + 7 回归；跳过的 2 项是旧 `hit_plate` 组与旧受影响整局对照 |
| `npm run test:e2e`（真实 Chrome） | **31 / 31 项检查通过** | ~28s | 5 个独立浏览器上下文，0 console error / pageerror / HTTP ≥400 / 请求失败；新增 BVVD `assets/bvvd.png` 加载状态与 APHE 详情新字段断言 |
| 上游 oracle 夹具 | **126 cases（20 个 hit_plate 跳过）** | — | 未受影响的 geometry/ricochet/pierce_slow_k/shell_pen/shell_angle/shell_launch/fan_damage/plates_fall/pig_physics/level_spawn 继续与上游一致 |
| 整局 gameplay oracle | **12 scenarios（2 个 HE 继续跑，10 跳过）** | — | 未改动规则的 `range_HE_theta_0/-15` 仍与上游一致；涉及新规则的 10 个场景按设计退出默认套件 |
| 浏览器截图 | **20 张** | — | `artifacts/screenshots/01…20`，覆盖菜单/选关/作战/信息/帮助/编辑器/弹药/结算/移动端/攻顶/HE 稳定/浮空修复 |

机器可读 E2E 摘要：`artifacts/e2e-summary.json`。

### Round 4 新增与迁移测试

- `tests/realism.test.mjs`（12 项）：动能/APHE 分类与默认值、`rayRectExit` 背面穿出点、60°/36/5m 破片扇（APCR 保持 45°）、木头与 RHA 的 `effHe` 严格阈值和 `rem -= effHe`、APHE 穿板双触发、首次穿板后 5m 实际路径累计与精确起爆点、后续穿板不重置、未穿硬板提前爆、跳弹不爆不启动、非攻顶导弹速度方向 / TOW-2B 固定向下 / HEAT 仍板法线、独立 `g.frags` 18 帧计时、板/BVVD/爆炸/破片四类 `onImpact` 慢放触发事件。
- `tests/interpolate.test.mjs`（2 项）：`snapshotRenderState` / `buildInterpolatedGame` 的 alpha 中点插值、alpha 端点、换壳不插值、新特效出生值、不修改真实引擎对象。
- `tests/data.test.mjs` 更新为校验：40 种动能弹 `frag_range_m=5`；14 发带装药穿甲弹 `aphe_delay_m=1`、`boom_pen=round(2.1+21×fill,0.1)`。
- `tests/parity.test.mjs`：`oracle · hit_plate（20 个场景）` 以 `skip` 理由保留；其余单点 oracle 运行。
- `tests/gameplay-parity.test.mjs`：只跑 `range_HE_*` 两个未受影响的 HE 场景；旧 10 个场景以 `skip` 理由保留。
- `scripts/e2e.mjs`：新增 `document.documentElement.dataset.bvvdSprite === "ready"` 与 APHE 详情面板 `爆炸穿深: 3.5 mm`、`穿板延时: 5 m`、`穿甲破片: 60° · 射程 5 m` 断言；31 项检查仍全过。场景 A 首发在 60° 破片 + 5m APHE 延时 + 半径×2 下击杀目标数由 1 变为 2（期望已按引擎离线结果更新）。
- 命中慢放（2026-12-19 追加）：主循环命中后 `scale=0.35` 持续 900ms（末 220ms 回弹）、160ms 冷却；点击后 E2E 场景 A 断言 `getSlowMo().active`、`scale<1`、`triggerCount>=1`，31 项检查仍全过；引擎新增 `onImpact` 钩子与 1 项单测。
- 慢放平滑（2026-12-19 追加）：`src/interpolate.js` 在相邻 60Hz 逻辑步间做纯渲染插值（shell/plate/pig/特效 age/parts/floats），主循环始终把 `accumulator/STEP_MS` 的代理 game 交给 renderer；E2E 增加 `interpolating === true` 断言；修复 0.35× 慢放只有 ~21 逻辑步/秒的卡顿。单元测试 +2。
- E2E 截图 `01…20` 中 `03-play.png` / `01-menu.png` 已人工确认显示原仓库 BVVD 贴图；`04-info-panel.png` 已确认显示新装药穿深/延时/破片行。

完整规则、公式、阈值与实现位置见 [realism-rules.md](realism-rules.md)。

## 2. 环境

- OS：Windows（PowerShell 7）；Node.js `v22.23.5`；npm `10.9.9`；Git `2.42.0.windows.2`
- Chrome：`C:\Program Files\Google\Chrome\Application\chrome.exe`，`158.0.8127.108`（headless）
- 测试依赖：`playwright-core 1.56.1`（devDependencies，仅驱动本机 Chrome，不下载浏览器；运行时零依赖）
- 上游对照环境：Python `3.12.0`（ABI 匹配 `.oracle-deps` 中的 win_amd64 wheel）+ `pygame 2.6.1`，`SDL_VIDEODRIVER=dummy` / `SDL_AUDIODRIVER=dummy`；不调用上游 `main()`、不初始化 display/mixer
- 上游参考：`Neo-tang283/Angry-3bm60` commit `00f5e74c6b5cda157c1508a1ac5ea6a222c62a60`；`angry3bm60.py` SHA-256 `34c6f854…659e0e`

## 3. 单元 / 数据 / 对照测试明细（`npm test`）

| 文件 | 测试数 | 覆盖要点 |
|---|---:|---|
| `tests/data.test.mjs` | 5 | 54 弹 / 4 甲 / 2 关字段完整性和唯一性；类型覆盖；默认关引用合法；来源 commit/哈希；关键换算常量 |
| `tests/geometry.test.mjs` | 11 | 点-线段最近点、线段距离、线段相交、旋转矩形扫掠命中/未命中/起点在板内、跳弹公式、射线求交 `t>2`、跨 0° 扇形、platePointHit、旋转矩形竖直首次接触位移（SAT）等 |
| `tests/engine.test.mjs` | 28 | 数据换算；穿深距离衰减；减速曲线；重力弹道/导弹前半球转向/加速/极速/自毁/下垂封顶；默认关卡生成；拉弓/取消/扣弹；选弹/滚轮/数字键；动能穿板与冷却；跳弹/未穿；薄板引信；瞬发 HE；36 射线扇形与遮挡；全圆补杀；串联破甲打 ERA+主甲；HEAT 窄扇；HESH 半圆；ERA 动能/瞬发顺序；板坠落；ERA 跟随；BVVD 地面/坠落/砸死/坡度；胜负优先级；特效计时；ERA 吸附（板/BVVD）；编辑器拾取；空弹舱占位与默认字段 |
| `tests/parity.test.mjs` | 17（驱动 **126** 个 fixture cases） | 上游 Python 单点对照：geometry 51、ricochet 1、pierce_slow_k 1、shell_pen 18、shell_angle 12、shell_launch 6、hit_plate 20、fan_damage 6、plates_fall 3、pig_physics 6、level_spawn 2 |
| `tests/gameplay-parity.test.mjs` | 2（驱动 **12** 个整局场景） | 用真实动作重放上游 `handle_play` 更新顺序；严格比较胜负、弹药、选中弹种、每发/总帧数、目标存活与位置、弹丸终态、板存活/受击/材质/角度/宽度/ghost、事件数量与 jet 形状；板 `cy/p1/p2` 与受其影响的贴点飘字坐标因浮空修复豁免逐像素比较 |
| `tests/regressions.test.mjs` | 7 | **HE 抖动 + 浮空板回归**：关卡 2 的 M107 在 4 个曾复现的角度命中后 900+ 帧零位移；静止时 0<gap<8 也贴合真实接触；用户关卡 3（`tests/fixtures/level-floating-regression.json`）开局 300 帧无几何悬空板；3OF45 命中 θ∈{-27.5,-17.5,-2.5} 后无悬空板且 120 帧零位移；锁定板 2↔板 1 竖直接触位移为 null 的根因 |

### 上游对照 fixture（`tests/fixtures/oracle_vectors.json`）

- 生成器：`scripts/oracle_scenarios.py`（SHA-256 `88304f9e…a3c9`）；schema 说明见 `scripts/README-oracle.md`。
- 126 用例，216,459 bytes；SHA-256 `3c465ffa076b6a321b53293890e2304a72cccf2bc3b20cc12dfbe0f269be89a0`。
- 直接运行上游类/函数得到期望值，再用 ESM 端口复算；数值相对容差 `1e-7`。含 21 条 quirks 的机器可读清单。
- 覆盖的关键高风险点：`seg_rect_hit` 起点在扩展板内返回 None；`hit_plate_g` 的固定判定顺序；ERA 动能扣 `worn=150` 后续飞；ERA 瞬发先爆炸后报废；贯穿定位从入射点沿速度外推；AP/APC 无引信 vs 化学弹哑火分支；HESH 85° 不跳弹；tandem 第二股在 start_frame=-10；top-attack `*75-105`；`未穿!` 只在整股没有摧毁任何板时出现；难穿透板遮挡；板 `gap=9` 停住悬空；Pig 顶部接触 `dy>-2` 的符号怪癖；爆反宿主绑定列表顺序；默认关 1 的 9 块 ERA 和 `eq=320`。

### 整局多帧 fixture（`tests/fixtures/gameplay_vectors.json`）

- 生成器：`scripts/gameplay_oracle.py`（SHA-256 `c4f19586…f520f`）；直接复用 oracle 的 headless 上游模块，逐帧复制 `handle_play` 的更新段（不模拟绘制/视觉计时）。
- 12 个场景，165,837 bytes；SHA-256 `087c2bf4e7d8d870bdfc41a303a1c007f10d0a5f9e033d65119c2d4d88bac74f`。
- 包括：默认两关多种角度单发（命中/不中）、L0 三连发、L0 五连发弹尽失败、L1 三连发自动换弹、空场 HE 一发布局胜利（27 帧）、空场 HE 两发失败。
- 修复浮空板之前，JS 重放与上游逐字段一致；修复后板在开局会向下贴到真实接触位置，板的静止 `cy/p1/p2` 与爆炸接触点等有几像素差异；**玩法结果字段**（含每一发 `frames` 与 `frames_total`、目标存活/位置、弹药、胜负、事件数量与 jet 形状参数）仍与上游完全一致，例如：
  - `L0_M62_theta_-15`：50 帧，目标存活 `[false,true,true]`，自动换到 `M93 shot`
  - `L0_five_rapid`：349 帧后 `lose`，目标 `[false,false,true]`
  - `range_HE_theta_0`：27 帧后 `win`，目标全部阵亡

## 4. 真实浏览器 E2E（`npm run test:e2e`）

驱动方式：Playwright Core 启动 headless Chrome，加载 `http://127.0.0.1:4399/`（`scripts/serve.mjs`）；指针/键盘/滚轮全部通过真实浏览器输入 API；不直接调用 `playLevel` 跳过 UI 流程（仅读取 `window.__app` 做断言；攻顶场景用 localStorage 种子准备关卡）。每个上下文监听 console error、pageerror、请求失败、HTTP ≥400。

### 场景 A：默认关卡与真实射击

1. 页面加载：`__appReady=true`、`#stage-world[data-renderer=ready]`（真实 icons/renderer 而不是 fallback）、无错误。
2. 菜单 → 点击「开始作战」→ 选关；2 张默认卡；ESC 回菜单、Enter 再进选关。
3. 进入「猛虎末路」：35 板 / 3 目标 / 5 发；HUD `关卡1 / 5 / 3`；底栏可用弹种 `M62 shell, M93 shot, M79 shot, BR-365K`。
4. 右上角大图标 → 参数卡含名称/动能穿深/初速/装药/转正角等；点面板外画布关闭。
5. 弹种切换：点击 M93 格；数字键 4/1；滚轮向上/向下（与上游 Pygame `e.y` 语义对齐：上滚=上一发、下滚=下一发；M62 上滚绕回 BR-365K）。
6. **真实拖拽发射**：在画布上按住弹弓弹丸 (150,435)，拖到 θ=-15° 对应的拉点，松开；0.36s 截图（飞行/尾迹），最终按引擎确定性结果击杀目标 0、目标存活 `[false,true,true]`；弹药 5→4、自动换到 M93、HUD 同步。
7. BGM 开关：`aria-pressed` 与 localStorage `angry3bm60.web.v1.bgm` 同步；再点恢复。
8. F1 帮助层打开/ESC 关闭且不退出作战；作战 ESC→选关→菜单。

### 场景 B：编辑器 → 自建关卡 → 真实通关 → 持久化

1. 进入编辑器：2 槽位、4 材质、默认 `T=100mm`。
2. 新建关卡：levels 2→3，自动切到空关（name=新关卡、bay=[]、plates=[]、pigs=[]）。
3. 装甲工具 + 材质选择：拖拽画 RHA 板与木头板；核对中心/`ln=拖动距离+8`/厚度/角度规范到 `[-180,0)`；标脏状态 `未保存 · S 保存`。
4. 删除工具依次删除两块板；再画水平 RHA 宿主板。
5. 选「爆反」材质：鼠标移到 (410,340)，`eraPreview` 出现并核对 `cx=410, cy=337.5`；截图；点击成功吸附；新 ERA `t=50, ln=34, eq=100`（初始 T=100）。
6. 删除工具先删 ERA（点击 410,344）保留宿主板，再删宿主板。
7. BVVD 工具：画布上滚轮 `r 18→20`；放置于 (450,500)；参数读出 `BVVD半径 r=20`。
8. 改名：点击「改名」→ 输入 `靶场测试` → Enter；槽位文本更新。
9. 弹药面板：54 行全部渲染；给 3OF45 连加 2 发 → 删 1 发；核对 bay 顺序；悬停 3BM60 满 2 秒显示信息卡；ESC 只关面板不退出编辑。
10. 保存按钮：status → `已保存`；localStorage 中 levels 长度 3、第 3 关 name/bay/pigs 正确。
11. ESC 退出编辑回菜单；再进选关出现第 3 张卡；进入后为 `关卡3 / 剩余弹药数：1 / 剩余bvvd数：1`，仅 3OF45。
12. **真实鼠标拖拽平射 3OF45 → 爆炸击杀唯一目标 → 胜利层**；核对标题「胜利! BVVD被歼灭」、下一关按钮。
13. 按 `R`：目标/弹药/结果层全部重置；再真实平射一次 → 胜利 → 点击「下一关」：关卡 3→1（回绕）且 HUD/弹药恢复。
14. 页面 reload：localStorage 仍保留 3 关及第 3 关全部数据。
15. 进编辑器选第 3 关 → 删关：levels 3→2、索引修正为 1、localStorage 立即更新。
16. 视口改为 390×844：无横向溢出、3:2 舞台完整在视口内、ESC 仍回菜单；保存两张移动端截图。

### 场景 C：边界与攻顶

1. `localStorage` 写入损坏 JSON → 刷新回退默认 2 关。
2. 种子写入只含 TOW-2B/1 目标的关卡；菜单→选关→进入；弹种为 TOW-2B 且 `top_attack=true`。
3. 真实拖拽平射；鼠标移到前上方 (700,200)；等待飞行 26+ 帧，核对状态仍 `fly` 且 `ghead<0`（前半球制导生效）。
4. 在画布空白处再点一次 → 立即攻顶爆炸（产生 jets/或直接击杀/胜利）；0 console/page 错误。

### 场景 D：HE 装甲抖动回归（第二轮修复）

1. 主菜单 → 选关 → 进入默认关卡 2「俄联邦的力量」；数字键 `3` 选中 `M107`（HE）。
2. 真实拖拽按 θ=-10° 发射；等首发结算并自动换弹后，通过 `window.__app.getGame().plates` 采样。
3. 命中后 2.3s（上游旧逻辑此时已进入永久循环）开始，连续 0.8s、每 100ms 采样一次全部存活板的 `cy`：
   最大波动必须 `< 1e-6`；断言板 6 存活、3 个 BVVD 均存活。
4. 结果：**全部存活板 0.8s 内位移为 0**，新截图 `artifacts/screenshots/19-he-stable.png`；0 console/page 错误。

### 场景 E：浮空钢板回归（第三轮，使用用户关卡 3 原始数据）

1. 从用户 Chrome 的 `https://unioncyclist.github.io` localStorage 导出 `angry3bm60.web.v1.levels`，把第 3 关（名称「新关卡」）保存为 `tests/fixtures/level-floating-regression.json`：13 板 / 3 BVVD / 弹舱 `3OF45×3 + M829A3`。
2. E2E 用该关卡数据种子启动真实 Chrome；进入关卡后等待 2.6s，几何检测全部存活板：每块都必须与至少一块其它板（旋转矩形距离 ≤1px）或地面接触。
3. 数字键 `1` 选中 3OF45，按原先会留下浮空板的 θ=-27.5° 真实拖拽发射；命中并稳定 2.3s 后再次做全板几何检测：无悬空板；随后 0.6s 采样所有存活板 `cy` 零位移。截图 `artifacts/screenshots/20-floating-fixed.png`；0 console/page 错误。

### HE 鬼畜抖动 + 100mm 铸造板浮空：根因与统一修复（第二、三轮）

#### A. HE 后装甲鬼畜抖动（`M107` 命中默认关卡 2）

- **复现数据**：默认关卡 2（俄联邦的力量），强制选 `M107` 后以多个角度发射；θ ∈ {-65, -50, -27.5, -10} 出现持续抖动。以 θ=-10° 为例：
  - 命中前板 6：`cx=497, cy=360, ln≈78.7, t=10, ang≈-25.1°`，其上有 3 块 ERA（索引 32/33/35）。
  - 旧逻辑在第 60 帧左右：板 6 `cy=377.302`，唯一候选支撑为铸造板 15（`topEdge().y=376`，接触距离 9.86 < 13，`cp.y >= cy-2`）。本板最低长轴端点约在 y=394，`gap = 376 − 394 ≈ −18`。
  - `platesFall` 旧代码只要 `delta < 8` 就执行 `pl.cy += delta`，把板 6 直接上移到 `cy=359.302`；这一移动反而让板离开支撑板的接触范围，下一帧不再被支撑 → 加速下坠 → 约 7 帧后再次被“吸回” → 无限循环（359.3 ↔ 377.3，周期约 7 帧；ERA 跟随同跳）。这是上游 `angry3bm60.py:1355-1357` 的支撑高度近似 bug，并非渲染抖动。
- 第二轮曾只禁止“负 gap 上吸”达到止抖；第三轮发现同一个 `topEdge()` 支撑近似还会制造浮空板，因此最终由下面的精确接触解算统一替代。

#### B. 100mm 铸造钢板浮空（用户关卡 3）

- **数据**：板 2（100mm 铸造）：`cx=392.66, cy=393.91, ln=58.64, ang=-42.47°, w=10`；板 1（100mm 铸造）：`cx=341.9, cy=437.1, ln=57.6, ang=-40.3°, w=10`。初始时板 2 实际由屋顶长板 3（10mm 铸造，长轴交叉，竖直 drop=0）真实接触托住；板 1 只是旧条件里的**假支撑候选**：
  - 板 2 长轴到板 1 长轴距离 `8.56 < 半厚和+2 = 12`，且 `cp.y >= cy-2` 通过；
  - 旧代码用板 1 `topEdge().y=418.42` 当支撑高度，旧 `gap=4.71` 在 0..8 内；
  - 但两板中心/端点错位：**板 2 纯竖直下落永远无法与板 1 真实矩形接触（SAT 接触位移 = null）**，两块旋转矩形真实间隙约 8.31px。
- **触发**：3OF45 HE 把上方桥接的板 3 炸掉后，板 2 失去真实支撑开始下落；旧代码仍把板 1 当候选，按 topEdge 把板 2 吸到 `cy=398.6`，留下约 5.26px 的真实空隙却 `vy=0` 停住 → 视觉上就是一块 100mm 铸造钢板浮空（周围屋顶板被摧毁后尤其明显）。
- **统一修复**（`src/geometry.js verticalDropToPlate` + `src/engine.js platesFall`）：
  1. 对旋转矩形做 SAT 投影：把板 `a` 向下平移 `t` 后，各分离轴上的投影区间重叠条件给出 `t` 的闭区间；全部轴求交集得到 `[lo,hi]`，无交集/只在负 `t` 接触则返回 `null`，已重叠返回 0。这正是“只竖直平移、不旋转”模型下的真实首次接触位移。
  2. `platesFall` 保留原候选预筛（长轴距门限 + 接触点在下方；用来排除上方的板），再加 `drop = verticalDropToPlate(pl, o)`：`drop===null` 或 `drop≥8` → 本帧不算支撑、继续下落（`vy+=0.4`）；取最小 `drop∈[0,8)` 的候选，向下贴到真实接触位置并 `vy=0`。不再有向上吸附；**静止（`vy=0`）的板若有 0<drop<8 也会向下贴实**（修复旧代码“只在 vy≠0 时贴合”导致的浮空）。
  3. 地面仍沿用“最低长轴端点、6px 捕获”的原规则，但静止时同样向下贴合（低端点距地面 0~6px 即贴地），不再留缝。
- **为什么不是特判**：修复的是支撑判定与接触高度本身——候选支撑必须是竖直下落时真能碰到的面，并且板要落在真实接触位置；不是针对板 2 / 关卡 3 打补丁。
- **有意偏差**：开局时所有“呼吸式”小间隙板会先贴实，因此部分板静止位置与上游有几像素差异（默认 L0 的 5 块、L1 的 7 块；用户关卡 3 的板 2 会沿真实下落路径落到下方支撑）。12 个整局场景的玩法字段仍与上游一致。
- **验证证据**（精确解算器，修复后）：
  - `npm test` 的 126 个上游单点 fixture 全部通过；12 个整局场景的胜负、弹药、每发/总帧数、目标状态、弹丸终态、事件数量与扇形参数一致。
  - 离线几何扫描（判定“既不与其他存活板矩形接触、也不落地”的存活板；排除 ERA）：
    - 无射击静置 600 帧：默认关 1、默认关 2、用户关卡 3 均为 **0 悬空板**，随后 180 帧零位移。
    - 默认两关 × 4 弹种 {M107,3OF45,T152,M456} × 22 个角度 = **176 个爆炸/穿甲单发场景**：0 悬空、0 末帧位移。
    - 用户关卡 3 × {3OF45, M829A3} × 22 个角度 = **44 个场景**：0 悬空、0 移动。
    - 默认关卡 2 的 **80 组随机 2–5 连发序列**：0 悬空、0 移动。
  - 回归测试 7 项（`tests/regressions.test.mjs`）；真实 Chrome E2E 场景 D、E 均通过。

## 5. 已验证的关键行为清单

- 固定 60Hz 步进；重力/初速/穿深衰减/质量弹道系数与上游逐位一致（oracle）。
- 装甲倍率/等效厚度、爆炸等效（木头 ×0.1、ERA ×5）、ERA 首击报废与宿主跟随、板坠落/精确接触支撑（修复抖动与浮空；与上游的差异见 §6）。
- 36 射线扇形、串联股间顺序、全圆遮挡补判、攻顶 `*75-105°`、导弹前半球转向/加速上限/寿命、点击起爆。
- BVVD 动能穿透/跳弹/瞬发爆炸、软组织消耗、砸死、互砸、板托怪癖。
- 编辑器所有入口、阈值与上游一致（20px 才成板、初始 T=100、T≥20 步长 10 否则 1、r ±2 clamp 10–30、ERA 首次吸附 `eq=T`、弹药插入位置取 min(len, global index)、最多 8 关）。
- 静态运行：无 CDN、无外链字体/图片/音频；所有数据 fetch 相对于 `import.meta.url`；页面初始化实际请求全部 200。
- 装甲稳定且不悬空：`platesFall` 用精确竖直接触位移判定支撑，负 gap 不再上吸、假支撑被拒绝、静止小间隙也贴实；7 项回归测试 + 真实浏览器 E2E 场景 D/E 锁定；爆反仍正常跟随宿主稳定停下。

## 6. 尚未自动化 / 已知差异

- **音频听感**：headless 以 `--mute-audio` 运行，已验证开关状态、localStorage 与无异常调用；实际合成音色/BGM 循环需要人工在有声环境试听。音频是占位 WebAudio，不是上游 BGM/音效。
- **输入法组词**：改名支持标准中文输入框并避免上游首键 `UnboundLocalError`，但 E2E 用 `fill` 验证已上屏中文，未用真实 IME 组合事件逐键测试。
- **触屏多指**：实现基于 Pointer Events；E2E 在桌面鼠标 + 移动视口下验证，未做真机触摸手势测试。
- **默认关卡整局通关**：已验证默认关卡真实单发命中与多种整局/多帧结果（含 L0 五发弹尽失败）；未写脚本证明“默认两关都能用真实操作通关”。自建靶场走通了真实通关全链路。
- **有意 UX 差异**：信息面板内点击不关闭（便于滚动/选择文字）；编辑器所有工具都会预计算 hover 高亮（上游仅删除工具高亮）；离开编辑器/隐藏/刷新自动保存 dirty；选关摘要/进度等表现层增强。详见 README 与 `docs/upstream-analysis.md`。
- **有意机制修复**：`platesFall` 改为旋转矩形 SAT 竖直接触位移 + 候选支撑校验（同时修复 HE 后板 6+ERA 永久鬼畜循环与 100mm 铸造板浮空）；板在开局贴到真实接触位置，故静止位置/弹着点可能与上游差几像素。126 单点对照仍全部通过；12 个整局场景的胜负/弹药/帧数/目标/弹丸终态/事件一致，但不再逐像素比较板位置与贴点特效坐标。
- **占位美术**：所有图标/弹丸/BVVD/场景/UI 装饰均为原创 Canvas/CSS 占位实现，不含上游 `pic/` 或 `sound/` 资源；后续轮次替换。

## 7. 复现

```powershell
cd D:\tigerwebgame
npm install
npm test
npm run test:e2e

# 可选：重建上游对照数据（本机默认 python 是 MSYS2，pygame 装给 Windows CPython 3.12）
python scripts/oracle_scenarios.py --check
py -3.12 scripts/gameplay_oracle.py
```

截图在 `artifacts/screenshots/`：

- [01-menu.png](../artifacts/screenshots/01-menu.png) · [02-select.png](../artifacts/screenshots/02-select.png) · [03-play.png](../artifacts/screenshots/03-play.png)
- [04-info-panel.png](../artifacts/screenshots/04-info-panel.png) · [05-shot-in-flight.png](../artifacts/screenshots/05-shot-in-flight.png) · [06-after-hit.png](../artifacts/screenshots/06-after-hit.png)
- [19-he-stable.png](../artifacts/screenshots/19-he-stable.png)（HE 命中后的稳定状态）
- [20-floating-fixed.png](../artifacts/screenshots/20-floating-fixed.png)（用户关卡 3：HE 后无浮空板）
- [08-editor-default.png](../artifacts/screenshots/08-editor-default.png) · [09-editor-era-preview.png](../artifacts/screenshots/09-editor-era-preview.png) · [10-editor-ammo-panel.png](../artifacts/screenshots/10-editor-ammo-panel.png)
- [13-custom-level-play.png](../artifacts/screenshots/13-custom-level-play.png) · [14-result-win.png](../artifacts/screenshots/14-result-win.png) · [17-tow2b-guided.png](../artifacts/screenshots/17-tow2b-guided.png)
- [15-mobile-editor.png](../artifacts/screenshots/15-mobile-editor.png) · [16-mobile-menu.png](../artifacts/screenshots/16-mobile-menu.png)

## 8. 远端状态

- 远端 `origin` 为 `https://github.com/unioncyclist/angry-3bm60-web.git`；`main` 已推送并跟踪 `origin/main`。合并提交 `8a3ca6b` 保留了远端初始 LICENSE 中的 WU HAOYANG 版权与上游 neoC 声明。
- **GitHub Pages 已上线**：<https://unioncyclist.github.io/angry-3bm60-web/>。2026-12-15 推送 `2259d3e`（浮空钢板修复）后，从线上重新请求 `src/engine.js` 已包含 `verticalDropToPlate`；刷新用户 Chrome 的 GitHub Pages 窗口并进入关卡 3，开局结构稳定、无浮空板。
- 站点从仓库根目录的 `main` 分支部署（`.nojekyll`）；没有自定义域名或额外 GitHub Actions 工作流。每次推送到 `main` 后由 GitHub Pages 自动重新构建。
