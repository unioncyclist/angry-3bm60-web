# 浏览器端模块契约（实现阶段）

本文件是并行开发时的接口约定，不是用户文档。运行时**零第三方依赖**、纯静态 ESM 模块；入口 `index.html`。

> 2026-12-19 追加：网页默认已启用“写实毁伤”覆盖（见 [realism-rules.md](realism-rules.md)）。下文“渲染不加载图片、禁止引用上游资源”“`boom_pen = jet_pen`”“APHE 旧引信”等为旧契约；现行契约是：仅 BVVD 使用 `assets/bvvd.png`，其余仍为占位；`shells.json` 含 `kinetic/frag_range_m/aphe_delay_m`，APHE 的 `boom_pen` 为装药拟合值；动能穿甲破片走独立 `g.frags`。

## 文件所有权

| 范围 | 所有者 | 说明 |
|---|---|---|
| `src/constants.js` `src/geometry.js` `src/engine.js` `src/data/*` `scripts/build-data.mjs` | lead | 已存在，不要改 |
| `tests/` `scripts/oracle_scenarios.py` `scripts/e2e.mjs` `docs/upstream-analysis.md` `README.md` | lead / 测试代理 | 不要改 |
| `src/icons.js` `src/renderer.js` | 视觉代理 | Canvas 占位美术与场景渲染 |
| `index.html` `styles.css` `src/main.js` `src/storage.js` `src/audio.js` | 界面代理 | 页面、状态机、输入、DOM 控件、音效、持久化 |

## 数据加载

`main.js` 启动时用 `fetch('./src/data/...')` 载入：

- `shells.json` → `.shells`（54 条；含网页新增 `kinetic`、`frag_range_m`、`aphe_delay_m` 派生字段）
- `armors.json` → `.armors`（以名称为 key 的 4 种装甲）
- `levels-default.json` → `.levels`（2 个默认关卡）
- `provenance.json`（可选，显示来源信息）

引擎的 `createGame(level, {armors, shells, levelIndex, hooks})` 返回 `game` 状态对象。
所有引擎函数是 ESM 导出，详见 `src/engine.js`；关键导出：
`createGame, stepGame, stepEffects, startAim, updateAim, releaseAim, selectShell,
cycleShell, chooseNumberKey, triggerTopAttack, spawnLevel, eraSnap, pickEditorTarget,
platePointHit, createEmptyLevel, availableShellIndices, Plate, Shell, Pig,
GROUND, ANCHOR, W, H, MAX_DRAG, MAX_LEVELS`。
引擎常量另有 `src/constants.js` 导出。

## `src/icons.js`

```js
/** 返回一个 size×size 的 canvas 元素（DPR=2 绘制，CSS 宽高 size px），用于 DOM 内的弹种图标。 */
export function createShellIcon(shellDef, size = 48, top = false)

/** 在给定 2D context 上画飞行/瞄准弹丸。angleDeg 来自 shell.angle()；size 是弹丸绘制框边长。 */
export function drawShellSprite(ctx, shellDef, x, y, angleDeg, size = 34)
```

图标是占位美术，采用三层语义：底层装甲档（按 max(pen,jet_pen)），中层装药/损伤档（有 fill 用爆炸档，否则按 mass 用损伤档，否则无），顶层弹丸形状。按 `typ` 区分：APFSDS/APDS/APCR 画尾翼钢针/硬芯；HE/HEAT/HESH 画大弹头；ATGM 画导弹；攻顶有向下标记。禁止引用上游 `pic/` 或任何网络资源。

## `src/renderer.js`

```js
/**
 * 在已缩放到 900×600 逻辑坐标的 2D context 上绘制完整场景（含清屏/背景）。
 * 每帧由 main.js 调用一次（rAF）。
 */
export function renderScene(ctx, view)
```

`view`：

```js
{
  mode: 'menu' | 'select' | 'play' | 'edit',
  time: number,                  // 秒，用于轻微动画（如准星旋转），不影响玩法判定
  mouse: { x: number, y: number },// 逻辑坐标；离开画布时为 {x:-1,y:-1}
  game: GameState | null,        // play 模式
  level: LevelObject | null,     // edit 模式当前关卡（只读，不要修改）
  armors: object,                 // armors.json 的 armors
  levelIndex: number,
  editor: null | {
    tool: 'plate' | 'pig' | 'erase',
    T: number, r: number, arn: string,
    drag: null | [x0,y0,x1,y1],
    hoverPlateIndex: number,      // -1 表示无
    eraPreview: object | null,    // 可直接作为 Plate 定义的 dict
  },
}
```

