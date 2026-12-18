# 网页版“写实毁伤”覆盖规则

日期：2026-12-19。状态：**已实现并直接替换网页默认玩法**。  
上游源码事实仍见 [upstream-analysis.md](upstream-analysis.md)；网页版从这里开始有意不再与上游 1:1。

## 1. 动能弹穿甲破片

- 范围：全部 **40 种**动能穿甲类型 `KINETIC_TYPES`：AP、APBC、APC、APHE、APHEBC、APCBC、APCR、APDS、APFSDS。
- 触发：每穿透一块 **RHA / 铸造 / 木头**普通板就触发一次；多穿多触发。命中爆反走原 ERA 专用分支，不触发；命中 BVVD 不算击穿板。
- 起点：用 `rayRectExit` 求射线与**板实际矩形**的背面穿出点（不是 expanded 命中点）。
- 中轴：穿板瞬间的弹体速度方向 `atan2(uy, ux)`。
- 扇形：总角按弹种字段 `frag_angle_deg`：非 APCR 动能弹 **60°**、**APCR 保持 45°**；固定 **36 条**射线（`FRAG_RAYS`），独立特效 `g.frags`，不写入 HE/HEAT 的 `g.jets`。
- 每条破片穿深：`min(该被穿板 effKe × 0.2, 30mm)`；该扇内所有破片同值；不随距离衰减；每条射线独立。
- 射程：每发动能弹 `frag_range_m`，当前全部默认 **5m = 150px**；逐弹可在数据中调。
- 命中板：统一按 `effHe` 门槛，`剩余穿深 > effHe` 才整块毁板并继续飞，同时 `剩余穿深 -= effHe`；否则停在板前。同股冻结、扇形算完统一删板。不沿用 HE/HEAT 射流的逐层减半。
- 命中 BVVD：沿用 9px 射线杀伤带（与 HEAT 相同）。
- 视觉：细亮线 + 尖端碎片，按 `reaches` 截断，寿命 `FRAG_T=18` 帧；不显示“未穿!”飘字。
- 平衡提示：60°（APCR 45°）、36 条、不衰减、5m 射程下扇内软目标基本无死角；射程是主要平衡杠杆。

实现：[src/engine.js](../src/engine.js) 的 `fragmentFanDamage`、`spawnKineticFragmentFan`、`hitPlate`；[src/geometry.js](../src/geometry.js) 的 `rayRectExit`；[src/renderer.js](../src/renderer.js) 的 `drawFrag`。

## 2. APHE 穿板延时爆炸

适用：19 种传统全口径穿甲弹里 **14 种带装药**的 APC / APHE / APHEBC / APCBC。

- 新爆炸穿深：`boom_pen = round(2.1 + 21 × fill[kg], 0.1) mm`；仅替换这 14 发的判定值 `boom_pen`，上游原始 `jet_pen` 保留用于来源/旧单点向量，不参与 APHE 新爆炸。范围 2.4–5.5mm。
- 半径：在上游由 `fill` 派生的 `blast` 基础上 **×2（`APHE_BLAST_MULT=2`）**：45–65.15px → **90–130.29px（3.0–4.34m）**；不改其他弹种。
- 延时：每发新增 `aphe_delay_m`，当前全部 **5m = 150px**；旧 `fuz` 对 APHE 置 `null`，不再按毫米扣减。
- 计时：从**首次击穿普通板**（RHA/铸造/木头）开始，累计实际飞行路径（`hypot(x-px,y-py)`）；后续击穿不重置。走满的当帧在轨迹上线性插值得到精确起爆点；用当前速度方向作全圆扇形的基准（全圆基准不影响结果）。
- 提前引爆：撞上未穿透且未跳弹的板时，在接触点起爆。跳弹不爆且不启动计时。
- 命中 BVVD：按动能穿过去（速度×0.75、`worn += 18×r/18`、扣软组织），不引爆、不启动计时；已启动的计时继续。
- 落地/出界：沿用现状，按速度方向起爆（未穿板也爆）。
- 命中爆反：ERA 专用分支，扣 `worn`、消耗 ERA、继续飞，不触发计时、不触发穿甲破片。
- 两个事件：每次普通击穿都立即产生上面的穿甲破片扇（非 APCR 60° / APCR 45°）；走满 5m 后再产生 **360° 全圆**爆炸（沿用 `fanDamage` 全圆规则，穿深取新公式值）。
- 旧引信 `fuze_mm` 仍对 HE/HEAT 瞬时生效，但不再驱动 APHE。

实现：`src/engine.js` 的 `isApheShell`、`apheDelayPx`、`Shell` 的 `apheTimerActive/penTravel/apheDelayPx`、`stepGame` 的计时检查、`hitPlate` 的穿透/未穿/跳弹分支。数据由 [scripts/build-data.mjs](../scripts/build-data.mjs) 生成。

## 3. 非攻顶导弹方向

- 除 TOW-2B（`top_attack=true`）外，所有导弹命中装甲板的瞬发爆炸扇形中轴取**起爆瞬间速度方向 `atan2(vy,vx)`**，不再取板内法线；扇形宽度仍为各弹原有 −10°～+10°。
- 爆反/BVVD/地面/出界/制导寿命到期本来就用速度方向，保持一致。
- 串联导弹两股都由同一个 `baseDir` 驱动；每集团仍独立全额判定。
- TOW-2B 保持 `boom_world=true`、`boom_ang=[75,105]`、基准 0；命中板/手动起爆都不变。
- HE、HEAT-FS、HESH 等非导弹弹种命中板仍取板内法线，不受本条影响。

## 4. BVVD 原仓库贴图

