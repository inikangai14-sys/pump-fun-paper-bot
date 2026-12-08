// Spray-and-ride paper bot for the pump.fun 6h replay.
//
// Thesis (measured on the dev window, not borrowed from any baseline): most
// new pump.fun coins never move much, but a thin right tail runs hard within
// its first minutes — and the two-slot latency eats the edge of any entry
// that chases a burst already in flight. So this bot enters CHEAP and FAST
// and exits FAST: one small 0.02 SOL stake per coin, only while the curve is
// young (<=300 slots), liquid enough for the 1%-of-reserve cap (real SOL
// 2.25-40), not yet run up (<=1.25x its create price), and with 4 of its
// last 5 trades buys (buyers still stepping in, not a one-trade spike).
// Exits: a take-profit ladder (a third at +50%, a third at +150%, the rest
// rides a trailing stop armed at +50%), a hard stop at -30%, an exit when
// the creator sells, and a 30-slot max hold for anything that never got
// going (winners run within ~50-200 slots; losers only fade ~6%, so the
// binding cost is fees, and a short hold recycles the 5 slots fast).
//
// Why not the pilot shapes: momentum buys after a rise (buys the top, then
// mean-reverts; -9.4 SOL on dev), reversion buys 30-45% dips (in this market
// a deep dip is usually a dying coin; -4.0 SOL), sniper caps winners at +15%
// while losers lose -12% (negative expectancy by construction; -0.49 SOL).
// Completions are a mirage here: all 35 dev-window completions migrate in
// the same slot they are created, so no entry can ever catch one.
//
// Pure function of the batches: no clock, no randomness, no I/O, insertion
// ordered maps only, so two graded runs produce byte-identical action logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** SOL staked per coin in total (first buy + adds). */
  stakeSol: number;
  /** First buy size (SOL). Adds top up to stakeSol. */
  firstSol: number;
  /** Smallest single buy worth the tx fee (SOL). */
  minBuySol: number;
  /** Real SOL reserve window at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Youngest/oldest age (slots since CreateEvent) for a first buy. */
  minAgeSlots: number;
  maxAgeSlots: number;
  /** Price now over create price, at most, at entry. */
  maxEntryMult: number;
  /** Of the last `flowTrades` trades at least `flowMinBuys` must be buys. */
  flowTrades: number;
  flowMinBuys: number;
  /** Skip the coin if the creator has sold before entry. */
  skipDevSold: boolean;
  /** Take-profit ladder: sell `tp1Part` of the tokens at +tp1, `tp2Part` at +tp2. */
  tp1: number;
  tp1Part: number;
  tp2: number;
  tp2Part: number;
  /** Trailing stop: once value is up >= trailArm, exit on a fall of trailDrop from peak. */
  trailArm: number;
  trailDrop: number;
  /** Hard stop vs cost (fraction). */
  stopLoss: number;
  /** Exit after holding this many slots (unless the position is up >= holdIfUp). */
  maxHoldSlots: number;
  holdIfUp: number;
  /** Exit at once when the creator sells while we hold. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldownSlots: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Add a tranche while price is >= addStep above the last buy's price and flow is positive. */
  addStep: number;
  /** Slippage tolerance on buys (bps); sells always 10000. */
  buySlipBps: number;
  /** Slippage tolerance on sells (bps): a sell whose fill price falls more than this below the decision price is refused (free) and retried next batch. */
  sellSlipBps: number;
}

export const DEFAULT_PARAMS: Params = {
  stakeSol: 0.02,
  firstSol: 0.02,
  minBuySol: 0.01,
  minRqSol: 2.25,
  maxRqSol: 40,
  minAgeSlots: 0,
  maxAgeSlots: 300,
  maxEntryMult: 1.25,
  flowTrades: 5,
  flowMinBuys: 4,
  skipDevSold: true,
  tp1: 0.5,
  tp1Part: 0.34,
  tp2: 1.5,
  tp2Part: 0.33,
  trailArm: 0.5,
  trailDrop: 0.3,
  stopLoss: 0.3,
  maxHoldSlots: 30,
  holdIfUp: 0.5,
  exitOnDevSell: true,
  cooldownSlots: 300,
  maxEntries: 1,
  addStep: 0.15,
  buySlipBps: 10_000,
  sellSlipBps: 10_000,
};

const LAMPORTS = 1e9;
/** Curve fee on a sell: protocol 95 bps + creator 30 bps. */
const CURVE_FEE = 0.0125;

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
}

interface Coin {
  created: number | null;
  creator: string;
  /** Create price as virtual quote / virtual token. */
  p0: number;
  devSold: boolean;
  ticks: Tick[];
  entries: number;
  lastExit: number;
  lastTradeSlot: number;
}

interface Held {
  opened: number;
  invested: number;
  peakValue: number;
  tookTp1: boolean;
  tookTp2: boolean;
  exiting: boolean;
  lastBuyPrice: number;
  filled: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = { created: null, creator: '', p0: 0, devSold: false, ticks: [], entries: 0, lastExit: -1e12, lastTradeSlot: 0 };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net SOL of buys minus sells over the last `n` recorded trades. */
  const recentFlow = (c: Coin, n: number): { net: number; buys: number } => {
    let net = 0;
    let buys = 0;
    const ts = c.ticks;
    for (let i = Math.max(0, ts.length - n); i < ts.length; i++) {
      const t = ts[i]!;
      if (t.buy) {
        net += t.sol;
        buys++;
      } else net -= t.sol;
    }
    return { net, buys };
  };

