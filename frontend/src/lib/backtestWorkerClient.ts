import type { Candle, Strategy } from '../types/trading';
import { generateSimulationTimeline, type BacktestOptions, type SimulationResult } from './backtestEngine';

export function runSimulationInWorker(
  strategy: Strategy,
  candles: Candle[],
  options: BacktestOptions,
  signal?: AbortSignal
): Promise<SimulationResult> {
  if (signal?.aborted) return Promise.reject(abortError());
  if (typeof Worker === 'undefined') {
    return Promise.resolve().then(() => {
      if (signal?.aborted) throw abortError();
      return generateSimulationTimeline(strategy, candles, options);
    });
  }

  const worker = new Worker(new URL('../workers/backtest.worker.ts', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      callback();
    };
    const onAbort = () => finish(() => reject(abortError()));
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    worker.onmessage = (event: MessageEvent<{ result?: SimulationResult; error?: string }>) => {
      if (event.data.error) finish(() => reject(new Error(event.data.error)));
      else if (event.data.result) finish(() => resolve(event.data.result!));
      else finish(() => reject(new Error('Backtest worker returned an empty result.')));
    };
    worker.onerror = (event) => finish(() => reject(new Error(event.message || 'Backtest worker failed.')));
    worker.postMessage({ strategy, candles, options });
  });
}

function abortError(): Error {
  const error = new Error('Backtest simulation was cancelled.');
  error.name = 'AbortError';
  return error;
}
