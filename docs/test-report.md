# 本地测试报告（Round 1）

日期：2026-12-15（Asia/Shanghai）；含第二轮 HE 装甲抖动热修复
工作目录：`D:\tigerwebgame`  
状态：**本地测试通过；未配置远端、未推送任何内容。**

## 1. 结论

| 检验 | 结果 | 用时 | 说明 |
|---|---:|---:|---|
| `npm test`（Node 内置 runner） | **66 / 66 通过** | ~0.66s | 5 数据 + 10 几何 + 28 引擎 + 17 上游单点对照 + 2 整局多帧对照 + 4 HE 抖动回归 |
| `npm run test:e2e`（真实 Chrome） | **30 / 30 项检查通过** | ~21s | 4 个独立浏览器上下文，0 console error / pageerror / HTTP ≥400 / 请求失败 |
| 上游 oracle 夹具 | **126 cases** | — | 直接执行上游 `angry3bm60.py` headless 得到，文件 SHA-256 `3c465ffa…be89a0` |
| 整局 gameplay oracle | **12 scenarios / 多发射击** | — | 上游 `handle_play` 更新块的集成对照；总帧数、每发帧数、胜负、弹药、板/目标/飘字/射流全部一致 |
| 浏览器截图 | **19 张** | — | `artifacts/screenshots/01…19`，覆盖菜单/选关/作战/信息/帮助/编辑器/弹药/结算/移动端/攻顶/HE 稳定 |

机器可读 E2E 摘要：`artifacts/e2e-summary.json`。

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
| `tests/geometry.test.mjs` | 10 | 点-线段最近点、线段距离、线段相交、旋转矩形扫掠命中/未命中/起点在板内、跳弹公式、射线求交 `t>2`、跨 0° 扇形、platePointHit 等 |
| `tests/engine.test.mjs` | 28 | 数据换算；穿深距离衰减；减速曲线；重力弹道/导弹前半球转向/加速/极速/自毁/下垂封顶；默认关卡生成；拉弓/取消/扣弹；选弹/滚轮/数字键；动能穿板与冷却；跳弹/未穿；薄板引信；瞬发 HE；36 射线扇形与遮挡；全圆补杀；串联破甲打 ERA+主甲；HEAT 窄扇；HESH 半圆；ERA 动能/瞬发顺序；板坠落；ERA 跟随；BVVD 地面/坠落/砸死/坡度；胜负优先级；特效计时；ERA 吸附（板/BVVD）；编辑器拾取；空弹舱占位与默认字段 |
| `tests/parity.test.mjs` | 17（驱动 **126** 个 fixture cases） | 上游 Python 单点对照：geometry 51、ricochet 1、pierce_slow_k 1、shell_pen 18、shell_angle 12、shell_launch 6、hit_plate 20、fan_damage 6、plates_fall 3、pig_physics 6、level_spawn 2 |
| `tests/gameplay-parity.test.mjs` | 2（驱动 **12** 个整局场景） | 用真实动作 `startAim/updateAim/releaseAim/stepGame` 重放上游 `handle_play` 更新顺序；比较每发帧数、总帧数、弹药、胜负、弹丸轨迹终态、每个板与目标、飘字、booms、jets |
| `tests/regressions.test.mjs` | 4 | **HE 装甲抖动回归**：关卡 2 用 M107 在 4 个曾复现的角度命中后 900+ 帧全场零位移；负 gap 不再向上瞬移；正 gap<8 的向下贴合仍生效 |

### 上游对照 fixture（`tests/fixtures/oracle_vectors.json`）

- 生成器：`scripts/oracle_scenarios.py`（SHA-256 `88304f9e…a3c9`）；schema 说明见 `scripts/README-oracle.md`。
- 126 用例，216,459 bytes；SHA-256 `3c465ffa076b6a321b53293890e2304a72cccf2bc3b20cc12dfbe0f269be89a0`。
- 直接运行上游类/函数得到期望值，再用 ESM 端口复算；数值相对容差 `1e-7`。含 21 条 quirks 的机器可读清单。
- 覆盖的关键高风险点：`seg_rect_hit` 起点在扩展板内返回 None；`hit_plate_g` 的固定判定顺序；ERA 动能扣 `worn=150` 后续飞；ERA 瞬发先爆炸后报废；贯穿定位从入射点沿速度外推；AP/APC 无引信 vs 化学弹哑火分支；HESH 85° 不跳弹；tandem 第二股在 start_frame=-10；top-attack `*75-105`；`未穿!` 只在整股没有摧毁任何板时出现；难穿透板遮挡；板 `gap=9` 停住悬空；Pig 顶部接触 `dy>-2` 的符号怪癖；爆反宿主绑定列表顺序；默认关 1 的 9 块 ERA 和 `eq=320`。

