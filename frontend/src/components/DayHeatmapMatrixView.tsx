import React from 'react';
import type { PortfolioBacktestResult } from '../core/portfolioBacktestEngine';
import { Calendar, TrendingUp, TrendingDown, Percent, Award, ShieldAlert, BarChart2 } from 'lucide-react';

interface DayHeatmapMatrixViewProps {
  backtestResult: PortfolioBacktestResult | null;
  onOpenBuilder?: () => void;
}

export const DayHeatmapMatrixView: React.FC<DayHeatmapMatrixViewProps> = ({
  backtestResult,
  onOpenBuilder
}) => {
  if (!backtestResult) {
    return (
      <div className="p-12 text-center bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <Calendar className="w-12 h-12 text-neutral-600 mx-auto" />
        <h3 className="text-base font-semibold text-white">No Portfolio Backtest Run Yet</h3>
        <p className="text-xs text-neutral-400 max-w-md mx-auto">
          Configure strategy legs in the Multi-Leg Options Builder and run a backtest to generate day-of-week heatmaps and monthly performance matrices.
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

  const {
    strategyName,
    timeframe,
    range,
    netPnl,
    netReturnPercent,
    totalCharges,
    winRate,
    profitFactor,
    sharpeRatio,
    maxDrawdownPercent,
    maxConsecutiveLosses,
    dayOfWeekBreakdown,
    monthlyMatrix
  } = backtestResult;

  // Find best performing day
  const bestDay = [...dayOfWeekBreakdown].sort((a, b) => b.totalPnl - a.totalPnl)[0];

  return (
    <div className="space-y-6">
      {/* Portfolio Strategy & Timeframe Info Header */}
      <div className="p-4 bg-neutral-900 border border-neutral-800 rounded-xl flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 font-mono text-xs border border-emerald-500/30 font-semibold">
              TIMEFRAME: {timeframe ? timeframe.toUpperCase() : '1D'}
            </span>
            <span className="px-2 py-0.5 rounded bg-sky-500/10 text-sky-400 font-mono text-xs border border-sky-500/30 font-semibold">
              HORIZON: {range || '90 Days'}
            </span>
            <span className="text-xs text-neutral-400 font-mono">NSE F&amp;O Options Engine</span>
          </div>
          <h2 className="text-base font-bold text-white">{strategyName}</h2>
        </div>

        <div className="flex items-center gap-3">
          {onOpenBuilder && (
            <button
              onClick={onOpenBuilder}
              className="px-3 py-1.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-mono rounded-lg border border-neutral-700 transition-colors"
            >
              Modify Strategy Legs
            </button>
          )}
        </div>
      </div>

      {/* Top Metric Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
        <div className="p-4 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Net P&L</div>
          <div className={`text-lg font-bold font-mono tabular-nums ${netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {netPnl >= 0 ? '+' : ''}₹{netPnl.toLocaleString('en-IN')}
          </div>
          <div className="text-[11px] font-mono text-neutral-500 mt-0.5">
            ({netReturnPercent >= 0 ? '+' : ''}{netReturnPercent}% ROI)
          </div>
        </div>

        <div className="p-4 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Win Rate</div>
          <div className="text-lg font-bold font-mono tabular-nums text-white">
            {winRate}%
          </div>
          <div className="text-[11px] font-mono text-neutral-500 mt-0.5">
            {backtestResult.winTrades}W / {backtestResult.lossTrades}L
          </div>
        </div>

        <div className="p-4 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Profit Factor</div>
          <div className="text-lg font-bold font-mono tabular-nums text-sky-400">
            {profitFactor}
          </div>
          <div className="text-[11px] font-mono text-neutral-500 mt-0.5">
            Sharpe: {sharpeRatio}
          </div>
        </div>

        <div className="p-4 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Max Drawdown</div>
          <div className="text-lg font-bold font-mono tabular-nums text-rose-400">
            -{maxDrawdownPercent}%
          </div>
          <div className="text-[11px] font-mono text-neutral-500 mt-0.5">
            ₹{backtestResult.maxDrawdownAmount.toLocaleString('en-IN')}
          </div>
        </div>

        <div className="p-4 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Max Loss Streak</div>
          <div className="text-lg font-bold font-mono tabular-nums text-amber-400">
            {maxConsecutiveLosses} Days
          </div>
          <div className="text-[11px] font-mono text-neutral-500 mt-0.5">
            Streak recovery: Fast
          </div>
        </div>

        <div className="p-4 bg-neutral-900 border border-neutral-800 rounded-xl">
          <div className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider mb-1">Indian F&O Friction</div>
          <div className="text-lg font-bold font-mono tabular-nums text-neutral-300">
            ₹{totalCharges.toLocaleString('en-IN')}
          </div>
          <div className="text-[11px] font-mono text-neutral-500 mt-0.5">
            Brokerage, STT, GST
          </div>
        </div>
      </div>

      {/* 1. Day of Week P&L Breakdown Table (Mon - Fri) */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">Day-Wise Performance Breakdown (Mon–Fri Heatmap)</h3>
          </div>
          {bestDay && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-mono font-medium">
              <Award className="w-3.5 h-3.5" />
              <span>Optimal Day: {bestDay.dayName} (₹{bestDay.totalPnl.toLocaleString('en-IN')})</span>
            </div>
          )}
        </div>

        <div className="overflow-x-auto border border-neutral-800 rounded-lg">
          <table className="w-full text-xs text-left">
            <thead className="bg-neutral-950/80 text-neutral-400 font-mono uppercase tracking-wider border-b border-neutral-800">
              <tr>
                <th className="px-4 py-3">Day</th>
                <th className="px-4 py-3">Sessions</th>
                <th className="px-4 py-3">Win Rate</th>
                <th className="px-4 py-3">Total P&L (₹)</th>
                <th className="px-4 py-3">Avg P&L / Day</th>
                <th className="px-4 py-3">Max Profit</th>
                <th className="px-4 py-3">Max Loss</th>
                <th className="px-4 py-3">Profit Factor</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/80">
              {dayOfWeekBreakdown.map((day) => {
                const isBest = bestDay?.dayName === day.dayName;
                return (
                  <tr
                    key={day.dayName}
                    className={`transition-colors hover:bg-neutral-800/40 ${
                      isBest ? 'bg-emerald-500/[0.04]' : ''
                    }`}
                  >
                    <td className="px-4 py-3 font-medium text-white flex items-center gap-2">
                      <span className="font-mono">{day.dayName}</span>
                      {isBest && (
                        <span className="text-[10px] font-mono text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/30">
                          TOP
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-neutral-400 tabular-nums">
                      {day.tradesCount}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div className="w-16 bg-neutral-800 h-1.5 rounded-full overflow-hidden">
                          <div
                            className={`h-full ${day.winRate >= 60 ? 'bg-emerald-500' : 'bg-amber-500'}`}
                            style={{ width: `${day.winRate}%` }}
                          />
                        </div>
                        <span className="font-mono font-medium text-neutral-200 tabular-nums">
                          {day.winRate}%
                        </span>
                      </div>
                    </td>
                    <td className={`px-4 py-3 font-mono font-bold tabular-nums ${day.totalPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {day.totalPnl >= 0 ? '+' : ''}₹{day.totalPnl.toLocaleString('en-IN')}
                    </td>
                    <td className={`px-4 py-3 font-mono tabular-nums ${day.avgPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {day.avgPnl >= 0 ? '+' : ''}₹{day.avgPnl.toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3 font-mono text-emerald-400 tabular-nums">
                      +₹{day.maxProfit.toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3 font-mono text-rose-400 tabular-nums">
                      ₹{day.maxLoss.toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-3 font-mono font-medium text-neutral-200 tabular-nums">
                      {day.profitFactor}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 2. Monthly Performance Matrix (Year x Jan-Dec) */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BarChart2 className="w-4 h-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-white">Monthly Returns Matrix</h3>
          </div>
          <span className="text-xs text-neutral-500 font-mono">Institutional Monthly Grid</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
          {monthlyMatrix.map((month) => {
            const isProfitable = month.pnl >= 0;
            return (
              <div
                key={`${month.year}-${month.month}`}
                className={`p-3.5 rounded-xl border transition-all ${
                  isProfitable
                    ? 'bg-emerald-950/20 border-emerald-500/30 hover:border-emerald-500/60'
                    : 'bg-rose-950/20 border-rose-500/30 hover:border-rose-500/60'
                }`}
              >
                <div className="flex items-center justify-between text-xs text-neutral-400 mb-1.5 font-mono">
                  <span>{month.monthName} {month.year}</span>
                  <span className="text-[11px]">{month.winRate}% WR</span>
                </div>
                <div className={`text-base font-bold font-mono tabular-nums ${isProfitable ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {isProfitable ? '+' : ''}₹{month.pnl.toLocaleString('en-IN')}
                </div>
                <div className="text-[11px] font-mono text-neutral-400 mt-1">
                  {month.returnPercent >= 0 ? '+' : ''}{month.returnPercent}% ROI ({month.tradesCount} sessions)
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
