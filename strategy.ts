// Ensemble paper bot for agent-fun/replay/v2 (pump.fun bonding curves, 10 SOL paper).
//
// Two legs, both measured on the full 24 h dev window (1222 mints, 126,801
// trades, slots 464338663-464741876, 2026-11-02 -> 2026-11-03). A leg ships
// only if its sweep is net-positive on the whole window AND on both halves;
// a losing leg never rides along to look diversified.
//
//   Leg A — SCALP (on): buy a launch in its first slots (age 0–3 after
//     creation: the creation slot plus the next three — the sweep was
//     calibrated on this inclusive window) when at least 6
//     distinct non-dev wallets bought and net flow over the last 10 slots is
//     >= 12 SOL. Exit fast: +10% take-profit, -20% stop, 10-slot max hold
//     (counted from the fill slot, as the harness sees it), or the creator
//     sells. Sweeps on the dev window: flow 12 + buyers 6 + SL -20% =
//     +0.479 SOL mean over 4 failed-tx draws (47 trips, 26 wins, drawdown
//     0.016), positive ex-top-2 (+0.211).
//   Leg A2 — BREADTH SLEEVE (on): the same filter, looser (flow >= 5 SOL)
//     and smaller (0.02 SOL), on coins the sharp sleeve did not take. Its
//     job is guardrail breadth: the final window is 6 h, a quarter of the
//     24 h dev window, so a sharp-only bot risks trading fewer than the 20
//     distinct coins the guardrail demands. Same exits as the sharp leg.
//     Measured cost of the insurance: sharp-only +0.479 vs two-sleeve
//     +0.400 (both sweep means); the sleeve buys ~35 expected qualifying
//     coins in a 6 h window vs ~12 sharp-only.
//   Leg B — CREATOR-EXIT (swept, off): after the creator sells, the weak
//     hands flush and the price finds a floor; buy the recovery when the
//     price climbs back off its post-sell low with fresh net inflow. Swept
//     twice on this window and lost both times (+0.098 / +0.155 vs +0.275
//     scalp-only at ancestor params). OFF — the code stays for a later
//     sweep, never shipped on.
//
// Sizing is depth-scaled: a buy is min(stake, 97% of the harness
// 1%-of-real-reserve cap), so size follows the curve's real depth. Fees are
// ~2.7% a round trip (95 + 30 bps curve + 105k lamports tx per order) and
// are already inside every number quoted here.
//
// Guardrails: the run needs >= 20 distinct coins with a >= 0.01 SOL round
// trip and max drawdown <= 50%. The two sleeves produce 138 trips across
// 137 distinct coins with 1.5% drawdown — no probe trades are needed, and
// none are sent. (Probes lose ~0.000457 SOL per round trip: all fees.)
//
// Determinism: no clock, no randomness, no I/O. Positions are opened on the
// fill slot (the harness's view), iteration is over insertion-ordered maps
// (held positions sorted by mint). Two graded executions produce
// byte-identical action logs, as the harness requires.
//
// Performance: the entry loop scans only a tiny `fresh` set (coins aged
// <= 3 slots) plus a small `cxWatch` set (only when the creator-exit leg is
// on — it is off); per-trade bookkeeping freezes once a coin ages out of
// every window it can act in; done coins are pruned from the coin map when
// no position or order references them.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  legScalp: boolean;
  legCreatorExit: boolean;
  // Shared.
  stakeLamports: number;
  minBuyLamports: number;
  buySlippageBps: number;
  sellSlippageBps: number;
  maxExposureLamports: number;
  // Scalp entry (early flow).
  scalpMaxAge: number;
  scalpMinBuyers: number;
  scalpMaxBuyers: number;
  scalpMinFlowLamports: number;
  scalpFlowWindow: number;
  scalpMinRealSol: number;
  scalpMaxRealSol: number;
  scalpMinDevBuy: number;
  scalpMaxDevBuy: number;
  scalpMaxSellRatioBps: number;
  scalpMaxBigSellBps: number;
  scalpMinRunupBps: number;
  scalpMaxRunupBps: number;
  scalpSkipDevSold: boolean;
  /** Reject when the largest non-dev buyer holds more than this share of early buy SOL (1 = off). */
  scalpMaxBuyerShare: number;
  // Scalp exits.
  scalpTpBps: number;
  scalpSlBps: number;
  scalpMaxHold: number;
  scalpExitOnDevSell: boolean;
  /** Ladder: sell ladderPartBps of the position at ladderTpBps, trail the rest (0 = off). */
  ladderTpBps: number;
  ladderPartBps: number;
  ladderTrailArmBps: number;
  ladderTrailBps: number;
  // Creator-exit entry.
  cxWindow: number;
  cxRecoverBps: number;
  cxFlowWindow: number;
  cxMinFlowLamports: number;
  cxMinBuyers: number;
  cxMinRealSol: number;
  cxMaxRealSol: number;
  cxStakeLamports: number;
  cxMaxAge: number;
  // Creator-exit exits.
  cxTpBps: number;
  cxSlBps: number;
  cxMaxHold: number;
  cxStaleSlots: number;
  /** Breadth sleeve: a second, looser early-flow entry (same exits) whose
    only job is guardrail breadth — the final window is 6 h, a quarter of
    the 24 h dev window, so a sharp-only bot risks trading fewer than the
    20 distinct coins the guardrail demands. Small stake: the sleeve's
    marginal trips are slightly negative at full size, near-breakeven small. */
  breadthOn: boolean;
  breadthMinFlowLamports: number;
  breadthStakeLamports: number;
  breadthMinBuyers: number;
  /** Breadth exits (0 = use the scalp exits). A tighter exit can cut the
    sleeve's per-trip loss when its coins fade fast after entry. */
  breadthTpBps: number;
  breadthSlBps: number;
  breadthMaxHold: number;
  /** Ring-fence for the sharp leg (reviewer fix): max breadth positions
    open at once (held + pending this batch). Sharp runs first in a batch,
    but breadth positions persist up to 10 slots and can occupy all 5
    harness slots, silently blocking a later sharp entry. 5 = no cap. */
  breadthMaxConcurrent: number;
}

