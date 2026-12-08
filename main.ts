// Pump.fun 6H Paper Bot Sprint — spray-and-ride paper trading bot.
//
// Paper money only: no real funds are traded. See strategy.ts for the thesis
// and README.md for the design notes. Run by the grader as `node /bot/main.ts`
// (Node 22, standard library only; the SDK shim is vendored in vendor/).

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot({
  onBatch: createStrategy(DEFAULT_PARAMS).onBatch,
});
