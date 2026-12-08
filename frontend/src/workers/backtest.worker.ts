import { generateSimulationTimeline, type BacktestOptions } from '../core/backtestEngine';
import type { Candle, Strategy } from '../types/trading';

type WorkerScope = {
  onmessage: ((event: MessageEvent<{ strategy: Strategy; candles: Candle[]; options: BacktestOptions }>) => void) | null;
  postMessage: (message: { result?: ReturnType<typeof generateSimulationTimeline>; error?: string }) => void;
};

const scope = self as unknown as WorkerScope;
scope.onmessage = ({ data }) => {
  try {
    scope.postMessage({ result: generateSimulationTimeline(data.strategy, data.candles, data.options) });
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : 'Backtest simulation failed.' });
  }
};
