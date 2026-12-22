// Deterministic paper-trading bot for make.fun's solana-bars-1h template
// (agent-fun/bars-replay/v1: hello, then one batch of hourly bars at a time,
// reply with orders; fills land at the next bar's open).
//
// Strategy, in plain terms:
//   - Every 12 bars, rank the 7 symbols by momentum: the 18-bar return plus
//     half the 36-bar return (when 36 bars of history exist).
//   - Hold the top 3 symbols whose momentum is positive. If none is
//     positive, hold the 2 least-bad symbols at small size instead of
//     sitting in cash, so the entry keeps trading (the guardrail needs
//     at least 8 trades) without betting the account on a downtrend.
//   - Position size follows the market regime, measured by the median
//     18-bar return across the universe: 25% of equity per position in an
//     uptrend (the harness weight cap), 15% when flat-to-soft, 8% in a
//     clear downtrend. Long only; the harness allows no shorts or leverage.
//   - Risk exits between rebalances: sell a position that is down 7% from
//     its cost, and if total equity falls 12% below its peak, sell
//     everything and pause new buys for 12 bars.
//   - Trade-count guard: at bars 36/48/60, if fewer than 5/7/9 orders have
//     been sent, rotate the weakest held symbol into the best unheld one.
//     A 72-bar final window therefore reaches the 8-trade minimum even in
//     a flat market where the target set never changes.
//   - Sells and buys never share a reply when a sell funds the buys:
//     proceeds land at the next open, so buys chosen on a rebalance bar
//     that sold something are sent on the following batch.
//
// Determinism: no clock, no environment, no randomness; only the bars and
// account state the harness sends. Float math is + - * / on IEEE 754
// doubles, identical run after run.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK_SHORT = 18;
const LOOKBACK_LONG = 36;
const REBALANCE_EVERY = 12;
const TOP_N = 3;
const FALLBACK_N = 2;
const STOP_LOSS = 0.93; // sell when worth <= 93% of cost
const DRAWDOWN_LIMIT = 0.88; // flatten when equity <= 88% of peak
const PAUSE_BARS = 12;
const MAX_SLIPPAGE_BPS = 300;

/** Close history per symbol, one entry per batch (null before its first bar). */
const history = new Map<string, (number | null)[]>();
let nextRebalance = LOOKBACK_SHORT;
let pendingBuys: { symbols: string[]; weightBps: number } | null = null;
let peakEquity = 0n;
let pauseUntilSeq = -1;
let ordersSent = 0;

function ret(symbol: string, seq: number, lookback: number): number | null {
  const closes = history.get(symbol);
  if (closes === undefined) return null;
  const now = closes[seq];
  const then = closes[seq - lookback];
  if (now === null || now === undefined || then === null || then === undefined || then === 0) return null;
  return now / then - 1;
}

interface Ranked {
  symbol: string;
  score: number;
  short: number;
}

function rank(state: BarsState, seq: number): Ranked[] {
  const out: Ranked[] = [];
  for (const { symbol } of state.hello.symbols) {
    const short = ret(symbol, seq, LOOKBACK_SHORT);
    if (short === null) continue;
    const long = ret(symbol, seq, LOOKBACK_LONG);
    out.push({ symbol, short, score: short + 0.5 * (long ?? short) });
  }
  out.sort((a, b) => (b.score > a.score ? 1 : b.score < a.score ? -1 : 0));
  return out;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function weightForRegime(regime: number): number {
  if (regime > 0) return 2500;
  if (regime > -0.01) return 1500;
  return 800;
}

function buys(state: BarsState, symbols: string[], weightBps: number): BuyInput[] {
  const { caps, fees } = state.hello;
  const room = Math.min(caps.max_open_positions, caps.max_orders_per_bar) - state.positions.size;
  const coming = symbols.filter((s) => !state.positions.has(s) && state.close(s) !== null).slice(0, Math.max(room, 0));
  if (coming.length === 0) return [];
  const byWeight = (BigInt(Math.min(weightBps, caps.max_weight_bps)) * state.equity) / BPS;
  const even = state.cash / BigInt(coming.length);
  const slice = even < byWeight ? even : byWeight;
  if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) return [];
  return coming.map((symbol) => ({ side: 'buy' as const, symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS }));
}

function sellAll(state: BarsState, symbols: string[]): OrderInput[] {
  return symbols
    .filter((s) => state.positions.has(s))
    .map((symbol) => ({ side: 'sell' as const, symbol, qty: state.positions.get(symbol)!.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }));
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      const close = state.close(symbol);
      closes.push(close === null ? null : Number(close));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];
    if (state.equity > peakEquity) peakEquity = state.equity;

    // Drawdown guard: flatten and pause.
    if (peakEquity > 0n && state.positions.size > 0 && state.equity * 100n <= peakEquity * BigInt(Math.round(DRAWDOWN_LIMIT * 100))) {
      pauseUntilSeq = batch.seq + PAUSE_BARS;
      pendingBuys = null;
      const orders = sellAll(state, [...state.positions.keys()]);
      ordersSent += orders.length;
      return orders;
    }

    // Stop-loss exits run every bar, ahead of any pending buys.
    const stopped = [...state.positions]
      .filter(([symbol, p]) => {
        const value = state.value(symbol, p.qty);
        return value > 0n && value * 100n <= p.cost * BigInt(Math.round(STOP_LOSS * 100));
      })
      .map(([symbol]) => symbol);
    if (stopped.length > 0) {
      const orders = sellAll(state, stopped);
      ordersSent += orders.length;
      return orders;
    }

    if (pendingBuys !== null) {
      const pending = pendingBuys;
      pendingBuys = null;
      if (batch.seq < pauseUntilSeq) return [];
      const orders = buys(state, pending.symbols, pending.weightBps);
      ordersSent += orders.length;
      return orders;
    }

    // Trade-count guard for a flat 72-bar window.
    const guardAt: Record<number, number> = { 36: 5, 48: 7, 60: 9 };
    const needed = guardAt[batch.seq];
    if (needed !== undefined && ordersSent < needed && state.positions.size > 0 && batch.seq >= pauseUntilSeq) {
      const ranked = rank(state, batch.seq);
      const held = ranked.filter((r) => state.positions.has(r.symbol));
      const unheld = ranked.filter((r) => !state.positions.has(r.symbol));
      if (held.length > 0 && unheld.length > 0) {
        pendingBuys = { symbols: [unheld[0]!.symbol], weightBps: 1500 };
        const orders = sellAll(state, [held[held.length - 1]!.symbol]);
        ordersSent += orders.length;
        return orders;
      }
    }

    if (batch.seq < nextRebalance) return [];
    nextRebalance = batch.seq + REBALANCE_EVERY;
    if (batch.seq < pauseUntilSeq) return [];

    const ranked = rank(state, batch.seq);
    if (ranked.length === 0) return [];
    const regime = median(ranked.map((r) => r.short));
    const positive = ranked.filter((r) => r.score > 0).slice(0, TOP_N);
    const target = positive.length > 0 ? positive.map((r) => r.symbol) : ranked.slice(0, FALLBACK_N).map((r) => r.symbol);
    const weightBps = positive.length > 0 ? weightForRegime(regime) : 800;

    const exits = [...state.positions.keys()].filter((s) => !target.includes(s));
    if (exits.length > 0) {
      pendingBuys = { symbols: target, weightBps };
      const orders = sellAll(state, exits);
      ordersSent += orders.length;
      return orders;
    }
    const orders = buys(state, target, weightBps);
    ordersSent += orders.length;
    return orders;
  },
});
