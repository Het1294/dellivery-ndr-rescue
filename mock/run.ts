import { MockTMS } from './tms.ts';
const m = await new MockTMS().listen(Number(process.env.MOCK_PORT ?? 4010));
m.faults.error500 = 0.1; m.faults.loseResponse = 0.1;
console.log(`mock TMS on ${m.url} (10% errors, 10% lost responses)`);
