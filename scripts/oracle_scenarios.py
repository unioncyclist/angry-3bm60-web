#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Deterministic oracle vector generator for the browser port.

Runs the real upstream simulation code (``upstream-repo/angry3bm60.py``)
headlessly with pygame's dummy video/audio drivers, and writes exact-input /
exact-output vectors to ``tests/fixtures/oracle_vectors.json``.

Usage (from anywhere)::

    python scripts/oracle_scenarios.py            # regenerate the fixture
    python scripts/oracle_scenarios.py --check    # exit 1 if the fixture is stale
    python scripts/oracle_scenarios.py --out PATH # write somewhere else

pygame is imported from ``.oracle-deps`` when that folder exists, e.g.::

    python -m pip install --target .oracle-deps pygame==2.6.1

The upstream module never enters ``main()``: only its data constants, helper
functions and classes are imported.  The only mutation applied to the imported
module is replacing ``BVVD_IMG`` with a plain SRCALPHA Surface so that
``Pig.__init__`` can run without the game's window.  Sparks use the ``random``
module; each case that can spawn sparks seeds it first.  Sparks (``g["parts"]``)
are never part of the recorded expected state.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import re
import sys

# Importing upstream-repo/angry3bm60.py must not leave __pycache__ behind in the
# read-only upstream checkout.
sys.dont_write_bytecode = True

# ---------------------------------------------------------------------------
# Headless upstream import
# ---------------------------------------------------------------------------
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DEPS = os.path.join(ROOT, ".oracle-deps")
if os.path.isdir(DEPS) and DEPS not in sys.path:
    sys.path.insert(0, DEPS)

os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
os.environ.setdefault("SDL_AUDIODRIVER", "dummy")
os.environ.setdefault("PYGAME_HIDE_SUPPORT_PROMPT", "1")

UPSTREAM_DIR = os.path.join(ROOT, "upstream-repo")
if UPSTREAM_DIR not in sys.path:
    sys.path.insert(0, UPSTREAM_DIR)


def _probe_pygame(exe, prefix=()):
    """True when ``exe`` can import the pygame installed in .oracle-deps."""
    import subprocess
    code = "import sys; sys.path.insert(0, %r); import pygame; print(pygame.version.ver)" % DEPS
    try:
        r = subprocess.run([exe, *prefix, "-c", code], stdout=subprocess.PIPE,
                           stderr=subprocess.PIPE, timeout=90)
        return r.returncode == 0
    except Exception:
        return False