渲染职责：

- `menu` / `select`：绘制有质感的占位背景场景（弹弓、靶标、装甲剪影、蓝图网格、暖色天空/暗色渐变均可），DOM 的标题/按钮/关卡卡牌浮在其上。不要画可交互 DOM 按钮。
- `play`：严格按上游层次：天空/地面 → 弹弓 → 瞄准预测点（仅 `shell.state==='aim'`，60 步，用 `GRAVITY*d.grav` 与 `b.vx*spd`，与 `handle_play` 一致）→ 拉弓线+弹丸（ready/aim）→ 装甲板（alive 或 ghost>0；爆反、木头、铸造、RHA 用不同占位材质；悬停高亮+材质厚度标签）→ BVVD 占位角色 → 飞行弹丸（含尾迹）→ 射流扇形（36 个小楔形，按 `reaches` 截断，按 `JET_T/JET_GROW` 渐伸渐隐；`t<=0` 不画）→ 爆炸圆环 → 火花 → 飘字。**不要画 HUD、底栏、信息面板、胜负层、BGM 按钮**（这些是 DOM）。
- `edit`：蓝图网格点、地面、当前关卡的板/BVVD、悬停板高亮和 `材质名 等效mm` 标注、拖拽预览（橙色线/厚线 + `长Lpx 厚Tmm 角A°` 小字）、爆反预览（有效则画块体，否则在鼠标旁画红字 `✕ 只能贴在装甲板或BVVD上`）。渲染层自行构造临时 Plate 时需用传入 `armors`。
- 鼠标悬停板判定与上游一致：板局部坐标内（长轴 ±ln/2、法向 ±w/2+4）。
- 所有中文使用系统字体栈；不要联网加载字体或图片。

## 界面（`index.html` / `styles.css` / `src/main.js`）

### 布局

- 固定逻辑舞台 900×600，在页面中整体等比缩放适配视口（保持 3:2，不裁切）；舞台内所有 DOM 控件按 900×600 像素绝对定位/排版。
- 页面可以有窄页眉/页脚（显示标题、LOCAL BUILD、静态站点说明等），但不能挤掉舞台；移动端/窄屏同样能完整看到舞台。
- 画布 `id="stage"` 逻辑尺寸 900×600，内部 backing store 建议按 DPR×2 提高清晰度；`getBoundingClientRect()` 换算成逻辑坐标 `(clientX-left)*900/width`。所有 UI 覆盖层不得让 canvas 的指针事件丢失（除控件自身区域）。
- 视觉方向建议：战术手册/蓝图 × 街机弹道；墨蓝、暖纸白、信号橙；中文显示字体 `"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`，标题可用有力量感的衬线/黑体与字距；禁止外链资源。

### 三种/四种模式

