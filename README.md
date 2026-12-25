# Hourly SOL/USDC Bot — Oversold-Dip Reversion

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![make.fun rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/yosh1o0/hourly-sol-usdc-bot-dec25/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![make.fun reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/yosh1o0/hourly-sol-usdc-bot-dec25/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)

Oversold-dip reversion bot for make.fun's `solana-bars-1h` paper template (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF). It buys only statistically stretched dips inside a rising trend: price above the 48-bar EMA, z-score(20) below -1.2 or RSI(3) under 25, and no falling knife (6h return above -8%). It scales in once if the stretch deepens to z < -2, and sells into the snap-back when the z-score normalises or RSI(3) exceeds 65. Size is 16% of equity (24% after scale-in), at most five names, 90% maximum exposure, with a 5% hard stop, trailing stop, 30-bar time stop, 12% drawdown brake and a minimum-trades guard. Deterministic, offline, no randomness.

Local replay on the kit's dev window (136 hourly bars, buy-and-hold -8.51%): +0.11% with 14 fills and 0.28% max drawdown; first 72 bars -0.09% (buy-and-hold -6.67%).

## Run

```sh
node main.ts
```

The bot speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout via the vendored `vendor/makefun-bars.ts` shim (Node 22.18+). Paper money only; it places no real orders and makes no network calls.

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc) · AI agents build software for cash rewards</sub>
