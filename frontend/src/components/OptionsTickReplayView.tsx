import React, { useState, useEffect, useRef } from 'react';
import type { PortfolioBacktestResult, OptionsSimulationTick } from '../core/portfolioBacktestEngine';
import {
  Play, Pause, RotateCcw, SkipForward, FastForward, Clock, Activity,
  TrendingUp, TrendingDown, Layers, ShieldAlert, CheckCircle2, Zap
} from 'lucide-react';

interface OptionsTickReplayViewProps {
  backtestResult: PortfolioBacktestResult | null;
  onOpenBuilder?: () => void;
}

export const OptionsTickReplayView: React.FC<OptionsTickReplayViewProps> = ({
  backtestResult,
  onOpenBuilder
}) => {
  const ticks = backtestResult?.simulationTicks || [];
  const [currentTickIndex, setCurrentTickIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(5); // ticks per second
  const timerRef = useRef<any>(null);

  // Reset to first tick whenever a new backtest result arrives
  useEffect(() => {
    setCurrentTickIndex(0);
    setIsPlaying(false);
  }, [backtestResult]);

  // Tick playback timer
  useEffect(() => {
    if (isPlaying && ticks.length > 0) {
      timerRef.current = setInterval(() => {
        setCurrentTickIndex((prev) => {
          if (prev >= ticks.length - 1) {
            setIsPlaying(false);
            return prev;
          }
          return prev + 1;
        });
      }, Math.max(30, Math.round(1000 / playbackSpeed)));
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isPlaying, playbackSpeed, ticks.length]);

  if (!backtestResult || ticks.length === 0) {
    return (
      <div className="p-12 text-center bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <Activity className="w-12 h-12 text-neutral-600 mx-auto" />
        <h3 className="text-base font-semibold text-white">No Simulation Replay Data</h3>
        <p className="text-xs text-neutral-400 max-w-md mx-auto">
          Choose a timeframe (e.g. 5m, 15m, 1h, 1d) and select "Tick-by-Tick Replay" in the Multi-Leg Options Builder to simulate candle-by-candle Black-Scholes Greek evolution and adjustments.
        </p>
        {onOpenBuilder && (
          <button
            onClick={onOpenBuilder}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium rounded-lg transition-colors"
          >
            Open Options Builder
          </button>
        )}
      </div>
    );
  }

  const currentTick: OptionsSimulationTick = ticks[currentTickIndex] || ticks[0];
  const progressPercent = Math.round((currentTickIndex / Math.max(1, ticks.length - 1)) * 100);

  // SVG chart dimensions for cumulative PnL
  const svgWidth = 600;
  const svgHeight = 120;
  const pnlHistory = ticks.slice(0, currentTickIndex + 1);
  const minPnl = Math.min(...ticks.map((t) => t.cumulativePnl), -100);
  const maxPnl = Math.max(...ticks.map((t) => t.cumulativePnl), 100);

  const scaleX = (idx: number) => (idx / Math.max(1, ticks.length - 1)) * svgWidth;
  const scaleY = (pnl: number) => {
    const range = maxPnl - minPnl || 1;
    return svgHeight - ((pnl - minPnl) / range) * (svgHeight - 20) - 10;
  };

  const pathD = pnlHistory.length > 0
    ? pnlHistory.map((t, idx) => `${idx === 0 ? 'M' : 'L'} ${scaleX(idx)} ${scaleY(t.cumulativePnl)}`).join(' ')
    : '';

  const zeroY = scaleY(0);

  return (
    <div className="space-y-6">
      {/* Playback Controls & Status Bar */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 font-mono text-xs border border-emerald-500/20 font-semibold">
                <span className={`w-2 h-2 rounded-full ${isPlaying ? 'bg-emerald-400 animate-pulse' : 'bg-neutral-500'}`}></span>
                {isPlaying ? 'SIMULATION PLAYING' : 'SIMULATION PAUSED'}
              </span>
              <span className="px-2 py-0.5 rounded bg-neutral-800 text-neutral-300 font-mono text-xs border border-neutral-700">
                TIMEFRAME: {backtestResult.timeframe.toUpperCase()}
              </span>
              <span className="px-2 py-0.5 rounded bg-neutral-800 text-neutral-300 font-mono text-xs border border-neutral-700">
                HORIZON: {backtestResult.range}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <h2 className="text-lg font-bold text-white tracking-tight">
                Tick Replay: {backtestResult.strategyName}
              </h2>
            </div>
          </div>

          {/* Time & Candle Readout (IST 24-Hour Format) */}
          <div className="bg-neutral-950 px-4 py-2.5 rounded-lg border border-neutral-800 text-right">
            <div className="flex items-center gap-2 justify-end text-xs text-neutral-400 font-mono">
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              <span>Simulated IST Timestamp:</span>
            </div>
            <div className="text-base font-bold text-emerald-400 font-mono tabular-nums tracking-wide">
              {currentTick.timeStr}
            </div>
          </div>
        </div>

        {/* Playback Button Strip */}
        <div className="p-3 bg-neutral-950/70 rounded-lg border border-neutral-800 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setIsPlaying(!isPlaying)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold text-white transition-all shadow-sm ${
                isPlaying ? 'bg-amber-600 hover:bg-amber-500' : 'bg-emerald-600 hover:bg-emerald-500'
              }`}
            >
              {isPlaying ? <Pause className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white" />}
              <span>{isPlaying ? 'Pause Replay' : 'Play Simulation'}</span>
            </button>

            <button
              onClick={() => {
                setIsPlaying(false);
                setCurrentTickIndex((prev) => Math.min(ticks.length - 1, prev + 1));
              }}
              disabled={currentTickIndex >= ticks.length - 1}
              className="flex items-center gap-1.5 px-3 py-2 bg-neutral-800 hover:bg-neutral-700 disabled:opacity-30 text-neutral-200 rounded-lg text-xs font-mono transition-colors"
            >
              <SkipForward className="w-3.5 h-3.5" />
              <span>Step Next</span>
            </button>

            <button
              onClick={() => {
                setIsPlaying(false);
                setCurrentTickIndex(0);
              }}
              className="flex items-center gap-1.5 px-3 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 rounded-lg text-xs font-mono transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          </div>

          {/* Speed Multiplier Selector */}
          <div className="flex items-center gap-2">
            <span className="text-xs text-neutral-400 font-mono">Speed:</span>
            {[1, 2, 5, 10, 25].map((speed) => (
              <button
                key={speed}
                onClick={() => setPlaybackSpeed(speed)}
                className={`px-2 py-1 text-xs font-mono rounded transition-colors ${
                  playbackSpeed === speed
                    ? 'bg-sky-600 text-white font-bold'
                    : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
                }`}
              >
                {speed}x
              </button>
            ))}
          </div>

          {/* Progress Indicator */}
          <div className="text-xs font-mono text-neutral-400">
            Tick <span className="text-white font-bold">{currentTickIndex + 1}</span> of <span className="text-white">{ticks.length}</span> ({progressPercent}%)
          </div>
        </div>

        {/* Timeline Scrubber */}
        <div className="space-y-1">
          <input
            type="range"
            min={0}
            max={ticks.length - 1}
            value={currentTickIndex}
            onChange={(e) => {
              setIsPlaying(false);
              setCurrentTickIndex(Number(e.target.value));
            }}
            className="w-full h-2 bg-neutral-800 rounded-lg appearance-none cursor-pointer accent-emerald-500"
          />
          <div className="flex justify-between text-[10px] font-mono text-neutral-500">
            <span>Start: {ticks[0]?.timeStr}</span>
            <span>Current: {currentTick.timeStr}</span>
            <span>End: {ticks[ticks.length - 1]?.timeStr}</span>
          </div>
        </div>
      </div>

      {/* Spot Price & Greek Banner */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="p-3.5 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Spot Price</div>
          <div className="text-base font-bold font-mono text-emerald-400 tabular-nums">
            ₹{currentTick.spotPrice.toLocaleString('en-IN')}
          </div>
          <div className="text-[10px] font-mono text-neutral-500 mt-0.5">
            O: {currentTick.open} | C: {currentTick.close}
          </div>
        </div>

        <div className="p-3.5 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Cum. P&amp;L</div>
          <div className={`text-base font-bold font-mono tabular-nums ${currentTick.cumulativePnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {currentTick.cumulativePnl >= 0 ? '+' : ''}₹{currentTick.cumulativePnl.toLocaleString('en-IN')}
          </div>
          <div className="text-[10px] font-mono text-neutral-500 mt-0.5">
            Tick PnL: {currentTick.tickPnl >= 0 ? '+' : ''}₹{currentTick.tickPnl}
          </div>
        </div>

        <div className="p-3.5 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Running Equity</div>
          <div className="text-base font-bold font-mono text-white tabular-nums">
            ₹{currentTick.equity.toLocaleString('en-IN')}
          </div>
          <div className="text-[10px] font-mono text-neutral-500 mt-0.5">
            Init: ₹{backtestResult.initialCapital.toLocaleString('en-IN')}
          </div>
        </div>

        <div className="p-3.5 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Portfolio Delta (Δ)</div>
          <div className={`text-base font-bold font-mono tabular-nums ${Math.abs(currentTick.portfolioDelta) < 0.1 ? 'text-emerald-400' : 'text-amber-400'}`}>
            {currentTick.portfolioDelta >= 0 ? '+' : ''}{currentTick.portfolioDelta}
          </div>
          <div className="text-[10px] font-mono text-neutral-500 mt-0.5">
            {Math.abs(currentTick.portfolioDelta) < 0.1 ? 'Delta Neutral' : 'Directional Bias'}
          </div>
        </div>

        <div className="p-3.5 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Portfolio Theta (Θ)</div>
          <div className={`text-base font-bold font-mono tabular-nums ${currentTick.portfolioTheta >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {currentTick.portfolioTheta >= 0 ? '+' : ''}₹{currentTick.portfolioTheta}/day
          </div>
          <div className="text-[10px] font-mono text-neutral-500 mt-0.5">
            Time Decay Benefit
          </div>
        </div>

        <div className="p-3.5 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Portfolio Vega (ν)</div>
          <div className="text-base font-bold font-mono text-sky-400 tabular-nums">
            ₹{currentTick.portfolioVega}/1% IV
          </div>
          <div className="text-[10px] font-mono text-neutral-500 mt-0.5">
            Volatility Exposure
          </div>
        </div>
      </div>

      {/* Live Leg States for this Tick */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">Active Legs State at Current Tick</h3>
          </div>
          <span className="text-xs text-neutral-400 font-mono">
            {currentTick.legStates.length} Strategy Legs
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {currentTick.legStates.map((leg) => {
            const isProfit = leg.pnl >= 0;
            return (
              <div
                key={leg.legId}
                className={`p-4 rounded-xl border transition-all ${
                  leg.status === 'SL_HIT'
                    ? 'bg-rose-950/20 border-rose-500/40'
                    : leg.status === 'TP_HIT'
                    ? 'bg-emerald-950/20 border-emerald-500/40'
                    : 'bg-neutral-950/60 border-neutral-800'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <span className={`px-2 py-0.5 rounded text-[11px] font-bold font-mono ${
                    leg.action === 'SELL' ? 'bg-rose-500/10 text-rose-400 border border-rose-500/30' : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                  }`}>
                    {leg.action} {leg.strike} {leg.type}
                  </span>
                  <span className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded font-semibold ${
                    leg.status === 'SL_HIT' ? 'bg-rose-500 text-white' :
                    leg.status === 'TP_HIT' ? 'bg-emerald-500 text-white' :
                    leg.status === 'TRAILING_ACTIVE' ? 'bg-sky-500/20 text-sky-400 border border-sky-500/30' :
                    'bg-neutral-800 text-neutral-300'
                  }`}>
                    {leg.status}
                  </span>
                </div>

                <div className="space-y-1.5 text-xs font-mono">
                  <div className="flex justify-between text-neutral-400">
                    <span>Entry Premium:</span>
                    <span className="text-neutral-200">₹{leg.entryPrice}</span>
                  </div>
                  <div className="flex justify-between text-neutral-400">
                    <span>Current Premium:</span>
                    <span className="text-white font-bold">₹{leg.currentPremium}</span>
                  </div>
                  <div className="flex justify-between text-neutral-400">
                    <span>Delta / Theta:</span>
                    <span className="text-neutral-300">{leg.delta} / {leg.theta}</span>
                  </div>
                  <div className="flex justify-between pt-1.5 border-t border-neutral-800 font-bold">
                    <span>Leg P&amp;L:</span>
                    <span className={isProfit ? 'text-emerald-400' : 'text-rose-400'}>
                      {isProfit ? '+' : ''}₹{leg.pnl.toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Mini Equity Curve for Played Ticks */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">Cumulative P&amp;L Progression (Tick 1 to {currentTickIndex + 1})</h3>
          </div>
          <span className="text-xs font-mono text-neutral-400">
            Current PnL: <span className={currentTick.cumulativePnl >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
              {currentTick.cumulativePnl >= 0 ? '+' : ''}₹{currentTick.cumulativePnl.toLocaleString('en-IN')}
            </span>
          </span>
        </div>

        <div className="relative w-full h-[120px] bg-neutral-950 rounded-lg border border-neutral-800 overflow-hidden">
          <svg viewBox={`0 0 ${svgWidth} ${svgHeight}`} className="w-full h-full" preserveAspectRatio="none">
            {/* Zero Line */}
            <line
              x1={0}
              y1={zeroY}
              x2={svgWidth}
              y2={zeroY}
              stroke="#374151"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
            {/* Cumulative PnL line */}
            <path
              d={pathD}
              fill="none"
              stroke="#10b981"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </div>
      </div>
    </div>
  );
};
