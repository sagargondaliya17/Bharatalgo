import React, { useState } from 'react';
import { MultiLegOptionsBuilder } from './MultiLegOptionsBuilder';
import { DayHeatmapMatrixView } from './DayHeatmapMatrixView';
import { GreeksEvolutionView } from './GreeksEvolutionView';
import { OptionsTickReplayView } from './OptionsTickReplayView';
import { NseMarginCalculatorView } from './NseMarginCalculatorView';
import type { PortfolioBacktestResult } from '../core/portfolioBacktestEngine';
import type { OptionStrategyLeg } from '../core/optionsAdjustmentEngine';
import { useTrading } from '../context/TradingContext';
import { Layers, Calendar, Activity, Play, CheckCircle2, ShieldCheck, ArrowRight, Zap, Calculator } from 'lucide-react';
import { getOfficialNseLotSize } from '../core/calculations';
import { buildInstitutionalOptionsStrategy } from '../core/institutionalOptionsStrategy';

export const InstitutionalOptionsPortal: React.FC = () => {
  const { instruments, addStrategy } = useTrading();
  const niftyInst = instruments.find((i) => i.symbol === 'NIFTY' || i.symbol === 'NIFTY 50');
  const currentSpot = niftyInst?.lastPrice || 0;
  const currentSymbol = niftyInst?.symbol.includes('BANK') ? 'BANKNIFTY' : 'NIFTY';

  const [activeSubTab, setActiveSubTab] = useState<'builder' | 'heatmap' | 'simulation' | 'margin' | 'greeks'>('builder');
  const [backtestResult, setBacktestResult] = useState<PortfolioBacktestResult | null>(null);
  const [isBacktesting, setIsBacktesting] = useState(false);
  const [deployNotification, setDeployNotification] = useState<string | null>(null);
  const [backtestError, setBacktestError] = useState<string | null>(null);

  const handleRunBacktest = (
    legs: OptionStrategyLeg[],
    timeframe: '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w' = '1d',
    range: string = '3mo',
    simulationMode: 'instant' | 'tick' = 'instant'
  ) => {
    setIsBacktesting(true);
    setBacktestResult(null);
    setBacktestError('This options heatmap/replay path was using generated premiums and synthetic spot candles. It is disabled until it is connected to real historical underlying and option-contract candles. Use the prompt-driven backtest for results based on market data.');
    setIsBacktesting(false);
  };

  const handleSaveStrategy = (legs: OptionStrategyLeg[]) => {
    const result = buildInstitutionalOptionsStrategy({
      id: `inst-${globalThis.crypto.randomUUID()}`,
      symbol: currentSymbol,
      legs,
    });
    if (!result.strategy) {
      setBacktestError(`This setup was not saved because its behavior cannot be preserved by the shared strategy engine: ${result.errors.join(' ')}`);
      setDeployNotification(null);
      return;
    }
    setBacktestError(null);
    addStrategy(result.strategy);
    setDeployNotification(`Saved "${result.strategy.name}" to your strategy workspace. Review it in Strategy Builder, then start it from Dashboard in paper mode.`);
    setTimeout(() => setDeployNotification(null), 7000);
  };

  return (
    <div className="space-y-6">
      {/* Top Banner & Tab Navigation */}
      <div className="bg-[#0D1322] border border-neutral-800 rounded-2xl p-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 font-mono text-xs border border-emerald-500/30 font-semibold">
              INSTITUTIONAL F&O ENGINE
            </span>
            <span className="text-xs text-neutral-400 font-mono">Stockmock &amp; AlgoTest Parity</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">
            Multi-Leg Options &amp; Portfolio Backtester
          </h1>
          <p className="text-xs text-neutral-400 mt-1 max-w-2xl">
            Construct complex multi-leg options strategies, configure institutional Wait-and-Trade breakout, Trailing SL (lock &amp; step), and Re-entry, with day-of-week heatmaps and live Greek decay evolution.
          </p>
        </div>

        {/* Sub-tab navigation */}
        <div className="flex items-center gap-1.5 p-1 bg-neutral-900 border border-neutral-800 rounded-xl">
          <button
            onClick={() => setActiveSubTab('builder')}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-all ${
              activeSubTab === 'builder'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>Strategy Builder</span>
          </button>

          <button
            onClick={() => setActiveSubTab('heatmap')}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-all ${
              activeSubTab === 'heatmap'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>Day Heatmap &amp; Matrix</span>
            {backtestResult && (
              <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
            )}
          </button>

          <button
            onClick={() => setActiveSubTab('simulation')}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-all ${
              activeSubTab === 'simulation'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            <span>Tick-by-Tick Replay</span>
            {backtestResult && (
              <span className="w-2 h-2 rounded-full bg-sky-400"></span>
            )}
          </button>

          <button
            onClick={() => setActiveSubTab('margin')}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-all ${
              activeSubTab === 'margin'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            <span>Margin Calculator</span>
            <span className="px-1.5 py-0.2 bg-emerald-500/20 text-emerald-300 rounded text-[10px] font-mono font-bold">
              SPAN
            </span>
          </button>

          <button
            onClick={() => setActiveSubTab('greeks')}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-all ${
              activeSubTab === 'greeks'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Greeks &amp; Theta Decay</span>
          </button>
        </div>
      </div>

      {/* Deployment Notification */}
      {deployNotification && (
        <div className="p-4 bg-emerald-950/40 border border-emerald-500/40 rounded-xl flex items-center justify-between text-emerald-300 text-xs font-mono">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>{deployNotification}</span>
          </div>
          <button
            onClick={() => setDeployNotification(null)}
            className="text-neutral-400 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Backtesting Loader */}
      {isBacktesting && (
        <div className="p-8 text-center bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="inline-block w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mb-3"></div>
          <p className="text-sm font-medium text-white">Simulating Multi-Timeframe Options Portfolio &amp; Greeks...</p>
          <p className="text-xs text-neutral-400 font-mono mt-1">Executing Wait-and-Trade, Trailing SL steps, and STT/Brokerage friction</p>
        </div>
      )}

      {/* Main Tab Panels */}
      {!isBacktesting && (
        <>
          {backtestError && <div role="alert" className="rounded-lg border border-amber-700 bg-amber-950/40 p-3 text-xs text-amber-200">{backtestError}</div>}
          {!currentSpot ? <div role="status" className="rounded-xl border border-amber-700 bg-amber-950/30 p-6 text-center text-sm text-amber-200">A live quote is unavailable for {currentSymbol}. Options tools are paused; no sample spot price will be substituted.</div> : <>
          {activeSubTab === 'builder' && (
            <MultiLegOptionsBuilder
              currentSpot={currentSpot}
              lotSize={getOfficialNseLotSize(currentSymbol, 'FNO')}
              symbol={currentSymbol}
              onRunBacktest={handleRunBacktest}
              onSaveStrategy={handleSaveStrategy}
              onOpenMarginCalculator={() => setActiveSubTab('margin')}
            />
          )}

          {activeSubTab === 'heatmap' && (
            <DayHeatmapMatrixView
              backtestResult={backtestResult}
              onOpenBuilder={() => setActiveSubTab('builder')}
            />
          )}

          {activeSubTab === 'simulation' && (
            <OptionsTickReplayView
              backtestResult={backtestResult}
              onOpenBuilder={() => setActiveSubTab('builder')}
            />
          )}

          {activeSubTab === 'margin' && (
            <NseMarginCalculatorView
              currentSpot={currentSpot}
              symbol={currentSymbol}
              onApplyToBuilder={() => setActiveSubTab('builder')}
              onSaveStrategy={handleSaveStrategy}
            />
          )}

          {activeSubTab === 'greeks' && (
            <GreeksEvolutionView
              backtestResult={backtestResult}
              currentSpot={currentSpot}
            />
          )}
          </>}
        </>
      )}
    </div>
  );
};
