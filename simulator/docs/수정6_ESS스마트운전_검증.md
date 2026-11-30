# 수정 6: HEMS ESS 스마트 운전 검증 보고서

- 실행 시각: 2026-11-30 06:45:16
- 실행 환경: Node v24.11.0, Intel(R) N100
- 시나리오 수: 기존 21개 + 신규 smart 6개 = 총 27개

## 1. 기존 21개 케이스 회귀 검증
- 기준 파일: `%TEMP%\js_before.json` (21개)
- 최대 절대 차이: **0** → **PASS**

## 2. JS vs Python 교차검증 (27개 전체)
- 최대 절대 차이: **4.470348358154297e-8** (< 1e-3 기준 → **PASS**)

## 3. 물리 점검 (smart 케이스 1~4, 1년 차 & 마지막 해)
| 케이스 | 지역 · 요금제 | 연도 | SOC 범위 위반 | 충·방전 pmax 위반 | 배터리 역송 위반 | 미허용 계통충전 위반 | 에너지 수지 오차 (kWh) | 판정 |
|---|---|---|---|---|---|---|---|---|
| smart 1 | us_la · sce_prime | 1년 차 | 0건 | 0건 | 0건 | 0건 | 1.16e-10 | PASS |
| smart 1 | us_la · sce_prime | 20년 차 | 0건 | 0건 | 0건 | 0건 | 1.91e-11 | PASS |
| smart 2 | us_la · sce_prime | 1년 차 | 0건 | 0건 | 0건 | 0건 | 1.13e-10 | PASS |
| smart 2 | us_la · sce_prime | 20년 차 | 0건 | 0건 | 0건 | 0건 | 5.02e-11 | PASS |
| smart 3 | au_mel · vdo_jemena_tou | 1년 차 | 0건 | 0건 | 0건 | 0건 | 7.46e-11 | PASS |
| smart 3 | au_mel · vdo_jemena_tou | 20년 차 | 0건 | 0건 | 0건 | 0건 | 7.07e-11 | PASS |
| smart 4 | au_mel · vdo_jemena_mps | 1년 차 | 0건 | 0건 | 0건 | 0건 | 1.39e-11 | PASS |
| smart 4 | au_mel · vdo_jemena_mps | 20년 차 | 0건 | 0건 | 0건 | 0건 | 2.25e-11 | PASS |

## 4. 운전 방식별 비용 순서 검증 (1년 차 정상 상태)
| 케이스 | 매전 | 자가소비 우선 (self) | TOU 규칙 (rule) | 완벽 예측 (smartPerfect) | 기준 B = min(self, rule) | 허용 오차 | 판정 |
|---|---|---|---|---|---|---|---|
| smart 1 | fit | 353,858원 | 463,460원 | 348,814원 | 353,858원 | 708원 | PASS |
| smart 2 | none | 525,244원 | 927,228원 | 513,892원 | 525,244원 | 1,050원 | PASS |
| smart 3 | fit | 354,276원 | 353,106원 | 349,772원 | 353,106원 | 706원 | PASS |
| smart 4 | tou | 116,134원 | 96,850원 | -89,511원 | 96,850원 | 194원 | PASS |
| smart 5 | net | 89,560원 | 437,060원 | 89,560원 | - | - | 참고 (월 상계 → self 동일) |

