// 程序合成音效与背景音乐（WebAudio 占位音），不加载任何外部音频文件。
// WebAudio 只能在用户手势后启动；模块内所有入口都自带 try/catch，失败时静默返回，
// 绝不向主流程抛错。
//
// 供 main.js 使用：
//   const audio = createAudio({ bgmOn: true });
//   audio.unlock();              // 首次 pointerdown / keydown 时调用
//   audio.playFx('launch');      // launch | boom | penetrate | nonpen | bvvdboom | missile
//   audio.setBgm(false);         // 开关 BGM
//   audio.isBgmOn() / getState() / dispose()

const BGM_STEP = 0.21; // 每步 210ms，32 步一轮 ≈ 6.7s
const BGM_STEPS = 32;
// 相对 A3（220Hz）的半音偏移；null 为休止。
const LEAD = [
  0, null, 7, null, 12, 10, 7, null,
  0, null, 3, 5, 7, null, 5, 3,
  0, null, 7, null, 12, 15, 14, 12,
  10, null, 7, null, 5, 3, 2, null,
];
// 每 8 步一个低音根音（相对 A2 = 110Hz），第 4 步叠五度。
const BASS_ROOT = [0, -4, 3, -2];

function midiFreq(base, semitones) {
  return base * Math.pow(2, semitones / 12);
}

/**
 * @param {{bgmOn?: boolean}} [options]
 */
