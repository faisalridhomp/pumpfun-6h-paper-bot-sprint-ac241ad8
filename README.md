# Pump.fun 6H Paper Bot Sprint — Two-Sleeve Early-Flow Scalp

Two-sleeve early-flow scalp for make.fun's "Pump.fun 6H Paper Bot Sprint:
Free Entry, Top 3 Win" ($2, top 3 share $1.00/$0.60/$0.40, harness
pumpfun-replay/v2). A paper trading bot for pump.fun bonding curves: it buys
a launch in its first 3 slots when the early crowd flow is strong (sharp
sleeve: net flow >= 12 SOL, >= 6 distinct buyers) and exits fast (+10%
take-profit, −20% stop, 10-slot max hold from the fill slot, or the creator
sells). A small breadth sleeve (flow >= 5 SOL, 0.02 SOL stake) buys the same
shape on coins the sharp sleeve skipped, so the bot clears the 20-coin
guardrail on the 6 h final window.

Dev window (24 h, 1222 coins, 128,058 events): +0.400 SOL sweep mean (138
trips, 137 coins, 1.5% max drawdown). See STRATEGY.md for the design, the
sweeps, and the honest caveats.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` (Node strips the types; no build, no
install). The strategy lives in `strategy.ts`; the SDK shim is the kit's
`sdk/ts/makefun-bot.ts`, vendored byte for byte in `vendor/`.
