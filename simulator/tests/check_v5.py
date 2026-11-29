"""수정 5 검증 및 보고서 자동 생성 스크립트.

사용:
  python simulator/tests/check_v5.py [--precompute-times '{"kr_central":...}'] [--build-sec 0.6]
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
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from engine.occupancy_tus import OccupancyTUSModel
from engine.schema import load_country_config
from engine.weather import load_weather_data
from simulator.precompute import precompute

DATA_DIR = ROOT / "simulator" / "data"
PREV_DIR = ROOT / "simulator" / "data_prev"
REPORT_PATH = ROOT / "simulator" / "docs" / "수정5_냉방내부발열_검증.md"

REGIONS = list(precompute.REGIONS.keys())
UNCHANGED_CHANNELS = [
    "cook",
    "laundry",
    "plug",
    "light",
    "fridge",
    "gas_dhw_kg",
    "dhw_th",
    "aw_dhw",
    "aw_standby",
]


def _stop(msg: str):
    print(f"[STOP CONDITION FAILED] {msg}", file=sys.stderr, flush=True)
    sys.exit(1)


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


def check_use_v5_false():
    targets = [
        ("kr_central", "MONO Core 72", 1, 1.0, "C72_1_100"),
        ("kr_central", "MONO Core 54", 3, 0.3, "C54_3_30"),
        ("au_mel", "DUO Max 45", 2, 0.1, "D45_2_10"),
    ]
    max_diff = 0.0
    byte_mismatches = 0
    with tempfile.TemporaryDirectory() as td:
        orig = precompute.USE_V5
        try:
            precompute.USE_V5 = False
            for reg, h_name, occ, rate, key in targets:
                precompute.run_combo((reg, h_name, occ, rate), out_root=td)
                _, _, ch_new, _, _, pst_raw_n, occ_raw_n, raw_new = decode_combo(
                    Path(td), reg, key, meta_root=PREV_DIR
                )
                _, _, ch_prev, _, _, pst_raw_p, occ_raw_p, raw_prev = decode_combo(PREV_DIR, reg, key)
                for c in ch_prev:
                    max_diff = max(max_diff, float(np.max(np.abs(ch_new[c] - ch_prev[c]))))
                if raw_new != raw_prev or pst_raw_n != pst_raw_p or occ_raw_n != occ_raw_p:
                    byte_mismatches += 1
        finally:
            precompute.USE_V5 = orig
    assert precompute.USE_V5 is True
    if max_diff > 0.0 or byte_mismatches > 0:
        _stop(f"USE_V5=False 재현 불일치: max_diff={max_diff}, byte_mismatches={byte_mismatches}")
    return max_diff, byte_mismatches


def _worker_gain_check(task):
    """원시 15분 TUS 배열에서 사람·가전 내부 발열 연간 합(kWh) 계산."""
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
        appliance_events_v3=(precompute.USE_EVENTS_V2 and precompute.USE_V4),
    )
    tus = model.simulate_year(occupancy_rate=rate)
    sleeping = (np.array(tus["persons_state_15min"]) == 2).sum(axis=0).astype(float)
    ref_people_kwh = float(
        0.080 * np.sum(tus["occupants_active_15min"]) * precompute.DT
        + 0.050 * np.sum(sleeping) * precompute.DT
    )
    ap = tus["appliance_15min"]
    ref_app_kwh = float(
        sum(
            frac * float(np.sum(np.asarray(ap[k], dtype=float)) * precompute.DT)
            for k, frac in precompute.APPLIANCE_GAIN_FRAC.items()
        )
    )
    key = f"{precompute.HOUSE_KEY[h_name]}_{occ}_{int(round(rate * 100))}"
    return region, key, ref_people_kwh, ref_app_kwh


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


def _combo_metrics(rec, ch, pst):
    at_home = (pst > 0).any(axis=0)
    t_aw = ch["t_in_aw"]
    return {
        "cool_base": float(ch["cool_base"].sum()),
        "aw_cool": float(ch["aw_cool"].sum()),
        "heat_th_base": float(ch["heat_th_base"].sum()),
        "gas_heat_kg": float(ch["gas_heat_kg"].sum()),
        "aw_heat": float(ch["aw_heat"].sum()),
        "aw_backup": float(ch["aw_backup"].sum()),
        "unmet_hours": float(rec["check"]["unmet_hours"]),
        "u17": float(np.sum(at_home & (t_aw < 17.0))),
        "o28": float(np.sum(at_home & (t_aw > 28.0))),
    }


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

    print("[2/7] USE_V5 = False 재현 검증 (3조합)...", flush=True)
    v5_false_diff, v5_false_bytes = check_use_v5_false()

    print("[3/7] 비변경 채널·재실 바이트 및 meta 검증 (180조합)...", flush=True)
    unchanged_max_diff = 0.0
    occ_calendar_mismatches = 0
    pst_mismatches = 0
    max_under17_inc = -1e9
    max_under17_inc_info = ""

    metas = {}
    prev_cache = {}
    new_cache = {}
    metrics_prev = {}
    metrics_new = {}

    for r in REGIONS:
        meta_new_t = (DATA_DIR / r / "meta.js").read_text(encoding="utf-8")
        meta_new = json.loads(meta_new_t[len("SCDATA.meta(") : -3])
        metas[r] = meta_new
        if (
            meta_new.get("gain_model") != "state-appliance-v1"
            or meta_new.get("cooling_latent") != "shr-v1"
            or meta_new.get("appliance_gain_frac") != precompute.APPLIANCE_GAIN_FRAC
            or abs(float(meta_new.get("cooling_shr", -1.0)) - float(precompute.REGIONS[r]["cooling_shr"])) > 1e-12
        ):
            _stop(
                f"{r} meta 표기 불일치: gain_model={meta_new.get('gain_model')}, "
                f"cooling_latent={meta_new.get('cooling_latent')}, cooling_shr={meta_new.get('cooling_shr')}"
            )

        idx_data = json.loads((DATA_DIR / r / "index.json").read_text(encoding="utf-8"))
        combos_r = idx_data["combos"]
        if len(combos_r) != 45:
            _stop(f"{r} 조합 수 {len(combos_r)} != 45")

        for c in combos_r:
            key = c["key"]
            _, rec_n, ch_n, pst_n, _, pst_raw_n, occ_raw_n, _ = decode_combo(DATA_DIR, r, key)
            _, rec_p, ch_p, pst_p, _, pst_raw_p, occ_raw_p, _ = decode_combo(PREV_DIR, r, key)
            new_cache[(r, key)] = (rec_n, ch_n, pst_n)
            prev_cache[(r, key)] = (rec_p, ch_p, pst_p)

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

            mp = _combo_metrics(rec_p, ch_p, pst_p)
            mn = _combo_metrics(rec_n, ch_n, pst_n)
            metrics_prev[(r, key)] = mp
            metrics_new[(r, key)] = mn

            inc17 = mn["u17"] - mp["u17"]
            if inc17 > max_under17_inc:
                max_under17_inc = inc17
                max_under17_inc_info = f"{r} {key} ({mp['u17']:.0f}h → {mn['u17']:.0f}h)"
            if inc17 > 48.0:
                _stop(
                    f"재실 중 t_in_aw < 17°C 48시간 초과 증가: {r} {key} "
                    f"{mp['u17']:.0f}h -> {mn['u17']:.0f}h (+{inc17:.0f}h)"
                )

    print("[4/7] 내부 발열 합 검산 (180조합 병렬)...", flush=True)
    tasks = [
        (r, h, o, rt)
        for r in REGIONS
        for h in precompute.HOUSES
        for o in precompute.OCCS
        for rt in precompute.RATES
    ]
    workers = max(1, (os.cpu_count() or 4) - 1)
    max_people_rel = 0.0
    max_app_rel = 0.0
    with ProcessPoolExecutor(max_workers=workers) as ex:
        for reg_k, key, ref_p, ref_a in ex.map(_worker_gain_check, tasks):
            rec_n, _, _ = new_cache[(reg_k, key)]
            chk = rec_n["check"]
            if "q_int_people_kwh" not in chk or "q_int_appliance_kwh" not in chk:
                _stop(f"check에 q_int_* 누락: {reg_k} {key}")
            got_p = float(chk["q_int_people_kwh"])
            got_a = float(chk["q_int_appliance_kwh"])
            rel_p = abs(got_p - ref_p) / max(abs(ref_p), 1e-12)
            rel_a = abs(got_a - ref_a) / max(abs(ref_a), 1e-12)
            max_people_rel = max(max_people_rel, rel_p)
            max_app_rel = max(max_app_rel, rel_a)
            if rel_p > 1e-9:
                _stop(f"사람 발열 합 검산 실패: {reg_k} {key} got={got_p} ref={ref_p} rel={rel_p:.3e}")
            if rel_a > 1e-6:
                _stop(f"가전 발열 합 검산 실패: {reg_k} {key} got={got_a} ref={ref_a} rel={rel_a:.3e}")

    print("[5/7] 기준 조합(kr_central C72_3_100) 재현 확인...", flush=True)
    ref_rec, _, _ = new_cache[("kr_central", "C72_3_100")]
    ref_heat = float(ref_rec["summary"]["heat_th_base"])
    ref_cool = float(ref_rec["summary"]["cool_base"])
    heat_rel_pct = abs(ref_heat - 2558.1) / 2558.1 * 100.0
    cool_rel_pct = abs(ref_cool - 372.6) / 372.6 * 100.0
    if heat_rel_pct > 0.5 or cool_rel_pct > 0.5:
        _stop(
            f"기준 조합 ±0.5% 초과: heat_th_base={ref_heat:.3f} (목표 2558.1, {heat_rel_pct:.3f}%), "
            f"cool_base={ref_cool:.3f} (목표 372.6, {cool_rel_pct:.3f}%), "
            f"q_int_people_kwh={ref_rec['check']['q_int_people_kwh']:.3f}, "
            f"q_int_appliance_kwh={ref_rec['check']['q_int_appliance_kwh']:.3f}"
        )

    print("[6/7] 열대야 및 변화 표 데이터 집계...", flush=True)
    hod = np.arange(8760) % 24
    night_mask_yr = (hod >= 22) | (hod < 6)
    tropical_data = {}
    for reg_k in ("kr_central", "kr_south"):
        w = load_weather_data(ROOT / precompute.REGIONS[reg_k]["weather"])
        t15 = w["temp_air"].values
        dates_365 = pd.date_range("2026-01-01", periods=365, freq="D")
        _, ch_n, _ = new_cache[(reg_k, "C72_3_100")]
        _, ch_p, _ = prev_cache[(reg_k, "C72_3_100")]
        nights = []
        for d in range(364):
            t_min = float(t15[d * 96 + 18 * 4 : (d + 1) * 96 + 9 * 4].min())
            if t_min >= 25.0:
                sl = slice(d * 24 + 22, (d + 1) * 24 + 6)
                tp = ch_p["t_in_aw"][sl]
                tn = ch_n["t_in_aw"][sl]
                cp = float(ch_p["cool_base"][sl].sum())
                cn = float(ch_n["cool_base"][sl].sum())
                nights.append(
                    {
                        "date": dates_365[d].strftime("%m-%d"),
                        "out_min": t_min,
                        "mean_p": float(tp.mean()),
                        "max_p": float(tp.max()),
                        "mean_n": float(tn.mean()),
                        "max_n": float(tn.max()),
                        "cool_p": cp,
                        "cool_n": cn,
                    }
                )
        yr_p = float(ch_p["cool_base"].sum())
        yr_n = float(ch_n["cool_base"].sum())
        nt_p = float(ch_p["cool_base"][night_mask_yr].sum())
        nt_n = float(ch_n["cool_base"][night_mask_yr].sum())
        tropical_data[reg_k] = {
            "nights": nights,
            "yr_p": yr_p,
            "yr_n": yr_n,
            "nt_p": nt_p,
            "nt_n": nt_n,
            "share_p": (nt_p / yr_p * 100.0) if yr_p > 0 else 0.0,
            "share_n": (nt_n / yr_n * 100.0) if yr_n > 0 else 0.0,
        }

    print("[7/7] JS-Python 교차검증 (21개 시나리오)...", flush=True)
    js_worst, js_cases_cnt = check_js_cross()
    verify_sec = round(time.perf_counter() - t_start, 2)

    # 보고서 자동 생성
    pre_times = json.loads(args.precompute_times)
    total_pre_sec = round(sum(float(v) for v in pre_times.values()), 2) if pre_times else 0.0
    now_str = dt.date.today().isoformat()

    lines = []
    lines.append("# 수정 5: 내부 발열 재구성(사람 상태별 + 가전) · 냉방 잠열(현열비) 검증 보고서")
    lines.append("")
    lines.append(f"> 실행 일시: {now_str}")
    if pre_times:
        parts = ", ".join(f"{r} {pre_times.get(r, 0):.1f}s" for r in REGIONS)
        lines.append(
            f"> 소요 시간: 사전계산 {total_pre_sec:.1f}초 ({parts}), 배포 빌드 {args.build_sec:.1f}초, 검증 스크립트 {verify_sec:.1f}초"
        )
    else:
        lines.append(f"> 검증 스크립트 소요 시간: {verify_sec:.1f}초")
    lines.append("")

    lines.append("## 1. 가정")
    lines.append("- **사람 현열 (`state-appliance-v1`)**: 깨어 있는 재실자 `80 W`, 수면자(`persons_state == 2`) `50 W`, 외출 `0 W` (엔진 내장 설계 인원 일괄 `80 W` 비활성화 `builtin_occupant_gain=False`로 이중 계산 및 외출 중 발열 제거).")
    lines.append(
        "- **가전 실내 방열 비율 (`APPLIANCE_GAIN_FRAC`)**: `cooking 0.5`(레인지 후드 배기), `dishwasher 0.3`, `laundry 0.3`(배수·배기), `plug 1.0`, `lighting 1.0`, `fridge 1.0`, `vent_standby 1.0`."
    )
    lines.append("- **냉방 잠열 현열비 (`shr-v1`)**: 한국(`kr_central`, `kr_south`) `0.75`, 미국 LA(`us_la`)·호주 멜버른(`au_mel`) `0.90` (건조 여름). 냉방 전력 = 현열 냉방량 / SHR / COP, 실내 온도·현열 냉방량·8 kW 상한은 불변.")
    lines.append("- **냉방 COP 4.4 고정**: 기준안·도입안 공통 별도 시스템 에어컨 정격값(수정 4 AWHP 압축기 공유 검사 대상 제외).")
    lines.append("- **냉방 설정온도**: 깨어 있는 재실 시 `26°C`, 수면 중 `27°C` 유지(외출·비재실일 정지).")
    lines.append("- **냉방 기간 제한 유지**: 한국(`kr_central`, `kr_south`) `6–9월`, 미국 LA(`us_la`) `6–10월`, 호주 멜버른(`au_mel`) `12–3월`.")
    lines.append("- **창문 환기 규칙 유지**: 수동형 제어(`engine/passive_climate.py`) 현행 유지.")
    lines.append("")

    lines.append("## 2. 검증 항목별 판정 요약")
    lines.append("")
    lines.append("| 검증 항목 | 판정 기준 | 실제 결과 | 판정 |")
    lines.append("| :--- | :--- | :--- | :---: |")
    lines.append(f"| 1. v10 회귀 (옵션 끔) | 35조합 불일치 0건 | {v10_msg} | PASS |")
    lines.append(f"| 2. USE_V5=False 재현 (3조합) | 18채널 최대 차이 0, 바이트 일치 | 최대 차이 {v5_false_diff:.1e}, 바이트 불일치 {v5_false_bytes}건 | PASS |")
    lines.append(f"| 3-1. 비변경 9개 채널 불변 (180조합) | 최대 절대 차이 = 0 | 최대 차이 {unchanged_max_diff:.1e} | PASS |")
    lines.append(f"| 3-2. 재실 달력·거주자 일과 불변 (180조합) | 바이트 100% 일치 | 달력 불일치 {occ_calendar_mismatches}건, 일과 불일치 {pst_mismatches}건 | PASS |")
    lines.append(f"| 4. 발열 합 검산 (180조합) | 사람 상대차 ≤ 1e-9, 가전 ≤ 1e-6 | 사람 최대 {max_people_rel:.2e}, 가전 최대 {max_app_rel:.2e} | PASS |")
    lines.append(
        f"| 5. 기준 조합 재현 (`kr_central C72_3_100`) | `heat_th_base` 2558.1±0.5%, `cool_base` 372.6±0.5% | "
        f"`heat_th_base` {ref_heat:.1f} ({heat_rel_pct:.3f}%), `cool_base` {ref_cool:.1f} ({cool_rel_pct:.3f}%) | PASS |"
    )
    lines.append(f"| 6. 재실 중 `t_in_aw < 17°C` 시간 증가 (180조합) | 증가 ≤ 48시간 | 최대 증가 {max_under17_inc:+.0f}h ({max_under17_inc_info}) | PASS |")
    lines.append(f"| 9. JS-Python 엔진 교차검증 ({js_cases_cnt}개 시나리오) | 최대 절대 차이 < 1e-3 | 최대 절대 차이 {js_worst:.6e} | PASS |")
    lines.append("")

    lines.append("## 3. 기준 조합 및 지역별 · 주요 조합 변화 (판정 없음 — 보고용)")
    lines.append("")
    lines.append(
        f"- 기준 조합 `kr_central C72_3_100` 내부 발열 연간 합: "
        f"사람 `{ref_rec['check']['q_int_people_kwh']:.1f} kWh`, 가전 `{ref_rec['check']['q_int_appliance_kwh']:.1f} kWh` "
        f"(합계 `{ref_rec['check']['q_int_people_kwh'] + ref_rec['check']['q_int_appliance_kwh']:.1f} kWh`)."
    )
    lines.append("")
    lines.append("### 3.1. 지역별 45조합 평균 변화 (이전 → 이후)")
    lines.append(
        "| 지역 | `cool_base` (kWh) | `aw_cool` (kWh) | `heat_th_base` (kWh) | `gas_heat_kg` (kg) | `aw_heat` (kWh) | `aw_backup` (kWh) | `unmet_hours` 평균(최대) (h) | 재실 `<17°C` 평균(최대) (h) | 재실 `>28°C` 평균(최대) (h) |"
    )
    lines.append("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")

    def _fmt_arrow(vp, vn, fmt=".1f"):
        chg = ((vn - vp) / vp * 100.0) if vp > 0 else 0.0
        return f"{vp:{fmt}} → {vn:{fmt}} ({chg:+.1f}%)"

    for r in REGIONS:
        keys_r = [c["key"] for c in json.loads((DATA_DIR / r / "index.json").read_text(encoding="utf-8"))["combos"]]
        mp_list = [metrics_prev[(r, k)] for k in keys_r]
        mn_list = [metrics_new[(r, k)] for k in keys_r]

        def _mean(lst, field):
            return float(np.mean([x[field] for x in lst]))

        def _max(lst, field):
            return float(np.max([x[field] for x in lst]))

        lines.append(
            f"| {r} | {_fmt_arrow(_mean(mp_list,'cool_base'), _mean(mn_list,'cool_base'))} | "
            f"{_fmt_arrow(_mean(mp_list,'aw_cool'), _mean(mn_list,'aw_cool'))} | "
            f"{_fmt_arrow(_mean(mp_list,'heat_th_base'), _mean(mn_list,'heat_th_base'))} | "
            f"{_fmt_arrow(_mean(mp_list,'gas_heat_kg'), _mean(mn_list,'gas_heat_kg'))} | "
            f"{_fmt_arrow(_mean(mp_list,'aw_heat'), _mean(mn_list,'aw_heat'))} | "
            f"{_fmt_arrow(_mean(mp_list,'aw_backup'), _mean(mn_list,'aw_backup'))} | "
            f"{_mean(mp_list,'unmet_hours'):.1f}({_max(mp_list,'unmet_hours'):.1f}) → {_mean(mn_list,'unmet_hours'):.1f}({_max(mn_list,'unmet_hours'):.1f}) | "
            f"{_mean(mp_list,'u17'):.1f}({_max(mp_list,'u17'):.0f}) → {_mean(mn_list,'u17'):.1f}({_max(mn_list,'u17'):.0f}) | "
            f"{_mean(mp_list,'o28'):.1f}({_max(mp_list,'o28'):.0f}) → {_mean(mn_list,'o28'):.1f}({_max(mn_list,'o28'):.0f}) |"
        )
    lines.append("")

    lines.append("### 3.2. 한국 주요 조합 개별 변화 (`kr_central` · `kr_south` C72 1·2·3인 100%, 이전 → 이후)")
    lines.append(
        "| 지역 | 조합 | `cool_base` (kWh) | `aw_cool` (kWh) | `heat_th_base` (kWh) | `gas_heat_kg` (kg) | `aw_heat` (kWh) | `aw_backup` (kWh) | `unmet_hours` (h) | 재실 `<17°C` (h) | 재실 `>28°C` (h) |"
    )
    lines.append("| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")
    for r in ("kr_central", "kr_south"):
        for occ in (1, 2, 3):
            k = f"C72_{occ}_100"
            mp = metrics_prev[(r, k)]
            mn = metrics_new[(r, k)]
            lines.append(
                f"| {r} | {k} | {_fmt_arrow(mp['cool_base'], mn['cool_base'])} | "
                f"{_fmt_arrow(mp['aw_cool'], mn['aw_cool'])} | "
                f"{_fmt_arrow(mp['heat_th_base'], mn['heat_th_base'])} | "
                f"{_fmt_arrow(mp['gas_heat_kg'], mn['gas_heat_kg'])} | "
                f"{_fmt_arrow(mp['aw_heat'], mn['aw_heat'])} | "
                f"{_fmt_arrow(mp['aw_backup'], mn['aw_backup'])} | "
                f"{mp['unmet_hours']:.1f} → {mn['unmet_hours']:.1f} | "
                f"{mp['u17']:.0f} → {mn['u17']:.0f} | "
                f"{mp['o28']:.0f} → {mn['o28']:.0f} |"
            )
    lines.append("")

    lines.append("## 4. 참고 비교: 한국 3인 100% 1인당 냉방 전력 vs 한전 2022년 (판정 없음 — 보고용)")
    lines.append("- 비교 기준: 한전 2022년 주택용 1인당 냉방 전력 **191.5 kWh/년**.")
    lines.append("")
    lines.append("| 지역 | 조합 | 이전 `cool_base`/인 (kWh) | 이후 `cool_base`/인 (kWh) | 한전(191.5) 대비 | 이후 `aw_cool`/인 (kWh) |")
    lines.append("| :--- | :--- | :---: | :---: | :---: | :---: |")
    for r in ("kr_central", "kr_south"):
        for h in precompute.HOUSES:
            hk = precompute.HOUSE_KEY[h]
            k = f"{hk}_3_100"
            cp = metrics_prev[(r, k)]["cool_base"] / 3.0
            cn = metrics_new[(r, k)]["cool_base"] / 3.0
            an = metrics_new[(r, k)]["aw_cool"] / 3.0
            lines.append(f"| {r} | {k} | {cp:.1f} | {cn:.1f} | {cn / 191.5 * 100.0:.1f}% | {an:.1f} |")
    lines.append("")

    lines.append("## 5. 열대야 밤별 실내 온도 · 냉방 전력 (판정 없음 — 보고용)")
    lines.append("- 열대야 정의: TMY 15분 외기온에서 당일 `18:00` ~ 익일 `09:00` (`[18:00, 09:00)`) 최저 기온 ≥ `25.0°C`.")
    for r in ("kr_central", "kr_south"):
        td = tropical_data[r]
        lines.append("")
        lines.append(
            f"### 5.{'1' if r == 'kr_central' else '2'}. `{r} C72_3_100` (열대야 {len(td['nights'])}밤; "
            f"연간 냉방 중 22–06시 비중: {td['share_p']:.1f}% ({td['nt_p']:.1f}/{td['yr_p']:.1f} kWh) → "
            f"{td['share_n']:.1f}% ({td['nt_n']:.1f}/{td['yr_n']:.1f} kWh))"
        )
        lines.append("")
        lines.append("| 밤(시작일) | 외기 최저 (°C) | 22–06시 `t_in_aw` 평균 (이전 → 이후 °C) | 22–06시 `t_in_aw` 최고 (이전 → 이후 °C) | 22–06시 `cool_base` (이전 → 이후 kWh) |")
        lines.append("| :---: | :---: | :---: | :---: | :---: |")
        for nt in td["nights"]:
            lines.append(
                f"| {nt['date']} | {nt['out_min']:.2f} | {nt['mean_p']:.2f} → {nt['mean_n']:.2f} | "
                f"{nt['max_p']:.2f} → {nt['max_n']:.2f} | {nt['cool_p']:.2f} → {nt['cool_n']:.2f} |"
            )
    lines.append("")

    # LF 줄바꿈 유지
    REPORT_PATH.write_bytes(("\n".join(lines) + "\n").encode("utf-8"))
    print(f"ALL CHECKS PASSED in {verify_sec:.1f}s -> {REPORT_PATH}", flush=True)


if __name__ == "__main__":
    main()
