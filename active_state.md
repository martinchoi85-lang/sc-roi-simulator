# active_state — PC 간 작업 상태 (마지막 갱신: 2026-12-01, mini PC)

이 저장소는 메인 PC(martin85pc, `D:\Projects\smart-cottage-roi-simulator`)와 mini PC(desktop-3kg17jf, `C:\Users\MartinChoi\Documents\WorkSpace\sc_roi`)에서 번갈아 작업한다.
**다른 PC에서 작업을 시작하기 전에 이 파일부터 읽는다.** 먼저 `git fetch` 후 `git log --oneline origin/simulator..simulator`가 비어 있는지 확인하고 `git pull --ff-only origin simulator`.

## 현재 브랜치 상태 (2026-12-01)
- `origin/simulator` = `origin/main`: … → dfcd1af (수정 5) → db0096f (데이터 v3 노트) → 25e8e12 (수정 6·6-1) → 5175f70 (수정 6-2, mini PC) → ba0c781 (수정 7, 메인 PC) → (이 커밋: 수정 7-1 선택일 차트 y축 고정, mini PC).
- push는 사용자가 함: `git push origin simulator` + `git push origin simulator:main`.
- mini PC의 버린 노트 커밋 edf0156은 로컬 브랜치 `backup/mini-edf0156-20261120`에만 보관(push 안 함).
- mini PC는 다음 작업 전에 `git pull --ff-only origin simulator` 필요.

## 수정 7-1 요약 (선택일 차트 y축 고정, 2026-12-01)
- **화면 (`simulator/web/app.js` + `dist/.../app.js`, 엔진·데이터 불변)**:
  - `stackedBars`에 `opt.yMax` 지원 추가.
  - `euHourly(mode, ignoreHems)`에서 `ignoreHems`가 참이면 HEMS 이동·절감률 블록을 건너뛰도록 분기.
  - `drawDay()`에서 선택일 24시간의 HEMS 미적용 막대 합계, HEMS 적용(12개월 부하 이동 채널 `lauS`/`dhwS`, 피드백 절감 % 미적용) 막대 합계, PV 발전 선 값 중 최댓값을 `yMax`로 고정해 HEMS 끔/켬 시 y축이 흔들리지 않고 PV 선이 잘리지 않도록 수정. 차트 아래 안내 문구(`#dayYNote`) 추가.
- **검증 (`simulator/docs/수정7-1_검증.md`)**: `run_js.js` 33시나리오 기준 출력 대비 최대 절대 차이 `0`. Headless Chrome에서 멜버른 `VDO 3구간 TOU`·FIT 및 한국 `주택용 저압 누진제` 365일 전체(HEMS 끔 / 켬 0% / 켬 10%) `#chDay` y축 눈금 불일치 `0건`, PV 선 축 이탈 `0건` PASS.

## 수정 7 요약 (거주 인원 4인 + PV·ESS 최대 99, 2026-11-30)
- **엔진·사전계산 (`USE_V7 = True`)**:
  - 4인 = 취업 성인 4명(`male, female, male, female` 교대, 기존 KOSIS/ATUS/ABS 취업자 곡선), 세 주택(C54·C72·D45) 모두 허용, 4지역 × 60조합 = 240조합(`c_<집>_4_<이용률>`).
  - 조리 연간량 `{1: 250, 2: 350, 3: 420, 4: 460}` kWh, 세탁·식세기 인원 계수 `{1: 0.6, 2: 0.83, 3: 1.0, 4: 1.1}`(가정), 냉장고·환기·대기 1,115kWh/년·급탕 75L/인·재실일·탱크 200L·55°C 유지.
  - 4인 급탕 시차(`DHW_SHOWER_GAP_MIN = 30`, `occ >= 4`에만 적용): 같은 가구 샤워(50L) 시작 간격 ≥ 30분 결정적 조정(새 난수 없음).
  - 온수 부족 대리 지표 `dhw_short_slots`(재가열 전 `(c_tank - D) < use_kwh` 칸 수) 전 240조합 `check`에 추가, 4인에는 `dhw_gap_shifted`, `dhw_gap_unresolved` 추가.
- **화면 (`simulator/web/`)**: `1인~4인` 버튼, PV·ESS 상한 `99`(`data-max="99"`, `minEssForZero(..., 99)`), '가정·출처' 탭 4인 가정 문구 반영.
- **사전계산·빌드·검증**: 4지역 사전계산 309.77초(`kr_central` 76.45s · `kr_south` 76.74s · `us_la` 76.76s · `au_mel` 79.82s), `build.py` 5.72초(`dist` 250파일). `simulator/tests/check_v7.py`(560.74초) → `simulator/docs/수정7_4인확장_검증.md` 전 항목 PASS(1~3인 180조합 바이너리 페이로드 SHA-256 해시 일치, `USE_V7=False` 45조합 바이트 일치, 33케이스 교차검증 최대 차이 `2.38e-7`, `minEssForZero` 99 탐색 `16~22ms`).
- **후속 과제 (future work)**: 학생 포함 가구(KOSIS·ATUS·ABS 15~18세 곡선, 학사 일정·방학), 재택 활동 칸 극소일 급탕 배정 규칙(예: `au_mel` 4인 70% `day=170` `act_slots=2` 예외).

