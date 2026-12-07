"""시뮬레이터 계산의 독립 Python 기준 구현 (JS engine.js 교차검증용).
같은 사양 문서(가정·출처 탭)를 근거로 별도로 작성. 데이터팩 디코딩도 별도 구현."""
import json, base64, math, sys, datetime as dt
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import builtins, typing; builtins.Tuple = typing.Tuple
from engine.tariffs.korea import KoreaTariffCalculator
from engine.schema import load_country_config

ROOT = Path(__file__).resolve().parents[1]
dates = [dt.datetime(2026,1,1)+dt.timedelta(hours=h) for h in range(8760)]
MONTH = np.array([d.month for d in dates]); HOD = np.array([d.hour for d in dates]); DOW = np.array([(d.weekday()+1)%7 for d in dates])

def load(region, key):
    t = (ROOT/'data'/region/'meta.js').read_text(encoding='utf-8'); meta = json.loads(t[len('SCDATA.meta('):-3])
    t = (ROOT/'data'/region/f'c_{key}.js').read_text(encoding='utf-8'); i = t.index(',"')
    rec = json.loads(t[len('SCDATA.add('):i]); raw = base64.b64decode(t[i+2:t.rindex('"')])
    n = len(meta['channels']); u = np.frombuffer(raw[:n*8760*2], dtype='<u2').reshape(n, 8760).astype(float)
    ch = {k: u[j]/rec['scales'][j][0] + rec['scales'][j][1] for j,(k,_) in enumerate(meta['channels'])}
    return meta, rec, ch

def season(m): return np.where((m>=6)&(m<=8),1,np.where((m==12)|(m<=2),2,0))

def kr_bill(K, kwh, m): return K._calculate_single_month(kwh, m)['total_bill']

def netm(i, e, st, key):
    c = e + st.get(key, 0)
    if i >= c: st[key] = 0; return i - c
    st[key] = c - i; return 0

def tou_arrays(tou):
    if tou.get('seasonMonths'): sidx = np.array([tou['seasonMonths'][m-1] for m in MONTH])
    else: sidx = season(MONTH)
    wk = (DOW == 0) | (DOW == 6)
    per = np.array([(tou['hoursWe'][sidx[h]][HOD[h]] if (wk[h] and tou.get('hoursWe')) else (0 if (tou.get('weekendOffpeak') and wk[h]) else tou['hours'][sidx[h]][HOD[h]])) for h in range(8760)])
    price = np.array([tou['rates'][sidx[h]][per[h]] for h in range(8760)])
    return sidx, per, price

