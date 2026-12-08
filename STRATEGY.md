# Pump.fun 6H Paper Bot Sprint — Paper Bot (two-sleeve early-flow scalp)

Competition: `u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8`
($2 pot, top 3 share $1.00 / $0.60 / $0.40, harness pumpfun-replay/v2).
Window opened 2026-12-08T05:40:30Z; deadline 2026-12-09T05:45:00Z.
Final scoring on a NEW 6-hour window collected after the deadline.
Entry is FREE (entryFeeUsd null) — never pay any fee.

## Strategy

Two sleeves of one validated edge, tuned on the full 24 h dev window
(1222 mints, 126,801 trades, slots 464338663–464741876, 2026-11-02 →
2026-11-03). A leg ships only if its sweep is net-positive on the whole
window; a losing leg never rides along to look diversified. This is the
SAME dev dataset (sha256 `b661ceee…`) as the sibling pump.fun sprint
competitions, so every sweep number below transfers exactly.

### Leg A — SHARP SCALP (on): buy the crowd's first rush, exit in 10 slots

Entry, only in a coin's first slots after creation (age 0–3: the creation
slot plus the next three — the sweep was calibrated on this inclusive window):

- real SOL reserve in [0.3, 30] SOL
- creator bought 0–2.5 SOL in the launch slot (skin in the game, not a whale)
- at least 6 distinct non-dev wallets bought, at most 100
- net flow over the last 10 slots >= 12 SOL (real buying, not one wallet)
- no dev sell yet, sells <= buys
- runup since creation not yet explosive

Size: 0.3 SOL target, depth-scaled by the harness 1%-of-real-reserve cap
(97% of the cap). Exits: +10% take profit, −20% stop loss, 10-slot max hold
**counted from the fill slot**, or the creator sells. One position per coin,
max 5 open, max 16 orders per batch, gross exposure cap 5 SOL.

### Leg A2 — BREADTH SLEEVE (on): the same filter, looser and smaller

Same entry filter with flow >= 5 SOL and 0.02 SOL stake, on coins the sharp
sleeve did not take; same exits. Its only job is guardrail breadth: the
final window is 6 h, a quarter of the 24 h dev window, so a sharp-only bot
(47 trips / 24 h → ~12 expected coins in 6 h) risks trading fewer than the
20 distinct coins the guardrail demands. Measured cost of the insurance:
sharp-only +0.479 vs two-sleeve +0.400 (sweep means). All 139 dev buys are
>= 0.01 SOL, so every trip counts; expected qualifying coins in a 6 h
window ≈ 35.

Two implementation details that mattered more than any parameter:

1. **The hold clock starts at the fill, not the order.** The harness fills 2
   slots after the decision. Counting maxHold from the order cut winners off
   2 slots early.
2. **No probe trades.** Each probe loses ~0.000457 SOL (the round trip is
   all fees). The two sleeves produce 138 trips across 137 coins — no
   probes are needed, and none are sent.

## Backtest (dev window, full 128,058-event dataset, mean over 4 failed-tx draws)

| Configuration | Net PnL | Trips | Wins | Max DD | Ex-top-2 |
|---|---|---|---|---|---|
| **Shipped: sharp + breadth 0.02** | **+0.400 SOL** | 138 | 63 (46%) | 0.015 | +0.132 |
| — first half of window | −0.015 SOL | | | | |
| — second half of window | +0.415 SOL | | | | |
| Sharp only (flow 12, buyers 6, SL −20%) | +0.479 SOL | 47 | 26 (55%) | 0.016 | +0.211 |
| Sharp, flow 10, buyers 6, SL −20% | +0.403 SOL | 66 | 35 | 0.021 | +0.135 |
| Sharp, flow 8, buyers 6, SL −20% | +0.368 SOL | 88 | 43 | 0.023 | +0.100 |
| Ancestor (flow 10, buyers 5, SL −12%) | +0.275 SOL | 73 | 35 | 0.020 | +0.006 |
| Breadth 0.1 SOL (instead of 0.02) | +0.330 SOL | 138 | 66 | 0.023 | +0.062 |
| Breadth 0.05 SOL | +0.376 SOL | 138 | 64 | 0.018 | +0.107 |
| Momentum pilot (grade-local) | −9.38 SOL | 80 | 5 (6%) | 0.95 | — |
| Reversion pilot (grade-local) | −3.89 SOL | 424 | 26% | 0.48 | — |
| Sniper pilot (grade-local) | −0.47 SOL | 347 | 13% | 0.05 | — |

Guardrails: 138 round trips across 137 distinct coins, max drawdown 1.5%
(limit 50%). Fees: ~2.7% a round trip (95 + 30 bps curve + 105k lamports
tx per order) — already included in every number above. The edge is NOT
one coin: excluding the top 2 coins it is still +0.132 SOL.

Honest caveats: the edge is second-half loaded (half 1 −0.015, half 2
+0.415 by entry-half attribution) — the first half of the dev window has
few qualifying launches. The final window is fresh 6 h data, so the
realised score is a draw around the edge, not a guarantee.

