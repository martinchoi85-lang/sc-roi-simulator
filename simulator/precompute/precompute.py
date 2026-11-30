"""SC ROI 시뮬레이터 1단계 사전계산.

기존 v10 엔진(engine/)의 Step1(재실·가전, KOSIS TUS) + Step2(5R1C 열, 가스보일러/AWHP, 급탕)
로직을 그대로 호출해 (모델 × 거주자 × 이용률) 조합별 1년 시간별 용도별 에너지를 만든다.
AWHP 유/무 두 경우를 한 조합 파일에 함께 저장한다(설치 전 = 가스보일러 기준안 필요).

사용:
  python -m simulator.precompute.precompute --region kr_central [--jobs 2] [--only "MONO Core 72|3|1.0"]
출력: simulator/data/<region>/meta.js, simulator/data/<region>/c_<key>.js
"""
import argparse, base64, json, sys, time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from engine.schema import load_country_config
from engine.weather import load_weather_data
from engine.occupancy_tus import OccupancyTUSModel, COOKING_ANNUAL_KWH_BY_OCC, LAUNDRY_DISH_SCALE_BY_OCC
from engine.thermal_5r1c import simulate_thermal_5r1c
from engine.heat_pump import (DHW_SHOWER_GAP_MIN,
                              generate_event_based_dhw, simulate_dhw_tank_reheat,
                              mains_water_temp_daily,
                              calculate_hm091hf_cop, calculate_hm091hf_max_capacity,
                              simulate_awhp_space_heating_with_capacity_bound)
from engine.pv import simulate_pv_generation_1kwp
from engine import passive_climate
USE_PASSIVE = True  # v2: 수직창 일사·차양·창문 환기 (engine/passive_climate.py). False면 v10과 동일
USE_EVENTS = True   # 가전 개별 이벤트화 (조리/식세기/세탁). False면 v10 기대값 곡선과 동일
USE_EVENTS_V2 = True  # 수정3: 끼니 기반 조리, 깨어있는 시간 세탁/식세기
USE_DHW_V2 = True     # 수정3: 상수도 수온 연동, 탱크 히스테리시스+대기손실
USE_V4 = True         # 수정4: 빈집 급탕 보온 중지, 세탁·식세기 인원 비례, AWHP 압축기 공유(급탕 우선)
USE_V5 = True         # 수정5: 내부 발열 재구성(사람 상태별+가전), 냉방 잠열(현열비)
USE_V7 = True         # 수정7: 거주 인원 4인(성인 4)·조리 460kWh·세탁 1.1·4인 샤워 시차 30분
APPLIANCE_GAIN_FRAC = {
    "cooking": 0.5,
    "dishwasher": 0.3,
    "laundry": 0.3,
    "plug": 1.0,
    "lighting": 1.0,
    "fridge": 1.0,
    "vent_standby": 1.0,
}

REGIONS = {
    "kr_central": {"label": "한국 중부 · 춘천", "country_dir": "korea",
                   "weather": "korea/source/tmy_chuncheon_471010_15min.csv",
                   "lat": 37.9025, "lon": 127.7358, "tz": "Asia/Seoul",
                   "cooling_shr": 0.75,
                   "weather_src": "Climate.OneBuilding 춘천 471010 TMYx 2009-2023"},
    "us_la": {"label": "미국 캘리포니아 · LA", "country_dir": "korea",
              "weather": "california/source/tmy_la_722950_15min.csv", "lat": 33.938, "lon": -118.389, "tz": "Etc/GMT+8",
              "weather_src": "Climate.OneBuilding Los Angeles Intl AP 722950 TMYx 2009-2023",
              "kosis_dir": "california/source/tus_kosis", "holidays": ("US", "CA"), "cooling_months": [6, 7, 8, 9, 10],
              "cooling_shr": 0.90,
              "tus_src": "BLS ATUS 캘리포니아 15세 이상(2015-2019, 2022-2025)"},
    "au_mel": {"label": "호주 · 멜버른", "country_dir": "korea",
               "weather": "australia/source/tmy_melbourne_948660_15min.csv", "lat": -37.6656, "lon": 144.8322, "tz": "Etc/GMT-10",
               "weather_src": "Climate.OneBuilding Melbourne Intl AP 948660 TMYx 2009-2023",
               "kosis_dir": "australia/source/tus_kosis", "holidays": ("AU", "VIC"), "cooling_months": [12, 1, 2, 3],
               "cooling_shr": 0.90,
               "tus_src": "ATUS 캘리포니아 시간대 모양 + ABS TUS 2024 하루 총량·근무 시간대"},
    "kr_south": {"label": "한국 남부 · 광주", "country_dir": "korea",
                 "weather": "korea/source/tmy_gwangju_471560_15min.csv",
                 "lat": 35.1731, "lon": 126.8917, "tz": "Asia/Seoul",
                 "cooling_shr": 0.75,
                 "weather_src": "Climate.OneBuilding 광주 471560 TMYx 2009-2023"},
}
HOUSES = ["MONO Core 54", "MONO Core 72", "DUO Max 45"]
HOUSE_KEY = {"MONO Core 54": "C54", "MONO Core 72": "C72", "DUO Max 45": "D45"}
OCCS = [1, 2, 3, 4]
RATES = [1.0, 0.7, 0.5, 0.3, 0.1]
DT = 0.25