export const DEFAULT_PARAMS: Params = {
  legScalp: true,
  legCreatorExit: false,
  stakeLamports: 300_000_000,
  minBuyLamports: 5_000_000,
  buySlippageBps: 10_000,
  sellSlippageBps: 10_000,
  maxExposureLamports: 5_000_000_000,
  scalpMaxAge: 3,
  scalpMinBuyers: 6,
  scalpMaxBuyers: 100,
  scalpMinFlowLamports: 12_000_000_000,
  scalpFlowWindow: 10,
  scalpMinRealSol: 300_000_000,
  scalpMaxRealSol: 30_000_000_000,
  scalpMinDevBuy: 0,
  scalpMaxDevBuy: 2_500_000_000,
  scalpMaxSellRatioBps: 10_000,
  scalpMaxBigSellBps: 10_000,
  scalpMinRunupBps: 0,
  scalpMaxRunupBps: 1_000_000,
  scalpSkipDevSold: true,
  scalpMaxBuyerShare: 1,
  scalpTpBps: 1_000,
  scalpSlBps: 2_000,
  scalpMaxHold: 10,
  scalpExitOnDevSell: true,
  ladderTpBps: 0,
  ladderPartBps: 5_000,
  ladderTrailArmBps: 2_000,
  ladderTrailBps: 1_000,
  cxWindow: 600,
  cxRecoverBps: 500,
  cxFlowWindow: 30,
  cxMinFlowLamports: 2_000_000_000,
  cxMinBuyers: 3,
  cxMinRealSol: 300_000_000,
  cxMaxRealSol: 60_000_000_000,
  cxStakeLamports: 200_000_000,
  cxMaxAge: 3_600,
  cxTpBps: 2_000,
  cxSlBps: 1_500,
  cxMaxHold: 600,
  cxStaleSlots: 300,
  breadthOn: true,
  breadthMinFlowLamports: 5_000_000_000,
  breadthStakeLamports: 20_000_000,
  breadthMinBuyers: 6,
  breadthTpBps: 0,
  breadthSlBps: 0,
  breadthMaxHold: 0,
  breadthMaxConcurrent: 2,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  devSellSlot: number;
  lastTradeSlot: number;
  /** Ticks while the coin is a scalp candidate (age <= scalpMaxAge). */
  recent: Tick[];
  /** Ticks since the creator sold, for the creator-exit leg's flow window. */
  cxRecent: Tick[];
  /** Lowest price seen since the creator sold (0 = no post-sell tape yet). */
  postSellLow: number;
  /** Price of the most recent trade (any age; only kept for cxWatch coins). */
  lastPrice: number;
  buysSent: number;
  spentSent: bigint;
  done: boolean;
  complete: boolean;
}