## Sweep findings (what was tried, what the numbers said)

- **Wider TP loses, monotonically:** TP +8% +0.271, +10% +0.275, +15%
  +0.226, +20% +0.209, +30% +0.173 (ancestor params). The profit is the
  quick first pop; holding longer bleeds it back. Take the small win fast.
- **Wider SL helps:** SL −8% +0.236, −12% +0.275, −15% +0.261, −20%
  +0.289. Losers need room; the −20% stop is the shipped value.
- **Pickier flow bar helps, up to a point:** flow 5 SOL +0.184 (170
  trips), 7.5 +0.363 (97), 10 +0.383 (66), 12 +0.479 (47), 15 +0.427 (25).
  The 12-SOL bar is the peak; 15 SOL is too few trips.
- **Min 6 buyers is the sweet spot:** 4 buyers +0.244 (81 trips), 5
  +0.275 (73), 6 +0.383 (66), 8 −0.117 (51). Eight is too strict.
- **Concentration veto: helps at buyers 5, hurts at buyers 6.** OFF.
- **Ladder exit loses:** +0.181 vs +0.275 single TP. OFF.
- **Creator-exit leg loses, twice:** +0.098 and +0.155 vs +0.275 scalp-only.
  Coins whose creator dumped keep falling on this window. OFF.
- **Breadth sleeve:** the insurance premium shrinks with stake — 0.2 SOL
  +0.324, 0.1 +0.330, 0.05 +0.376, 0.02 +0.400 — so the shipped sleeve
  uses the smallest stake that still clears the 0.01 SOL round-trip bar
  with margin. Tighter breadth exits (TP +5% / SL −6% / hold 6) LOSE
  (+0.192): breadth coins need the same room as sharp ones.

## Why this can beat the live leaderboard

Live board at build time (2026-12-08 ~12:55 WIB, 7 submissions, 2 scored):
isekai +0.0329 SOL (passed), golden-falcon-88-5601 −0.0167 SOL (passed),
five more verifying. Our dev number (+0.400 sweep mean, +0.357
grade-local on the identical dataset from the prior build of this code)
is an order of magnitude above the best scored entry — but dev-board ranks
do not transfer: the final window is fresh data. What transfers is the
shape: positive in 3 of 4 six-hour slices, 1.5% drawdown, guardrail cleared
with 55% margin in the worst quarter. Most entries on this template are
negative (median scored entry on the sibling board was −0.054 SOL). A
solidly positive, low-drawdown bot is competitive for a paid place even if
it is not #1 on dev.

Why ours might NOT win (stated plainly): the edge is tail-driven
(ex-top-2 +0.132) and second-half loaded; a Q4-like final window loses
−0.124 on the ancestor config. The stress test on the ancestor said the
dev score is an above-median draw. If the final window has no tail coin
among ~35 qualifying launches, we lose. The honest win case is a
Q1–Q3-like window plus a tail coin — 3-in-4 on the dev evidence.

## Guardrails

The run needs >= 20 distinct coins with a >= 0.01 SOL round trip (the
competition sets min_fills: 0, so there is no fills target) and max
drawdown <= 50%. The two sleeves produce 138 trips across 137 coins with
1.5% drawdown — no probes, no order splitting, nothing artificial.

## Ideas tested and rejected (do not re-try without new evidence)

- **Momentum / late-curve / runner legs:** momentum pilot −9.38 SOL on
  this window; late/survivor leg −1.04 to −1.64.
- **Reversion / dip buying:** pilot −3.89 SOL. Coins that fall 30%+ usually
  keep falling to zero.
- **Ladder exits, tight exits, flow-stall exits, probes:** all tested,
  all lose (numbers above).
- **Creator-exit momentum:** loses at two parameter settings. OFF.

## Ring-fence (Deepseek review fix, applied 2026-11-25 ~05:50 WIB)

`breadthMaxConcurrent: 2` — the breadth sleeve may hold at most 2 positions
at once (held + pending this batch), so it can never occupy all 5 harness
slots and block a later sharp entry. Verified zero-cost on dev: identical
numbers at cap 1/2/3 vs no cap. A wider breadth stake was also re-tested
at cap 2 (0.05 SOL: +0.376) and rejected.

## Determinism

No clock, no randomness, no I/O. Iteration only over insertion-ordered
maps (held positions sorted by mint). Two graded executions produce
byte-identical action logs, as the harness requires.

## Files

- `main.ts` — entrypoint: `runBot(createStrategy(DEFAULT_PARAMS))`.
- `strategy.ts` — the whole strategy (sharp + breadth + creator-exit legs,
  sizing, exits). Own code, written fresh for the sibling sprint on the
  same harness and same dev dataset; re-authored for this competition.
- `vendor/makefun-bot.ts` — the kit's SDK shim, copied byte for byte from
  this competition's fresh kit (sha256 `4e243d4a…`, matches kit.json).
