# Upstream oracle vectors

Deterministic, upstream-authored test vectors for the browser port. They are produced by
**executing** the real Python game code in `upstream-repo/angry3bm60.py` (module import
only, never `main()`), not by re-implementing it.

| File | Role |
|---|---|
| `scripts/oracle_scenarios.py` | Generator; imports upstream headlessly, runs fixed scenarios, writes the fixture |
| `tests/fixtures/oracle_vectors.json` | Fixture consumed by JS tests: `{"meta": {...}, "cases": [{"name", "kind", "input", "expected"}, ...]}` |

The upstream checkout stays untouched. The only in-memory mutation is replacing the
module global `BVVD_IMG` (used by `Pig.__init__` for its icon) with a blank
`pygame.Surface((100, 100), SRCALPHA)` so `Pig` can be constructed headlessly.

## Regenerating

```powershell
# one-time, from the repo root (module install is ignored/local; do not commit it)
py -3.12 -m pip install --target .oracle-deps pygame==2.6.1

python scripts/oracle_scenarios.py            # regenerate tests/fixtures/oracle_vectors.json
python scripts/oracle_scenarios.py --check    # exit 1 if the checked-in fixture is stale
py -3.12 scripts/oracle_scenarios.py          # also works directly
python scripts/oracle_scenarios.py --out C:\tmp\oracle.json
```

* `SDL_VIDEODRIVER=dummy`, `SDL_AUDIODRIVER=dummy` and `PYGAME_HIDE_SUPPORT_PROMPT=1`
  are set before pygame is imported. `pygame.display`/`mixer` are never initialised.
* `.oracle-deps` is put at the front of `sys.path` by the script.
* If the `python` on PATH is a different ABI build (the MSYS2 Python cannot load the
  win_amd64 pygame wheel), the script automatically re-executes itself with a matching
  Windows CPython found via the `py` launcher / `%LOCALAPPDATA%\Programs\Python`.
  So plain `python scripts/oracle_scenarios.py` works in this workspace.
* Output is byte-for-byte deterministic for a fixed interpreter/pygame/upstream revision
  (no timestamps, no time-based values). `meta.upstream.sha256` and
  `meta.upstream.data_sha256` pin the upstream source and CSV/level data the vectors
  were generated from.
* Sparks are the only user of `random`. Each affected case calls `random.seed(spark_seed)`
  first; `g["parts"]` is never recorded. No expected value depends on random numbers.

Current fixture: **126 cases, 216,459 bytes** (< 250 KB limit), 21 documented quirks.
Counts by kind: `geometry 51, ricochet 1, pierce_slow_k 1, shell_pen 18, shell_angle 12,
shell_launch 6, hit_plate 20, fan_damage 6, plates_fall 3, pig_physics 6, level_spawn 2`.
Always read `meta.case_counts`, `meta.total_cases` and the actual file for the truth.

## Fixture schema

Every case is `{ "name": "<kind>.<case>", "kind": "<kind>", "input": {...}, "expected": {...} }`.
Cases are grouped by kind in the order listed above. `meta` contains:

* `constants` – every upstream constant the vectors depend on (plus derived
  `FRICTION_SELF_LOCK_ANGLE_DEG`), as JSON numbers/arrays.
* `catalog.shells` – runtime dict of every shell referenced by a case (`name, typ, v0_ms,
  pen, fill, mass, jet_pen, rico, normalize, fuze_mm, jet_n, boom_ang, boom_world,
  boom_pen, blast, guided, top_attack, spd, grav`). Use this to build `Shell`/fan inputs.
* `catalog.armors` – runtime dict of the four armor types (`name, mul, mul_fixed, hits,
  snap, ke_pen, he_pen, color`).
* `conventions` – concise schema notes (units, null meaning, float formats, jet tuple).
* `quirks` – the full list of upstream behaviors worth knowing (see below for the main ones).
* `upstream` – sha256 of `angry3bm60.py` and of `shells.csv`, `armors.csv`, `levels.json`.
* `environment`, `seed`, `randomness`, `case_counts`, `total_cases`.

Conventions: `null` is Python `None` (no hit, absent fuze, no `cd_plate`, ...). Angles in
`Plate.ang` and `Shell.angle()` are degrees. Wave/fan angles (`a0`, `base_dir`,
`boom_ang` in catalog) and fan `reaches` are radians; jet `span_deg` is the raw degree
span. Screen coordinates: +x right, +y down (increasing angle is clockwise on screen).
Floats are full double precision (`repr`), no rounding; compare with a small relative
tolerance (e.g. 1e-9).

