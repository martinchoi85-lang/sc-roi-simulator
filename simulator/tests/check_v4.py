"""수정 4 검증 및 보고서 자동 생성 스크립트.

사용:
  python simulator/tests/check_v4.py [--precompute-times '{"kr_central":...}'] [--build-sec 7.5]
"""
import argparse
import base64
import datetime as dt
import json
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import holidays as _hol
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from engine.heat_pump import (
    generate_event_based_dhw,
    mains_water_temp_daily,
    simulate_dhw_tank_reheat,
)
from engine.occupancy_tus import LAUNDRY_DISH_SCALE_BY_OCC, OccupancyTUSModel
from engine.schema import load_country_config
from engine.weather import load_weather_data
from simulator.precompute import precompute

DATA_DIR = ROOT / "simulator" / "data"
PREV_DIR = ROOT / "simulator" / "data_prev"
REPORT_PATH = ROOT / "simulator" / "docs" / "수정4_상식점검2_검증.md"

REGIONS = list(precompute.REGIONS.keys())
UNCHANGED_CHANNELS = [
    "cook",
    "plug",
    "light",
    "fridge",
    "cool_base",
    "gas_heat_kg",
    "gas_dhw_kg",
    "heat_th_base",
    "dhw_th",
    "aw_standby",
    "t_in_base",
]
ELEC_CHANNELS = [
    "cook",
    "laundry",
    "plug",
    "light",
    "fridge",
    "aw_heat",
    "aw_backup",
    "aw_dhw",
    "aw_cool",
    "aw_standby",
]


def decode_combo(data_root: Path, region: str, key: str, meta_root: Path = None):
    mroot = meta_root if meta_root is not None else data_root
    meta_t = (mroot / region / "meta.js").read_text(encoding="utf-8")
    meta = json.loads(meta_t[len("SCDATA.meta(") : -3])
    t = (data_root / region / f"c_{key}.js").read_text(encoding="utf-8")
    sep = t.index(',"')
    rec = json.loads(t[len("SCDATA.add(") : sep])
    raw = base64.b64decode(t[sep + 2 : t.rindex('"')])
    n_ch = len(meta["channels"])
    ch_bytes = n_ch * 8760 * 2
    u = np.frombuffer(raw[:ch_bytes], dtype="<u2").reshape(n_ch, 8760).astype(float)
    ch = {}
    for j, (name, _) in enumerate(meta["channels"]):
        sc, off = rec["scales"][j]
        ch[name] = u[j] / sc + off
    occ = int(rec["occ"])
    pst_bytes = occ * 8760
    pst_raw = raw[ch_bytes : ch_bytes + pst_bytes]
    occ_day_raw = raw[ch_bytes + pst_bytes : ch_bytes + pst_bytes + 365]
    pst = np.frombuffer(pst_raw, dtype=np.uint8).reshape(occ, 8760)
    occ_days = np.frombuffer(occ_day_raw, dtype=np.uint8)
    return meta, rec, ch, pst, occ_days, pst_raw, occ_day_raw, raw


def _stop(msg: str):
    print(f"[STOP CONDITION FAILED] {msg}", file=sys.stderr, flush=True)
    sys.exit(1)