1. **menu**：标题 `愤怒的3BM60`、副标题/一句话玩法说明、按钮「开始作战」「关卡设计」；键盘 Enter/Space 进入选关；小字显示操作提示/来源。
2. **select**：标题「选择关卡」；4 列 × 最多 2 行卡牌（显示 `序号.名字`），滚轮翻页（超过 8 个时；本作上限 8），点击进入作战；ESC 返回主菜单。卡牌可加简单弹舱/敌军数量摘要（上游只写序号+名字，加摘要属于可选表现层增强，不改变机制）。
3. **play**：HUD 左上显示 `关卡N   剩余弹药数：X   剩余bvvd数：Y`（可用 DOM 元素 `#hud-level`, `#ammo-total`, `#enemies-left`）；右上当前弹种大图标（`#shell-info-btn`，点击开关 `#info-panel`，面板内容与上游详情一致：名称、种类、初速、动能/爆炸穿深、装药、质量、强制跳弹角、转正角、引信、爆炸半径/扇形、特性、介绍）；底部中央弹种选择栏（仅本关弹舱里仍有弹的弹种、按 shells 表顺序；可视窗口约 1/3 屏宽、每格 34px+6 间距、选中弹居中；每格上方 `[剩余数]`；点击换弹）；右下 BGM 按钮 `#bgm-toggle`；F1/小提示可显示快捷键。ESC 返回选关（关信息面板时先关面板？上游 play 中 ESC 直接回 select 并关 info）。
   - 弹种选择（点击/滚轮/数字 1–9）行为按引擎：`selectShell` / `cycleShell` / `chooseNumberKey` 会把当前弹换成一个新 `ready` 弹（上游同款）。滚轮方向严格对齐上游：Pygame `MOUSEWHEEL e.y>0` 为上滚，`sel = ls[(p - e.y) % len]`；DOM 上滚 `deltaY<0`，因此 e.y 等价 `-sign(deltaY)`，调用 `cycleShell(g, deltaY<0?1:-1)`。
   - 瞄准：canvas 上 pointerdown 在弹丸 60px 内且 ready → `startAim`；pointermove（window 级或捕获）→ `updateAim` 用当前逻辑鼠标坐标；pointerup → `releaseAim`。拉距 ≤10 取消。
   - 飞行中：每帧把逻辑鼠标坐标传给 `stepGame(g, [mx,my])` 用于导弹制导。
   - 攻顶弹：飞行中再次点击 canvas 空白（不含 HUD/图标/底栏等控件）→ `triggerTopAttack(g)`。普通弹点击无效果。
   - 胜负层：`game.over==='win'` 显示「胜利! BVVD被歼灭」+ 按钮「下一关 N」「重打本关 R」「返回选关 ESC」；`lose` 显示「失败... 还有BVVD存活」+ 重试/返回选关。N 仅在胜利时生效，下一关索引 `(i+1)%levels.length` 并重置。
   - HUD 数字应随每帧状态同步（弹舱剩余总数不含 -1 占位，仅 max(0,v) 求和；敌人为 alive 数）。
   - 帧循环：rAF 固定 60Hz 累加器（`while(acc>=1000/60){ stepGame; stepEffects; acc-=...}`，上限防止切标签页后爆帧，例如每帧最多 4 步），step 后再更新 DOM HUD；`renderScene` 每 rAF 调用。注意先更新鼠标坐标再 step。暂停/失焦不堆积。
4. **edit**：按上游 `main()` 编辑模式完整功能：
   - 顶部槽位行（最多 8 关，横向可滚；滚轮在槽位区横滚；`＋新建` 在不足 8 关时显示，固定位于 5 号槽区域或合理地紧随槽位；点击切换/新建）。第二行按钮：`改名` `删关` `弹药`。改名输入框居中（maxlength=6，回车/失焦确认，ESC 取消；支持中文；空名不覆盖）；删除仅当 `levels.length>1`，删后修正索引并保存；新建立即保存；弹药面板打开时按 ESC 先关面板。
   - 工具栏：`1 装甲` `2 BVVD` `3 删除`；数字快捷键 1/2/3。材质条（装甲工具时）：4 种材质 `轧压均质/铸造/木头/爆反`，选中的高亮；滚轮在材质条区域横滚（实现为按顺序切换或偏移）。参数读出 `T=..mm`（装甲工具）或 `BVVD半径 r=..`；滚轮在画布区域调整：装甲工具：T≥20 时 ±10，否则 ±1，最小 1，无上限；其他工具：r ±2，clamp 10–30。滚轮在面板/槽位/材质条上时不调 T/r。**注意** 上游编辑器中滚轮 `e.y>0`（向上滚）增加 T/r，浏览器 `deltaY<0` 是向上滚，据此换算。
   - 画布指针（y 需在 76..GROUND 之间，特例：ERA 和 pig/erase 上游用 y<76 或 >GROUND 阻止；请保持 `y>=76 && y<=GROUND` 才处理画布编辑；顶部 DOM 控件区会拦截点击）：
     - 装甲(非爆反)：pointerdown 开始 drag；move 更新；up 时若长度>20 则添加 `{cx:(x0+x1)/2, cy:(y0+y1)/2, ln:hypot+8, t:T, ang:deg(atan2(y1-y0,x1-x0))%180-180, arn}`，然后标记未保存（或自动保存？上游需 S；见下）。
     - 爆反：pointerdown 时 `eraSnap(pos, lv.plates, lv.pigs, '爆反', T)`，成功则 append；预览由 renderer 根据鼠标/当前材质计算或由 main 算好传入。注意 `eraSnap` 的 pigs 坐标兜底 y。
     - BVVD：点击 append `{x,y,r}`。
     - 删除：点击用 `pickEditorTarget`：优先 pig 命中半径 +10，否则 plate_point_hit；删除第一个命中并标记未保存。
     - 悬停：hoverPlateIndex 用 `platePointHit`（注意渲染悬停使用真实板体宽，但上游编辑删除命中/高亮使用 `platePointHit` 的 t 宽；二者在 ERA/倍率材质上略不同，尽量按上游）。
     - 拖动预览/ERA 预览传给 renderer（`eraPreview` 可由 `eraSnap` 结果得到）。
   - 保存与清空：S 热键（输入框聚焦时不触发）保存到 localStorage，显示「已保存 ✓」短时提示；`X` 清空当前关 plates/pigs（上游未立即保存，但为防数据丢失可按 S 后存；保留“未保存”状态提示亦可）。弹药增删、改名、新建自动保存；放置/删除/清空/切关可显示未保存提示并允许 S。建议所有修改都 dirty 标记，提供 `S 保存` 按钮；在离开编辑器/模式前如果需要可自动保存（不破坏上游体验；但测试需明确）。
   - 弹药面板：居中 640×420 面板，左列全部 54 弹种（点击加入本关 bay：上游插入位置为 `min(len(bay), shellIndex)`，保持这个行为或稳定追加并记录差异——优先与上游一致），显示已有数量；右列本关弹舱 `×N(点击移除)`，点击移除该行；两列独立滚动（滚轮/滚动条），每行高约 30；左列行悬停 ≥2 秒在面板中显示信息卡（名称/类型/初速/装药/穿深/爆炸半径/特性首段），移开消失；底部说明。每步增删自动保存。
   - 底部帮助文字/快捷键：`S 保存 · X 清空本关 · 1/2/3 切工具 · ESC 返回`。
   - 编辑器状态应与作战共用 `levels` 数组；离开编辑器回菜单用 ESC；进入作战从 `select` 选择。