### 整局多帧 fixture（`tests/fixtures/gameplay_vectors.json`）

- 生成器：`scripts/gameplay_oracle.py`（SHA-256 `c4f19586…f520f`）；直接复用 oracle 的 headless 上游模块，逐帧复制 `handle_play` 的更新段（不模拟绘制/视觉计时）。
- 12 个场景，165,837 bytes；SHA-256 `087c2bf4e7d8d870bdfc41a303a1c007f10d0a5f9e033d65119c2d4d88bac74f`。
- 包括：默认两关多种角度单发（命中/不中）、L0 三连发、L0 五连发弹尽失败、L1 三连发自动换弹、空场 HE 一发布局胜利（27 帧）、空场 HE 两发失败。
- JS 重放与上游逐字段一致（含每一发的 `frames` 与 `frames_total`），例如：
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

### HE 抖动问题的根因与修复（第二轮）

- **复现数据**：默认关卡 2（俄联邦的力量），强制选 `M107` 后以多个角度发射；θ ∈ {-65, -50, -27.5, -10} 出现持续抖动。以 θ=-10° 为例：
  - 命中前板 6：`cx=497, cy=360, ln≈78.7, t=10, ang≈-25.1°`，其上有 3 块 ERA（索引 32/33/35）。
  - 旧逻辑在第 60 帧左右：板 6 `cy=377.302`，唯一候选支撑为铸造板 15（`topEdge().y=376`，接触距离 9.86 < 13，`cp.y >= cy-2`）。本板最低长轴端点约在 y=394，`gap = 376 − 394 ≈ −18`。
  - `platesFall` 旧代码只要 `delta < 8` 就执行 `pl.cy += delta`，把板 6 直接上移到 `cy=359.302`；这一移动反而让板离开支撑板的接触范围，下一帧不再被支撑 → 加速下坠 → 约 7 帧后再次被“吸回” → 无限循环（359.3 ↔ 377.3，周期约 7 帧；ERA 跟随同跳）。这是上游 `angry3bm60.py:1355-1357` 的支撑高度近似 bug，并非渲染抖动。
- **修复**（`src/engine.js` `platesFall`）：仅当 `0 ≤ delta < 8` 时向下贴合；`delta < 0`（板已在支撑面之下/重叠）时只把 `vy` 归零并停在原地，不再向上弹。`delta ≥ 8` 的原有“停住但不贴合”行为保持不变。
- **为什么不是掩盖症状**：修正的是上移方向本身——下坠中的板永远不应被支撑面向上吸回；正常下落、向下贴合、板-板/板-地支撑和爆反跟随均保留。上游单点/整局对照（126 + 12 场景）仍全部通过，因为被修正的只是上游原先会进入极限环的支路；这是对上游 bug 的有意偏离，已记入 README 差异清单。
- **扫描证据**（离线 JS 引擎，修复后）：
  - 默认关卡 2 的 M107 在 -85°…20° 范围（每 5°）共 22 个角度：**22/22 稳定**。旧代码在更细的 2.5° 网格上有 4 个角度复现（-65/-50/-27.5/-10）；以 θ=-65° 为例，板 6 在末 900 帧里发生 180 次方向翻转。
  - 关卡 1/2 × 弹种 {M107, 3OF45, T152, M456} × 22 个角度 = **176 个爆炸/穿甲单发场景**：静置 1200 帧后全部零位移。
  - 120 组随机的 2–5 连发序列（混合 M107/M456/T152/3OF45/M829A3/M62，角度随机）：**0 组抖动、0 组超时**。
  - E2E 场景 D 在真实 Chrome 中复测通过。

