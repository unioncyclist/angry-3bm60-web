// 全部玩法常量从上游 angry3bm60.py 顶部原样移植（单位：逻辑像素 / 模拟帧）。
// 逻辑画布固定 900×600，60 帧/秒。修改这些值等于修改手感，请先读 docs/upstream-analysis.md。

export const W = 900;
export const H = 600;
export const FPS = 60;
export const GROUND = H - 75;
export const ANCHOR = [150, GROUND - 90];

// 真实单位到屏幕单位的换算
export const PX_PER_M = 30.0;
export const SLOWMO = 30.0;
export const TIME_SCALE = 1.0 / (FPS * SLOWMO);
export const SPEED_K = PX_PER_M * TIME_SCALE;
export const G_REAL = 9.81;

// 手感系数（与上游一致）
export const G_MULT = 1400;
export const GRAVITY = G_REAL * PX_PER_M * TIME_SCALE ** 2 * G_MULT;
export const GUIDED_G_K = 0.15;
export const DIST_K = 40.0;
export const MAXD_M = 1200.0;
export const BLAST_MAX_M = 8.0;
export const BLAST_FILL_K = 4.0;
export const CRUSH_SPD = 9.0;
export const PIG_G = 0.4;
export const BLAST_MIN_M = 1.5;
export const JET_KILL_M = 0.30;
export const ARMOR_HP_K = 1.6;
export const CHEM_PIERCE_SLOW = 0.8;
export const PENE_KEEP_FRAC = 0.20;
export const PENE_LOSS_K = 1.3;
export const MM2PX = 0.1;
export const FRICTION_MU = 0.17;
export const PIG_TISSUE_MM = 18;
export const PROX_R_M = 2.5;
export const PROX_R = PROX_R_M * PX_PER_M;
export const RICO_K = 0.9;
export const RICO_K_PIG = 0.7;

// 节拍与弹弓
export const MAX_DRAG = 80;
export const POWER_BASE = 1.0;
export const NUM_SHOTS = 10;
export const GUIDE_TURN = 3.5;
export const GUIDE_ACC = 0.05;
export const GUIDE_MAXSP = 5.0;
export const GUIDE_LIFE = 390;
export const JET_T = 40;
export const JET_GROW = 12;
export const JET_SEQ_GAP = 10;
export const JET_RAYS = 36;
export const BOOM_T = 22;
export const JET_KILL = JET_KILL_M * PX_PER_M;
export const BLAST_MAX = BLAST_MAX_M * PX_PER_M;

// 写实毁伤覆盖（网页版新增，不改变上游对照历史数据）：
// 全部动能穿甲类型在每次普通穿板后产生 60° 穿甲破片扇；APHE 穿板后走米制延时。
export const KINETIC_TYPES = Object.freeze([
  "AP", "APBC", "APC", "APHE", "APHEBC", "APCBC", "APCR", "APDS", "APFSDS",
]);
export const FRAG_ANGLE_DEG = 60.0;
export const FRAG_ANGLE_APCR_DEG = 45.0;
export const FRAG_RAYS = 36;
export const FRAG_PEN_RATIO = 0.2;
export const FRAG_PEN_CAP_MM = 30.0;
export const FRAG_RANGE_DEFAULT_M = 5.0;
export const APHE_DELAY_DEFAULT_M = 5.0;
export const APHE_BOOM_PEN_BASE = 2.1;
export const APHE_BOOM_PEN_FILL_K = 21.0;
export const APHE_BLAST_MULT = 2.0;
export const FRAG_T = 18;
export const FRAG_COL = [255, 224, 160];

// 关卡编辑器 / 爆反
export const EDIT_SCROLL = 60;
export const ERA_LN = 34;
export const ERA_BODY_MM = 50;
export const ERA_T_DEFAULT = 30;
export const ERA_GAP = 2;
export const MAX_LEVELS = 8;
export const MAX_AMMO_PANEL = 54; // 仅用于界面可读性，不限制弹舱容量

// 与上游一致的调色板（占位美术/战场层）
export const COLORS = {
  sky: "#87ceeb",
  brown: "#785028",
  white: "#ffffff",
  black: "#1e1e1e",
  yellow: "#fad23c",
  steel: "#7d828e",
  steelHi: "#afb4c0",
  steelLo: "#464850",
  panel: "#f5f2e6",
  grid: "#96bed7",
  red: "#c82828",
  blue: "#325ac8",
  orange: "#e67814",
  hover: "#ff961e",
  fan: [255, 140, 0],
};

export const FAN_COL = [255, 140, 0];