### 케이스 1~4 연간 수전·역송 및 TOU 구간별 수전량 (kWh)
| 케이스 | 운전 | 연간 수전 (kWh) | 연간 역송 (kWh) | TOU 구간별 수전 (kWh) |
|---|---|---|---|---|
| smart 1 | self | 281.1 | 2448.4 | 슈퍼 오프피크 9.4, 오프피크 239.1, 미드피크 32.2, 온피크 0.4 |
| smart 1 | rule | 671.2 | 2881.8 | 슈퍼 오프피크 22.8, 오프피크 621.1, 미드피크 26.9, 온피크 0.4 |
| smart 1 | smartPerfect | 281.5 | 2448.9 | 슈퍼 오프피크 19.0, 오프피크 251.0, 미드피크 11.2, 온피크 0.4 |
| smart 2 | self | 281.1 | 0.0 | 슈퍼 오프피크 9.4, 오프피크 239.1, 미드피크 32.2, 온피크 0.4 |
| smart 2 | rule | 1423.6 | 0.0 | 슈퍼 오프피크 183.7, 오프피크 1231.8, 미드피크 7.7, 온피크 0.4 |
| smart 2 | smartPerfect | 290.3 | 0.0 | 슈퍼 오프피크 109.9, 오프피크 180.0, 미드피크 0.0, 온피크 0.4 |
| smart 3 | self | 139.2 | 3501.5 | 솔라 소크(11~16시) 0.5, 오프피크 110.7, 피크(16~21시) 28.0 |
| smart 3 | rule | 163.1 | 3520.4 | 솔라 소크(11~16시) 74.6, 오프피크 78.6, 피크(16~21시) 9.8 |
| smart 3 | smartPerfect | 156.4 | 3509.4 | 솔라 소크(11~16시) 106.3, 오프피크 48.5, 피크(16~21시) 1.6 |
| smart 4 | self | 61.8 | 2467.8 | 무료(11~14시) 12.6, 솔라 소크(14~16시) 0.0, 오프피크(21~11시) 39.8, 피크(16~21시) 9.4 |
| smart 4 | rule | 183.5 | 2603.1 | 무료(11~14시) 170.6, 솔라 소크(14~16시) 0.0, 오프피크(21~11시) 11.4, 피크(16~21시) 1.5 |
| smart 4 | smartPerfect | 373.2 | 2813.8 | 무료(11~14시) 170.6, 솔라 소크(14~16시) 0.6, 오프피크(21~11시) 201.9, 피크(16~21시) 0.0 |

## 5. 예측 방식별 1년 차 비용 비교 (케이스 1 · 3, 보고용)
| 케이스 | perfect | noisy σ=10% | noisy σ=20% | noisy σ=40% | persist | 비고 |
|---|---|---|---|---|---|---|
| smart 1 (us_la · sce_prime) | 348,814원 | 362,708원 | 369,180원 | 407,317원 | 379,608원 | 완벽 예측이 최저 비용 |
| smart 3 (au_mel · vdo_jemena_tou) | 349,772원 | 379,525원 | 380,613원 | 381,588원 | 392,445원 | 완벽 예측이 최저 비용 |

## 6. 결정론 검증 (smart 케이스 1~6, 2회 실행 바이트 비교)
- smart 1 (C72_3_100, sce_prime): 바이트 동일 (**PASS**)
- smart 2 (C72_3_100, sce_prime): 바이트 동일 (**PASS**)
- smart 3 (D45_2_70, vdo_jemena_tou): 바이트 동일 (**PASS**)
- smart 4 (D45_2_70, vdo_jemena_mps): 바이트 동일 (**PASS**)
- smart 5 (D45_2_70, kr_tou): 바이트 동일 (**PASS**)
- smart 6 (C72_3_100, kr_prog): 바이트 동일 (**PASS**)

## 7. 대체 경로 검증 (비-TOU 및 월 상계)
- 케이스 6 (`kr_prog`, `smart` vs `self`): 최대 절대 차이 **0**, `essSmart` 미생성: true → **PASS**
- 케이스 5 (`kr_tou · net`, `smart` vs `self`): `years·kpi` 최대 절대 차이 **0**, `essSmart.note='net'`: true → **PASS**

