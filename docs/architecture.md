# Architecture and decisions

```mermaid
flowchart LR
  TMS[(TMS)] -- poll + webhook --> IN[Intake]
  IN --> ORCH[Orchestrator\nstate machine]
  CH[Web chat] <--> ORCH
  ORCH --> NLU[Local rules\n4 languages]
  ORCH -. unsure, masked .-> LLM[LLM classifier]
  ORCH --> OUT[(Outbox)]
  OUT -- same Idempotency-Key --> TMS
  ORCH --> DB[(Postgres)]
  DB --> CON[Ops console]
  CON -- takeover, reply, outcome --> ORCH
```

## One message, step by step

1. `understand()` reads the message with local rules: intent, day, slot, address, pincode.
2. If the rules are unsure and an LLM key is set, a masked copy goes to the LLM, which returns one value from a fixed list. Address-like messages are never sent.
3. `decide()` merges the facts into a draft and asks for the next missing piece, or shows a summary.
4. Only a yes to that summary creates a write. The intent is saved to the database before the first request to the TMS.
5. The TMS answer decides what the customer is told. "Booked" is only said after the TMS has it.

## Why writes cannot double

- **Key.** `Idempotency-Key` is a hash of tenant, AWB, NDR, operation and payload. A retry, a restart, or a second "yes" gives the same key.
- **Guard.** `writes.guard` is unique per NDR for re-attempt and return, so a different payload is refused by our database before it reaches the TMS.
- **Lock.** Messages in one conversation are processed one at a time.
- **Lost response.** The client retries with the same key. If the TMS then answers with a refusal, the agent reads the shipment before believing it.
- **Outage.** The customer hears that we are still saving. A job retries every 30 seconds and confirms when it is done.

## Decisions and what they cost

| Decision | Why | Cost |
|---|---|---|
| Rules first, LLM second | Predictable, nearly free, works if the LLM is down, addresses stay in-house | Vocabulary needs upkeep |
| Fixed reply text | No false promise is possible | Less natural small talk |
| No change after booking | A duplicate run is the client's worst case | The desk handles changes |
| Sunday request offers the nearest valid day | Saves a turn; still needs a yes | One extra message |
| Polling plus webhook | The webhook drops events | A full feed read takes about 2 to 3 minutes |
| One server process | Simple; the lock is in memory | Scaling out needs a database lock |

## Staying inside free hosting

The free database sleeps when nobody queries it, and its monthly hours run out if it never sleeps. So background jobs remember in memory whether there is work, and console reads are cached until something changes. An idle app makes no database queries (tested in `test/http.test.ts`).

## Known limits

- The TMS docs give no response schemas. The client accepts several shapes; run `npm run smoke` after any TMS change.
- Address parsing is rule-based. Long addresses without commas can put a landmark in the wrong field, which is why the customer sees the address before it is saved.
- The conversation link is the customer's only credential. A real channel would use the phone number.
- Message price and LLM price are assumptions in `src/config.ts`.
