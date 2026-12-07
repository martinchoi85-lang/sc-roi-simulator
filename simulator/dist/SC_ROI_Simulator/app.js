/* SC ROI Simulator — UI */
(function () {
  'use strict';
  const E = window.SCEngine, D = window.SCDEF, AVAIL = window.SCREGIONS || {};
  const $ = s => document.querySelector(s), $$ = s => Array.from(document.querySelectorAll(s));
  const COL = { s1: '#2a78d6', s2: '#eb6834', s3: '#1baf7a', s4: '#eda100', s5: '#e87ba4', s6: '#008300', s7: '#6250d6', s8: '#e34948', grid: '#eef0f2', axis: '#9aa1ab', txt: '#5c6370', ink: '#1f2328' };
  const SEQ = ['#f4f8fd', '#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'];
  const MON = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'];

  // ---------------- 상태 ----------------
  const S = Object.assign({}, D.init);
  const COST = {}; D.costFields.forEach(f => { if (f[0] !== 'g' && f[0] !== 'ref') COST[f[0]] = f[2]; });
  const TARIFF = JSON.parse(JSON.stringify(D.tariffs));
  const conf = { l1: null, l2: null, l3: null };   // 확정 시점 입력 스냅샷(JSON)
  let combo = null, L1 = null, META = {}, R2 = null, R3 = null, selDay = 17;
  const DATA = { meta: {}, raw: {} };
  window.SCDATA = { meta: m => { DATA.meta[m.region] = m; }, add: (r, b) => { DATA.raw[r.key] = [r, b]; } };

  // ---------------- 유틸 ----------------
  const num = v => { const x = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return isFinite(x) ? x : 0; };
  const f0 = v => { const r = Math.round(v); return (r === 0 ? 0 : r).toLocaleString('ko-KR'); };
  const f1 = v => (Math.round(v * 10) / 10).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const pct = v => (v * 100).toFixed(0) + '%';
  function cur() { const c = $('#curSel').value; const fx = c === 'USD' ? num($('#fxUSD').value) : c === 'AUD' ? num($('#fxAUD').value) : 1; return { c, fx: fx > 0 ? fx : 1 }; }
  function money(krw, short) { // short: KPI용
    const { c, fx } = cur();
    if (c === 'KRW') return short ? [f0(krw / 1e4), '만 원'] : f0(krw / 1e4);
    const v = krw / fx; return short ? [f0(v), c] : f0(v);
  }
  const unitLabel = () => { const { c } = cur(); return c === 'KRW' ? '만 원' : c; };
  function loadScript(src) { return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('불러오기 실패: ' + src)); document.head.appendChild(s); }); }
  const snap1 = () => JSON.stringify([S.house, S.occ, S.rate, S.region, S.awhp]);
  const snap2 = () => JSON.stringify([S.pvN, S.essN, S.pvDeg, S.essDeg, S.pvRepl, S.essRepl, S.awhpLife, S.invLife, S.hemsOn, S.hemsWinter, S.hemsSummer, S.hemsMid, S.hemsInclude, S.hemsShift, S.hemsDhwCap, COST]);
  const KWH_PER_KG = 12.861; // 데이터의 가스 소비는 LPG kg 기준으로 저장(순발열량 46.3MJ/kg) → 연료 열량 kWh로 표시
  const GAS_UNITS = { kwh: ['원/kWh (열량)', 1], kg: ['원/kg (LPG)', 12.861], m3: ['원/m³ (도시가스, 약 10.8kWh/m³)', 10.8] };
  const gasPerKwh = () => S.gasPrice / GAS_UNITS[S.gasUnit][1];
  const snap3 = () => JSON.stringify([$('#fxUSD').value, $('#fxAUD').value, S.tariff, S.exportMode, S.fitPrice, S.touExportPct, S.sunlightRatio, S.netAnnualSettle, S.netCashPrice, S.essMode, S.essForecast, S.essFcSigma, S.gridCharge, S.escE, S.escG, S.gasPrice, S.gasUnit, S.omPct, S.years, TARIFF, S.offGrid]);
  const region = () => D.regions.find(r => r.id === S.region);
  const houseKey = h => D.houses.find(x => x[0] === h)[1];

  // ---------------- 입력 UI 생성 ----------------
  function seg(el, opts, get, set) {
    el.innerHTML = opts.map(o => `<button data-v="${o[0]}" ${o[2] ? 'disabled title="' + o[2] + '"' : ''}>${o[1]}</button>`).join('');
    const paint = () => el.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === String(get())));
    el.addEventListener('click', e => { const b = e.target.closest('button'); if (!b || b.disabled) return; set(b.dataset.v); paint(); changed(); });
    paint(); el._paint = paint;
  }
  function buildInputs() {
    seg($('[data-k=house]'), D.houses.map(h => [h[0], h[2]]), () => S.house, v => S.house = v);
    seg($('[data-k=occ]'), [[1, '1인'], [2, '2인'], [3, '3인'], [4, '4인']], () => S.occ, v => S.occ = +v);
    seg($('[data-k=rate]'), D.rates.map(r => [r, Math.round(r * 100) + '%']), () => S.rate, v => S.rate = +v);
    seg($('[data-k=awhp]'), [['false', '가스보일러 유지'], ['true', 'AWHP 도입']], () => S.awhp, v => S.awhp = v === 'true');
    $('#region').innerHTML = D.regions.map(r => { const ok = AVAIL[r.id]; return `<option value="${r.id}" ${ok ? '' : 'disabled'}>${r.label}${ok ? '' : ' — ' + (r.pending || '준비 중')}</option>`; }).join('');
    $('#region').value = S.region; $('#region').onchange = e => { const prev = region().country; S.region = e.target.value; const c = region().country; if (c !== prev) { const d = D.countryDefaults[c]; S.tariff = d.tariff; S.exportMode = d.exportMode; S.fitPrice = d.fitPrice; $('[data-k=fitPrice]').value = S.fitPrice; } paintL3(); changed(); };
    $$('.stepper').forEach(el => {
      const k = el.dataset.k, mn = +el.dataset.min, mx = +el.dataset.max;
      el.innerHTML = `<button data-d="-1">−</button><input type="text" value="${S[k]}"><button data-d="1">+</button><span class="u"></span>`;
      const inp = el.querySelector('input'), u = el.querySelector('.u');
      const paint = () => { inp.value = S[k]; u.textContent = k === 'pvN' ? `= ${(S[k] * D.fixed.pvModW / 1000).toFixed(1)} kW` : `= ${S[k] * D.fixed.essModKwh} kWh`; };
      el.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S[k] = Math.max(mn, Math.min(mx, S[k] + +b.dataset.d)); paint(); if (k === 'essN') paintL3(); changed(); });
      inp.addEventListener('change', () => { S[k] = Math.max(mn, Math.min(mx, Math.round(num(inp.value)))); paint(); if (k === 'essN') paintL3(); changed(); });
      paint();
    });
    $$('.slider').forEach(el => {
      const k = el.dataset.k;
      el.innerHTML = `<input type="range" min="${el.dataset.min}" max="${el.dataset.max}" step="${el.dataset.step}" value="${S[k]}"><input type="text" value="${S[k]}"><span class="u">${el.dataset.unit}</span>`;
      const r = el.querySelector('[type=range]'), t = el.querySelector('[type=text]');
      r.addEventListener('input', () => { S[k] = +r.value; t.value = r.value; changed(); });
      t.addEventListener('change', () => { let v = num(t.value); v = Math.max(+el.dataset.min, Math.min(+el.dataset.max, v)); S[k] = v; t.value = v; r.value = v; changed(); });
    });
    $$('select.life').forEach(el => {
      const k = el.dataset.k;
      el.innerHTML = D.lifeOptions.map(y => `<option value="${y}">${y ? y + '년 후 교체' : '고장 없음 (교체 안 함)'}</option>`).join('');
      el.value = S[k]; el.onchange = () => { S[k] = +el.value; changed(); };
    });
    $$('input[type=checkbox][data-k]').forEach(el => { const k = el.dataset.k; el.checked = !!S[k]; el.onchange = () => { S[k] = el.checked; paintHems(); changed(); }; });
    $$('input[type=text][data-k]').forEach(el => { const k = el.dataset.k; if (el.closest('.slider') || el.closest('.stepper')) return; el.value = S[k]; el.onchange = () => { S[k] = num(el.value); el.value = S[k]; changed(); }; });
    // 단가·보조금
    $('#costGrid').innerHTML = D.costFields.map(f => f[0] === 'g' ? `<div class="gh">${f[1]}</div>` : f[0] === 'ref' ? '<div class="subref" id="subRef"></div>' :
      `<label title="${f[4]}">${f[1]}</label><input type="text" data-c="${f[0]}" value="${(+f[2]).toLocaleString('ko-KR')}" title="${f[4]}">`).join('');
    renderSubRef();
    $$('#costGrid input').forEach(el => el.onchange = () => { COST[el.dataset.c] = num(el.value); el.value = COST[el.dataset.c].toLocaleString('ko-KR'); changed(); });
    // 요금제
    $('#tariffSel').onchange = e => { S.tariff = e.target.value; const T = TARIFF[S.tariff]; if (T.exportDefault) S.exportMode = T.exportDefault; if (T.type !== 'tou' && S.exportMode === 'tou') S.exportMode = 'net'; paintL3(); changed(); };
    seg($('[data-k=exportMode]'), [['net', '월 상계'], ['fit', 'FIT'], ['tou', 'TOU'], ['sunlight', '햇빛소득(미확정)'], ['none', '매전 없음']], () => S.exportMode, v => { S.exportMode = v; paintL3(); });
    seg($('[data-k=netAnnualSettle]'), [['rollover', '이월 유지'], ['cash', '1주년 현금 정산']], () => S.netAnnualSettle || 'rollover', v => { S.netAnnualSettle = v; paintL3(); });
    $('[data-k=exportMode] [data-v=net]').setAttribute('data-tip', TIPS.net);
    $$('[data-tipref]').forEach(el => el.setAttribute('data-tip', TIPS[el.dataset.tipref]));
    seg($('[data-k=essMode]'), [['self', '자가소비'], ['tou', 'TOU 규칙'], ['smart', 'HEMS 스마트']], () => (!S.hemsOn && S.essMode === 'smart') ? 'self' : S.essMode, v => { S.essMode = v; paintL3(); });
    seg($('[data-k=essForecast]'), [['perfect', '완벽(상한)'], ['noisy', '예측 오차'], ['persist', '전날 그대로']], () => S.essForecast, v => { S.essForecast = v; paintL3(); });
    seg($('[data-k=offGrid]'), [['grid', '연결'], ['off', '미연결 (오프그리드)']], () => S.offGrid || 'grid', v => { S.offGrid = v; paintL3(); });
    const gu = $('#gasUnit'); gu.innerHTML = Object.entries(GAS_UNITS).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join(''); gu.value = S.gasUnit;
    gu.onchange = () => { const perKwh = gasPerKwh(); S.gasUnit = gu.value; S.gasPrice = Math.round(perKwh * GAS_UNITS[S.gasUnit][1] * 100) / 100; $('[data-k=gasPrice]').value = S.gasPrice; changed(); };
    paintHems(); paintL3();
    $$('[data-yr]').forEach(r => r.addEventListener('input', () => { S.chartYear = +r.value; renderMonthly(); }));
    $('#tariffSel2').onchange = e => { const t = $('#tariffSel'); t.value = e.target.value; t.dispatchEvent(new Event('change')); };
    ['#curSel', '#fxUSD', '#fxAUD'].forEach(s => $(s).addEventListener('change', () => { $('#fxUSD').value = num($('#fxUSD').value).toLocaleString('ko-KR'); $('#fxAUD').value = num($('#fxAUD').value).toLocaleString('ko-KR'); changed(); }));
  }
  const REF_LV = { V: ['공식 원문 확인', 'ok'], U: ['언론·업계 보도', 'u'], N: ['확인 안 됨', 'n'] };
  function subRefRows() { const R = D.subsidyRef, reg = region(); return (reg.country === 'KR' ? R._kr_pv : []).concat(R[reg.id] || []); }
  function subRefHTML(rows, full) {
    return rows.map(([k, v, lv, src]) => `<div class="sr"><b>${k}</b> ${v} <span class="lv ${REF_LV[lv][1]}">${REF_LV[lv][0]}</span>${src && full ? `<div class="src">${src}</div>` : ''}</div>`).join('');
  }
  function renderSubRef() {
    const el = $('#subRef'); if (!el) return;
    el.innerHTML = `<details><summary>${region().label} 보조금 참고 (2026-11 기준, 현지 통화)</summary>${subRefHTML(subRefRows(), true)}<div class="src">참고용입니다. 금액은 위 입력칸에 직접 넣으세요(원). 자격·예산 소진 여부는 신청 시점에 다시 확인.</div></details>`;
  }
  const OFFG = () => S.offGrid === 'off';
  function paintHems() { $('#hemsBox').classList.toggle('off', !S.hemsOn); paintL3(); }
  const CUR_LABEL = { KRW: '원', USD: 'USD', AUD: 'AUD' };
  const qEditor = (t, cu) => `<div class="inl" style="margin-top:4px">분기 조정요금(IRCA·VEA, ${cu}/kWh) ${['1~3월', '4~6월', '7~9월', '10~12월'].map((q, i) => `${q} <input type="text" data-q="${i}" value="${t.addVarQ[i]}" style="width:56px">`).join(' ')}</div>`;
  function paintL3() {
    const reg = region();
    $('#tariffSel').innerHTML = Object.entries(TARIFF).filter(([, t]) => t.country === reg.country).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join('');
    if (!TARIFF[S.tariff] || TARIFF[S.tariff].country !== reg.country) S.tariff = D.countryDefaults[reg.country].tariff;
    $('#tariffSel').value = S.tariff;
    const t2 = $('#tariffSel2'); if (t2) { t2.innerHTML = $('#tariffSel').innerHTML; t2.value = S.tariff; }
    const T = TARIFF[S.tariff], isTou = T.type === 'tou', isKR = reg.country === 'KR', cu = CUR_LABEL[T.currency || 'KRW'];
    const eb = $('[data-k=exportMode]'); eb.querySelector('[data-v=tou]').disabled = !isTou;
    eb.querySelector('[data-v=tou]').title = isTou ? '' : '시간대 단가가 없는 요금제에는 TOU 매전을 쓸 수 없습니다';
    const sunBtn = eb.querySelector('[data-v=sunlight]');
    if (sunBtn) sunBtn.style.display = isKR ? '' : 'none';
    if (!isKR && S.exportMode === 'sunlight') S.exportMode = D.countryDefaults[reg.country].exportMode;
    if (!isTou && S.exportMode === 'tou') S.exportMode = 'net';
    eb._paint();
    $('[data-k=netAnnualSettle]')._paint && $('[data-k=netAnnualSettle]')._paint();
    $('#fitUnit').textContent = cu + '/kWh';
    $('#fitRow').style.display = S.exportMode === 'fit' ? '' : 'none';
    $('#touExpRow').style.display = S.exportMode === 'tou' ? '' : 'none';
    $('#sunlightRow').style.display = isKR && S.exportMode === 'sunlight' ? '' : 'none';
    $('#sunlightNoteRow').style.display = isKR && S.exportMode === 'sunlight' ? '' : 'none';
    $('#netSettleRow').style.display = isKR && S.exportMode === 'net' ? '' : 'none';
    $('#netCashRow').style.display = isKR && S.exportMode === 'net' && S.netAnnualSettle === 'cash' ? '' : 'none';
    $('#noneRow').style.display = S.exportMode === 'none' && !OFFG() ? '' : 'none';
    $('#offRow').style.display = OFFG() ? '' : 'none'; $('#expRow').style.display = '';
    ['#expRow', '#fitRow', '#touExpRow', '#sunlightRow', '#sunlightNoteRow', '#netSettleRow', '#netCashRow', '#noneRow', '#essModeRow', '#essFcRow', '#essSigmaRow', '#gridChgRow'].forEach(s => { if (OFFG()) $(s).style.display = 'none'; });
    const hasEss = S.essN >= 1;
    const emSeg = $('[data-k=essMode]');
    const touBtn = emSeg.querySelector('[data-v=tou]'), smBtn = emSeg.querySelector('[data-v=smart]');
    if (touBtn) touBtn.style.display = isTou ? '' : 'none';
    if (!isTou && S.essMode === 'tou') S.essMode = 'self';
    if (smBtn) { smBtn.disabled = !S.hemsOn; smBtn.title = S.hemsOn ? '' : 'HEMS 적용을 켜야 선택할 수 있습니다'; }
    const effMode = (!S.hemsOn && S.essMode === 'smart') ? 'self' : S.essMode;
    const smartDP = !OFFG() && hasEss && isTou && S.exportMode !== 'net' && effMode === 'smart';
    $('#essModeRow').style.display = !OFFG() && hasEss ? '' : 'none';
    $('#essFcRow').style.display = smartDP ? '' : 'none';
    $('#essSigmaRow').style.display = smartDP && S.essForecast === 'noisy' ? '' : 'none';
    $('#gridChgRow').style.display = !OFFG() && hasEss && isTou && (effMode === 'tou' || (effMode === 'smart' && S.exportMode !== 'net')) ? '' : 'none';
    emSeg._paint && emSeg._paint();
    $('[data-k=essForecast]')._paint && $('[data-k=essForecast]')._paint();
    $('#gasHint').textContent = reg.country === 'KR' ? '' : '현지 가스 단가를 입력하세요(기본값은 한국 LPG 환산값).';
    const box = $('#touBox'); box.classList.toggle('show', T.type !== 'kr_prog');
    const inp = (attr, v, w) => `<input type="text" ${attr} value="${v}"${w ? ` style="width:${w}px"` : ''}>`;
    let h = '';
    if (T.type === 'tou') {
      const t = T.tou, sn = t.seasonNames || ['간절기', '하절기', '동절기'], pn = t.periodNames || ['경부하', '중간', '최대'], nP = E.touNP(t), ks = [...Array(nP).keys()];
      const pc = nP <= 3 ? ['#cde2fb', '#6da7ec', '#184f95'] : ['#e8f1fc', '#9ec5f4', '#3987e5', '#0d366b', '#061f3f'], iw = nP > 3 ? 50 : 0;
      const hrsRow = (lab, arr) => `<div class="hrs"><b style="font-weight:500">${lab}</b>${arr.map((k, hh) => `<span style="background:${pc[k]}" title="${hh}시 ${pn[k]}"></span>`).join('')}</div>`;
      h = `<table><tr><th>${cu}/kWh</th>${pn.map(p => `<th>${p}</th>`).join('')}</tr>` +
        sn.map((sname, i) => `<tr><th>${sname}</th>${ks.map(k => `<td>${inp(`data-ts="${i}" data-tp="${k}"`, t.rates[i][k] ?? '', iw)}</td>`).join('')}</tr>`).join('') + '</table>' +
        (t.cap ? `<div class="inl" style="margin-top:4px">${pn[t.cap.period]} 하루 한도 ${inp('data-cap="1"', t.cap.kwh, 44)} kWh · 초과분은 ${pn[t.cap.overPeriod]} 단가</div>` : '') +
        `<div class="inl" style="margin-top:4px">${t.krTax || T.currency === 'KRW' ? `기본요금 ${inp('data-f="baseFee"', t.baseFee)} 원/월` : `월 기본료 ${inp('data-f="baseFee"', t.baseFee, 52)} · 일 기본료 ${inp('data-f="dailyFee"', t.dailyFee, 52)}`}${t.addQ ? ` · 고정 조정요금 ${inp('data-f="addFixed"', t.addFixed, 60)}` : ` · kWh당 추가 ${inp('data-f="addPerKwh"', t.addPerKwh, 60)}`}</div>` + (t.addQ ? qEditor(t, cu) : '') +
        sn.map((sname, i) => { const sh = sname.replace(/\s*\(.*\)/, ''); return hrsRow(t.hoursWe ? sh + ' 평일' : sh, t.hours[i]) + (t.hoursWe ? hrsRow(sh + ' 주말', t.hoursWe[i]) : ''); }).join('') +
        `<div class="hrs"><b></b>${[...Array(24).keys()].map(hh => `<i style="font-size:9px;color:var(--muted);font-style:normal;text-align:center">${hh % 6 ? '' : hh}</i>`).join('')}</div>` +
        (T.country === 'KR' ? '<div class="warn">원/kWh 세전 단가. 시간대·배율은 2019년 한전 실증사업 일반형(하계 13~17시 2.3배, 동계 9~12시 1.7배)을 바탕으로 한 가정값. 한국 일반 가정에는 아직 전국 시행 요금표가 없음.</div>' : '');
    } else if (T.type === 'tiered') {
      const t = T.tiered;
      h = `<table><tr><th>${cu}/kWh</th><th>1구간 ~${inp('data-lim="0"', t.limits[0], 44)}</th><th>2구간 ~${inp('data-lim="1"', t.limits[1], 44)}</th><th>3구간</th></tr>` +
        t.seasonNames.map((sname, i) => `<tr><th>${sname}</th>${[0, 1, 2].map(k => `<td>${inp(`data-ts="${i}" data-tp="${k}"`, t.rates[i][k])}</td>`).join('')}</tr>`).join('') +
        `<tr><th>월 정액(구간별)</th>${[0, 1, 2].map(k => `<td>${inp(`data-pac="${k}"`, t.pac[k])}</td>`).join('')}</tr></table>` +
        `<div class="inl" style="margin-top:4px">최소요금 ${inp('data-f="minCharge"', t.minCharge, 44)} ${cu}/월 · 고정 조정요금(ECA·ESA·RCA) ${inp('data-f="addFixed"', t.addFixed, 60)} ${cu}/kWh</div>` + qEditor(t, cu);
    } else if (T.type === 'flat') {
      const t = T.flat;
      h = `<div class="inl">일 기본료 ${inp('data-f="dailyFee"', t.dailyFee, 60)} ${cu}/일 · 사용 단가 ${inp('data-f="rate"', t.rate, 60)} ${cu}/kWh</div>`;
    }
    if (T.src) h += `<div class="warn" style="color:var(--sub)">출처: ${T.src}${T.country === 'US' ? '. 세금(공공요금세·주 부과금 등) 제외' : ''}${T.country === 'AU' ? '. GST 포함. 매전(FiT)은 소매사가 정함 → 직접 입력' : ''}</div>`;
    box.innerHTML = h;
    const tt = T.tou || T.tiered || T.flat;
    box.querySelectorAll('input[data-ts]').forEach(el => el.onchange = () => { tt.rates[+el.dataset.ts][+el.dataset.tp] = num(el.value); changed(); });
    box.querySelectorAll('input[data-lim]').forEach(el => el.onchange = () => { tt.limits[+el.dataset.lim] = num(el.value); changed(); });
    box.querySelectorAll('input[data-pac]').forEach(el => el.onchange = () => { tt.pac[+el.dataset.pac] = num(el.value); changed(); });
    box.querySelectorAll('input[data-cap]').forEach(el => el.onchange = () => { tt.cap.kwh = num(el.value); changed(); });
    const syncAdd = () => { if (tt.addVarQ) tt.addQ = tt.addVarQ.map(v => (tt.addFixed || 0) + v); };
    box.querySelectorAll('input[data-f]').forEach(el => el.onchange = () => { tt[el.dataset.f] = num(el.value); syncAdd(); changed(); });
    box.querySelectorAll('input[data-q]').forEach(el => el.onchange = () => { tt.addVarQ[+el.dataset.q] = num(el.value); syncAdd(); changed(); });
    renderSubRef();
    // HEMS 계절 이름(남반구는 반대)
    const S_ = reg.hemi === 'S';
    const hw = $('#hemsBox [data-sea=win]'), hs = $('#hemsBox [data-sea=sum]');
    if (hw) hw.firstChild.textContent = S_ ? '동절기 6~8월' : '동절기 12~2월';
    if (hs) hs.firstChild.textContent = S_ ? '하절기 12~2월' : '하절기 6~8월';
  }

  // ---------------- 상태 표시 ----------------
  let _deb = null;
  let MINESS = null; // Zero Energy 최소 ESS 계산 결과(조건이 바뀌면 지움)
  function syncTwins() { // 같은 data-k 입력이 두 탭에 있을 때 화면 값을 맞춤
    $$('input[data-k]').forEach(el => {
      const k = el.dataset.k; if (!(k in S) || el.closest('.slider') || el.closest('.stepper')) return;
      if (el.type === 'checkbox') el.checked = !!S[k]; else if (el.type === 'text' && document.activeElement !== el) el.value = S[k];
    });
    paintHems();
  }
  function isSmartDP() {
    const T = TARIFF[S.tariff], eff = (!S.hemsOn && S.essMode === 'smart') ? 'self' : S.essMode;
    return !OFFG() && S.essN >= 1 && T && T.type === 'tou' && S.exportMode !== 'net' && eff === 'smart';
  }
  function changed() {
    syncTwins(); MINESS = null; clearTimeout(_deb);
    const smart = isSmartDP();
    _deb = setTimeout(() => {
      if (smart) {
        const n = $('#staleNote'); n.textContent = '계산 중…'; n.classList.add('show');
        setTimeout(() => { run(3).finally(() => { if (n.textContent === '계산 중…') n.classList.remove('show'); }); }, 0);
      } else {
        run(3);
      }
    }, smart ? 300 : 120);
  }

  // ---------------- 계산 ----------------
  async function confirm1() {
    const reg = S.region, key = `${houseKey(S.house)}_${S.occ}_${Math.round(S.rate * 100)}`;
    if (!DATA.meta[reg]) await loadScript(`data/${reg}/meta.js`);
    if (!DATA.raw[key] || DATA.raw[key][0].region !== reg) { await loadScript(`data/${reg}/c_${key}.js`); DATA.raw[key][0].region = reg; }
    META = DATA.meta[reg];
    combo = E.decodeCombo(META, ...DATA.raw[key]);
    L1 = E.level1(combo, S.awhp);
    conf.l1 = snap1();
  }
  function params() {
    const T = TARIFF[S.tariff], reg = region();
    const P = {
      pvN: S.pvN, essN: S.essN, pvModW: D.fixed.pvModW, essModKwh: D.fixed.essModKwh, pvDeg: S.pvDeg, essDeg: S.essDeg, pvRepl: S.pvRepl, essRepl: S.essRepl,
      awhpLife: S.awhpLife, invLife: S.invLife, essRte: COST.essRte, essCrate: COST.essCrate,
      hems: { on: S.hemsOn, winter: S.hemsWinter, summer: S.hemsSummer, mid: S.hemsMid, shift: S.hemsShift, dhwCap: S.hemsDhwCap }, hemi: reg.hemi,
      tariff: T, exportMode: S.exportMode, fitPrice: S.fitPrice, touExportRatio: S.touExportPct / 100,
      sunlightRatio: S.sunlightRatio, netAnnualSettle: S.netAnnualSettle, netCashPrice: S.netCashPrice,
      essMode: (S.essN < 1 || (!S.hemsOn && S.essMode === 'smart')) ? 'self' : S.essMode,
      essForecast: S.essForecast, essFcSigma: S.essFcSigma, gridCharge: S.gridCharge, skipSmartPerfect: true,
      escE: S.escE, escG: S.escG, gasPrice: gasPerKwh() * KWH_PER_KG, omPct: S.omPct, years: S.years,
      cost: Object.assign({}, COST, { hemsInclude: S.hemsInclude }), offGrid: OFFG(),
    };
    if (T.type === 'tou') P.touArr = E.touPriceArray(T.tou, reg.hemi);
    P.fx = T.currency === 'USD' ? num($('#fxUSD').value) : T.currency === 'AUD' ? num($('#fxAUD').value) : 1;
    return P;
  }
  async function run(level) {
    try {
      if (conf.l1 !== snap1()) await confirm1();
      if (!R3) level = 3; // 첫 화면은 전체 계산
      // 앞 단계를 확인하면, 뒤 단계 입력이 바뀌지 않은 경우에 한해 뒤 단계도 그대로 다시 계산(결과 일관성 유지)
      const do2 = level >= 2 || conf.l2 === snap2();
      const do3 = do2 && (level >= 3 || conf.l3 === snap3());
      if (do2) { R2 = E.level2(L1, META.pv1kw_kwh, params()); conf.l2 = snap2(); }
      if (do3) { R3 = E.simulate(L1, META.pv1kw_kwh, params()); conf.l3 = snap3(); }
      renderAll();
    } catch (err) { flash('오류: ' + err.message); console.error(err); }
  }

  // ---------------- SVG 차트 ----------------
  function axisTicks(mn, mx, n) {
    const span = mx - mn || 1, raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw))), st = [1, 2, 2.5, 5, 10].map(m => m * p).find(s => s >= raw) || raw;
    const a = Math.floor(mn / st + 1e-9) * st, out = []; let v = a; out.push(+v.toFixed(10)); while (v < mx - st * 1e-6) { v += st; out.push(+v.toFixed(10)); } return out;
  }
  function svg(w, h, body) { return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`; }
  const tipAttr = html => `data-tip="${html.replace(/"/g, '&quot;')}"`;
  const TIPS = {
    dhw: "<b>급탕 이동 상한 (HEMS 부하 이동)</b><br><b>옮기는 부하</b>: 세탁·식세기와 AWHP 급탕 재가열 두 가지뿐입니다. 난방·냉방·조리·조명 등은 옮기지 않습니다. 이 칸은 그중 <b>급탕</b>에만 걸리는 하루 최대 이동량(전기 kWh)이고, 세탁·식세기는 7~22시 시작·시간당 2.0kWh 한도만 둡니다.<br><b>이동 방법</b> (TOU 요금제일 때, 날마다): ① 그 시간 사용 중 PV로 못 채워 계통에서 받는 몫이 있는 가장 비싼 시간을 고르고 ② 같은 날 안의 더 싼 시간으로 옮깁니다(PV가 남는 시간은 매전 단가로 평가). 더 옮길 이득이 없을 때까지 반복하며, 급탕은 AWHP 압축기 최대 출력(3.91kW)을 넘지 않게 합니다. 끝으로 1년 전기 비용이 실제로 줄어드는 달에만 적용합니다(월 상계 크레딧이 남는 달 등은 제외).<br><b>상한을 두는 이유</b>: 급탕을 다른 시간에 데우려면 그사이 쓸 온수를 탱크에 미리 담아 두어야 합니다. 이 모델의 탱크(200L·55°C·재가열 폭 30%)가 추가로 담을 수 있는 열은 약 3kWh열, 전기로 약 1~1.5kWh라고 보고 기본값을 1.5kWh/일로 두었습니다(가정).<br><b>단순화한 이유</b>: 탱크 온도·난방·실내 온도는 1단계에서 15분 단위로 미리 계산해 둔 결과입니다. 브라우저에서는 '언제 쓰는지'만 옮길 수 있고, 옮긴 뒤의 탱크 온도·대기 손실이나 난방 예열(건물에 열 저장)은 다시 계산할 수 없습니다. 이를 정확히 반영하려면 HEMS 제어를 열 모델과 함께 사전계산 단계에서 다시 돌려야 하므로, 여기서는 탱크 용량을 상한으로 둔 근사를 썼습니다.",
    net: '<b>월 상계 (Net metering)</b><br>남는 PV 전기를 계통으로 보내면 kWh 그대로 기록되고, 나중에 받은 전기에서 1:1로 차감됩니다(잉여는 다음 달로 무기한 이월). 계통이 <b>손실 0%의 무료 저장 장치</b> 역할을 하는 셈입니다.<br>반면 ESS는 충전→방전 과정에서 약 10%를 잃습니다(왕복 효율 90%). 그래서 월 상계에서는 잉여를 ESS에 담을수록 상쇄할 kWh가 줄어 <b>전기요금이 오히려 늘 수 있습니다</b>.<br>예) 춘천 Core 72 3인 AWHP, PV 4.8kW · ESS 없음: 연간 역송이 수전보다 259kWh 많아 Zero Bill 달성 · ESS 10kWh 추가: 충·방전 손실 310kWh로 51kWh 부족, Zero Bill 미달(자립률은 26% → 71%).<br>월 상계에서 ESS의 가치는 요금보다 자립률·정전 대비에 있습니다. 매전 없음·낮은 FIT 단가·TOU 요금에서는 ESS가 요금 절감에도 기여합니다.',
  };
  const infoIcon = html => `<span class="ii" ${tipAttr(html)}>!</span>`;
  function ssTip(k) { // 에너지 자립률 KPI 설명(현재 값 포함)
    return '<b>에너지 자립률 (Self-sufficiency)</b><br>집에서 쓴 전기 중 그 시각에 PV(직접 또는 ESS 경유)로 채운 비율입니다. = 1 − 계통 수전 ÷ 전력 사용량. 태양광·ESS 분야에서 통용되는 자립률(Self-sufficiency rate, Autarky rate) 정의와 같습니다.<br>' +
      '<b>함께 보는 두 지표</b><br>· 자가소비율(Self-consumption) = 집에서 쓴 PV ÷ PV 발전량 — 분모가 사용량이 아니라 발전량입니다.<br>· 연간 발전 상쇄율 = PV 발전량 ÷ 전력 사용량 — 시간대를 따지지 않은 1년 총량 비교입니다.<br>' +
      '<b>Zero Bill과의 관계</b><br>월 상계에서는 낮에 보낸 전기가 밤·겨울에 받은 전기를 kWh 단위로 상쇄합니다. 따라서 Zero Bill은 연간 발전 상쇄율이 약 100%이면 달성되며, 실시간 자립률과는 별개입니다. PV 발전은 낮에, 사용은 저녁·밤·겨울 난방에 몰리므로 ESS 없이 PV만 있으면 Zero Bill이어도 자립률은 낮게 나옵니다(예: 춘천 Core 72 3인 AWHP, PV 4.8kW — 상쇄율 104%, Zero Bill 달성, 자립률 26%). 자립률을 올리려면 낮의 잉여를 밤으로 옮기는 ESS가 필요합니다.' +
      (k ? `<br><b>현재 조건</b>: 자립률 ${(k.selfSuff * 100).toFixed(0)}% · 자가소비율 ${(k.selfCons * 100).toFixed(0)}% · 연간 발전 상쇄율 ${(k.pvOffset * 100).toFixed(0)}%` : '');
  }
  function legend(el, items) { $(el).innerHTML = items.map(([n, c, ln]) => `<span><i class="${ln ? 'ln' : ''}" style="background:${c}"></i>${n}</span>`).join(''); }
  function yAxis(ticks, y, L, W, fmt) {
    return ticks.map(t => `<line x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}" stroke="${t === 0 ? COL.axis : COL.grid}"/><text x="${L - 6}" y="${y(t) + 3.5}" text-anchor="end" font-size="10" fill="${COL.txt}">${fmt(t)}</text>`).join('');
  }
  function bar(x, y0, y1, w, color, tip) { // 데이터 쪽 끝 4px 라운드, 기준선 쪽 직각
    const top = Math.min(y0, y1), h = Math.abs(y1 - y0); if (h < 0.5) return '';
    const r = Math.min(4, h, w / 2), up = y1 < y0;
    const d = up ? `M${x},${y0}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${y0}Z`
      : `M${x},${y0}V${y1 - r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 - r}V${y0}Z`;
    return `<path d="${d}" fill="${color}"${tip ? ' ' + tipAttr(tip) : ''}/>`;
  }
  function groupedBars(el, cats, series, opt) {
    const box = $(el), W = Math.max(320, box.clientWidth), H = opt.h || 230, L = opt.L || 46, R = opt.y2 ? 46 : 8, T = opt.y2 ? 16 : 10, B = 24;
    let mn = 0, mx = 0; series.forEach(s => s.values.forEach(v => { mn = Math.min(mn, v); mx = Math.max(mx, v); }));
    const pad = Math.max(mx - mn, 1e-6) * 0.05;
    const ticks = axisTicks(mn < 0 ? mn - pad : 0, mx > 0 ? mx + pad : 0, 4);
    const bot = ticks[0], top = ticks[ticks.length - 1], span = top - bot || 1, y = v => T + (top - v) / span * (H - T - B);
    const bars = series.filter(s => s.type !== 'line'), nb = Math.max(1, bars.length);
    const cw = (W - L - R) / cats.length, gw = cw * 0.78, bw = (gw - (nb - 1) * 2) / nb;
    let body = yAxis(ticks, y, L, W - R, opt.fmt || f0);
    cats.forEach((c, i) => {
      const x0 = L + i * cw + (cw - gw) / 2;
      const tip = `<b>${c}</b><br>` + series.map(s => `${s.name}: ${(opt.vfmt || f0)(s.values[i])} ${opt.unit || ''}`).join('<br>') + (opt.y2 ? `<br>${opt.y2.name}: ${opt.y2.fmt(opt.y2.values[i])}${opt.y2.unit}` : '');
      bars.forEach((s, j) => { body += bar(x0 + j * (bw + 2), y(0), y(s.values[i]), bw, s.color); });
      body += `<rect x="${L + i * cw}" y="${T}" width="${cw}" height="${H - T - B}" fill="transparent" ${tipAttr(tip)}/>`;
      body += `<text x="${L + i * cw + cw / 2}" y="${H - 7}" text-anchor="middle" font-size="10" fill="${COL.txt}">${c}</text>`;
    });
    series.filter(s => s.type === 'line').forEach(s => {
      body += `<path d="${s.values.map((v, i) => (i ? 'L' : 'M') + (L + i * cw + cw / 2) + ',' + y(v)).join('')}" fill="none" stroke="${s.color}" stroke-width="2" pointer-events="none"/>`;
      s.values.forEach((v, i) => { body += `<circle cx="${L + i * cw + cw / 2}" cy="${y(v)}" r="2.8" fill="${s.color}" stroke="#fff" stroke-width="1" pointer-events="none"/>`; });
    });
    if (opt.y2) {
      const v2 = opt.y2.values, mx2 = opt.y2.max != null ? opt.y2.max : Math.max(...v2, 1e-9) * 1.1;
      const t2 = axisTicks(0, mx2, 4), top2 = t2[t2.length - 1], yy = v => T + (top2 - v) / top2 * (H - T - B);
      body += `<path d="${v2.map((v, i) => (i ? 'L' : 'M') + (L + i * cw + cw / 2) + ',' + yy(v)).join('')}" fill="none" stroke="${opt.y2.color}" stroke-width="2" stroke-dasharray="5 3" pointer-events="none"/>`;
      t2.forEach(t => { body += `<text x="${W - R + 5}" y="${yy(t) + 3.5}" font-size="10" fill="${opt.y2.color}">${opt.y2.fmt(t)}</text>`; });
      body += `<text x="${W - 2}" y="9" font-size="10" text-anchor="end" fill="${opt.y2.color}">${opt.y2.unit}</text>`;
    }
    box.innerHTML = svg(W, H, body);
  }
  function stackedBars(el, cats, series, opt) {
    const box = $(el), W = Math.max(320, box.clientWidth), H = opt.h || 210, L = 46, R = opt.y2 ? 50 : 8, T = opt.y2 ? 18 : 10, B = 24;
    const tot = cats.map((_, i) => series.reduce((a, s) => a + s.values[i], 0));
    const ticks = axisTicks(0, Math.max(...tot, opt.yMax || 0, 1e-6) * 1.05, 4), top = ticks[ticks.length - 1], y = v => T + (top - v) / top * (H - T - B);
    const cw = (W - L - R) / cats.length, bw = Math.min(46, cw * 0.62);
    let body = yAxis(ticks, y, L, W - R, opt.fmt || f0);
    cats.forEach((c, i) => {
      const x = L + i * cw + (cw - bw) / 2; let acc = 0; const segs = series.filter(s => s.values[i] > 0);
      segs.forEach((s, j) => {
        const y0 = y(acc), y1 = y(acc + s.values[i]); acc += s.values[i];
        const last = j === segs.length - 1;
        if (last) body += bar(x, y0 - (j ? 1 : 0), y1, bw, s.color);
        else body += `<rect x="${x}" y="${y1 + 1}" width="${bw}" height="${Math.max(0, y0 - y1 - 2 + (j ? 0 : 1))}" fill="${s.color}"/>`;
      });
      const tip = `<b>${c}</b> 합계 ${(opt.vfmt || f0)(tot[i])} ${opt.unit || ''}<br>` + series.slice().reverse().map(s => `${s.name}: ${(opt.vfmt || f0)(s.values[i])}`).join('<br>') + (opt.y2 ? `<br>${opt.y2.name}: ${opt.y2.fmt(opt.y2.values[i])} ${opt.y2.unit}` : '');
      body += `<rect x="${L + i * cw}" y="${T}" width="${cw}" height="${H - T - B}" fill="transparent" ${tipAttr(tip)}/>`;
      body += `<text x="${L + i * cw + cw / 2}" y="${H - 7}" text-anchor="middle" font-size="10" fill="${COL.txt}">${c}</text>`;
    });
    if (opt.line) body += `<path d="${opt.line.values.map((v, i) => (i ? 'L' : 'M') + (L + i * cw + cw / 2) + ',' + y(v)).join('')}" fill="none" stroke="${opt.line.color}" stroke-width="2" pointer-events="none"/>`;
    if (opt.y2) { // 보조 Y축: 계단형 점선(예: TOU 단가)
      const v2 = opt.y2.values, t2 = axisTicks(0, Math.max(...v2, 1e-9) * 1.1, 4), top2 = t2[t2.length - 1], yy = v => T + (top2 - v) / top2 * (H - T - B);
      let d = ''; v2.forEach((v, i) => { d += (i ? `L${L + i * cw},${yy(v)}` : `M${L},${yy(v)}`) + `L${L + (i + 1) * cw},${yy(v)}`; });
      body += `<path d="${d}" fill="none" stroke="${opt.y2.color}" stroke-width="2" stroke-dasharray="5 3" pointer-events="none"/>`;
      t2.forEach(t => { body += `<text x="${W - R + 5}" y="${yy(t) + 3.5}" font-size="10" fill="${opt.y2.color}">${opt.y2.fmt(t)}</text>`; });
      body += `<text x="${W - 2}" y="9" font-size="10" text-anchor="end" fill="${opt.y2.color}">${opt.y2.unit}</text>`;
    }
    box.innerHTML = svg(W, H, body);
  }

  // ---------------- 시뮬레이터 탭 렌더 ----------------
  function kpiHTML(t, v, u, s, hl) { return `<div class="kpi${hl ? ' hl' : ''}"><div class="t">${t}</div><div class="v">${v}<small>${u}</small></div><div class="s">${s}</div></div>`; }
  function renderSim() {
    if (!R3) return;
    const k = R3.kpi, N = R3.years.length, r2 = R2 || {};
    const [cv, cu] = money(k.capexNet, true), [bv, bu] = money(k.benefit1, true), [nv, nu] = money(k.cumNet, true);
    const e1 = R3.years[0].energy;
    $('#kpis').innerHTML =
      kpiHTML((OFFG() ? '에너지 자립률 (오프그리드)' : '에너지 자립률 (실시간)') + infoIcon(ssTip(k)), (k.selfSuff * 100).toFixed(0), '%', `Self-sufficiency = 1 − ${OFFG() ? '공급 부족' : '계통 수전'} ${f0(e1.imp)} ÷ 사용 ${f0(k.useAfter)} kWh<br>연간 발전 상쇄율 ${(k.pvOffset * 100).toFixed(0)}% (PV 발전 ÷ 사용)${e1.curt > 0.5 ? ` · 버림 제외 ${(k.pvOffsetUsed * 100).toFixed(0)}%` : ''}${k.pvKw > 0 ? `<br>자가소비율 ${(k.selfCons * 100).toFixed(0)}% (Self-consumption: PV 중 집에서 쓴 몫)` : ''}`) +
      kpiHTML('초기 CAPEX (보조금 차감)', cv, cu, `설치 ${money(k.capexGross, true).join(' ')} · 보조금 ${money(k.subsidy, true).join(' ')}`) +
      kpiHTML('1년 차 연간 이득', bv, bu, `설치 전 ${money(R3.years[0].before.total, true).join(' ')} → 설치 후 ${money(R3.years[0].after.total, true).join(' ')}`) +
      kpiHTML(`${N}년 누적 순이익`, nv, nu, `교체 CAPEX ${money(R3.years.slice(1).reduce((a, y) => a + y.capT, 0), true).join(' ')} 포함`) +
      kpiHTML('회수 연도', k.payback ? k.payback + '년 차' : `${N}년 내 미회수`, '', paybackNote(), true);
    renderBadges();
    renderEssSmart();
    renderKrRegimeCards();
    // 누적 차트
    legend('#legCum', [['연간 이득', COL.s1], ['CAPEX (설치·교체, 보조금 차감)', COL.s2], ['누적 순이익', COL.s7, true]]);
    cumChart();
    renderMonthly();
    renderCapex();
    renderTable();
    renderShiftNote();
  }
  // N년 차 월별 차트 (표시 연도 슬라이더: 열화·교체·요금 인상률·상계 이월이 반영된 그 해 값)
  function renderMonthly() {
    if (!R3) return;
    const N = R3.years.length; S.chartYear = Math.max(1, Math.min(N, Math.round(S.chartYear || 1)));
    const Y = R3.years[S.chartYear - 1], M = Y.mon, y1 = R3.y1;
    $$('[data-yr]').forEach(r => { r.max = N; r.value = S.chartYear; });
    $$('.yrN').forEach(e => { e.textContent = S.chartYear; });
    const monSer = [{ name: '전력 사용', color: COL.s1, values: Array.from(y1.monthUse) }, { name: 'PV 발전', color: COL.s4, values: Array.from(M.pv) },
      { name: OFFG() ? '공급 부족' : '계통 수전', color: COL.s7, values: Array.from(M.imp) }];
    if (S.exportMode === 'none' || OFFG()) monSer.push({ name: '버려진 PV', color: COL.s8, values: Array.from(M.curt) });
    else monSer.push({ name: '역송', color: COL.s3, values: Array.from(M.exp) });
    legend('#legMon', monSer.map(s => [s.name, s.color]));
    $('#monSub').textContent = OFFG() ? '설치 후 전력 사용량, PV 발전량, 공급 부족(정전), 버려진 PV (kWh) — 계통 미연결 가정' : S.exportMode === 'none' ? '설치 후 전력 사용량, PV 발전량, 계통 수전, 버려진 PV(매전 없음: ESS를 채우고 남은 발전) (kWh)' : '설치 후 전력 사용량, PV 발전량, 계통 수전·역송 (kWh)';
    groupedBars('#chMon', MON, monSer, { unit: 'kWh', h: 240 });
    // 월별 비용 (그 해 인상률 반영, 매전 수익은 그달 역송분, 유지보수비 제외)
    const { fx, c } = cur(), dv = c === 'KRW' ? 1e4 : fx;
    const bB = Array.from(M.billB, (v, m) => (v + M.gasB[m]) / dv);
    const bA = Array.from(M.billA, (v, m) => (v + M.gasA[m] - M.expInc[m]) / dv);
    const yrNote = S.chartYear > 1 ? ` ${S.chartYear}년 차 = 전기 ${S.escE}%/년·가스 ${S.escG}%/년 인상, PV·ESS 열화${S.exportMode === 'net' ? (S.netAnnualSettle === 'cash' ? ', 연말 잔여 현금정산' : ', 상계 이월 누적') : ''} 반영.` : '';
    const repNote = Y.ev.length ? ` <b>이 해 교체: ${Y.ev.join('·')}</b>` : '';
    if (S.exportMode === 'sunlight' && !OFFG()) {
      const billEG = Array.from(M.billA, (v, m) => (v + M.gasA[m]) / dv);
      const expM = Array.from(M.expInc, v => -v / dv);
      const scPct = Array.from(M.selfCons || new Float64Array(12), v => v * 100);
      $('#billSub').innerHTML = '햇빛소득: 수전 요금(전기+가스)과 송전 정산금(−)을 분리 표시, 선은 순비용(음수=순수익), 점선은 월별 자가소비율(오른쪽 축).' + yrNote + repNote;
      legend('#legBill', [['수전 요금 (전기+가스)', COL.s8], ['송전 정산금 (−)', COL.s1], ['순비용', COL.ink, true], ['자가소비율 (%)', COL.s3, true]]);
      groupedBars('#chBill', MON, [{ name: '수전 요금 (전기+가스)', color: COL.s8, values: billEG }, { name: '송전 정산금 (−)', color: COL.s1, values: expM }, { name: '순비용', color: COL.ink, type: 'line', values: bA }],
        { unit: unitLabel(), vfmt: v => c === 'KRW' ? f1(v) : f0(v), fmt: v => f0(v), h: 220, y2: { values: scPct, color: COL.s3, name: '자가소비율', unit: '%', fmt: v => f0(v), max: 100 } });
    } else {
      $('#billSub').innerHTML = '설치 전(기준안)과 설치 후. 설치 후 매전 수익은 차감, 유지보수비 제외.' + yrNote + repNote;
      legend('#legBill', [['설치 전 (전기+가스)', COL.s8], ['설치 후 (전기+가스−매전)', COL.s3]]);
      groupedBars('#chBill', MON, [{ name: '설치 전', color: COL.s8, values: bB }, { name: '설치 후', color: COL.s3, values: bA }], { unit: unitLabel(), vfmt: v => c === 'KRW' ? f1(v) : f0(v), fmt: v => f0(v), h: 220 });
    }
  }
  function shiftText() {
    const hs = R3 && R3.kpi.hemsShift; if (!S.hemsOn || !S.hemsShift || !hs) return '';
    if (OFFG()) return '부하 이동: 계통 미연결 가정에서는 적용하지 않음.';
    const isKrProgSun = TARIFF[S.tariff].type === 'kr_prog' && S.exportMode === 'sunlight';
    if (TARIFF[S.tariff].type !== 'tou' && !isKrProgSun) return '부하 이동: 현재 요금제·매전 조건에서는 적용하지 않음(TOU 요금제 또는 한국 누진 + 햇빛소득 선택 시 동작).';
    if (!hs.months.length) return hs.cand > 0.5 ? '부하 이동: 옮겨도 연간 전기 비용이 줄지 않아 적용하지 않음(월 상계 크레딧이 남는 달 등).' : '부하 이동: 옮길 부하 없음.';
    return isKrProgSun
      ? `부하 이동: 햇빛소득 모드(누진)에서 PV 잉여 시간대로 이동 적용(1년 차: 세탁·식세기 ${f0(hs.laundry)} kWh, 급탕 ${f0(hs.dhw)} kWh · 적용 달 ${hs.months.length === 12 ? '전체' : hs.months.join('·') + '월'} · 전기 비용 ${money(hs.cost0 - hs.cost1, true).join(' ')} 절감)`
      : `부하 이동(1년 차): 세탁·식세기 ${f0(hs.laundry)} kWh, 급탕 ${f0(hs.dhw)} kWh를 더 싼 시간으로 옮김 · 적용 달 ${hs.months.length === 12 ? '전체' : hs.months.join('·') + '월'} · 1년 차 정상 상태 전기 비용 ${money(hs.cost0 - hs.cost1, true).join(' ')} 절감`;
  }
  function renderShiftNote() {
    const t = shiftText(), el = $('#shiftNote'); if (el) el.textContent = t;
    const e2 = $('#shiftNote2'); if (e2) e2.textContent = !S.hemsOn ? 'HEMS 미적용 — 아래 차트는 HEMS 없는 값입니다.' : (t || '부하 이동 꺼짐') + ` · 피드백 절감(가정) 동절기 ${S.hemsWinter}% · 하절기 ${S.hemsSummer}% · 간절기 ${S.hemsMid}%`;
  }
  function renderBadges() {
    const k = R3.kpi, ze = k.zeroEnergy, zb = k.zeroBill, e1 = R3.years[0].energy, { c } = cur();
    const mm = v => money(v, true).join(' ');
    const badge = (ok, title, body) => `<div class="zb ${ok ? 'ok' : 'no'}"><div class="zt"><b>${title}</b><span>${ok ? '달성' : '미달'}</span></div><div class="zs">${body}</div></div>`;
    const og = k.offGridSupply;
    let h = OFFG() ? badge(og.ok, '오프그리드 공급 (정전 0)', og.ok ? '계통 없이 1년 내내 PV·ESS만으로 전력 공급 — 공급 부족 0kWh' :
      `공급 부족 <b>${f0(og.unservedKwh)} kWh</b> · 정전 <b>${og.hours}시간</b>, <b>${og.days}일</b>/365일<br><span class="hint">부족 발생: ${impMonths()} · ESS는 전년도 말 충전량에서 시작</span>` +
      `<div class="mine"><button class="btn-o" id="minEssBtn">정전 0에 필요한 최소 ESS 계산</button><span id="minEssOut">${minEssText()}</span></div>`) :
      badge(ze.ok, 'Zero Energy', ze.ok ? '1년 차 계통 수전 0kWh — 밤에도 PV·ESS만으로 전력을 충당' :
      `1년 차 계통 수전 <b>${f0(ze.impKwh)} kWh</b> 남음 · 수전이 있었던 날 <b>${ze.impDays}일</b>/365일<br><span class="hint">수전 발생: ${impMonths()} · ESS는 전년도 말 충전량에서 시작</span>` +
      `<div class="mine"><button class="btn-o" id="minEssBtn">Zero Energy 최소 ESS 계산</button><span id="minEssOut">${minEssText()}</span></div>`);
    const st = S.zbBasis !== 'first', zOk = st ? zb.okSteady : zb.ok, zV = st ? zb.varBillSteady : zb.varBill, other = st ? zb.varBill : zb.varBillSteady;
    const zbSeg = `<div class="seg small zbseg"><button data-zb="steady" class="${st ? 'on' : ''}">정상 상태(전년 상계 이월 반영)</button><button data-zb="first" class="${st ? '' : 'on'}">설치 첫해(이월 0에서 시작)</button></div>`;
    const diff = S.exportMode === 'net' && Math.abs(other - zV) > 0.5 ? `<br><span class="hint">${st ? '설치 첫해는 이월 크레딧 없이 시작해 1월 등에 연 ' + mm(Math.max(0, other)) + '이 생김' : '전년 이월을 반영하면 연 ' + mm(Math.max(0, other))}</span>` : '';
    if (OFFG()) h += `<div class="zb ok"><div class="zt"><b>전기요금</b><span>0</span></div><div class="zs">계통 미연결이라 기본요금·사용요금·매전 수익 모두 없음. 공급 부족이 있으면 그 시간은 정전이므로, 비용 비교는 공급 부족 0일 때만 의미가 있습니다.</div></div>`;
    else h += badge(zOk, 'Zero Bill', (zOk ? `기본요금 외 전기요금 0 (매전 수익 차감 후 ${mm(Math.min(0, zV))}) · 남는 기본요금 연 ${mm(zb.fixedBill)}` :
      `기본요금 외 전기요금 연 <b>${mm(zV)}</b> 남음(매전 수익 차감 후) · 기본요금 연 ${mm(zb.fixedBill)} 별도`) + diff + zbSeg);
    if (S.exportMode === 'none' || OFFG()) h += `<div class="zb cut"><div class="zt"><b>버려진 PV</b><span>매전 없음</span></div><div class="zs">1년 차 <b>${f0(e1.curt)} kWh</b> · 발전량의 <b>${(k.curtRatio * 100).toFixed(0)}%</b>. ESS를 늘리면 버릴 전기를 밤에 씁니다.</div></div>`;
    $('#badges').innerHTML = h;
    $$('#badges [data-zb]').forEach(b => b.onclick = () => { S.zbBasis = b.dataset.zb; renderBadges(); });
    const b = $('#minEssBtn'); if (b) b.onclick = () => {
      const P = params(); MINESS = E.minEssForZero(L1, META.pv1kw_kwh, P, 99); MINESS.pvKw = P.pvN * P.pvModW / 1000; $('#minEssOut').innerHTML = minEssText(); bindApply();
    };
    bindApply();
  }
  function renderEssSmart() {
    const card = $('#essSmartCard'); if (!card) return;
    const es = R3 && R3.essSmart;
    if (!es || S.essN < 1) { card.style.display = 'none'; return; }
    card.style.display = '';
    const mm = v => money(v, true).join(' ');
    const tip = '같은 ESS를 운전 방식만 바꿔 비교합니다. 차이가 HEMS 운전의 효과입니다.<br>' +
      '· 역송 단가가 모든 시간대 수전 단가보다 낮으면(FIT·매전 없음 등) \'PV가 남으면 저장, 모자라면 방전\'하는 자가소비 운전이 이미 거의 최적입니다. 스마트 운전이 더 얻을 수 있는 몫이 작아, 검증 시나리오에서는 완벽 예측에서도 절감이 1~2%에 그쳤습니다.<br>' +
      '· 그래서 예측이 틀리면 이득보다 손실이 커질 수 있습니다. 검증 시나리오에서는 일 PV 예측 오차 σ 10%만으로도 자가소비 운전보다 비싸졌습니다.<br>' +
      '· 스마트 운전의 효과가 커지는 조건: 시간대 단가 차이가 크고 계통 충전이 허용될 때, 역송 단가가 시간대마다 달라 비싼 시간에 팔 수 있을 때.<br>' +
      '· 월 상계 요금: TOU는 자가소비 운전을 유지하고, 누진·단일 요금은 ESS를 대기시킵니다(충·방전하면 효율 손실만 생기기 때문).';
    const cards = [];
    if (es.self !== null && es.self !== undefined) cards.push(kpiHTML('자가소비', ...money(es.self, true), 'PV 잉여만 저장·부족 시 방전'));
    if (es.rule !== null && es.rule !== undefined) cards.push(kpiHTML('TOU 규칙', ...money(es.rule, true), '일 최저가 외 방전' + (S.gridCharge ? ' · 최저가 충전' : '')));
    if (es.note === 'net-idle') {
      const save = es.self - es.smart;
      const pctS = Math.abs(es.self) > 1e-6 ? (save / Math.abs(es.self) * 100) : 0;
      const ssTxt = es.selfSuff ? ` · 자립률 ${(es.selfSuff.self * 100).toFixed(0)}% → ${(es.selfSuff.smart * 100).toFixed(0)}%` : '';
      cards.push(kpiHTML('HEMS 스마트 (대기)', ...money(es.smart, true), `자가소비 대비 <b>${save >= 0 ? mm(save) + ' 절감' : mm(-save) + ' 증가'}</b> (${save >= 0 ? '−' : '+'}${Math.abs(pctS).toFixed(1)}%)${ssTxt}`, true));
    } else if (es.note === 'self') {
      cards.push(kpiHTML('HEMS 스마트', ...money(es.smart, true), '자가소비 운전과 동일', true));
    } else {
      const base = es.rule !== null && es.rule !== undefined ? Math.min(es.self, es.rule) : es.self;
      const save = base - es.smart;
      const pctS = Math.abs(base) > 1e-6 ? (save / Math.abs(base) * 100) : 0;
      cards.push(kpiHTML('HEMS 스마트', ...money(es.smart, true), `기존 운전(자가소비·TOU 규칙 중 유리한 쪽) 대비 <b>${save >= 0 ? mm(save) + ' 절감' : mm(-save) + ' 증가'}</b> (${save >= 0 ? '−' : '+'}${Math.abs(pctS).toFixed(1)}%)`, true));
    }
    if (es.smartPerfect !== null && es.smartPerfect !== undefined) {
      cards.push(kpiHTML('완벽 예측 (상한)', ...money(es.smartPerfect, true), '예측 오차 0일 때의 이론 하한 비용'));
    }
    const noteLine = es.note === 'net'
      ? ' <b>월 상계 요금에서는 자가소비 운전이 가장 유리해 HEMS가 운전 방식을 바꾸지 않습니다.</b>'
      : es.note === 'net-idle'
      ? ' <b>월 상계(누진·구간·단일) 요금에서는 충·방전 시 효율 손실만 남으므로 ESS를 대기시킵니다.</b>'
      : es.note === 'self'
      ? ' <b>단일 단가·고정 매전 구조에서는 자가소비 운전과 동일하게 동작합니다.</b>'
      : '';
    const perfBtn = (!es.note && es.smartPerfect === null)
      ? `<div class="mine" style="margin-top:6px"><button class="btn-o" id="smartPerfBtn">상한 계산</button><span class="hint">버튼을 누르면 완벽 예측(상한) 비용을 계산합니다.</span></div>`
      : '';
    card.innerHTML =
      `<div class="ct">ESS 운전 방식별 1년 차 전기 비용 ${infoIcon(tip)}</div>` +
      `<div class="cs">1년 차 정상 상태 전기 비용(전기요금 − 매전 수익, HEMS 반영 부하 기준).${noteLine}</div>` +
      `<div class="kpis" style="grid-template-columns:repeat(${cards.length},minmax(0,1fr));margin:8px 0 4px">${cards.join('')}</div>` +
      perfBtn;
    const btn = $('#smartPerfBtn');
    if (btn) btn.onclick = () => {
      btn.disabled = true; btn.textContent = '계산 중…';
      setTimeout(() => {
        try {
          es.smartPerfect = E.smartPerfectCost(L1, META.pv1kw_kwh, params());
          renderEssSmart();
        } catch (err) { flash('오류: ' + err.message); }
      }, 0);
    };
  }
  function renderKrRegimeCards() {
    const wrap = $('#krRegimeWrap'); if (!wrap) return;
    if (region().country !== 'KR' || OFFG() || !R3) { wrap.style.display = 'none'; return; }
    wrap.style.display = '';
    const fmtW = v => cur().c === 'KRW' ? f0(Math.round(v)) + '원' : money(v, true).join(' ');
    const fmtDelta = d => {
      if (d < -0.5) return `<span class="pos">${fmtW(-d)} 절감</span>`;
      if (d > 0.5) return `<span class="neg">+${fmtW(d)} 증가</span>`;
      return '<span>변동 없음 (0원)</span>';
    };
    const baseP = params();
    const krSim1y = ov => {
      const p = Object.assign({}, baseP, { years: 1, skipSmartPerfect: true }, ov);
      if (ov.hemsOn !== undefined) p.hems = Object.assign({}, baseP.hems, { on: ov.hemsOn });
      if (p.essN < 1 || (!p.hems.on && p.essMode === 'smart')) p.essMode = 'self';
      const r = E.simulate(L1, META.pv1kw_kwh, p), y1 = r.years[0];
      return { net: y1.after.elec - y1.after.exportIncome, bill: y1.after.elec, inc: y1.after.exportIncome };
    };
    const netOff = krSim1y({ exportMode: 'net', hemsOn: false });
    const netOn = krSim1y({ exportMode: 'net', hemsOn: true });
    const sunOff = krSim1y({ exportMode: 'sunlight', hemsOn: false });
    const sunOn = krSim1y({ exportMode: 'sunlight', hemsOn: true });
    const netNoEss = S.essN >= 1 ? krSim1y({ exportMode: 'net', essN: 0, hemsOn: false }) : null;
    const sunNoEss = S.essN >= 1 ? krSim1y({ exportMode: 'sunlight', essN: 0, hemsOn: false }) : null;
    const essRows = S.essN >= 1
      ? `<tr><td>기준 (ESS 0 · HEMS 끔)</td><td>${fmtW(netNoEss.net)}</td><td>${fmtW(sunNoEss.net)}</td></tr>
         <tr><td><b>② ESS+HEMS 가치 (현재 ESS·켬 − 기준)</b></td><td>${fmtDelta(netOn.net - netNoEss.net)}</td><td>${fmtDelta(sunOn.net - sunNoEss.net)}</td></tr>`
      : '';
    $('#hemsRegimeCard').innerHTML =
      `<div class="ct">HEMS 도입 효과: 현행 상계 vs 햇빛소득 <span class="sub">(1년 차 연간 전기 순비용)</span></div>` +
      `<div class="cs">현재 조건(${S.house} · ${S.occ}인 · PV ${R3.kpi.pvKw.toFixed(1)}kW · ESS ${R3.kpi.essKwh}kWh · ${TARIFF[S.tariff].label}) 기준</div>` +
      `<table class="kr-tbl"><thead><tr><th>비교 항목</th><th>현행 상계${S.netAnnualSettle === 'cash' ? ' (1주년 현금)' : ' (이월)'}</th><th>햇빛소득 (×${S.sunlightRatio})</th></tr></thead><tbody>` +
      `<tr><td>HEMS 끔 (현재 설비)</td><td>${fmtW(netOff.net)}</td><td>${fmtW(sunOff.net)}</td></tr>` +
      `<tr><td>HEMS 켬 (현재 설비)</td><td>${fmtW(netOn.net)}</td><td>${fmtW(sunOn.net)}</td></tr>` +
      `<tr><td><b>① 현재 설비 HEMS 제어 효과</b></td><td>${fmtDelta(netOn.net - netOff.net)}</td><td>${fmtDelta(sunOn.net - sunOff.net)}</td></tr>` +
      essRows + `</tbody></table>` +
      (S.essN < 1 ? `<div class="note">ESS를 1개 이상 선택하면 제도별 ESS 자가소비 가치 역전을 비교할 수 있습니다.</div>` : `<div class="note">현행 상계에서는 ESS 자가소비가 충·방전 손실(10%)로 요금이 늘거나 대기(0원)에 그치지만, 햇빛소득에서는 누진 수전을 줄여 요금을 절감합니다.</div>`);

    const curNet = S.exportMode === 'net' ? { net: R3.years[0].after.elec - R3.years[0].after.exportIncome, bill: R3.years[0].after.elec, inc: R3.years[0].after.exportIncome } : krSim1y({ exportMode: 'net' });
    const curSun = S.exportMode === 'sunlight' ? { net: R3.years[0].after.elec - R3.years[0].after.exportIncome, bill: R3.years[0].after.elec, inc: R3.years[0].after.exportIncome } : krSim1y({ exportMode: 'sunlight' });
    const diff = curSun.net - curNet.net;
    const diffLabel = diff < -0.5 ? `<span class="pos">연 ${fmtW(-diff)} 유리 (정산금 수령 포함)</span>`
      : diff > 0.5 ? `<span class="neg">연 ${fmtW(diff)} 부담 증가</span>` : '<span>연 0원 (동일)</span>';
    $('#impactCard').innerHTML =
      `<div class="ct">제도 전환 가구 영향액 <span class="sub">(현행 상계 → 햇빛소득, 1년 차)</span></div>` +
      `<div class="cs">동일 가구·설비·HEMS(${S.hemsOn ? '켬' : '끔'}) 기준 연간 전기 순비용(수전 요금 − 정산금)</div>` +
      `<table class="kr-tbl"><thead><tr><th>구분</th><th>현행 상계${S.netAnnualSettle === 'cash' ? ' (1주년 현금)' : ''}</th><th>햇빛소득 (×${S.sunlightRatio})</th></tr></thead><tbody>` +
      `<tr><td>계통 수전 요금</td><td>${fmtW(curNet.bill)}</td><td>${fmtW(curSun.bill)}</td></tr>` +
      `<tr><td>송전 · 잔여 정산금 (−)</td><td>${fmtW(curNet.inc)}</td><td>${fmtW(curSun.inc)}</td></tr>` +
      `<tr><td><b>연간 전기 순비용</b></td><td><b>${fmtW(curNet.net)}</b></td><td><b>${fmtW(curSun.net)}</b></td></tr>` +
      `<tr><td><b>제도 전환 차이 (햇빛 − 상계)</b></td><td colspan="2" style="text-align:center">${diffLabel}</td></tr>` +
      `</tbody></table>` +
      `<div class="note">※ 제도 미확정(2026.12 기준 시행규칙 공포 전, 단가·시점·선택 여부 미정). SMP 정산 가정 / 부하·설비 조건은 자체 실측 전 가정값</div>`;
  }
  function impMonths() {
    const a = R3.y1.hourImp, m = {}; for (let d = 0; d < 365; d++) { let s = 0; for (let k = 0; k < 24; k++) s += a[d * 24 + k]; if (s > 0.001) { const mo = E.MONTH[d * 24]; (m[mo] = m[mo] || [0, 0]); m[mo][0]++; m[mo][1] += s; } }
    const ks = Object.keys(m).sort((p, q) => m[q][1] - m[p][1]);
    return ks.slice(0, 4).map(k => `${k}월 ${m[k][0]}일(${f0(m[k][1])}kWh)`).join(', ') + (ks.length > 4 ? ` 외 ${ks.length - 4}개월` : '');
  }
  function minEssText() {
    const m = MINESS; if (!m) return '';
    if (m.n === null) return `현재 PV ${m.pvKw.toFixed(1)}kW로는 ESS 99개(495kWh)로도 <b>불가</b> — 남는 수전 ${f0(m.imp)}kWh, ${m.days}일. 겨울·흐린 날 PV 발전이 사용량보다 적기 때문(PV를 늘려야 함).`;
    if (m.n === 0) return 'ESS 없이도 달성(자가소비 우선 운전 기준).';
    return `현재 PV ${m.pvKw.toFixed(1)}kW 기준 <b>ESS ${m.n}개(${m.n * D.fixed.essModKwh}kWh)</b>부터 달성 <button class="btn-o" id="minEssApply">ESS ${m.n}개로 바꾸기</button>`;
  }
  function bindApply() { const a = $('#minEssApply'); if (a) a.onclick = () => { const n = MINESS.n; S.essN = n; S.essMode = 'self'; S.gridCharge = false; $$('.stepper').forEach(el => { if (el.dataset.k === 'essN') { const i = el.querySelector('input'); i.value = n; i.dispatchEvent(new Event('change')); } }); paintL3(); }; }
  function paybackNote() {
    const ev = R3.years.filter(y => y.ev.length).map(y => `${y.y}년 차 ${y.ev.join('·')}`);
    return ev.length ? '교체: ' + ev.slice(0, 3).join(', ') + (ev.length > 3 ? ' 외' : '') : '분석 기간 내 교체 없음';
  }
  function cumChart() {
    const box = $('#chCum'), W = Math.max(400, box.clientWidth), H = 260, L = 56, R = 10, T = 18, B = 24, Y = R3.years, { c, fx } = cur(), dv = c === 'KRW' ? 1e4 : fx;
    const vals = []; Y.forEach(y => { vals.push(y.benefit / dv, -y.capT / dv, y.net / dv); });
    const ticks = axisTicks(Math.min(0, ...vals), Math.max(0, ...vals), 5), mn = ticks[0], mx = ticks[ticks.length - 1];
    const y = v => T + (mx - v) / (mx - mn) * (H - T - B), cw = (W - L - R) / Y.length, bw = Math.min(16, cw * 0.32);
    let body = yAxis(ticks, y, L, W - R, f0);
    Y.forEach((r, i) => {
      const x = L + i * cw + cw / 2;
      body += bar(x - bw - 1, y(0), y(r.benefit / dv), bw, COL.s1);
      if (r.capT) body += bar(x + 1, y(0), y(-r.capT / dv), bw, COL.s2);
      if (r.ev.length) body += `<text x="${x + 1 + bw / 2}" y="${Math.min(H - B - 2, y(-r.capT / dv) + 12)}" text-anchor="middle" font-size="9.5" fill="${COL.txt}">${r.ev.map(e => e.replace(' 교체', '')).join('·')}</text>`;
      body += `<text x="${x}" y="${H - 7}" text-anchor="middle" font-size="10" fill="${COL.txt}">${r.y}</text>`;
    });
    body += `<path d="${Y.map((r, i) => (i ? 'L' : 'M') + (L + i * cw + cw / 2) + ',' + y(r.net / dv)).join('')}" fill="none" stroke="${COL.s7}" stroke-width="2"/>`;
    Y.forEach((r, i) => body += `<circle cx="${L + i * cw + cw / 2}" cy="${y(r.net / dv)}" r="3.2" fill="${COL.s7}" stroke="#fff" stroke-width="1.5"/>`);
    const pb = R3.kpi.payback;
    if (pb) { const x = L + (pb - 1) * cw + cw / 2; body += `<line x1="${x}" x2="${x}" y1="${T - 6}" y2="${H - B}" stroke="${COL.ink}" stroke-dasharray="3 3"/><text x="${x + 5}" y="${T + 2}" font-size="11" font-weight="700" fill="${COL.ink}">회수 ${pb}년 차</text>`; }
    Y.forEach((r, i) => {
      const tip = `<b>${r.y}년 차</b><br>연간 이득 ${money(r.benefit)} · CAPEX ${money(r.capT)}<br>누적 순이익 <b>${money(r.net)}</b> ${unitLabel()}${r.ev.length ? '<br>' + r.ev.join(', ') : ''}`;
      body += `<rect x="${L + i * cw}" y="${T}" width="${cw}" height="${H - T - B}" fill="transparent" ${tipAttr(tip)}/>`;
    });
    box.innerHTML = svg(W, H, body);
  }
  function renderCapex() {
    const k = R3.kpi, C = COST, y = R3.years[0].cap;
    const rows = [['PV ' + (k.pvKw ? `${k.pvKw.toFixed(1)} kW` : '없음'), y.pv], ['ESS ' + (k.essKwh ? `${k.essKwh} kWh` : '없음'), y.ess], ['AWHP', y.awhp], ['HEMS', y.hems], ['부대공사비', y.misc], ['보조금', y.sub]];
    $('#capexList').innerHTML = `<div class="capl">${rows.map(([a, b]) => `<div class="k">${a}</div><div class="v">${money(b)} ${unitLabel()}</div>`).join('')}
      <div class="k tot">합계 (1년 차)</div><div class="v tot">${money(R3.years[0].capT)} ${unitLabel()}</div></div>
      <div class="note">교체 예정: ${R3.years.filter(r => r.ev.length).map(r => `${r.y}년 차 ${r.ev.join('·')} ${money(r.capT)}`).join(' / ') || '없음'} (${unitLabel()})<br>
      인버터 교체비 = max(${f0(C.invMin)}원, ${f0(C.invPerKw)}원/kW × PV kW). PV 교체 시 인버터도 함께 교체된 것으로 봄.</div>`;
  }
  let TABLE = [];
  function renderTable() {
    const Y = R3.years, aw = L1.awhp;
    const rows = [
      ['CAPEX', 'PV', r => r.cap.pv, 'gstart'], ['', 'ESS', r => r.cap.ess], ['', 'AWHP', r => r.cap.awhp], ['', '인버터', r => r.cap.inv], ['', 'HEMS', r => r.cap.hems], ['', '부대공사비', r => r.cap.misc], ['', '보조금 (−)', r => r.cap.sub],
      ['', '합계', r => r.capT, 'sum'], ['', '누적', r => r.cumC, 'sum'],
      ['OPEX (설치 전)', '전기', r => r.before.elec, 'gstart'], ['', '가스', r => r.before.gas], ['', '합계', r => r.before.total, 'sum'],
      ['OPEX (설치 후)', '전기', r => r.after.elec, 'gstart'], ['', '매전 수익 (−)', r => -r.after.exportIncome], ['', '가스', r => r.after.gas], ['', '유지보수비', r => r.after.om], ['', '합계', r => r.after.total, 'sum'],
      ['연간 이득', '설치 전 − 설치 후', r => r.benefit, 'gstart'], ['', '누적', r => r.cumB, 'sum'],
      ['누적 순이익', '누적 이득 − 누적 CAPEX', r => r.net, 'net gstart'],
    ];
    TABLE = rows;
    const pb = R3.kpi.payback;
    let h = `<thead><tr><th class="g"></th><th class="k"></th>${Y.map(r => `<th>${r.y}년 차</th>`).join('')}</tr></thead><tbody>`;
    let gi = 0;
    rows.forEach((row, ri) => {
      const [g, k, f, cls] = row; const span = g ? rows.slice(ri + 1).findIndex(x => x[0]) : 0;
      h += `<tr class="${cls || ''}">` + (g ? `<td class="g" rowspan="${span < 0 ? rows.length - ri : span + 1}">${g}</td>` : '') + `<td class="k">${k}</td>` +
        Y.map(r => { const v = f(r); let c = ''; if (row[0] === '누적 순이익') c = (v < 0 ? 'neg' : 'pos') + (pb === r.y ? ' pay' : ''); if (ri < 9 && r.ev.length && r.y > 1 && v) c += ' ev'; return `<td class="${c}">${money(v)}</td>`; }).join('') + '</tr>';
    });
    $('#tbl').innerHTML = h + '</tbody>';
    $('#unitNote').textContent = `단위: ${unitLabel()} · 좌우 스크롤`;
    const T = TARIFF[S.tariff];
    $('#tblNote').innerHTML = `설치 전 = 가스보일러 + 계통 전력, PV·ESS·AWHP·HEMS 없음. 설치 후 = ${aw ? 'AWHP(난방·급탕)' : '가스보일러 유지'}${R3.kpi.pvKw ? ` + PV ${R3.kpi.pvKw.toFixed(1)}kW` : ''}${R3.kpi.essKwh ? ` + ESS ${R3.kpi.essKwh}kWh` : ''}${S.hemsOn ? ' + HEMS' : ''}.
      ${OFFG() ? `<b>계통 미연결 가정</b>: 설치 후 전기요금 0, 공급 부족 1년 차 ${f0(R3.kpi.offGridSupply.unservedKwh)}kWh(정전 ${R3.kpi.offGridSupply.hours}시간) — 공급 부족이 0이 아니면 비용 비교는 참고용. 설치 전(기준안)은 계통 요금 그대로.` : ''}
      요금제 ${T.label}, 매전 ${{ net: S.netAnnualSettle === 'cash' ? `월 상계(1주년 잔여 ${S.netCashPrice}원/kWh 현금 정산)` : '월 상계(잉여 kWh 무기한 이월)', fit: `FIT ${S.fitPrice} ${CUR_LABEL[T.currency || 'KRW']}/kWh 고정`, tou: `TOU 수전 단가의 ${S.touExportPct}%`, sunlight: `햇빛소득(미확정, 2026 KPX 월평균 SMP × ${S.sunlightRatio})`, none: '없음(ESS를 채우고 남은 PV는 버림, 상계·매전 수익 0)' }[S.exportMode]}.
      ${shiftText() ? shiftText() + '.' : ''}
      ${R3.years[0].energy.curt > 0.5 ? `버려진 PV: 1년 차 ${f0(R3.years[0].energy.curt)}kWh(발전량의 ${(R3.kpi.curtRatio * 100).toFixed(0)}%) — 요금·이득에 반영되지 않음.` : ''}
      전기요금 ${S.escE}%/년·가스 ${S.escG}%/년 인상, 할인율 없음. 회수 연도는 테두리, 교체가 있는 해는 노란 칸. 매년 같은 기상(TMY)·같은 생활 패턴이 반복된다고 가정.`;
  }

  // ---------------- 1년 데이터 탭 ----------------
  const EU = [['cook', '조리', COL.s4], ['laundry', '세탁·식세기', COL.s5], ['plugl', '가전·플러그·조명', COL.s7], ['fridge', '냉장고·환기·대기', COL.s6], ['cool', '냉방', COL.s1], ['heat', '난방 (AWHP)', COL.s8], ['dhw', '급탕 (AWHP)', COL.s3]];
  let heatMode = 'after', euMode = 'after';
  function euHourly(mode, ignoreHems) { // 반환 {key: Float64Array}
    const c = combo.ch, o = {}, aw = mode === 'after' && S.awhp && L1.awhp;
    o.cook = c.cook; o.laundry = c.laundry; o.plugl = c.plug.map((v, h) => v + c.light[h]);
    o.fridge = aw ? c.fridge.map((v, h) => v + c.aw_standby[h]) : c.fridge;
    o.cool = aw ? c.aw_cool : c.cool_base;
    o.heat = aw ? c.aw_heat.map((v, h) => v + c.aw_backup[h]) : new Float64Array(E.H);
    o.dhw = aw ? c.aw_dhw : new Float64Array(E.H);
    if (!ignoreHems && mode === 'after' && S.hemsOn && R3 && R3.hemsView) { // HEMS 반영: 부하 이동 후 세탁·급탕, 모든 용도에 계절별 절감률
      const V = R3.hemsView, f = V.fH;
      o.laundry = V.laundry; if (aw && V.dhw) o.dhw = V.dhw;
      for (const k of Object.keys(o)) o[k] = Float64Array.from(o[k], (v, h) => v * f[h]);
    }
    return o;
  }
  const hemsLoadArr = () => (R3 ? R3.y1.hourLoad : L1.after.elec); // HEMS 반영 도입안 전력(HEMS 끄면 L1.after.elec와 같음)
  const PURPLE = ['#f0eefb', '#d9d3f6', '#b8adee', '#9686e4', '#7462da', '#5a46c0', '#43348f', '#2d2360'];
  const GREEN = ['#e8f6f0', '#c4ead9', '#93d8bb', '#5fc59b', '#2fb07d', '#1a8d62', '#136b4a', '#0c4a33'];
  const DIVR = ['#1f4e9c', '#5b86c9', '#a9c3ea', '#f3f4f6', '#f2b8a8', '#de7458', '#b13a22'];
  const ORANGE = ['#fdeee6', '#fbd3bf', '#f6ae8c', '#f08a5d', '#eb6834', '#c94f20', '#9e3b14', '#6e290d'];
  const HEAT_DESC = {
    before: '기준안 = 지금 상태(가스보일러 난방·급탕, PV·ESS 없음)의 시간별 전력 소비. 가전·조명·냉방만 전기를 씁니다.',
    after: '도입안 = 1단계에서 고른 난방 방식의 시간별 전력 소비. AWHP 도입이면 AWHP 난방·급탕 전력이 더해집니다. HEMS를 켜면 부하 이동·계절별 절감 후 값(PV 발전은 빼기 전).',
    hemsd: 'HEMS 적용 후 − 적용 전 도입안 전력(kWh). 파랑 = 줄어든 시간, 빨강 = 늘어난 시간(부하 이동으로 옮겨 온 시간). 계절별 절감률만 있으면 전부 옅은 파랑, HEMS를 끄면 모두 0.',
    heat: '난방이 켜진 시간만 색칠(회색 = 꺼짐). 색이 진할수록 그 시간 난방에 쓴 에너지가 큼.',
    gas: '기준안(가스보일러)의 시간별 가스 소비(연료 열량 kWh). 난방 + 급탕.',
    pv: '현재 PV 용량 기준 1년 차 시간별 발전량.',
    imp: '현재 2·3단계 조건(PV·ESS·HEMS·ESS 운전)에서 1년 차에 계통에서 받은 전기. 회색 = 수전 0(자립한 시간). 밤과 겨울에 수전이 몰리면 PV만으로는 자립이 어렵다는 뜻.',
    sur: 'ESS를 채우고도 남은 PV 발전. 매전 방식이 "매전 없음"이면 버려지고, 그 밖에는 계통으로 역송. 회색 = 남는 전기 없음.', tin: '도입안 기준 실내 온도(난방·냉방 운전 결과).', tout: 'TMY 외기 온도.', occ: '집에 있는 인원(수면 포함).',
  };
  function heatSeries(mode) {
    const c = combo.ch;
    switch (mode) {
      case 'after': return { a: hemsLoadArr(), unit: 'kWh', name: `도입안 전력 소비 (${L1.awhp ? 'AWHP 난방' : '가스보일러 유지'}${S.hemsOn ? ', HEMS 적용' : ''})` };
      case 'hemsd': { const b = hemsLoadArr(), a = new Float64Array(E.H); for (let h = 0; h < E.H; h++) a[h] = b[h] - L1.after.elec[h]; return { a, unit: 'kWh', name: 'HEMS 변화 (적용 후 − 적용 전)', ramp: DIVR, div: true }; }
      case 'before': return { a: L1.before.elec, unit: 'kWh', name: '기준안 전력 소비 (가스보일러)' };
      case 'heat': {
        if (L1.awhp) return { a: c.aw_heat.map((v, h) => v + c.aw_backup[h]), unit: 'kWh', name: '난방 가동 · AWHP 난방 전력 (보조히터 포함)', ramp: ORANGE, offZero: true };
        return { a: c.heat_th_base, unit: 'kWh열', name: '난방 가동 · 가스보일러 난방 열량', ramp: ORANGE, offZero: true };
      }
      case 'gas': return { a: L1.before.gas.map(v => v * KWH_PER_KG), unit: 'kWh', name: '가스 소비 (기준안 · 가스보일러)' };
      case 'pv': { const kw = (R3 ? R3.kpi.pvKw : S.pvN * 0.4) || 1; return { a: META.pv1kw_kwh.map(v => v * kw), unit: 'kWh', name: `PV 발전 (${kw.toFixed(1)} kW, 1년 차)` }; }
      case 'imp': return { a: R3 ? R3.y1.hourImp : new Float64Array(E.H), unit: 'kWh', name: `${OFFG() ? '공급 부족 (계통 미연결' : '계통 수전 (1년 차'}${R3 ? ', 수전이 있었던 날 ' + R3.y1.impDays + '일' : ''})`, ramp: PURPLE, offZero: true };
      case 'sur': { const a = new Float64Array(E.H); if (R3) for (let h = 0; h < E.H; h++) a[h] = R3.y1.hourExp[h] + R3.y1.hourCurt[h]; return { a, unit: 'kWh', name: S.exportMode === 'none' ? '버려진 PV (1년 차)' : '역송 (1년 차 남는 PV)', ramp: S.exportMode === 'none' ? ORANGE : GREEN, offZero: true }; }
      case 'tin': return { a: S.awhp ? c.t_in_aw : c.t_in_base, unit: '°C', name: '실내 온도', temp: true };
      case 'tout': return { a: META.temp_out, unit: '°C', name: '외기 온도', temp: true };
      case 'occ': { const a = new Float64Array(E.H); combo.persons.forEach(p => { for (let h = 0; h < E.H; h++) if (p[h] !== 0) a[h]++; }); return { a, unit: '명', name: '재택 인원 (수면 포함)' }; }
    }
  }
  function renderData() {
    if (!combo) return;
    const rec = combo.rec, sm = rec.summary;
    $('#dctx').innerHTML = `현재 1단계 조건: <span class="chip">${S.house}</span><span class="chip">${S.occ}인</span><span class="chip">이용률 ${Math.round(S.rate * 100)}%</span><span class="chip">${META.label}</span><span class="chip">${L1.awhp ? 'AWHP 도입' : '가스보일러 유지'}</span><span class="hint" style="margin-left:auto">기상: ${META.weather_src} · 1단계를 바꾸려면 시뮬레이터 탭에서 확인</span>`;
    const LA = hemsLoadArr(), ue = E.sum(LA), ue0 = E.sum(L1.after.elec), ub = E.sum(L1.before.elec), g = E.sum(L1.before.gas);
    let pk = 0, pkH = 0; LA.forEach((v, h) => { if (v > pk) { pk = v; pkH = h; } });
    $('#euSub').textContent = `kWh. 기준안 = 가스보일러(현재), 도입안 = 1단계에서 고른 난방${S.hemsOn ? ' + HEMS(부하 이동·피드백 절감) 적용' : ', HEMS 미적용'}. 냉장고·환기·대기에는 AWHP 대기전력 포함.`;
    renderShiftNote();
    $('#dkpis').innerHTML = kpiHTML('전력 사용 (설치 후)', f0(ue), 'kWh', S.hemsOn ? `HEMS 적용 · 적용 전 ${f0(ue0)}` : 'HEMS 미적용') + kpiHTML('전력 사용 (설치 전)', f0(ub), 'kWh', '기준안: 가스보일러') +
      kpiHTML('가스 (설치 전)', f0(g * KWH_PER_KG), 'kWh', `난방 ${f0(sm.gas_heat_kg * KWH_PER_KG)} · 급탕 ${f0(sm.gas_dhw_kg * KWH_PER_KG)} kWh (연료 열량)`) + kpiHTML('최대 시간 부하', pk.toFixed(1), 'kWh/h', dateLabel(Math.floor(pkH / 24)) + ` ${pkH % 24}시`) +
      kpiHTML('재실일', rec.occupied_days, '일', `이용률 ${Math.round(S.rate * 100)}%`) + kpiHTML('PV 1kW 연간 발전', f0(E.sum(META.pv1kw_kwh)), 'kWh/kW', '경사 25°, 정남향');
    // 히트맵 보기 전환
    const hv = $('#heatView');
    if (!hv._built) { seg(hv, [['before', '기준안 전력'], ['after', '도입안 전력'], ['hemsd', 'HEMS 변화'], ['heat', '난방 가동'], ['gas', '가스'], ['pv', 'PV 발전'], ['imp', '계통 수전'], ['sur', '남는 PV'], ['tin', '실내 온도'], ['tout', '외기 온도'], ['occ', '재택 인원']], () => heatMode, v => { heatMode = v; }); hv.addEventListener('click', () => drawHeat()); hv._built = 1; }
    const ev = $('#euView');
    if (!ev._built) { seg(ev, [['after', '도입안'], ['before', '기준안']], () => euMode, v => { euMode = v; }); ev.addEventListener('click', () => drawEU()); ev._built = 1; }
    drawHeat(); drawEU();
    // 가스
    const gm = E.sumMonthly(combo.ch.gas_heat_kg).map(v => v * KWH_PER_KG), dm = E.sumMonthly(combo.ch.gas_dhw_kg).map(v => v * KWH_PER_KG);
    legend('#legGas', [['급탕', COL.s3], ['난방', COL.s8]]);
    stackedBars('#chGas', MON, [{ name: '급탕', color: COL.s3, values: Array.from(dm) }, { name: '난방', color: COL.s8, values: Array.from(gm) }], { unit: 'kWh', h: 170 });
    drawOcc(); drawDay();
  }
  function dateLabel(d) { const dt = new Date(2026, 0, 1 + d); return `${dt.getMonth() + 1}월 ${dt.getDate()}일(${'일월화수목금토'[dt.getDay()]})`; }
  function drawHeat() {
    const { a, unit, name, temp, ramp, offZero, div } = heatSeries(heatMode), box = $('#heat'), RAMP = ramp || SEQ;
    $('#heatTitle').textContent = '연간 시간별 히트맵 · ' + name;
    $('#heatDesc').textContent = HEAT_DESC[heatMode];
    let mn = Infinity, mx = -Infinity; for (const v of a) { mn = Math.min(mn, v); mx = Math.max(mx, v); }
    if (div) { const s = Array.from(a, v => Math.abs(v)).sort((p, q) => p - q); const M = Math.max(s[Math.floor(s.length * 0.995)] || 0, 0.05); mn = -M; mx = M; }
    else if (!temp) { mn = 0; const s = Array.from(a).filter(v => !offZero || v > 1e-4).sort((p, q) => p - q); mx = Math.max(s[Math.floor(s.length * 0.995)] || 0, 1e-6); }
    const cw = 3, ch = 9, L = 34, W = L + 365 * cw + 70, Hh = 24 * ch + 22;
    box.innerHTML = `<canvas width="${W * 2}" height="${Hh * 2}" style="aspect-ratio:${W}/${Hh}"></canvas>`;
    const cv = box.querySelector('canvas'), g = cv.getContext('2d'); g.scale(2, 2);
    const col = v => { if (offZero && v <= 1e-4) return '#eceef1'; const t = Math.max(0, Math.min(1, (v - mn) / (mx - mn || 1))); const i = (offZero ? 0.15 + 0.85 * t : t) * (RAMP.length - 1), k = Math.floor(i), f = i - k; if (k >= RAMP.length - 1) return RAMP[RAMP.length - 1]; const p = hx(RAMP[k]), q = hx(RAMP[k + 1]); return `rgb(${p.map((x, j) => Math.round(x + (q[j] - x) * f)).join(',')})`; };
    for (let d = 0; d < 365; d++) for (let h = 0; h < 24; h++) { g.fillStyle = col(a[d * 24 + h]); g.fillRect(L + d * cw, h * ch, cw, ch); }
    g.fillStyle = COL.txt; g.font = '10px sans-serif'; g.textAlign = 'right';
    [0, 6, 12, 18, 23].forEach(h => g.fillText(h + '시', L - 4, h * ch + 8));
    g.textAlign = 'left'; let d0 = 0; MON.forEach((m, i) => { g.fillText(m, L + d0 * cw + 2, 24 * ch + 14); d0 += E.MDAYS[i]; });
    g.strokeStyle = COL.ink; g.lineWidth = 1.2; g.strokeRect(L + selDay * cw - 0.5, -0.5 + 0.5, cw + 1, 24 * ch);
    for (let i = 0; i < 40; i++) { g.fillStyle = col(Math.max(offZero ? 1e-3 : -1e9, mn + (mx - mn) * (39 - i) / 39)); g.fillRect(L + 365 * cw + 14, i * (24 * ch / 40), 10, 24 * ch / 40 + 0.5); }
    g.fillStyle = COL.txt; g.fillText((temp ? mx.toFixed(0) : div ? '+' + mx.toFixed(2) : mx.toFixed(1)) + ' ' + unit, L + 365 * cw + 28, 8); g.fillText((temp ? mn.toFixed(0) : div ? mn.toFixed(2) : '0') + ' ' + unit, L + 365 * cw + 28, 24 * ch);
    const pos = e => { const r = cv.getBoundingClientRect(), sx = (e.clientX - r.left) / r.width * W, sy = (e.clientY - r.top) / r.height * Hh; const d = Math.floor((sx - L) / cw), h = Math.floor(sy / ch); return (d >= 0 && d < 365 && h >= 0 && h < 24) ? [d, h] : null; };
    cv.onmousemove = e => { const p = pos(e); if (!p) return hideTip(); const i = p[0] * 24 + p[1], v = +a[i]; const extra = heatMode === 'heat' ? (v > 1e-4 ? `<br>설정 ${combo.ch.t_set[i].toFixed(1)}°C · 실내 ${(L1.awhp ? combo.ch.t_in_aw : combo.ch.t_in_base)[i].toFixed(1)}°C · 외기 ${META.temp_out[i].toFixed(1)}°C` : '<br>난방 꺼짐') : ''; showTip(e, `<b>${dateLabel(p[0])} ${p[1]}시</b><br>${name}: ${v.toFixed(2)} ${unit}${extra}<br>${combo.occDays[p[0]] ? '재실일' : '비재실일'}`); };
    cv.onmouseleave = hideTip; cv.onclick = e => { const p = pos(e); if (p) { selDay = p[0]; drawHeat(); drawDay(); drawOcc(); } };
  }
  function hx(c) { return [1, 3, 5].map(i => parseInt(c.substr(i, 2), 16)); }
  function drawEU() {
    const o = euHourly(euMode), ser = EU.map(([k, n, c]) => ({ name: n, color: c, values: Array.from(E.sumMonthly(o[k])) })).filter(s => s.values.some(v => v > 0.05));
    legend('#legEu', ser.map(s => [s.name, s.color]));
    stackedBars('#chEu', MON, ser, { unit: 'kWh', h: 220 });
  }
  function drawDay() {
    const o = euHourly('after'), o0 = euHourly('after', true), d = selDay, off = d * 24, box = $('#chDay');
    $('#dayTitle').textContent = `선택일 상세 · ${dateLabel(d)} · ${combo.occDays[d] ? '재실' : '비재실'}`;
    const ser = EU.map(([k, n, c]) => ({ name: n, color: c, values: Array.from(o[k].slice(off, off + 24)) })).filter(s => s.values.some(v => v > 0.001));
    const pvkw = R3 ? R3.kpi.pvKw : 0;
    const pvVals = pvkw ? Array.from(META.pv1kw_kwh.slice(off, off + 24), v => v * pvkw) : null;
    const dayMax = chs => { let mx = 0; for (let h = 0; h < 24; h++) { let s = 0; for (const [k] of EU) s += chs[k][off + h]; if (s > mx) mx = s; } return mx; };
    const P0 = params(), P_on = Object.assign({}, P0, { hems: Object.assign({}, P0.hems, { on: true }) });
    const sh = E.hemsShift(L1, META.pv1kw_kwh, P_on);
    const oSh = sh.on ? Object.assign({}, o0, { laundry: sh.lauS, dhw: (S.awhp && L1.awhp && sh.dhwS) ? sh.dhwS : o0.dhw }) : o0;
    const yMax = Math.max(dayMax(o0), dayMax(oSh), pvVals ? Math.max(...pvVals) : 0);
    const TT = TARIFF[S.tariff], touOn = TT && TT.type === 'tou' && !OFFG();
    const y2 = touOn ? { values: Array.from(E.touPriceArray(TT.tou, region().hemi).price.slice(off, off + 24)), color: COL.s8, name: 'TOU 단가', unit: `${CUR_LABEL[TT.currency || 'KRW']}/kWh`, fmt: v => (TT.currency || 'KRW') === 'KRW' ? f1(v) : v.toFixed(3) } : null;
    legend('#legDay', ser.map(s => [s.name, s.color]).concat(pvkw ? [['PV 발전', COL.ink, true]] : []).concat(y2 ? [[`TOU 단가 (오른쪽 축, 세전 ${y2.unit})`, COL.s8, true]] : []));
    stackedBars('#chDay', Array.from({ length: 24 }, (_, i) => String(i)), ser, { unit: 'kWh', h: 210, vfmt: v => v.toFixed(2), fmt: v => v.toFixed(1), y2, yMax, line: pvVals ? { color: COL.ink, values: pvVals } : null });
    let yn = $('#dayYNote');
    if (!yn) { yn = document.createElement('div'); yn.id = 'dayYNote'; yn.className = 'hint'; yn.textContent = 'y축은 HEMS 적용 전·후 중 큰 값 기준으로 고정됩니다.'; box.after(yn); }
    // 사람
    const pb = $('#chPpl'), W = Math.max(300, pb.clientWidth), L = 46, rowH = 22, n = combo.persons.length, Hh = n * rowH + 26;
    const SC = [['외출', COL.s4], ['재택', COL.s1], ['수면', '#3b4a63']], x = h => L + h * (W - L - 6) / 24;
    let body = '';
    combo.persons.forEach((p, i) => {
      body += `<text x="0" y="${i * rowH + 15}" font-size="11" fill="${COL.txt}">거주자${i + 1}</text>`;
      let h0 = 0; for (let h = 1; h <= 24; h++) { if (h === 24 || p[d * 24 + h] !== p[d * 24 + h0]) { const s = p[d * 24 + h0]; body += `<rect x="${x(h0) + 1}" y="${i * rowH + 3}" width="${Math.max(1, x(h) - x(h0) - 2)}" height="15" rx="3" fill="${SC[s][1]}" ${tipAttr(`거주자${i + 1} ${h0}~${h}시 ${SC[s][0]}`)}/>`; h0 = h; } }
    });
    [0, 6, 12, 18, 24].forEach(h => body += `<text x="${x(h)}" y="${n * rowH + 10}" font-size="10" text-anchor="middle" fill="${COL.txt}">${h}</text>`);
    let lx = L; SC.forEach(([nm, c]) => { body += `<rect x="${lx}" y="${n * rowH + 15}" width="10" height="10" rx="2" fill="${c}"/><text x="${lx + 14}" y="${n * rowH + 24}" font-size="10" fill="${COL.txt}">${nm}</text>`; lx += 58; });
    pb.innerHTML = svg(W, Hh, body);
    // 온도
    const tb = $('#chTmp'), H2 = 130, T = 8, B = 18, tin = (L1.awhp ? combo.ch.t_in_aw : combo.ch.t_in_base).slice(d * 24, d * 24 + 24), tset = combo.ch.t_set.slice(d * 24, d * 24 + 24), tout = META.temp_out.slice(d * 24, d * 24 + 24);
    const all = [...tin, ...tset, ...tout], ticks = axisTicks(Math.min(...all) - 1, Math.max(...all) + 1, 4), mn = ticks[0], mx = ticks[ticks.length - 1];
    const yy = v => T + (mx - v) / (mx - mn) * (H2 - T - B), xx = h => L + (h + 0.5) * (W - L - 6) / 24;
    let tbody = yAxis(ticks, yy, L, W - 6, f0);
    [[tout, COL.s1, '외기'], [tin, COL.s8, '실내'], [tset, COL.axis, '설정']].forEach(([arr, c, nm], j) => { tbody += `<path d="${Array.from(arr).map((v, h) => (h ? 'L' : 'M') + xx(h) + ',' + yy(v)).join('')}" fill="none" stroke="${c}" stroke-width="2" ${j === 2 ? 'stroke-dasharray="4 3"' : ''}/>`; });
    for (let h = 0; h < 24; h++) tbody += `<rect x="${xx(h) - (W - L) / 48}" y="${T}" width="${(W - L) / 24}" height="${H2 - T - B}" fill="transparent" ${tipAttr(`${h}시 · 외기 ${tout[h].toFixed(1)} · 실내 ${tin[h].toFixed(1)} · 설정 ${tset[h].toFixed(1)} °C`)}/>`;
    [0, 6, 12, 18, 23].forEach(h => tbody += `<text x="${xx(h)}" y="${H2 - 4}" font-size="10" text-anchor="middle" fill="${COL.txt}">${h}</text>`);
    legend('#legTmp', [['외기', COL.s1, true], ['실내', COL.s8, true], ['설정 (재택 21 · 수면 18 · 외출 16 · 비재실 10)', COL.axis, true]]);
    tb.innerHTML = svg(W, H2, tbody);
  }
  function drawOcc() {
    const el = $('#occCal'); let h = ''; for (let i = 0; i < 4; i++) h += '<i style="visibility:hidden"></i>';
    for (let d = 0; d < 365; d++) h += `<i data-d="${d}" class="${d === selDay ? 'sel' : ''}" style="background:${combo.occDays[d] ? COL.s1 : '#e3e6ea'}" ${tipAttr(dateLabel(d) + (combo.occDays[d] ? ' 재실' : ' 비재실'))}></i>`;
    el.innerHTML = h; el.onclick = e => { const t = e.target.closest('[data-d]'); if (t) { selDay = +t.dataset.d; drawDay(); drawOcc(); drawHeat(); } };
    $('#occTitle').textContent = `재실 달력 · ${combo.rec.occupied_days}일 / 365일 (이용률 ${Math.round(S.rate * 100)}%)`;
  }

  // ---------------- CSV ----------------
  const framed = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  function flash(msg) { const n = $('#staleNote'); n.textContent = msg; n.classList.add('show'); setTimeout(() => n.classList.remove('show'), 3500); }
  function download(name, text) {
    if (framed) { // claude.ai 아티팩트 안에서는 다운로드가 막혀 있어 클립보드로 복사
      navigator.clipboard.writeText(text).then(() => flash(`CSV(${name})를 클립보드에 복사했습니다. 엑셀에 붙여넣기 하세요.`), () => flash('이 화면에서는 CSV 저장·복사가 막혀 있습니다. 오프라인 버전(zip)에서 내보내기를 사용하세요.'));
      return;
    }
    const b = new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function csvYears() {
    if (!R3) return; const { c, fx } = cur(), dv = c === 'KRW' ? 1 : fx, Y = R3.years; let g = '';
    let t = `구분,항목,${Y.map(r => r.y + '년 차').join(',')}\n`;
    TABLE.forEach(([gg, k, f]) => { if (gg) g = gg; t += `${g},${k},${Y.map(r => Math.round(f(r) / dv)).join(',')}\n`; });
    t += `\n단위,${c === 'KRW' ? '원' : c}\n조건,${S.house} ${S.occ}인 이용률${Math.round(S.rate * 100)}% ${region().label} ${S.awhp ? 'AWHP' : '가스보일러'} PV${S.pvN}모듈 ESS${S.essN}모듈\n`;
    download(`SC_ROI_${houseKey(S.house)}_${S.occ}_${Math.round(S.rate * 100)}.csv`, t);
  }
  function csvHours() {
    if (!combo) return; const c = combo.ch; let t = '시각,월,재실일,외기온도,PV1kW_kWh,' + META.channels.map(x => x[1].replace('프로판(kg)', '가스(LPG환산 kg)')).join(',') + ',전력_설치전_kWh,전력_설치후_kWh,가스_설치전_kWh(연료열량)\n';
    for (let h = 0; h < E.H; h++) {
      const d = Math.floor(h / 24), dt = new Date(2026, 0, 1 + d);
      t += `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')} ${String(h % 24).padStart(2, '0')}:00,${E.MONTH[h]},${combo.occDays[d]},${META.temp_out[h]},${META.pv1kw_kwh[h]},` +
        META.channels.map(x => c[x[0]][h].toFixed(4)).join(',') + `,${L1.before.elec[h].toFixed(4)},${L1.after.elec[h].toFixed(4)},${(L1.before.gas[h] * KWH_PER_KG).toFixed(4)}\n`;
    }
    download(`SC_8760h_${combo.rec.key}_${S.region}.csv`, t);
  }

  // ---------------- 가정·출처 ----------------
  function renderInfo() {
    if (!META || !META.pv1kw_kwh) return;
    const st = s => `<span class="st ${s}">${{ V: '공식 확인', U: '미검증', P: '임시값', A: '가정', I: '입력' }[s]}</span>`;
    $('#infoBody').innerHTML = `
<h2>이 시뮬레이터가 계산하는 방법</h2>
<ul>
<li><b>1단계 (사용량)</b>: 한국 v10 보고서의 엔진을 그대로 사용해 SC 모델 × 거주자 × 이용률 60조합의 1년 시간별 에너지를 미리 계산해 두었습니다. 거주 인원 1~4명은 모두 출퇴근하는 취업 성인으로 가정(통계청 생활시간조사 취업자 일과). 학생·영유아 포함 가구는 반영하지 않음. 조리·세탁·식세기는 개별 사용 이벤트, 난방·냉방은 5R1C 열모델, 급탕은 75L/인·재실일 + 200L 저탕조, AWHP는 Therma V 공식 데이터시트 COP입니다. Core 54·DUO Max 45의 4인 결과는 계산상 참고값이며 면적 대비 거주 적정성은 별도 판단. <b>실측이 아닌 통계 기반 시뮬레이션</b>입니다.</li>
<li>v10 회귀 확인: v10과 겹치는 28조합 모두 기준안 전력·가스·AWHP 전력이 0.1% 이내로 일치(예: Core 72 3인 100% = 4,205kWh · 가스 552.9kg · 6,599kWh). 이후 아래의 v2 열모델(창 일사·차양·환기) 보정을 적용. 3인 Core 54/DUO Max 45와 이용률 10%·4인 조합은 시뮬레이터 확장 조합입니다.</li>
<li><b>실내 온도 모델 (v2 보정)</b>: v10은 창 18m²가 수평면 일사를 그대로 받고 창문을 열지 않아 5월 실내가 50°C에 이르렀습니다. 시뮬레이터는 ① 벽면(수직) 창 일사(방향 비율 남 50·동 20·서 20·북 10%, 가정), ② 실내 24°C 초과 시 실내 블라인드(일사 취득 × 0.6), ③ 사람이 집에 있고 실내 23°C 초과·외기가 1°C 이상 낮으면 창문 환기(+2회/h)를 넣었습니다. 이 값은 패시브하우스연구소(PHI) 과열 기준(25°C 초과 시간 ≤ 10%, 권장 &lt; 5%)을 비냉방기(10~5월) 재택 시간에 맞추도록 정했습니다: 춘천 4.5%, 광주 6.6%, 5월 실내 최고 27.7°C(춘천)·28.2°C(광주). 냉방은 v10과 같이 6~9월 재실 시 26/27°C.</li>
<li><b>가전·급탕·내부 발열 (데이터 v3 + 4인 확장)</b>: ① 조리 연간 250/350/420/460kWh, 세탁·식세기 인원 계수 0.6/0.83/1.0/1.1(가정). 조리는 끼니 시간대(06–09·11–14·17–21시) 2.0kW 이벤트 × 이용률. ② 세탁·식세기는 깨어 있는 재실 시간에만 시작(세탁 23시 전 종료, 식세기 22:30 전 시작). ③ 급탕(AWHP)은 200L·55°C 탱크, 30% 히스테리시스 재가열, 대기 손실 UA 1.35W/K. 4인은 급탕 탱크(200L·55°C)를 시차를 두고 사용(샤워 간격 30분 이상)한다고 가정. 상수도 온도는 기온 상관식(EnergyPlus)으로 계절 변화. 비재실일에는 보온하지 않고 탱크가 주변 20°C를 향해 식으며(시간 상수 약 7.2일), 재실일에 다시 데웁니다 — 이용률이 낮을수록 방문마다 탱크를 새로 데우는 손실이 커집니다. ④ AWHP 실외기 1대를 난방과 급탕이 나눠 씁니다(급탕 우선). 15분마다 급탕이 쓴 시간만큼 난방 압축기 출력이 줄고, 부족분은 보조히터(3kW, 실내가 설정보다 1.5°C 이상 낮을 때만)로 채웁니다. ⑤ 열모델 내부 발열 = 사람(깨어 있음 80W · 수면 50W · 외출 0W, 실제 거주자 수) + 가전 전력 × 실내 방열 비율(조리 0.5 · 세탁·식세기 0.3 · 조명·플러그·냉장고·환기 1.0). ⑥ 냉방 전력 = 현열 냉방량 ÷ 현열비(한국 0.75, LA·멜버른 0.90, 제습 몫) ÷ COP 4.4(기준안·도입안 공통 시스템 에어컨). 참고: 한국 3인 100% 조합의 1인당 냉방 전력은 한전 집계 2022년 1인당 191.5kWh의 약 62~82%(단열·차양이 좋은 소형 주택 기준).</li>
<li><b>2단계 (설비)</b>: PV는 지역별 1kW당 시간 발전량 × 모듈 수 × (1 − 연간 열화 × 경과 연수). ESS는 가용 용량 = 모듈 × 5kWh × SOH, 충방전 효율 √0.9씩, C-rate 0.5의 단순 규칙 운전(자가소비 우선: PV 잉여만 충전, 부족할 때 방전). 최적화 운전(LP)은 하지 않습니다.</li>
<li><b>에너지 자립률(실시간, Self-sufficiency)</b> = 1 − 계통 수전량 ÷ 연간 전력 사용량(1년 차, 선택한 ESS 운전 기준, TOU 계통 충전분 포함). 매시간 집에서 쓴 전기 중 PV(직접 + ESS 경유)로 채운 비율입니다. 밤에는 PV가 없으므로 PV만으로는 100%가 될 수 없고, ESS가 낮의 잉여를 밤으로 옮겨야 올라갑니다. <b>자가소비율(Self-consumption)</b> = 집에서 쓴 PV ÷ PV 발전량(나머지는 역송 또는 버림). <b>연간 발전 상쇄율</b> = PV 발전량 ÷ 연간 전력 사용량(시간을 따지지 않고 연간 총량으로 상쇄한 비율, 100%를 넘을 수 있음). 월 상계에서는 낮에 보낸 역송 kWh가 밤·겨울 수전 kWh를 지워 주므로, <b>Zero Bill은 연간 발전 상쇄율이 대략 100% 이상이면 달성되고 실시간 자립률과는 별개</b>입니다(예: ESS 없이 PV만 있으면 Zero Bill이어도 자립률 20~30%대가 정상). 가스 사용분은 모두 포함하지 않습니다.</li>
<li><b>Zero Energy</b>: 1년 차 계통 수전 0kWh. 미달이면 남은 수전량과 수전이 있었던 날 수를 표시. <b>최소 ESS 계산</b>은 현재 PV·HEMS 그대로 ESS를 0~99개(5kWh 단위) 늘려 가며 1년 차 수전이 0이 되는 최소 개수를 찾습니다(자가소비 우선 운전, 계통 충전 없음). 겨울 흐린 날이 이어지면 PV 발전 자체가 부족해 ESS를 늘려도 달성할 수 없습니다.</li>
<li><b>Zero Bill</b>: 기본값은 <b>정상 상태</b> 판정 — 1년 차와 같은 수전·역송으로 한 해를 미리 돌려 생긴 상계 이월(월 상계)을 안고 계산합니다(ESS 시작 충전량과 같은 방식). '설치 첫해' 버튼을 누르면 이월 0에서 시작하는 실제 첫해 기준으로 봅니다. 20년 현금흐름은 항상 설치 첫해(이월 0)부터 순서대로 계산합니다. 판정식: 전기요금에서 기본요금(사용량이 0일 때 나오는 요금: 기본요금·최소요금·일 기본료와 그 세금)을 빼고 매전 수익을 차감한 값이 0 이하. 기본요금은 남습니다.</li>
<li><b>계통 미연결(오프그리드) 가정</b>: 3단계 '계통 연결 → 미연결'을 고르면 계통 수전을 '공급 부족(정전)'으로 셉니다. 전기요금·매전 수익은 0, 남는 PV는 버리고, ESS는 자가소비 우선(계통 충전 없음)입니다. '오프그리드 공급' 배지는 1년 동안 공급 부족이 0인지(v10 보고서의 Zero Energy·LOL=0 기준) 판정하고, 최소 ESS 계산으로 정전 0에 필요한 ESS 모듈 수를 찾습니다. 계산량은 계통 연결 때와 같습니다.</li>
<li><b>ESS 시작 상태</b>: 1년 차 조건으로 한 해를 미리 돌린 연말 충전량에서 시작합니다(1월 1일 0시에 빈 배터리로 시작해 생기는 왜곡 방지).</li>
<li><b>HEMS</b>: ① <b>부하 이동</b>(TOU 요금제 또는 한국 누진 + 햇빛소득일 때, 선택): 같은 날 안에서 세탁·식세기(7~22시 시작, 시간당 2.0kWh 이하)와 AWHP 급탕 재가열(하루 이동 상한 기본 1.5kWh — 200L 탱크 재가열 폭 약 3kWh열 ÷ 급탕 COP 약 2, 가정; 압축기 3.91kW 이하)을, 계통에서 받는 몫이 있는 가장 비싼 시간에서 가장 싼 시간으로 옮깁니다. 한국 누진 + 햇빛소득에서는 각 월 누진 한계단가(세금 포함)보다 PV 잉여 매전 단가(SMP × 비율)가 낮을 때 PV 잉여 시간대로 옮깁니다. PV 잉여가 있는 시간은 매전 가치(월 상계 = 그 시간 단가, FIT = FIT 단가, 햇빛소득 = 월별 SMP × 비율, 매전 없음 = 0)를 그 시간의 비용으로 봅니다. 이동 일정은 1년 차 PV로 한 번 정해 매년 같게 쓰며, 달마다 1년 차 정상 상태 전기 비용이 줄어드는 달에만 적용합니다(월 상계 크레딧이 남는 달은 옮겨도 이득이 없거나 손해). 난방 예열·냉방 프리쿨링 같은 건물 열 저장 이동, 날짜를 넘는 이동, 이동에 따른 탱크 손실 변화는 넣지 않았습니다(가정). ② <b>에너지 사용 피드백 절감 (가정)</b>: 이동 후 전체 전력 사용량에 동절기·하절기·간절기 절감률을 곱해 줄입니다(가스는 미적용, 기본값 0%). 피드백 절감은 사용자 입력 가정값이며 시뮬레이션으로 계산한 효과가 아닙니다.</li>
<li><b>ESS 스마트 운전 (가정)</b>: HEMS 적용이 켜져 있을 때 선택할 수 있습니다. TOU 요금제(계통 연결, 비-월상계)에서는 매일 0시에 앞으로 48시간을 동적 계획법(SOC 41단계 격자)으로 가치함수를 계산하고, 매시간 실제 SOC·부하·PV와 가치함수 선형 보간으로 최적 행동을 선택합니다. 예측 방식 3가지(완벽 예측 / 일 PV 예측 오차 σ · 7일 평균 부하 / 전날 PV · 7일 평균 부하)와 기본 오차 σ = 20%는 가정값입니다. 배터리에 저장한 전기는 집 부하 충족에만 쓰고 계통 역송은 금지하며, 계통 충전 허용 여부는 체크박스 설정을 따릅니다. 월 상계에서 TOU는 자가소비 운전을 유지하고, 누진·구간·단일 요금은 충·방전 효율 손실을 피하기 위해 ESS를 대기시킵니다.</li>
<li><b>교체</b>: PV·ESS는 "1 − 열화율 × 경과 연수"가 교체 기준 이하가 되는 해 초에 교체(교체 후 새 제품). AWHP·인버터는 선택한 수명이 지난 해 초에 교체("고장 없음"이면 교체 안 함). PV 교체 시 인버터도 새로 봅니다.</li>
<li><b>3단계 (요금)</b>: 한전 주택용 저압 누진제는 v10 요금 계산기를 그대로 옮겼습니다(51,900개 경우 원 단위 일치, 300kWh = 57,760원). 월 상계는 잉여 kWh가 다음 달로 무기한 이월되며(한국에서 '1주년 현금 정산' 선택 시 매년 말 잔여 이월량을 지정 단가로 현금 정산 후 초기화), 20년을 순서대로 계산합니다(1년 차는 이월 0에서 시작). 요금 인상률은 매년 청구액 전체에 곱합니다. FIT 단가는 고정, TOU 매전·햇빛소득·1주년 현금 정산 단가는 전기요금 인상률을 따릅니다. <b>햇빛소득(미확정)</b>은 상계 없이 월 수전량 전부에 누진 요금을 부과하고 월 송전량 전부를 SMP 기준 현금 정산합니다(2026.7.13 · 8.4 · 9.23 입법예고, 2026.12.1 기준 시행규칙 공포 미확인 — 정산 단가·시행 시점·선택 여부·신청 절차 미확정). 정산 단가는 KPX 2026년 1~10월 육지 월평균 SMP(103.54~148.39원/kWh, 11~12월은 연평균 118.78원/kWh)를 기본 가정값으로 두었으며, 부하·설비 조건은 자체 실측 전 가정값입니다. <b>매전 없음</b>은 역송이 허용되지 않는 경우: ESS를 채우고 남은 PV는 버리고(상계 크레딧·매전 수익 0), 버린 양을 월별 차트·KPI에 표시합니다.</li>
<li><b>연간 이득</b> = 설치 전 총비용(전기 + 가스) − 설치 후 총비용(전기 − 매전 수익 + 가스 + 유지보수비). <b>누적 순이익</b> = 누적 이득 − 누적 CAPEX(보조금 차감, 교체 포함). 할인율은 적용하지 않습니다.</li>
<li>매년 같은 기상(TMY)과 같은 생활 패턴이 반복된다고 봅니다. 15분 계산 결과를 1시간 단위로 합쳐 씁니다.</li>
<li>계산 검증: 2·3단계 계산(JS)은 별도로 작성한 Python 기준 구현과 21개 시나리오(한국·LA·멜버른 — 매전 없음·4구간 TOU·하루 한도·오프그리드·HEMS 부하 이동 5개 포함) × 최대 20년에서 0.000001원 이내로 일치합니다.</li>
</ul>
<h2>현재 지역의 데이터</h2>
<table><tr><th>항목</th><th>내용</th></tr>
<tr><td>지역</td><td>${region().label}</td></tr>
<tr><td>기상</td><td>${META.weather_src || ''} · PV 1kW 연간 ${f0(E.sum(META.pv1kw_kwh || [0]))}kWh (경사 25°, ${region().hemi === 'S' ? '북향' : '남향'})</td></tr>
<tr><td>생활시간 통계</td><td>${META.tus_src || 'KOSIS 2024 생활시간조사'}</td></tr>
<tr><td>냉방 기간</td><td>${(META.cooling_months || [6, 7, 8, 9]).join('·')}월, 재실 시 26/27°C</td></tr>
<tr><td>요금제</td><td>${Object.values(TARIFF).filter(t => t.country === region().country).map(t => t.label + (t.src ? ' — ' + t.src : '')).join('<br>')}</td></tr>
</table>
<ul>
<li><b>미국(LA)</b>: 생활 패턴은 BLS ATUS 원자료(캘리포니아 15세 이상 7,524명, 취업자 4,382명, 2015~2019·2022~2025년)를 KOSIS 표와 같은 형식으로 변환해 같은 엔진으로 만들었습니다. 평일 출근 비율 남 86%·여 80%, 토·일 근무 비율 33%·24%. 검증: 주말 '집 밖' 비율이 ATUS 장소 기록과 3~4%p 차이. 평일 낮은 모든 거주자가 출근한다는 가정 때문에 ATUS 평균(재택근무·휴무 포함)보다 높습니다.</li>
<li><b>호주(멜버른)</b>: ABS 2024 생활시간조사 공개표에는 시간대별 자료가 근무뿐이라, 근무 시간대는 ABS 값을, 나머지 활동은 캘리포니아 곡선 모양에 ABS 하루 평균 시간을 맞춰 썼습니다. 평일 출근 비율 남 83%·여 75%, 주말 근무 22%(취업자 비율 남 69%·여 61%로 환산).</li>
<li>가전 구성·효율은 한국 SC와 같다고 가정했습니다(연간 사용량 보정값 동일). 사용 시간대만 현지 통계를 따릅니다.</li>
<li>기상은 현지 표준시 기준이고 서머타임은 반영하지 않았습니다(여름철 생활 시각이 1시간 어긋날 수 있음).</li>
<li>LADWP 기본 단가는 2019-07-01 요금 요약(현재 최신본), 조정요금은 2026년 분기별 값(ECA·ESA·RCA·IRCA·VEA)을 씁니다. 공공요금세 등 세금은 제외. LADWP 상계는 남은 발전량을 이후 요금에서 차감(현금 환급 없음)하는 방식이라 월 상계·무기한 이월로 계산합니다.</li>
<li>SCE TOU-D-PRIME은 LA 시(LADWP)가 아닌 LA 카운티 SCE 공급 지역용입니다. 히트펌프·가정용 배터리·EV가 있는 가구만 가입할 수 있습니다. 단가는 SCE 웹 게시값(¢ 반올림, 2026-11-17 확인), 공휴일은 평일로 계산합니다. 신규 태양광은 Solar Billing Plan(시간별 수출 단가)이라 월 상계가 아니므로 기본 매전 방식을 FIT로 두었습니다(단가는 직접 입력).</li>
<li>빅토리아는 2026-27 VDO(GST 포함)를 썼습니다. 매전 단가(FiT)는 2025년 7월부터 규제 최저가가 없어져 소매사가 정하므로 직접 입력합니다. Midday Power Saver(2026-10~)는 11~14시 무료(하루 24kWh 한도, 초과분은 솔라 소크 단가)이며, 이 시간에 계통에서 ESS를 충전하려면 ESS 운전 "TOU 피크 방전" + "경부하 시간 계통 충전 허용"을 고르세요. 운전 규칙은 한도를 모르고 충전하므로, 한도 초과분은 요금 계산에서만 반영됩니다.</li>
</ul>
<h2>보조금 참고 (${region().label}, 2026-11-17 확인)</h2>
<table><tr><th>구분</th><th>내용</th><th>근거 수준</th><th>출처</th></tr>${subRefRows().map(([k, v, lv, src]) => `<tr><td>${k}</td><td>${v}</td><td>${REF_LV[lv][0]}</td><td>${src}</td></tr>`).join('')}</table>
<p class="hint">시뮬레이터의 보조금 기본값은 0원입니다. 위 내용을 참고해 단가·보조금 입력칸에 직접 넣으세요.</p>
<h2>입력값과 근거 수준</h2>
<table><tr><th>항목</th><th>값</th><th>근거</th><th>수준</th></tr>
<tr><td>기상</td><td>${META.weather_src || ''}</td><td>15분 보간, 연간 PV 1kW 발전 ${f0(E.sum(META.pv1kw_kwh || [0]))}kWh (경사 25°, 정남, 시스템 손실 14%, 인버터 97%)</td><td>${st('V')}</td></tr>
<tr><td>창 방향·차양·창문 환기</td><td>남50/동20/서20/북10%, 블라인드 ×0.6(24°C~), 창 환기 +2회/h(23°C~, 재택 시)</td><td>PHI 과열 빈도 기준에 맞춘 보정값</td><td>${st('A')}</td></tr>
<tr><td>설정온도</td><td>난방 재택 21 / 수면 18 / 외출 16 / 비재실 10°C, 냉방 ${(META.cooling_months || [6, 7, 8, 9]).join('·')}월 재택 26 / 수면 27°C</td><td>v10 가정(냉방 기간은 지역별 고정)</td><td>${st('A')}</td></tr>
<tr><td>조리·세탁·식세기</td><td>조리 250/350/420/460kWh(1/2/3/4인) × 이용률, 세탁·식세기 인원 계수 0.6/0.83/1.0/1.1</td><td>끼니 시간대 이벤트, 깨어 있는 재실 시간에만 시작</td><td>${st('A')}</td></tr>
<tr><td>급탕 탱크</td><td>200L · 55°C · 히스테리시스 30% · UA 1.35W/K, 비재실 보온 중지(뉴턴 냉각, 20°C 하한), 상수도 온도 기온 상관식, 4인 샤워 시차 ≥30분</td><td>EnergyPlus 상수도 상관식, 탱크 사양·4인 시차 가정</td><td>${st('A')}</td></tr>
<tr><td>AWHP 압축기</td><td>난방·급탕 공유(급탕 우선), 최대 전력 3.91kW, 보조히터 3kW</td><td>실외기 1대 가정, 출력은 HM091HF 데이터시트</td><td>${st('A')}</td></tr>
<tr><td>내부 발열</td><td>사람 80W(깨어 있음)·50W(수면)·0W(외출), 가전 방열 비율 조리 0.5·세탁·식세기 0.3·그 외 1.0</td><td>현열 기준 가정</td><td>${st('A')}</td></tr>
<tr><td>냉방 잠열·효율</td><td>현열비 한국 0.75 · LA·멜버른 0.90, COP 4.4 고정</td><td>현열비는 기후별 가정, COP는 시스템 에어컨 정격(v10)</td><td>${st('A')}</td></tr>
<tr><td>외피 U값·창 면적</td><td>모델별 houses.yaml</td><td>v10 가정</td><td>${st('A')}</td></tr>
<tr><td>AWHP COP</td><td>A7/W35 4.7, A2/W35 3.7, A-7/W35 2.7 등</td><td>Therma V HM091HF UB40 데이터시트(A-7 미만 외삽은 미검증)</td><td>${st('V')}</td></tr>
<tr><td>가스보일러 효율</td><td>90%</td><td>v10</td><td>${st('V')}</td></tr>
<tr><td>가스 단가</td><td>${D.init.gasPrice}원/kWh (기본값)</td><td>LPG 2,812.26원/kg(오피넷 일반프로판 2026-10 4주 전국 평균) ÷ 12.86kWh/kg. 단위는 원/kWh·원/kg·원/m³ 중 선택, 사용자가 직접 입력</td><td>${st('I')}</td></tr>
<tr><td>한전 누진제</td><td>기본 910/1,600/7,300원, 120/214.6/307.3원/kWh, 하계 7~8월 300/450kWh, 기후 9·연료 5원, VAT 10%, 기금 2.7%</td><td>한전 요금표</td><td>${st('V')}</td></tr>
<tr><td>주택용 TOU</td><td>편집 가능</td><td>2019 한전 실증사업 시간대·배율 기반 가정. 한국 일반 가정 전국 요금표 없음</td><td>${st('A')}</td></tr>
<tr><td>햇빛소득 정산 단가 (미확정)</td><td>103.54~148.39원/kWh (연평균 118.78)</td><td>KPX 2026년 1~10월 육지 월평균 SMP(11~12월은 연평균 118.78원). 제도 미확정(2026.7.13·8.4·9.23 입법예고, 12.1 공포 미확인) · 부하·설비 조건은 자체 실측 전 가정값</td><td>${st('A')}</td></tr>
${D.costFields.filter(f => f[0] !== 'g' && f[0] !== 'ref').map(f => `<tr><td>${f[1].replace(/<[^>]+>/g, '')}</td><td>${(+f[2]).toLocaleString('ko-KR')}</td><td>${f[4]}</td><td>${st(f[3])}</td></tr>`).join('')}
<tr><td>전기·가스 인상률, 유지보수비, FIT 단가</td><td>기본 ${D.init.escE}% · ${D.init.escG}% · ${D.init.omPct}% · ${D.init.fitPrice}원/kWh</td><td>근거 없는 출발값. 직접 입력</td><td>${st('I')}</td></tr>
<tr><td>환율</td><td>USD 1,400원 · AUD 900원 (기본)</td><td>표시용. 상단에서 직접 입력</td><td>${st('I')}</td></tr>
</table>
<h2>한계</h2>
<ul>
<li>ESS 단가는 국내 근거가 없어 미국 벤치마크를 환산한 값이며 가장 불확실한 입력입니다.</li>
<li>월 상계에서는 ESS가 요금을 거의 줄이지 못합니다(잉여를 다음 달로 넘길 수 있으므로). ESS 효과를 보려면 TOU 요금제·TOU 운전을 선택하세요.</li>
<li>계약전력 증설 시설부담금 등 부대비용은 "부대공사비"에 직접 넣어야 반영됩니다(기본 0원).</li>
<li>냉방은 지역별로 정해진 달에만 하고, 수면 중 설정은 27°C입니다. 기상은 대표 연도(TMY 2009–2023)라 2024년 같은 극한 여름(열대야 급증)은 반영되지 않습니다.</li>
<li>재실일 0시부터 난방하며 도착 전 예열은 모델에 없습니다. 냉장고·환기·대기 전력(연 1,115kWh)은 모든 모델·인원에 같게 적용합니다.</li>
<li>ESS는 자연 방전을 반영하지 않아, 수백 kWh급 계절 저장 결과는 실제보다 낙관적입니다.</li>
</ul>`;
  }

  // ---------------- 툴팁 ----------------
  const tip = $('#tip');
  function showTip(e, html) { tip.innerHTML = html; tip.classList.toggle('wide', html.length > 320); tip.hidden = false; const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8), y = Math.min(e.clientY + 14, innerHeight - tip.offsetHeight - 8); tip.style.left = x + 'px'; tip.style.top = y + 'px'; }
  function hideTip() { tip.hidden = true; }
  document.addEventListener('mousemove', e => { const t = e.target.closest && e.target.closest('[data-tip]'); if (t) showTip(e, t.getAttribute('data-tip')); else if (!e.target.closest('canvas')) hideTip(); });

  // ---------------- 시작 ----------------
  function renderAll() { renderSim(); if (!$('#tab-data').hidden) renderData(); try { renderInfo(); } catch (e) { console.error(e); } }
  function boot() {
    buildInputs();
    $$('#tabs a').forEach(a => a.onclick = () => { $$('#tabs a').forEach(x => x.classList.toggle('on', x === a)); $$('.tab').forEach(t => t.hidden = t.id !== 'tab-' + a.dataset.tab); if (a.dataset.tab === 'data') renderData(); scrollTo(0, 0); });
    $('#csvBtn').onclick = csvYears; $('#csvHour').onclick = csvHours;
    if (framed) { $('#csvBtn').textContent = 'CSV 복사'; $('#csvHour').textContent = '이 조합의 8,760시간 데이터 CSV 복사'; }
    $('#dataVer').textContent = window.SCREGIONS_VER ? '데이터 ' + window.SCREGIONS_VER : '';
    let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(renderAll, 150); });
    run(3);
  }
  boot();
})();