## 8. 실행 속도 (Node.js `simulate` 소요 시간)
| # | 키 | 지역 | 요금제 | ESS 모드 | 소요 시간 (ms) |
|---|---|---|---|---|---|
| 1 | C72_3_100 | kr_central | kr_prog | self | 74 |
| 2 | C54_1_30 | kr_central | kr_prog | self | 24 |
| 3 | D45_2_70 | kr_central | kr_tou | tou | 47 |
| 4 | C72_2_50 | kr_central | kr_tou | self | 26 |
| 5 | C72_3_100 | us_la | ladwp_r1a | self | 20 |
| 6 | C54_2_50 | us_la | ladwp_r1b | tou | 32 |
| 7 | D45_2_70 | au_mel | vdo_jemena_tou | tou | 34 |
| 8 | C72_1_10 | au_mel | vdo_jemena_flat | self | 21 |
| 9 | C72_3_100 | kr_central | kr_prog | self | 32 |
| 10 | C72_3_100 | us_la | sce_prime | tou | 35 |
| 11 | D45_2_70 | au_mel | vdo_jemena_mps | tou | 40 |
| 12 | C54_2_50 | us_la | sce_prime | self | 21 |
| 13 | C54_1_30 | au_mel | vdo_jemena_mps | self | 53 |
| 14 | C72_3_100 | kr_central | kr_prog | self | 15 |
| 15 | D45_2_70 | kr_central | kr_tou | tou(오프그리드) | 14 |
| 16 | D45_2_70 | au_mel | vdo_jemena_tou | tou(오프그리드) | 13 |
| 17 | C72_3_100 | kr_central | kr_tou | self | 51 |
| 18 | C72_1_30 | kr_central | kr_tou | self | 40 |
| 19 | C54_2_50 | us_la | sce_prime | self | 44 |
| 20 | D45_2_70 | au_mel | vdo_jemena_mps | tou | 57 |
| 21 | C72_3_100 | au_mel | vdo_jemena_tou | self | 44 |
| 22 | C72_3_100 | us_la | sce_prime | smart | 3355 |
| 23 | C72_3_100 | us_la | sce_prime | smart | 7966 |
| 24 | D45_2_70 | au_mel | vdo_jemena_tou | smart | 8986 |
| 25 | D45_2_70 | au_mel | vdo_jemena_mps | smart | 5321 |
| 26 | D45_2_70 | kr_central | kr_tou | smart | 16 |
| 27 | C72_3_100 | kr_central | kr_prog | smart | 20 |

### 속도 참고: `ESS_DP_LEVELS = 20` 비교 (3,000ms 초과 케이스 발생)
| 케이스 | 40단계 (ms) | 20단계 (ms) | 40단계 smart 비용 | 20단계 smart 비용 | 비용 차이 |
|---|---|---|---|---|---|
| smart 1 | 3355 | 1613 | 348,814원 | 348,683원 | -131원 |
| smart 2 | 7966 | 2747 | 549,661원 | 533,181원 | -16,480원 |
| smart 3 | 8986 | 2630 | 392,445원 | 372,489원 | -19,956원 |
| smart 4 | 5321 | 2867 | -81,467원 | -92,360원 | -10,893원 |

### 격자 수별 수렴 확인 (`ESS_DP_LEVELS` 20 / 40 / 80, 케이스 1 · 3 `smartPerfect`)
| 케이스 | 20단계 비용 (ms) | 40단계 비용 (ms) | 80단계 비용 (ms) | 40 vs 80 차이 (%) | 비고 |
|---|---|---|---|---|---|
| smart 1 | 348,683원 (1353ms) | 348,814원 (2777ms) | 348,808원 (6965ms) | 0.002% | 수렴 (< 0.2%) |
| smart 3 | 349,445원 (2492ms) | 349,772원 (6126ms) | 350,570원 (17265ms) | 0.228% | ⚠ 0.2% 초과 |

## 9. 효과 요약 (케이스 1~5, 1년 차 정상 상태 전기 비용)
| 케이스 | 지역 · 요금제 · 매전 · 예측 | self | rule | smart | smartPerfect | min(self, rule) 대비 smart 절감 |
|---|---|---|---|---|---|---|
| smart 1 | us_la · sce_prime · fit · perfect | 353,858원 | 463,460원 | 348,814원 | 348,814원 | 5,044원 (-1.4%) |
| smart 2 | us_la · sce_prime · none · noisy σ20 · 계통충전 | 525,244원 | 927,228원 | 549,661원 | 513,892원 | -24,417원 (+4.6%) |
| smart 3 | au_mel · vdo_jemena_tou · fit · persist · 계통충전 | 354,276원 | 353,106원 | 392,445원 | 349,772원 | -39,338원 (+11.1%) |
| smart 4 | au_mel · vdo_jemena_mps · tou · noisy σ40 | 116,134원 | 96,850원 | -81,467원 | -89,511원 | 178,317원 (-184.1%) |
| smart 5 | kr_central · kr_tou · net · perfect · 계통충전 | 89,560원 | 437,060원 | 89,560원 | 89,560원 | 0원 (0.0%, 월 상계 자가소비 동일) |