### 持久化

- localStorage key 建议 `angry3bm60.web.v1.levels`，存 `{levels:[...]}`；读取时校验 `levels` 为非空数组、最多 8（截断），每关至少含 plates/pigs 数组并补齐 bay 等字段；损坏时回退默认。
- BGM 开关可存 `angry3bm60.web.v1.bgm`，默认开。音效/BGM 用 WebAudio 程序合成占位音（无外部文件）：launch/boom/penetrate/nonpen/bvvdboom/missile + 简单循环 BGM（可静音），首次用户手势后解锁 AudioContext。试听失败不能影响玩法或抛错到主流程。

### 测试钩子（必须）

- `window.__app = { getMode(), getGame(), getLevels(), getCurrentLevelIndex(), getEditorState(), playLevel(i), startEditor(), saveLevels(), resetLevel(), engine, data }`，其中 `engine` 是 `src/engine.js` 命名空间对象，`data` 含 shells/armors。
- 关键控件建议带 `data-testid`：`menu-start`, `menu-editor`, `level-card`, `hud-level`, `ammo-total`, `enemies-left`, `ammo-slot`, `shell-info-btn`, `info-panel`, `result-overlay`, `btn-next`, `btn-retry`, `btn-select`, `bgm-toggle`, `tool-plate`, `tool-pig`, `tool-erase`, `material-chip`, `level-slot`, `new-level-btn`, `rename-level-btn`, `rename-input`, `delete-level-btn`, `ammo-panel-btn`, `ammo-panel`, `ammo-mag-row`, `ammo-bay-row`, `editor-param`, `editor-save`, `editor-clear`, `editor-exit`。
- 画布 `id="stage"`（也是主要逻辑坐标来源）。模式容器可带 `data-mode`。

## 验收口径

- 纯静态：`python -m http.server` 或 `node scripts/serve.mjs` 从仓库根目录服务 `index.html` 即可运行，无构建步骤、无 CDN、无后端。
- 作战核心必须通过引擎单测、上游对照测试（oracle fixture）以及真实浏览器 E2E（菜单→选关→瞄准发射→命中/结算；弹种切换；详情面板；关菜单返回；BGM 切换；编辑器的绘制/ERA/BVVD/删除/改名/弹药增删/槽位/保存刷新后保留）。
- 不推送远端；不修改 `upstream-repo/`；不把上游图片/音频/字体作为运行时资源引入。