### `geometry` (51)

Each case is one call. Arguments mirror the upstream signatures:

| input keys | expected |
|---|---|
| `px, py, x1, y1, x2, y2` for `seg_closest` / `seg_dist` | `{"x","y"}` / `{"distance"}` |
| `a:[[x,y],[x,y]], b:[[x,y],[x,y]]` for `seg_seg_dist` | `{"distance"}` |
| `p0, p1, cx, cy, ln, ang, w, slack` for `seg_rect_hit` | `null` or `{"point":[x,y],"normal":[nx,ny]}` |
| `x0, y0, dx, dy, maxlen, p1:[x,y], p2:[x,y]` for `ray_seg_len` | `{"length": number|null}` |
| `a0, a1` (radians) + `samples:[{dx,dy,...}]` for `in_fan` | `{"results":[bool,...]}` |

Covers: inside/start/end clamping, degenerate segments, crossing/parallel/collinear
segment distances, rotated plates (angles -90, 30, -60, 75, 45), slack=8 expansion,
segments starting inside the plate or exactly on the entry face (`null`), the `t>2`
rule and `t<=maxlen` boundary for `ray_seg_len`, non-unit ray direction (t is the ray
parameter), `in_fan` boundaries and wrap-around sectors.

### `ricochet` (1) and `pierce_slow_k` (1)

Table-driven: `input.samples` is an array; `expected.results` is the parallel array.
`ricochet.update_vectors` samples `{vx,vy,nx,ny}` and returns `{vx,vy}` after the
in-place update (one sample intentionally uses a non-unit normal). `pierce_slow_k.values`
samples `{pen_now, eff, chem}` and returns the speed factor.

### `shell_pen` (18)

`input = {"shell": name, "state": {"dist": px, "worn": mm}}`; `expected = {"pen", "jet_pen_now"}`.
Covers APFSDS (`3BM60`), APCR (`M93 shot`), other falloff (`M79 shot`, `M62 shell`),
decay cap at dist_m=1200m, worn subtraction/clamp at 0, and `pen=None` shells returning 0.

### `shell_angle` (12)

`input = {"shell": name, "state": {state,x,y,vx,vy,...}}` (shell defaults + overrides);
`expected = {"angle": deg}`. Covers ready / aim / fly / done, anchor fallback, and axis
directions.

### `shell_launch` (6)

* `input = {"shell", "launch":[vx,vy]}` → `expected = {"shell": <full shell snapshot>,
  "spd", "guided", "top_attack"}` after `Shell.launch(vx,vy)`. Covers unguided 3BM60,
  guided `TOW-2A` (tandem, jet_n=2), guided top-attack `TOW-2B`, and instant-fuze
  `M456`.
* `input = {"shell", "initial_state": <after launch>, "mouse":[mx,my]}` → `expected.shell`
  after one `Shell.step()` with `up._LOGIC_MOUSE` injected (restored after the case).
  Covers a turn clipped to `GUIDE_TURN=3.5°` and the "mouse behind" no-turn branch.

Shell snapshots (`shell_state` inputs / `expected.shell`): `x, y, px, py, vx, vy, state,
dist, t, ghead, drop, cooldown, cd_plate` (plate id or null), `worn, fuz, pending_boom,
trail`; output snapshots add derived `pen` and `jet_pen_now`. `cd_plate`/`trail` show up
as plate ids/lists.

### `hit_plate` (20)

`input`:

* `shell` – catalog shell name.
* `shell_state` – exact initial state (defaults from `Shell(d)` + overrides; `cd_plate` is
  a plate id or null).
* `plates` – `[{id, cx, cy, ln, t, ang, arn, eq}]`; `Pig`/`Plate` are constructed from these.
* `pigs` – optional `[{id, x, y, r, alive, vx, vy}]` (used for the integrated fan case).
* `steps` – `[{plate: <id>, seg: [[x0,y0],[x1,y1]]}]`, executed in order with the same
  shell and game state; `seg` is the frame's movement segment passed to `hit_plate_g`.
