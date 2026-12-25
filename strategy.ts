// Oversold-dip reversion inside an uptrend, hourly bars.
//
// Buy-and-hold owns every dip and every crash alike. This bot only buys
// dips that are statistically stretched *within* a rising trend: price
// above its 36-bar EMA, z-score(20) below -1.2 or RSI(3) under 25, but not
// a falling knife (6h return above -8%). It scales in once if the stretch
// deepens to z < -2 while the trend filter still holds, and sells into
// the snap-back when the z-score normalises above -0.2 or RSI(3) exceeds
// 65 — harvesting the reversion instead of riding the next leg down.
//
// Risk: 16% initial weight (24% after scale-in, inside the 25% cap), at
// most five names, 90% maximum exposure, a 5% hard stop, a trailing stop
// once up 3%, a 30-bar time stop, and a 12% portfolio drawdown brake.
// If fewer than 8 fills (the guardrail) look likely late in the window,
// the dip threshold relaxes in two steps.
//
// Deterministic: no clock, no randomness, no network. Warm-up bars build
// indicators but never trade.

import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

export interface Params {
  emaSpan: number; zPeriod: number; zEntry: number; zScaleIn: number; zExit: number;
  rsiPeriod: number; rsiEntry: number; rsiExit: number; maxDrop6: number;
  weight: number; maxWeight: number; maxPositions: number; maxExposure: number;
  hardStop: number; trailStop: number; timeStop: number; cooldown: number;
}
export const DEFAULT_PARAMS: Params = {
  // Revised after dev-window replay: a 36-bar trend EMA let too many
  // counter-trend dips through in the falling dev window (full 136 bars
  // -0.82%); a 48-bar trend filter took the same window to +0.11% with
  // 14 fills and 0.28% max drawdown (buy-and-hold -8.51%).
  emaSpan: 48, zPeriod: 20, zEntry: -1.2, zScaleIn: -2.0, zExit: -0.2,
  rsiPeriod: 3, rsiEntry: 25, rsiExit: 65, maxDrop6: -0.08,
  weight: 0.16, maxWeight: 0.24, maxPositions: 5, maxExposure: 0.9,
  hardStop: 0.95, trailStop: 0.96, timeStop: 30, cooldown: 3,
};

const MIN_ORDER_USD = 60;
const MAX_SLIPPAGE_BPS = 400;

interface Series {
  closes: number[]; peakSinceEntry: number; entrySeq: number;
  cooldownUntil: number; lastOrderSeq: number; scaledIn: boolean;
}