## 5. 已验证的关键行为清单

- 固定 60Hz 步进；重力/初速/穿深衰减/质量弹道系数与上游逐位一致（oracle）。
- 装甲倍率/等效厚度、爆炸等效（木头 ×0.1、ERA ×5）、ERA 首击报废与宿主跟随、板坠落/支撑/悬空怪癖。
- 36 射线扇形、串联股间顺序、全圆遮挡补判、攻顶 `*75-105°`、导弹前半球转向/加速上限/寿命、点击起爆。
- BVVD 动能穿透/跳弹/瞬发爆炸、软组织消耗、砸死、互砸、板托怪癖。
- 编辑器所有入口、阈值与上游一致（20px 才成板、初始 T=100、T≥20 步长 10 否则 1、r ±2 clamp 10–30、ERA 首次吸附 `eq=T`、弹药插入位置取 min(len, global index)、最多 8 关）。
- 静态运行：无 CDN、无外链字体/图片/音频；所有数据 fetch 相对于 `import.meta.url`；页面初始化实际请求全部 200。
- HE 支架坍塌后装甲稳定：`platesFall` 负 gap 不再上吸，修复后的回归测试 + 真实浏览器 E2E 锁定；爆反仍正常跟随宿主稳定停下。

## 6. 尚未自动化 / 已知差异

- **音频听感**：headless 以 `--mute-audio` 运行，已验证开关状态、localStorage 与无异常调用；实际合成音色/BGM 循环需要人工在有声环境试听。音频是占位 WebAudio，不是上游 BGM/音效。
- **输入法组词**：改名支持标准中文输入框并避免上游首键 `UnboundLocalError`，但 E2E 用 `fill` 验证已上屏中文，未用真实 IME 组合事件逐键测试。
- **触屏多指**：实现基于 Pointer Events；E2E 在桌面鼠标 + 移动视口下验证，未做真机触摸手势测试。
- **默认关卡整局通关**：已验证默认关卡真实单发命中与多种整局/多帧结果（含 L0 五发弹尽失败）；未写脚本证明“默认两关都能用真实操作通关”。自建靶场走通了真实通关全链路。
- **有意 UX 差异**：信息面板内点击不关闭（便于滚动/选择文字）；编辑器所有工具都会预计算 hover 高亮（上游仅删除工具高亮）；离开编辑器/隐藏/刷新自动保存 dirty；选关摘要/进度等表现层增强。详见 README 与 `docs/upstream-analysis.md`。
- **有意机制修复**：`platesFall` 不再对负 gap 把板向上吸回（上游 HE 后板 6+ERA 永久鬼畜循环的根因）；其余判定顺序、数值和正常贴合行为保持与上游一致。上游 126 单点 + 12 整局对照仍全部通过。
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
- [08-editor-default.png](../artifacts/screenshots/08-editor-default.png) · [09-editor-era-preview.png](../artifacts/screenshots/09-editor-era-preview.png) · [10-editor-ammo-panel.png](../artifacts/screenshots/10-editor-ammo-panel.png)
- [13-custom-level-play.png](../artifacts/screenshots/13-custom-level-play.png) · [14-result-win.png](../artifacts/screenshots/14-result-win.png) · [17-tow2b-guided.png](../artifacts/screenshots/17-tow2b-guided.png)
- [15-mobile-editor.png](../artifacts/screenshots/15-mobile-editor.png) · [16-mobile-menu.png](../artifacts/screenshots/16-mobile-menu.png)

## 8. 远端状态

- 远端 `origin` 已配置为 `https://github.com/unioncyclist/angry-3bm60-web.git`；`main` 已推送并跟踪 `origin/main`（合并提交 `8a3ca6b`，保留远端初始 LICENSE 中的 WU HAOYANG 版权与上游 neoC 声明）。
- GitHub Pages 尚未开启：检查 `https://api.github.com/repos/unioncyclist/angry-3bm60-web/pages` 与 `https://unioncyclist.github.io/angry-3bm60-web/` 均为 404；没有 GitHub Actions/Pages 自动部署工作流。
- 开启步骤见 README「部署到 GitHub Pages（仓库已推送；Pages 等待开启）」。
