import type { ExecutedTrade, PaperBot, Strategy } from '../types/trading';
import type { PaperExecutionAssumptions } from './paperTradingEngine';
import { squareOffPaperOptionPositionsAtLastMark, squareOffPaperPosition } from './paperTradingEngine';

export interface PaperKillSwitchResult {
  bots: PaperBot[];
  tradeHistory: ExecutedTrade[];
  stoppedCount: number;
  squaredOffCount: number;
  positionsAwaitingQuote: number;
  positionsUnsupportedForExit: number;
}

/** Halt new paper entries, closing positions only when a fresh verified quote is supplied. */
export function applyPaperKillSwitch(input: {
  bots: PaperBot[];
  tradeHistory: ExecutedTrade[];
  strategies: Strategy[];
  quotes: Map<string, number>;
  now: number;
  assumptions: PaperExecutionAssumptions;
}): PaperKillSwitchResult {
  const strategyById = new Map(input.strategies.map((strategy) => [strategy.id, strategy]));
  const trades: ExecutedTrade[] = [];
  let stoppedCount = 0;
  let squaredOffCount = 0;
  let positionsAwaitingQuote = 0;
  let positionsUnsupportedForExit = 0;

  const bots = input.bots.map((bot) => {
    if (bot.executionMode !== 'PAPER' || (bot.status === 'stopped' && !bot.activePosition && !bot.activeOptionPositions?.length)) return bot;
    stoppedCount++;
    if (bot.activeOptionPositions?.length) {
      const strategy = strategyById.get(bot.strategyId);
      if (strategy?.segment === 'FNO' && bot.segment === 'FNO') {
        try {
          const result = squareOffPaperOptionPositionsAtLastMark({
            bot, strategy, timestamp: input.now, assumptions: input.assumptions, auditLabel: 'PAPER KILL SWITCH',
          });
          if (result.trade) trades.push(result.trade);
          squaredOffCount++;
          return { ...result.bot, status: 'stopped' as const, controlUpdatedAt: input.now, runtimeUpdatedAt: input.now };
        } catch {
          positionsAwaitingQuote++;
          const line = 'PAUSED · Paper engine halted; open option basket remains under exit monitoring until a fresh verified option quote is available.';
          const log = bot.orderSequenceLog || [];
          return {
            ...bot,
            status: 'paused' as const,
            controlUpdatedAt: input.now,
            runtimeUpdatedAt: input.now,
            orderSequenceLog: log.includes(line) ? log : [...log, line].slice(-40),
          };
        }
      }
      positionsUnsupportedForExit++;
      const line = 'PAUSED · Paper engine halted; the saved F&O strategy is unavailable for verified option square-off.';
      const log = bot.orderSequenceLog || [];
      return { ...bot, status: 'paused' as const, controlUpdatedAt: input.now, runtimeUpdatedAt: input.now,
        orderSequenceLog: log.includes(line) ? log : [...log, line].slice(-40) };
    }
    if (bot.activePosition) {
      const strategy = strategyById.get(bot.strategyId);
      const quote = input.quotes.get(bot.symbol.toUpperCase());
      if (strategy?.segment === 'EQUITY' && bot.segment === 'EQUITY' && Number.isFinite(quote) && (quote || 0) > 0) {
        const result = squareOffPaperPosition({
          bot,
          strategy,
          price: quote!,
          timestamp: input.now,
          assumptions: input.assumptions,
          auditLabel: 'PAPER KILL SWITCH',
        });
        if (result.trade) trades.push(result.trade);
        squaredOffCount++;
        return { ...result.bot, status: 'stopped' as const, controlUpdatedAt: input.now, runtimeUpdatedAt: input.now };
      }

      const canMonitorEquityExit = Boolean(strategy?.segment === 'EQUITY' && bot.segment === 'EQUITY');
      if (canMonitorEquityExit) positionsAwaitingQuote++;
      else positionsUnsupportedForExit++;
      const line = canMonitorEquityExit
        ? 'PAUSED · Paper engine halted; open virtual position remains under exit monitoring until a verified quote is available.'
        : 'PAUSED · Paper engine halted; position was not automatically closed because supported exit pricing is unavailable.';
      const log = bot.orderSequenceLog || [];
      return {
        ...bot,
        status: 'paused' as const,
        controlUpdatedAt: input.now,
        runtimeUpdatedAt: input.now,
        orderSequenceLog: log.includes(line) ? log : [...log, line].slice(-40),
      };
    }

    const line = 'PAPER KILL SWITCH · New strategy entries halted.';
    const log = bot.orderSequenceLog || [];
    return {
      ...bot,
      status: 'stopped' as const,
      controlUpdatedAt: input.now,
      runtimeUpdatedAt: input.now,
      orderSequenceLog: log.includes(line) ? log : [...log, line].slice(-40),
    };
  });

  return {
    bots,
    tradeHistory: trades.length ? [...input.tradeHistory, ...trades].slice(-5000) : input.tradeHistory,
    stoppedCount,
    squaredOffCount,
    positionsAwaitingQuote,
    positionsUnsupportedForExit,
  };
}
