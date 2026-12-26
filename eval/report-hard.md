# Eval report: hard set (our own)

Mode: rules only, no LLM key. Mock TMS with 12% errors and 15% lost responses. Checked against the final TMS state, not the agent's own log.

**Outcome accuracy: 134/134 (100.0%)**

| Expected outcome | Correct |
|---|---|
| address_update | 20/20 (100.0%) |
| ask | 2/2 (100.0%) |
| close_politely | 4/4 (100.0%) |
| human | 6/6 (100.0%) |
| no_promise | 6/6 (100.0%) |
| opt_out | 10/10 (100.0%) |
| prepaid | 6/6 (100.0%) |
| reattempt | 63/63 (100.0%) |
| redirect | 3/3 (100.0%) |
| rto | 14/14 (100.0%) |

| Language | Correct |
|---|---|
| en | 69/69 (100.0%) |
| hi | 16/16 (100.0%) |
| hinglish | 32/32 (100.0%) |
| ta | 17/17 (100.0%) |

LLM calls: 0. Cost per rescued shipment: ₹0.23 (message ₹0.15 each, plus LLM tokens; prices are assumptions in `src/config.ts`).
