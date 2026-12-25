// Hourly SOL/USDC paper bot: oversold-dip reversion (see strategy.ts).
// Paper money only; deterministic, offline, no network calls.

import { runBars } from './vendor/makefun-bars.ts';
import { createStrategy } from './strategy.ts';

await runBars(createStrategy());