- 资源：`assets/bvvd.png`，复制自上游 `upstream-repo/pic/bvvd.png`（192×192，MIT，Copyright (c) 2026 neoC）。
- 作战、编辑器、菜单/选关预览全部出现 BVVD 的位置统一：按上游 `int(r×2.2)` 正方形居中绘制，去掉占位靶环、呼吸、摆动；命中圆仍取圆心 `(x,y)`、半径 `r`。
- 图片异步加载；加载前/失败回退旧占位靶标。加载成功后清空静态背景层缓存，让菜单/选关也换图。主题/背景中的 `muted` 透明度保持。
- 其他弹种图标、装甲、爆炸、声音仍是本作占位实现；只有 BVVD 同步了上游美术。

实现：`src/renderer.js` 的 `getBvvdSprite`、`drawPig`（回退 `drawPigPlaceholder`）。  
许可：上游 MIT 原文在 [LICENSE](../LICENSE)。

## 5. 数据字段与 UI

生成数据 `src/data/shells.json` 每个弹新增：

| 字段 | 含义 |
|---|---|
| `kinetic` | 是否属于 40 种动能穿甲类型 |
| `frag_range_m` | 动能弹破片射程（米，当前 5）；非动能为 null |
| `frag_angle_deg` | 动能弹破片扇形总角：APCR 45，其余 60；非动能为 null |
| `aphe_delay_m` | APHE 穿板延时（米，当前 5）；非 APHE 为 null |
| `boom_pen` | APHE 为装药拟合并四舍五入到 0.1mm 的新爆炸穿深；其他弹维持 `jet_pen \|\| 0` |

`provenance.json` 的 `meta.gameplay_overrides` 记录三类覆盖。详情面板显示新的爆炸穿深、`穿板延时`、`穿甲破片: 60°（APCR 45°） · 射程 5 m · 穿深≤30 mm`；旧 `引信灵敏度` 对 APHE 不再显示。

## 6. 测试取舍

- 旧 `tests/parity.test.mjs` 的 `hit_plate` 组（20 用例）显式跳过并保留：它锁的是旧 APHE 引信/导弹方向/无破片规则。
- 旧 `tests/gameplay-parity.test.mjs` 的 10 个涉及新规则的整局场景显式跳过；2 个 `range_HE_*` 场景（HE 未改动）继续与上游一致。
- 其余未受影响 oracle/整局对照照常运行：geometry、ricochet、pierce_slow_k、shell_pen、shell_angle、shell_launch、fan_damage、plates_fall、pig_physics、level_spawn。
- `tests/realism.test.mjs` 12 项：背板穿出点、60°/36/5m 破片扇、APCR 保持 45°、effHe 严格阈值与 `rem -= effHe`、APHE 双触发、5m 路径累计/精确起爆点、不重置/硬碰撞/跳弹、导弹方向、独立视觉计时、`onImpact` 事件钩子。
- `tests/interpolate.test.mjs` 2 项：`snapshotRenderState` + `buildInterpolatedGame` 在两次 60Hz 逻辑步之间按 alpha 线性插值；alpha=0/1 端点、换壳不插值、新特效从出生值补帧、不修改真实引擎对象。
- E2E 增补 `document.documentElement.dataset.bvvdSprite === "ready"`、详情面板新字段断言与真实射击的慢放窗口断言（`getSlowMo().active` / `scale < 1` / `interpolating === true` / `triggerCount`）。

## 7. 命中慢放（表现层）

- 触发：引擎的 `hooks.onImpact(ev)` 会在以下事件报告：`hitPlate` 的任意板接触（含跳弹/穿甲/未穿）、BVVD 直接接触、`fanDamage` 爆炸/射流击杀、`fragmentFanDamage` 穿甲破片击杀。命中装甲板但未击杀也会触发。
- 主循环：`accumulator += dt × scale`，之后仍以固定 `STEP_MS` 调用 `engine.stepGame`/`stepEffects`；引擎内没有任何基于 dt 的玩法公式，因此单发弹道、伤害、帧数结果不受影响。
- 平滑补帧：每步 `stepGame` 前 `snapshotRenderState(g)`，步后 `renderFrameGame = buildInterpolatedGame(g, prev, accumulator/STEP_MS)`，`draw()` 把只读插值代理交给 renderer；壳体位置/尾迹、板几何、BVVD、jets/frags/booms 年龄、粒子、飘字都在相邻 60Hz 步之间线性插值。彻底消除了 0.35× 慢放只有 ~21 逻辑步/秒造成的卡顿。渲染代理不写回真实状态，换弹/ready/done 不插值。
- 默认手感：`HIT_SLOWMO_SCALE=0.35`、持续 `HIT_SLOWMO_MS=900`、末 `220ms` 线性从 0.35 回到 1；触发后额外 `160ms` 冷却，期间重复 impact 不会重启慢放。
- 视觉反馈：`#stage-world[data-slowmo="true"]` 存在；慢放结束置回 false。无额外横幅/遮罩。
- 结算：`renderResult` 在慢放未结束时暂不显示结算层，慢放结束的循环帧补一次 `updatePlayHud(false)` 再显示；避免最后一击的慢放被胜利/失败弹窗盖住。
- 生命周期：`resetPlayUiTracking()` 调用 `resetHitSlowMo()`；重开、切关、返回选关都会清空慢放与计数。
- 调试/测试钩子：`window.__app.getSlowMo()` 返回 `{active, scale, remainingMs, triggerCount, interpolating, alpha}`。

实现：[src/main.js](../src/main.js) 的 `triggerHitSlowMo`、`hitSlowMoScaleAt`、`loop`；[src/interpolate.js](../src/interpolate.js) 的 `snapshotRenderState`、`buildInterpolatedGame`；[src/engine.js](../src/engine.js) 的 `onImpact` 调用点。常量都在 `src/main.js` 顶部，改手感不需要动引擎。