# 채널 정의(시간별 kWh, 가스는 kg). 순서 = 바이너리 순서
CHANNELS = [
    ("cook", "조리"), ("laundry", "세탁·식세기"), ("plug", "가전·플러그"), ("light", "조명"),
    ("fridge", "냉장고·환기·대기"),
    ("cool_base", "냉방(기준안 에어컨)"),
    ("gas_heat_kg", "난방 프로판(kg)"), ("gas_dhw_kg", "급탕 프로판(kg)"),
    ("heat_th_base", "난방 열(kWh_th, 기준안)"), ("dhw_th", "급탕 열(kWh_th)"),
    ("aw_heat", "AWHP 난방 전력"), ("aw_backup", "AWHP 보조히터 전력"), ("aw_dhw", "AWHP 급탕 전력"),
    ("aw_cool", "냉방(AWHP 케이스)"), ("aw_standby", "AWHP 대기전력"),
    ("t_in_base", "실내온도 기준안(°C)"), ("t_in_aw", "실내온도 AWHP(°C)"), ("t_set", "설정온도(°C)"),
]


def hourly_sum(x):
    return np.asarray(x, dtype=float).reshape(8760, 4).sum(axis=1) * DT

def hourly_mean(x):
    return np.asarray(x, dtype=float).reshape(8760, 4).mean(axis=1)

def _v(x, d):
    return float(x.get("value", d)) if isinstance(x, dict) else float(x if x is not None else d)