* `explode_mode` – `"record"` (default): the explode callback only records its arguments
  (does not run fan damage); `"fan_damage_g"`: the callback records and then calls the real
  `fan_damage_g` with the same `g`/`add_float` stub (mimics the game's closure). Only the
  `era_heat_instant_with_real_explode...` case uses this.
* `spark_seed` – random seed used before the case.

`expected`:

* `steps[i]` – `{plate, returned, shell, plates, floats_added, booms_added, jets_added,
  explode_calls}` after step i. `returned` is `hit_plate_g`'s "shell consumed" boolean.
  `shell` is a full shell snapshot; `plates` is the per-plate snapshot; `booms_added` is
  the slice of `g["booms"]` appended by this step; `jets_added` the slice of `g["jets"]`.
* `final` – final `{shell, plates, pigs, floats_added, booms, jets}` across all steps.
* `floats_added` entries are `{text, x, y, color}`: exactly the four arguments passed to
  the `add_float` callback (the real game closure would append `[text, x, y, 60, color]`
  to `g["floats"]`). `booms_added` entries are raw `[cx, cy, radius, kind]` lists
  (ERA appends `[cx, cy, 18, 0]`). `jets_added` entries are `{x, y, r, span_deg, color,
  a0, start_frame, reaches}` (see below).
* `explode_calls` entries are `{x, y, base_dir, jet_n, d_name, plate_alive, plates_alive}`:
  `x,y` are the explosion coordinates, `base_dir` is in radians, `jet_n` is the integer
  passed, `plate_alive` is the alive flag of this step's target plate at the instant
  `explode` is invoked (before the callback runs), `plates_alive` is the alive-flag list
  of all plates in `plates` order at that same instant.
* Plate snapshots: `{id, alive, hits, ghost, w, p1, p2, hp, maxhp, eff_ke, eff_he}`.

Scenarios covered: perpendicular kinetic penetration with and without speed loss;
exact `pen == eff` boundary (penetrates, keep clamps to 0.61); M829A3 ricochet at 75°
(threshold rico 81×0.9 = 72.9°) vs penetration at 70°; pure kinetic non-penetration
(no fuze/explosion); APCBC non-penetration that explodes on fuze; synthetic high-fuze
dud branch (no explosion); thin 4 mm plate fuze passthrough (fuz 14→10, no exit fuze
check); thin passthrough followed by non-penetration using the decremented fuze; ERA
hit by APFSDS (worn += min(max(pen(),boom_pen), eff_he=150), ERA dies, shell continues);
ERA kinetic hit then main armor in the same frame (shell continues with pen−150, then
penetrates main with 0.61 speed); ERA instant HEAT/tandem hits with recording stub
(explode called before `consume_hit`, `plate_alive=true`); integrated real-fan HEAT vs
ERA+main; HESH instant at 0° and 85° (no ricochet); cooldown gate on the same plate after
penetration; start-inside-slack no-hit; miss.

### `fan_damage` (6)

`input = {shell, x, y, base_dir, jet_n, plates:[...], pigs:[...], spark_seed}` calls
`fan_damage_g(g, add_float_stub, x, y, d, base_dir, jet_n)`.

`expected = {plates, pigs, floats_added, jets}`:

* `plates[j]` full snapshot `{id, alive, hits, ghost, w, p1, p2, hp, maxhp, eff_ke, eff_he}`;
  `pigs[j]` `{id, x, y, r, alive, vx, vy}` (positions never change in fan damage).
* `floats_added` – `{text, x, y, color}` (the "未穿!" float when emitted).
* `jets[j]` – `{x, y, r, span_deg, color, a0, start_frame, reaches}` decoded from the
  upstream tuple `[x, y, r, span_deg, color, a0, start_frame, reaches]`.
  `reaches` has `JET_RAYS=36` floats (one per ray in sample order from `a0` to `a1`).
  `start_frame = -JET_SEQ_GAP * stage_index` (0 for the first stage, -10 for the second).

Scenarios: (1) HE `M107` full circle with a thick wall blocking one pig, a light plate
destroyed so a pig behind it dies, an open pig dying, and a pig outside the radius
surviving; (2) `M456` single narrow jet (−10°..10°) breaks ERA then is stopped by
200 mm RHA, pig behind survives; (3) `TOW-2A` tandem 2 stages against the same ERA+main:
stage 1 removes both plates and kills the pig, stage 2 sees no plates; (4) `TOW-2B`
top-attack world sector 75°..105° through a light roof (pig below dies, pig outside the
sector survives); (5) same through a heavy roof (blocked, "未穿!" float, both pigs
survive); (6) pure kinetic `3BM60` is an immediate no-op.

### `plates_fall` (3)

`input = {plates:[{id,cx,cy,ln,t,ang,arn,eq[,vy]}], frames, spark_seed}`; optional `vy`
sets the lazily created `pl.vy` before the first call. `expected = {initial, frames:[
{frame, plates:[{id,cy,vy,p1,p2,alive}]}]}` where each frame is the state after one
`plates_fall(plates)` call. Note only `cy`, `vy`, `p1`, `p2` change in upstream; `cx`,
`ang` and the rest stay as constructed. Scenarios: unsupported plate free-falls and
snaps to ground on call 11; upper plate supported by a grounded base stays static; a
supported plate with a 9 px gap and `vy=0.4` stops without snapping and hovers (snap
only happens when the gap is < 8).

### `pig_physics` (6)

`input = {pig:{x,y,r,vx,vy,alive}, plates:[{id,...}], frames, spark_seed}`. `expected =
{initial, frames:[{frame, pig:{x,y,vx,vy,alive}, floats_added}]}`. `initial` adds the
pre-run `contact` / `support` / `contact_forces` result computed by `Pig.contact` and
`Pig.contact_forces`:

* `contact` – `[support_y, plate_id|null]` or `null` (upstream returns `(None, None)`).
* `support` – `support_y` or `null`.
* `contact_forces` – `{ax, ay, support:[plate_id|null,...]}`.

`floats_added` entries are `{text, x, y, size, color}` because `Pig.physics` appends raw
5-element lists `[text, x, y, 60, color]` to its floats argument. Scenarios: ground rest;
ground contact with `vy=10 > CRUSH_SPD=9` (dies, "砸死!" float); free fall from y=200 for
40 frames (dies on frame 39); free fall from y=450 (lands alive via the ground support
branch on frame 17); pig resting on top of a horizontal plate (plate is not detected as
support; collision push-out holds it still); pig on a 20° plate (forces report
`(0, PIG_G, [])`; it creeps along the plate by the per-frame fall + push-out rather than
sliding under Coulomb friction — see quirks). There are no pig-vs-pig crush vectors.

### `level_spawn` (2)

`input = {level: <raw level dict from upstream levels.json>, sprites: null}`; calls
`spawn_level(level, None)` (the `sprites` argument is unused by upstream).

`expected`:

* `name`, `ammo` (dict as returned, insertion order = first occurrence in `bay`),
  `ammo_entries` `[{name,count}]`, `total_rounds`.
* `counts = {plates, pigs, era_plates}`; `pigs` = `[{i,x,y,r,alive,vx,vy}]`.
* `plates[i]` = `{i,cx,cy,ln,t,ang,arn,eq,w,hp,maxhp,hits,alive,eff_ke,eff_he,host_kind,
  host_index,hoff}`; `host_kind` is `"plate"`/`"pig"`/null and `hoff` is `[dx,dy,dang]`
  for plate hosts or `[dx,dy]` for pig hosts.
* `era_hosts` = one entry per ERA plate with `plate_index,cx,cy,ang,t,eq,w,eff_ke,eff_he,
  host_kind,host_index,hoff`.
* `eff_summary` = `{counts, by_armor:{arn:{count,eff_ke[],eff_he[],w[]}},
  distinct_eff_ke[], distinct_eff_he[], min/max_eff_ke, min/max_eff_he}`.

Upstream level 0 (`猛虎末路`): 35 plates (15 RHA, 11 wood, 9 cast), 3 pigs, no ERA; ammo
from bay: BR-365K×1, M62 shell×1, M93 shot×1, M79 shot×2. Level 1 (`俄联邦的力量`): 36
plates (10 cast, 9 RHA, 8 wood, 9 ERA), 3 pigs; all 9 ERA blocks (indices 27–35) are
bound to host plates (indices 2,2,2,2,0,6,6,7,6), each with `eq=320, w=5.0,
eff_ke=320, eff_he=1600`; bay = M392A2, M456, M107, TOW-2A, TOW-2B each ×1. Legacy
`shots`/`shells`/`ammo` fields are ignored by `spawn_level`; only `bay` drives ammo.

## Consuming the vectors from JS

Typical mapping (see `meta.catalog` for shell/armor runtime dicts):

| fixture kind | `src/geometry.js` / `src/engine.js` |
|---|---|
| `geometry.seg_closest` / `seg_dist` | `segClosest` / `segDist` |
| `geometry.seg_seg_dist` | `segSegDist(a,b,c,d)` |
| `geometry.seg_rect_hit` | `segRectHit(p0,p1,cx,cy,ln,ang,w,slack)` → `{point,normal}`/`null` |
| `geometry.ray_seg_len` | `raySegLen(x0,y0,dx,dy,maxlen,p1,p2)` → number/`null` |
| `geometry.in_fan` | `inFan(dx,dy,a0,a1)` |
| `ricochet.update_vectors` | `ricochetVelocity(vx,vy,nx,ny)` (or `ricochet` on an object) |
| `pierce_slow_k.values` | `pierceSlowK(penNow,eff,chem)` |
| `shell_pen` | `makeShell(shellDef, anchor).pen()` after setting `dist`/`worn`; `jetPenNow()` |
| `shell_angle` | `Shell.angle()` |
| `shell_launch` | `Shell.launch(vx,vy)` then `Shell.step(mouse)` for the step cases |
| `hit_plate` | `hitPlate(g, sh, pl, seg[0], seg[1], hooks)` with `hooks.onFloat` recording 4-arg calls, `hooks.explode` recording (record mode) or calling `fanDamage` (fan_damage_g mode). Initial shell state is applied by attribute assignment (`cd_plate` resolved to the plate object). |
| `fan_damage` | `fanDamage(g, x, y, d, baseDir, jetN, hooks)` with `hooks.onFloat` recording 4-arg calls |
| `plates_fall` | `platesFall(plates)`; compare `cy,vy,p1,p2,alive` |
| `pig_physics` | `pig.contact(plates)` / `pig.contactForces(plates)` / `pig.physics(plates, floats)` |
| `level_spawn` | `spawnLevel(level, armors, shellDefs)`; compare counts, ammo, plate/pig fields, host links & offsets |

For `hit_plate` record mode: JS `hitPlate` calls `explodeAt(...)`, which in the current
engine invokes `hooks.explode` instead of `fanDamage` when provided
(`src/engine.js` around line 418). Set that hook to a recorder so the ERA/HE/HESH cases
do not actually run jet damage; the fixture's `plate_alive` / `plates_alive` / `base_dir`
/ `jet_n` fields correspond exactly to what that callback receives. For the single
`explode_mode:"fan_damage_g"` case use the real `fanDamage` (no `hooks.explode`) and
also compare final `plates`, `pigs`, `floats`, and `jets`.

Notes for adapters:

* In `shell_state`, `px,py` default to `ANCHOR` and `x,y` are set to the given frame start;
  `hit_plate_g` does not read `px,py` — only `vx,vy`, `fuz`, `dist`, `worn`, `cooldown`,
  `cd_plate`, `d` and the passed segment. Keep them as given for exact initial-state
  equality checks.
* `hit_plate` shell snapshots include `trail` (always empty for these cases) and derived
  `pen`/`jet_pen_now`; JS `Shell` has no `pen` field — use `sh.pen()` / `sh.jetPenNow()`.
* JS `Shell` stores its anchor in `sh.anchor`; the fixture's `shell_state` does not
  include an anchor (all cases use the default `ANCHOR=[150,435]`).
* `plate.w`/`p1`/`p2` in JS are numbers/arrays just like the fixture; `ghost` is JS 0.. .
* `floats`: JS `addFloat` pushes `[text,x,y,60,color]` into `g.floats`; the fixture records
  the four arguments passed to the callback (for `hit_plate`/`fan_damage`) or the 5-field
  pig float object (for `pig_physics`). Normalise when comparing.
* `jets`: JS `g.jets` entries are the same 8-element tuples; compare `j[0..7]` or map them
  into the fixture's object form (`span_deg` ← index 3, `color` list, `a0` ← index 5,
  `start_frame` ← index 6, `reaches` ← index 7).
