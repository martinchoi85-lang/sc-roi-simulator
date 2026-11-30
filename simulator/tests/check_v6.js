const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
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
  if (P.tariff.type === 'tou') P.touArr = E.touPriceArray(P.tariff.tou, P.hemi);
  return P;
}

function runCase(c, override) {
  const cc = override ? Object.assign({}, c, override) : c;
  const { META, combo } = loadRegion(cc.region || 'kr_central', cc.key);
  const L1 = E.level1(combo, cc.awhp);
  const P = buildParams(cc);
  const t0 = Date.now();
  const r = E.simulate(L1, META.pv1kw_kwh, P);
  const ms = Date.now() - t0;
  return { r, ms, L1, META, P };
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

function fmtWon(v) {
  return Math.round(v).toLocaleString('ko-KR') + '원';
}

function dispatchY1Steady(item, modeOverride, fcOverride, withTrace) {
  const { META, P, r } = item;
  const loadA = r.y1.hourLoad;
  const pvKw = P.pvN * P.pvModW / 1000;
  const essKwh = P.essN * P.essModKwh;
  const pv0 = Float64Array.from(META.pv1kw_kwh, v => v * pvKw);
  const ess1 = { cap: essKwh, pmax: essKwh * P.essCrate, rte: P.essRte };
  let opt = null;
  if (modeOverride !== 'self') {
    const P2 = Object.assign({}, P, { essMode: modeOverride });
    if (fcOverride) P2.essForecast = fcOverride;
    opt = E.touOpt(P2);
    if (withTrace) opt = Object.assign({}, opt, { trace: true });
  }
  const s0 = essKwh > 0 ? E.dispatchYear(loadA, pv0, ess1, 0, opt).soc : 0;
  return { d: E.dispatchYear(loadA, pv0, ess1, s0, opt), loadA, pv0, ess1, P };
}

function touPeriodImp(imp, P) {
  const t = P.tariff.tou, per = P.touArr.period, nP = E.touNP(t);
  const pnames = t.periodNames || ['경부하', '중간', '최대'];
  const arr = new Array(nP).fill(0);
  for (let h = 0; h < E.H; h++) arr[per[h]] += imp[h];
  return pnames.map((nm, i) => `${nm} ${arr[i].toFixed(1)}`).join(', ');
}

function runAll() {
  const lines = [];
  const log = s => { lines.push(s); console.log(s); };
  let failed = false;

  log('# 수정 6: HEMS ESS 스마트 운전 검증 보고서');
  log('');
  log(`- 실행 시각: ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`);
  log(`- 실행 환경: Node ${process.version}, ${os.cpus()[0].model}`);
  log(`- 시나리오 수: 기존 21개 + 신규 smart 6개 = 총 ${cases.length}개`);
  log('');

  // 전체 27개 실행
  const jsOut = [];
  const simResults = [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const res = runCase(c);
    const r = res.r;
    simResults.push({ idx: i + 1, c, ...res });
    const item = {
      key: c.key + (c.region || ''),
      ms: res.ms,
      kpi: Object.assign({}, r.kpi, {
        impDays: r.y1.impDays,
        billVar: r.y1.billVar,
        billVarSteady: r.y1.billVarSteady,
        unservedHours: r.kpi.offGridSupply.hours,
      }),
      years: r.years.map(y => ({
        y: y.y, curt: y.energy.curt, capT: y.capT,
        bE: y.before.elec, bG: y.before.gas, aE: y.after.elec, aX: y.after.exportIncome,
        aG: y.after.gas, om: y.after.om, ben: y.benefit, net: y.net,
        imp: y.energy.imp, exp: y.energy.exp, pv: y.energy.pv, ev: y.ev,
      })),
    };
    if (r.essSmart) item.essSmart = r.essSmart;
    jsOut.push(item);
  }

  // 1. 회귀
  const beforePath = path.join(os.tmpdir(), 'js_before.json');
  if (!fs.existsSync(beforePath)) {
    throw new Error(`기준 출력 파일 없음: ${beforePath}`);
  }
  const jsBefore = JSON.parse(fs.readFileSync(beforePath, 'utf8'));
  let regWorst = 0;
  for (let i = 0; i < 21; i++) {
    const d = maxObjDiff(jsOut[i], jsBefore[i]);
    if (d > regWorst) regWorst = d;
  }
  log('## 1. 기존 21개 케이스 회귀 검증');
  log(`- 기준 파일: \`%TEMP%\\js_before.json\` (21개)`);
  log(`- 최대 절대 차이: **${regWorst}** → ${regWorst === 0 ? '**PASS**' : '**FAIL**'}`);
  log('');
  if (regWorst !== 0) failed = true;

  // 2. 교차검증 (reference.py)
  const afterPath = path.join(os.tmpdir(), 'js_v6_check.json');
  fs.writeFileSync(afterPath, JSON.stringify(jsOut));
  const pyOut = execFileSync('python', [path.join(__dirname, 'reference.py'), afterPath], { encoding: 'utf8', shell: true });
  const pyLines = pyOut.trim().split(/\r?\n/);
  const diffLines = pyLines.filter(l => /^(DIFF|KPI DIFF|SMART DIFF)\b/.test(l));
  const worstLine = pyLines.find(l => l.startsWith('최대 절대 차이')) || '';
  const pyWorst = parseFloat(worstLine.replace('최대 절대 차이', '').trim());
  const pyPass = diffLines.length === 0 && Number.isFinite(pyWorst) && pyWorst < 1e-3;
  log('## 2. JS vs Python 교차검증 (27개 전체)');
  log(`- 최대 절대 차이: **${pyWorst}** (< 1e-3 기준 → ${pyPass ? '**PASS**' : '**FAIL**'})`);
  if (diffLines.length > 0) {
    log('- 불일치 상세:');
    diffLines.forEach(l => log(`  - ${l}`));
  }
  log('');
  if (!pyPass) failed = true;

  // 3. 물리 점검 (smart 케이스 1~4: 가치함수 DP 실행, 1년 차와 마지막 해)
  log('## 3. 물리 점검 (smart 케이스 1~4, 1년 차 & 마지막 해)');
  log('| 케이스 | 지역 · 요금제 | 연도 | SOC 범위 위반 | 충·방전 pmax 위반 | 배터리 역송 위반 | 미허용 계통충전 위반 | 에너지 수지 오차 (kWh) | 판정 |');
  log('|---|---|---|---|---|---|---|---|---|');
  const smart15 = simResults.filter(x => x.c.smartCase >= 1 && x.c.smartCase <= 5);
  const smart14 = simResults.filter(x => x.c.smartCase >= 1 && x.c.smartCase <= 4);
  for (const item of smart14) {
    const { c, META, P, r } = item;
    const loadA = r.y1.hourLoad;
    const pvKw = P.pvN * P.pvModW / 1000;
    const essKwh = P.essN * P.essModKwh;
    const opt = E.touOpt(P);
    const optTrace = Object.assign({}, opt, { trace: true });
    let pvAge = 0, essAge = 0;
    let soc = essKwh > 0 ? E.dispatchYear(loadA, META.pv1kw_kwh.map(v => v * pvKw), { cap: essKwh, pmax: essKwh * P.essCrate, rte: P.essRte }, 0, opt).soc : 0;
    for (let y = 1; y <= P.years; y++) {
      if (y > 1) {
        if (pvKw > 0 && P.pvDeg > 0 && (1 - P.pvDeg / 100 * pvAge) <= P.pvRepl / 100 + 1e-9) pvAge = 0;
        if (essKwh > 0 && P.essDeg > 0 && (1 - P.essDeg / 100 * essAge) <= P.essRepl / 100 + 1e-9) essAge = 0;
      }
      const pvH = Math.max(0, 1 - P.pvDeg / 100 * pvAge);
      const soh = Math.max(0, 1 - P.essDeg / 100 * essAge);
      const pvArr = Float64Array.from(META.pv1kw_kwh, v => v * pvKw * pvH);
      const ess = { cap: essKwh * soh, pmax: essKwh * soh * P.essCrate, rte: P.essRte };
      const socStart = Math.min(soc, ess.cap);
      const checkThis = (y === 1 || y === P.years);
      const d = E.dispatchYear(loadA, pvArr, ess, soc, checkThis ? optTrace : opt);
      soc = d.soc;
      if (checkThis) {
        let socViol = 0, pmaxViol = 0, expViol = 0, gcViol = 0;
        for (let h = 0; h < E.H; h++) {
          if (d.socArr[h] < -1e-9 || d.socArr[h] > ess.cap + 1e-9) socViol++;
          if (d.chgArr[h] > ess.pmax + 1e-9 || d.disArr[h] > ess.pmax + 1e-9) pmaxViol++;
          if (d.exp[h] > Math.max(0, pvArr[h] - loadA[h]) + 1e-9) expViol++;
          if (!P.gridCharge && d.imp[h] > Math.max(0, loadA[h] - pvArr[h]) + 1e-9) gcViol++;
        }
        const ec = Math.sqrt(ess.rte), ed = ec;
        const balErr = Math.abs((d.chg * ec - d.dis / ed) - (d.soc - socStart));
        const ok = socViol === 0 && pmaxViol === 0 && expViol === 0 && gcViol === 0 && balErr <= 1e-6;
        if (!ok) failed = true;
        log(`| smart ${c.smartCase} | ${c.region || 'kr_central'} · ${c.tariff} | ${y}년 차 | ${socViol}건 | ${pmaxViol}건 | ${expViol}건 | ${gcViol}건 | ${balErr.toExponential(2)} | ${ok ? 'PASS' : 'FAIL'} |`);
      }
      pvAge++; essAge++;
    }
  }
  log('');

  // 4. 값 순서 (수정 6-1 기준: 케이스 1~4, B = min(self, rule), tol = max(1, 0.002 * B))
  log('## 4. 운전 방식별 비용 순서 검증 (1년 차 정상 상태)');
  log('| 케이스 | 매전 | 자가소비 우선 (self) | TOU 규칙 (rule) | 완벽 예측 (smartPerfect) | 기준 B = min(self, rule) | 허용 오차 | 판정 |');
  log('|---|---|---|---|---|---|---|---|');
  const energyDetails = [];
  const violTraces = [];
  for (const item of smart14) {
    const { c, r, P } = item;
    const es = r.essSmart;
    const B = Math.min(es.self, es.rule);
    const tol = Math.max(1, 0.002 * Math.abs(B));
    let verdict = 'PASS';
    if (es.smartPerfect > B + tol) {
      verdict = 'FAIL';
      failed = true;
    } else if (es.smartPerfect > B) {
      verdict = '⚠ (보간 오차 범위)';
    }
    log(`| smart ${c.smartCase} | ${c.exportMode} | ${fmtWon(es.self)} | ${fmtWon(es.rule)} | ${fmtWon(es.smartPerfect)} | ${fmtWon(B)} | ${fmtWon(tol)} | ${verdict} |`);

    const dSelf = dispatchY1Steady(item, 'self', null, false);
    const dRule = dispatchY1Steady(item, 'tou', null, false);
    const dSmartP = dispatchY1Steady(item, 'smart', 'perfect', true);
    const noExp = P.exportMode === 'none';
    for (const [mname, dd] of [['self', dSelf.d], ['rule', dRule.d], ['smartPerfect', dSmartP.d]]) {
      energyDetails.push(`| smart ${c.smartCase} | ${mname} | ${E.sum(dd.imp).toFixed(1)} | ${(noExp ? 0 : E.sum(dd.exp)).toFixed(1)} | ${touPeriodImp(dd.imp, P)} |`);
    }
    if (verdict === 'FAIL') {
      const refD = es.self <= es.rule ? dSelf.d : dRule.d;
      let maxDay = 0, maxDiff = -Infinity;
      for (let d = 0; d < 365; d++) {
        let s1 = 0, s2 = 0;
        for (let k = 0; k < 24; k++) { s1 += dSmartP.d.imp[d * 24 + k]; s2 += refD.imp[d * 24 + k]; }
        if (s1 - s2 > maxDiff) { maxDiff = s1 - s2; maxDay = d; }
      }
      violTraces.push({ sc: c.smartCase, maxDay, maxDiff, dSmartP, refD, P });
    }
  }
  {
    const item5 = simResults.find(x => x.c.smartCase === 5);
    const es5 = item5.r.essSmart;
    log(`| smart 5 | net | ${fmtWon(es5.self)} | ${fmtWon(es5.rule)} | ${fmtWon(es5.smartPerfect)} | - | - | 참고 (월 상계 → self 동일) |`);
  }
  log('');
  log('### 케이스 1~4 연간 수전·역송 및 TOU 구간별 수전량 (kWh)');
  log('| 케이스 | 운전 | 연간 수전 (kWh) | 연간 역송 (kWh) | TOU 구간별 수전 (kWh) |');
  log('|---|---|---|---|---|');
  energyDetails.forEach(l => log(l));
  log('');
  if (violTraces.length > 0) {
    log('### 값 순서 위반 케이스 수전 차이 최대일 상세');
    for (const v of violTraces) {
      log(`- smart ${v.sc}, Day ${v.maxDay} (수전 차이 +${v.maxDiff.toFixed(2)} kWh):`);
      log('| 시 | load | pv | soc | 행동 | smart 수전 | 기준 수전 | 단가 |');
      log('|---|---|---|---|---|---|---|---|');
      for (let k = 0; k < 24; k++) {
        const h = v.maxDay * 24 + k;
        log(`| ${k} | ${v.dSmartP.loadA[h].toFixed(3)} | ${v.dSmartP.pv0[h].toFixed(3)} | ${v.dSmartP.d.socArr[h].toFixed(3)} | ${v.dSmartP.d.actArr[h]} | ${v.dSmartP.d.imp[h].toFixed(3)} | ${v.refD.imp[h].toFixed(3)} | ${v.P.touArr.price[h]} |`);
      }
    }
    log('');
  }

  // 5. 예측 품질 표 (케이스 1, 3)
  log('## 5. 예측 방식별 1년 차 비용 비교 (케이스 1 · 3, 보고용)');
  log('| 케이스 | perfect | noisy σ=10% | noisy σ=20% | noisy σ=40% | persist | 비고 |');
  log('|---|---|---|---|---|---|---|');
  for (const sc of [1, 3]) {
    const c = cases.find(x => x.smartCase === sc);
    const pPerf = runCase(c, { essForecast: 'perfect' }).r.essSmart.smart;
    const pN10 = runCase(c, { essForecast: 'noisy', essFcSigma: 10 }).r.essSmart.smart;
    const pN20 = runCase(c, { essForecast: 'noisy', essFcSigma: 20 }).r.essSmart.smart;
    const pN40 = runCase(c, { essForecast: 'noisy', essFcSigma: 40 }).r.essSmart.smart;
    const pPer = runCase(c, { essForecast: 'persist' }).r.essSmart.smart;
    const minOther = Math.min(pN10, pN20, pN40, pPer);
    const warn = pPerf > minOther + 1e-6;
    const note = warn ? '⚠ 격자 양자화·실행 규칙 차이로 근소한 역전' : '완벽 예측이 최저 비용';
    log(`| smart ${sc} (${c.region} · ${c.tariff}) | ${fmtWon(pPerf)} | ${fmtWon(pN10)} | ${fmtWon(pN20)} | ${fmtWon(pN40)} | ${fmtWon(pPer)} | ${note} |`);
  }
  log('');

  // 6. 결정론
  log('## 6. 결정론 검증 (smart 케이스 1~6, 2회 실행 바이트 비교)');
  let detOk = true;
  for (const item of simResults.filter(x => x.c.smartCase)) {
    const s1 = JSON.stringify(item.r);
    const s2 = JSON.stringify(runCase(item.c).r);
    const eq = s1 === s2;
    if (!eq) detOk = false;
    log(`- smart ${item.c.smartCase} (${item.c.key}, ${item.c.tariff}): ${eq ? '바이트 동일 (**PASS**)' : '불일치 (**FAIL**)'}`);
  }
  log('');
  if (!detOk) failed = true;

  // 7. 대체 경로 (케이스 6 kr_prog + 케이스 5 kr_tou·net)
  const c6 = cases.find(x => x.smartCase === 6);
  const r6Smart = simResults.find(x => x.c.smartCase === 6).r;
  const r6Self = runCase(c6, { essMode: 'self' }).r;
  const fbDiff6 = maxObjDiff(r6Smart, r6Self);
  const fbOk6 = fbDiff6 === 0 && r6Smart.essSmart === undefined;

  const c5 = cases.find(x => x.smartCase === 5);
  const r5Smart = simResults.find(x => x.c.smartCase === 5).r;
  const r5Self = runCase(c5, { essMode: 'self' }).r;
  const fbDiff5 = Math.max(maxObjDiff(r5Smart.years, r5Self.years), maxObjDiff(r5Smart.kpi, r5Self.kpi));
  const fbOk5 = fbDiff5 === 0 && r5Smart.essSmart && r5Smart.essSmart.note === 'net' && r5Smart.essSmart.smart === r5Smart.essSmart.self;

  if (!fbOk6 || !fbOk5) failed = true;
  log('## 7. 대체 경로 검증 (비-TOU 및 월 상계)');
  log(`- 케이스 6 (\`kr_prog\`, \`smart\` vs \`self\`): 최대 절대 차이 **${fbDiff6}**, \`essSmart\` 미생성: ${r6Smart.essSmart === undefined} → ${fbOk6 ? '**PASS**' : '**FAIL**'}`);
  log(`- 케이스 5 (\`kr_tou · net\`, \`smart\` vs \`self\`): \`years·kpi\` 최대 절대 차이 **${fbDiff5}**, \`essSmart.note='net'\`: ${r5Smart.essSmart && r5Smart.essSmart.note === 'net'} → ${fbOk5 ? '**PASS**' : '**FAIL**'}`);
  log('');

  // 8. 속도 + 격자 수렴 (20 / 40 / 80)
  log('## 8. 실행 속도 (Node.js `simulate` 소요 시간)');
  log('| # | 키 | 지역 | 요금제 | ESS 모드 | 소요 시간 (ms) |');
  log('|---|---|---|---|---|---|');
  let slowSmart = false;
  for (const item of simResults) {
    const c = item.c;
    const mode = c.offGrid ? `${c.essMode || 'self'}(오프그리드)` : (c.essMode || 'self');
    if (c.smartCase && c.smartCase <= 4 && item.ms > 3000) slowSmart = true;
    log(`| ${item.idx} | ${c.key} | ${c.region || 'kr_central'} | ${c.tariff} | ${mode} | ${item.ms} |`);
  }
  log('');
  if (slowSmart) {
    log('### 속도 참고: `ESS_DP_LEVELS = 20` 비교 (3,000ms 초과 케이스 발생)');
    log('| 케이스 | 40단계 (ms) | 20단계 (ms) | 40단계 smart 비용 | 20단계 smart 비용 | 비용 차이 |');
    log('|---|---|---|---|---|---|');
    for (const item of smart14) {
      const r20 = runCase(item.c, { essDpLevels: 20 });
      const c40 = item.r.essSmart.smart, c20 = r20.r.essSmart.smart;
      log(`| smart ${item.c.smartCase} | ${item.ms} | ${r20.ms} | ${fmtWon(c40)} | ${fmtWon(c20)} | ${fmtWon(c20 - c40)} |`);
    }
    log('');
  }
  log('### 격자 수별 수렴 확인 (`ESS_DP_LEVELS` 20 / 40 / 80, 케이스 1 · 3 `smartPerfect`)');
  log('| 케이스 | 20단계 비용 (ms) | 40단계 비용 (ms) | 80단계 비용 (ms) | 40 vs 80 차이 (%) | 비고 |');
  log('|---|---|---|---|---|---|');
  for (const sc of [1, 3]) {
    const c = cases.find(x => x.smartCase === sc);
    const r20 = runCase(c, { essForecast: 'perfect', essDpLevels: 20 });
    const r40 = runCase(c, { essForecast: 'perfect', essDpLevels: 40 });
    const r80 = runCase(c, { essForecast: 'perfect', essDpLevels: 80 });
    const c20 = r20.r.essSmart.smartPerfect, c40 = r40.r.essSmart.smartPerfect, c80 = r80.r.essSmart.smartPerfect;
    const pctDiff = Math.abs(c40 - c80) / Math.max(1, Math.abs(c80)) * 100;
    const flag = pctDiff > 0.2 ? '⚠ 0.2% 초과' : '수렴 (< 0.2%)';
    log(`| smart ${sc} | ${fmtWon(c20)} (${r20.ms}ms) | ${fmtWon(c40)} (${r40.ms}ms) | ${fmtWon(c80)} (${r80.ms}ms) | ${pctDiff.toFixed(3)}% | ${flag} |`);
  }
  log('');

  // 9. 효과 요약 표
  log('## 9. 효과 요약 (케이스 1~5, 1년 차 정상 상태 전기 비용)');
  log('| 케이스 | 지역 · 요금제 · 매전 · 예측 | self | rule | smart | smartPerfect | min(self, rule) 대비 smart 절감 |');
  log('|---|---|---|---|---|---|---|');
  for (const item of smart15) {
    const { c, r } = item;
    const es = r.essSmart;
    const base = Math.min(es.self, es.rule);
    const save = base - es.smart;
    const pctS = Math.abs(base) > 1e-6 ? (save / Math.abs(base) * 100) : 0;
    const fcDesc = c.essForecast === 'noisy' ? `noisy σ${c.essFcSigma}` : c.essForecast;
    const saveStr = es.note === 'net'
      ? '0원 (0.0%, 월 상계 자가소비 동일)'
      : `${save >= 0 ? '' : '-'}${fmtWon(Math.abs(save))} (${save >= 0 ? '-' : '+'}${Math.abs(pctS).toFixed(1)}%)`;
    log(`| smart ${c.smartCase} | ${c.region || 'kr_central'} · ${c.tariff} · ${c.exportMode} · ${fcDesc}${c.gridCharge ? ' · 계통충전' : ''} | ${fmtWon(es.self)} | ${fmtWon(es.rule)} | ${fmtWon(es.smart)} | ${fmtWon(es.smartPerfect)} | ${saveStr} |`);
  }

  const outPath = path.join(ROOT, 'docs', '수정6_ESS스마트운전_검증.md');
  fs.writeFileSync(outPath, lines.join('\r\n') + '\r\n', 'utf8');
  console.log('\n보고서 저장:', outPath);
  if (failed) {
    console.error('검증 실패(멈춤 조건 해당)!');
    process.exit(1);
  }
}

runAll();