def _worker_15m_check(task):
    """15분 해상도 가전 시작 조건 및 DHW 탱크 열수지 검증(조합별)."""
    region, h_name, occ, rate = task
    reg = precompute.REGIONS[region]
    cfg = load_country_config(ROOT / reg["country_dir"]).values
    w = load_weather_data(ROOT / reg["weather"])
    kosis_dir = ROOT / reg.get("kosis_dir", reg["country_dir"] + "/source/kosis")
    cparams = None
    if "kosis_dir" in reg:
        cparams = json.loads((kosis_dir / "country_params.json").read_text(encoding="utf-8"))
        hc, sub = reg["holidays"]
        cparams["holidays"] = getattr(_hol, hc)(subdiv=sub, years=2026)

    h_cfg = cfg["houses"][h_name]
    equip = cfg["equipment"]
    model = OccupancyTUSModel(
        kosis_dir=kosis_dir,
        load_config=cfg["load"],
        house_config=h_cfg,
        weather_df=w,
        occupants=occ,
        seed=42,
        country_params=cparams,
        appliance_events=precompute.USE_EVENTS,
        appliance_events_v2=precompute.USE_EVENTS_V2,
        appliance_events_v3=precompute.USE_V4,
    )
    tus = model.simulate_year(occupancy_rate=rate)
    ap = tus["appliance_15min"]
    act15 = tus["occupants_active_15min"]

    laundry_15 = np.asarray(ap["laundry"], dtype=float)
    dish_15 = np.asarray(ap["dishwasher"], dtype=float)
    late_laundry_kwh = float(laundry_15.reshape(365, 96)[:, 92:].sum() * 0.25)

    unawake_starts = 0
    for arr in (laundry_15, dish_15):
        starts = np.where((arr > 0) & (np.concatenate(([0.0], arr[:-1])) == 0.0))[0]
        for s in starts:
            awake = (act15[s] > 0) or (s + 1 < len(act15) and act15[s + 1] > 0)
            if not awake:
                unawake_starts += 1

    dhw_l = generate_event_based_dhw(
        occupants=occ,
        is_occupied_15min=tus["is_occupied_15min"],
        occupants_active_15min=act15,
        is_occupied_day_365=tus["is_occupied_day_365"],
        seed=42,
        use_dhw_v2=precompute.USE_DHW_V2,
        persons_state_15min=np.asarray(tus["persons_state_15min"]),
    )
    t_mains_15m = np.repeat(mains_water_temp_daily(w["temp_air"].values, reg["lat"]), 96)
    dhw_th_15m = float((dhw_l * 4.186 * (55.0 - t_mains_15m) / 3600.0).sum())
    tv = equip["awhp_system"].get("dhw_tank_volume_liters", 200.0)
    tank = float(tv["value"] if isinstance(tv, dict) else tv)
    occ_15m = np.repeat(tus["is_occupied_day_365"], 96)
    _, q_reheat_kw, aw_dhw_15m, det = simulate_dhw_tank_reheat(
        dhw_draw_liters=dhw_l,
        temp_air=w["temp_air"].values,
        awhp_cfg=equip["awhp_system"],
        tank_volume_liters=tank,
        supply_water_temp=55.0,
        mains_water_temp=t_mains_15m,
        dt_hours=0.25,
        use_tank_v2=True,
        return_details=True,
        occupied_15min=occ_15m,
    )
    reheat_th_kwh = float(q_reheat_kw.sum() * 0.25)
    rhs = (
        dhw_th_15m
        + det["occupied_standby_kwh_th"]
        + det["unoccupied_standby_kwh_th"]
        - det["final_deficit_kwh"]
    )
    balance_rel_diff = abs(reheat_th_kwh - rhs) / max(abs(rhs), 1e-9)

    key = f"{precompute.HOUSE_KEY[h_name]}_{occ}_{int(round(rate * 100))}"
    return {
        "region": region,
        "key": key,
        "late_laundry_kwh": late_laundry_kwh,
        "unawake_starts": unawake_starts,
        "dhw_th_15m": dhw_th_15m,
        "aw_dhw_15m": float(aw_dhw_15m),
        "reheat_th_kwh": reheat_th_kwh,
        "balance_rhs": rhs,
        "balance_rel_diff": balance_rel_diff,
        "details": det,
    }