* Rounding: use e.g. `Math.abs(a-b) <= 1e-9 * Math.max(1, Math.abs(b))` for floats. A few
  angle trig values differ in the last bits between CPython and V8 (e.g. `cos(75°)`).

## Main quirks (full list in `meta.quirks`)

1. **`seg_rect_hit` only reports faces entered at t>0.** A segment whose start is inside
   the (slack-expanded) rectangle, exactly on the entry face, or entirely inside returns
   `null`. `hit_plate_g` passes `slack=8`, so its hit points, floats and explosion
   origins sit 8 px outside the physical plate.
2. **`ray_seg_len`** returns ray parameter `t` (not distance unless direction is unit)
   and ignores any intersection with `t <= 2` (strict). `in_fan` span is modulo 2π, so
   `a1-a0 = 2π` degenerates to span 0 (only the exact `a0` direction matches); it is not
   used by `fan_damage_g`.
3. **`hit_plate_g` order**: cooldown gate → geometry → ERA branch (return) → for non-ERA
   `consume_hit` if hits != 0 → ricochet → kinetic penetration → non-penetration/fuze.
   A ricochet off finite-hit non-ERA armor still consumes a hit. Only ERA has finite hits
   in the shipped armor table.
4. **ERA + kinetic**: non-instant shell gets `worn += min(max(sh.pen(), d.boom_pen),
   pl.eff_he())`; ERA is consumed (`hits=1→0`, `alive=false`) and the shell continues
   (`return False`) with velocity, position and cooldown untouched. For APFSDS
   (`boom_pen=0`) that is `min(current pen, 5*eq)` — 150 for the default `eq=30`; after
   the ERA the shell can hit the next plate in the same frame with `pen−150`.
