# active_state — PC 간 작업 상태 (마지막 갱신: 2026-11-30, mini PC)

이 저장소는 메인 PC(martin85pc, `D:\Projects\smart-cottage-roi-simulator`)와 mini PC(desktop-3kg17jf, `C:\Users\MartinChoi\Documents\WorkSpace\sc_roi`)에서 번갈아 작업한다.
**다른 PC에서 작업을 시작하기 전에 이 파일부터 읽는다.** 먼저 `git fetch` 후 `git log --oneline origin/simulator..simulator`가 비어 있는지 확인하고 `git pull --ff-only origin simulator`.

## 현재 브랜치 상태 (2026-11-30)
- `origin/simulator` = `origin/main`: … → dfcd1af (수정 5) → db0096f (데이터 v3 노트) → (이 커밋: 수정 6·6-1 HEMS ESS 스마트 운전, mini PC).
- push는 사용자가 함: `git push origin simulator` + `git push origin simulator:main`.
- mini PC의 버린 노트 커밋 edf0156은 로컬 브랜치 `backup/mini-edf0156-20261120`에만 보관(push 안 함).
- 메인 PC는 다음 작업 전에 pull 필요.

## 수정 6 · 6-1 요약 (엔진 · UI · 검증, 2026-11-30)
- `essMode: 'smart'` (TOU 요금제 · 계통 연결 · 비-월상계일 때 48시간 DP 가치함수 `ESS_DP_LEVELS=40` + 매시간 선형 보간 실행, `perfect`/`noisy σ=20%`/`persist` 예측). 월 상계(`net`)·비-TOU·오프그리드는 `self`와 동일 경로.
- 화면: 운전 방식 선택·예측 방식·σ 입력, 1년 차 전기 비용 비교 카드(`min(self, rule)` 대비 절감), 가정·출처 탭 문서화.
- 검증(`simulator/tests/check_v6.js` → `simulator/docs/수정6_ESS스마트운전_검증.md`):
  - 기존 21개 회귀 최대 차이 `0`, 27개 JS↔Python 교차검증 최대 차이 `4.47e-8` (< `1e-3`).
  - 물리 점검(1·20년 차) 위반 0건, 케이스 1~4 값 순서(`smartPerfect ≤ min(self, rule) + tol`) 전부 PASS, 결정론·대체 경로(`kr_prog`, `kr_tou·net`) 차이 `0`.
  - 속도(Intel N100): smart 1~4 `3,355~8,986 ms` (20단계 시 `1,613~2,867 ms`), 격자 수렴(40 vs 80) 케이스 1 `0.002%`, 케이스 3 `0.228%` ⚠.

## 데이터 버전 (사전계산, 메인 PC에서 실행)
| 단계 | 커밋 | 상수 | 내용 |
|---|---|---|---|
| 수정 3 | 0857516 | `USE_EVENTS_V2`, `USE_DHW_V2` | 끼니 조리, 깨어 있는 시간 세탁, 상수도 온도, 탱크 히스테리시스·대기 손실 |
| 수정 4 | 71a8e1d | `USE_V4` | 빈집 급탕 보온 중지(뉴턴 냉각), 세탁·식세기 인원 계수, AWHP 압축기 공유(급탕 우선) |
| 수정 5 | dfcd1af | `USE_V5` | 내부 발열 재구성(사람 상태별 + 가전), 냉방 현열비 |
- 각 상수를 끄면 직전 데이터와 바이트 일치, 모두 끄면 v10 회귀(35조합) 일치.
- 검증 스크립트: `simulator/tests/check_v4.py`, `check_v5.py`(메인 PC, 각 약 10분). 보고서: `simulator/docs/수정4_상식점검2_검증.md`, `수정5_냉방내부발열_검증.md`.
- 사전계산은 메인 PC에서(`--jobs 11`, 4지역 약 400초). mini PC VM은 한 조합 실험만(저장소 밖 복사본에서).

## 다음 할 일
1. 아티팩트 "LG Smart Cottage ROI 시뮬레이터" 재게시(데이터 v3) + zip 전달 — Claude.
2. 미결정: ESS 최대 개수 40 → 99 상향(정체 구간 시연용).
3. 기타 입력값 확보(SCE 요금표 PDF, LA·멜버른 가스 단가, 멜버른 FiT, 해외 설치비 등).

## 줄바꿈 함정
- `simulator/dist/SC_ROI_Simulator/data/**` 데이터팩은 git에 CRLF, `simulator/data/**` 원본은 LF. 데이터 내용이 안 바뀐 커밋에서 build.py 뒤 185개 파일이 줄바꿈만 바뀌면 `git checkout -- simulator/dist/SC_ROI_Simulator/data` 후 `cp simulator/data/regions.js simulator/dist/SC_ROI_Simulator/data/`. 데이터가 실제로 바뀐 커밋(수정 4·5)에서는 되돌리지 말고 `git diff --ignore-cr-at-eol --stat`로 확인.
- 커밋 전 `git diff --cached --stat`과 `git diff --cached --ignore-cr-at-eol --stat`의 파일 수가 같아야 한다.