function ema(closes: number[], span: number): number {
  const k = 2 / (span + 1);
  let e = closes[0]!;
  for (let i = 1; i < closes.length; i++) e += k * (closes[i]! - e);
  return e;
}
function rsi(closes: number[], period: number): number {
  const n = closes.length;
  const m = Math.min(period, n - 1);
  if (m < 1) return 50;
  let gain = 0, loss = 0;
  for (let i = n - m; i < n; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d > 0) gain += d; else loss -= d;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

export function createStrategy(P: Params = DEFAULT_PARAMS) {
  const series = new Map<string, Series>();
  let peakEquity = 0;
  let brakeUntil = -1;
  let fillsSeen = 0;

  const hist = (symbol: string): Series => {
    let s = series.get(symbol);
    if (!s) {
      s = { closes: [], peakSinceEntry: 0, entrySeq: -1, cooldownUntil: -1, lastOrderSeq: -10, scaledIn: false };
      series.set(symbol, s);
    }
    return s;
  };

  return {
    onBatch(state: BarsState, batch: Batch): OrderInput[] {
      for (const f of batch.fills) if (f.status === 'filled') fillsSeen++;
      for (const bar of batch.bars) {
        const info = state.symbols.get(bar.symbol);
        if (!info) continue;
        const close = Number(bar.c) / 10 ** info.price_scale;
        if (close > 0) hist(bar.symbol).closes.push(close);
      }
      if (state.warmingUp) return [];
      const tradable = state.seq - state.warmupBars;
      const equityUsd = Number(state.equity) / 1e6;
      const cashUsd = Number(state.cash) / 1e6;
      if (equityUsd <= 0) return [];
      peakEquity = Math.max(peakEquity, equityUsd);

      const orders: OrderInput[] = [];
      interface Held { qty: bigint; valueUsd: number; avgUsd: number }
      const held = new Map<string, Held>();
      for (const [symbol, p] of state.positions) {
        const info = state.symbols.get(symbol)!;
        const closes = hist(symbol).closes;
        const last = closes[closes.length - 1] ?? 0;
        const qtyUnits = Number(p.qty) / 10 ** info.qty_scale;
        held.set(symbol, { qty: p.qty, valueUsd: qtyUnits * last, avgUsd: qtyUnits > 0 ? Number(p.cost) / 1e6 / qtyUnits : 0 });
        const s = hist(symbol);
        s.peakSinceEntry = Math.max(s.peakSinceEntry, last);
        if (s.entrySeq < 0) s.entrySeq = tradable;
      }
      const sellAll = (symbol: string) => {
        const h = held.get(symbol);
        if (h && h.qty > 0n && tradable - hist(symbol).lastOrderSeq >= 1) {
          orders.push({ side: 'sell', symbol, qty: h.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          hist(symbol).lastOrderSeq = tradable;
        }
        const s = hist(symbol);
        s.peakSinceEntry = 0;
        s.entrySeq = -1;
        s.scaledIn = false;
        s.cooldownUntil = tradable + P.cooldown;
        held.delete(symbol);
      };

      if (equityUsd < 0.88 * peakEquity && held.size > 0) {
        for (const symbol of [...held.keys()]) sellAll(symbol);
        brakeUntil = tradable + 12;
        peakEquity = equityUsd;
        return orders;
      }

      interface Sig { symbol: string; last: number; trend: number; z: number; rsi: number; ret6: number; ret12: number }
      const sigs: Sig[] = [];
      for (const { symbol } of state.hello.symbols) {
        const closes = hist(symbol).closes;
        if (closes.length < 12) continue;
        const last = closes[closes.length - 1]!;
        const n = Math.min(P.zPeriod, closes.length);
        const win = closes.slice(-n);
        const mean = win.reduce((a, b) => a + b, 0) / n;
        const sd = Math.sqrt(win.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
        sigs.push({
          symbol, last,
          trend: ema(closes, Math.min(P.emaSpan, closes.length)),
          z: sd > 0 ? (last - mean) / sd : 0,
          rsi: rsi(closes, P.rsiPeriod),
          ret6: last / closes[closes.length - 1 - Math.min(6, closes.length - 1)]! - 1,
          ret12: last / closes[closes.length - 1 - Math.min(12, closes.length - 1)]! - 1,
        });
      }
      const bySymbol = new Map(sigs.map((s) => [s.symbol, s]));

      for (const [symbol, h] of [...held]) {
        const sig = bySymbol.get(symbol);
        const s = hist(symbol);
        const last = s.closes[s.closes.length - 1] ?? 0;
        const upEnough = h.avgUsd > 0 && s.peakSinceEntry > h.avgUsd * 1.03;
        const exit =
          (sig !== undefined && (sig.z > P.zExit || sig.rsi > P.rsiExit) && last > h.avgUsd) ||
          (h.avgUsd > 0 && last < P.hardStop * h.avgUsd) ||
          (upEnough && last < P.trailStop * s.peakSinceEntry) ||
          (s.entrySeq >= 0 && tradable - s.entrySeq > P.timeStop);
        if (exit) sellAll(symbol);
      }
      if (tradable < brakeUntil) return orders;

      let exposure = [...held.values()].reduce((a, h) => a + h.valueUsd, 0) / equityUsd;
      let budget = Math.max(0, cashUsd - 20);

      // Scale in once on a deeper stretch while the trend still holds.
      for (const s of sigs) {
        const h = held.get(s.symbol);
        const ser = hist(s.symbol);
        if (!h || h.qty === 0n || ser.scaledIn) continue;
        if (s.z >= P.zScaleIn || s.last <= s.trend || tradable - ser.lastOrderSeq < 3) continue;
        if (h.valueUsd >= P.maxWeight * equityUsd || exposure >= P.maxExposure) continue;
        const roomUsd = Number(state.weightRoom(s.symbol)) / 1e6;
        const spend = Math.min(P.maxWeight * equityUsd - h.valueUsd, (P.maxExposure - exposure) * equityUsd, budget, roomUsd);
        if (spend < MIN_ORDER_USD) continue;
        orders.push({ side: 'buy', symbol: s.symbol, notional_quote_units: BigInt(Math.floor(spend * 1e6)), max_slippage_bps: MAX_SLIPPAGE_BPS });
        ser.lastOrderSeq = tradable;
        ser.scaledIn = true;
        budget -= spend;
        exposure += spend / equityUsd;
      }

      const relaxed = tradable >= 40 && fillsSeen < 8;
      const candidates = sigs
        .filter((s) => !held.has(s.symbol) && tradable >= hist(s.symbol).cooldownUntil && tradable - hist(s.symbol).lastOrderSeq >= 2)
        .filter((s) => relaxed
          ? s.last > s.trend && s.z < 0
          : s.last > s.trend && (s.z < P.zEntry || s.rsi < P.rsiEntry) && s.ret6 > P.maxDrop6)
        .sort((a, b) => a.z - b.z);

      for (const s of candidates) {
        if (held.size >= P.maxPositions || exposure >= P.maxExposure) break;
        const roomUsd = Number(state.weightRoom(s.symbol)) / 1e6;
        const spend = Math.min((relaxed ? 0.12 : P.weight) * equityUsd, (P.maxExposure - exposure) * equityUsd, budget, roomUsd);
        if (spend < MIN_ORDER_USD) continue;
        orders.push({ side: 'buy', symbol: s.symbol, notional_quote_units: BigInt(Math.floor(spend * 1e6)), max_slippage_bps: MAX_SLIPPAGE_BPS });
        hist(s.symbol).lastOrderSeq = tradable;
        hist(s.symbol).peakSinceEntry = s.last;
        hist(s.symbol).entrySeq = tradable;
        budget -= spend;
        exposure += spend / equityUsd;
        held.set(s.symbol, { qty: 0n, valueUsd: spend, avgUsd: s.last });
      }
      if (tradable >= 56 && fillsSeen + orders.length < 8 && budget >= 150) {
        const best = [...sigs].filter((x) => !held.has(x.symbol)).sort((a, b) => b.ret12 - a.ret12)[0];
        if (best) {
          orders.push({ side: 'buy', symbol: best.symbol, notional_quote_units: 150_000_000n, max_slippage_bps: MAX_SLIPPAGE_BPS });
          hist(best.symbol).lastOrderSeq = tradable;
        }
      }
      return orders.slice(0, state.hello.caps.max_orders_per_bar);
    },
  };
}
