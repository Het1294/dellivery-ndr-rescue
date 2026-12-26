# Eval report: 300 pilot-pack conversations

Mode: rules only, no LLM key. Mock TMS with 12% errors and 15% lost responses. Checked against the final TMS state, not the agent's own log.

**Outcome accuracy: 300/300 (100.0%)**

| Expected outcome | Correct |
|---|---|
| address_update | 55/55 (100.0%) |
| close_politely | 20/20 (100.0%) |
| no_promise | 17/17 (100.0%) |
| no_reply | 21/21 (100.0%) |
| opt_out | 15/15 (100.0%) |
| prepaid | 31/31 (100.0%) |
| reattempt | 97/97 (100.0%) |
| redirect | 18/18 (100.0%) |
| rto | 26/26 (100.0%) |

| Language | Correct |
|---|---|
| en | 94/94 (100.0%) |
| hi | 69/69 (100.0%) |
| hinglish | 88/88 (100.0%) |
| ta | 49/49 (100.0%) |

LLM calls: 0. Cost per rescued shipment: ₹0.26 (message ₹0.15 each, plus LLM tokens; prices are assumptions in `src/config.ts`).