5. **ERA + instant shell (HE/HEAT/HESH/tandem/etc.)**: `sh.state="done"`; `explode(...)`
   is invoked *before* `pl.consume_hit()`, so the real fan sees the ERA alive and its jet
   can be stopped/consumed by that ERA; then the ERA is force-consumed. With a recording
   stub `plate_alive_at_explode` is `true`. With the real fan the ERA may already have
   been marked dead (and `ghost=40`) by `fan_damage_g` before `consume_hit` runs again.
6. **Penetration**: `worn += eff`; if `fuz` is not None `fuz -= eff` (no fuze check on
   exit); speed is multiplied by `pierce_slow_k(pen_before, eff, chem)`; the new position
   is computed from the **hit point** (not the plate centre) plus the post-scaling
   velocity unit times `(pl.w/2 + 12)`; `cooldown=1`, `cd_plate=pl`; returns `False`.
   Because the offset follows the shot line rather than the surface normal, oblique
   penetrations may end up closer to the plate. Pen with `pen == eff` counts as
   penetration and clamps `keep` at 0.61.
7. **Non-penetration**: always `add_float("未穿!", hit_x, hit_y-24, C_RED)` and
   `state="done"`. `explode` is called only if `chem (fill>0 or boom_pen>0)` and
   `fuz is not None` and `(fuz<=0 or eff>=fuz)`; the `elif chem:` branch is a dud spark.
   Shipped APHE/APCBC shells always have small fuze values relative to plates that stop
   them, so they explode on non-penetration; the dud branch is exercised with a synthetic
   `fuz=300` state. Pure kinetic shells (`fuz=None`, `boom_pen=0`) never call `explode`.
