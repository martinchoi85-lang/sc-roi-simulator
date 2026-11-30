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

function maxTypedDiff(a, b) {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > m) m = d;
  }
  return m;
}

function fmtWon(v) {
  return Math.round(v).toLocaleString('ko-KR') + '원';
}

function caseLabel(i, c) {
  if (i < 21) return `기존 ${i + 1}`;
  return `smart ${c.smartCase}`;
}

function runAll() {
  const lines = [];
  const log = s => { lines.push(s); console.log(s); };
  let failed = false;

  log('# 수정 6-2: HEMS 기능 정리 · ESS 스마트 운전 보완 · 속도 검증 보고서');
  log('');
  log(`- 실행 시각: ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`);
  log(`- 실행 환경: Node ${process.version}, ${os.cpus()[0].model}`);
  log(`- 시나리오 수: 기존 21개 + smart 8개 = 총 ${cases.length}개`);
  log('');

  E.resetMemo();
  const jsOut = [];
  const simResults = [];
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const res = runCase(c);
    const r = res.r;
    simResults.push({ idx: i, label: caseLabel(i, c), c, ...res });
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
  const memoAfter29 = { hits: E.MEMO_STATS.hits, misses: E.MEMO_STATS.misses };

  // 1. 회귀 (기존 1~21 + smart 1~5 = 인덱스 0..25)
  const beforePath = path.join(os.tmpdir(), 'js_before62.json');
  if (!fs.existsSync(beforePath)) {
    throw new Error(`기준 출력 파일 없음: ${beforePath}`);
  }
  const jsBefore = JSON.parse(fs.readFileSync(beforePath, 'utf8'));
  let regWorst = 0;
  const regBad = [];
  for (let i = 0; i < 26; i++) {
    const d = maxObjDiff(jsOut[i], jsBefore[i]);
    if (d > regWorst) regWorst = d;
    if (d !== 0) regBad.push({ label: caseLabel(i, cases[i]), d });
  }
  const regPass = regWorst === 0;
  if (!regPass) failed = true;
  log('## 1. 회귀 검증 (기존 1~21 + smart 1~5)');
  log(`- 기준 파일: \`%TEMP%\\js_before62.json\` (총 26개, smart 6은 대기 전환으로 의도적 변경)`);
  log(`- 최대 절대 차이: **${regWorst}** → ${regPass ? '**PASS**' : '**FAIL**'}`);
  if (regBad.length) regBad.forEach(x => log(`  - 불일치: ${x.label} (차이 ${x.d})`));
  log('');

  // 2. smart 6 (kr_prog·net) & smart 7 (ladwp_r1a·net) 대기 판정
  log('## 2. 월 상계 비TOU 대기 판정 (smart 6 · smart 7)');
  log('| 케이스 | 지역 · 요금제 | 시간별 수전 최대 차이 (vs ESS 0) | 시간별 역송 최대 차이 (vs ESS 0) | self 비용 | smart(대기) 비용 | self 자립률 → 대기 자립률 | 판정 |');
  log('|---|---|---|---|---|---|---|---|');
  for (const sc of [6, 7]) {
    const item = simResults.find(x => x.c.smartCase === sc);
    const rSmart = item.r;
    const rZero = runCase(item.c, { essN: 0, essMode: 'self' }).r;
    const impDiff = maxTypedDiff(rSmart.y1.hourImp, rZero.y1.hourImp);
    const expDiff = maxTypedDiff(rSmart.y1.hourExp, rZero.y1.hourExp);
    const es = rSmart.essSmart;
    const ok = impDiff === 0 && expDiff === 0 && es && es.note === 'net-idle' && es.smart <= es.self + 1e-9;
    if (!ok) failed = true;
    const ss0 = (es.selfSuff.self * 100).toFixed(1) + '%';
    const ss1 = (es.selfSuff.smart * 100).toFixed(1) + '%';
    log(`| smart ${sc} | ${item.c.region || 'kr_central'} · ${item.c.tariff} | ${impDiff} | ${expDiff} | ${fmtWon(es.self)} | ${fmtWon(es.smart)} | ${ss0} → ${ss1} | ${ok ? 'PASS' : 'FAIL'} |`);
  }
  log('');

  // 3. smart 8 (vdo_jemena_flat·fit·smart) -> self 동일
  const item8 = simResults.find(x => x.c.smartCase === 8);
  const r8Self = runCase(item8.c, { essMode: 'self' }).r;
  const diff8 = Math.max(maxObjDiff(item8.r.years, r8Self.years), maxObjDiff(item8.r.kpi, r8Self.kpi));
  const ok8 = diff8 === 0 && item8.r.essSmart && item8.r.essSmart.note === 'self' && item8.r.essSmart.smart === item8.r.essSmart.self;
  if (!ok8) failed = true;
  log('## 3. 비TOU 비-월상계 대체 경로 검증 (smart 8: vdo_jemena_flat · fit)');
  log(`- \`essMode: 'smart'\` vs \`essMode: 'self'\` 최대 절대 차이: **${diff8}**, \`essSmart.note='self'\`: ${item8.r.essSmart && item8.r.essSmart.note === 'self'} → ${ok8 ? '**PASS**' : '**FAIL**'}`);
  log('');

  // 4. 교차검증 (29개 전체 reference.py)
  const afterPath = path.join(os.tmpdir(), 'js_v62_check.json');
  fs.writeFileSync(afterPath, JSON.stringify(jsOut));
  const pyOut = execFileSync('python', [path.join(__dirname, 'reference.py'), afterPath], { encoding: 'utf8', shell: true });
  const pyLines = pyOut.trim().split(/\r?\n/);
  const diffLines = pyLines.filter(l => /^(DIFF|KPI DIFF|SMART DIFF|SMART SS DIFF)\b/.test(l));
  const worstLine = pyLines.find(l => l.startsWith('최대 절대 차이')) || '';
  const pyWorst = parseFloat(worstLine.replace('최대 절대 차이', '').trim());
  const pyPass = diffLines.length === 0 && Number.isFinite(pyWorst) && pyWorst < 1e-3;
  if (!pyPass) failed = true;
  log('## 4. JS vs Python 교차검증 (29개 전체)');
  log(`- 최대 절대 차이: **${pyWorst}** (< 1e-3 기준 → ${pyPass ? '**PASS**' : '**FAIL**'})`);
  if (diffLines.length > 0) diffLines.forEach(l => log(`  - ${l}`));
  log('');

  // 5. 속도 표 & 메모이즈 통계
  log('## 5. 실행 속도 비교 (수정 6-1 vs 수정 6-2, Node.js `simulate`)');
  log(`- 29개 전체 실행 시 메모이즈 캐시: **적중 ${memoAfter29.hits}회** / **미스 ${memoAfter29.misses}회**`);
  log(`- \`essSmart.smart\` 재사용 근거: \`simulate()\`의 1년 차는 \`pvAge = 0, essAge = 0\`으로 1년 차 조건(\`pv0\`, \`ess1\`)과 같고, 시작 \`soc\`도 \`dispatchYear(..., 0, opt).soc\`와 같으며, \`Y1.billVarSteady\` 계산 시 \`stW = { carry: 0 }\`로 \`annualElecBill\`을 2회 호출해 구한 \`bS.bill - bS.exportIncome\`은 \`yearCost(loadA, pv0, ess1, opt, P)\`와 정의 및 연산 순서가 완전히 일치하므로 재사용함.`);
  log('');
  log('| 케이스 | 지역 · 요금제 | ESS 모드 | 수정 6-1 (ms) | 수정 6-2 (ms) | 변화 |');
  log('|---|---|---|---|---|---|');
  let maxSmartMs = 0;
  for (let i = 0; i < simResults.length; i++) {
    const it = simResults[i];
    const prevMs = i < jsBefore.length ? jsBefore[i].ms : null;
    const diffStr = prevMs !== null ? `${it.ms - prevMs >= 0 ? '+' : ''}${it.ms - prevMs}ms` : '신규';
    const c = it.c;
    if (c.smartCase && c.smartCase <= 5 && it.ms > maxSmartMs) maxSmartMs = it.ms;
    log(`| ${it.label} | ${c.region || 'kr_central'} · ${c.tariff} | ${c.offGrid ? `${c.essMode || 'self'}(오프그리드)` : (c.essMode || 'self')} | ${prevMs !== null ? prevMs : '-'} | ${it.ms} | ${diffStr} |`);
  }
  log('');
  if (maxSmartMs > 3000) {
    log('### 속도 참고: smart 케이스 중 3,000ms 초과 발생 — 대안 파라미터 비교 (알고리즘은 기본값 유지)');
    log('| 케이스 | 기본(40격자·48h) ms | 비용 | 30격자·48h ms | 비용 차이 | 40격자·36h ms | 비용 차이 |');
    log('|---|---|---|---|---|---|---|');
    for (const sc of [1, 2, 3, 4]) {
      const it = simResults.find(x => x.c.smartCase === sc);
      const r30 = runCase(it.c, { essDpLevels: 30 });
      const r36 = runCase(it.c, { essDpHorizon: 36 });
      const b = it.r.essSmart.smart;
      log(`| smart ${sc} | ${it.ms} | ${fmtWon(b)} | ${r30.ms} | ${fmtWon(r30.r.essSmart.smart - b)} | ${r36.ms} | ${fmtWon(r36.r.essSmart.smart - b)} |`);
    }
    log('');
  }

  // 6. 화면 확인 요약 (실제 DOM/CSS/스크린샷 여부는 실행 후 보완 가능)
  const defJs = fs.readFileSync(path.join(ROOT, 'web', 'defaults.js'), 'utf8');
  const idxHtml = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(ROOT, 'web', 'style.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const checksUi = [
    ['ESS 버튼 라벨 축약 및 줄바꿈 허용', appJs.includes("['self', '자가소비'], ['tou', 'TOU 규칙'], ['smart', 'HEMS 스마트']") && styleCss.includes('white-space:normal;line-height:1.2')],
    ['HEMS 적용 꺼짐 시 HEMS 스마트 비활성 + 툴팁', appJs.includes("smBtn.disabled = !S.hemsOn") && appJs.includes('HEMS 적용을 켜야 선택할 수 있습니다')],
    ['비TOU 요금제에서 ESS 운전 행 표시 및 2버튼 제한', appJs.includes("$('#essModeRow').style.display = !OFFG() && hasEss ? '' : 'none'") && appJs.includes("if (touBtn) touBtn.style.display = isTou ? '' : 'none'")],
    ['피드백 절감 라벨 분리 및 기본값 0/0/0', defJs.includes('hemsWinter: 0, hemsSummer: 0, hemsMid: 0') && idxHtml.includes('에너지 사용 피드백 절감 (가정)')],
    ['스마트 카드 5절 툴팁 문구 반영 및 상한 지연 계산 버튼', appJs.includes('일 PV 예측 오차 σ 10%만으로도') && appJs.includes('id="smartPerfBtn"')],
  ];
  log('## 6. 화면 정적 점검');
  for (const [nm, ok] of checksUi) {
    if (!ok) failed = true;
    log(`- ${nm}: ${ok ? '**PASS**' : '**FAIL**'}`);
  }

  const outPath = path.join(ROOT, 'docs', '수정6-2_검증.md');
  fs.writeFileSync(outPath, lines.join('\r\n') + '\r\n', 'utf8');
  console.log('\n보고서 저장:', outPath);
  if (failed) {
    console.error('검증 실패(멈춤 조건 해당)!');
    process.exit(1);
  }
}

runAll();