def run_combo(args, out_root=None):
    region, h_name, occ, rate = args
    reg = REGIONS[region]
    cfg = load_country_config(ROOT / reg["country_dir"]).values
    weather_df = load_weather_data(ROOT / reg["weather"])
    kosis_dir = ROOT / reg.get("kosis_dir", reg["country_dir"] + "/source/kosis")
    cparams = None
    if "kosis_dir" in reg:
        import holidays as _hol
        cparams = json.loads((kosis_dir / "country_params.json").read_text(encoding="utf-8"))
        hc, sub = reg["holidays"]; cparams["holidays"] = getattr(_hol, hc)(subdiv=sub, years=2026)
    h_cfg = cfg["houses"][h_name]
    equip = cfg["equipment"]; tariff = cfg["tariff"]
    t0 = time.perf_counter()
    # 남반구는 적도(북쪽)를 향하도록 창 방향 비율을 뒤집는다
    shares = {0: 0.5, 90: 0.2, 270: 0.2, 180: 0.1} if reg["lat"] < 0 else None
    pas = passive_climate.make_passive(weather_df, reg["lat"], reg["lon"], reg["tz"], **({"orient_shares": shares} if shares else {})) if USE_PASSIVE else None
    if pas is not None and "cooling_months" in reg:
        mon = pd.date_range("2026-01-01", periods=365, freq="D").month
        pas["cooling_doy"] = np.isin(mon, reg["cooling_months"])

    # ---- Step1 (pipeline.run_step1_load 와 동일) ----
    model = OccupancyTUSModel(kosis_dir=kosis_dir, load_config=cfg["load"], house_config=h_cfg,
                              weather_df=weather_df, occupants=occ, seed=42, country_params=cparams,
                              appliance_events=USE_EVENTS, appliance_events_v2=USE_EVENTS_V2,
                              appliance_events_v3=(USE_EVENTS_V2 and USE_V4))
    tus = model.simulate_year(occupancy_rate=rate)
    ap = tus["appliance_15min"]
    sleeping = (np.array(tus["persons_state_15min"]) == 2).sum(axis=0).astype(float)
    if USE_V5:
        q_people_w = 80.0 * tus["occupants_active_15min"] + 50.0 * sleeping
        q_app_w = sum(np.asarray(ap[k], dtype=float) * (1000.0 * frac) for k, frac in APPLIANCE_GAIN_FRAC.items())
        q_int_w = q_people_w + q_app_w
    else:
        q_int_w = tus["occupants_active_15min"] * 80.0
    t_in_base, q_heat_kw, q_cool_kw, t_set = simulate_thermal_5r1c(
        house_config=h_cfg, temp_air=weather_df["temp_air"].values, ghi=weather_df["ghi"].values,
        occupant_presence=tus["is_occupied_15min"].astype(float), internal_heat_gain_w=q_int_w,
        is_occupied_day=tus["is_occupied_day_365"], heat_setpoint_schedule=tus["heat_setpoint_15min"],
        occupants_active=tus["occupants_active_15min"], occupants_sleeping=sleeping, passive=pas,
        builtin_occupant_gain=(not USE_V5))

    # ---- Step2 (pipeline.run_step2_thermal 와 동일) ----
    cop_cool = _v(equip["awhp_system"].get("cop_cool_nominal", 4.4), 4.4)
    boiler_eff = _v(equip.get("gas_boiler", {}).get("thermal_efficiency", equip.get("gas_boiler", {}).get("efficiency", 0.9)), 0.9)
    kwh_per_kg = _v(tariff.get("lpg_net_heating_value_mj_per_kg", 46.3), 46.3) / 3.6
    gap_min = DHW_SHOWER_GAP_MIN if (USE_V7 and occ >= 4) else 0
    dhw_gen = generate_event_based_dhw(occupants=occ, is_occupied_15min=tus["is_occupied_15min"],
                                       occupants_active_15min=tus["occupants_active_15min"],
                                       is_occupied_day_365=tus["is_occupied_day_365"], seed=42,
                                       use_dhw_v2=USE_DHW_V2,
                                       persons_state_15min=np.asarray(tus["persons_state_15min"]),
                                       shower_gap_min=gap_min,
                                       return_stats=USE_V7)
    if USE_V7:
        dhw_l, dhw_gap_stats = dhw_gen
    else:
        dhw_l, dhw_gap_stats = dhw_gen, {}
    dhw_details = {}
    if USE_DHW_V2:
        t_mains_daily = mains_water_temp_daily(weather_df["temp_air"].values, reg["lat"])
        t_mains_15m = np.repeat(t_mains_daily, 96)
        q_dhw_kw = dhw_l * 4.186 * (55.0 - t_mains_15m) / 3600.0 / DT
        tank = _v(equip["awhp_system"].get("dhw_tank_volume_liters", 200.0), 200.0)
        occ_15m = np.repeat(tus["is_occupied_day_365"], 96) if USE_V4 else None
        dhw_res = simulate_dhw_tank_reheat(dhw_draw_liters=dhw_l, temp_air=weather_df["temp_air"].values,
                                          awhp_cfg=equip["awhp_system"], tank_volume_liters=tank,
                                          supply_water_temp=55.0, mains_water_temp=t_mains_15m,
                                          dt_hours=DT, use_tank_v2=True, occupied_15min=occ_15m,
                                          return_details=USE_V7)
        if USE_V7:
            p_dhw_aw, q_dhw_th_kw, _, dhw_details = dhw_res
        else:
            p_dhw_aw, q_dhw_th_kw, _ = dhw_res
    else:
        q_dhw_kw = dhw_l * 4.186 * 40.0 / 3600.0 / DT
        tank = _v(equip["awhp_system"].get("dhw_tank_volume_liters", 200.0), 200.0)
        p_dhw_aw, q_dhw_th_kw, _ = simulate_dhw_tank_reheat(dhw_draw_liters=dhw_l, temp_air=weather_df["temp_air"].values,
                                                            awhp_cfg=equip["awhp_system"], tank_volume_liters=tank,
                                                            supply_water_temp=55.0, dt_hours=DT)
    if USE_V4:
        cop_dhw = calculate_hm091hf_cop(weather_df["temp_air"].values, 55.0, equip["awhp_system"])
        max_cap_dhw = calculate_hm091hf_max_capacity(weather_df["temp_air"].values, 55.0, cop_dhw, equip["awhp_system"])
        dhw_share = np.clip(q_dhw_th_kw / np.maximum(max_cap_dhw, 1e-9), 0.0, 1.0)
    else:
        dhw_share = None
    p_cool_base = np.where(q_cool_kw > 0, q_cool_kw / cop_cool, 0.0)
    aw = simulate_awhp_space_heating_with_capacity_bound(
        house_config=h_cfg, temp_air=weather_df["temp_air"].values, ghi=weather_df["ghi"].values,
        occupant_presence=tus["is_occupied_15min"].astype(float), internal_heat_gain_w=q_int_w,
        is_occupied_day=tus["is_occupied_day_365"], heat_setpoint_schedule=tus["heat_setpoint_15min"],
        occupants_active=tus["occupants_active_15min"], occupants_sleeping=sleeping,
        awhp_cfg=equip["awhp_system"], dt_sec=900.0, passive=pas, dhw_time_share=dhw_share,
        builtin_occupant_gain=(not USE_V5))
    standby_kw = _v(equip["awhp_system"].get("standby_power_w", 10.0), 10.0) / 1000.0

    shr = float(reg.get("cooling_shr", 1.0)) if USE_V5 else 1.0
    p_cool_base_ch = (p_cool_base / shr) if USE_V5 else p_cool_base
    p_cool_aw_ch = (aw["p_cooling_kw"] / shr) if USE_V5 else aw["p_cooling_kw"]
    ch = {
        "cook": hourly_sum(ap["cooking"]),
        "laundry": hourly_sum(np.asarray(ap["dishwasher"]) + np.asarray(ap["laundry"])),
        "plug": hourly_sum(ap["plug"]),
        "light": hourly_sum(ap["lighting"]),
        "fridge": hourly_sum(np.asarray(ap["fridge"]) + np.asarray(ap["vent_standby"])),
        "cool_base": hourly_sum(p_cool_base_ch),
        "gas_heat_kg": hourly_sum(q_heat_kw) / (boiler_eff * kwh_per_kg),
        "gas_dhw_kg": hourly_sum(q_dhw_kw) / (boiler_eff * kwh_per_kg),
        "heat_th_base": hourly_sum(q_heat_kw),
        "dhw_th": hourly_sum(q_dhw_kw),
        "aw_heat": hourly_sum(aw["p_comp_kw"]) if "p_comp_kw" in aw else hourly_sum(aw["p_heating_total_kw"]),
        "aw_backup": hourly_sum(aw["p_backup_kw"]) if "p_backup_kw" in aw else np.zeros(8760),
        "aw_dhw": hourly_sum(p_dhw_aw),
        "aw_cool": hourly_sum(p_cool_aw_ch),
        "aw_standby": np.full(8760, standby_kw),
        "t_in_base": hourly_mean(t_in_base),
        "t_in_aw": hourly_mean(aw["t_indoor"]),
        "t_set": hourly_mean(aw["t_set"]),
    }
    # 정합성: 앱 채널 합 = 기존 base_elec 합, AWHP 난방 comp+backup = p_heating_total
    base_sum = float(np.sum(tus["total_elec_base_load_kw_15min"]) * DT)
    app_sum = sum(float(ch[k].sum()) for k in ["cook", "laundry", "plug", "light", "fridge"])
    heat_tot = float(np.sum(aw["p_heating_total_kw"]) * DT)
    states = np.array(tus["persons_state_15min"]).reshape(occ, 8760, 4)
    # 시간 대표 상태: 4칸 중 최빈(동률이면 앞쪽)
    pst = np.zeros((occ, 8760), dtype=np.uint8)
    for s in (0, 1, 2):
        cnt = (states == s).sum(axis=2)
        if s == 0:
            best = cnt.copy(); pst[:] = 0
        else:
            m = cnt > best; pst[m] = s; best = np.where(m, cnt, best)

    # 양자화 Uint16 (채널별 scale)
    mats, scales = [], []
    for k, _ in CHANNELS:
        a = ch[k].astype(float)
        if k.startswith("t_"):
            off = -40.0; sc = 100.0 / 1.0  # 0.01°C, offset -40
            q = np.clip(np.round((a - off) * sc), 0, 65535)
            scales.append([sc, off])
        else:
            mx = float(a.max()) if a.max() > 0 else 1.0
            sc = 65535.0 / mx
            q = np.clip(np.round(a * sc), 0, 65535)
            scales.append([sc, 0.0])
        mats.append(q.astype("<u2"))
    blob = np.concatenate(mats).tobytes() + pst.tobytes() + np.asarray(tus["is_occupied_day_365"], dtype=np.uint8).tobytes()

    key = f"{HOUSE_KEY[h_name]}_{occ}_{int(round(rate*100))}"
    summ = {k: round(float(ch[k].sum()), 3) for k, _ in CHANNELS if not k.startswith("t_")}
    chk = {"app_sum": round(app_sum, 3), "base_elec_sum": round(base_sum, 3),
           "aw_heat_total": round(heat_tot, 3),
           "aw_heat_split": round(float(ch["aw_heat"].sum() + ch["aw_backup"].sum()), 3),
           "unmet_hours": round(float(aw.get("unmet_hours", 0.0)), 1)}
    if USE_V4:
        p_comp_15m = aw["p_comp_kw"] if "p_comp_kw" in aw else aw["p_heating_total_kw"]
        chk["comp_peak_kw"] = round(float(np.max(p_comp_15m + p_dhw_aw)), 6)
    if USE_V5:
        chk["q_int_people_kwh"] = float(np.sum(q_people_w) * (DT / 1000.0))
        chk["q_int_appliance_kwh"] = float(np.sum(q_app_w) * (DT / 1000.0))
    if USE_V7:
        chk["dhw_short_slots"] = int(dhw_details.get("dhw_short_slots", 0))
        if occ >= 4:
            chk["dhw_gap_shifted"] = int(dhw_gap_stats.get("dhw_gap_shifted", 0))
            chk["dhw_gap_unresolved"] = int(dhw_gap_stats.get("dhw_gap_unresolved", 0))
    rec = {"key": key, "house": h_name, "occ": occ, "rate": rate,
           "scales": scales, "occupied_days": int(np.sum(tus["is_occupied_day_365"])),
           "summary": summ,
           "check": chk,
           "sec": round(time.perf_counter() - t0, 1)}
    base_out = Path(out_root) if out_root is not None else (ROOT / "simulator" / "data")
    out = base_out / region
    out.mkdir(parents=True, exist_ok=True)
    b64 = base64.b64encode(blob).decode()
    (out / f"c_{key}.js").write_text(
        "SCDATA.add(" + json.dumps(rec, ensure_ascii=False) + ',"' + b64 + '");\n', encoding="utf-8")
    return rec


