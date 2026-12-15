#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Whole-shot gameplay oracle, derived from upstream handle_play's update block.

This complements oracle_scenarios.py (unit-level vectors) with integrated
multi-frame shots: spawn level → aim/launch → per-frame update order → auto
reload / win / lose. Rendering is not simulated; only physics and combat.

Run with a Python that can load .oracle-deps/pygame (on this Windows machine):
    py -3.12 scripts/gameplay_oracle.py
"""
from __future__ import annotations

import json
import math
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import oracle_scenarios as oz  # noqa: E402  (sets up pygame/upstream/BVVD_IMG)
up = oz.up

OUT_PATH = os.path.join(ROOT, "tests", "fixtures", "gameplay_vectors.json")
ANCHOR = up.ANCHOR
MAX_DRAG = up.MAX_DRAG
MAX_FRAMES_PER_SHOT = 2600


def _new_game(level_index=None, level=None):
    lv = level if level is not None else up.load_levels()[level_index]
    plates, pigs, ammo = up.spawn_level(lv, {})
    have = [i for i, d in enumerate(up.SHELLS) if ammo.get(d["name"], 0) > 0]
    sel = have[0] if have else 0
    g = {
        "plates": plates, "pigs": pigs, "ammo": ammo,
        "shell": up.Shell(up.SHELLS[sel], None),
        "over": None, "booms": [], "floats": [], "jets": [], "parts": [], "aim": None,
    }
    return g, sel


def _swap_shell(g, sel):
    ls = [i for i, d in enumerate(up.SHELLS) if g["ammo"].get(d["name"], 0) > 0]
    if ls and (sel not in ls or g["ammo"].get(up.SHELLS[sel]["name"], 0) <= 0):
        start = ls.index(sel) if sel in ls else 0
        for k in range(len(ls)):
            i = ls[(start + k) % len(ls)]
            if g["ammo"].get(up.SHELLS[i]["name"], 0) > 0:
                sel = i
                break
    g["shell"] = up.Shell(up.SHELLS[sel], None)
    return sel


def _add_float(txt, x, y, color=up.C_RED):
    g_cur["floats"].append([txt, x, y, 60, color])


def _explode(x, y, d, base_dir=0.0, jet_n=1):
    up.explode_g(g_cur, _add_float, x, y, d, base_dir, jet_n)


def _hit_plate(sh, pl, p0, p1):
    return up.hit_plate_g(g_cur, sh, pl, p0, p1, _explode, None, _add_float)


g_cur = None


def _step(g, mouse):
    """Exact copy of the simulation part of upstream handle_play (:838-968)."""
    global g_cur
    g_cur = g
    up._LOGIC_MOUSE[:] = mouse
    sh = g["shell"]
    sh.step()
    if sh.cd_plate is not None:
        cp = sh.cd_plate
        if (not cp.alive) or up.seg_seg_dist((sh.x, sh.y), (sh.x, sh.y), cp.p1, cp.p2) > cp.w / 2 + 6:
            sh.cooldown, sh.cd_plate = 0, None
    if sh.state == "fly" and sh.d.get("prox") and sh.t > 6:
        near = (sh.y + 8 >= up.GROUND or
                any(up.seg_seg_dist((sh.px, sh.py), (sh.x, sh.y), pl.p1, pl.p2) < up.PROX_R + pl.w / 2
                    for pl in g["plates"] if pl.alive) or
                any(p.alive and math.dist((sh.x, sh.y), (p.x, p.y)) < up.PROX_R + p.r for p in g["pigs"]))
        if near:
            bd = math.atan2(sh.vy, sh.vx) if not sh.d["boom_world"] else 0.0
            _explode(sh.x, sh.y, sh.d, bd, max(0, int(sh.d.get("jet_n", 1))))
            sh.state = "done"
    if sh.state == "fly":
        boom_here = getattr(sh, "pending_boom", None)
        if boom_here:
            bd = math.atan2(sh.vy, sh.vx) if not sh.d["boom_world"] else 0.0
            _explode(*boom_here, sh.d, bd, max(0, int(sh.d.get("jet_n", 1))))
            sh.state = "done"
    if sh.state == "fly":
        for pl in g["plates"]:
            if pl.alive and _hit_plate(sh, pl, (sh.px, sh.py), (sh.x, sh.y)):
                break
        if sh.state == "fly":
            for p in g["pigs"]:
                if not p.alive:
                    continue
                if up.seg_seg_dist((sh.px, sh.py), (sh.x, sh.y), (p.x, p.y), (p.x, p.y)) < p.r:
                    nx, ny = sh.px - p.x, sh.py - p.y
                    nl = math.hypot(nx, ny) or 1
                    nx, ny = nx / nl, ny / nl
                    sp = math.hypot(sh.vx, sh.vy) or 1
                    tx, ty = -ny, nx
                    cosa = abs(sh.vx * tx + sh.vy * ty) / sp
                    inc = math.degrees(math.acos(max(0.0, min(1.0, cosa))))
                    rico_a = sh.d.get("rico")
                    rico_a = rico_a * up.RICO_K_PIG if rico_a is not None else None
                    rico_ok = rico_a is not None and (inc + rico_a <= 90.0)
                    instant = (sh.fuz is not None and sh.fuz <= 1.0) or sh.d["typ"] == "HESH"
                    if rico_ok and not instant:
                        up.ricochet(sh, nx, ny)
                        sh.x = p.x + nx * (p.r + 12)
                        sh.y = p.y + ny * (p.r + 12)
                        _add_float("跳弹!", p.x, p.y - 30, up.C_BLUE)
                        up.sparks_local(g, p.x, p.y, 5, (210, 225, 255))
                    else:
                        p.alive = False
                        if instant:
                            sh.state = "done"
                            bd = math.atan2(sh.vy, sh.vx) if not sh.d["boom_world"] else 0.0
                            if sh.d["boom_ang"] is not None and sh.d["boom_pen"] > 0:
                                _explode(sh.x, sh.y, sh.d, bd, max(0, int(sh.d.get("jet_n", 1))))
                        else:
                            g["booms"].append([p.x, p.y, 24, 0])
                            sh.vx, sh.vy = sh.vx * 0.75, sh.vy * 0.75
                            sh.worn += up.PIG_TISSUE_MM * (p.r / 18.0)
                            if sh.fuz is not None and sh.fuz > 1.0:
                                sh.fuz -= up.PIG_TISSUE_MM * (p.r / 18.0)
                            if math.hypot(sh.vx, sh.vy) < 0.6:
                                sh.state = "done"
                    break
        if sh.state == "fly" and sh.y > up.GROUND - 8:
            chem = (sh.d["fill"] or 0) > 0 or sh.d["boom_pen"] > 0
            if sh.d["boom_ang"] is not None and sh.d["boom_pen"] > 0:
                bd = math.atan2(sh.vy, sh.vx) if not sh.d["boom_world"] else 0.0
                _explode(sh.x, up.GROUND - 4, sh.d, bd, max(0, int(sh.d.get("jet_n", 1))))
                sh.state = "done"
            elif not chem:
                sh.y = up.GROUND - 8
                sh.vy, sh.vx = -sh.vy * 0.45, sh.vx * 0.8
                up.sparks_local(g, sh.x, up.GROUND, 4, (120, 80, 40), 2.5)
            else:
                g["booms"].append([sh.x, up.GROUND - 6, 24, 0])
                sh.state = "done"
        if sh.state == "fly" and (sh.x < 6 or sh.x > up.W - 6 or sh.y < -60):
            if sh.d["boom_ang"] is not None and sh.d["boom_pen"] > 0:
                bd = math.atan2(sh.vy, sh.vx) if not sh.d["boom_world"] else 0.0
                _explode(sh.x, sh.y, sh.d, bd, max(0, int(sh.d.get("jet_n", 1))))
            sh.state = "done"
        if sh.state == "fly" and (math.hypot(sh.vx, sh.vy) < 0.6 or sh.x < -80 or sh.x > up.W + 80):
            sh.state = "done"

    for p in g["pigs"]:
        p.physics(g["plates"], g["floats"], g["pigs"])
    up.plates_fall(g["plates"])
    up.era_follow(g["plates"], g["pigs"])

    if not g["over"]:
        if not any(p.alive for p in g["pigs"]):
            g["over"] = "win"
        elif sh.state == "done":
            if any(v > 0 for v in g["ammo"].values()):
                g_sel[0] = _swap_shell(g, g_sel[0])
            else:
                g["over"] = "lose"
    return g


g_sel = [0]


def _aim_and_launch(g, sel_state, theta_deg, mouse_after=(900.0, 300.0)):
    """Replicate browser E2E drag at launch angle theta (0=right, -90=up)."""
    b = g["shell"]
    rad = math.radians(theta_deg)
    # pointer down on shell at anchor → shell.state='aim'
    b.state = "aim"
    # pointer move to mouse: pull point = anchor - (cosθ, sinθ)*MAX_DRAG
    mx = ANCHOR[0] - math.cos(rad) * MAX_DRAG
    my = ANCHOR[1] - math.sin(rad) * MAX_DRAG
    dx, dy = mx - ANCHOR[0], my - ANCHOR[1]
    d = math.hypot(dx, dy) or 1
    k = min(d, MAX_DRAG) / d
    b.x, b.y = ANCHOR[0] + dx * k, ANCHOR[1] + dy * k
    # pointer up → releaseAim
    dx, dy = ANCHOR[0] - b.x, ANCHOR[1] - b.y
    g["ammo"][b.d["name"]] = max(0, g["ammo"].get(b.d["name"], 0) - 1)
    b.launch(dx * up.POWER_BASE, dy * up.POWER_BASE)
    return mouse_after


def _snapshot_shell(sh, sel):
    return {
        "name": sh.d["name"] if hasattr(sh, "d") else up.SHELLS[sel]["name"],
        "x": sh.x, "y": sh.y, "vx": sh.vx, "vy": sh.vy, "state": sh.state,
        "dist": sh.dist, "t": sh.t, "cooldown": sh.cooldown, "worn": sh.worn, "fuz": sh.fuz,
    }


def _snapshot(g, sel, frames_total, per_shot):
    sh = g["shell"]
    return {
        "over": g["over"],
        "selected": up.SHELLS[sel]["name"],
        "selected_index": sel,
        "frames_total": frames_total,
        "shots": per_shot,
        "ammo": dict(g["ammo"]),
        "pigs": [{"x": p.x, "y": p.y, "r": p.r, "alive": p.alive, "vx": p.vx, "vy": p.vy} for p in g["pigs"]],
        "plates": [{"cx": p.cx, "cy": p.cy, "ln": p.ln, "t": p.t, "ang": p.ang, "arn": p.arn,
                    "alive": p.alive, "hits": p.hits, "ghost": p.ghost, "w": p.w,
                    "p1": list(p.p1), "p2": list(p.p2)} for p in g["plates"]],
        "shell": _snapshot_shell(sh, g_sel[0]),
        "floats": [list(f) for f in g["floats"]],
        "booms": [list(b) for b in g["booms"]],
        "jets": [{"x": j[0], "y": j[1], "r": j[2], "span_deg": j[3], "a0": j[5],
                  "start_frame": j[6], "reaches": list(j[7])} for j in g["jets"]],
    }


def run_scenario(sc):
    global g_sel
    if "level" in sc:
        g, sel = _new_game(level=sc["level"])
    else:
        g, sel = _new_game(level_index=sc["level_index"])
    g_sel[0] = sel
    frames_total = 0
    per_shot = []
    for theta in sc["angles"]:
        if g["over"]:
            break
        if g["shell"].state != "ready":
            raise RuntimeError("shell not ready before shot: %s" % sc["name"])
        _aim_and_launch(g, sel, theta)
        frames = 0
        while frames < MAX_FRAMES_PER_SHOT:
            _step(g, (900.0, 300.0))
            frames += 1
            frames_total += 1
            if g["over"] or g["shell"].state == "ready":
                break
        sel = g_sel[0]
        per_shot.append({
            "theta": theta, "frames": frames,
            "over": g["over"], "selected": up.SHELLS[sel]["name"],
            "pigs_alive": [p.alive for p in g["pigs"]],
            "plates_alive": sum(1 for p in g["plates"] if p.alive),
        })
    return _snapshot(g, g_sel[0], frames_total, per_shot)


def build():
    scenarios = [
        {"name": "L0_M62_theta_-15", "level_index": 0, "angles": [-15]},
        {"name": "L0_M62_theta_-32.5", "level_index": 0, "angles": [-32.5]},
        {"name": "L0_M62_theta_7.5", "level_index": 0, "angles": [7.5]},
        {"name": "L0_M62_theta_0", "level_index": 0, "angles": [0]},
        {"name": "L0_three_shots", "level_index": 0, "angles": [-15, -7.5, -85]},
        {"name": "L0_five_rapid", "level_index": 0, "angles": [-15, -15, -15, -15, -15]},
        {"name": "L1_M392_theta_-15", "level_index": 1, "angles": [-15]},
        {"name": "L1_M392_theta_0", "level_index": 1, "angles": [0]},
        {"name": "L1_M392_theta_-35", "level_index": 1, "angles": [-35]},
        {"name": "L1_three_shots", "level_index": 1, "angles": [-15, -35, 5]},
        {"name": "range_HE_theta_0", "level": {
            "name": "靶场测试", "shots": 10, "shells": None, "ammo": None, "magazine": [],
            "bay": ["3OF45"], "plates": [], "pigs": [{"x": 450, "y": 500, "r": 20}],
        }, "angles": [0]},
        {"name": "range_HE_theta_-15", "level": {
            "name": "靶场测试", "shots": 10, "shells": None, "ammo": None, "magazine": [],
            "bay": ["3OF45"], "plates": [], "pigs": [{"x": 450, "y": 500, "r": 20}],
        }, "angles": [-15, -15]},
    ]
    out = []
    for sc in scenarios:
        exp = run_scenario(sc)
        # fixture stores only expected per-shot theta; snapshots include floats (no ttl changes because we don't step visuals)
        out.append({"name": sc["name"], "input": sc, "expected": exp})
    meta = {
        "schema_version": 1,
        "generator": "scripts/gameplay_oracle.py",
        "description": "Integrated multi-frame shot vectors from upstream handle_play update order; rendering/animation aging is not simulated.",
        "upstream_sha256": oz.sha256_file(os.path.join(oz.UPSTREAM_DIR, "angry3bm60.py")),
        "conventions": {
            "mouse": "每帧鼠标固定为 [900,300]，与 oracle_scenarios 的默认 _LOGIC_MOUSE 一致",
            "floats": "不推进绘制计时，故 floats 保留所有历史 [text,x,y,60,color]；JS 对照时同样不要调用 stepEffects",
            "jets": "不记录 jets color（固定 FAN_COL）",
            "angles": "theta 是发射方向角（度）；鼠标拖拽点 = ANCHOR - (cosθ,sinθ)*MAX_DRAG",
        },
    }
    return {"meta": meta, "scenarios": out}


def main():
    out = build()
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8", newline="\n") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print("gameplay oracle: %d scenarios -> %s (%d bytes)" % (
        len(out["scenarios"]), OUT_PATH, os.path.getsize(OUT_PATH)))
    for sc in out["scenarios"]:
        e = sc["expected"]
        print("  %-24s shots=%d frames=%-5d over=%s pigs=%s selected=%s" % (
            sc["name"], len(e["shots"]), e["frames_total"], e["over"],
            [p["alive"] for p in e["pigs"]], e["selected"]))


if __name__ == "__main__":
    main()