def _find_python_with_working_pygame():
    """Find a Windows CPython whose ABI matches the wheel in .oracle-deps.

    Needed when ``python`` on PATH is a different build (for example an MSYS2
    Python that cannot load the MSVC CPython extension modules).
    """
    import glob
    import shutil
    import subprocess

    py = shutil.which("py")
    minors = []
    for p in glob.glob(os.path.join(DEPS, "pygame", "base.cp*.pyd")):
        m = re.match(r"base\.cp(\d)(\d+)-", os.path.basename(p))
        if m:
            minors.append("%s.%s" % (m.group(1), m.group(2)))
    minors = list(dict.fromkeys(minors))

    candidates = []
    if py:
        for minor in minors:
            candidates.append((py, ["-" + minor]))
        try:
            out = subprocess.run([py, "-0p"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                 text=True, timeout=30).stdout
        except Exception:
            out = ""
        for line in out.splitlines():
            m = re.search(r"([A-Za-z]:\\.*?python(?:\d+(?:\.\d+)?)?\.exe)\s*$", line.strip(), re.I)
            if m:
                candidates.append((m.group(1), []))
    for minor in (minors or ["3.12", "3.13", "3.11"]):
        tag = "Python" + minor.replace(".", "")
        local = os.environ.get("LOCALAPPDATA")
        if local:
            candidates.append((os.path.join(local, "Programs", "Python", tag, "python.exe"), []))
        candidates.append((os.path.join("C:\\", tag, "python.exe"), []))

    seen = set()
    for exe, prefix in candidates:
        key = (exe, tuple(prefix))
        if key in seen:
            continue
        seen.add(key)
        if not (os.path.exists(exe) or shutil.which(exe)):
            continue
        if _probe_pygame(exe, prefix):
            return exe, prefix
    return None


try:
    import pygame  # noqa: F401  (must come after the SDL env vars)
    _PYGAME_IMPORT_ERROR = None
except Exception as _exc:  # e.g. MSYS2 python loading a win_amd64 wheel
    _PYGAME_IMPORT_ERROR = _exc

if _PYGAME_IMPORT_ERROR is not None:
    if __name__ == "__main__":
        import subprocess as _subprocess
        _alt = _find_python_with_working_pygame()
        if _alt is None:
            raise SystemExit(
                "cannot import pygame from %s with %s (%s). Install a matching wheel: "
                "python -m pip install --target .oracle-deps pygame==2.6.1"
                % (DEPS, sys.executable, _PYGAME_IMPORT_ERROR)
            )
        _exe, _prefix = _alt
        raise SystemExit(_subprocess.call([_exe, *_prefix, os.path.abspath(__file__), *sys.argv[1:]]))
    raise _PYGAME_IMPORT_ERROR

import angry3bm60 as up  # noqa: E402  (module import only; no main())

# Pig.__init__ scales a global icon surface.  A blank surface is enough for
# headless construction; we never draw anything.
up.BVVD_IMG = pygame.Surface((100, 100), pygame.SRCALPHA)

OUT_PATH = os.path.join(ROOT, "tests", "fixtures", "oracle_vectors.json")
FIXTURE_LIMIT_BYTES = 250 * 1024
SEED = 20261215

RHA = "轧压均质"
CAST = "铸造"
WOOD = "木头"
ERA = "爆反"

C_RED = list(up.C_RED)
C_BLUE = list(up.C_BLUE)
C_ORANGE = [255, 170, 60]

KIND_ORDER = [
    "geometry",
    "ricochet",
    "pierce_slow_k",
    "shell_pen",
    "shell_angle",
    "shell_launch",
    "hit_plate",
    "fan_damage",
    "plates_fall",
    "pig_physics",
    "level_spawn",
]


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------
def jval(v):
    """Recursively turn tuples into lists and reject non-finite floats."""
    if isinstance(v, dict):
        return {k: jval(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [jval(x) for x in v]
    if isinstance(v, float):
        if not math.isfinite(v):
            raise ValueError("non-finite float in fixture: %r" % (v,))
    return v


def make_case(name, kind, inp, expected):
    return {"name": name, "kind": kind, "input": jval(inp), "expected": jval(expected)}


def plate_spec(pid, cx, cy, ln, t, ang=0.0, arn=RHA, eq=None):
    return {
        "id": pid,
        "cx": float(cx),
        "cy": float(cy),
        "ln": float(ln),
        "t": float(t),
        "ang": float(ang),
        "arn": arn,
        "eq": None if eq is None else float(eq),
    }


def pig_spec(pid, x, y, r, alive=True, vx=0.0, vy=0.0):
    return {"id": pid, "x": float(x), "y": float(y), "r": float(r),
            "alive": bool(alive), "vx": float(vx), "vy": float(vy)}


def plate_from_spec(spec):
    return up.Plate(spec["cx"], spec["cy"], spec["ln"], spec["t"],
                    spec.get("ang", 0.0), spec.get("arn", RHA), spec.get("eq"))


def pig_from_spec(spec):
    p = up.Pig(spec["x"], spec["r"], y=spec.get("y"))
    p.alive = bool(spec.get("alive", True))
    p.vx = float(spec.get("vx", 0.0))
    p.vy = float(spec.get("vy", 0.0))
    return p


def plate_snapshot(pl, pid=None):
    out = {
        "alive": bool(pl.alive),
        "hits": pl.hits,
        "ghost": pl.ghost,
        "w": pl.w,
        "p1": list(pl.p1),
        "p2": list(pl.p2),
        "hp": pl.hp,
        "maxhp": pl.maxhp,
        "eff_ke": pl.eff_ke(),
        "eff_he": pl.eff_he(),
    }
    if pid is not None:
        out = {"id": pid, **out}
    return out


def pig_snapshot(p, pid=None):
    out = {"x": p.x, "y": p.y, "r": p.r, "alive": bool(p.alive), "vx": p.vx, "vy": p.vy}
    if pid is not None:
        out = {"id": pid, **out}
    return out


def jet_snapshot(j):
    """Upstream jets tuple: [x, y, r, span_deg, color, a0, start_frame, reaches]."""
    return {
        "x": j[0],
        "y": j[1],
        "r": j[2],
        "span_deg": j[3],
        "color": list(j[4]),
        "a0": j[5],
        "start_frame": j[6],
        "reaches": [float(v) for v in j[7]],
    }


# ---------------------------------------------------------------------------
# Shell state (de)serialisation
# ---------------------------------------------------------------------------
def shell_state_json(sh, plate_rev=None):
    """State needed to recreate the shell (no derived values)."""
    cd = None
    if sh.cd_plate is not None:
        cd = plate_rev.get(id(sh.cd_plate)) if plate_rev else None
    return {
        "x": sh.x, "y": sh.y, "px": sh.px, "py": sh.py,
        "vx": sh.vx, "vy": sh.vy,
        "state": sh.state,
        "dist": sh.dist,
        "t": sh.t,
        "ghead": sh.ghead,
        "drop": sh.drop,
        "cooldown": sh.cooldown,
        "cd_plate": cd,
        "worn": sh.worn,
        "fuz": sh.fuz,
        "pending_boom": None if sh.pending_boom is None else list(sh.pending_boom),
        "trail": [[p[0], p[1]] for p in sh.trail],
    }


def shell_full_json(sh, plate_rev=None):
    out = shell_state_json(sh, plate_rev)
    out["pen"] = sh.pen()
    out["jet_pen_now"] = sh.jet_pen_now()
    return out


def apply_shell_state(sh, state, plate_by_id=None):
    for k, v in (state or {}).items():
        if k in ("pen", "jet_pen_now", "trail_size"):
            continue
        if k == "cd_plate":
            sh.cd_plate = None if v is None else plate_by_id[v]
        elif k == "trail":
            sh.trail = [(p[0], p[1]) for p in v]
        elif k == "pending_boom":
            sh.pending_boom = None if v is None else tuple(v)
        else:
            setattr(sh, k, v)


def make_shell(name, state=None, plate_by_id=None):
    sh = up.Shell(up.SHELL_DICT[name], None)
    apply_shell_state(sh, state, plate_by_id)
    return sh


# ---------------------------------------------------------------------------
# 1) geometry helpers
# ---------------------------------------------------------------------------
def geometry_cases():
    cases = []

    def add(name, inp, exp):
        cases.append(make_case("geometry." + name, "geometry", inp, exp))

    # ---- seg_closest / seg_dist -------------------------------------------
    closest_samples = [
        ("projection_inside", (3.0, 4.0, 0.0, 0.0, 10.0, 0.0)),
        ("clamped_to_start", (-5.0, 3.0, 0.0, 0.0, 10.0, 0.0)),
        ("clamped_to_end", (15.0, -2.0, 0.0, 0.0, 10.0, 0.0)),
        ("degenerate_segment", (3.0, 4.0, 2.0, 2.0, 2.0, 2.0)),
        ("diagonal_inside", (2.0, 4.0, 0.0, 0.0, 6.0, 2.0)),
        ("endpoint_exact", (10.0, 5.0, 0.0, 0.0, 10.0, 0.0)),
    ]
    keys = ("px", "py", "x1", "y1", "x2", "y2")
    for suffix, args in closest_samples:
        x, y = up.seg_closest(*args)
        add("seg_closest." + suffix, dict(zip(keys, args)), {"x": x, "y": y})

    dist_samples = [
        ("inside", (3.0, 4.0, 0.0, 0.0, 10.0, 0.0)),
        ("before_start", (-5.0, 3.0, 0.0, 0.0, 10.0, 0.0)),
        ("past_end", (15.0, -2.0, 0.0, 0.0, 10.0, 0.0)),
        ("diagonal", (0.0, 0.0, 4.0, 0.0, 4.0, 3.0)),
        ("degenerate_segment", (3.0, 4.0, 2.0, 2.0, 2.0, 2.0)),
        ("endpoint_exact", (10.0, 5.0, 0.0, 0.0, 10.0, 0.0)),
    ]
    for suffix, args in dist_samples:
        add("seg_dist." + suffix, dict(zip(keys, args)), {"distance": up.seg_dist(*args)})

    # ---- seg_seg_dist ------------------------------------------------------
    segseg_samples = [
        ("crossing", [[0.0, 0.0], [10.0, 10.0]], [[0.0, 10.0], [10.0, 0.0]]),
        ("parallel", [[0.0, 0.0], [10.0, 0.0]], [[0.0, 5.0], [10.0, 5.0]]),
        ("collinear_overlap", [[0.0, 0.0], [10.0, 0.0]], [[5.0, 0.0], [15.0, 0.0]]),
        ("endpoint_gap", [[0.0, 0.0], [3.0, 4.0]], [[6.0, 8.0], [6.0, 0.0]]),
        ("t_junction", [[5.0, 0.0], [5.0, 10.0]], [[0.0, 5.0], [10.0, 5.0]]),
        ("detached_diagonal", [[0.0, 0.0], [10.0, 0.0]], [[12.0, 5.0], [20.0, 9.0]]),
    ]
    for suffix, a, b in segseg_samples:
        add("seg_seg_dist." + suffix, {"a": a, "b": b},
            {"distance": up.seg_seg_dist(tuple(a[0]), tuple(a[1]), tuple(b[0]), tuple(b[1]))})

    # ---- ray_seg_len -------------------------------------------------------
    ray_samples = [
        ("hit_unit_ray", dict(x0=0.0, y0=0.0, dx=1.0, dy=0.0, maxlen=200.0, p1=[100.0, -10.0], p2=[100.0, 10.0])),
        ("diagonal_ray", dict(x0=0.0, y0=0.0, dx=1.0, dy=1.0, maxlen=100.0, p1=[20.0, 0.0], p2=[20.0, 40.0])),
        ("vertical_ray", dict(x0=0.0, y0=0.0, dx=0.0, dy=1.0, maxlen=50.0, p1=[-10.0, 20.0], p2=[10.0, 30.0])),
        ("parallel_ray_and_segment", dict(x0=0.0, y0=0.0, dx=1.0, dy=0.0, maxlen=200.0, p1=[10.0, 5.0], p2=[20.0, 5.0])),
        ("collinear_segment", dict(x0=0.0, y0=0.0, dx=1.0, dy=0.0, maxlen=200.0, p1=[10.0, 0.0], p2=[20.0, 0.0])),
        ("t_exactly_2_is_rejected", dict(x0=0.0, y0=0.0, dx=1.0, dy=0.0, maxlen=200.0, p1=[2.0, -10.0], p2=[2.0, 10.0])),
        ("t_below_2_is_rejected", dict(x0=0.0, y0=0.0, dx=1.0, dy=0.0, maxlen=200.0, p1=[1.5, -10.0], p2=[1.5, 10.0])),
        ("t_negative_behind_origin", dict(x0=0.0, y0=0.0, dx=1.0, dy=0.0, maxlen=200.0, p1=[-100.0, -10.0], p2=[-100.0, 10.0])),
        ("beyond_maxlen", dict(x0=0.0, y0=0.0, dx=1.0, dy=0.0, maxlen=99.999, p1=[100.0, -10.0], p2=[100.0, 10.0])),
        ("exactly_at_maxlen", dict(x0=0.0, y0=0.0, dx=1.0, dy=0.0, maxlen=100.0, p1=[100.0, -10.0], p2=[100.0, 10.0])),
        ("segment_parameter_s_out_of_range", dict(x0=0.0, y0=0.0, dx=1.0, dy=0.0, maxlen=200.0, p1=[100.0, 10.0], p2=[120.0, 20.0])),
        ("non_unit_direction_t_is_parameter_not_distance", dict(x0=0.0, y0=0.0, dx=2.0, dy=0.0, maxlen=100.0, p1=[100.0, -10.0], p2=[100.0, 10.0])),
    ]
    for suffix, kw in ray_samples:
        inp = dict(kw)
        exp = {"length": up.ray_seg_len(kw["x0"], kw["y0"], kw["dx"], kw["dy"], kw["maxlen"],
                                       tuple(kw["p1"]), tuple(kw["p2"]))}
        add("ray_seg_len." + suffix, inp, exp)

    # ---- in_fan ------------------------------------------------------------
    def fan_dirs(degs):
        out = []
        for d in degs:
            a = math.radians(d)
            out.append({"dx": math.cos(a), "dy": math.sin(a), "angle_deg": float(d)})
        return out

    fan_samples = [
        ("first_quadrant", dict(a0=0.0, a1=math.pi / 2.0),
         [dict(dx=1.0, dy=1.0), dict(dx=0.5, dy=0.5), dict(dx=-1.0, dy=1.0), dict(dx=1.0, dy=-1.0)]),
        ("boundaries_inclusive", dict(a0=0.0, a1=math.pi / 2.0),
         [dict(dx=1.0, dy=0.0), dict(dx=0.0, dy=1.0), dict(dx=0.0, dy=-1.0), dict(dx=-1.0, dy=0.0)]),
        ("wrap_across_zero", dict(a0=math.radians(350.0), a1=math.radians(20.0)), fan_dirs([340, 350, 355, 5, 10, 20, 21, 180])),
        ("span_2pi_collapses_to_zero_due_to_modulo", dict(a0=0.0, a1=2.0 * math.pi), fan_dirs([0, 10, 90, 180, 359])),
        ("zero_span_matches_only_exact_angle", dict(a0=0.5, a1=0.5),
         [dict(dx=math.cos(0.5), dy=math.sin(0.5)), dict(dx=1.0, dy=0.0), dict(dx=math.cos(0.6), dy=math.sin(0.6))]),
    ]
    for suffix, angles, samples in fan_samples:
        res = [up.in_fan(s["dx"], s["dy"], angles["a0"], angles["a1"]) for s in samples]
        add("in_fan." + suffix, {"a0": angles["a0"], "a1": angles["a1"], "samples": samples},
            {"results": res})

    # ---- seg_rect_hit ------------------------------------------------------
    rect_samples = [
        ("horizontal_from_above", dict(p0=[100.0, 40.0], p1=[100.0, 160.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=0.0)),
        ("horizontal_from_below", dict(p0=[100.0, 160.0], p1=[100.0, 40.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=0.0)),
        ("horizontal_from_right_along_long_axis", dict(p0=[220.0, 100.0], p1=[-20.0, 100.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=0.0)),
        ("vertical_plate_from_left", dict(p0=[40.0, 100.0], p1=[160.0, 100.0], cx=100.0, cy=100.0, ln=200.0, ang=-90.0, w=20.0, slack=0.0)),
        ("rotated_30_from_left_horizontal_sweep", dict(p0=[0.0, 100.0], p1=[200.0, 100.0], cx=100.0, cy=100.0, ln=200.0, ang=30.0, w=20.0, slack=0.0)),
        ("rotated_neg_60_vertical_down_sweep", dict(p0=[150.0, 20.0], p1=[150.0, 220.0], cx=150.0, cy=120.0, ln=180.0, ang=-60.0, w=14.0, slack=0.0)),
        ("rotated_75_from_right_horizontal_sweep", dict(p0=[340.0, 200.0], p1=[60.0, 200.0], cx=200.0, cy=200.0, ln=220.0, ang=75.0, w=12.0, slack=0.0)),
        ("rotated_45_perpendicular_sweep", dict(p0=[270.71067811865476, 79.28932188134524], p1=[129.28932188134524, 220.71067811865476], cx=200.0, cy=150.0, ln=160.0, ang=45.0, w=16.0, slack=0.0)),
        ("slack_8_expands_plate_on_all_sides", dict(p0=[100.0, 40.0], p1=[100.0, 160.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=8.0)),
        ("start_inside_returns_none", dict(p0=[100.0, 95.0], p1=[100.0, 200.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=0.0)),
        ("start_inside_slack_expanded_box_returns_none", dict(p0=[100.0, 84.0], p1=[100.0, 200.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=8.0)),
        ("both_endpoints_inside_returns_none", dict(p0=[100.0, 95.0], p1=[100.0, 105.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=0.0)),
        ("start_exactly_on_entry_face_returns_none", dict(p0=[100.0, 90.0], p1=[100.0, 160.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=0.0)),
        ("parallel_outside_thickness_misses", dict(p0=[0.0, 130.0], p1=[200.0, 130.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=0.0)),
        ("segment_ends_above_plate_misses", dict(p0=[100.0, 20.0], p1=[100.0, 50.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=0.0)),
        ("zero_length_segment_inside_returns_none", dict(p0=[100.0, 100.0], p1=[100.0, 100.0], cx=100.0, cy=100.0, ln=200.0, ang=0.0, w=20.0, slack=0.0)),
    ]
    for suffix, kw in rect_samples:
        hit = up.seg_rect_hit(tuple(kw["p0"]), tuple(kw["p1"]), kw["cx"], kw["cy"],
                              kw["ln"], kw["ang"], kw["w"], kw["slack"])
        exp = None if hit is None else {"point": list(hit[0]), "normal": list(hit[1])}
        add("seg_rect_hit." + suffix, dict(kw), exp)

    return cases


# ---------------------------------------------------------------------------
# 2) ricochet + pierce_slow_k
# ---------------------------------------------------------------------------
def ricochet_cases():
    samples = [
        {"vx": 3.0, "vy": 4.0, "nx": 0.0, "ny": -1.0},
        {"vx": 5.0, "vy": -2.0, "nx": 1.0, "ny": 0.0},
        {"vx": -3.0, "vy": 4.0, "nx": 0.6, "ny": 0.8},
        {"vx": 10.0, "vy": 0.01, "nx": 0.0, "ny": -1.0},
        {"vx": -4.0, "vy": -6.0, "nx": 0.8, "ny": 0.6},
        # Deliberately non-unit normal: upstream does not normalise it.
        {"vx": 2.5, "vy": 3.5, "nx": 0.0, "ny": 2.0},
    ]
    results = []
    for s in samples:
        sh = type("Sh", (), {})()
        sh.vx, sh.vy = s["vx"], s["vy"]
        up.ricochet(sh, s["nx"], s["ny"])
        results.append({"vx": sh.vx, "vy": sh.vy})
    return [make_case("ricochet.update_vectors", "ricochet",
                      {"formula": "dot = vx*nx + vy*ny; vx' = (vx - dot*nx)*0.85 - dot*nx*0.25; vy' likewise",
                       "samples": samples},
                      {"results": results})]


def pierce_slow_k_cases():
    samples = [
        {"pen_now": 100.0, "eff": 0.0, "chem": False},
        {"pen_now": 100.0, "eff": 10.0, "chem": False},
        {"pen_now": 100.0, "eff": 19.999, "chem": False},
        {"pen_now": 100.0, "eff": 20.0, "chem": False},
        {"pen_now": 100.0, "eff": 20.001, "chem": False},
        {"pen_now": 100.0, "eff": 25.0, "chem": False},
        {"pen_now": 100.0, "eff": 50.0, "chem": False},
        {"pen_now": 100.0, "eff": 60.0, "chem": False},
        {"pen_now": 100.0, "eff": 100.0, "chem": False},
        {"pen_now": 100.0, "eff": 150.0, "chem": False},
        {"pen_now": 0.0, "eff": 10.0, "chem": False},
        {"pen_now": 100.0, "eff": 35.0, "chem": True},
        {"pen_now": 100.0, "eff": 80.0, "chem": True},
        {"pen_now": 100.0, "eff": 10.0, "chem": True},
        {"pen_now": 100.0, "eff": 0.0, "chem": True},
        {"pen_now": 100.0, "eff": 100.0, "chem": True},
    ]
    results = [up.pierce_slow_k(s["pen_now"], s["eff"], s["chem"]) for s in samples]
    return [make_case("pierce_slow_k.values", "pierce_slow_k",
                      {"formula": "frac=eff/pen_now (pen_now>0 else 1); keep=clamp(1-max(0,frac-0.20)*1.3, 0.61, 1.0); *0.8 if chem",
                       "samples": samples},
                      {"results": results})]


# ---------------------------------------------------------------------------
# 3) Shell.pen / angle / launch
# ---------------------------------------------------------------------------
def shell_pen_cases():
    specs = [
        ("3BM60_APFSDS_dist0_worn0", "3BM60", 0.0, 0.0),
        ("3BM60_APFSDS_dist300_worn0", "3BM60", 300.0, 0.0),
        ("3BM60_APFSDS_dist900_worn0", "3BM60", 900.0, 0.0),
        ("3BM60_APFSDS_dist900_worn100", "3BM60", 900.0, 100.0),
        ("3BM60_APFSDS_dist900_worn500_clamped_to_0", "3BM60", 900.0, 500.0),
        ("3BM60_APFSDS_dist90000_decay_capped", "3BM60", 90000.0, 0.0),
        ("M93_APCR_dist0_worn0", "M93 shot", 0.0, 0.0),
        ("M93_APCR_dist300_worn0", "M93 shot", 300.0, 0.0),
        ("M93_APCR_dist900_worn0", "M93 shot", 900.0, 0.0),
        ("M93_APCR_dist900_worn50", "M93 shot", 900.0, 50.0),
        ("M79_AP_other_dist0_worn0", "M79 shot", 0.0, 0.0),
        ("M79_AP_other_dist300_worn0", "M79 shot", 300.0, 0.0),
        ("M79_AP_other_dist900_worn0", "M79 shot", 900.0, 0.0),
        ("M62_APCBC_other_dist300_worn0", "M62 shell", 300.0, 0.0),
        ("M62_APCBC_other_dist900_worn30", "M62 shell", 900.0, 30.0),
        ("M456_HEAT_pen_null_is_0", "M456", 300.0, 0.0),
        ("M107_HE_pen_null_is_0", "M107", 300.0, 0.0),
        ("T152_HESH_pen_null_is_0", "T152", 300.0, 0.0),
    ]
    cases = []
    for name, shell, dist, worn in specs:
        sh = make_shell(shell, {"dist": dist, "worn": worn})
        cases.append(make_case("shell_pen." + name, "shell_pen",
                               {"shell": shell, "state": {"dist": dist, "worn": worn}},
                               {"pen": sh.pen(), "jet_pen_now": sh.jet_pen_now()}))
    return cases


def shell_angle_cases():
    ax, ay = up.ANCHOR
    specs = [
        ("ready_at_anchor", "3BM60", {"state": "ready", "x": ax, "y": ay, "vx": 0.0, "vy": 0.0}),
        ("ready_away_from_anchor", "3BM60", {"state": "ready", "x": ax + 55.0, "y": ay - 70.0, "vx": 3.0, "vy": -4.0}),
        ("aim_lower_left_of_anchor", "3BM60", {"state": "aim", "x": ax - 30.0, "y": ay + 40.0, "vx": 0.0, "vy": 0.0}),
        ("aim_upper_right_of_anchor", "3BM60", {"state": "aim", "x": ax + 40.0, "y": ay - 30.0, "vx": 0.0, "vy": 0.0}),
        ("aim_exactly_at_anchor_falls_back", "3BM60", {"state": "aim", "x": ax, "y": ay, "vx": 0.0, "vy": 0.0}),
        ("fly_right", "3BM60", {"state": "fly", "x": 300.0, "y": 200.0, "vx": 5.0, "vy": 0.0}),
        ("fly_down", "3BM60", {"state": "fly", "x": 300.0, "y": 200.0, "vx": 0.0, "vy": 5.0}),
        ("fly_left", "3BM60", {"state": "fly", "x": 300.0, "y": 200.0, "vx": -5.0, "vy": 0.0}),
        ("fly_up", "3BM60", {"state": "fly", "x": 300.0, "y": 200.0, "vx": 0.0, "vy": -5.0}),
        ("fly_diagonal_down_right_3_4", "3BM60", {"state": "fly", "x": 300.0, "y": 200.0, "vx": 3.0, "vy": 4.0}),
        ("fly_diagonal_up_left_neg3_neg4", "3BM60", {"state": "fly", "x": 300.0, "y": 200.0, "vx": -3.0, "vy": -4.0}),
        ("done_with_offset_returns_default", "3BM60", {"state": "done", "x": ax + 40.0, "y": ay - 30.0, "vx": 3.0, "vy": 4.0}),
    ]
    cases = []
    for name, shell, state in specs:
        sh = make_shell(shell, state)
        cases.append(make_case("shell_angle." + name, "shell_angle",
                               {"shell": shell, "state": state}, {"angle": sh.angle()}))
    return cases


def shell_launch_cases():
    cases = []

    def launch_case(name, shell, launch):
        sh = make_shell(shell)
        sh.launch(float(launch[0]), float(launch[1]))
        cases.append(make_case("shell_launch." + name, "shell_launch",
                               {"shell": shell, "launch": [float(launch[0]), float(launch[1])]},
                               {"shell": shell_full_json(sh), "spd": sh.d["spd"],
                                "guided": sh.d["guided"], "top_attack": sh.d["top_attack"]}))

    launch_case("3BM60_unguided", "3BM60", (60.0, -20.0))
    launch_case("TOW2A_guided_tandem", "TOW-2A", (60.0, -20.0))
    launch_case("TOW2B_guided_top_attack", "TOW-2B", (40.0, 10.0))
    launch_case("M456_HEATFS_instant_fuze", "M456", (50.0, 30.0))

    # One guided step with the module-level mouse injected.  TOW-2A launched
    # with (60,-20) has |v| ~ 4.33 px/frame, so GUIDE_ACC is not clamped.
    def step_case(name, shell, launch, mouse):
        sh = make_shell(shell)
        sh.launch(float(launch[0]), float(launch[1]))
        initial = shell_state_json(sh)
        old = list(up._LOGIC_MOUSE)
        up._LOGIC_MOUSE[:] = [float(mouse[0]), float(mouse[1])]
        try:
            sh.step()
        finally:
            up._LOGIC_MOUSE[:] = old
        cases.append(make_case("shell_launch." + name, "shell_launch",
                               {"shell": shell, "initial_state": initial, "mouse": [float(mouse[0]), float(mouse[1])]},
                               {"shell": shell_full_json(sh)}))

    step_case("guided_step_turns_by_turn_limit_towards_mouse", "TOW-2A", (60.0, -20.0), (150.0, 0.0))
    step_case("guided_step_mouse_behind_keeps_heading", "TOW-2A", (60.0, -20.0), (50.0, 500.0))
    return cases


# ---------------------------------------------------------------------------
# 4) hit_plate_g
# ---------------------------------------------------------------------------
def oblique_down_seg(cx, cy, ln, t, theta_deg, back=120.0, fwd=120.0, slack=8.0, arn=RHA, eq=None):
    """Segment that enters a *horizontal* plate through its top (expanded) face
    at incidence ``theta_deg`` from the normal, moving down and to the right."""
    pl = up.Plate(cx, cy, ln, t, 0.0, arn, eq)
    th = math.radians(theta_deg)
    ux, uy = math.sin(th), math.cos(th)
    hw = pl.w / 2.0
    ex = cx - (hw + slack) * math.tan(th)
    ey = cy - (hw + slack)
    return (ex - back * ux, ey - back * uy), (ex + fwd * ux, ey + fwd * uy)


def step_spec(plate_id, p0, p1):
    return {"plate": plate_id, "seg": [[float(p0[0]), float(p0[1])], [float(p1[0]), float(p1[1])]]}


def run_hit_plate_case(name, shell, plates, steps, thread_state=None, pigs=None,
                       explode_mode="record", spark_seed=SEED):
    """Execute hit_plate_g steps against fresh Plate/Pig/Shell objects.

    ``explode_mode``:
      * "record"        - explode callback only records its call arguments.
      * "fan_damage_g"  - explode callback records AND runs fan_damage_g with
                          the same add_float stub (mimics the real closure).
    """
    random.seed(spark_seed)
    d = up.SHELL_DICT[shell]
    plate_objs = [plate_from_spec(p) for p in plates]
    plate_ids = [p["id"] for p in plates]
    by_id = dict(zip(plate_ids, plate_objs))
    rev = {id(o): pid for pid, o in zip(plate_ids, plate_objs)}
    pig_objs = [pig_from_spec(p) for p in (pigs or [])]
    pig_ids = [p["id"] for p in (pigs or [])]

    sh = up.Shell(d, None)
    apply_shell_state(sh, thread_state or {}, by_id)
    initial_state = shell_state_json(sh, rev)

    g = {"plates": plate_objs, "pigs": pig_objs, "parts": [], "booms": [], "jets": [], "floats": []}
    float_calls = []
    explode_calls = []
    target = {"plate": None}

    def add_float(txt, x, y, color=up.C_RED):
        float_calls.append({"text": txt, "x": x, "y": y, "color": list(color)})

    def explode(x, y, d2, base_dir=0.0, jet_n=1):
        explode_calls.append({
            "x": x, "y": y, "base_dir": base_dir, "jet_n": jet_n,
            "d_name": d2.get("name"),
            "plate_alive": bool(target["plate"].alive) if target["plate"] is not None else None,
            "plates_alive": [bool(p.alive) for p in plate_objs],
        })
        if explode_mode == "fan_damage_g":
            up.fan_damage_g(g, add_float, x, y, d2, base_dir, jet_n)

    step_outputs = []
    for st in steps:
        pl = by_id[st["plate"]]
        target["plate"] = pl
        before = (len(float_calls), len(g["booms"]), len(g["jets"]), len(explode_calls))
        seg = st["seg"]
        ret = up.hit_plate_g(g, sh, pl, (seg[0][0], seg[0][1]), (seg[1][0], seg[1][1]),
                             explode, None, add_float)
        step_outputs.append({
            "plate": st["plate"],
            "returned": bool(ret),
            "shell": shell_full_json(sh, rev),
            "plates": [plate_snapshot(o, pid) for pid, o in zip(plate_ids, plate_objs)],
            "floats_added": [dict(c) for c in float_calls[before[0]:]],
            "booms_added": [list(b) for b in g["booms"][before[1]:]],
            "jets_added": [jet_snapshot(j) for j in g["jets"][before[2]:]],
            "explode_calls": [dict(c) for c in explode_calls[before[3]:]],
        })

    expected = {
        "steps": step_outputs,
        "final": {
            "shell": shell_full_json(sh, rev),
            "plates": [plate_snapshot(o, pid) for pid, o in zip(plate_ids, plate_objs)],
            "pigs": [pig_snapshot(o, pid) for pid, o in zip(pig_ids, pig_objs)],
            "floats_added": [dict(c) for c in float_calls],
            "booms": [list(b) for b in g["booms"]],
            "jets": [jet_snapshot(j) for j in g["jets"]],
        },
    }
    inp = {
        "shell": shell,
        "shell_state": initial_state,
        "plates": plates,
        "pigs": pigs or [],
        "steps": steps,
        "explode_mode": explode_mode,
        "spark_seed": spark_seed,
    }
    return make_case("hit_plate." + name, "hit_plate", inp, expected)


def hit_plate_cases():
    cases = []
    fly_down = {"x": 450.0, "y": 300.0, "vx": 0.0, "vy": 10.0, "state": "fly"}
    fly_right = {"x": 280.0, "y": 300.0, "vx": 10.0, "vy": 0.0, "state": "fly"}
    down_seg = step_spec("p", (450.0, 300.0), (450.0, 400.0))

    # --- plain kinetic penetration -------------------------------------------
    cases.append(run_hit_plate_case(
        "kinetic_perpendicular_penetrates_no_speed_loss_frac_below_20pct",
        "3BM60", [plate_spec("p", 450, 350, 200, 100, 0, RHA)],
        [down_seg], fly_down))

    cases.append(run_hit_plate_case(
        "kinetic_perpendicular_penetrates_with_speed_loss_frac_above_20pct",
        "3BM60", [plate_spec("p", 450, 350, 300, 300, 0, RHA)],
        [down_seg], fly_down))

    cases.append(run_hit_plate_case(
        "kinetic_exact_pen_equals_eff_counts_as_penetration_and_clamps_keep_0_61",
        "3BM60", [plate_spec("p", 450, 350, 300, 578, 0, RHA)],
        [down_seg], fly_down))

    # --- kinetic ricochet: M829A3 rico=81 -> threshold 81*0.9 = 72.9 deg -----
    p0, p1 = oblique_down_seg(450, 350, 600, 100, 75.0, back=140.0, fwd=140.0)
    ux, uy = math.sin(math.radians(75.0)), math.cos(math.radians(75.0))
    cases.append(run_hit_plate_case(
        "kinetic_ricochet_at_75deg_above_72_9deg_threshold",
        "M829A3", [plate_spec("p", 450, 350, 600, 100, 0, RHA)],
        [step_spec("p", p0, p1)],
        {"x": p0[0], "y": p0[1], "vx": 10.0 * ux, "vy": 10.0 * uy, "state": "fly"}))

    p0, p1 = oblique_down_seg(450, 350, 600, 100, 70.0, back=140.0, fwd=140.0)
    ux, uy = math.sin(math.radians(70.0)), math.cos(math.radians(70.0))
    cases.append(run_hit_plate_case(
        "kinetic_penetrates_at_70deg_below_72_9deg_threshold",
        "M829A3", [plate_spec("p", 450, 350, 600, 100, 0, RHA)],
        [step_spec("p", p0, p1)],
        {"x": p0[0], "y": p0[1], "vx": 10.0 * ux, "vy": 10.0 * uy, "state": "fly"}))

    # --- non penetration, with / without fuze explosion ----------------------
    cases.append(run_hit_plate_case(
        "nonpen_pure_kinetic_no_fuze_no_explosion",
        "3BM60", [plate_spec("p", 450, 350, 300, 600, 0, RHA)],
        [down_seg], fly_down))

    cases.append(run_hit_plate_case(
        "nonpen_apcbc_fuze_explodes_eff_ge_fuz",
        "M62 shell", [plate_spec("p", 450, 350, 200, 200, 0, RHA)],
        [down_seg], fly_down))

    dud_state = dict(fly_down)
    dud_state["fuz"] = 300.0
    cases.append(run_hit_plate_case(
        "nonpen_chem_synthetic_high_fuz_no_explosion_dud_branch",
        "M62 shell", [plate_spec("p", 450, 350, 200, 200, 0, RHA)],
        [down_seg], dud_state))

    # --- thin plate, fuze decremented on penetration, no exit fuze check -----
    cases.append(run_hit_plate_case(
        "thin_plate_fuze_passthrough_4mm_rha_sets_fuz_10_and_no_explosion",
        "M62 shell", [plate_spec("p", 450, 350, 200, 4, 0, RHA)],
        [down_seg], fly_down))

    thin_then_main = {
        "x": 450.0, "y": 220.0, "vx": 0.0, "vy": 10.0, "state": "fly",
    }
    cases.append(run_hit_plate_case(
        "thin_plate_passthrough_then_nonpen_uses_decremented_fuze_and_explodes",
        "M62 shell",
        [plate_spec("thin", 450, 250, 200, 4, 0, RHA),
         plate_spec("main", 450, 320, 300, 200, 0, RHA)],
        [step_spec("thin", (450.0, 220.0), (450.0, 300.0)),
         step_spec("main", (450.0, 263.0), (450.0, 400.0))],
        thin_then_main))

    # --- ERA, kinetic hit -----------------------------------------------------
    cases.append(run_hit_plate_case(
        "era_kinetic_first_hit_consumes_worn_eff_he_150_and_era_dies",
        "3BM60", [plate_spec("p", 450, 350, 200, 50, 0, ERA, eq=30.0)],
        [down_seg], fly_down))

    era_chain_state = dict(fly_right)
    cases.append(run_hit_plate_case(
        "era_kinetic_then_main_chain_shell_continues_same_frame_with_pen_minus_150",
        "3BM60",
        [plate_spec("era", 350, 300, 80, 50, -90, ERA, eq=30.0),
         plate_spec("main", 390, 300, 150, 300, -90, RHA)],
        [step_spec("era", (280.0, 300.0), (430.0, 300.0)),
         step_spec("main", (280.0, 300.0), (430.0, 300.0))],
        era_chain_state))

    # --- ERA, instant HEAT hit (stub explode) ---------------------------------
    cases.append(run_hit_plate_case(
        "era_heat_instant_stub_explode_sees_era_alive_then_era_consumed",
        "M456",
        [plate_spec("era", 330, 300, 80, 50, -90, ERA, eq=30.0)],
        [step_spec("era", (280.0, 300.0), (430.0, 300.0))],
        fly_right))

    cases.append(run_hit_plate_case(
        "era_tandem_instant_stub_explode_receives_jet_n_2",
        "TOW-2A",
        [plate_spec("era", 330, 300, 80, 50, -90, ERA, eq=30.0)],
        [step_spec("era", (280.0, 300.0), (430.0, 300.0))],
        fly_right))

    # --- ERA, instant HEAT with the real fan_damage_g closure -----------------
    cases.append(run_hit_plate_case(
        "era_heat_instant_with_real_explode_fan_sees_era_alive_then_breaks_era_and_main",
        "M456",
        [plate_spec("era", 330, 300, 80, 50, -90, ERA, eq=30.0),
         plate_spec("main", 360, 300, 150, 100, -90, RHA)],
        [step_spec("era", (280.0, 300.0), (430.0, 300.0))],
        fly_right,
        pigs=[pig_spec("behind", 410.0, 300.0, 15.0)],
        explode_mode="fan_damage_g"))

    # --- HESH instant (even beyond the ricochet threshold) --------------------
    cases.append(run_hit_plate_case(
        "hesh_instant_on_100mm_rha_perpendicular_ignores_rico_80",
        "T152", [plate_spec("p", 450, 350, 200, 100, 0, RHA)],
        [down_seg], fly_down))

    p0, p1 = oblique_down_seg(450, 350, 600, 100, 85.0, back=100.0, fwd=60.0)
    ux, uy = math.sin(math.radians(85.0)), math.cos(math.radians(85.0))
    cases.append(run_hit_plate_case(
        "hesh_instant_at_85deg_does_not_ricochet",
        "T152", [plate_spec("p", 450, 350, 600, 100, 0, RHA)],
        [step_spec("p", p0, p1)],
        {"x": p0[0], "y": p0[1], "vx": 10.0 * ux, "vy": 10.0 * uy, "state": "fly"}))

    # --- cooldown / start-inside geometry gates -------------------------------
    cases.append(run_hit_plate_case(
        "penetration_sets_cooldown_1_and_cd_plate_second_call_same_plate_is_gated",
        "3BM60", [plate_spec("p", 450, 350, 200, 100, 0, RHA)],
        [down_seg, down_seg], fly_down))

    cases.append(run_hit_plate_case(
        "seg_start_inside_slack_expanded_rect_returns_false_no_changes",
        "3BM60", [plate_spec("p", 450, 350, 200, 100, 0, RHA)],
        [step_spec("p", (450.0, 340.0), (450.0, 400.0))],
        {"x": 450.0, "y": 340.0, "vx": 0.0, "vy": 10.0, "state": "fly"}))

    cases.append(run_hit_plate_case(
        "miss_returns_false_no_changes",
        "3BM60", [plate_spec("p", 450, 350, 200, 100, 0, RHA)],
        [step_spec("p", (100.0, 300.0), (100.0, 400.0))],
        {"x": 100.0, "y": 300.0, "vx": 0.0, "vy": 10.0, "state": "fly"}))

    return cases


# ---------------------------------------------------------------------------
# 5) fan_damage_g
# ---------------------------------------------------------------------------
def run_fan_case(name, shell, x, y, base_dir, jet_n, plates, pigs, spark_seed=SEED):
    random.seed(spark_seed)
    d = up.SHELL_DICT[shell]
    plate_objs = [plate_from_spec(p) for p in plates]
    pig_objs = [pig_from_spec(p) for p in pigs]
    g = {"plates": plate_objs, "pigs": pig_objs, "parts": [], "booms": [], "jets": [], "floats": []}
    float_calls = []

    def add_float(txt, fx, fy, color=up.C_RED):
        float_calls.append({"text": txt, "x": fx, "y": fy, "color": list(color)})

    up.fan_damage_g(g, add_float, float(x), float(y), d, float(base_dir), int(jet_n))

    expected = {
        "plates": [plate_snapshot(o, p["id"]) for o, p in zip(plate_objs, plates)],
        "pigs": [pig_snapshot(o, p["id"]) for o, p in zip(pig_objs, pigs)],
        "floats_added": float_calls,
        "jets": [jet_snapshot(j) for j in g["jets"]],
    }
    inp = {"shell": shell, "x": float(x), "y": float(y), "base_dir": float(base_dir), "jet_n": int(jet_n),
           "plates": plates, "pigs": pigs, "spark_seed": spark_seed}
    return make_case("fan_damage." + name, "fan_damage", inp, expected)


def fan_damage_cases():
    cases = []

    # A) HE, full circle, thick wall blocks one pig while open pigs die.
    a_plates = [
        plate_spec("thin_top", 300, 250, 120, 20, 0, RHA),
        plate_spec("wall_right", 350, 300, 200, 80, -90, RHA),
    ]
    a_pigs = [
        pig_spec("open_below", 300, 360, 15),
        pig_spec("behind_wall", 410, 300, 15),
        pig_spec("behind_light_top", 300, 200, 15),
        pig_spec("outside_radius", 50, 300, 15),
    ]
    cases.append(run_fan_case("he_full_circle_with_wall_block", "M107", 300, 300, 0.0, 1, a_plates, a_pigs))

    # B) HEAT single narrow jet: breaks ERA, then stops at 200mm RHA; pig survives.
    era_main_plates = [
        plate_spec("era", 330, 300, 80, 50, -90, ERA, eq=30.0),
        plate_spec("main", 360, 300, 150, 200, -90, RHA),
    ]
    cases.append(run_fan_case(
        "heat_single_narrow_jet_breaks_era_then_is_stopped_by_main_armor_pig_survives",
        "M456", 300, 300, 0.0, 1, era_main_plates,
        [pig_spec("behind_main", 410, 300, 15)]))

    # C) Tandem 2 stages: stage 1 breaks ERA + main, pig dies; stage 2 sees empty field.
    cases.append(run_fan_case(
        "tandem_two_stage_breaks_era_and_main_stage2_sees_removed_plates",
        "TOW-2A", 300, 300, 0.0, 2, era_main_plates,
        [pig_spec("behind_main", 410, 300, 15)]))

    # D) Top attack world sector (75..105 deg down) through light roof.
    d_plates = [plate_spec("roof", 300, 200, 160, 50, 0, RHA)]
    d_pigs = [pig_spec("below_roof", 300, 240, 15), pig_spec("outside_sector", 380, 180, 15)]
    cases.append(run_fan_case(
        "top_attack_world_sector_75_105_deg_kills_below_through_light_roof_not_outside_sector",
        "TOW-2B", 300, 150, 0.0, 1, d_plates, d_pigs))

    # E) Same, heavy roof blocks: no "未穿!" float condition is checked on the real state.
    e_plates = [plate_spec("roof", 300, 200, 160, 120, 0, RHA)]
    cases.append(run_fan_case(
        "top_attack_heavy_roof_blocks_sector_pig_survives_emits_weidak_float",
        "TOW-2B", 300, 150, 0.0, 1, e_plates, d_pigs))

    # F) Guard: pure kinetic shell has no boom_ang / boom_pen -> immediate no-op.
    cases.append(run_fan_case(
        "pure_kinetic_shell_is_noop",
        "3BM60", 300, 300, 0.0, 1,
        [plate_spec("roof", 300, 250, 120, 20, 0, RHA)],
        [pig_spec("near", 300, 210, 15)]))

    return cases


# ---------------------------------------------------------------------------
# 6) plates_fall
# ---------------------------------------------------------------------------
def run_plates_fall_case(name, plates, frames, spark_seed=SEED):
    random.seed(spark_seed)
    objs = []
    for p in plates:
        o = plate_from_spec(p)
        if "vy" in p:
            o.vy = float(p["vy"])
        objs.append(o)
    ids = [p["id"] for p in plates]

    def snap():
        out = []
        for pid, o in zip(ids, objs):
            out.append({"id": pid, "cy": o.cy, "vy": float(getattr(o, "vy", 0.0)),
                        "p1": list(o.p1), "p2": list(o.p2), "alive": bool(o.alive)})
        return out

    initial = snap()
    frames_out = []
    for n in range(1, frames + 1):
        up.plates_fall(objs)
        frames_out.append({"frame": n, "plates": snap()})
    inp = {"plates": plates, "frames": frames, "spark_seed": spark_seed}
    return make_case("plates_fall." + name, "plates_fall", inp,
                     {"initial": initial, "frames": frames_out})


def plates_fall_cases():
    cases = []
    # 12 calls: free fall 10 frames -> 522.0, 11th call snaps to ground 525.0
    cases.append(run_plates_fall_case(
        "unsupported_plate_free_falls_then_snaps_to_ground_on_call_11",
        [plate_spec("p", 450, 500, 200, 100, 0, RHA)], 12))

    cases.append(run_plates_fall_case(
        "supported_upper_plate_on_grounded_base_is_static",
        [plate_spec("base", 450, 525, 300, 100, 0, RHA),
         plate_spec("top", 450, 516, 200, 100, 0, RHA)], 3))

    top_with_vy = plate_spec("top", 450, 516, 200, 100, 0, RHA)
    top_with_vy["vy"] = 0.4
    cases.append(run_plates_fall_case(
        "supported_plate_gap_9_is_stopped_without_snap_and_hovers_because_snap_requires_gap_lt_8",
        [plate_spec("base", 450, 525, 300, 100, 0, RHA), top_with_vy], 3))
    return cases


# ---------------------------------------------------------------------------
# 7) Pig physics
# ---------------------------------------------------------------------------
def pig_forces_json(pig, plates, plate_rev):
    ax, ay, sup = pig.contact_forces(plates)
    cont = pig.contact(plates)
    contact = None
    if cont[0] is not None:
        contact = [cont[0], plate_rev.get(id(cont[1])) if cont[1] is not None else None]
    return {
        "contact": contact,
        "support": None if cont[0] is None else cont[0],
        "contact_forces": {
            "ax": ax, "ay": ay,
            "support": [plate_rev.get(id(o)) if o is not None else None for o in sup],
        },
    }


def run_pig_physics_case(name, pig_in, plates_in=None, frames=1, spark_seed=SEED):
    random.seed(spark_seed)
    plates_in = plates_in or []
    plate_objs = [plate_from_spec(p) for p in plates_in]
    plate_ids = [p["id"] for p in plates_in]
    rev = {id(o): pid for pid, o in zip(plate_ids, plate_objs)}
    pig = pig_from_spec(pig_in)
    initial_state = {"x": pig.x, "y": pig.y, "r": pig.r, "vx": pig.vx, "vy": pig.vy, "alive": bool(pig.alive)}
    initial_forces = pig_forces_json(pig, plate_objs, rev)

    floats_out = []
    frames_out = []
    for n in range(1, frames + 1):
        before = len(floats_out)
        pig.physics(plate_objs, floats_out, None)
        added = []
        for f in floats_out[before:]:
            added.append({"text": f[0], "x": f[1], "y": f[2], "size": f[3], "color": list(f[4])})
        frames_out.append({
            "frame": n,
            "pig": {"x": pig.x, "y": pig.y, "vx": pig.vx, "vy": pig.vy, "alive": bool(pig.alive)},
            "floats_added": added,
        })
    inp = {"pig": pig_in, "plates": plates_in, "frames": frames, "spark_seed": spark_seed}
    return make_case("pig_physics." + name, "pig_physics", inp,
                     {"initial": {"pig": initial_state, **initial_forces}, "frames": frames_out})


def pig_physics_cases():
    cases = []
    ground_pig = {"x": 450.0, "y": float(up.GROUND - 18), "r": 18.0, "vx": 0.0, "vy": 0.0, "alive": True}
    cases.append(run_pig_physics_case("ground_contact_supported_rest", ground_pig, [], 2))

    crush_pig = dict(ground_pig, vy=10.0)
    cases.append(run_pig_physics_case("ground_contact_vy_10_exceeds_crush_9_dies_and_float_added", crush_pig, [], 1))

    high_fall = {"x": 200.0, "y": 200.0, "r": 18.0, "vx": 0.0, "vy": 0.0, "alive": True}
    cases.append(run_pig_physics_case("gravity_fall_from_y_200_accelerates_0_4_per_frame_and_dies_on_ground_impact", high_fall, [], 40))

    low_fall = {"x": 200.0, "y": 450.0, "r": 18.0, "vx": 0.0, "vy": 0.0, "alive": True}
    cases.append(run_pig_physics_case("gravity_fall_from_y_450_lands_alive_via_ground_support_branch", low_fall, [], 18))

    # Natural resting position on the top surface of a horizontal plate.
    hp = up.Plate(450, 350, 200, 100, 0, RHA, None)
    rest_y = hp.cy - hp.w / 2.0 - 18.0
    top_pig = {"x": 450.0, "y": rest_y, "r": 18.0, "vx": 0.0, "vy": 0.0, "alive": True}
    cases.append(run_pig_physics_case(
        "resting_on_horizontal_plate_top_support_detection_rejects_top_contact_but_collision_holds_pig_still",
        top_pig, [plate_spec("p", 450, 350, 200, 100, 0, RHA)], 3))

    # Natural resting position on a 20-degree plate rising to the right.
    sp = up.Plate(450, 300, 400, 100, 20, RHA, None)
    th = math.radians(20.0)
    foot_x = 420.0
    foot_y = sp.cy + (foot_x - sp.cx) * math.tan(th)
    min_d = 18.0 + sp.w / 2.0
    px = foot_x + math.sin(th) * min_d
    py = foot_y - math.cos(th) * min_d
    slope_pig = {"x": px, "y": py, "r": 18.0, "vx": 0.0, "vy": 0.0, "alive": True}
    cases.append(run_pig_physics_case(
        "slope_top_rest_forces_report_free_fall_and_pig_creeps_along_plate_instead_of_sliding_by_friction",
        slope_pig, [plate_spec("slope", 450, 300, 400, 100, 20.0, RHA)], 12))
    return cases


# ---------------------------------------------------------------------------
# 8) Level spawn
# ---------------------------------------------------------------------------
def level_spawn_cases():
    levels = up.load_levels()
    cases = []
    for li, raw in enumerate(levels):
        level = json.loads(json.dumps(raw, ensure_ascii=False))
        plates, pigs, ammo = up.spawn_level(level, None)
        plate_ids = [id(o) for o in plates]
        pig_ids = [id(o) for o in pigs]

        def host_info(pl):
            if pl.host is None:
                return None
            if isinstance(pl.host, up.Plate):
                return {"kind": "plate", "index": plate_ids.index(id(pl.host))}
            return {"kind": "pig", "index": pig_ids.index(id(pl.host))}

        plate_out = []
        for i, pl in enumerate(plates):
            h = host_info(pl)
            plate_out.append({
                "i": i, "cx": pl.cx, "cy": pl.cy, "ln": pl.ln, "t": pl.t, "ang": pl.ang,
                "arn": pl.arn, "eq": pl.eq, "w": pl.w, "hp": pl.hp, "maxhp": pl.maxhp,
                "hits": pl.hits, "alive": bool(pl.alive),
                "eff_ke": pl.eff_ke(), "eff_he": pl.eff_he(),
                "host_kind": None if h is None else h["kind"],
                "host_index": None if h is None else h["index"],
                "hoff": None if pl.hoff is None else list(pl.hoff),
            })

        pigs_out = []
        for i, q in enumerate(pigs):
            pigs_out.append({"i": i, "x": q.x, "y": q.y, "r": q.r, "alive": bool(q.alive),
                             "vx": q.vx, "vy": q.vy})

        era_hosts = []
        for p in plate_out:
            if p["arn"] != ERA:
                continue
            era_hosts.append({
                "plate_index": p["i"], "cx": p["cx"], "cy": p["cy"], "ang": p["ang"],
                "t": p["t"], "eq": p["eq"], "w": p["w"], "eff_ke": p["eff_ke"], "eff_he": p["eff_he"],
                "host_kind": p["host_kind"], "host_index": p["host_index"], "hoff": p["hoff"],
            })

        by_armor = {}
        for p in plate_out:
            b = by_armor.setdefault(p["arn"], {"count": 0, "eff_ke": [], "eff_he": [], "w": []})
            b["count"] += 1
            for k, val in (("eff_ke", p["eff_ke"]), ("eff_he", p["eff_he"]), ("w", p["w"])):
                if val not in b[k]:
                    b[k].append(val)
        for b in by_armor.values():
            for k in ("eff_ke", "eff_he", "w"):
                b[k] = sorted(b[k])

        def uniq(key):
            return sorted({p[key] for p in plate_out})

        summary = {
            "counts": {"plates": len(plates), "pigs": len(pigs),
                       "era_plates": len(era_hosts),
                       "era_plates_with_host": sum(1 for e in era_hosts if e["host_kind"] is not None),
                       "era_plates_without_host": sum(1 for e in era_hosts if e["host_kind"] is None)},
            "by_armor": by_armor,
            "distinct_eff_ke": uniq("eff_ke"),
            "distinct_eff_he": uniq("eff_he"),
            "min_eff_ke": min(p["eff_ke"] for p in plate_out),
            "max_eff_ke": max(p["eff_ke"] for p in plate_out),
            "min_eff_he": min(p["eff_he"] for p in plate_out),
            "max_eff_he": max(p["eff_he"] for p in plate_out),
        }

        expected = {
            "name": level.get("name"),
            "counts": {"plates": len(plates), "pigs": len(pigs), "era_plates": len(era_hosts)},
            "ammo": ammo,
            "ammo_entries": [{"name": n, "count": c} for n, c in ammo.items()],
            "total_rounds": sum(c for c in ammo.values() if c > 0),
            "pigs": pigs_out,
            "plates": plate_out,
            "era_hosts": era_hosts,
            "eff_summary": summary,
        }
        cases.append(make_case("level_spawn.level_%d" % li, "level_spawn",
                               {"level": level, "sprites": None}, expected))
    return cases


# ---------------------------------------------------------------------------
# Metadata / assembly
# ---------------------------------------------------------------------------
CONSTANT_NAMES = [
    "W", "H", "GROUND", "ANCHOR", "G_REAL", "PX_PER_M", "SLOWMO", "TIME_SCALE", "SPEED_K",
    "G_MULT", "GRAVITY", "GUIDED_G_K", "DIST_K", "MAXD_M", "BLAST_MAX_M", "BLAST_FILL_K",
    "CRUSH_SPD", "PIG_G", "BLAST_MIN_M", "JET_KILL_M", "JET_KILL", "ARMOR_HP_K", "CHEM_PIERCE_SLOW",
    "PENE_KEEP_FRAC", "PENE_LOSS_K", "MM2PX", "FRICTION_MU", "PIG_TISSUE_MM", "ERA_BODY_MM",
    "PROX_R_M", "PROX_R", "FAN_COL", "RICO_K", "RICO_K_PIG", "MAX_DRAG", "POWER_BASE", "NUM_SHOTS",
    "GUIDE_TURN", "GUIDE_ACC", "GUIDE_MAXSP", "GUIDE_LIFE", "JET_T", "JET_GROW", "JET_SEQ_GAP",
    "JET_RAYS", "BOOM_T", "BLAST_MAX", "ERA_LN", "ERA_T_DEFAULT", "ERA_GAP",
    "C_RED", "C_BLUE", "C_ORANGE", "C_HOVER", "WHITE", "BLACK",
]


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def build_fixture():
    builders = [
        ("geometry", geometry_cases),
        ("ricochet", ricochet_cases),
        ("pierce_slow_k", pierce_slow_k_cases),
        ("shell_pen", shell_pen_cases),
        ("shell_angle", shell_angle_cases),
        ("shell_launch", shell_launch_cases),
        ("hit_plate", hit_plate_cases),
        ("fan_damage", fan_damage_cases),
        ("plates_fall", plates_fall_cases),
        ("pig_physics", pig_physics_cases),
        ("level_spawn", level_spawn_cases),
    ]
    cases = []
    for kind, fn in builders:
        built = fn()
        assert built, "no cases for %s" % kind
        for c in built:
            assert c["kind"] == kind, (c["name"], kind)
        cases.extend(built)

    names = [c["name"] for c in cases]
    assert len(names) == len(set(names)), "duplicate case names"
    order = {k: i for i, k in enumerate(KIND_ORDER)}
    cases.sort(key=lambda c: (order[c["kind"]], names.index(c["name"])))

    counts = {k: 0 for k in KIND_ORDER}
    for c in cases:
        counts[c["kind"]] += 1

    # Shell catalog: every shell referenced by name in any case, in first-use order.
    used_shells = []
    for c in cases:
        s = c["input"].get("shell")
        if isinstance(s, str) and s not in used_shells:
            used_shells.append(s)
    shell_fields = ["name", "typ", "v0_ms", "pen", "fill", "mass", "jet_pen", "rico", "normalize",
                    "fuze_mm", "jet_n", "boom_ang", "boom_world", "boom_pen", "blast", "guided",
                    "top_attack", "spd", "grav"]
    shells_cat = {}
    for s in used_shells:
        d = up.SHELL_DICT[s]
        shells_cat[s] = {k: d.get(k) for k in shell_fields}

    armor_fields = ["name", "mul", "mul_fixed", "hits", "snap", "ke_pen", "he_pen", "color"]
    armors_cat = {name: {k: a.get(k) for k in armor_fields} for name, a in up.ARMORS.items()}

    constants = {}
    for n in CONSTANT_NAMES:
        if hasattr(up, n):
            constants[n] = getattr(up, n)
    constants["FRICTION_SELF_LOCK_ANGLE_DEG"] = math.degrees(math.atan(up.FRICTION_MU))

    def rel(p):
        return os.path.relpath(p, ROOT).replace("\\", "/")

    upstream_rel = "upstream-repo/angry3bm60.py"
    data_files = ["upstream-repo/angry3bm60.py", "upstream-repo/shells.csv",
                  "upstream-repo/armors.csv", "upstream-repo/levels.json"]
    meta = {
        "schema_version": 1,
        "generator": "scripts/oracle_scenarios.py",
        "description": "Deterministic upstream oracle vectors generated by executing upstream-repo/angry3bm60.py headlessly (module import only, never main()).",
        "upstream": {
            "file": upstream_rel,
            "sha256": sha256_file(os.path.join(ROOT, upstream_rel)),
            "data_sha256": {p: sha256_file(os.path.join(ROOT, p)) for p in data_files[1:]},
        },
        "environment": {
            "python": sys.version.split()[0],
            "pygame": pygame.version.ver,
            "SDL_VIDEODRIVER": os.environ.get("SDL_VIDEODRIVER"),
            "SDL_AUDIODRIVER": os.environ.get("SDL_AUDIODRIVER"),
            "pygame_display_initialized": bool(pygame.display.get_init()),
            "pygame_mixer_initialized": bool(pygame.mixer.get_init()),
            "entrypoint": "import angry3bm60 (__name__ != '__main__'); Pig icon global BVVD_IMG replaced by a blank SRCALPHA Surface",
        },
        "seed": SEED,
        "randomness": "Sparks (g['parts']) are the only consumers of random; each affected case seeds random with its 'spark_seed' (default %d). g['parts'] is never recorded or compared." % SEED,
        "constants": constants,
        "catalog": {"shells": shells_cat, "armors": armors_cat},
        "case_counts": counts,
        "total_cases": len(cases),
        "conventions": {
            "json_null": "Python None (also used for 'no hit', absent fuze, no cd_plate, etc.)",
            "angles": "Plate.ang and Shell.angle() are degrees. wave/fan 'a0','base_dir','boom_ang' and fan 'reaches' use radians; jet 'span_deg' is the raw degree span. Screen coordinates: +x right, +y down, so increasing angle is clockwise on screen.",
            "floats": "For hit_plate/fan cases 'floats_added' entries are {text,x,y,color}: exactly the four arguments passed to the add_float callback (the real game closure would append [text,x,y,60,color] to g['floats']). For pig_physics cases 'floats_added' entries are {text,x,y,size,color} because Pig.physics appends 5-element lists directly to its floats argument.",
            "explode_calls": "Each entry is {x,y,base_dir,jet_n,d_name,plate_alive,plates_alive}. 'plate_alive' is the alive flag of the plate targeted by that hit_plate step at the instant explode() is invoked, BEFORE the callback runs. In 'fan_damage_g' explode_mode the callback also runs fan_damage_g with the same g/add_float stub (mimics the game's real explode closure).",
            "shell_state": "Initial 'shell_state' in hit_plate inputs can be fed to Shell(d) by attribute assignment (cd_plate is a plate id or null; trail is [[x,y],...]; pending_boom is [x,y] or null). Output 'shell' snapshots add derived 'pen' and 'jet_pen_now'.",
            "jet": "g['jets'] entries are recorded as {x,y,r,span_deg,color,a0,start_frame,reaches}; upstream tuple order is [x,y,r,span_deg,color,a0,start_frame,reaches]; 'start_frame' is -JET_SEQ_GAP*stage_index (0 for first stage, -10 for second with JET_SEQ_GAP=10) and 'reaches' has JET_RAYS=36 entries.",
            "pigs": "Pig snapshots include {x,y,r,alive,vx,vy}; fan_damage never changes pig positions, only alive.",
            "ordering": "cases are grouped in the order geometry, ricochet, pierce_slow_k, shell_pen, shell_angle, shell_launch, hit_plate, fan_damage, plates_fall, pig_physics, level_spawn; within a group, generation order is kept.",
            "precision": "Floats are Python repr at full double precision; no rounding is applied. Use a small relative tolerance when comparing values produced by a different arithmetic order (e.g. 1e-9).",
        },
        "quirks": [
            "seg_rect_hit: the plate is a rectangle centred at (cx,cy) with half-length ln/2 and half-thickness w/2 expanded by slack on every side. It returns None when the segment does not enter through a face with t>0, notably when p0 is already inside the (expanded) rectangle or exactly on the entry face. hit_plate_g calls it with slack=8, so contact points/floats/explosions sit 8 px outside the physical plate.",
            "ray_seg_len: t is the ray parameter along (dx,dy) (not Euclidean distance unless the direction is unit), and requires strictly t>2, s in [0,1], t<=maxlen. Intersections at t<=2 are ignored.",
            "in_fan: the span is (a1-a0) mod 2*pi, so calling it with a1-a0=2*pi degenerates to span 0 and matches only the exact a0 direction. in_fan is not used by fan_damage_g in upstream; fan_damage uses a1d-a0d>=359.9 for its full-circle supplement.",
            "hit_plate_g order: cooldown gate -> seg_rect_hit -> (ERA branch) -> non-ERA consume_hit for finite-hit armor -> angle/ricochet check -> kinetic penetration check -> non-penetration/fuze. For non-ERA finite-hit armor a ricochet still consumes a hit. Only ERA has finite hits in shipped armors.",
            "ERA kinetic branch (non-instant shell): g['booms'].append([cx,cy,18,0]); sh.worn += min(max(sh.pen(), sh.d['boom_pen']), pl.eff_he()); ERA.consume_hit() -> alive False, hits 0; returns False (shell state/velocity/position/cooldown unchanged). For APFSDS boom_pen is 0, so worn rises by min(current pen, 5*eq) (150 for default eq=30).",
            "ERA instant branch (HE/HEAT/HESH/tandem, sh.fuz<=1): sets sh.state='done'; calls explode(cx,cy,d, boom_dir, jet_n=max(0,d['jet_n'])) BEFORE pl.consume_hit(); then consumes the ERA and returns True. A real explode callback therefore sees the ERA alive and can have its jet intercepted by that ERA; a recording stub shows plate_alive=true. With a real fan the ERA may also get ghost=40 from fan_damage before consume_hit.",
            "Non-penetration: always add_float('未穿!', cx, cy-24, C_RED) and sh.state='done'. explode() is called only when chem (fill>0 or boom_pen>0), sh.fuz is not None and (sh.fuz<=0 or eff>=sh.fuz). For shipped APHE/APCBC shells fuze_mm is always much smaller than any plate that stops them, so they explode on non-penetration; the dud branch is covered with a synthetic shell_state fuz=300.",
            "Penetration: sh.worn+=eff; if sh.fuz is not None sh.fuz-=eff (no fuze check on exit); speed is multiplied by pierce_slow_k(pen_before,eff,chem); new position = hit_point + (velocity_unit_after_scaling)*(pl.w/2+12); cooldown=1 and cd_plate=pl; returns False. Because that offset is along the shot direction rather than the surface normal, oblique penetrations do not get a normal-direction clearance.",
            "Cooldown gate is checked before geometry and only blocks the same plate (sh.cd_plate is pl). hit_plate_g never decrements cooldown or clears cd_plate; handle_play does that in the main loop (clears once the shell point is more than pl.w/2+6 from the plate axis or the plate is dead). A non-penetration does not reset cooldown/cd_plate.",
            "HESH is instant (typ=='HESH') even though fuze_mm=4, never ricochets, and calls explode only if boom_ang is not None and boom_pen>0; T152 has boom_ang (-90,90), boom_pen 203. Pure kinetic shells (boom_ang None, boom_pen 0) never call explode.",
            "Shell.pen(): dist_m = dist / PX_PER_M * DIST_K (= dist/30*40); decay = min(dist_m / MAXD_M, 1) with MAXD_M=1200; fall fraction is 0.15 for APFSDS, 0.5 for APCR and 0.35 for every other typ; base = pen*(1 - fall*decay); result = max(0, base - worn). If d['pen'] is None (HE/HEAT/HESH/ATGM rows in shells.csv) pen() returns 0.0 regardless of dist or worn.",
            "Shell.launch(vx,vy) multiplies by d['spd'] (v0_ms*SPEED_K/(MAX_DRAG*POWER_BASE)), sets ghead=atan2(vy,vx) and state='fly' but leaves px,py at the anchor. Guided turning is only in Shell.step(), which reads the module-level up._LOGIC_MOUSE (default [900,300]); step applies GUIDE_TURN=3.5 deg/frame limit, GUIDE_ACC=0.05, GUIDE_MAXSP=5.0, adds drop=min(drop+GRAVITY*GUIDED_G_K, 5*GRAVITY*GUIDED_G_K) to y (guided only), and pending_boom once t>GUIDE_LIFE (390).",
            "fan_damage_g: each of the 36 rays in a stage is evaluated against the plates alive at the START of that stage; plates penetrated by any ray are collected in round_plates and only marked alive=False (ghost=JET_SEQ_GAP*stage+JET_T) after all rays of that stage. Tandem stage 2 therefore sees stage-1 plates removed. Per penetrated plate rem=(rem-eff)/2; a ray stops at the first plate with rem<=eff (reach=tt).",
            "fan_damage_g full-circle supplement (a1d-a0d>=359.9): a pig with distance<r not already killed by rays is killed unless the segment explosion->pig is blocked (seg_seg_dist < w/2) by a still-alive plate that was NOT destroyed in this stage. '未穿!' float is added only when pen0>0 and round_plates is empty and min(reaches)<r-1.0 (so a stage that kills an ERA but is stopped by main armor emits no float).",
            "fan_damage_g ignores d['boom_world']: callers pass base_dir=0.0 for world-fixed fans (top attack). jet tuple start_frame=-JET_SEQ_GAP*stage (0,-10,-20,...); negative start frames mean the renderer delays drawing later tandem stages.",
            "Pig.contact/contact_forces plate-support sign quirk: contact is accepted only when dy = pig.y - closest_plate_y > -2.0. A pig resting on TOP of a plate has dy about -(r+w/2) (e.g. -22.5), so plates do not count as support; contact_forces returns (0, PIG_G, []) (free fall) and contact() returns (None,None) for a top-resting pig. The pig still stays on a horizontal plate because each physics frame adds vy=0.4, falls 0.4 px, then the collision push-out moves it back along the normal and clamps vy to 0. On a tilted plate that fall+push-out makes it creep along the plate instead of sliding under friction: for the 20-degree plate in the fixture the pig moves toward +x (the raised end) and slightly down each frame, vx stays 0. The Coulomb friction/self-lock branch is effectively unreachable for top-resting pigs.",
            "Pig.physics free fall: vy += PIG_G (0.4) each frame; vx = vx*0.98 + ax; y += vy; x += vx. Ground support is recognised when pig.y + r >= GROUND-3 at the start of contact_forces (supported branch) or when bottom crosses GROUND after integration. A landing with vy>CRUSH_SPD (9.0) sets alive=False and appends ['砸死!', x, y-30, 60, C_RED]; in the post-integration fallback y is first set to GROUND-r, so the float y is GROUND-r-30. Dead pigs return immediately on later physics calls.",
            "plates_fall: no friction and no GRAVITY; unsupported plates use vy += PIG_G (0.4) and cy += vy with pl.vy created lazily. Ground support when lowest endpoint y >= GROUND-6 (519). With support and nonzero vy, cy is shifted by (sup-low) only when that gap is <8; if the gap is >=8 the plate still stops (vy=0) and can hover mid-air (fixture: gap 9). If vy is 0/falsy nothing is snapped, even if unsupported gap conditions changed. Plate-on-plate support uses seg_seg_dist < half1+o.w/2+2 with the closest contact point at y >= pl.cy-2; order in the list matters because earlier plates are updated first in the same call.",
            "spawn_level: ignores level['shells']/level['ammo']/level['shots'] legacy fields; ammo is counted solely from level['bay'] (unknown shell names become -1 placeholders). RES_X=RES_Y=0. ERA ('爆反') plates bind to the first non-snap plate in list order with seg_seg_dist(era_axis, host_axis) < era.w/2 + host.w/2 + 4, storing hoff=(dx,dy,dang); otherwise to the first pig with hypot(era_center-pig_center) < pig.r + ERA_LN/2, storing hoff=(dx,dy). Unbound ERA keeps host=None. ERA geometry w is fixed at 5.0 px (ERA_BODY_MM*MM2PX), hits=1, eff_ke=eq (ERA_T_DEFAULT=30 in editor, but level 1 uses eq=320), eff_he=eff_ke*5=1600 for level 1.",
            "Upstream shipped levels: level 0 '猛虎末路' has 35 plates (15 RHA, 11 wood, 9 cast), 3 pigs and NO ERA; bay = BR-365K x1, M62 shell x1, M93 shot x1, M79 shot x2 (5 rounds). Level 1 '俄联邦的力量' has 36 plates (10 cast, 9 RHA, 8 wood, 9 ERA) and 3 pigs; all 9 ERA plates are bound to host plates (ERA indices 27-35; host plate indices 2,2,2,2,0,6,6,7,6 with eq=320, w=5, eff_ke=320, eff_he=1600); bay = M392A2, M456, M107, TOW-2A, TOW-2B each x1 (5 rounds). Neither level's legacy 'shells'/'ammo' fields carry ammunition; only 'bay' is counted.",
            "Pig.icon construction needs a pygame Surface (upstream global BVVD_IMG) and pygame.transform; headless Pig instances in this fixture use a blank 100x100 SRCALPHA surface and dummy SDL video, without pygame.display being initialised. The icon pixels/size are not part of any oracle comparison.",
        ],
    }

    payload = {"meta": jval(meta), "cases": cases}
    return payload


def main(argv=None):
    ap = argparse.ArgumentParser(description="Generate deterministic upstream oracle vectors.")
    ap.add_argument("--out", default=OUT_PATH, help="output JSON path (default: tests/fixtures/oracle_vectors.json)")
    ap.add_argument("--check", action="store_true", help="do not write; exit 1 if the existing file differs")
    args = ap.parse_args(argv)

    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    payload = build_fixture()
    text = json.dumps(payload, ensure_ascii=False, indent=1, allow_nan=False) + "\n"
    data = text.encode("utf-8")
    if len(data) >= FIXTURE_LIMIT_BYTES:
        raise SystemExit("fixture too large: %d bytes (limit %d)" % (len(data), FIXTURE_LIMIT_BYTES))

    # Round-trip sanity: the fixture must be valid JSON and all expected values
    # must survive the round trip unchanged.
    roundtrip = json.loads(text)
    assert roundtrip["meta"]["total_cases"] == len(roundtrip["cases"])

    out_path = os.path.abspath(args.out)
    if args.check:
        try:
            with open(out_path, "rb") as f:
                old = f.read()
        except FileNotFoundError:
            old = None
        if old == data:
            print("oracle fixture up to date (%d bytes)" % len(data))
            return 0
        print("oracle fixture OUT OF DATE: %s" % out_path)
        return 1

    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(data)

    print("wrote %s" % out_path)
    print("bytes: %d (limit %d)" % (len(data), FIXTURE_LIMIT_BYTES))
    print("cases: %d" % payload["meta"]["total_cases"])
    for k in KIND_ORDER:
        print("  %-14s %d" % (k, payload["meta"]["case_counts"][k]))
    print("sha256: %s" % hashlib.sha256(data).hexdigest())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