def write_meta(region):
    reg = REGIONS[region]
    cfg = load_country_config(ROOT / reg["country_dir"]).values
    w = load_weather_data(ROOT / reg["weather"])
    pv1 = simulate_pv_generation_1kwp(w, reg["lat"], reg["lon"], tilt=25.0, azimuth=(0.0 if reg["lat"] < 0 else 180.0),
                                      timezone=reg["tz"], pv_equipment_config=cfg["equipment"]["pv_system"])
    meta = {"region": region, "label": reg["label"], "weather_src": reg["weather_src"],
            "channels": CHANNELS,
            "pv1kw_kwh": [round(x, 4) for x in hourly_sum(pv1)],
            "temp_out": [round(x, 2) for x in hourly_mean(w["temp_air"].values)],
            "ghi_wh": [round(x, 1) for x in hourly_mean(w["ghi"].values)],
            "pv1kw_annual": round(float(hourly_sum(pv1).sum()), 1),
            "year_start": "2026-01-01", "tus_src": reg.get("tus_src", "KOSIS 2024 생활시간조사"), "cooling_months": reg.get("cooling_months", [6, 7, 8, 9]),
            "thermal": ("v2 수동형 제어: " + json.dumps({k: v for k, v in passive_climate.DEFAULT.items()}, ensure_ascii=False)) if USE_PASSIVE else "v10",
            "appliance_model": "events-v3" if (USE_EVENTS_V2 and USE_V4) else ("events-v2" if USE_EVENTS_V2 else ("events-v1" if USE_EVENTS else "expected-curve(v10)")),
            "dhw_model": "tank-v3" if (USE_DHW_V2 and USE_V4) else ("tank-v2" if USE_DHW_V2 else "tank-v1"),
            "hvac_model": "shared-compressor-v1" if USE_V4 else "independent",
            "occupancy_max": 4 if USE_V7 else 3,
            "dhw_stagger": "household-gap-v1" if USE_V7 else "none",
            "cooking_annual_kwh_by_occ": ({int(k): int(v) for k, v in COOKING_ANNUAL_KWH_BY_OCC.items() if (USE_V7 or k <= 3)} if USE_EVENTS_V2 else ({1: 420, 2: 420, 3: 420, 4: 420} if USE_V7 else {1: 420, 2: 420, 3: 420})),
            "laundry_scale_by_occ": ({int(k): v for k, v in LAUNDRY_DISH_SCALE_BY_OCC.items() if (USE_V7 or k <= 3)} if USE_V4 else ({1: 1.0, 2: 1.0, 3: 1.0, 4: 1.0} if USE_V7 else {1: 1.0, 2: 1.0, 3: 1.0})),
            "gain_model": "state-appliance-v1" if USE_V5 else "legacy",
            "cooling_latent": "shr-v1" if USE_V5 else "sensible-only",
            "appliance_gain_frac": dict(APPLIANCE_GAIN_FRAC) if USE_V5 else {},
            "cooling_shr": reg["cooling_shr"] if USE_V5 else 1.0}
    out = ROOT / "simulator" / "data" / region
    out.mkdir(parents=True, exist_ok=True)
    (out / "meta.js").write_text("SCDATA.meta(" + json.dumps(meta, ensure_ascii=False) + ");\n", encoding="utf-8")
    return meta["pv1kw_annual"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--region", default="kr_central")
    ap.add_argument("--jobs", type=int, default=2)
    ap.add_argument("--only", default=None)
    ap.add_argument("--max", type=int, default=999, help="이번 실행에서 계산할 최대 조합 수")
    ap.add_argument("--force", action="store_true", help="이미 계산된 조합도 다시 계산")
    ap.add_argument("--index-only", action="store_true")
    a = ap.parse_args()
    out = ROOT / "simulator" / "data" / a.region
    if a.index_only:
        build_index(a.region); return
    print("PV 1kW 연간 kWh:", write_meta(a.region), flush=True)
    occs = OCCS if USE_V7 else [1, 2, 3]
    combos = [(a.region, h, o, r) for h in HOUSES for o in occs for r in RATES]
    if a.only:
        h, o, r = a.only.split("|"); combos = [(a.region, h, int(o), float(r))]
    elif a.force:
        combos = combos[:a.max]
    else:
        combos = [c for c in combos if not (out / f"c_{HOUSE_KEY[c[1]]}_{c[2]}_{int(round(c[3]*100))}.js").exists()][:a.max]
    recs = []
    with ProcessPoolExecutor(max_workers=a.jobs) as ex:
        for rec in ex.map(run_combo, combos):
            print(rec["key"], rec["sec"], "s", rec["check"], flush=True); recs.append(rec)
    total_combos = len(HOUSES) * len(occs) * len(RATES)
    print("DONE", len(recs), "남은 조합:", total_combos - len(list(out.glob("c_*.js"))))
    build_index(a.region)


def build_index(region):
    out = ROOT / "simulator" / "data" / region
    recs = []
    for f in sorted(out.glob("c_*.js")):
        t = f.read_text(encoding="utf-8"); j = t[len("SCDATA.add("):t.index(',"')]
        r = json.loads(j); recs.append({k: r[k] for k in ("key", "house", "occ", "rate", "occupied_days", "summary", "check")})
    (out / "index.json").write_text(json.dumps({"region": region, "combos": recs}, ensure_ascii=False, indent=1), encoding="utf-8")

if __name__ == "__main__":
    main()
