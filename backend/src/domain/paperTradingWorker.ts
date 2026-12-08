import type { Candle, ExecutedTrade, PaperBot, Strategy } from '../types/trading';
import { processPaperOptionStrategySnapshot, processPaperStrategyCandle, type PaperExecutionAssumptions, type PaperOptionChainSnapshot, validatePaperStrategyData } from './paperTradingEngine';
import type { DhanOptionContract } from './dhanHistoricalOptionStore';

const TIMEFRAME_MS: Record<string, number> = { '1m': 60_000, '5m': 300_000, '15m': 900_000 };

export interface PaperBotAdvanceResult {
  bot: PaperBot;
  trades: ExecutedTrade[];
  processedCandles: number;
}

/** Replay only new, closed sampled candles after bot creation/control; historical bars seed indicators only. */
export function advancePaperBotOnSampleCandles(input: {
  bot: PaperBot;
  strategy: Strategy;
  historicalCandles: Candle[];
  sampledCandles: Candle[];
  assumptions: PaperExecutionAssumptions;
  optionMarket?: { spot: number; contracts: DhanOptionContract[]; chains: PaperOptionChainSnapshot[]; now: number };
}): PaperBotAdvanceResult {
  const { strategy, historicalCandles, sampledCandles, assumptions } = input;
  let bot = input.bot;
  const intervalMs = TIMEFRAME_MS[strategy.timeframe];
  if (!intervalMs) throw new Error(`Paper execution does not support the ${strategy.timeframe} timeframe yet.`);
  const dataIssues = validatePaperStrategyData(strategy);
  if (dataIssues.length) throw new Error(dataIssues.join(' '));
  if (strategy.id !== bot.strategyId || strategy.symbol.trim().toUpperCase() !== bot.symbol.trim().toUpperCase()) {
    throw new Error('Paper bot strategy ownership or instrument does not match its stored strategy.');
  }
  const createdAt = Date.parse(bot.createdAt);
  const cutoff = Math.max(Number.isFinite(createdAt) ? createdAt : 0, bot.lastProcessedCandleAt || 0, bot.controlUpdatedAt || 0);
  const history = historicalCandles.filter((candle) => Number.isFinite(candle.timestamp) && candle.timestamp < cutoff)
    .sort((a, b) => a.timestamp - b.timestamp);
  const samples = sampledCandles.filter((candle) => Number.isFinite(candle.timestamp) && candle.timestamp > cutoff)
    .sort((a, b) => a.timestamp - b.timestamp);
  if (strategy.segment === 'FNO') {
    if (samples.length > 1) {
      const message = `PAUSED · ${samples.length} completed option signal candles accumulated before the next live option quote; exact historical option fills are unavailable.`;
      const orderSequenceLog = (bot.orderSequenceLog || []).includes(message)
        ? bot.orderSequenceLog
        : [...(bot.orderSequenceLog || []), message].slice(-40);
      return {
        bot: { ...bot, status: 'paused', runtimeUpdatedAt: input.optionMarket?.now ?? Date.now(), orderSequenceLog },
        trades: [],
        processedCandles: 0,
      };
    }
    if (!input.optionMarket) throw new Error('Verified option-contract quote data is required for F&O paper execution.');
    const byTimestamp = new Map<number, Candle>();
    for (const candle of history) byTimestamp.set(candle.timestamp, candle);
    for (const candle of samples) byTimestamp.set(candle.timestamp, candle);
    const candles = [...byTimestamp.values()].sort((a, b) => a.timestamp - b.timestamp);
    const newCandle = samples.at(-1);
    const result = processPaperOptionStrategySnapshot({
      bot, strategy, candles, newCandle,
      spot: input.optionMarket.spot,
      contracts: input.optionMarket.contracts,
      chains: input.optionMarket.chains,
      now: input.optionMarket.now,
      assumptions,
    });
    return {
      bot: { ...result.bot, runtimeUpdatedAt: input.optionMarket.now },
      trades: result.trade ? [result.trade] : [],
      processedCandles: newCandle ? 1 : 0,
    };
  }
  const trades: ExecutedTrade[] = [];
  let processedCandles = 0;
  const byTimestamp = new Map<number, Candle>();
  for (const candle of history) byTimestamp.set(candle.timestamp, candle);
  const historyBars = [...byTimestamp.values()];

  for (const sample of samples) {
    if (bot.status !== 'active' && !(bot.status === 'paused' && bot.activePosition)) break;
    const candleMap = new Map(historyBars.map((candle) => [candle.timestamp, candle]));
    for (const candidate of sampledCandles) {
      if (candidate.timestamp <= sample.timestamp && !candleMap.has(candidate.timestamp)) candleMap.set(candidate.timestamp, candidate);
    }
    const candles = [...candleMap.values()].sort((a, b) => a.timestamp - b.timestamp);
    const result = processPaperStrategyCandle({ bot, strategy, candles, assumptions });
    bot = { ...result.bot, runtimeUpdatedAt: Date.now(), lastProcessedCandleAt: sample.timestamp };
    if (result.trade) trades.push(result.trade);
    processedCandles++;
  }
  return { bot, trades, processedCandles };
}

