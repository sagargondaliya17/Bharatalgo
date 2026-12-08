import React, { useState } from 'react';
import type { PortfolioBacktestResult } from '../core/portfolioBacktestEngine';
import { generateThetaDecayCurve } from '../core/blackScholes';
import { Activity, Zap, Clock, ShieldCheck, Flame } from 'lucide-react';

interface GreeksEvolutionViewProps {
  backtestResult: PortfolioBacktestResult | null;
  currentSpot?: number;
}

export const GreeksEvolutionView: React.FC<GreeksEvolutionViewProps> = ({
  backtestResult,
  currentSpot = 0
}) => {
  const [ivLevel, setIvLevel] = useState<number>(14); // 14%
  const [selectedGreek, setSelectedGreek] = useState<'theta' | 'delta' | 'gamma' | 'vega'>('theta');

  const intradayPoints = backtestResult?.intradayGreeks || [];

  if (!intradayPoints.length) {
    return <div className="rounded-xl border border-neutral-800 bg-neutral-900 p-8 text-center text-sm text-neutral-400">No live option-chain Greeks are available. Run an F&amp;O backtest with real contract data; modelled samples are hidden.</div>;
  }

  // Latest Greeks
  const latest = intradayPoints[intradayPoints.length - 1];

  // Theoretical Theta Decay Curve
  const thetaDecayCurve = generateThetaDecayCurve(currentSpot, currentSpot, ivLevel / 100, 'CE', 10);

  // SVG dimensions for Intraday Evolution
  const svgWidth = 600;
  const svgHeight = 180;
  const padding = { top: 15, right: 30, bottom: 25, left: 45 };

  // Calculate dynamic Greek curve coordinates
  const values = intradayPoints.map((pt) => {
    switch (selectedGreek) {
      case 'theta': return pt.portfolioTheta;
      case 'delta': return pt.portfolioDelta;
      case 'gamma': return pt.portfolioGamma * 1000;
      case 'vega': return pt.portfolioVega;
    }
  });

  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const range = maxVal - minVal === 0 ? 1 : maxVal - minVal;

  const scaleX = (idx: number) =>
    padding.left + (idx / (intradayPoints.length - 1)) * (svgWidth - padding.left - padding.right);

  const scaleY = (val: number) =>
    svgHeight - padding.bottom - ((val - minVal) / range) * (svgHeight - padding.top - padding.bottom);

  const pathD = intradayPoints
    .map((_, idx) => `${idx === 0 ? 'M' : 'L'} ${scaleX(idx)} ${scaleY(values[idx])}`)
    .join(' ');

  return (
    <div className="space-y-6">
      {/* Real-time Greek Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {/* Net Delta */}
        <div
          onClick={() => setSelectedGreek('delta')}
          className={`p-4 rounded-xl border cursor-pointer transition-all ${
            selectedGreek === 'delta'
              ? 'bg-neutral-800/80 border-sky-500 shadow-md'
              : 'bg-neutral-900 border-neutral-800 hover:border-neutral-700'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-neutral-400 mb-1 font-mono">
            <span>Portfolio Delta (Δ)</span>
            <Activity className="w-3.5 h-3.5 text-sky-400" />
          </div>
          <div className="text-xl font-bold font-mono text-white tabular-nums">
            {latest.portfolioDelta >= 0 ? '+' : ''}{latest.portfolioDelta}
          </div>
          <p className="text-[11px] text-neutral-500 mt-1">Directional risk exposure</p>
        </div>

        {/* Net Gamma */}
        <div
          onClick={() => setSelectedGreek('gamma')}
          className={`p-4 rounded-xl border cursor-pointer transition-all ${
            selectedGreek === 'gamma'
              ? 'bg-neutral-800/80 border-amber-500 shadow-md'
              : 'bg-neutral-900 border-neutral-800 hover:border-neutral-700'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-neutral-400 mb-1 font-mono">
            <span>Portfolio Gamma (Γ)</span>
            <Zap className="w-3.5 h-3.5 text-amber-400" />
          </div>
          <div className="text-xl font-bold font-mono text-white tabular-nums">
            {latest.portfolioGamma}
          </div>
          <p className="text-[11px] text-neutral-500 mt-1">Delta acceleration rate</p>
        </div>

        {/* Net Theta */}
        <div
          onClick={() => setSelectedGreek('theta')}
          className={`p-4 rounded-xl border cursor-pointer transition-all ${
            selectedGreek === 'theta'
              ? 'bg-neutral-800/80 border-emerald-500 shadow-md'
              : 'bg-neutral-900 border-neutral-800 hover:border-neutral-700'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-neutral-400 mb-1 font-mono">
            <span>Portfolio Theta (Θ)</span>
            <Clock className="w-3.5 h-3.5 text-emerald-400" />
          </div>
          <div className="text-xl font-bold font-mono text-emerald-400 tabular-nums">
            +₹{latest.portfolioTheta.toLocaleString('en-IN')}/day
          </div>
          <p className="text-[11px] text-neutral-500 mt-1">Daily time decay capture</p>
        </div>

        {/* Net Vega */}
        <div
          onClick={() => setSelectedGreek('vega')}
          className={`p-4 rounded-xl border cursor-pointer transition-all ${
            selectedGreek === 'vega'
              ? 'bg-neutral-800/80 border-purple-500 shadow-md'
              : 'bg-neutral-900 border-neutral-800 hover:border-neutral-700'
          }`}
        >
          <div className="flex items-center justify-between text-xs text-neutral-400 mb-1 font-mono">
            <span>Portfolio Vega (𝒱)</span>
            <Flame className="w-3.5 h-3.5 text-purple-400" />
          </div>
          <div className="text-xl font-bold font-mono text-rose-400 tabular-nums">
            {latest.portfolioVega >= 0 ? '+' : ''}₹{latest.portfolioVega.toLocaleString('en-IN')}
          </div>
          <p className="text-[11px] text-neutral-500 mt-1">Per 1% IV expansion</p>
        </div>
      </div>

      {/* Intraday Greek Evolution Chart */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white capitalize">
              Session {selectedGreek} Evolution (09:15 to 15:30)
            </h3>
            <p className="text-xs text-neutral-400">
              Tracks how portfolio Greeks evolve as underlying spot oscillates and intraday time decays.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {(['theta', 'delta', 'gamma', 'vega'] as const).map((g) => (
              <button
                key={g}
                onClick={() => setSelectedGreek(g)}
                className={`px-2.5 py-1 text-xs font-mono font-medium rounded-md uppercase border transition-colors ${
                  selectedGreek === g
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                    : 'bg-neutral-800 text-neutral-400 border-neutral-700 hover:text-white'
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        </div>

        <div className="relative w-full h-[200px] bg-neutral-950/80 rounded-lg border border-neutral-800/80 p-2 overflow-hidden">
          <svg viewBox={`0 0 ${svgWidth} ${svgHeight}`} className="w-full h-full" preserveAspectRatio="none">
            {/* Horizontal Grid lines */}
            <line x1={padding.left} y1={padding.top} x2={svgWidth - padding.right} y2={padding.top} stroke="#262626" strokeDasharray="3 3" />
            <line x1={padding.left} y1={svgHeight / 2} x2={svgWidth - padding.right} y2={svgHeight / 2} stroke="#262626" strokeDasharray="3 3" />
            <line x1={padding.left} y1={svgHeight - padding.bottom} x2={svgWidth - padding.right} y2={svgHeight - padding.bottom} stroke="#262626" />

            {/* Path */}
            <path
              d={pathD}
              fill="none"
              stroke="#10b981"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Data points */}
            {intradayPoints.map((_, idx) => (
              <circle
                key={idx}
                cx={scaleX(idx)}
                cy={scaleY(values[idx])}
                r="3.5"
                className="fill-emerald-400 stroke-neutral-900 stroke-2"
              />
            ))}
          </svg>

          {/* Time axis labels */}
          <div className="flex justify-between px-10 text-[10px] font-mono text-neutral-500 mt-1">
            {intradayPoints.filter((_, idx) => idx % 2 === 0).map((pt) => (
              <span key={pt.time}>{pt.time}</span>
            ))}
          </div>
        </div>
      </div>

      {/* Theta Decay Non-Linear Acceleration (Days to Expiry) */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Days-to-Expiry (DTE) Theta Decay Curve
            </h3>
            <p className="text-xs text-neutral-400">
              Demonstrates why option sellers gain edge in the final 48–72 hours prior to weekly expiry.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-neutral-400 font-mono">Simulated IV:</span>
            <input
              type="range"
              min={10}
              max={30}
              value={ivLevel}
              onChange={(e) => setIvLevel(Number(e.target.value))}
              className="w-24 accent-emerald-500"
            />
            <span className="text-xs font-mono font-bold text-emerald-400">{ivLevel}%</span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-3">
          {thetaDecayCurve.filter((p) => Number.isInteger(p.dte)).slice(0, 8).map((point) => (
            <div
              key={point.dte}
              className="p-3 bg-neutral-950/60 border border-neutral-800 rounded-lg text-center"
            >
              <div className="text-xs font-mono text-neutral-400 mb-1">
                {point.dte === 0 ? 'Expiry Day' : `${point.dte} DTE`}
              </div>
              <div className="text-sm font-bold font-mono text-white tabular-nums">
                ₹{point.price}
              </div>
              <div className="text-[11px] font-mono text-emerald-400 mt-0.5">
                Θ: -₹{Math.abs(point.theta)}/day
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
