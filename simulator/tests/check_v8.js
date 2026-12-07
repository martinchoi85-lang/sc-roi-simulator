const fs = require('fs');
const path = require('path');
const os = require('os');
const E = require('../web/engine.js');

const ROOT = path.resolve(__dirname, '..');
const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'defaults.json'), 'utf8'));
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'cases.json'), 'utf8'));

function loadRegion(reg, key) {
  let META = null;
  const RECS = {};
  global.SCDATA = { meta: m => (META = m), add: (r, b) => (RECS[r.key] = [r, b]) };
  const dir = path.join(ROOT, 'data', reg);
  eval(fs.readFileSync(path.join(dir, 'meta.js'), 'utf8'));
  eval(fs.readFileSync(path.join(dir, `c_${key}.js`), 'utf8'));
  const combo = E.decodeCombo(META, ...RECS[key]);
  return { META, combo };
}

function buildParams(c) {
  const P = Object.assign({}, D, c);
  P.tariff = D.tariffs[c.tariff];
  P.cost = D.cost;
  if (P.tariff.type === 'tou') P.touArr = E.touPriceArray(P.tariff.tou, P.hemi || (c.region === 'au_mel' ? 'S' : 'N'));
  return P;
}

function runSim(c, override) {
  const cc = override ? Object.assign({}, c, override) : c;
  const { META, combo } = loadRegion(cc.region || 'kr_central', cc.key);
  const L1 = E.level1(combo, cc.awhp);
  const P = buildParams(cc);
  const r = E.simulate(L1, META.pv1kw_kwh, P);
  return { r, L1, META, P };
}

function maxObjDiff(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b);
  if (Array.isArray(a) && Array.isArray(b)) {
    let m = 0;
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) m = Math.max(m, maxObjDiff(a[i], b[i]));
    return m;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    let m = 0;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      if (k === 'ms') continue;
      m = Math.max(m, maxObjDiff(a[k], b[k]));
    }
    return m;
  }
  return a === b ? 0 : Infinity;
}

function fW(v) {
  return Math.round(v).toLocaleString('ko-KR') + '원';
}

function elecNet1y(res) {
  const y1 = res.r.years[0];
  return y1.after.elec - y1.after.exportIncome;
}

function krMonthBillCustom(kwh, month, T, opt) {
  const summer = (month === 7 || month === 8), winter = (month === 12 || month === 1 || month === 2);
  const t1 = summer ? 300 : 200, t2 = summer ? 450 : 400;
  const b = summer ? T.baseSummer : T.baseStd, e = summer ? T.energySummer : T.energyStd;
  let base, energy;
  if (kwh <= t1) { base = b[0]; energy = kwh * e[0]; }
  else if (kwh <= t2) { base = b[1]; energy = t1 * e[0] + (kwh - t1) * e[1]; }
  else {
    base = b[2];
    if (!opt.noSuper && (summer || winter) && kwh > T.superKwh)
      energy = t1 * e[0] + (t2 - t1) * e[1] + (T.superKwh - t2) * e[2] + (kwh - T.superKwh) * T.superRate;
    else energy = t1 * e[0] + (t2 - t1) * e[1] + (kwh - t2) * e[2];
  }
  let sub = base + energy + kwh * (T.climate + T.fuel);
  if (opt.minCharge && sub < 1000) sub = 1000;
  const fundRate = opt.fund != null ? opt.fund : T.fund;
  const vat = Math.round(sub * T.vat);
  const fund = Math.floor(sub * fundRate / 10) * 10;
  return Math.floor((sub + vat + fund) / 10) * 10;
}

