// 表现层帧间插值：把上一次/当前两次 60Hz 逻辑步之间的状态线性混合，供渲染器在同一帧
// 以 60fps 平滑重绘。只读、不修改引擎对象；不参与任何判定/计时，固定步长逻辑完全不变。
//
// 用法（main.js）：
//   step 前 prev = snapshotRenderState(g)
//   step 后 alpha = accumulator / STEP_MS
//   renderGame = buildInterpolatedGame(g, prev, alpha)
// renderer 只读 renderGame 的字段；代理对象沿用原对象的原型方法（如 shell.angle()）。

const lerp = (a, b, t) => a + (b - a) * t;

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** 抓一份渲染相关状态；数组项保存对象引用 + 当步数值，用于与 step 后状态按引用对齐。 */
export function snapshotRenderState(g) {
  if (!g) return null;
  const sh = g.shell || null;
  return {
    shell: sh,
    shellState: sh ? sh.state : null,
    shellX: sh ? Number(sh.x) || 0 : 0,
    shellY: sh ? Number(sh.y) || 0 : 0,
    plates: (g.plates || []).map((p) => ({
      ref: p, cx: p.cx, cy: p.cy,
      p1x: p.p1[0], p1y: p.p1[1], p2x: p.p2[0], p2y: p.p2[1],
    })),
    pigs: (g.pigs || []).map((p) => ({ ref: p, x: p.x, y: p.y })),
    jets: new Map((g.jets || []).map((jt) => [jt, jt[6]])),
    frags: new Map((g.frags || []).map((ft) => [ft, ft[6]])),
    booms: new Map((g.booms || []).map((bm) => [bm, bm[3]])),
    parts: new Map((g.parts || []).map((pa) => [pa, {
      x: pa[0], y: pa[1], life: pa[4],
    }])),
    floats: new Map((g.floats || []).map((f) => [f, f[3]])),
  };
}

function interpolateAgedList(list, prevMap, ageIndex, alpha) {
  if (!Array.isArray(list)) return [];
  return list.map((item) => {
    const cur = item[ageIndex];
    const old = prevMap && prevMap.get(item);
    // 本步刚创建的特效：上一帧逻辑上是 age-1（创建后本步 stepEffects 已 +1）。
    const before = old === undefined || old === null ? cur - 1 : old;
    if (before === cur) return item;
    const out = item.slice();
    out[ageIndex] = lerp(before, cur, alpha);
    return out;
  });
}

/**
 * 构造只读渲染代理游戏对象。alpha=0 返回上一步状态，alpha=1 返回当前步状态。
 * 不发生 step 的帧（尤其是慢放 0.35× 时）alpha 在 0..1 之间增长，画面因此平滑过渡。
 */
export function buildInterpolatedGame(g, prev, alpha) {
  if (!g || !prev) return g;
  const a = clamp01(alpha);
  const game = Object.create(g);

  // 弹丸：只有同一个飞行中的壳体才平滑插值；命中后换弹/ready/done 用真实状态。
  const sh = g.shell || null;
  if (sh && prev.shell === sh && sh.state === "fly" && prev.shellState === "fly") {
    const ps = Object.create(sh);
    ps.x = lerp(prev.shellX, sh.x, a);
    ps.y = lerp(prev.shellY, sh.y, a);
    if (Array.isArray(sh.trail)) {
      const trail = sh.trail.map((pt) => [pt[0], pt[1]]);
      if (trail.length) trail[trail.length - 1] = [ps.x, ps.y];
      ps.trail = trail;
    }
    game.shell = ps;
  } else {
    game.shell = sh;
  }

  // 装甲板：只插值几何（cx/cy/p1/p2）；alive/ghost/t 等离散状态沿用当前。
  const prevPlates = prev.plates || [];
  game.plates = (g.plates || []).map((p, i) => {
    const pp = prevPlates[i];
    if (!pp || pp.ref !== p) return p;
    const z = Object.create(p);
    z.cx = lerp(pp.cx, p.cx, a);
    z.cy = lerp(pp.cy, p.cy, a);
    z.p1 = [lerp(pp.p1x, p.p1[0], a), lerp(pp.p1y, p.p1[1], a)];
    z.p2 = [lerp(pp.p2x, p.p2[0], a), lerp(pp.p2y, p.p2[1], a)];
    return z;
  });

  // BVVD：存活的才画；x/y 平滑插值，死亡当步直接跳过（沿用现实状态）。
  const prevPigs = prev.pigs || [];
  game.pigs = (g.pigs || []).map((p, i) => {
    const pp = prevPigs[i];
    if (!pp || pp.ref !== p || !p.alive) return p;
    const z = Object.create(p);
    z.x = lerp(pp.x, p.x, a);
    z.y = lerp(pp.y, p.y, a);
    return z;
  });

  // 特效时间轴：jets/frags/booms 的 age 数组项各自插值；数组元素是新对象就按创建步处理。
  game.jets = interpolateAgedList(g.jets, prev.jets, 6, a);
  game.frags = interpolateAgedList(g.frags, prev.frags, 6, a);
  game.booms = interpolateAgedList(g.booms, prev.booms, 3, a);

  // 火花粒子：[x,y,vx,vy,life,...]；新粒子由当前一步反推出生点。
  const prevParts = prev.parts || new Map();
  game.parts = (g.parts || []).map((pa) => {
    const old = prevParts.get(pa);
    const before = old || {
      x: pa[0] - pa[2],
      y: pa[1] - (pa[3] - 0.15),
      life: pa[4] + 1,
    };
    const out = pa.slice();
    out[0] = lerp(before.x, pa[0], a);
    out[1] = lerp(before.y, pa[1], a);
    out[4] = lerp(before.life, pa[4], a);
    return out;
  });

  // 飘字：[text,x,y,life,color]；drawFloat 由 life 推导上浮距离和淡出，插值 life 即可。
  const prevFloats = prev.floats || new Map();
  game.floats = (g.floats || []).map((f) => {
    const old = prevFloats.get(f);
    const before = old === undefined ? f[3] + 1 : old;
    const out = f.slice();
    out[3] = lerp(before, f[3], a);
    return out;
  });

  return game;
}