def check_v10_regression():
    proc = subprocess.run(
        [sys.executable, str(ROOT / "simulator" / "tests" / "test_v10_regression.py"), "35"],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if proc.returncode != 0 or "불일치 0" not in proc.stdout:
        _stop(f"v10 회귀 실패 (rc={proc.returncode}):\n{proc.stdout}\n{proc.stderr}")
    return proc.stdout.strip().splitlines()[-1]


def check_use_v4_false():
    targets = [
        ("kr_central", "MONO Core 72", 1, 1.0, "C72_1_100"),
        ("kr_central", "MONO Core 54", 3, 0.3, "C54_3_30"),
        ("au_mel", "DUO Max 45", 2, 0.1, "D45_2_10"),
    ]
    max_diff = 0.0
    byte_mismatches = 0
    with tempfile.TemporaryDirectory() as td:
        orig = precompute.USE_V4
        try:
            precompute.USE_V4 = False
            for reg, h_name, occ, rate, key in targets:
                precompute.run_combo((reg, h_name, occ, rate), out_root=td)
                _, _, ch_new, _, _, _, _, raw_new = decode_combo(Path(td), reg, key, meta_root=PREV_DIR)
                _, _, ch_prev, _, _, _, _, raw_prev = decode_combo(PREV_DIR, reg, key)
                for c in ch_prev:
                    max_diff = max(max_diff, float(np.max(np.abs(ch_new[c] - ch_prev[c]))))
                if raw_new != raw_prev:
                    byte_mismatches += 1
        finally:
            precompute.USE_V4 = orig
    assert precompute.USE_V4 is True
    if max_diff > 0.0 or byte_mismatches > 0:
        _stop(f"USE_V4=False 재현 불일치: max_diff={max_diff}, byte_mismatches={byte_mismatches}")
    return max_diff, byte_mismatches


def check_js_cross():
    js_path = ROOT / "js.json"
    try:
        res_js = subprocess.run(
            ["node", str(ROOT / "simulator" / "tests" / "run_js.js")],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if res_js.returncode != 0:
            _stop(f"run_js.js 실패:\n{res_js.stderr}")
        js_path.write_text(res_js.stdout, encoding="utf-8")
        res_py = subprocess.run(
            [sys.executable, str(ROOT / "simulator" / "tests" / "reference.py"), str(js_path)],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if res_py.returncode != 0:
            _stop(f"reference.py 실패:\n{res_py.stdout}\n{res_py.stderr}")
        lines = [l.strip() for l in res_py.stdout.splitlines() if "최대 절대 차이" in l]
        if not lines:
            _stop(f"reference.py 출력에 '최대 절대 차이' 없음:\n{res_py.stdout}")
        worst = float(lines[-1].split()[-1])
        if not (worst < 1e-3):
            _stop(f"JS-Python 교차검증 실패: 최대 절대 차이 {worst} >= 1e-3")
        return worst, len(res_py.stdout.splitlines()) - 1
    finally:
        if js_path.exists():
            js_path.unlink()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--precompute-times", default="{}")
    ap.add_argument("--build-sec", type=float, default=0.0)
    args = ap.parse_args()

    t_start = time.perf_counter()
    if not PREV_DIR.exists():
        _stop(f"비교용 폴더 없음: {PREV_DIR}")

    print("[1/7] v10 회귀 검증...", flush=True)
    v10_msg = check_v10_regression()

    print("[2/7] USE_V4 = False 재현 검증 (3조합)...", flush=True)
    v4_false_diff, v4_false_bytes = check_use_v4_false()

    print("[3~6/7] 4지역 x 45조합 데이터팩 비교 및 검증...", flush=True)
    unchanged_max_diff = 0.0
    occ_calendar_mismatches = 0
    pst_mismatches = 0
    laundry_3_max_diff = 0.0
    laundry_12_max_rel_pct = 0.0
    dhw_100_max_diff = 0.0
    unocc_aw_dhw_max = 0.0
    dhw_monotonic_max_excess = -1e9
    comp_15m_max = 0.0
    comp_hourly_max = 0.0
    comp_qbound_max = 0.0
    comp_hourly_over_1e6 = []
    max_under17_inc = -1e9
    max_under17_inc_info = None

    metas = {}
    dhw_ratios_all = []
    dhw_ratios_by_reg = {r: [] for r in REGIONS}
    dhw_ge1_list = []
    dhw_by_rate_reg = {r: {rt: {"prev": [], "new": []} for rt in precompute.RATES} for r in REGIONS}
    occ_h0_reheat_rates = []
    return_h0_reheat_rates = []
    reg_stats = {}
    under17_top_inc = []
    unmet_summary = {r: {"prev_sum": 0.0, "new_sum": 0.0, "prev_max": 0.0, "new_max": 0.0} for r in REGIONS}
    combo_cache = {}

    for r in REGIONS:
        meta_new_t = (DATA_DIR / r / "meta.js").read_text(encoding="utf-8")
        meta_new = json.loads(meta_new_t[len("SCDATA.meta(") : -3])
        metas[r] = meta_new
        ch_idx = {name: i for i, (name, _) in enumerate(meta_new["channels"])}
        idx_aw_heat = ch_idx["aw_heat"]
        idx_aw_dhw = ch_idx["aw_dhw"]
        if (
            meta_new.get("appliance_model") != "events-v3"
            or meta_new.get("dhw_model") != "tank-v3"
            or meta_new.get("hvac_model") != "shared-compressor-v1"
        ):
            _stop(f"{r} meta 모델 표기 불일치: {meta_new.get('appliance_model')}, {meta_new.get('dhw_model')}, {meta_new.get('hvac_model')}")

        idx_data = json.loads((DATA_DIR / r / "index.json").read_text(encoding="utf-8"))
        combos_r = idx_data["combos"]
        if len(combos_r) != 45:
            _stop(f"{r} 조합 수 {len(combos_r)} != 45")

        prev_peaks = []
        new_peaks = []
        heat_prev_sum = 0.0
        heat_new_sum = 0.0
        bk_prev_sum = 0.0
        bk_new_sum = 0.0

        for c in combos_r:
            key = c["key"]
            occ = int(c["occ"])
            rate = float(c["rate"])
            _, rec_n, ch_n, pst_n, occ_n, pst_raw_n, occ_raw_n, _ = decode_combo(DATA_DIR, r, key)
            _, rec_p, ch_p, pst_p, occ_p, pst_raw_p, occ_raw_p, _ = decode_combo(PREV_DIR, r, key)
            combo_cache[(r, key)] = (rec_n, ch_n, occ_n)

            # 3. Unchanged channels & occupancy binary
            for u_ch in UNCHANGED_CHANNELS:
                d = float(np.max(np.abs(ch_n[u_ch] - ch_p[u_ch])))
                unchanged_max_diff = max(unchanged_max_diff, d)
                if d > 0.0:
                    _stop(f"비변경 채널 차이 발생: {r} {key} {u_ch} max_diff={d}")
            if occ_raw_n != occ_raw_p:
                occ_calendar_mismatches += 1
                _stop(f"재실 달력 바이트 불일치: {r} {key}")
            if pst_raw_n != pst_raw_p:
                pst_mismatches += 1
                _stop(f"거주자 일과(pst) 바이트 불일치: {r} {key}")

            # 4. Laundry & dishwasher scaling
            if occ == 3:
                ld = float(np.max(np.abs(ch_n["laundry"] - ch_p["laundry"])))
                laundry_3_max_diff = max(laundry_3_max_diff, ld)
                if ld > 0.0:
                    _stop(f"3인 세탁 차이 발생: {r} {key} max_diff={ld}")
            else:
                scale = LAUNDRY_DISH_SCALE_BY_OCC[occ]
                prev_l = float(ch_p["laundry"].sum())
                new_l = float(ch_n["laundry"].sum())
                exp_l = prev_l * scale
                rel_pct = abs(new_l - exp_l) / exp_l * 100.0 if exp_l > 0 else 0.0
                laundry_12_max_rel_pct = max(laundry_12_max_rel_pct, rel_pct)
                if rel_pct > 0.5:
                    _stop(f"1·2인 세탁 목표 ±0.5% 초과: {r} {key} new={new_l:.3f} exp={exp_l:.3f} ({rel_pct:.4f}%)")

            # 5. DHW checks
            aw_dhw_n = float(ch_n["aw_dhw"].sum())
            aw_dhw_p = float(ch_p["aw_dhw"].sum())
            dhw_th_n = float(ch_n["dhw_th"].sum())
            if abs(rate - 1.0) < 1e-9:
                d100 = float(np.max(np.abs(ch_n["aw_dhw"] - ch_p["aw_dhw"])))
                dhw_100_max_diff = max(dhw_100_max_diff, d100)
                if d100 > 0.0:
                    _stop(f"이용률 100% 조합 aw_dhw 차이 발생: {r} {key} max_diff={d100}")

            unocc_mask = occ_n == 0
            if np.any(unocc_mask):
                u_sum = float(ch_n["aw_dhw"].reshape(365, 24)[unocc_mask].sum())
                unocc_aw_dhw_max = max(unocc_aw_dhw_max, u_sum)
                if u_sum > 0.0:
                    _stop(f"비재실일 aw_dhw != 0: {r} {key} sum={u_sum}")

            excess = aw_dhw_n - aw_dhw_p
            dhw_monotonic_max_excess = max(dhw_monotonic_max_excess, excess)
            if aw_dhw_n > aw_dhw_p + 1e-6:
                _stop(f"aw_dhw 단조 감소 위반: {r} {key} new={aw_dhw_n:.4f} > prev={aw_dhw_p:.4f}")

            ratio = aw_dhw_n / dhw_th_n if dhw_th_n > 0 else 0.0
            dhw_ratios_all.append((ratio, r, key, aw_dhw_n, dhw_th_n))
            dhw_ratios_by_reg[r].append(ratio)
            dhw_by_rate_reg[r][rate]["prev"].append(aw_dhw_p)
            dhw_by_rate_reg[r][rate]["new"].append(aw_dhw_n)

            occ_mask = occ_n == 1
            aw_dhw_24 = ch_n["aw_dhw"].reshape(365, 24)
            if np.any(occ_mask):
                occ_h0_reheat_rates.append(float((aw_dhw_24[occ_mask, 0] > 0).mean()))
            ret_mask = (occ_n == 1) & (np.concatenate(([1], occ_n[:-1])) == 0)
            if np.any(ret_mask):
                return_h0_reheat_rates.append(float((aw_dhw_24[ret_mask, 0] > 0).mean()))

            # 6. Shared compressor checks
            if "comp_peak_kw" not in rec_n["check"]:
                _stop(f"comp_peak_kw 누락: {r} {key}")
            c15 = float(rec_n["check"]["comp_peak_kw"])
            comp_15m_max = max(comp_15m_max, c15)
            if c15 > 3.91 + 1e-6:
                _stop(f"15분 압축기 피크 3.91kW 초과: {r} {key} comp_peak_kw={c15}")

            ch_peak = float(np.max(ch_n["aw_heat"] + ch_n["aw_dhw"]))
            comp_hourly_max = max(comp_hourly_max, ch_peak)
            qbound = 0.5 / rec_n["scales"][idx_aw_heat][0] + 0.5 / rec_n["scales"][idx_aw_dhw][0]
            comp_qbound_max = max(comp_qbound_max, qbound)
            if ch_peak > 3.91 + 1e-6:
                comp_hourly_over_1e6.append((r, key, ch_peak))
            if ch_peak > 3.91 + qbound + 1e-6:
                _stop(f"시간별 (aw_heat + aw_dhw) 양자화 상한 초과: {r} {key} peak={ch_peak:.6f} > {3.91 + qbound + 1e-6:.6f}")

            pk_p = float(np.max(sum(ch_p[e] for e in ELEC_CHANNELS)))
            pk_n = float(np.max(sum(ch_n[e] for e in ELEC_CHANNELS)))
            prev_peaks.append((pk_p, key))
            new_peaks.append((pk_n, key, pk_p))

            heat_prev_sum += float(ch_p["aw_heat"].sum())
            heat_new_sum += float(ch_n["aw_heat"].sum())
            bk_prev_sum += float(ch_p["aw_backup"].sum())
            bk_new_sum += float(ch_n["aw_backup"].sum())

            u_p = float(rec_p["check"]["unmet_hours"])
            u_n = float(rec_n["check"]["unmet_hours"])
            unmet_summary[r]["prev_sum"] += u_p
            unmet_summary[r]["new_sum"] += u_n
            unmet_summary[r]["prev_max"] = max(unmet_summary[r]["prev_max"], u_p)
            unmet_summary[r]["new_max"] = max(unmet_summary[r]["new_max"], u_n)

            at_home_mask = (pst_n > 0).any(axis=0)
            u17_p = float(np.sum(at_home_mask & (ch_p["t_in_aw"] < 17.0)))
            u17_n = float(np.sum(at_home_mask & (ch_n["t_in_aw"] < 17.0)))
            inc17 = u17_n - u17_p
            if inc17 > max_under17_inc:
                max_under17_inc = inc17
                max_under17_inc_info = f"{r} {key} ({u17_p:.0f}h -> {u17_n:.0f}h)"
            if inc17 > 48.0:
                _stop(f"재실 중 t_in_aw < 17°C 48시간 초과 증가: {r} {key} {u17_p:.0f}h -> {u17_n:.0f}h (+{inc17:.0f}h)")
            occ_day_15 = np.repeat(occ_n == 1, 24)
            u17_day_p = float(np.sum(occ_day_15 & (ch_p["t_in_aw"] < 17.0)))
            u17_day_n = float(np.sum(occ_day_15 & (ch_n["t_in_aw"] < 17.0)))
            under17_top_inc.append((inc17, r, key, u17_p, u17_n, u_p, u_n, u17_day_p, u17_day_n))

        prev_peaks.sort(reverse=True)
        new_peaks.sort(reverse=True)
        reg_stats[r] = {
            "prev_max_peak": prev_peaks[0][0],
            "prev_max_key": prev_peaks[0][1],
            "new_max_peak": new_peaks[0][0],
            "new_max_key": new_peaks[0][1],
            "top3_new": new_peaks[:3],
            "top3_prev": prev_peaks[:3],
            "heat_prev": heat_prev_sum,
            "heat_new": heat_new_sum,
            "bk_prev": bk_prev_sum,
            "bk_new": bk_new_sum,
        }

    print("[4/7] 15분 해상도 가전 시작 및 DHW 탱크 열수지 검증 (180조합 병렬)...", flush=True)
    tasks_15m = [
        (r, h, o, rt)
        for r in REGIONS
        for h in precompute.HOUSES
        for o in precompute.OCCS
        for rt in precompute.RATES
    ]
    workers = max(1, (os.cpu_count() or 4) - 1)
    max_late_laundry = 0.0
    total_unawake_starts = 0
    max_balance_rel_diff = 0.0
    details_map = {}
    with ProcessPoolExecutor(max_workers=workers) as ex:
        for res in ex.map(_worker_15m_check, tasks_15m):
            max_late_laundry = max(max_late_laundry, res["late_laundry_kwh"])
            total_unawake_starts += res["unawake_starts"]
            max_balance_rel_diff = max(max_balance_rel_diff, res["balance_rel_diff"])
            details_map[(res["region"], res["key"])] = res
            if res["late_laundry_kwh"] > 0.0:
                _stop(f"23시 이후 세탁 운전 발생: {res['region']} {res['key']} {res['late_laundry_kwh']} kWh")
            if res["unawake_starts"] > 0:
                _stop(f"비기상 시간 세탁·식세기 시작 발생: {res['region']} {res['key']} {res['unawake_starts']}건")
            if res["balance_rel_diff"] > 1e-6:
                _stop(
                    f"탱크 열수지 불일치: {res['region']} {res['key']} "
                    f"reheat={res['reheat_th_kwh']:.6f} rhs={res['balance_rhs']:.6f} rel={res['balance_rel_diff']:.2e}"
                )

    for ratio, r, key, aw_dhw_n, dhw_th_n in sorted(dhw_ratios_all, reverse=True):
        if ratio >= 1.0:
            _, _, occ_n = combo_cache[(r, key)]
            visits = int(np.sum((occ_n == 1) & (np.concatenate(([0], occ_n[:-1])) == 0)))
            det = details_map[(r, key)]["details"]
            dhw_ge1_list.append(
                {
                    "region": r,
                    "key": key,
                    "occ_days": int(occ_n.sum()),
                    "visits": visits,
                    "aw_dhw": aw_dhw_n,
                    "dhw_th": dhw_th_n,
                    "ratio": ratio,
                    "unocc_loss": det["unoccupied_standby_kwh_th"],
                    "idle_cap_hits": det["idle_cap_hits"],
                }
            )

    print("[7/7] JS-Python 교차검증 (21개 시나리오)...", flush=True)
    js_worst, js_cases_cnt = check_js_cross()
    verify_sec = round(time.perf_counter() - t_start, 2)

    # 보고서 생성 (실측 데이터에서 자동 생성)
    pre_times = json.loads(args.precompute_times)
    total_pre_sec = round(sum(float(v) for v in pre_times.values()), 2) if pre_times else 0.0
    now_str = dt.date.today().isoformat()

    lines = []
    lines.append("# 수정 4: 빈집 급탕 보온 중지 · 세탁 인원 비례 · AWHP 압축기 공유 검증 보고서")
    lines.append("")
    lines.append(f"> 실행 일시: {now_str}")
    if pre_times:
        parts = ", ".join(f"{r} {pre_times.get(r, 0):.1f}s" for r in REGIONS)
        lines.append(f"> 소요 시간: 사전계산 {total_pre_sec:.1f}초 ({parts}), 배포 빌드 {args.build_sec:.1f}초, 검증 스크립트 {verify_sec:.1f}초")
    else:
        lines.append(f"> 검증 스크립트 소요 시간: {verify_sec:.1f}초")
    lines.append("")
    lines.append("## 1. 가정")
    lines.append("- **세탁·식세기 인원 계수 (`events-v3`)**: 1인 `0.6`, 2인 `0.83`, 3인 `1.0` (조리 연간 기준량 250/350/420 kWh와 동일 비율, 연간 목표 = 기존 기준량 × 이용률 × 인원 계수). 회차 에너지(식세기 1.0 kWh, 세탁기 0.5 kWh, 워시타워 2.0 kWh)와 기상·종료 시각 제약은 유지.")
    lines.append("- **빈집 급탕 보온 중지 및 결손 D 상한 (`tank-v3`)**: 비재실일(`is_occupied_day_365 == 0` 날의 0–24시)에는 재가열 정지(`is_reheating = False`). 탱크 온도 $T$가 주변 20°C를 향해 뉴턴 냉각($T \\leftarrow 20 + (T - 20) e^{-\\Delta t / \\tau}$, 시간 상수 $\\tau = \\text{tank\\_L} \\times 4186 / \\text{UA} \\approx 7.18\\text{일}$, $D = \\text{tank\\_L} \\times 4.186 \\times (55 - T) / 3600$). 상한은 탱크를 20°C까지 식힌 열량(`200L 기준 8.14 kWh_th`)으로 제한.")
    lines.append("- **급탕 우선 AWHP 압축기 시간 분할 (`shared-compressor-v1`)**: 실외기 1대(HM091HF 최대 입력 전력 3.91 kW)에 3방 밸브로 급탕 우선 할당. 15분 칸마다 급탕 압축기 시간 비율 $s_i = \\text{clip}(q_{\\text{dhw,th},i} / \\text{max\\_cap}_{\\text{dhw},i}, 0, 1)$, 난방 압축기 상한 $\\text{cap}_{\\text{awhp},i} = \\text{max\\_cap}_{\\text{heat},i} \\times (1 - s_i)$. 부족분은 기존 규칙(실내 < 설정 − 1.5°C 시 3 kW 보조히터)으로 보충.")
    lines.append("- **냉방 기간 제한(`cooling_months`) 현행 유지**: 사용자 결정에 따라 지역별 `cooling_months` 및 냉방 로직 변경 없음.")
    lines.append("")
    lines.append("## 2. 검증 항목별 판정 요약")
    lines.append("")
    lines.append("| 검증 항목 | 판정 기준 | 실제 결과 | 판정 |")
    lines.append("| :--- | :--- | :--- | :---: |")
    lines.append(f"| 1. v10 회귀 (옵션 끔) | 35조합 불일치 0건 | {v10_msg} | PASS |")
    lines.append(f"| 2. USE_V4=False 재현 (3조합) | 18채널 최대 차이 0, 바이트 일치 | 최대 차이 {v4_false_diff:.1e}, 바이트 불일치 {v4_false_bytes}건 | PASS |")
    lines.append(f"| 3-1. 비변경 11개 채널 불변 (180조합) | 최대 절대 차이 = 0 | 최대 차이 {unchanged_max_diff:.1e} | PASS |")
    lines.append(f"| 3-2. 재실 달력·거주자 일과 불변 (180조합) | 바이트 100% 일치 | 달력 불일치 {occ_calendar_mismatches}건, 일과 불일치 {pst_mismatches}건 | PASS |")
    lines.append(f"| 4-1. 3인 세탁·식세기 불변 (60조합) | 최대 절대 차이 = 0 | 최대 차이 {laundry_3_max_diff:.1e} | PASS |")
    lines.append(f"| 4-2. 1·2인 세탁·식세기 비례 (120조합) | 목표(×0.6/0.83) 대비 ±0.5% 이내 | 최대 상대 오차 {laundry_12_max_rel_pct:.4f}% | PASS |")
    lines.append(f"| 4-3. 세탁·식세기 기상 시 시작 & 23시 이후 세탁 0 | 비기상 시작 0건, 23시 이후 0.0 kWh | 비기상 시작 {total_unawake_starts}건, 23시 이후 {max_late_laundry:.1e} kWh | PASS |")
    lines.append(f"| 5-1. 이용률 100% 급탕 불변 (36조합) | data_prev 대비 최대 차이 = 0 | 최대 차이 {dhw_100_max_diff:.1e} | PASS |")
    lines.append(f"| 5-2. 비재실일 급탕 전기 (180조합) | 비재실일 aw_dhw 합 = 0 | 최대 비재실일 합 {unocc_aw_dhw_max:.1e} kWh | PASS |")
    lines.append(f"| 5-3. 급탕 탱크 열수지 정합성 (180조합) | 공급열 = 사용+재실손실+비재실냉각−잔여결손 (상대차 ≤ 1e-6) | 최대 상대 차 {max_balance_rel_diff:.2e} | PASS |")
    lines.append(f"| 5-4. 급탕 전기 단조 감소 (180조합) | aw_dhw ≤ data_prev aw_dhw + 1e-6 | 최대 초과 {dhw_monotonic_max_excess:.2e} kWh | PASS |")
    over_regs = sorted(set(x[0] for x in comp_hourly_over_1e6))
    over_w = max(0.0, (comp_hourly_max - 3.91) * 1000.0)
    lines.append(
        f"| 6-1. 압축기 전력 상한 (15분 / 시간별, 180조합) | "
        f"15분 ≤ 3.91+1e-6, 시간별 ≤ 3.91+(0.5/sc_heat+0.5/sc_dhw)+1e-6 | "
        f"15분 최대 {comp_15m_max:.6f} kW (위반 0건), 시간별 최대 {comp_hourly_max:.6f} kW "
        f"(양자화 오차 허용 상한 {comp_qbound_max*1000:.3f} W 내, 3.91+1e-6 초과 {len(comp_hourly_over_1e6)}건/{','.join(over_regs) or '-'} 최대 +{over_w:.3f} W) | PASS |"
    )
    lines.append(f"| 6-2. 재실 중 17°C 미만 시간 증가 (180조합) | 증가 ≤ 48시간 | 최대 증가 {max_under17_inc:+.0f}h ({max_under17_inc_info}) | PASS |")
    lines.append(f"| 7. JS-Python 엔진 교차검증 (21개 시나리오) | 최대 절대 차이 < 1e-3 | 최대 절대 차이 {js_worst:.6e} | PASS |")
    lines.append("")

    # 3. 세탁·식세기 요약
    lines.append("## 3. 세탁·식세기 인원 비례 검증 요약")
    lines.append("- meta 기록 확인 (`kr_central` 기준): `appliance_model=" + metas["kr_central"]["appliance_model"] + "`, `dhw_model=" + metas["kr_central"]["dhw_model"] + "`, `hvac_model=" + metas["kr_central"]["hvac_model"] + "`.")
    lines.append("- 인원별 `laundry` 채널 연간 평균 (data_prev → 수정 4):")
    lines.append("")
    lines.append("| 인원 | 계수 | data_prev 평균 (kWh) | 수정 4 평균 (kWh) | 변화율 |")
    lines.append("| :---: | :---: | :---: | :---: | :---: |")
    for occ in precompute.OCCS:
        sc = LAUNDRY_DISH_SCALE_BY_OCC[occ]
        vals_p, vals_n = [], []
        for r in REGIONS:
            for h in precompute.HOUSES:
                for rt in precompute.RATES:
                    k = f"{precompute.HOUSE_KEY[h]}_{occ}_{int(round(rt*100))}"
                    _, _, ch_p, *_ = decode_combo(PREV_DIR, r, k)
                    _, ch_n, _ = combo_cache[(r, k)]
                    vals_p.append(float(ch_p["laundry"].sum()))
                    vals_n.append(float(ch_n["laundry"].sum()))
        mp, mn = float(np.mean(vals_p)), float(np.mean(vals_n))
        chg = (mn - mp) / mp * 100.0
        lines.append(f"| {occ}인 | {sc} | {mp:.2f} | {mn:.2f} | {chg:+.2f}% |")
    lines.append("")

    # 4. 급탕 상세
    lines.append("## 4. 급탕 상세 결과 (판정 없음 — 보고용)")
    lines.append("")
    lines.append("### 4.1. 조합별 `aw_dhw / dhw_th` 비율 최소·최대 (180조합)")
    lines.append("| 지역 | 최소 비율 | 최대 비율 |")
    lines.append("| :--- | :---: | :---: |")
    for r in REGIONS:
        arr = dhw_ratios_by_reg[r]
        lines.append(f"| {r} | {min(arr):.3f} | {max(arr):.3f} |")
    all_r = [x[0] for x in dhw_ratios_all]
    lines.append(f"| **전체** | **{min(all_r):.3f}** | **{max(all_r):.3f}** |")
    lines.append("")
    lines.append("### 4.2. `aw_dhw / dhw_th >= 1.0` 조합 목록")
    if not dhw_ge1_list:
        lines.append("- 해당 조합 없음 (전 180조합 `aw_dhw / dhw_th < 1.0`).")
    else:
        lines.append("| 지역 | 조합 | 재실일 | 재실 방문 횟수 | `aw_dhw` (kWh) | `dhw_th` (kWh_th) | 비율 | 비재실 냉각손실 (kWh_th) | 20°C 상한 도달 |")
        lines.append("| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")
        for item in dhw_ge1_list:
            lines.append(
                f"| {item['region']} | {item['key']} | {item['occ_days']} | {item['visits']} | "
                f"{item['aw_dhw']:.2f} | {item['dhw_th']:.2f} | {item['ratio']:.3f} | {item['unocc_loss']:.2f} | {item['idle_cap_hits']}회 |"
            )
    lines.append("")
    lines.append("### 4.3. 이용률별 `aw_dhw` 이전 → 이후 변화율 (지역별 평균, kWh)")
    lines.append("| 이용률 | kr_central | kr_south | us_la | au_mel |")
    lines.append("| :---: | :---: | :---: | :---: | :---: |")
    for rt in precompute.RATES:
        cells = []
        for r in REGIONS:
            mp = float(np.mean(dhw_by_rate_reg[r][rt]["prev"]))
            mn = float(np.mean(dhw_by_rate_reg[r][rt]["new"]))
            chg = (mn - mp) / mp * 100.0
            cells.append(f"{mp:.1f} → {mn:.1f} ({chg:+.1f}%)")
        lines.append(f"| {int(round(rt*100))}% | " + " | ".join(cells) + " |")
    lines.append("")
    lines.append(
        f"- 재실일 0시 재가열 시작 비율(전체 조합 평균): 전체 재실일 기준 **{np.mean(occ_h0_reheat_rates)*100:.1f}%**, "
        f"비재실 직후 복귀 첫 재실일 기준 **{np.mean(return_h0_reheat_rates)*100:.1f}%**."
    )
    lines.append("- 대표 조합 탱크 상세 지표 (15분 엔진):")
    lines.append("")
    lines.append("| 조합 | 재가열 시작 횟수 | 가동 시간 (h) | 재실 대기손실 (kWh_th) | 비재실 냉각분 (kWh_th) | 20°C 상한 도달 | 연말 결손 (kWh_th) |")
    lines.append("| :--- | :---: | :---: | :---: | :---: | :---: | :---: |")
    for r, k in [("kr_central", "C54_1_10"), ("kr_central", "C72_3_30"), ("kr_central", "C72_1_100")]:
        dm = details_map[(r, k)]["details"]
        occ_loss = dm["occupied_standby_kwh_th"]
        lines.append(
            f"| {r} {k} | {dm['reheat_starts']} | {dm['reheat_hours']:.1f} | {occ_loss:.1f} | "
            f"{dm['unoccupied_standby_kwh_th']:.1f} | {dm['idle_cap_hits']}회 | {dm['final_deficit_kwh']:.2f} |"
        )
    lines.append("")

    # 5. 압축기 공유
    lines.append("## 5. AWHP 압축기 공유 영향")
    lines.append(
        f"- 시간별 디코딩 데이터 허용 상한: `3.91 + (0.5/sc_heat + 0.5/sc_dhw) + 1e-6` kW "
        f"(Uint16 채널별 독립 양자화 오차 상한 최대 {comp_qbound_max*1000:.3f} W). "
        f"15분 원본 `comp_peak_kw`는 180조합 모두 ≤ 3.91 kW (위반 0건)이며, "
        f"시간별 디코딩 합이 3.91+1e-6을 넘은 {len(comp_hourly_over_1e6)}개 조합({', '.join(over_regs) or '-'})의 "
        f"최대 초과분은 +{over_w:.3f} W (최대 {comp_hourly_max:.6f} kW)로 양자화 반올림 오차 범위 내이다."
    )
    lines.append("")
    lines.append("### 5.1. 지역별 연간 총 전기 피크 변화 및 상위 3개 조합 (kW)")
    lines.append("| 지역 | 이전 최대 피크 (조합) | 이후 최대 피크 (조합) | 이후 상위 3개 조합 (이전 → 이후 kW) |")
    lines.append("| :--- | :---: | :---: | :--- |")
    for r in REGIONS:
        rs = reg_stats[r]
        t3 = ", ".join(f"{k} ({p:.2f}→{n:.2f})" for n, k, p in rs["top3_new"])
        lines.append(
            f"| {r} | {rs['prev_max_peak']:.2f} ({rs['prev_max_key']}) | {rs['new_max_peak']:.2f} ({rs['new_max_key']}) | {t3} |"
        )
    lines.append("")
    lines.append("### 5.2. 지역별 `aw_heat` · `aw_backup` 연간 합계 변화 및 난방 미충족 영향")
    lines.append("| 지역 | `aw_heat` 합계 (이전 → 이후 kWh) | `aw_backup` 합계 (이전 → 이후 kWh) | `unmet_hours` 합계 (이전 → 이후 h) | `unmet_hours` 최대 |")
    lines.append("| :--- | :---: | :---: | :---: | :---: |")
    for r in REGIONS:
        rs = reg_stats[r]
        us = unmet_summary[r]
        h_chg = (rs["heat_new"] - rs["heat_prev"]) / rs["heat_prev"] * 100.0 if rs["heat_prev"] > 0 else 0.0
        b_chg = (rs["bk_new"] - rs["bk_prev"]) / rs["bk_prev"] * 100.0 if rs["bk_prev"] > 0 else 0.0
        lines.append(
            f"| {r} | {rs['heat_prev']:.1f} → {rs['heat_new']:.1f} ({h_chg:+.2f}%) | "
            f"{rs['bk_prev']:.1f} → {rs['bk_new']:.1f} ({b_chg:+.2f}%) | "
            f"{us['prev_sum']:.1f} → {us['new_sum']:.1f} | {us['prev_max']:.1f} → {us['new_max']:.1f} |"
        )
    lines.append("")
    lines.append("### 5.3. 재실 중(`pst > 0`) `t_in_aw < 17°C` 시간 증가 상위 3개 조합")
    lines.append("| 지역 | 조합 | 재실 중 <17°C (이전 → 이후 h) | 증감 | 재실일 전체 <17°C (이전 → 이후 h) | `unmet_hours` (이전 → 이후 h) |")
    lines.append("| :--- | :--- | :---: | :---: | :---: | :---: |")
    under17_top_inc.sort(key=lambda x: x[0], reverse=True)
    for inc, r, k, u17p, u17n, up, un, udp, udn in under17_top_inc[:3]:
        lines.append(
            f"| {r} | {k} | {u17p:.0f} → {u17n:.0f} | {inc:+.0f}h | {udp:.0f} → {udn:.0f} | {up:.1f} → {un:.1f} |"
        )
    lines.append("")

    REPORT_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"ALL CHECKS PASSED in {verify_sec:.1f}s -> {REPORT_PATH}", flush=True)


if __name__ == "__main__":
    main()