function main() {
  const basePath = process.argv[2];
  const newPath = process.argv[3];
  const lines = [];
  const log = s => { lines.push(s); console.log(s); };
  let failed = false;

  log('# 수정 8: 개인별 햇빛소득 제도 추가 · HEMS 가치 역전 · 가구 영향액 검증 보고서');
  log('');
  log(`- 실행 시각: ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`);
  log(`- 실행 환경: Node ${process.version}, ${os.cpus()[0].model}`);
  log(`- 시나리오 수: 기존 33개 + 신규 5개 = 총 ${cases.length}개`);
  log('');

  // 1. 기존 33개 불변 검증
  log('## 1. 기존 33개 케이스 불변 검증');
  if (basePath && newPath && fs.existsSync(basePath) && fs.existsSync(newPath)) {
    const base33 = JSON.parse(fs.readFileSync(basePath, 'utf8'));
    const new38 = JSON.parse(fs.readFileSync(newPath, 'utf8'));
    let worst33 = 0;
    for (let i = 0; i < 33; i++) {
      const d = maxObjDiff(base33[i], new38[i]);
      if (d > worst33) worst33 = d;
    }
    const ok33 = worst33 < 1e-6;
    if (!ok33) failed = true;
    log(`- 기존 33개 최대 절대 차이: **${worst33}** (< 1e-6) → **${ok33 ? 'PASS' : 'FAIL'}**`);
  } else {
    log('- (기준 JSON 경로 미전달 — 생략)');
  }
  log('');

  // 2. 신규 34~38번 요약
  log('## 2. 신규 교차검증 케이스(34~38번) 실행 요약');
  log('| # | 지역·조합 | 요금·매전 | 설비(PV/ESS) | HEMS | 1년 차 수전/역송(kWh) | 1년 차 순전기비용 | 부하이동(세탁/급탕 kWh) | 20년 누적순이익 |');
  log('|---|---|---|---|---|---:|---:|---:|---:|');
  for (let i = 33; i < cases.length; i++) {
    const c = cases[i];
    const res = runSim(c);
    const y1 = res.r.years[0];
    const e1 = y1.energy;
    const hs = res.r.kpi.hemsShift;
    const net1 = y1.after.elec - y1.after.exportIncome;
    const modeStr = c.exportMode === 'sunlight' ? `sunlight(×${c.sunlightRatio})` : `${c.exportMode}(${c.netAnnualSettle || 'rollover'})`;
    log(`| ${i + 1} | ${c.region} ${c.key} | ${c.tariff} / ${modeStr} | PV ${c.pvN} / ESS ${c.essN} | ${c.hems.on ? `on(${c.essMode})` : 'off'} | ${Math.round(e1.imp)} / ${Math.round(e1.exp)} | ${fW(net1)} | ${hs.laundry.toFixed(1)} / ${hs.dhw.toFixed(1)} | ${fW(res.r.years[res.r.years.length - 1].net)} |`);
  }
  log('');

  // 3. 누진 + 햇빛소득 부하 이동 엄격 조건 검증
  log('## 3. 누진 + 햇빛소득 부하 이동 엄격 조건 검증');
  const strictCases = [
    { name: '한국 누진 + net', region: 'kr_central', key: 'C72_3_100', awhp: true, pvN: 8, essN: 2, tariff: 'kr_prog', exportMode: 'net', expectZero: true },
    { name: '한국 누진 + fit', region: 'kr_central', key: 'C72_3_100', awhp: true, pvN: 8, essN: 2, tariff: 'kr_prog', exportMode: 'fit', fitPrice: 100, expectZero: true },
    { name: '한국 누진 + none', region: 'kr_central', key: 'C72_3_100', awhp: true, pvN: 8, essN: 2, tariff: 'kr_prog', exportMode: 'none', expectZero: true },
    { name: '미국 LA 비TOU(LADWP R-1A) + net', region: 'us_la', key: 'C72_3_100', awhp: true, pvN: 8, essN: 2, tariff: 'ladwp_r1a', exportMode: 'net', fx: 1400, expectZero: true },
    { name: '호주 멜버른 비TOU(VDO 단일) + fit', region: 'au_mel', key: 'C72_3_100', awhp: true, pvN: 8, essN: 2, tariff: 'vdo_jemena_flat', exportMode: 'fit', fitPrice: 0.03, fx: 900, hemi: 'S', expectZero: true },
    { name: '한국 누진 + sunlight(×1.0)', region: 'kr_central', key: 'C72_3_100', awhp: true, pvN: 8, essN: 2, tariff: 'kr_prog', exportMode: 'sunlight', sunlightRatio: 1.0, expectZero: false },
  ];
  log('| 조건 | 세탁 이동(kWh) | 급탕 이동(kWh) | 적용 달 | 월 비용 변화 검증 | 판정 |');
  log('|---|---:|---:|---|---|---|');
  for (const sc of strictCases) {
    const baseCfg = Object.assign({
      pvDeg: 0.5, essDeg: 3, pvRepl: 80, essRepl: 70, awhpLife: 15, invLife: 12, omPct: 0.5, escE: 3, escG: 2, years: 1,
      essMode: 'self', hems: { on: true, winter: 0, summer: 0, mid: 0, shift: true, dhwCap: 1.5 },
    }, sc);
    const res = runSim(baseCfg);
    const hs = res.r.kpi.hemsShift;
    const totShift = hs.laundry + hs.dhw;
    let ok = true;
    let monthChk = '이동 없음';
    if (sc.expectZero) {
      ok = Math.abs(totShift) < 1e-9;
    } else {
      // HEMS shift off baseline vs shift on month-by-month cost check
      const resNoShift = runSim(baseCfg, { hems: { on: true, winter: 0, summer: 0, mid: 0, shift: false, dhwCap: 1.5 } });
      let badMonth = 0;
      const mDiffs = [];
      for (const m of hs.months) {
        const b0 = resNoShift.r.y1.monthBillAfter[m - 1] - resNoShift.r.y1.monthExpInc[m - 1];
        const b1 = res.r.y1.monthBillAfter[m - 1] - res.r.y1.monthExpInc[m - 1];
        if (b1 > b0 + 1e-6) badMonth++;
        mDiffs.push(`${m}월(${Math.round(b1 - b0)}원)`);
      }
      const ann0 = elecNet1y(resNoShift), ann1 = elecNet1y(res);
      ok = totShift > 0 && badMonth === 0 && ann1 <= ann0 + 1e-6;
      monthChk = `연간 ${Math.round(ann1 - ann0)}원 · ${mDiffs.slice(0, 4).join(', ')}${mDiffs.length > 4 ? ' 외' : ''}`;
    }
    if (!ok) failed = true;
    log(`| ${sc.name} | ${hs.laundry.toFixed(2)} | ${hs.dhw.toFixed(2)} | ${hs.months.length ? hs.months.join('·') + '월' : '—'} | ${monthChk} | **${ok ? 'PASS' : 'FAIL'}** |`);
  }
  log('');

  // 4. HEMS 가치 역전 및 가구 영향액 요약 표
  log('## 4. HEMS 가치 역전 및 가구 영향액 요약 (1년 차 연간 전기 순비용)');
  const combos = [
    { label: '춘천 C72_3_100 AWHP PV 8(3.2kW)', region: 'kr_central', key: 'C72_3_100', awhp: true, pvN: 8 },
    { label: '춘천 C72_3_100 AWHP PV 12(4.8kW)', region: 'kr_central', key: 'C72_3_100', awhp: true, pvN: 12 },
    { label: '춘천 C72_3_100 가스 PV 8(3.2kW)', region: 'kr_central', key: 'C72_3_100', awhp: false, pvN: 8 },
    { label: '광주 C72_3_100 AWHP PV 8(3.2kW)', region: 'kr_south', key: 'C72_3_100', awhp: true, pvN: 8 },
    { label: '광주 C72_3_100 AWHP PV 12(4.8kW)', region: 'kr_south', key: 'C72_3_100', awhp: true, pvN: 12 },
    { label: '광주 C72_3_100 가스 PV 8(3.2kW)', region: 'kr_south', key: 'C72_3_100', awhp: false, pvN: 8 },
  ];
  log('| 조합 | ESS | 상계(이월) | 상계(1주년 118.78) | 햇빛(×0.5) | 햇빛(×1.0) | 햇빛(×1.5) | 영향(햇빛1.0−상계이월) | ESS+HEMS 가치(상계이월 / 햇빛1.0) |');
  log('|---|---:|---:|---:|---:|---:|---:|---:|---|');
  for (const cb of combos) {
    const base = {
      region: cb.region, key: cb.key, awhp: cb.awhp, pvN: cb.pvN, essN: 0,
      pvDeg: 0.5, essDeg: 3, pvRepl: 80, essRepl: 70, awhpLife: 15, invLife: 12, omPct: 0.5, escE: 3, escG: 2, years: 1,
      tariff: 'kr_prog', essMode: 'self', hems: { on: false, winter: 0, summer: 0, mid: 0, shift: true, dhwCap: 1.5 },
    };
    const net0_roll = elecNet1y(runSim(base, { exportMode: 'net', netAnnualSettle: 'rollover' }));
    const sun0_10 = elecNet1y(runSim(base, { exportMode: 'sunlight', sunlightRatio: 1.0 }));
    for (const essN of [0, 2]) {
      const hemsOpt = essN > 0 ? { on: true, winter: 0, summer: 0, mid: 0, shift: true, dhwCap: 1.5 } : base.hems;
      const netRoll = elecNet1y(runSim(base, { essN, exportMode: 'net', netAnnualSettle: 'rollover', hems: hemsOpt, essMode: 'self' }));
      const netCash = elecNet1y(runSim(base, { essN, exportMode: 'net', netAnnualSettle: 'cash', netCashPrice: 118.78, hems: hemsOpt, essMode: 'self' }));
      const sun05 = elecNet1y(runSim(base, { essN, exportMode: 'sunlight', sunlightRatio: 0.5, hems: hemsOpt }));
      const sun10 = elecNet1y(runSim(base, { essN, exportMode: 'sunlight', sunlightRatio: 1.0, hems: hemsOpt }));
      const sun15 = elecNet1y(runSim(base, { essN, exportMode: 'sunlight', sunlightRatio: 1.5, hems: hemsOpt }));
      const diff = sun10 - netRoll;
      const valStr = essN === 0 ? '—' : `${Math.round(netRoll - net0_roll) >= 0 ? '+' : ''}${fW(netRoll - net0_roll)} / ${fW(sun10 - sun0_10)}`;
      log(`| ${cb.label} | ${essN * 5}kWh${essN ? '(HEMS켬)' : ''} | ${fW(netRoll)} | ${fW(netCash)} | ${fW(sun05)} | ${fW(sun10)} | ${fW(sun15)} | ${diff >= 0 ? '+' : ''}${fW(diff)} | ${valStr} |`);
    }
  }
  log('');

  // 5. T3 모델(H1~H3) 대조 검증 표
  log('## 5. T3 모델(H1~H3) 대조 검증 (참고 비교, 판정 없음)');
  const t3Refs = [
    {
      t3: 'H1 (PV 5kW · ESS 10kWh · ~5,300kWh)', t3Net: 127840, t3Sun: -17391,
      sc: { region: 'kr_central', key: 'C72_2_100', awhp: true, pvN: 12, essN: 2 },
    },
    {
      t3: 'H1 근접2 (C72_3_100 AWHP PV 4.8kW · ESS 10kWh)', t3Net: 127840, t3Sun: -17391,
      sc: { region: 'kr_central', key: 'C72_3_100', awhp: true, pvN: 12, essN: 2 },
    },
    {
      t3: 'H2 (PV 5kW · ESS 0 · ~7,880kWh)', t3Net: 395500, t3Sun: 847564,
      sc: { region: 'kr_central', key: 'C72_4_100', awhp: true, pvN: 12, essN: 0 },
    },
    {
      t3: 'H3 (PV 3kW · 가스 · ~4,200kWh)', t3Net: 61140, t3Sun: 158215,
      sc: { region: 'kr_central', key: 'C72_3_100', awhp: false, pvN: 8, essN: 0 },
    },
  ];
  log('| T3 기준 | T3 현행 / 햇빛 (차이) | `sc_roi` 근접 조합 (사용량/PV) | `sc_roi` 현행 / 햇빛 (차이) | 요금식 차이(기금3.7%+최저1,000원, 현행/햇빛) 및 원인 |');
  log('|---|---|---|---|---|');
  const Tkr = D.tariffs.kr_prog.kr;
  for (const item of t3Refs) {
    const base = Object.assign({
      pvDeg: 0.5, essDeg: 3, pvRepl: 80, essRepl: 70, awhpLife: 15, invLife: 12, omPct: 0.5, escE: 3, escG: 2, years: 1,
      tariff: 'kr_prog', essMode: 'self', hems: { on: false, winter: 0, summer: 0, mid: 0, shift: false, dhwCap: 1.5 },
    }, item.sc);
    const rNet = runSim(base, { exportMode: 'net', netAnnualSettle: 'rollover' });
    const rSun = runSim(base, { exportMode: 'sunlight', sunlightRatio: 1.0 });
    const scNet = elecNet1y(rNet), scSun = elecNet1y(rSun);
    // 요금식 차이 계산 (기금 3.7% + 최저요금 1,000원, 1년 차 기준)
    const mi = rNet.r.y1.monthImp, me = rNet.r.y1.monthExp;
    let carry = 0, altNet = 0, altSun = 0;
    for (let m = 0; m < 12; m++) {
      const cred = me[m] + carry;
      let billed = 0;
      if (mi[m] >= cred) { billed = mi[m] - cred; carry = 0; } else { carry = cred - mi[m]; }
      altNet += krMonthBillCustom(billed, m + 1, Tkr, { fund: 0.037, minCharge: true });
      altSun += krMonthBillCustom(mi[m], m + 1, Tkr, { fund: 0.037, minCharge: true }) - me[m] * E.SMP_MONTHLY_KR[m];
    }
    const useKwh = Math.round(rNet.r.kpi.useAfter), pvKwh = Math.round(rNet.r.years[0].energy.pv);
    log(`| ${item.t3} | ${fW(item.t3Net)} / ${fW(item.t3Sun)} (${fW(item.t3Sun - item.t3Net)}) | ${item.sc.key} ${item.sc.awhp ? 'AWHP' : '가스'} PV${item.sc.pvN} ESS${item.sc.essN} (${useKwh}/${pvKwh}kWh) | ${fW(scNet)} / ${fW(scSun)} (${fW(scSun - scNet)}) | +${fW(altNet - scNet)} / +${fW(altSun - scSun)} (기금 2.7% vs 3.7%, 최저요금 1,000원 미적용, 부하·기상 TMY 차이) |`);
  }
  log('');

  // 6. 용어·표기 전수 검사
  log('## 6. 용어·표기 전수 검사 (`simulator/web/`)');
  const webFiles = ['index.html', 'app.js', 'defaults.js', 'engine.js', 'style.css'];
  const forbidden = ['계시별', '사내', '상사'];
  const counts = {};
  for (const w of forbidden) counts[w] = 0;
  for (const fn of webFiles) {
    const txt = fs.readFileSync(path.join(ROOT, 'web', fn), 'utf8');
    for (const w of forbidden) {
      const m = txt.match(new RegExp(w, 'g'));
      if (m) counts[w] += m.length;
    }
  }
  const termOk = forbidden.every(w => counts[w] === 0);
  if (!termOk) failed = true;
  log(`- 검사 결과: \`계시별\`=${counts['계시별']}건, \`사내\`=${counts['사내']}건, \`상사\`=${counts['상사']}건 → **${termOk ? 'PASS' : 'FAIL'}**`);

  const outPath = path.join(ROOT, 'docs', '수정8_햇빛소득_검증.md');
  fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
  console.log('\nSaved:', outPath);
  if (failed) process.exit(1);
}

main();