## 수정 6 · 6-1 · 6-2 요약 (엔진 · UI · 검증, 2026-11-30)
- `essMode: 'smart'`:
  - 오프그리드 → `self` 강제.
  - 비TOU + 월 상계(`net`) → ESS **대기**(`mode: 'idle'`, 충·방전 0, `essSmart.note = 'net-idle'`, 자립률 변화 표시).
  - TOU + 월 상계(`net`) → `self` 동일(`essSmart.note = 'net'`).
  - 비TOU + 비월상계 → `self` 동일(`essSmart.note = 'self'`).
  - TOU + 비월상계 → 48시간 DP 가치함수(`ESS_DP_LEVELS=40`) + 매시간 선형 보간 실행.
- 속도 최적화(결과 불변): `planDay` 클로저 제거·버퍼 재사용·`cMat/uMat` 사전 계산 + `dispatchYear` 메모이즈 + 1년 차 `bS` 재사용 + UI `완벽 예측(상한)` 버튼 지연 계산 + smart DP 300ms 디바운스·`"계산 중…"` 표시.
- 화면: ESS 운전 행은 ESS ≥ 1개일 때 모든 요금제 표시(비TOU 2버튼), HEMS 꺼짐 시 `HEMS 스마트` 비활성(설정 유지), 버튼 라벨 축약·줄바꿈, `'에너지 사용 피드백 절감 (가정)'` 분리 및 기본값 `0/0/0%`, 비교 카드 툴팁 보강.
- 검증(`simulator/tests/check_v62.js` → `simulator/docs/수정6-2_검증.md`):
  - 기존 1~21 + smart 1~5 회귀 차이 `0`, smart 6·7(`kr_prog`·`ladwp_r1a` `net`) vs ESS 0 시간별 차이 `0`, smart 8(`vdo_jemena_flat`) vs `self` 차이 `0`, 29개 JS↔Python 교차검증 최대 차이 `4.47e-8` (< `1e-3`).
  - 속도(Intel N100): smart 1 `1,087ms` · smart 2 `3,015ms` · smart 3 `2,738ms` · smart 4 `1,639ms` (메모이즈 적중 4회/미스 112회).

## 데이터 버전 (사전계산, 메인 PC에서 실행)
| 단계 | 커밋 | 상수 | 내용 |
|---|---|---|---|
| 수정 3 | 0857516 | `USE_EVENTS_V2`, `USE_DHW_V2` | 끼니 조리, 깨어 있는 시간 세탁, 상수도 온도, 탱크 히스테리시스·대기 손실 |
| 수정 4 | 71a8e1d | `USE_V4` | 빈집 급탕 보온 중지(뉴턴 냉각), 세탁·식세기 인원 계수, AWHP 압축기 공유(급탕 우선) |
| 수정 5 | dfcd1af | `USE_V5` | 내부 발열 재구성(사람 상태별 + 가전), 냉방 현열비 |
| 수정 7 | (이번 커밋) | `USE_V7` | 4인 확장(취업 성인 4), 조리 460kWh, 세탁 1.1, 4인 샤워 시차 30분 |
- 각 상수를 끄면 직전 데이터와 바이트 일치, 모두 끄면 v10 회귀(35조합) 일치.
- 검증 스크립트: `simulator/tests/check_v4.py`, `check_v5.py`, `check_v7.py`. 보고서: `simulator/docs/수정4_상식점검2_검증.md`, `수정5_냉방내부발열_검증.md`, `수정7_4인확장_검증.md`.
- 사전계산은 메인 PC에서(`--jobs 11`, 4지역 약 310초). mini PC VM은 한 조합 실험만(저장소 밖 복사본에서).

## 다음 할 일
1. 아티팩트 "LG Smart Cottage ROI 시뮬레이터" 재게시(수정 6·6-2·7 함께, 파일 약 250개) + zip 전달 — Claude.
2. 데이터 노트·핸드오버에 4인 가정값, 'PV·ESS 최대 99', 'future work: 학생 포함 가구' 갱신 — Claude.
3. 기타 입력값 확보(SCE 요금표 PDF, LA·멜버른 가스 단가, 멜버른 FiT, 해외 설치비 등).

## 줄바꿈 함정
- `simulator/dist/SC_ROI_Simulator/data/**` 데이터팩은 git에 CRLF, `simulator/data/**` 원본은 LF. 데이터 내용이 안 바뀐 커밋에서 build.py 뒤 185개 파일이 줄바꿈만 바뀌면 `git checkout -- simulator/dist/SC_ROI_Simulator/data` 후 `cp simulator/data/regions.js simulator/dist/SC_ROI_Simulator/data/`. 데이터가 실제로 바뀐 커밋(수정 4·5)에서는 되돌리지 말고 `git diff --ignore-cr-at-eol --stat`로 확인.
- 커밋 전 `git diff --cached --stat`과 `git diff --cached --ignore-cr-at-eol --stat`의 파일 수가 같아야 한다.