8. **Cooldown** is only checked before geometry and only blocks `cd_plate is pl`.
   `hit_plate_g` never decrements it or clears `cd_plate` (the main loop clears it once
   the shell point is > `pl.w/2+6` from the plate axis or the plate is dead). A
   non-penetration leaves `cooldown`/`cd_plate` as they were.
9. **HESH** (`typ=="HESH"`, T152) is instant even though `fuze_mm=4`, never ricochets,
   and calls `explode` if `boom_ang` is not None and `boom_pen>0` (T152: −90..90, 203).
10. **`Shell.pen()`** decay: `dist_m = dist/30*40`, `decay=min(dist_m/1200,1)`, fall =
    0.15 APFSDS / 0.5 APCR / 0.35 others; `max(0, pen*(1-fall*decay)-worn)`. `pen=None`
    gives 0.0 always (HE/HEAT/HESH in the CSV).
11. **`Shell.launch`** scales `(vx,vy)` by `d.spd`, sets `ghead=atan2(vy,vx)` and
    `state="fly"`, leaves `px,py` at anchor. Guided steering happens only in `step()`,
    which reads module-global `_LOGIC_MOUSE`; `drop` is added to y for guided shells only
    and rises by `GRAVITY*GUIDED_G_K` capped at `5*GRAVITY*GUIDED_G_K`. `t>GUIDE_LIFE`
    sets `pending_boom`.