  /** What selling `tokens` against (vq, vt) pays after curve fees (SOL). */
  const sellValue = (tokens: number, vq: number, vt: number): number => {
    if (tokens <= 0 || vt <= 0) return 0;
    const q = (tokens * vq) / (vt + tokens);
    return (q / LAMPORTS) * (1 - CURVE_FEE);
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const traded: Pubkey[] = [];

      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.creator;
          c.p0 = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          c.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.ticks.push({ slot: e.slot, buy: e.is_buy, sol });
          if (c.ticks.length > 60) c.ticks.splice(0, c.ticks.length - 60);
          if (e.user === c.creator && !e.is_buy) c.devSold = true;
          c.lastTradeSlot = e.slot;
          if (traded[traded.length - 1] !== e.mint) traded.push(e.mint);
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) c.lastTradeSlot = e.slot;
        }
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingMints = new Set<Pubkey>();
      const pendingSell = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        pendingMints.add(po.order.mint);
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;

      const reserves = (mint: Pubkey): { vq: number; vt: number; rq: number } | null => {
        const mk = marks.get(mint);
        if (mk !== undefined) {
          return {
            vq: Number(mk.virtual_quote_reserves),
            vt: Number(mk.virtual_token_reserves),
            rq: Number(mk.real_quote_reserves) / LAMPORTS,
          };
        }
        const cv = state.curves.get(mint);
        if (cv === undefined) return null;
        return {
          vq: Number(cv.virtual_quote_reserves),
          vt: Number(cv.virtual_token_reserves),
          rq: Number(cv.real_quote_reserves) / LAMPORTS,
        };
      };

      // ---- Exits first: ladder, trailing stop, hard stop, creator sell, max hold.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingMints.has(mint)) {
            held.delete(mint);
            if (h.filled) coinOf(mint).lastExit = now;
            else coinOf(mint).entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const r = reserves(mint);
        if (r === null) continue;
        const tokens = Number(pos.token_amount);
        const value = sellValue(tokens, r.vq, r.vt) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        const gain = cost > 0 ? value / cost - 1 : 0;
        const c = coinOf(mint);

        if (h.exiting) {
          if (!pendingSell.has(mint) && orders.length < cap) {
            orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
          }
          continue;
        }

        // Take-profit ladder: sell a slice, keep riding the rest.
        let slice = 0;
        if (!h.tookTp1 && gain >= p.tp1) {
          slice = p.tp1Part;
          h.tookTp1 = true;
        } else if (!h.tookTp2 && gain >= p.tp2) {
          slice = p.tp2Part;
          h.tookTp2 = true;
        }
        if (slice > 0) {
          const amt = BigInt(Math.floor(tokens * slice));
          if (amt > 0n && orders.length < cap && !pendingSell.has(mint)) {
            orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: p.sellSlipBps });
          }
          continue;
        }

        let exit = false;
        if (gain <= -p.stopLoss) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trailDrop)) exit = true;
        if (!exit && p.exitOnDevSell && c.devSold) exit = true;
        if (!exit && now - h.opened > p.maxHoldSlots && gain < p.holdIfUp) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingSell.has(mint) || orders.length >= cap) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
      }

      // ---- Entries and adds on coins that traded this batch.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const mint of traded) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingMints.has(mint)) continue;
        const c = coins.get(mint)!;
        const r = reserves(mint);
        if (r === null || r.vt <= 0) continue;
        const price = r.vq / r.vt;
        const h = held.get(mint);

        if (h !== undefined) {
          // Add into strength only, up to stakeSol in total.
          if (h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          if (price < h.lastBuyPrice * (1 + p.addStep)) continue;
          if (recentFlow(c, p.flowTrades).net <= 0) continue;
          const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
          let amount = Math.min(capSol, p.stakeSol - h.invested, free - tx);
          if (amount < p.minBuySol) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          h.invested += amount;
          h.lastBuyPrice = price;
          continue;
        }

        // First buy: young, liquid enough, not already run up, buyers present.
        if (c.created === null) continue;
        const age = now - c.created;
        if (age < p.minAgeSlots || age > p.maxAgeSlots) continue;
        if (c.entries >= p.maxEntries || now - c.lastExit < p.cooldownSlots) continue;
        if (r.rq < p.minRqSol || r.rq > p.maxRqSol) continue;
        if (c.p0 <= 0 || price / c.p0 > p.maxEntryMult) continue;
        if (p.skipDevSold && c.devSold) continue;
        const fl = recentFlow(c, p.flowTrades);
        if (fl.buys < p.flowMinBuys || fl.net <= 0) continue;
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(capSol, p.firstSol, free - tx);
        if (amount < p.minBuySol) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        slotsLeft--;
        held.set(mint, { opened: now, invested: amount, peakValue: 0, tookTp1: false, tookTp2: false, exiting: false, lastBuyPrice: price, filled: false });
        c.entries++;
      }
      return orders;
    },
  };
}