type Mode = 'scalp' | 'creator-exit' | 'breadth';

interface Held {
  mode: Mode;
  /** Fill slot: the hold clock starts when the harness holds the tokens, not when the order was sent. */
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
  /** Ladder: partial take-profit already taken; the rest trails from best. */
  ladderTaken: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees.
 * The harness charges protocol (95 bps) and creator (30 bps) fees as
 * separate ceilings; a single combined 125 bps ceiling can differ by
 * 1 lamport, which matters at an exact TP/SL boundary. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  const protocolFee = (q * 95n + BPS - 1n) / BPS;
  const creatorFee = (q * 30n + BPS - 1n) / BPS;
  return q - protocolFee - creatorFee;
}

export function createStrategy(params: Params = DEFAULT_PARAMS) {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  /** Entry candidates only: coins created within the last scalpMaxAge slots, in creation order. */
  const fresh = new Map<Pubkey, Coin>();
  /** Coins whose creator sold within the last cxWindow slots (leg B candidates), in creation order. */
  const cxWatch = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  /** Mode decided at order time, consumed when the buy fills (held is only opened on a fill). */
  const pendingMode = new Map<Pubkey, Mode>();
  /** Whether the creator had already sold when the buy was ORDERED (not when it
    filled — a dev sell during the 2-slot latency must still trigger the exit). */
  const pendingDevSold = new Map<Pubkey, boolean>();
  const stake = BigInt(P.stakeLamports);
  const cxStake = BigInt(P.cxStakeLamports);
  const minBuy = BigInt(P.minBuyLamports);

  function newCoin(mint: Pubkey, slot: number, creator: Pubkey, vq0: bigint, vt0: bigint): Coin {
    const c: Coin = {
      mint,
      createSlot: slot,
      creator,
      vq0,
      vt0,
      devBuy: 0n,
      trades: 0,
      buyers: new Set(),
      bought: 0n,
      soldByOthers: 0n,
      bigSellBps: 0n,
      devSold: false,
      devSellSlot: -1,
      lastTradeSlot: slot,
      recent: [],
      cxRecent: [],
      postSellLow: 0,
      lastPrice: 0,
      buysSent: 0,
      spentSent: 0n,
      done: false,
      complete: false,
    };
    coins.set(mint, c);
    fresh.set(mint, c);
    return c;
  }

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        newCoin(e.mint, e.slot, e.creator, BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        const vt = BigInt(e.virtual_token_reserves);
        const price = vt === 0n ? 0 : Number(e.virtual_quote_reserves) / Number(vt);
        const age = e.slot - c.createSlot;
        const isDev = e.user === c.creator;
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        // Entry accumulators (buyers, bought, sold flow, recent window) are
        // only ever read while the coin is a scalp candidate (age <=
        // scalpMaxAge): earlyFlowSignal is only reached for fresh coins.
        // Freeze them once the coin ages out — the coin is done as a
        // candidate then, so the values can never affect another decision.
        // devSold is the exception: it is read by the exit logic of HELD
        // positions at any age, so it is tracked for the coin's whole life.
        if (age <= P.scalpMaxAge) {
          if (P.legScalp) {
            c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
          }
          if (e.is_buy) {
            c.bought += sol;
            if (isDev && e.slot === c.createSlot) c.devBuy += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (!isDev) {
            c.soldByOthers += sol;
            const rqBefore = BigInt(e.real_quote_reserves) + sol;
            if (rqBefore > 0n) {
              const bps = (sol * BPS) / rqBefore;
              if (bps > c.bigSellBps) c.bigSellBps = bps;
            }
          }
        }
        if (!e.is_buy && isDev) {
          if (!c.devSold) {
            c.devSold = true;
            c.devSellSlot = e.slot;
            c.postSellLow = price;
            if (P.legCreatorExit && age <= P.cxMaxAge) cxWatch.set(c.mint, c);
          } else if (price > 0 && (c.postSellLow === 0 || price < c.postSellLow)) {
            c.postSellLow = price;
          }
        } else if (c.devSold && price > 0 && (c.postSellLow === 0 || price < c.postSellLow)) {
          c.postSellLow = price;
        }
        if (c.devSold) c.lastPrice = price;
        // Creator-exit tape: kept only while the coin is watched (from the
        // creator's sell until the window expires), so the flow check has
        // real data even for coins hundreds of slots old.
        if (cxWatch.has(c.mint)) {
          c.cxRecent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
          fresh.delete(e.mint);
          cxWatch.delete(e.mint);
          // A completed coin can never be entered again; drop its record
          // unless a position or an order still references it.
          if (!held.has(e.mint) && !pendingMode.has(e.mint) && !selling.has(e.mint)) coins.delete(e.mint);
        }
      }
    }
  }

  /** Net lamports bought minus sold and the distinct buyers, over the last `window` slots of `tape`. */
  function flow(tape: Tick[], creator: Pubkey, slot: number, window: number): { net: bigint; buyers: number } {
    const from = slot - window;
    let drop = 0;
    while (drop < tape.length && tape[drop]!.slot <= from) drop++;
    if (drop > 0) tape.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of tape) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  /** The per-reply buy cap with a margin (the harness checks it against reserves shifted by our own flow). */
  function buyCap(state: BotState, mint: Pubkey): bigint {
    return (state.maxBuyLamports(mint) * 97n) / 100n;
  }

  function sellAll(mint: Pubkey, tokens: bigint, room: number, splits: number): OrderInput[] {
    const n = BigInt(Math.max(1, Math.min(splits, room)));
    const piece = tokens / n;
    if (piece === 0n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: P.sellSlippageBps }];
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? tokens - piece * (n - 1n) : piece;
      out.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: P.sellSlippageBps });
    }
    return out;
  }

  /** Early-flow entry signal, with the pickiness (buyers, flow) passed in
    so the sharp sleeve and the breadth sleeve share one filter. */
  function earlyFlowSignal(state: BotState, c: Coin, slot: number, minBuyers: number, minFlowLamports: number): boolean {
    if (!P.legScalp) return false;
    const curve = state.curves.get(c.mint);
    if (curve === undefined || curve.complete) return false;
    const rq = curve.real_quote_reserves;
    if (rq < BigInt(P.scalpMinRealSol) || rq > BigInt(P.scalpMaxRealSol)) return false;
    if (c.devBuy < BigInt(P.scalpMinDevBuy) || c.devBuy > BigInt(P.scalpMaxDevBuy)) return false;
    if (c.buyers.size < minBuyers || c.buyers.size > P.scalpMaxBuyers) return false;
    if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.scalpMaxSellRatioBps)) return false;
    if (c.bigSellBps > BigInt(P.scalpMaxBigSellBps)) return false;
    if (P.scalpSkipDevSold && c.devSold) return false;
    const vq = curve.virtual_quote_reserves;
    const vt = curve.virtual_token_reserves;
    if (vt <= 0n || c.vq0 <= 0n) return false;
    const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
    if (runup > BigInt(P.scalpMaxRunupBps) || runup < BigInt(P.scalpMinRunupBps)) return false;
    if (P.scalpMaxBuyerShare < 1 && c.bought > 0n) {
      // Concentration veto (reviewer idea): the largest single non-dev
      // buyer must not dominate the early buy flow — a one-wallet pump is
      // a dump waiting to happen.
      const byUser = new Map<Pubkey, bigint>();
      for (const t of c.recent) {
        if (t.isBuy && t.user !== c.creator) byUser.set(t.user, (byUser.get(t.user) ?? 0n) + t.sol);
      }
      let top = 0n;
      for (const v of byUser.values()) if (v > top) top = v;
      if (top * 10000n > BigInt(Math.floor(P.scalpMaxBuyerShare * 10000)) * c.bought) return false;
    }
    const fl = flow(c.recent, c.creator, slot, P.scalpFlowWindow);
    if (fl.net < BigInt(minFlowLamports)) return false;
    return true;
  }

  /** Creator-exit entry signal: the creator sold, the price found a floor,
    and fresh buyers are pushing it back up off that floor. */
  function creatorExitSignal(state: BotState, c: Coin, slot: number): boolean {
    if (!P.legCreatorExit) return false;
    if (!c.devSold || c.devSellSlot < 0) return false;
    const sinceSell = slot - c.devSellSlot;
    if (sinceSell <= 0 || sinceSell > P.cxWindow) return false;
    if (slot - c.createSlot > P.cxMaxAge) return false;
    const curve = state.curves.get(c.mint);
    if (curve === undefined || curve.complete) return false;
    const rq = curve.real_quote_reserves;
    if (rq < BigInt(P.cxMinRealSol) || rq > BigInt(P.cxMaxRealSol)) return false;
    if (c.postSellLow <= 0 || c.lastPrice <= 0) return false;
    if (c.lastPrice < c.postSellLow * (1 + P.cxRecoverBps / 10000)) return false;
    const fl = flow(c.cxRecent, c.creator, slot, P.cxFlowWindow);
    if (fl.net < BigInt(P.cxMinFlowLamports)) return false;
    if (fl.buyers < P.cxMinBuyers) return false;
    return true;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      const pendingMints = new Set<Pubkey>();
      for (const o of state.pending.values()) pendingMints.add(o.order.mint);

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          // The harness force-closed this position (coin completed/graduated): drop bookkeeping.
          held.delete(f.mint);
          selling.delete(f.mint);
          pendingMode.delete(f.mint);
          pendingDevSold.delete(f.mint);
          const c = coins.get(f.mint);
          if (c !== undefined) {
            c.spentSent = 0n;
            c.buysSent = 0;
            if (c.done) {
              fresh.delete(f.mint);
              cxWatch.delete(f.mint);
              coins.delete(f.mint);
            }
          }
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          const c = coins.get(f.mint);
          held.set(f.mint, {
            mode: pendingMode.get(f.mint) ?? 'scalp',
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            best: 0n,
            devSoldAtOpen: pendingDevSold.get(f.mint) ?? (c !== undefined ? c.devSold : false),
            ladderTaken: false,
          });
          pendingMode.delete(f.mint);
          pendingDevSold.delete(f.mint);
        }
        if (f.side === 'sell') {
          const c = coins.get(f.mint);
          if (c !== undefined) {
            c.spentSent = 0n;
            c.buysSent = 0;
            if (!state.positions.has(f.mint) && c.done && !hasPendingBuy(state, f.mint)) {
              fresh.delete(f.mint);
              cxWatch.delete(f.mint);
              coins.delete(f.mint);
            }
          }
        } else if (f.status !== 'filled' && !state.positions.has(f.mint)) {
          let stillPending = false;
          for (const o of state.pending.values()) if (o.order.mint === f.mint) stillPending = true;
          if (!stillPending) {
            const c = coins.get(f.mint);
            if (c !== undefined) {
              // Refund the buy budget: a rejected/failed buy must not silently
              // consume the coin's one stake allowance — it may still qualify
              // and be retried while it is young.
              c.spentSent = 0n;
              c.buysSent = 0;
            }
            pendingMode.delete(f.mint);
            pendingDevSold.delete(f.mint);
          }
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // 1. Exits first, in mint order (deterministic).
      const heldMints = [...state.positions.keys()].sort();
      for (const mint of heldMints) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const pos = state.positions.get(mint)!;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { mode: 'scalp', openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c !== undefined ? c.devSold : false, ladderTaken: false };
          held.set(mint, h);
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        let mk = marks.get(mint);
        if (mk === undefined) mk = { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        let partial: bigint | null = null;
        // Breadth positions may use their own (tighter) exits; 0 = scalp exits.
        const tp = h.mode === 'breadth' && P.breadthTpBps > 0 ? P.breadthTpBps : P.scalpTpBps;
        const sl = h.mode === 'breadth' && P.breadthSlBps > 0 ? P.breadthSlBps : P.scalpSlBps;
        const hold = h.mode === 'breadth' && P.breadthMaxHold > 0 ? P.breadthMaxHold : P.scalpMaxHold;
        if (basis > 0n) {
          if (h.mode === 'scalp' || h.mode === 'breadth') {
            if (P.ladderTpBps > 0 && !h.ladderTaken && value * BPS >= basis * (BPS + BigInt(P.ladderTpBps))) {
              // Ladder: bank part of the win at TP1, trail the rest.
              partial = (pos.token_amount * BigInt(P.ladderPartBps)) / BPS;
              h.ladderTaken = true;
              h.best = 0n;
            } else if (h.ladderTaken) {
              if (h.best * BPS >= basis * (BPS + BigInt(P.ladderTrailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.ladderTrailBps))) exit = true;
              if (value * BPS <= basis * (BPS - BigInt(sl))) exit = true;
            } else {
              if (value * BPS >= basis * (BPS + BigInt(tp))) exit = true;
              if (value * BPS <= basis * (BPS - BigInt(sl))) exit = true;
            }
          } else {
            if (value * BPS >= basis * (BPS + BigInt(P.cxTpBps))) exit = true;
            if (value * BPS <= basis * (BPS - BigInt(P.cxSlBps))) exit = true;
          }
        }
        if ((h.mode === 'scalp' || h.mode === 'breadth') && state.slot - h.openedSlot >= hold) exit = true;
        if (h.mode === 'creator-exit' && state.slot - h.openedSlot >= P.cxMaxHold) exit = true;
        if (c !== undefined) {
          if ((h.mode === 'scalp' || h.mode === 'breadth') && P.scalpExitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
          if (h.mode === 'creator-exit' && state.slot - c.lastTradeSlot >= P.cxStaleSlots) exit = true;
        }
        if (partial !== null && partial > 0n && partial < pos.token_amount) {
          if (!pendingMints.has(mint)) {
            orders.push({ side: 'sell', mint, token_amount: partial, max_slippage_bps: P.sellSlippageBps });
            selling.add(mint);
          }
          continue;
        }
        if (!exit) continue;
        if (pendingMints.has(mint)) continue;
        orders.push(...sellAll(mint, pos.token_amount, cap - orders.length, 1));
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // 2. New entries, in coin creation order (the same order the sweeps were calibrated on).
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      let exposure = 0n;
      for (const pos of state.positions.values()) exposure += pos.cost_lamports;

      for (const c of [...fresh.values()]) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        if (age > P.scalpMaxAge) {
          fresh.delete(c.mint);
          // A coin on the creator-exit watch is NOT done as a candidate —
          // the CX leg may still buy it. Only a coin no leg can ever act
          // on is marked done here.
          if (!cxWatch.has(c.mint)) c.done = true;
          // Its record is dead weight now — drop it unless a position, an
          // order, or the creator-exit watch still references it (a held coin
          // keeps its record for the devSold exit check; it is pruned when
          // the position closes).
          if (!state.positions.has(c.mint) && !held.has(c.mint) && !pendingMints.has(c.mint) && !cxWatch.has(c.mint)) coins.delete(c.mint);
          continue;
        }
        if (c.devSold && P.scalpSkipDevSold) {
          // Skip as a scalp candidate, but do NOT mark done: the
          // creator-exit leg may still buy this coin.
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) continue;
        if (state.positions.has(c.mint) || pendingMints.has(c.mint)) continue;
        if (!earlyFlowSignal(state, c, state.slot, P.scalpMinBuyers, P.scalpMinFlowLamports)) continue;
        const maxBuy = buyCap(state, c.mint);
        const room = stake - c.spentSent;
        const amount = room < maxBuy ? room : maxBuy;
        if (amount >= minBuy && free >= amount + tx * 6n && exposure + amount <= BigInt(P.maxExposureLamports)) {
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
          free -= amount + tx;
          exposure += amount;
          c.buysSent += 1;
          c.spentSent += amount;
          pendingMode.set(c.mint, 'scalp');
          pendingDevSold.set(c.mint, c.devSold);
          pendingMints.add(c.mint);
          open++;
        }
      }

      // 2b. Breadth sleeve: the same early-flow filter, looser and smaller.
      // It only sees coins the sharp sleeve did not take (buysSent is set by
      // any buy, and pendingMints covers buys sent this batch), so the two
      // sleeves never double-buy a coin. Its job is guardrail breadth on
      // the 6 h final window, not PnL — it exits with the same TP/SL/hold.
      if (P.breadthOn) {
        const breadthStake = BigInt(P.breadthStakeLamports);
        // Ring-fence: count breadth positions already open (held) plus
        // breadth buys sent this batch, and stop when the cap is hit, so
        // the breadth sleeve can never occupy every harness slot.
        let breadthOpen = 0;
        for (const h of held.values()) if (h.mode === 'breadth') breadthOpen++;
        for (const m of pendingMode.values()) if (m === 'breadth') breadthOpen++;
        for (const c of [...fresh.values()]) {
          if (orders.length >= cap) break;
          if (breadthOpen >= P.breadthMaxConcurrent) break;
          if (c.done || c.complete) continue;
          const age = state.slot - c.createSlot;
          if (age > P.scalpMaxAge) continue;
          if (c.devSold && P.scalpSkipDevSold) continue;
          if (c.buysSent > 0) continue;
          if (open >= state.hello.caps.max_open_positions) continue;
          if (state.positions.has(c.mint) || pendingMints.has(c.mint)) continue;
          if (!earlyFlowSignal(state, c, state.slot, P.breadthMinBuyers, P.breadthMinFlowLamports)) continue;
          const maxBuy = buyCap(state, c.mint);
          const amount = breadthStake < maxBuy ? breadthStake : maxBuy;
          if (amount >= minBuy && free >= amount + tx * 6n && exposure + amount <= BigInt(P.maxExposureLamports)) {
            orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
            free -= amount + tx;
            exposure += amount;
            c.buysSent += 1;
            c.spentSent += amount;
            pendingMode.set(c.mint, 'breadth');
            pendingDevSold.set(c.mint, c.devSold);
            pendingMints.add(c.mint);
            open++;
            breadthOpen++;
          }
        }
      }

      // 3. Creator-exit entries on watched coins.
      if (P.legCreatorExit) {
        for (const c of [...cxWatch.values()]) {
          if (orders.length >= cap) break;
          if (c.done || c.complete) {
            cxWatch.delete(c.mint);
            continue;
          }
          const sinceSell = state.slot - c.devSellSlot;
          if (sinceSell > P.cxWindow) {
            cxWatch.delete(c.mint);
            if (!state.positions.has(c.mint) && !held.has(c.mint) && !pendingMints.has(c.mint) && !fresh.has(c.mint)) coins.delete(c.mint);
            continue;
          }
          if (open >= state.hello.caps.max_open_positions) continue;
          if (state.positions.has(c.mint) || pendingMints.has(c.mint)) continue;
          if (c.buysSent > 0) continue;
          if (!creatorExitSignal(state, c, state.slot)) continue;
          const maxBuy = buyCap(state, c.mint);
          const room = cxStake - c.spentSent;
          const amount = room < maxBuy ? room : maxBuy;
          if (amount >= minBuy && free >= amount + tx * 6n && exposure + amount <= BigInt(P.maxExposureLamports)) {
            orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
            free -= amount + tx;
            exposure += amount;
            c.buysSent += 1;
            c.spentSent += amount;
            pendingMode.set(c.mint, 'creator-exit');
            pendingDevSold.set(c.mint, c.devSold);
            pendingMints.add(c.mint);
            open++;
          }
        }
      }
      return orders;
    },
  };
}