12. **`fan_damage_g`** evaluates all 36 rays of a stage against plates alive at the
    start of that stage; plates marked `round_plates` stay alive for the remaining rays
    and are set dead (`ghost = JET_SEQ_GAP*stage + JET_T`) only at stage end. Per
    penetrated plate `rem = (rem - eff)/2`; the ray stops at the first plate where
    `rem > eff` is false (`reach=tt`). The full-circle supplement (span>=359.9°) kills a
    pig within `r` unless the explosion→pig segment is blocked (`seg_seg_dist < w/2`) by
    a plate still alive that was not destroyed this stage. `"未穿!"` is emitted only when
    `pen0>0 and round_plates is empty and min(reaches) < r-1.0` — so a stage that kills
    an ERA but is then stopped by main armor emits no float. `d.boom_world` is ignored by
    `fan_damage_g`; callers pass `base_dir=0.0` for world-fixed fans (top attack).
13. **Pig plate-support sign quirk**: `contact()`/`contact_forces()` accept a plate
    contact only when `dy = pig.y - closest_plate_y > -2.0`. A pig resting on top of a
    plate has `dy ≈ -(r+w/2)` (~−22.5), so plates are **not** reported as support:
    `contact()` → `(None,None)`, `contact_forces()` → `(0, PIG_G, [])`. The pig still
    stays on a horizontal plate because each physics frame adds `vy=0.4`, moves down
    0.4 px, and the collision push-out returns it along the normal and clamps `vy=0`.
    On a tilted plate that makes it **creep along the plate** (for the 20° fixture plate,
    toward +x / the raised end by ~0.1286 px per frame, with `vy` reset to 0, `vx` stays
    0); Coulomb friction/self-lock code is effectively unreachable for top-resting pigs.
    Ground support works normally.
14. **Pig fall/crush**: free-fall `vy += PIG_G (0.4)`, `vx = vx*0.98 + ax`, `y += vy`,
    `x += vx`. Ground is recognised when `y+r >= GROUND-3` at the start of
    `contact_forces` (supported branch) or when the bottom crosses `GROUND` after
    integration. A landing with `vy > CRUSH_SPD (9.0)` sets `alive=False` and appends
    `["砸死!", x, y-30, 60, C_RED]`; in the post-integration fallback `y` is first set to
    `GROUND-r`, so the float's y is `GROUND-r-30`. A grounded pig with initial `vy=10`
    dies in the supported branch before y is reset (float y = 507-30 = 477). Dead pigs
    are skipped on later calls.
15. **`plates_fall`**: no friction, no `GRAVITY`; unsupported plates use
    `vy += PIG_G(0.4)`, `cy += vy`, with `vy` created lazily. Ground support at lowest
    endpoint `y >= GROUND-6` (519). With support and nonzero `vy`, `cy` is shifted by
    `sup-low` only if that gap is `< 8`; with gap ≥ 8 the plate stops (vy=0) but stays
    where it is (hovering). If `vy` is 0/falsy nothing is snapped. Plate-on-plate support:
    `seg_seg_dist < half1 + o.w/2 + 2` and closest contact point `y >= pl.cy-2`; earlier
    plates are updated first within the same call.
16. **`spawn_level`**: legacy `shots`/`shells`/`ammo` are ignored; ammo is counted only
    from `bay` (unknown names → −1). `RES_X=RES_Y=0`. ERA binds to the first non-snap
    plate with `seg_seg_dist(era_axis, host_axis) < era.w/2 + host.w/2 + 4`, storing
    `hoff=(dx,dy,dang)`; else to the first pig with center distance `< pig.r + ERA_LN/2`,
    storing `(dx,dy)`. Unbound ERA keeps `host=None`. ERA `w` is fixed 5.0 px, `hits=1`,
    `eff_ke=eq`, `eff_he=eq*5`.
17. **Level data**: level 1's ERA `eq=320` (not editor default 30) so `eff_ke=320`,
    `eff_he=1600`. Level 0 has no ERA. See the `level_spawn` section above for counts and
    ammo.
18. **Pig icon**: `Pig.__init__` needs `up.BVVD_IMG` and `pygame.transform.smoothscale`;
    the generator installs a blank 100×100 SRCALPHA surface, with dummy SDL video and no
    display initialisation. Icon pixels/size are not part of any oracle comparison.
