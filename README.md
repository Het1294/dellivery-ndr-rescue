# Dellivery NDR Rescue

An AI agent that messages customers after a failed cash-on-delivery attempt, agrees a fix in English, Hinglish, Hindi or Tamil, and saves the result to Dellivery's transport system (TMS). The NDR desk can watch every chat and take over.

- **Live app:** `https://dellivery-ndr-rescue-fzgd.onrender.com` · console at `/console` · health at `/healthz`
- **Docs:** [discovery note](docs/discovery.md) · [architecture and decisions](docs/architecture.md) · eval reports: [300 pack conversations](eval/report-pack.md), [our harder set](eval/report-hard.md)

## Run it

Needs Node 22.18 or newer. There is no build step.

```bash
npm install
npm run dev        # http://localhost:3000 with a mock TMS that fails on purpose
npm test           # unit and integration tests
npm run eval       # 300 pack conversations; "node eval/run.ts hard" for the harder set
npm run smoke      # live check against the real TMS sandbox
```

## Try it

1. Open `/console` and pick a conversation.
2. Choose **Open customer chat**, reply `parso shaam ko bhej do`, then `haan`.
3. Back in the console you see the outcome, the TMS write and the timeline.
4. **Take over** silences the agent. **Simulate 10 customers** plays scripted customers from the pack through the real agent and TMS.

## Test hooks

Enabled with `EVAL_HOOKS=1`.

```
POST /api/eval/conversations                 {"awb","tms_api_key"} -> {"conversation_id","messages":[{"text"}]}
POST /api/eval/conversations/{id}/messages   {"text"}              -> {"messages":[{"text"}]}
```

The second call returns after the TMS write is finished. If the TMS stays down for about 50 seconds, the reply says the request is still being saved, and a background job completes it.

## Requirements

| | Where |
|---|---|
| M1 Discovery | `docs/discovery.md` |
| M2 TMS client: retries, backoff, rate limit, pagination, idempotency | `src/tms/client.ts`, `write()` in `src/service.ts`, `test/tms.test.ts` |
| M3 Agent: reasons, languages, structured outcome, confirm, one reminder, polite close | `src/service.ts`, `src/agent/` |
| M4 Write-back and timeline | outbox in `src/service.ts`; timeline in the console |
| M5 Console: filters, chat, takeover, metrics | `public/console.html`, `src/metrics.ts` |
| M6 PII masking, no promises, STOP | `src/pii.ts`, `src/agent/replies.ts`, `optOut()` in `src/service.ts` |
| G1 Eval harness and ₹ per rescue | `eval/run.ts`, Report button |
| G2 Brand config | `src/brands.ts`, Brands button |
| Bonus | Pincode serviceability check; replies in Hindi and Tamil script |

Outbound voice calls are not built.

## If the TMS sandbox gives no key

The app asks for a key every three minutes. Until it gets one, the console shows 120 shipments from the pilot pack on a built-in stand-in TMS, under a clear **Sample data** banner. They have their own source and never count in pilot metrics. The test hooks are not affected: they always use the real TMS with the key in the request.

## Eval results, read honestly

- **300 pack conversations: 300 correct.** This is the set used while building, and it holds only 130 distinct conversations.
- **54 new phrasings on first run: 49 correct (91%).** We wrote these after the rules were frozen. The five misses, three of them opt-outs, were then fixed, and the hard set now passes 134 of 134. It is no longer an unseen set.
- Both runs use rules only and a mock TMS with 12% errors and 15% lost responses. Correctness is judged from the final TMS state.

## Deploy

1. Create a free Postgres at [neon.tech](https://neon.tech) and copy the connection string.
2. On [Render](https://render.com): New, Blueprint, pick this repository. Paste `DATABASE_URL`. Add `LLM_API_KEY` if you have one.
3. On first start the app creates its own TMS sandbox key and begins reading the feed. This takes a few minutes because of the rate limit.
4. In GitHub, set the Actions variable `APP_URL` to the live URL so the keepalive job stops the free instance from sleeping.
5. Check the result: `npm run smoke -- https://your-app.onrender.com`

Without `DATABASE_URL` the app uses a local SQLite file, which a free host deletes on restart.

All settings are listed in `.env.example`. The console is open by default because the data is synthetic. Set `CONSOLE_PASSWORD` for anything real.