export function createAudio(options = {}) {
  const S = {
    ctx: null,
    master: null,
    bgmBus: null,
    fxBus: null,
    noise: null,
    enabled: options.bgmOn !== false,
    unlocked: false,
    timer: null,
    step: 0,
    nextTime: 0,
    destroyed: false,
  };

  const noop = () => {};

  function safe(fn) {
    try {
      return fn();
    } catch {
      return undefined;
    }
  }

  // ---------- 基础合成器 ----------
  function tone(ctx, dest, { type = "sine", freq, freqEnd = null, start, dur, gain = 0.2, attack = 0.008 }) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    const t0 = Math.max(ctx.currentTime, start);
    osc.frequency.setValueAtTime(Math.max(20, freq), t0);
    if (freqEnd !== null && freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + dur);
    }
    const atk = Math.max(0.001, Math.min(attack, dur * 0.4));
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(dest);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
  }

  function noiseBurst(ctx, dest, { start, dur, gain = 0.3, freq = 1200, freqEnd = null, type = "lowpass", q = 0.8 }) {
    if (!S.noise) return;
    const src = ctx.createBufferSource();
    src.buffer = S.noise;
    src.loop = true;
    const filt = ctx.createBiquadFilter();
    filt.type = type;
    filt.Q.value = q;
    const t0 = Math.max(ctx.currentTime, start);
    filt.frequency.setValueAtTime(Math.max(30, freq), t0);
    if (freqEnd !== null && freqEnd !== undefined) {
      filt.frequency.exponentialRampToValueAtTime(Math.max(30, freqEnd), t0 + dur);
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + Math.min(0.014, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filt);
    filt.connect(g);
    g.connect(dest);
    src.start(t0);
    src.stop(t0 + dur + 0.04);
  }

  // ---------- 上下文 / 总线 ----------
  function ensureCtx() {
    if (S.ctx) return S.ctx;
    if (S.destroyed || typeof window === "undefined") return null;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    const ctx = new AC();

    const master = ctx.createGain();
    master.gain.value = 0.8;
    const comp = ctx.createDynamicsCompressor();
    try {
      comp.threshold.value = -18;
      comp.knee.value = 22;
      comp.ratio.value = 6;
      comp.attack.value = 0.004;
      comp.release.value = 0.22;
    } catch {
      /* 老浏览器参数不同则忽略 */
    }
    master.connect(comp);
    comp.connect(ctx.destination);

    const bgmBus = ctx.createGain();
    bgmBus.gain.value = S.enabled ? 1 : 0;
    bgmBus.connect(master);

    const fxBus = ctx.createGain();
    fxBus.gain.value = 0.9;
    fxBus.connect(master);

    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;

    S.ctx = ctx;
    S.master = master;
    S.bgmBus = bgmBus;
    S.fxBus = fxBus;
    S.noise = buf;

    try {
      ctx.onstatechange = () => {
        safe(() => {
          if (ctx.state === "running" && S.enabled && S.unlocked) startScheduler();
        });
      };
    } catch {
      /* ignore */
    }
    return ctx;
  }

  // ---------- BGM 调度 ----------
  function schedule() {
    safe(() => {
      const ctx = S.ctx;
      if (!ctx || !S.enabled || S.destroyed) return;
      if (ctx.state !== "running") return;
      if (S.nextTime < ctx.currentTime - 0.3) S.nextTime = ctx.currentTime + 0.06;
      let guard = 0;
      while (S.nextTime < ctx.currentTime + 0.32 && guard < 8) {
        const s = S.step % BGM_STEPS;
        const t = Math.max(ctx.currentTime + 0.02, S.nextTime);
        const lead = LEAD[s];
        if (lead !== null && lead !== undefined) {
          tone(ctx, S.bgmBus, {
            type: "triangle",
            freq: midiFreq(220, lead),
            start: t,
            dur: 0.22,
            gain: 0.055,
            attack: 0.014,
          });
          // 轻微高八度泛音，让旋律更清亮
          tone(ctx, S.bgmBus, {
            type: "sine",
            freq: midiFreq(440, lead),
            start: t + 0.01,
            dur: 0.13,
            gain: 0.014,
            attack: 0.01,
          });
        }
        if (s % 4 === 0) {
          const root = BASS_ROOT[Math.floor(s / 8) % BASS_ROOT.length] + (s % 8 === 4 ? 7 : 0);
          tone(ctx, S.bgmBus, {
            type: "sine",
            freq: midiFreq(110, root),
            start: t,
            dur: 0.52,
            gain: 0.11,
            attack: 0.02,
          });
        }
        if (s % 2 === 0) {
          noiseBurst(ctx, S.bgmBus, { start: t, dur: 0.028, gain: 0.016, freq: 5600, type: "highpass" });
        }
        S.nextTime += BGM_STEP;
        S.step += 1;
        guard += 1;
      }
    });
  }

  function startScheduler() {
    if (S.timer || S.destroyed) return;
    const ctx = S.ctx;
    if (!ctx || !S.enabled || ctx.state !== "running") return;
    S.nextTime = ctx.currentTime + 0.08;
    S.timer = setInterval(schedule, 85);
    schedule();
  }

  function stopScheduler() {
    if (S.timer) {
      clearInterval(S.timer);
      S.timer = null;
    }
  }

  // ---------- 对外 API ----------
  function unlock() {
    safe(() => {
      const ctx = ensureCtx();
      if (!ctx) return;
      S.unlocked = true;
      if (ctx.state === "suspended") {
        const p = ctx.resume();
        if (p && typeof p.then === "function") p.then(() => { if (S.enabled) startScheduler(); }).catch(noop);
      }
      if (S.enabled && ctx.state === "running") startScheduler();
    });
  }

  function setBgm(on) {
    S.enabled = !!on;
    safe(() => {
      const ctx = S.ctx;
      if (!ctx) return;
      const t = ctx.currentTime;
      try {
        S.bgmBus.gain.cancelScheduledValues(t);
        S.bgmBus.gain.setTargetAtTime(S.enabled ? 1 : 0, t, 0.035);
      } catch {
        S.bgmBus.gain.value = S.enabled ? 1 : 0;
      }
      if (!S.enabled) stopScheduler();
      else if (S.unlocked && ctx.state === "running") startScheduler();
    });
    return S.enabled;
  }

  function playFx(name) {
    safe(() => {
      if (!name || S.destroyed) return;
      const ctx = ensureCtx();
      if (!ctx) return;
      if (ctx.state === "suspended") {
        const p = ctx.resume();
        if (p && typeof p.catch === "function") p.catch(noop);
      }
      const t = ctx.currentTime + 0.006;
      const fx = S.fxBus;
      switch (name) {
        case "launch": // 发射：短促炮口爆音 + 下滑推力
          noiseBurst(ctx, fx, { start: t, dur: 0.2, gain: 0.24, freq: 1500, freqEnd: 3800, type: "bandpass", q: 0.7 });
          noiseBurst(ctx, fx, { start: t, dur: 0.14, gain: 0.16, freq: 800, freqEnd: 220, type: "lowpass" });
          tone(ctx, fx, { type: "sine", freq: 185, freqEnd: 52, start: t, dur: 0.24, gain: 0.48, attack: 0.004 });
          break;
        case "boom": // 装药爆炸 / 射流起爆
          noiseBurst(ctx, fx, { start: t, dur: 0.52, gain: 0.42, freq: 1500, freqEnd: 140, type: "lowpass" });
          tone(ctx, fx, { type: "sine", freq: 115, freqEnd: 30, start: t, dur: 0.52, gain: 0.6, attack: 0.004 });
          noiseBurst(ctx, fx, { start: t + 0.02, dur: 0.24, gain: 0.2, freq: 520, freqEnd: 190, type: "bandpass", q: 1.1 });
          break;
        case "penetrate": // 击穿金属声：清脆金属泛音 + 高频叮
          tone(ctx, fx, { type: "triangle", freq: 2100, freqEnd: 1450, start: t, dur: 0.17, gain: 0.24, attack: 0.003 });
          tone(ctx, fx, { type: "sine", freq: 3250, start: t, dur: 0.09, gain: 0.11, attack: 0.002 });
          noiseBurst(ctx, fx, { start: t, dur: 0.055, gain: 0.2, freq: 2700, type: "highpass" });
          tone(ctx, fx, { type: "sine", freq: 150, freqEnd: 70, start: t, dur: 0.14, gain: 0.26, attack: 0.004 });
          break;
        case "nonpen": // 未穿 / 跳弹：钝闷的撞击
          tone(ctx, fx, { type: "sine", freq: 190, freqEnd: 68, start: t, dur: 0.2, gain: 0.5, attack: 0.003 });
          noiseBurst(ctx, fx, { start: t, dur: 0.15, gain: 0.3, freq: 720, freqEnd: 260, type: "bandpass", q: 1.3 });
          tone(ctx, fx, { type: "triangle", freq: 330, freqEnd: 205, start: t, dur: 0.1, gain: 0.09, attack: 0.003 });
          break;
        case "bvvdboom": // BVVD 被击毁：更重更长的爆炸
          noiseBurst(ctx, fx, { start: t, dur: 0.64, gain: 0.46, freq: 1050, freqEnd: 120, type: "lowpass" });
          tone(ctx, fx, { type: "sine", freq: 96, freqEnd: 26, start: t, dur: 0.62, gain: 0.68, attack: 0.004 });
          tone(ctx, fx, { type: "square", freq: 150, freqEnd: 48, start: t, dur: 0.2, gain: 0.14, attack: 0.004 });
          noiseBurst(ctx, fx, { start: t + 0.04, dur: 0.34, gain: 0.26, freq: 330, freqEnd: 140, type: "bandpass", q: 0.9 });
          break;
        case "missile": // 导弹发动机：持续噪声 + 低鸣
          noiseBurst(ctx, fx, { start: t, dur: 0.85, gain: 0.22, freq: 760, freqEnd: 1500, type: "bandpass", q: 1.6 });
          tone(ctx, fx, { type: "sawtooth", freq: 92, freqEnd: 148, start: t, dur: 0.75, gain: 0.085, attack: 0.03 });
          tone(ctx, fx, { type: "sine", freq: 240, freqEnd: 360, start: t, dur: 0.6, gain: 0.06, attack: 0.03 });
          break;
        default:
          break;
      }
    });
  }

  function dispose() {
    stopScheduler();
    safe(() => {
      if (S.ctx && typeof S.ctx.close === "function" && S.ctx.state !== "closed") {
        const p = S.ctx.close();
        if (p && typeof p.catch === "function") p.catch(noop);
      }
    });
    S.ctx = null;
    S.master = null;
    S.bgmBus = null;
    S.fxBus = null;
    S.noise = null;
    S.destroyed = true;
  }

  return {
    unlock,
    playFx,
    setBgm,
    isBgmOn: () => S.enabled,
    getState: () => ({
      bgmOn: S.enabled,
      enabled: S.enabled,
      unlocked: S.unlocked,
      hasContext: !!S.ctx,
      contextState: S.ctx ? S.ctx.state : "none",
      scheduler: !!S.timer,
    }),
    dispose,
  };
}
