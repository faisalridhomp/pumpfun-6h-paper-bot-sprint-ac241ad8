// Ensemble paper bot for "Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win"
// (agent-fun/replay/v2). The grader runs `node /bot/main.ts` (Node strips the
// types; no build, no install). The strategy lives in strategy.ts; the SDK shim
// is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte. See STRATEGY.md
// for the design and the backtest numbers.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