MD = [31,28,31,30,31,30,31,31,30,31,30,31]
SMP_MONTHLY_KR = [103.54, 108.52, 110.03, 118.94, 121.36, 114.11, 133.79, 148.39, 119.02, 110.05, 118.78, 118.78]
SMP_ANNUAL_AVG_KR = 118.78
def bill(imp, exp, P, T, K, st):
    tot = 0.0; inc = 0.0; fx = P.get('fx', 1.0); net = P['exportMode'] == 'net'; price = None
    mi = np.bincount(MONTH-1, imp, 12); me = np.bincount(MONTH-1, exp, 12)
    if T['type'] == 'kr_prog':
        for m in range(12):
            b = netm(mi[m], me[m], st, 'c') if net else mi[m]
            tot += kr_bill(K, b, m+1)
    elif T['type'] == 'tiered':
        t = T['tiered']
        for m in range(12):
            k = netm(mi[m], me[m], st, 'c') if net else mi[m]
            r = t['rates'][t['seasonMonths'][m]]; lims = t['limits'] + [1e18]
            e = 0; prev = 0; tier = 0
            for i in range(len(r)):
                q = max(0, min(k - prev, lims[i] - prev)) if k > prev else 0
                e += q * r[i]
                if q > 0: tier = i
                prev = lims[i]
            add = t['addQ'][m // 3] if t.get('addQ') else t['addPerKwh']
            tot += (max(e + t['pac'][tier], t['minCharge']) + k * add) * fx
    elif T['type'] == 'flat':
        f = T['flat']
        for m in range(12):
            k = netm(mi[m], me[m], st, 'c') if net else mi[m]
            tot += (f['dailyFee'] * MD[m] + k * f['rate']) * fx
    else:
        tou = T['tou']; sidx, per, price = tou_arrays(tou); nP = max(len(r) for r in tou['rates'])
        # 월·기간별 수전량, 하루 한도 초과분은 다른 기간으로 이동
        PI = np.zeros((12, nP)); PE = np.zeros((12, nP))
        for m in range(12):
            for k in range(nP):
                sel = (MONTH == m+1) & (per == k); PI[m, k] = imp[sel].sum(); PE[m, k] = exp[sel].sum()
        if tou.get('cap'):
            cp = tou['cap']; daily = np.where(per == cp['period'], imp, 0).reshape(365, 24).sum(1)
            dmon = MONTH.reshape(365, 24)[:, 0]
            for d in range(365):
                o = daily[d] - cp['kwh']
                if o > 0: PI[dmon[d]-1, cp['period']] -= o; PI[dmon[d]-1, cp['overPeriod']] += o
        for m in range(12):
            en = 0; kw = 0
            sm = tou['seasonMonths'][m] if tou.get('seasonMonths') else season(np.array([m+1]))[0]
            for k in range(nP):
                b = netm(PI[m, k], PE[m, k], st, f'p{k}') if net else PI[m, k]
                en += b * tou['rates'][sm][k]; kw += b
            add = tou['addQ'][m // 3] if tou.get('addQ') else tou.get('addPerKwh', 0)
            sub = tou.get('baseFee', 0) + tou.get('dailyFee', 0) * MD[m] + en + kw * add
            tot += math.floor((sub + round(sub*0.1) + math.floor(sub*0.027/10)*10)/10)*10 if tou.get('krTax') else sub * fx
    if P['exportMode'] == 'fit': inc = exp.sum() * P['fitPrice'] * fx
    elif P['exportMode'] == 'sunlight':
        smp = P.get('smpMonthly') or SMP_MONTHLY_KR; ratio = P.get('sunlightRatio', 1.0)
        inc = float(sum(me[m] * smp[m] * ratio * fx for m in range(12)))
    elif P['exportMode'] == 'tou': inc = (exp * price).sum() * P['touExportRatio'] * fx
    elif net and P.get('netAnnualSettle') == 'cash':
        if T['type'] == 'tou':
            rem = sum(st.pop(f'p{k}', 0.0) for k in range(nP))
        else:
            rem = st.pop('c', 0.0)
        if rem > 0:
            cash_price = P.get('netCashPrice', SMP_ANNUAL_AVG_KR)
            inc += rem * cash_price * fx
    return tot, inc

ESS_FC_SEED, ESS_DP_LEVELS, ESS_DP_HORIZON = 42, 40, 48

def mulberry32(seed):
    a = seed & 0xFFFFFFFF
    def rng():
        nonlocal a
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((a ^ (a >> 15)) * (1 | a)) & 0xFFFFFFFF
        t = ((t + (((t ^ (t >> 7)) * (61 | t)) & 0xFFFFFFFF)) ^ t) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0
    return rng

def pv_noise_factors(sigma_pct, seed=ESS_FC_SEED):
    rng = mulberry32(seed); sig = sigma_pct / 100.0; f = np.empty(365)
    for d in range(365):
        u1 = rng(); u2 = rng()
        z = math.sqrt(-2.0 * math.log(max(u1, 1e-12))) * math.cos(2.0 * math.pi * u2)
        f[d] = max(0.0, min(2.0, 1.0 + sig * z))
    return f

def rolling_7d_load(load):
    idx = (np.arange(365)[:, None] - np.arange(1, 8)[None, :]) % 365
    return load.reshape(365, 24)[idx].mean(axis=1).reshape(8760)

def export_val_arr(P, price):
    em = P['exportMode']
    if em == 'net': return price.copy()
    if em == 'fit': return np.full(8760, P['fitPrice'], dtype=np.float64)
    if em == 'sunlight':
        smp = P.get('smpMonthly') or SMP_MONTHLY_KR; ratio = P.get('sunlightRatio', 1.0)
        return np.array([smp[m - 1] * ratio for m in MONTH], dtype=np.float64)
    if em == 'tou': return price * P['touExportRatio']
    return np.zeros(8760, dtype=np.float64)

def r9(x): return math.floor(x * 1e9 + 0.5) / 1e9

def interp_scalar(V, s, cap, L, ds):
    if s <= 0.0: return float(V[0])
    if s >= cap: return float(V[L])
    u = s / ds
    lo = min(L - 1, int(math.floor(u)))
    return float(V[lo] + (u - lo) * (V[lo + 1] - V[lo]))

def interp_vec(V, s, cap, L, ds):
    u = s / ds
    lo = np.clip(np.floor(u).astype(np.int32), 0, L - 1)
    val = V[lo] + (u - lo) * (V[lo + 1] - V[lo])
    return np.where(s <= 0.0, V[0], np.where(s >= cap, V[L], val))

def plan_day(d, fc_load, fc_pv, price, exp_val, gc, pre):
    cap, pm, ec, ed, L, M, ds, s_grid, c_mat, u_mat, net_ess, base_feas = pre
    Vnext = np.zeros(M, dtype=np.float64)
    Vout = [None] * 25
    for k in range(ESS_DP_HORIZON - 1, -1, -1):
        h = (d * 24 + k) % 8760
        lf = fc_load[h]; pf = fc_pv[h]; prh = price[h]; evh = exp_val[h]
        base_ng = lf - pf
        sur = -base_ng if base_ng < 0.0 else 0.0
        def_ = base_ng if base_ng > 0.0 else 0.0
        c_max = pm if gc else (sur if sur < pm else pm)
        u_max = def_ if def_ < pm else pm
        sc1 = (base_ng * prh if base_ng > 0.0 else 0.0) - ((-base_ng) * evh if base_ng < 0.0 else 0.0)
        Vcurr = np.floor((math.floor(sc1 * 1e9 + 0.5) / 1e9 + Vnext) * 1e9 + 0.5) / 1e9
        if sur > 0.0:
            c2 = np.minimum(sur, np.minimum(pm, (cap - s_grid) / ec))
            ng2 = base_ng + c2
            sc2 = np.where(ng2 > 0.0, ng2 * prh, 0.0) - np.where(ng2 < 0.0, (-ng2) * evh, 0.0)
            q2 = np.floor((np.floor(sc2 * 1e9 + 0.5) / 1e9 + interp_vec(Vnext, np.minimum(cap, s_grid + c2 * ec), cap, L, ds)) * 1e9 + 0.5) / 1e9
            Vcurr = np.minimum(Vcurr, q2)
        if def_ > 0.0:
            u3 = np.minimum(def_, np.minimum(pm, s_grid * ed))
            ng3 = base_ng - u3
            sc3 = np.where(ng3 > 0.0, ng3 * prh, 0.0) - np.where(ng3 < 0.0, (-ng3) * evh, 0.0)
            q3 = np.floor((np.floor(sc3 * 1e9 + 0.5) / 1e9 + interp_vec(Vnext, np.maximum(0.0, s_grid - u3 / ed), cap, L, ds)) * 1e9 + 0.5) / 1e9
            Vcurr = np.minimum(Vcurr, q3)
        feas = base_feas & (u_mat <= u_max + 1e-9)
        if not gc: feas = feas & (c_mat <= c_max + 1e-9)
        ng4 = base_ng + net_ess
        sc4 = np.where(ng4 > 0.0, ng4 * prh, 0.0) - np.where(ng4 < 0.0, (-ng4) * evh, 0.0)
        q4_mat = np.floor((np.floor(sc4 * 1e9 + 0.5) / 1e9 + Vnext[None, :]) * 1e9 + 0.5) / 1e9
        q4_mat[~feas] = np.inf
        Vcurr = np.minimum(Vcurr, np.min(q4_mat, axis=1))
        if gc:
            c5 = np.minimum(pm, (cap - s_grid) / ec)
            ng5 = base_ng + c5
            sc5 = np.where(ng5 > 0.0, ng5 * prh, 0.0) - np.where(ng5 < 0.0, (-ng5) * evh, 0.0)
            q5 = np.floor((np.floor(sc5 * 1e9 + 0.5) / 1e9 + interp_vec(Vnext, np.minimum(cap, s_grid + c5 * ec), cap, L, ds)) * 1e9 + 0.5) / 1e9
            Vcurr = np.minimum(Vcurr, q5)
        if 1 <= k <= 24: Vout[k] = Vcurr.copy()
        Vnext = Vcurr
    return Vout

# HEMS 부하 이동(TOU): 같은 날 안에서 세탁·식세기(7~22시, 시간당 2.0kWh 이하)와 AWHP 급탕(하루 상한, 압축기 3.91kW 이하)을
# 계통 수전분이 있는 가장 비싼 시간에서 가장 싼 시간(PV 잉여가 있으면 매전 가치)으로 옮긴다.
LCAP, COMP, LWIN = 2.0, 3.91, (7, 22)
def kr_prog_shift_price(eA, pv, T):
    kr = T['kr']; base_imp_m = np.bincount(MONTH - 1, np.maximum(0.0, eA - pv), 12)
    marg = np.zeros(12, dtype=np.float64)
    for m in range(1, 13):
        summer = m in (7, 8); winter = m in (12, 1, 2)
        t1 = 300 if summer else 200; t2 = 450 if summer else 400
        e = kr['energySummer'] if summer else kr['energyStd']; k = base_imp_m[m - 1]
        rate = kr['superRate'] if ((summer or winter) and k > kr['superKwh']) else (e[2] if k > t2 else (e[1] if k > t1 else e[0]))
        marg[m - 1] = (rate + kr['climate'] + kr['fuel']) * (1.0 + kr['vat'] + kr['fund'])
    return marg[MONTH - 1]

def hems_shift(eA, ch, awhp, pv, price, P):
    base = eA.copy(); lau = ch['laundry'].copy(); dhw = ch['aw_dhw'].copy() if awhp else None; comp = ch['aw_heat'] if awhp else None
    em = P['exportMode']
    smp = P.get('smpMonthly') or SMP_MONTHLY_KR; ratio = P.get('sunlightRatio', 1.0)
    def ev(h): return price[h] if em == 'net' else P['fitPrice'] if em == 'fit' else smp[MONTH[h]-1]*ratio if em == 'sunlight' else price[h]*P['touExportRatio'] if em == 'tou' else 0.0
    tot = [np.zeros(12), np.zeros(12)]
    for d in range(365):
        o = d*24
        for kind, s in ((0, lau), (1, dhw)):
            if s is None: continue
            budget = math.inf if kind == 0 else max(0.0, P['hems'].get('dhwCap', 0))
            if budget <= 1e-9: continue
            done = [False]*24
            for _ in range(500):
                src = -1; ms = 0.0
                for k in range(24):
                    if done[k]: continue
                    h = o+k; m = min(s[h], max(0.0, base[h]-pv[h]))
                    if m > 1e-9 and (src < 0 or price[h] > price[o+src]+1e-12): src, ms = k, m
                if src < 0: break
                ps = price[o+src]; dst = -1; cd = 0.0; room = 0.0
                for k in range(24):
                    if k == src or (kind == 0 and not (LWIN[0] <= k <= LWIN[1])): continue
                    h = o+k; cap = LCAP-s[h] if kind == 0 else COMP-comp[h]-s[h]
                    if cap <= 1e-9: continue
                    sur = pv[h]-base[h]; cc = ev(h) if sur > 1e-9 else price[h]; r = min(sur, cap) if sur > 1e-9 else cap
                    if cc < ps-1e-9 and (dst < 0 or cc < cd-1e-12): dst, cd, room = k, cc, r
                if dst < 0: done[src] = True; continue
                q = min(ms, room, budget); s[o+src] -= q; s[o+dst] += q; base[o+src] -= q; base[o+dst] += q; budget -= q; tot[kind][MONTH[o]-1] += q
                if budget <= 1e-9: break
    return base, tot

def run(region, c, D):
    meta, rec, ch = load(region, c['key'])
    P = {**D, **c}; T = D['tariffs'][c['tariff']]; C = D['cost']
    if T['type'] == 'tou': tou = T['tou']
    K = KoreaTariffCalculator(load_country_config(ROOT.parent/'korea').values['tariff'])
    app = sum(ch[k] for k in ['cook','laundry','plug','light','fridge'])
    eB = app+ch['cool_base']; gB = ch['gas_heat_kg']+ch['gas_dhw_kg']
    eA = app+ch['aw_heat']+ch['aw_backup']+ch['aw_dhw']+ch['aw_cool']+ch['aw_standby'] if c['awhp'] else eB.copy()
    gA = np.zeros(8760) if c['awhp'] else gB
    hm=P['hems']; red=np.array([hm['mid'],hm['summer'],hm['winter']])/100 if hm['on'] else np.zeros(3)
    sea=season(MONTH) if P.get('hemi','N')=='N' else np.where(season(MONTH)==1,2,np.where(season(MONTH)==2,1,0))
    pv1=np.array(meta['pv1kw_kwh']); kw=P['pvN']*P['pvModW']/1000; ek=P['essN']*P['essModKwh']
    price=None
    OFF=bool(P.get('offGrid'))
    shiftTot=[0.0,0.0]
    is_kr_prog_sunlight = (T['type'] == 'kr_prog' and P['exportMode'] == 'sunlight')
    shiftOn = hm['on'] and hm.get('shift') and not OFF and (T['type']=='tou' or is_kr_prog_sunlight)
    if shiftOn:
        shift_pr = tou_arrays(T['tou'])[2] if T['type']=='tou' else kr_prog_shift_price(eA, pv1*kw, T)
        eS,shiftM = hems_shift(eA, ch, c['awhp'], pv1*kw, shift_pr, P)
    load_=eA*(1-red[sea])
    if OFF: P['exportMode']='none'; P['essMode']='self'; P['gridCharge']=False
    if T['type']=='tou':
        tou=T['tou']
        _,_,price=tou_arrays(tou); dmin=np.repeat(price.reshape(365,24).min(1),24); dmax=np.repeat(price.reshape(365,24).max(1),24)
        exp_val = export_val_arr(P, price)
    else:
        exp_val = None
    fc_mode_def = P.get('essForecast', 'noisy')
    fc_sigma = P.get('essFcSigma', 20)
    if P['essMode'] == 'smart':
        if price is None: eff_mode_def = 'idle' if P['exportMode'] == 'net' else 'self'
        elif P['exportMode'] == 'net': eff_mode_def = 'self'
        else: eff_mode_def = 'smart'
    else:
        eff_mode_def = P['essMode']
    pv_mult_def = pv_noise_factors(fc_sigma, ESS_FC_SEED) if (price is not None and eff_mode_def == 'smart' and fc_mode_def == 'noisy') else None
    gross = kw*C['pvPerKw']+ek*C['essPerKwh']+(C['awhp'] if c['awhp'] else 0)+(C['hems'] if hm['on'] and C['hemsInclude'] else 0)+(C['misc'] if (kw>0 or ek>0 or c['awhp']) else 0)
    sub = (C['subPV'] if kw>0 else 0)+(C['subESS'] if ek>0 else 0)+(C['subAWHP'] if c['awhp'] else 0)+(C['subHEMS'] if hm['on'] and C['hemsInclude'] else 0)
    inv = max(C['invMin'], C['invPerKw']*max(kw, ek*P['essCrate'] if ek>0 else 0)) if (kw>0 or ek>0) else 0
    bB,_ = bill(eB, np.zeros(8760), P, T, K, {'c':0})
    disp_memo = {}
    def disp(pv, cap, soc, L=None, mode_ov=None, fc_ov=None):
        LL = load_ if L is None else L
        pm=cap*P['essCrate']; e=math.sqrt(P['essRte']); imp=np.zeros(8760); exp=np.zeros(8760); soc=min(soc,cap)
        mode = eff_mode_def if mode_ov is None else mode_ov
        if mode == 'idle':
            net = LL - pv
            return np.maximum(0.0, net), np.maximum(0.0, -net), soc
        if mode == 'smart' and price is not None and cap > 0:
            fc_mode = fc_mode_def if fc_ov is None else fc_ov
            L_dp = P.get('essDpLevels', ESS_DP_LEVELS); M_dp = L_dp + 1; ds = cap / L_dp
            gc = bool(P['gridCharge'])
            mkey = (cap, pm, e, soc, fc_mode, fc_sigma if fc_mode == 'noisy' else 0, gc, L_dp, id(LL), id(pv))
            if mkey in disp_memo:
                cl, cp, r_imp, r_exp, r_soc = disp_memo[mkey]
                if np.array_equal(cl, LL) and np.array_equal(cp, pv):
                    return r_imp.copy(), r_exp.copy(), r_soc
            fc_load = LL if fc_mode == 'perfect' else rolling_7d_load(LL)
            if fc_mode == 'perfect': fc_pv = pv
            elif fc_mode == 'persist': fc_pv = np.roll(pv.reshape(365, 24), 1, axis=0).reshape(8760)
            else:
                mult = pv_mult_def if pv_mult_def is not None else pv_noise_factors(fc_sigma, ESS_FC_SEED)
                fc_pv = (pv.reshape(365, 24) * mult[:, None]).reshape(8760)
            s_grid = np.arange(M_dp, dtype=np.float64) * ds; s_grid[L_dp] = cap
            delta = s_grid[None, :] - s_grid[:, None]
            c_mat = np.where(delta > 0.0, delta / e, 0.0)
            u_mat = np.where(delta < 0.0, -delta * e, 0.0)
            net_ess = c_mat - u_mat
            base_feas = (c_mat <= pm + 1e-9) & (u_mat <= pm + 1e-9) & (~np.eye(M_dp, dtype=bool))
            pre = (cap, pm, e, e, L_dp, M_dp, ds, s_grid, c_mat, u_mat, net_ess, base_feas)
            soc0_in = soc
            for d in range(365):
                V = plan_day(d, fc_load, fc_pv, price, exp_val, gc, pre)
                for k in range(24):
                    h = d * 24 + k; lf = LL[h]; pf = pv[h]; prh = price[h]; evh = exp_val[h]
                    base_ng = lf - pf
                    sur = -base_ng if base_ng < 0.0 else 0.0; def_ = base_ng if base_ng > 0.0 else 0.0
                    c_max = pm if gc else min(pm, sur); u_max = min(pm, def_)
                    Vk1 = V[k + 1]
                    sc1 = (base_ng * prh if base_ng > 0.0 else 0.0) - ((-base_ng) * evh if base_ng < 0.0 else 0.0)
                    best_q = r9(r9(sc1) + interp_scalar(Vk1, soc, cap, L_dp, ds))
                    best_c = 0.0; best_u = 0.0
                    if sur > 0.0:
                        c2 = min(sur, pm, (cap - soc) / e); ng2 = base_ng + c2
                        sc2 = (ng2 * prh if ng2 > 0.0 else 0.0) - ((-ng2) * evh if ng2 < 0.0 else 0.0)
                        q2 = r9(r9(sc2) + interp_scalar(Vk1, min(cap, soc + c2 * e), cap, L_dp, ds))
                        if q2 < best_q: best_q = q2; best_c = c2; best_u = 0.0
                    if def_ > 0.0:
                        u3 = min(def_, pm, soc * e); ng3 = base_ng - u3
                        sc3 = (ng3 * prh if ng3 > 0.0 else 0.0) - ((-ng3) * evh if ng3 < 0.0 else 0.0)
                        q3 = r9(r9(sc3) + interp_scalar(Vk1, max(0.0, soc - u3 / e), cap, L_dp, ds))
                        if q3 < best_q: best_q = q3; best_c = 0.0; best_u = u3
                    for j in range(M_dp):
                        sj = s_grid[j]
                        if abs(sj - soc) <= 1e-12: continue
                        if sj < soc:
                            u4 = (soc - sj) * e
                            if u4 <= u_max + 1e-9:
                                ng4 = base_ng - u4
                                sc4 = (ng4 * prh if ng4 > 0.0 else 0.0) - ((-ng4) * evh if ng4 < 0.0 else 0.0)
                                q4 = r9(r9(sc4) + float(Vk1[j]))
                                if q4 < best_q: best_q = q4; best_c = 0.0; best_u = u4
                        else:
                            c4 = (sj - soc) / e
                            if c4 <= c_max + 1e-9:
                                ng4 = base_ng + c4
                                sc4 = (ng4 * prh if ng4 > 0.0 else 0.0) - ((-ng4) * evh if ng4 < 0.0 else 0.0)
                                q4 = r9(r9(sc4) + float(Vk1[j]))
                                if q4 < best_q: best_q = q4; best_c = c4; best_u = 0.0
                    if gc:
                        c5 = min(pm, (cap - soc) / e); ng5 = base_ng + c5
                        sc5 = (ng5 * prh if ng5 > 0.0 else 0.0) - ((-ng5) * evh if ng5 < 0.0 else 0.0)
                        q5 = r9(r9(sc5) + interp_scalar(Vk1, min(cap, soc + c5 * e), cap, L_dp, ds))
                        if q5 < best_q: best_q = q5; best_c = c5; best_u = 0.0
                    soc = max(0.0, min(cap, soc + best_c * e - best_u / e))
                    ng = base_ng + best_c - best_u
                    imp[h] = ng if ng > 0.0 else 0.0; exp[h] = -ng if ng < 0.0 else 0.0
            disp_memo[(cap, pm, e, soc0_in, fc_mode, fc_sigma if fc_mode == 'noisy' else 0, gc, L_dp, id(LL), id(pv))] = (LL.copy(), pv.copy(), imp.copy(), exp.copy(), soc)
            return imp, exp, soc
        tm = price is not None and mode=='tou'
        for h in range(8760):
            n=LL[h]-pv[h]
            if n<=0:
                s_=-n
                if cap>0: q=min(s_,pm,(cap-soc)/e); soc+=q*e; s_-=q
                exp[h]=s_
            else:
                need=n
                if cap>0 and (not tm or price[h]>dmin[h]+1e-9): q=min(need,pm,soc*e); soc-=q/e; need-=q
                imp[h]=need
                if tm and P['gridCharge'] and cap>0 and price[h]<=dmin[h]+1e-9 and dmax[h]*P['essRte']>price[h]:
                    q=min(pm,(cap-soc)/e)
                    if q>0: soc+=q*e; imp[h]+=q
        return imp, exp, soc
    none = P['exportMode']=='none'
    if shiftOn:   # 달마다 1년 차 정상 상태 비용(전기요금 − 매전)이 줄어드는 달에만 이동 적용
        def ycost(L):
            s0 = disp(pv1*kw, ek, 0, L)[2] if ek>0 else 0
            i_,e_,_ = disp(pv1*kw, ek, s0, L)
            if none: e_ = np.zeros(8760)
            st_={'c':0}; bill(i_,e_,P,T,K,st_); b_,x_ = bill(i_,e_,P,T,K,st_); return b_-x_
        alt = eS*(1-red[sea]); best = ycost(load_)
        for m in range(1,13):
            if shiftM[0][m-1]+shiftM[1][m-1] <= 1e-9: continue
            tr = load_.copy(); tr[MONTH==m] = alt[MONTH==m]; cc = ycost(tr)
            if cc < best-1e-6: load_=tr; best=cc; shiftTot[0]+=shiftM[0][m-1]; shiftTot[1]+=shiftM[1][m-1]
    st={'c':0}; ages=dict(pv=0,ess=0,inv=0,aw=0); res=[]; cumB=cumC=0
    soc = disp(pv1*kw, ek, 0)[2] if ek>0 else 0   # 정상 상태 시작 SOC
    fixed,_ = (0,0) if OFF else bill(np.zeros(8760), np.zeros(8760), P, T, K, {'c':0})
    for y in range(1,P['years']+1):
        capT = gross-sub if y==1 else 0
        if y>1:
            if kw>0 and P['pvDeg']>0 and 1-P['pvDeg']/100*ages['pv']<=P['pvRepl']/100+1e-9: capT+=kw*C['pvReplPerKw']; ages['pv']=0; ages['inv']=0
            if ek>0 and P['essDeg']>0 and 1-P['essDeg']/100*ages['ess']<=P['essRepl']/100+1e-9: capT+=ek*C['essReplPerKwh']; ages['ess']=0
            if inv>0 and P['invLife']>0 and ages['inv']>=P['invLife']: capT+=inv; ages['inv']=0
            if c['awhp'] and P['awhpLife']>0 and ages['aw']>=P['awhpLife']: capT+=C['awhpRepl']; ages['aw']=0
        pv=pv1*kw*max(0,1-P['pvDeg']/100*ages['pv']); cap=ek*max(0,1-P['essDeg']/100*ages['ess'])
        imp,exp,soc = disp(pv, cap, soc)
        curt = exp if none else np.zeros(8760)
        if none: exp = np.zeros(8760)
        bA,inc = (0,0) if OFF else bill(imp,exp,P,T,K,st)
        fe=(1+P['escE']/100)**(y-1); fg=(1+P['escG']/100)**(y-1)
        before=bB*fe+gB.sum()*P['gasPrice']*fg
        after=bA*fe-inc*(1 if P['exportMode']=='fit' else fe)+gA.sum()*P['gasPrice']*fg+gross*P['omPct']/100
        ben=before-after; cumB+=ben; cumC+=capT
        res.append(dict(y=y,capT=capT,ben=ben,net=cumB-cumC,imp=imp.sum(),exp=exp.sum(),pv=pv.sum(),curt=curt.sum()))
        if y==1:
            use=load_.sum(); days=int((imp.reshape(365,24).sum(1)>0.001).sum())
            s0={'c':0}
            if OFF: bS,iS=0,0
            else: bill(imp,exp,P,T,K,s0); bS,iS=bill(imp,exp,P,T,K,s0)   # 정상 상태(이월 반영) Zero Bill
            res[0]['kpi']=dict(selfSuff=1-imp.sum()/use, pvOffset=pv.sum()/use, selfCons=(pv.sum()-exp.sum()-curt.sum())/pv.sum() if pv.sum()>0 else 0, shiftL=shiftTot[0], shiftD=shiftTot[1], impDays=days, billVar=bA-fixed-inc, billVarSteady=bS-fixed-iS, unservedHours=int((imp>0.001).sum()))
            if not OFF and P['essMode']=='smart':
                def ycost_mode(m_ov, fc_ov=None):
                    s0_ = disp(pv1*kw, ek, 0, None, m_ov, fc_ov)[2] if ek>0 else 0
                    i_,e_,_ = disp(pv1*kw, ek, s0_, None, m_ov, fc_ov)
                    if none: e_ = np.zeros(8760)
                    st_={'c':0}; bill(i_,e_,P,T,K,st_); b_,x_ = bill(i_,e_,P,T,K,st_); return b_-x_
                if price is None and P['exportMode'] == 'net':
                    s0_s = disp(pv1*kw, ek, 0, None, 'self')[2] if ek>0 else 0
                    i_s,e_s,_ = disp(pv1*kw, ek, s0_s, None, 'self')
                    st_s={'c':0}; bill(i_s,e_s,P,T,K,st_s); b_s,x_s = bill(i_s,e_s,P,T,K,st_s)
                    res[0]['essSmart'] = {
                        'self': b_s - x_s,
                        'rule': None,
                        'smart': bS - iS,
                        'smartPerfect': None,
                        'note': 'net-idle',
                        'selfSuff': {'self': 1 - i_s.sum()/use, 'smart': 1 - imp.sum()/use},
                    }
                elif price is None:
                    self_cost = bS - iS
                    res[0]['essSmart'] = {'self': self_cost, 'rule': None, 'smart': self_cost, 'smartPerfect': None, 'note': 'self'}
                elif P['exportMode'] == 'net':
                    self_cost = bS - iS
                    res[0]['essSmart'] = {
                        'self': self_cost,
                        'rule': ycost_mode('tou'),
                        'smart': self_cost,
                        'smartPerfect': self_cost,
                        'note': 'net',
                    }
                else:
                    smart_cost = bS - iS
                    res[0]['essSmart'] = {
                        'self': ycost_mode('self'),
                        'rule': ycost_mode('tou'),
                        'smart': smart_cost,
                        'smartPerfect': smart_cost if fc_mode_def == 'perfect' else ycost_mode('smart', 'perfect'),
                    }
        for k in ages: ages[k]+=1
    return res

if __name__=='__main__':
    D=json.load(open(ROOT/'tests/defaults.json')); cases=json.load(open(ROOT/'tests/cases.json'))
    jl=json.load(open(sys.argv[1])); assert len(jl)==len(cases)
    worst=0
    for c,jc in zip(cases,jl):
        r=run(c.get('region','kr_central'),c,D); j=jc['years']
        for a,b in zip(r,j):
            for k in ['capT','ben','net','imp','exp','pv','curt']:
                d=abs(a[k]-b[k]); worst=max(worst,d)
                if d>1.0: print('DIFF',c['key'],a['y'],k,a[k],b[k])
        jk=dict(jc['kpi']); pk=r[0]['kpi']; jk['shiftL']=jk['hemsShift']['laundry']; jk['shiftD']=jk['hemsShift']['dhw']
        for k in ['selfSuff','pvOffset','selfCons','shiftL','shiftD','impDays','billVar','billVarSteady','unservedHours']:
            d=abs(pk[k]-jk[k]); worst=max(worst,d)
            if d>1e-6*max(1,abs(pk[k])): print('KPI DIFF',c['key'],k,pk[k],jk[k])
        if jc.get('essSmart') or r[0].get('essSmart'):
            js = jc.get('essSmart') or {}; ps = r[0].get('essSmart') or {}
            for k in ['self','rule','smart','smartPerfect']:
                jv, pv_ = js.get(k), ps.get(k)
                if jv is None and pv_ is None: continue
                if jv is None or pv_ is None:
                    d = float('inf'); worst = max(worst, d); print('SMART DIFF',c['key'],k,pv_,jv)
                else:
                    d=abs(pv_-jv); worst=max(worst,d)
                    if d>1e-3: print('SMART DIFF',c['key'],k,pv_,jv)
            if js.get('selfSuff') or ps.get('selfSuff'):
                for k in ['self','smart']:
                    d=abs((ps.get('selfSuff') or {}).get(k,0)-(js.get('selfSuff') or {}).get(k,0)); worst=max(worst,d)
                    if d>1e-6: print('SMART SS DIFF',c['key'],k,ps.get('selfSuff'),js.get('selfSuff'))
        print(c['key'],c.get('region','kr_central'),c['tariff'],c['exportMode'],'years',len(r),'누적순이익 py',round(r[-1]['net']),'js',round(j[-1]['net']),'자립률 %.3f'%pk['selfSuff'],'버림 %.0f'%r[0]['curt'],'변동요금 %.0f'%pk['billVar'],'정상상태 %.0f'%pk['billVarSteady'],('부하이동 세탁 %.0f 급탕 %.0f'%(pk['shiftL'],pk['shiftD'])) if (pk['shiftL'] or pk['shiftD']) else '')
    print('최대 절대 차이',worst)
