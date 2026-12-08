import type { ExecutedTrade, PaperBot, Strategy } from '../types/trading';
import { calculateIndianCharges } from './calculations';
import type { PaperExecutionAssumptions } from './paperTradingEngine';
import { squareOffPaperOptionPositionsAtLastMark, squareOffPaperPosition } from './paperTradingEngine';

function istDateKey(value: number | string): string | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    const timestamp = value < 1_000_000_000_000 ? value * 1000 : value;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date(timestamp));
    const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${fields.year}-${fields.month}-${fields.day}`;
  }
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  if (iso) return iso[1];
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(value);
  if (!local) return null;
  return `${local[3]}-${local[2].padStart(2, '0')}-${local[1].padStart(2, '0')}`;
}

export interface PaperDailyRiskResult {
  date: string;
  realizedNetPnl: number;
  openNetPnl: number;
  netPnl: number;
  openPositionsWithoutFreshQuote: string[];
}

/** Estimate account paper P&L for the current IST date, including costs to close open positions. */
export function calculatePaperDailyRisk(input: {
  bots: PaperBot[];
  tradeHistory: ExecutedTrade[];
  strategies: Strategy[];
  quotes: Map<string, number>;
  now: number;
  assumptions: PaperExecutionAssumptions;
}): PaperDailyRiskResult {
  const date = istDateKey(input.now) || new Date(input.now).toISOString().slice(0, 10);
  const realizedNetPnl = input.tradeHistory.reduce((sum, trade) =>
    istDateKey(trade.exitTime) === date ? sum + trade.netPnl : sum, 0);
  const strategies = new Map(input.strategies.map((strategy) => [strategy.id, strategy]));
  const openPositionsWithoutFreshQuote = new Set<string>();
  const openNetPnl = input.bots.reduce((sum, bot) => {
    const position = bot.activePosition;
    if (bot.executionMode === 'LIVE_BROKER' || bot.status === 'stopped') return sum;
    if (bot.activeOptionPositions?.length && bot.segment === 'FNO') {
      const stale = bot.activeOptionPositions.filter((leg) => {
        const updatedAt = Date.parse(leg.quoteUpdatedAt);
        return !Number.isFinite(updatedAt) || updatedAt > input.now + 5_000 || input.now - updatedAt > 30_000;
      });
      for (const leg of stale) openPositionsWithoutFreshQuote.add(`${bot.symbol.toUpperCase()} ${leg.tradingSymbol}`);
      const markedNetPnl = (bot.currentPnl || 0) - (bot.realizedPnl || 0);
      return sum + (Number.isFinite(markedNetPnl) ? markedNetPnl : 0);
    }
    if (!position || bot.segment !== 'EQUITY') return sum;
    const strategy = strategies.get(bot.strategyId);
    const quote = input.quotes.get(bot.symbol.toUpperCase());
    if (!Number.isFinite(quote) || (quote || 0) <= 0) openPositionsWithoutFreshQuote.add(bot.symbol.toUpperCase());
    const mark = Number.isFinite(quote) && (quote || 0) > 0 ? quote! : position.currentPrice;
    if (!Number.isFinite(mark) || mark <= 0) return sum;
    const todayIso = date;
    const charges = calculateIndianCharges({
      segment: 'EQUITY', isOptions: false,
      buyPrice: position.side === 'BUY' ? position.entryPrice : mark,
      sellPrice: position.side === 'BUY' ? mark : position.entryPrice,
      quantity: position.quantity,
      productType: strategy?.productType || 'MIS',
      buyDate: position.side === 'BUY' ? position.entryTime : todayIso,
      sellDate: position.side === 'BUY' ? todayIso : position.entryTime,
      brokeragePerOrder: input.assumptions.brokeragePerOrder,
    });
    return sum + charges.netPnl;
  }, 0);
  const roundedRealized = Number(realizedNetPnl.toFixed(2));
  const roundedOpen = Number(openNetPnl.toFixed(2));
  return {
    date,
    realizedNetPnl: roundedRealized,
    openNetPnl: roundedOpen,
    netPnl: Number((roundedRealized + roundedOpen).toFixed(2)),
    openPositionsWithoutFreshQuote: [...openPositionsWithoutFreshQuote],
  };
}

export interface PaperDailyLossEnforcementResult {
  breached: boolean;
  changed: boolean;
  bots: PaperBot[];
  tradeHistory: ExecutedTrade[];
  risk: PaperDailyRiskResult;
}

/** Pause account paper bots and close open virtual positions at verified marks when the account loss cap is reached. */
export function applyPaperDailyLossLimit(input: {
  bots: PaperBot[];
  tradeHistory: ExecutedTrade[];
  strategies: Strategy[];
  quotes: Map<string, number>;
  now: number;
  limitINR: number;
  assumptions: PaperExecutionAssumptions;
}): PaperDailyLossEnforcementResult {
  const risk = calculatePaperDailyRisk(input);
  if (input.limitINR <= 0 || risk.netPnl > -input.limitINR) {
    return { breached: false, changed: false, bots: input.bots, tradeHistory: input.tradeHistory, risk };
  }

  const strategyById = new Map(input.strategies.map((strategy) => [strategy.id, strategy]));
  const reason = `MAX DAILY LOSS ${risk.netPnl.toFixed(2)} INR reached against ${input.limitINR.toFixed(2)} INR limit`;
  const extraTrades: ExecutedTrade[] = [];
  let changed = false;
  const bots = input.bots.map((bot) => {
    if (bot.status === 'stopped' || bot.executionMode !== 'PAPER') return bot;
    if (bot.segment === 'FNO' && bot.activeOptionPositions?.length) {
      const strategy = strategyById.get(bot.strategyId);
      if (!strategy || strategy.segment !== 'FNO') {
        const line = `PAUSED · ${reason}; the saved F&O strategy is unavailable for a verified option square-off.`;
        changed = true;
        return { ...bot, status: 'paused' as const, runtimeUpdatedAt: input.now,
          orderSequenceLog: [...(bot.orderSequenceLog || []), line].slice(-40) };
      }
      try {
        const result = squareOffPaperOptionPositionsAtLastMark({
          bot, strategy, timestamp: input.now, assumptions: input.assumptions, auditLabel: reason,
        });
        if (result.trade) extraTrades.push(result.trade);
        changed = true;
        return result.bot;
      } catch {
        const line = `PAUSED · ${reason}; a fresh verified option quote is unavailable to close ${bot.symbol}.`;
        if (bot.status === 'paused' && (bot.orderSequenceLog || []).includes(line)) return bot;
        changed = true;
        return { ...bot, status: 'paused' as const, runtimeUpdatedAt: input.now,
          orderSequenceLog: [...(bot.orderSequenceLog || []), line].slice(-40) };
      }
    }
    if (bot.segment !== 'EQUITY') return bot;
    if (bot.activePosition) {
      const strategy = strategyById.get(bot.strategyId);
      const quote = input.quotes.get(bot.symbol.toUpperCase());
      if (strategy && Number.isFinite(quote) && (quote || 0) > 0) {
        const result = squareOffPaperPosition({
          bot, strategy, price: quote!, timestamp: input.now,
          assumptions: input.assumptions, auditLabel: reason,
        });
        if (result.trade) extraTrades.push(result.trade);
        changed = true;
        return result.bot;
      }
      const line = `PAUSED · ${reason}; a verified quote is unavailable to close ${bot.symbol}.`;
      if (bot.status === 'paused' && (bot.orderSequenceLog || []).includes(line)) return bot;
      changed = true;
      return { ...bot, status: 'paused' as const, runtimeUpdatedAt: input.now,
        orderSequenceLog: [...(bot.orderSequenceLog || []), line].slice(-40) };
    }
    if (bot.status !== 'active') return bot;
    changed = true;
    const line = `PAUSED · ${reason}`;
    return { ...bot, status: 'paused' as const, runtimeUpdatedAt: input.now,
      orderSequenceLog: [...(bot.orderSequenceLog || []), line].slice(-40) };
  });
  return {
    breached: true,
    changed,
    bots,
    tradeHistory: extraTrades.length ? [...input.tradeHistory, ...extraTrades].slice(-5000) : input.tradeHistory,
    risk,
  };
}

