import React from 'react';
import { useTrading } from '../context/TradingContext';
import { Check, Sparkles, X, Crown, Lock } from 'lucide-react';
import { Rupee } from './Currency';

export const SubscriptionModal: React.FC = () => {
  const {
    isUpgradeModalOpen,
    setIsUpgradeModalOpen,
    currentUser,
  } = useTrading();

  if (!isUpgradeModalOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="subscription-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto"
    >
      <div className="bg-[#0D1322] border border-slate-700/80 max-w-5xl w-full rounded-2xl shadow-2xl overflow-hidden relative my-8">
        <button
          type="button"
          onClick={() => setIsUpgradeModalOpen(false)}
          aria-label="Close Subscription Modal"
          className="absolute top-4 right-4 text-slate-400 hover:text-white p-1.5 rounded-lg bg-slate-800/80 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Modal Header */}
        <div className="p-6 sm:p-8 bg-gradient-to-b from-indigo-950/50 to-transparent border-b border-slate-800 text-center">
          <div className="text-xs font-semibold text-indigo-400 mb-1">
            3-Tier Quantitative Membership Architecture
          </div>
          <h2 id="subscription-modal-title" className="text-2xl font-bold text-white tracking-tight">
            Choose Your Algorithmic Trading Package
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1 max-w-2xl mx-auto">
            Start with risk-free paper bots, scale with 5-year AI backtesting on Pro, or unlock the full Institutional Quant Lab and Tick-by-Tick Simulation Engine on Quant Elite.
          </p>
          <p className="mt-3 text-xs text-indigo-200/80">
            Plan access is assigned by the platform administrator. Self-service payment checkout is not enabled.
          </p>
        </div>

        {/* 3-Box Pricing Strategy Grid */}
        <div className="p-6 sm:p-8 grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
          {/* BOX 1: Starter (Free) */}
          <div className="bg-[#090D16] border border-slate-800 rounded-xl p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                  01. Starter Sandbox
                </span>
                <span className="text-xs font-mono text-slate-500">For Beginners</span>
              </div>
              <div className="text-2xl font-bold text-white mt-2 font-mono tabular-nums">
                <Rupee amount={0} iconClassName="w-5 h-5 inline -mt-1 mr-0.5 text-slate-400" />
                <span className="text-xs text-slate-400 font-sans font-normal"> / forever</span>
              </div>
              <p className="text-xs text-slate-400 mt-2 pb-4 border-b border-slate-800">
                Essential paper trading sandbox to learn Indian market mechanics with zero capital risk.
              </p>

              <ul className="space-y-2.5 text-xs text-slate-300 mt-4">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>INR 10,00,000 Virtual Paper Capital</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Up to <strong>2 Active Paper Bots</strong> (Pre-deployed catalog)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Basic Daily Backtest (<strong>Up to 6 Months</strong> window)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>1 Starter AI Trade Signal (&lt;82% confidence)</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>No Custom AI Prompt Strategy Synthesis</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>No 5Y Daily / 1Y Hourly Backtest or CSV Export</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>No Tick-by-Tick Simulator or Quant Lab</span>
                </li>
              </ul>
            </div>

            <div className="pt-5 mt-6 border-t border-slate-800">
              {currentUser.tier === 'free' ? (
                <div className="w-full py-2.5 px-4 rounded-lg bg-slate-800/80 text-slate-300 font-semibold text-xs text-center">
                  Current Active Plan
                </div>
              ) : (
                <button
                  type="button"
                  disabled
                  className="w-full py-2.5 px-4 rounded-lg bg-slate-900 border border-slate-700 text-slate-500 font-semibold text-xs cursor-not-allowed"
                >
                  Tier changes are managed by Admin
                </button>
              )}
            </div>
          </div>

          {/* BOX 2: Pro Trader (Middle Anchor) */}
          <div className="bg-[#0B1120] border-2 border-indigo-500/70 rounded-xl p-5 flex flex-col justify-between relative shadow-lg">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-indigo-400 uppercase tracking-wider flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                <span>02. Pro Trader</span>
              </span>
              <span className="text-[11px] font-semibold text-indigo-300">Most Popular</span>
            </div>

            <div>
              <div className="text-2xl font-bold text-white mt-2 font-mono tabular-nums">
                <Rupee amount={1499} iconClassName="w-5 h-5 inline -mt-1 mr-0.5 text-indigo-400" />
                <span className="text-xs text-slate-400 font-sans font-normal"> / month</span>
              </div>
              <p className="text-xs text-slate-300 mt-2 pb-4 border-b border-slate-800">
                Built for active systematic traders who need custom AI strategy synthesis and multi-year backtesting.
              </p>

              <ul className="space-y-2.5 text-xs text-slate-200 mt-4">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Up to <strong>10 Active Paper Bots</strong> (Equity & F&O)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>AI Prompt-to-Strategy Studio</strong> (Custom rules)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>5-Year Daily Backtest</strong> (1,236 sessions) & CSV Export</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>1-Year Hourly Backtest</strong> (~1,500 intraday bars)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>All High-Conviction AI Signals</strong> (&ge;85% confidence)</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>Tick-by-Tick Intra-Bar Replay (Quant Elite only)</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>5-Module Quant Analytics Lab (Quant Elite only)</span>
                </li>
              </ul>
            </div>

            <div className="pt-5 mt-6 border-t border-slate-800">
              {currentUser.tier === 'pro' ? (
                <div className="w-full py-2.5 px-4 rounded-lg bg-indigo-950/80 border border-indigo-500/40 text-indigo-300 font-bold text-xs text-center">
                  Current Active Plan (Pro)
                </div>
              ) : (
                <div className="w-full py-2.5 px-4 rounded-lg bg-slate-900 border border-slate-700 text-slate-300 font-semibold text-xs flex items-center justify-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-indigo-300" />
                  <span>Pro access is activated by an administrator</span>
                </div>
              )}
            </div>
          </div>

          {/* BOX 3: Quant Elite (Highest Institutional Package) */}
          <div className="bg-gradient-to-b from-amber-950/25 to-[#090D16] border-2 border-amber-500/70 rounded-xl p-5 flex flex-col justify-between relative shadow-xl">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                <Crown className="w-3.5 h-3.5" />
                <span>03. Quant Elite</span>
              </span>
              <span className="text-[11px] font-semibold text-amber-300">Full Institutional Suite</span>
            </div>

            <div>
              <div className="text-2xl font-bold text-white mt-2 font-mono tabular-nums">
                <Rupee amount={3499} iconClassName="w-5 h-5 inline -mt-1 mr-0.5 text-amber-400" />
                <span className="text-xs text-slate-400 font-sans font-normal"> / month</span>
              </div>
              <p className="text-xs text-slate-300 mt-2 pb-4 border-b border-slate-800">
                Complete institutional desk with Tick-by-Tick Simulation Engine and the 5-Module Quant Analytics Lab.
              </p>

              <ul className="space-y-2.5 text-xs text-slate-100 mt-4">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Everything in Pro Trader</strong> + <strong>Unlimited Paper Bots</strong></span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Tick-by-Tick Simulation Engine</strong> (Intra-candle Open &rarr; High/Low &rarr; Close replay at 1x–50x)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Full Quant Analytics Lab</strong> (Multi-Leg Options Payoff &amp; Greeks: &Delta;, &Gamma;, &Theta;, Vega)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Monte Carlo 2,500-Path VaR</strong> &amp; Expected Shortfall</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>MAE / MFE Execution Scatter</strong> &amp; Regime Classifier</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Manual live order basket</strong> (Dhan only; requires explicit setup, approval, and per-order confirmation. Automated live strategy execution is not available.)</span>
                </li>
              </ul>
            </div>

            <div className="pt-5 mt-6 border-t border-slate-800">
              {currentUser.tier === 'elite' ? (
                <div className="w-full py-2.5 px-4 rounded-lg bg-amber-950/80 border border-amber-500/40 text-amber-300 font-bold text-xs text-center">
                  Current Active Plan (Quant Elite)
                </div>
              ) : (
                <div className="w-full py-2.5 px-4 rounded-lg bg-slate-900 border border-slate-700 text-slate-300 font-semibold text-xs flex items-center justify-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-amber-300" />
                  <span>Elite access is activated by an administrator</span>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="px-6 py-3.5 bg-[#090D16] border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <span>Administrators can grant or change any plan from Trader Accounts.</span>
          <span>Active Account: <strong className="text-white">{currentUser.name}</strong> ({currentUser.tier.toUpperCase()})</span>
        </div>
      </div>
    </div>
  );
};
