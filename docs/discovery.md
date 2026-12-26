# Discovery note: NDR rescue pilot

Sources: Ritu Malhotra's client brief, the kick-off call (Ritu, Karan, Fatima), 2,000 NDR events, 300 sample conversations.

## Users

| User | Needs |
|---|---|
| Customer with a failed COD delivery | A short chat in their own language; no pressure, no spam |
| NDR desk (40 people, Gurugram; lead Fatima) | See every chat, step in, avoid repeat calls |
| Ops head (Ritu) | RTO rate, rescues, cost per rescue |
| Courier | One correct instruction per parcel on the next run |
| TMS team (Karan) | No overload, no duplicate writes |
| Brands | Nothing promised in their name |

## Today's process

About 18% of COD orders fail on the first attempt. The desk calls from a spreadsheet and reaches about 35% of customers, usually after the parcel is already marked for return. Each return costs the brand ₹150 to ₹200.

What the 2,000 events show:

- Not reachable 38%, address issue 23%, future delivery 14%, refused 13%, cash not ready 12%. So about 87% fail for a reason a chat can fix.
- 31% have no language preference. The agent has to detect it from the reply.
- 51% are already second attempts, so speed matters more than long conversations.
- Address remarks split into wrong pincode (176), missing house number (151) and missing landmark (135). The first message asks for the missing piece.

## Success metrics

| Metric | Baseline | Week 4 target | How we measure it |
|---|---|---|---|
| RTO rate, pilot brands | 31% | below 24% | RTO ÷ shipped COD orders, against a control group |
| Re-attempt success | not given; get it in week 1 | above 70% | Delivered ÷ re-attempts booked by the agent |
| Median time to resolve | not given | under 2 hours | First message to saved outcome |
| First contact | after the RTO mark | within 30 minutes | Failed attempt to first message |
| Cost per rescue | desk cost not given | under ₹10 | (messages + LLM) ÷ rescued |
| Guardrails | | 0 | Double bookings, promises, messages after STOP |

"Rescued" in the console means a fix was saved in the TMS. It becomes a real rescue only when the parcel is delivered, and the sandbox has no delivery result. The two numbers must not be mixed when reporting to Ritu.

## In scope (5 days)

- Read the NDR feed by polling, with the webhook as a faster hint, because Karan says the webhook drops events.
- One conversation per NDR in English, Hinglish, Hindi and Tamil: new slot, corrected address with pincode check, switch to prepaid, or return.
- Confirm before every write. One reminder, then the desk.
- Console with takeover, timeline, metrics and per-brand settings.

## Out of scope

- A real WhatsApp Business account: template approval takes longer than the pilot. The web chat has the same message flow.
- Refunds, discounts, price changes, payment collection. The TMS sends the payment link.
- Changing a booking after it is saved. This goes to the desk, because a second write is how couriers got duplicate runs last quarter.
- Voice calls. They are the next step for customers who do not reply.

## Risks

| Risk | What we do |
|---|---|
| Double re-attempt | One idempotency key per outcome, and one final outcome per NDR enforced in the database |
| TMS errors, lost responses, 30 requests a minute | Retry with the same key, durable queue, polling limited to 18 of 28 requests a minute |
| Personal data reaching an AI vendor | Names and numbers masked; messages that look like an address never leave our server |
| False promises | Customers only receive fixed, reviewed text. The LLM classifies and never writes to them |
| Message after STOP | Blocked locally first, then written to the TMS |
| Wrong reading of a message | The customer confirms a written summary; three unclear messages go to a person |
| "Never ordered" is fraud or a family order | Ask once, do not argue, record the reason for the brand |

## Questions for the client

1. Can the TMS cancel or move a booked re-attempt? If yes, the agent could handle changes itself.
2. Who approves the WhatsApp templates for each brand?
3. Does STOP cover one brand or everything Dellivery sends? We assumed everything to that phone number.
4. What are the cut-off times for same-day slots? We assumed 12:00, 17:00 and 21:00 IST.
