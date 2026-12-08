import React, { useState } from 'react';
import { useTrading } from '../context/TradingContext';
import { Strategy } from '../types/trading';
import {
  Sparkles,
  Clock,
  Database,
  ArrowRight,
  Play,
  Lock,
  Check,
  CheckCircle,
  Percent,
  Server,
  LogIn,
  Crown,
  Zap,
} from 'lucide-react';
import { Rupee } from './Currency';

interface LandingPageViewProps {
  onLaunchTerminal: () => void;
  onNavigateToBacktest: (strategy?: Strategy) => void;
}

export const LandingPageView: React.FC<LandingPageViewProps> = ({
  onLaunchTerminal,
  onNavigateToBacktest,
}) => {
  const {
    instruments,
    setIsAuthModalOpen,
    isAuthenticated,
    addStrategy,
  } = useTrading();

  // Interactive AI Strategy Teaser on Public Landing Page
  const [sandboxSegment, setSandboxSegment] = useState<'FNO' | 'EQUITY'>('FNO');
  const [sandboxPrompt, setSandboxPrompt] = useState(
    'Buy NIFTY ATM Call on 5m chart when 9 EMA crosses above 21 EMA and RSI > 58 with 15% SL and 30% target'
  );
  const [isGenerating, setIsGenerating] = useState(false);
  const [synthesizedStrategy, setSynthesizedStrategy] = useState<Strategy>({
    id: 'strat-landing-preview',
    name: 'NIFTY 9/21 EMA Confluence Call Scalper',
    description:
      'Quantitative intraday F&O strategy entering NIFTY ATM CE when 9 EMA crosses above 21 EMA with RSI > 58 momentum confirmation.',
    segment: 'FNO',
    symbol: 'NIFTY',
    timeframe: '5m',
    productType: 'MIS',
    indicators: [
      { type: 'EMA', period: 9 },
      { type: 'EMA', period: 21 },
      { type: 'RSI', period: 14 },
      { type: 'VWAP', period: 1 },
    ],
    entryRules: [
      { id: 'r1', indicatorA: 'EMA_9', operator: 'CROSSES_ABOVE', indicatorB: 'EMA_21' },
      { id: 'r2', indicatorA: 'RSI_14', operator: 'GREATER_THAN', indicatorB: 'VALUE', thresholdValue: 58 },
    ],
    exitRules: [
      { id: 'e1', indicatorA: 'EMA_9', operator: 'CROSSES_BELOW', indicatorB: 'EMA_21' },
    ],
    stopLossPercent: 15,
    targetPercent: 30,
    trailingStopLossPercent: 10,
    autoSquareOffTime: '15:15',
    fnoConfig: {
      contractType: 'CE',
      strikeOffset: 'ATM',
      expiry: 'Current Weekly',
      lotSize: 25,
      numLots: 2,
    },
    createdAt: new Date().toISOString(),
  });

  const promptPresets = [
    {
      label: 'NIFTY 9/21 EMA Call Scalper',
      segment: 'FNO' as const,
      prompt: 'Buy NIFTY ATM Call on 5m chart when 9 EMA crosses above 21 EMA and RSI > 58 with 15% SL and 30% target',
    },
    {
      label: 'BANKNIFTY Supertrend Put Breakdown',
      segment: 'FNO' as const,
      prompt: 'Buy BANKNIFTY ITM Put on 15m candle when price breaks below Supertrend (7, 3) and RSI < 45',
    },
    {
      label: 'Tata Motors 200 EMA Swing',
      segment: 'EQUITY' as const,
      prompt: 'Swing buy TATAMOTORS in Cash CNC when daily price holds above 200 EMA and RSI bounces from 42',
    },
  ];

  const handleSynthesizeLive = async (overridePrompt?: string, overrideSegment?: 'FNO' | 'EQUITY') => {
    const activePrompt = overridePrompt ?? sandboxPrompt;
    const activeSeg = overrideSegment ?? sandboxSegment;
    if (!activePrompt.trim()) return;

    setIsGenerating(true);
    setSandboxPrompt(activePrompt);
    setSandboxSegment(activeSeg);

    try {
      const lower = activePrompt.toLowerCase();
      const detectedSymbol = lower.includes('bank')
        ? 'BANKNIFTY'
        : lower.includes('tata')
        ? 'TATAMOTORS'
        : lower.includes('reliance')
        ? 'RELIANCE'
        : activeSeg === 'FNO'
        ? 'NIFTY'
        : 'RELIANCE';

      const res = await fetch('/api/ai/strategy-from-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: activePrompt,
          segment: activeSeg,
          defaultSymbol: detectedSymbol,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.strategy) {
          setSynthesizedStrategy({
            ...data.strategy,
            id: `strat-ai-${Date.now()}`,
            createdAt: new Date().toISOString(),
          });
        }
      }
    } catch (err) {
      console.warn('Landing page AI synthesizer fallback:', err);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleGatedAction = (action: () => void) => {
    if (!isAuthenticated) {
      setIsAuthModalOpen(true);
    } else {
      action();
    }
  };

  return (
    <div className="space-y-16 py-4 pb-16">
      {/* 1. Hero Section */}
      <section className="rounded-2xl bg-[#0C1222] border border-slate-800 p-8 sm:p-12 lg:p-14">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-7 flex flex-col justify-between space-y-6">
            <div className="space-y-5">
              <div className="text-xs font-semibold text-indigo-400 tracking-wide">
                AI-Powered Indian Equities &amp; F&amp;O Algorithmic Trading Portal · NSE &amp; BSE Sandbox
              </div>

              <h1
                className="text-3xl sm:text-5xl font-extrabold text-white tracking-tight leading-[1.12]"
                style={{ textWrap: 'balance' }}
              >
                Master Systematic Indian Trading Before Risking Real Capital
              </h1>

              <p className="text-sm sm:text-base text-slate-300 max-w-2xl leading-relaxed">
                Convert plain-English trading theses into institutional algorithmic rules for NSE Cash Equities and Index F&amp;O. Sign in free to claim INR 10,00,000 virtual capital, deploy live paper bots, and scale to 5-year daily backtests and tick-by-tick replay.
              </p>
            </div>

            <div className="space-y-5 pt-2">
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => handleGatedAction(onLaunchTerminal)}
                  className="px-6 py-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs sm:text-sm shadow-sm transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Sign In Free · Claim INR 10,00,000 Virtual Capital</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                <a
                  href="#funnel-pricing-boxes"
                  className="px-5 py-3.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-semibold text-xs sm:text-sm transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <span>Compare 3-Tier Plans</span>
                </a>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400 pt-1">
                <span className="inline-flex items-center gap-1">
                  <Rupee amount="10,00,000" iconClassName="w-3 h-3 inline -mt-0.5 text-slate-300" />
                  <span>Virtual INR Capital on Sign In</span>
                </span>
                <span aria-hidden="true">·</span>
                <span>Daily Backtest up to 5 Years</span>
                <span aria-hidden="true">·</span>
                <span>Hourly Backtest up to 1 Year</span>
                <span aria-hidden="true">·</span>
                <span>Tick-by-Tick Simulation</span>
              </div>
            </div>
          </div>

          {/* Right Column: Live NSE Market Benchmark Card */}
          <div className="lg:col-span-5 bg-[#090D16] border border-slate-800 rounded-xl p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-800">
                <div>
                  <h2 className="text-xs font-bold text-white uppercase tracking-wider">
                    NSE Live Market Benchmark (Public Feed)
                  </h2>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Sign in to deploy automated paper bots on these instruments
                  </p>
                </div>
                <span className="text-[11px] font-mono text-emerald-400">
                  IST 09:15 - 15:30
                </span>
              </div>

              <div className="divide-y divide-slate-800/70 font-mono tabular-nums text-xs">
                {instruments.slice(0, 6).map((inst) => {
                  const isPos = inst.change >= 0;
                  return (
                    <div key={inst.symbol} className="py-2.5 flex items-center justify-between">
                      <div>
                        <div className="font-sans font-bold text-white flex items-center gap-2">
                          <span>{inst.symbol}</span>
                          <span className="text-[10px] font-normal text-slate-400">
                            · {inst.segment === 'FNO' ? `Lot ${inst.lotSize}` : 'Cash Equity'}
                          </span>
                        </div>
                        <div className="text-[11px] font-sans text-slate-500">{inst.name}</div>
                      </div>
                      <div className="text-right">
                        <div className="font-bold text-slate-100">
                          {inst.lastPrice > 0 ? <Rupee amount={inst.lastPrice} /> : 'N/A'}
                        </div>
                        <div className={`text-[11px] ${isPos ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {inst.lastPrice > 0 ? `${isPos ? '+' : ''}${inst.change.toFixed(2)} (${isPos ? '+' : ''}${inst.changePercent.toFixed(2)}%)` : 'Market feed unavailable'}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="pt-3 mt-3 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
              <span>Kotak Neo API v2 Ready</span>
              <button
                type="button"
                onClick={() => setIsAuthModalOpen(true)}
                className="text-indigo-400 hover:text-indigo-300 font-semibold"
              >
                Sign In to Trade &rarr;
              </button>
            </div>
          </div>
        </div>

        {/* Full-Width 4-Column Quantitative Proof Bar */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-8 pt-8 border-t border-slate-800/90 font-mono tabular-nums">
          <div>
            <div className="text-2xl font-bold text-white">5 Years (1,236 Bars)</div>
            <div className="text-xs font-sans text-slate-400 mt-0.5">
              Maximum Daily Historical Backtest Window (Pro &amp; Elite)
            </div>
          </div>
          <div>
            <div className="text-2xl font-bold text-white">1 Year (~1,500 Bars)</div>
            <div className="text-xs font-sans text-slate-400 mt-0.5">
              Maximum Hourly Intraday Backtest Window (Pro &amp; Elite)
            </div>
          </div>
          <div>
            <div className="text-2xl font-bold text-amber-400">Tick-by-Tick</div>
            <div className="text-xs font-sans text-slate-400 mt-0.5">
              Intra-Bar Price Simulation (Exclusive to Quant Elite)
            </div>
          </div>
          <div>
            <div className="text-2xl font-bold text-indigo-400">1-File Append</div>
            <div className="text-xs font-sans text-slate-400 mt-0.5">
              On-Demand Incremental Storage (Zero Redundant Downloads)
            </div>
          </div>
        </div>
      </section>

      {/* 2. Interactive AI Strategy Teaser (Lead Magnet with Locked Execution Gate) */}
      <section id="funnel-ai-sandbox" className="rounded-2xl bg-[#0C111E] border border-slate-800 p-6 sm:p-10">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
          <div>
            <div className="text-xs font-semibold text-indigo-400 mb-1">
              Free Visitor Teaser · AI Strategy Synthesizer
            </div>
            <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
              Preview How Our AI Converts Plain English into Quant Logic
            </h2>
            <p className="text-xs sm:text-sm text-slate-400 mt-1">
              Test a prompt below to preview indicator parsing. Sign in to unlock full entry/exit parameters, 5-year historical backtesting, and paper bot deployment.
            </p>
          </div>

          <div className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800 text-xs self-start">
            <button
              type="button"
              onClick={() => setSandboxSegment('FNO')}
              className={`px-3 py-1.5 rounded-md font-semibold transition-colors ${
                sandboxSegment === 'FNO' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              F&amp;O Derivatives
            </button>
            <button
              type="button"
              onClick={() => setSandboxSegment('EQUITY')}
              className={`px-3 py-1.5 rounded-md font-semibold transition-colors ${
                sandboxSegment === 'EQUITY' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Equity Cash
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <label htmlFor="landing-ai-prompt" className="sr-only">
              Strategy Prompt
            </label>
            <input
              id="landing-ai-prompt"
              type="text"
              value={sandboxPrompt}
              onChange={(e) => setSandboxPrompt(e.target.value)}
              placeholder="e.g. Buy NIFTY ATM Call on 5m chart when 9 EMA crosses above 21 EMA and RSI > 58"
              className="flex-1 bg-[#070A12] border border-slate-700/80 rounded-xl px-4 py-3 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={() => handleSynthesizeLive()}
              disabled={isGenerating}
              className="px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-4 h-4 text-amber-300" />
              <span>{isGenerating ? 'Synthesizing...' : 'Preview AI Synthesis'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-400">Sample prompts:</span>
            {promptPresets.map((preset, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => handleSynthesizeLive(preset.prompt, preset.segment)}
                className="text-xs px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {/* Synthesized Preview with Conversion Gate */}
        <div className="mt-6 rounded-xl bg-[#080C16] border border-slate-800 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800">
            <div>
              <div className="text-xs text-slate-400">
                {synthesizedStrategy.segment} · {synthesizedStrategy.symbol} · Timeframe: {synthesizedStrategy.timeframe}
              </div>
              <h3 className="text-base sm:text-lg font-bold text-white mt-0.5">
                {synthesizedStrategy.name}
              </h3>
            </div>
            <button
              type="button"
              onClick={() =>
                handleGatedAction(() => {
                  addStrategy(synthesizedStrategy);
                  onNavigateToBacktest(synthesizedStrategy);
                })
              }
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors flex items-center gap-1.5"
            >
              <Lock className="w-3.5 h-3.5 text-amber-300" />
              <span>Sign In to Unlock Full Backtest &amp; Deploy Bot</span>
            </button>
          </div>

          <p className="text-xs text-slate-300 mt-3 leading-relaxed">
            {synthesizedStrategy.description}
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4 pt-4 border-t border-slate-800/70 text-xs">
            <div>
              <span className="text-slate-400 font-semibold block mb-1.5">
                Detected Indicator Stack (Unlocked Preview)
              </span>
              <div className="text-slate-200 font-mono">
                {synthesizedStrategy.indicators
                  .map((ind) => `${ind.type}(${ind.period}${ind.multiplier ? `, ${ind.multiplier}` : ''})`)
                  .join(' · ')}
              </div>
            </div>
            <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-3 flex items-center justify-between">
              <div>
                <span className="text-slate-400 font-semibold block">
                  5-Year Historical Equity Curve &amp; Sharpe
                </span>
                <span className="text-[11px] text-slate-500">
                  Requires Free Login / Pro Subscription
                </span>
              </div>
              <Lock className="w-4 h-4 text-amber-400 shrink-0" />
            </div>
            <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-3 flex items-center justify-between">
              <div>
                <span className="text-slate-400 font-semibold block">
                  One-Click Live Paper Bot Execution
                </span>
                <span className="text-[11px] text-slate-500">
                  Sign in to activate INR 10,00,000 margin
                </span>
              </div>
              <Lock className="w-4 h-4 text-indigo-400 shrink-0" />
            </div>
          </div>
        </div>
      </section>

      {/* 3. What Users Get at Each Funnel Stage */}
      <section id="funnel-value-matrix" className="space-y-6">
        <div className="max-w-2xl">
          <div className="text-xs font-semibold text-indigo-400">
            Progressive Value Ladder
          </div>
          <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight mt-1">
            What You Can Explore Now vs. What You Unlock After Sign In
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Every tier is structured so you can prove your edge risk-free before scaling to institutional quant tools.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="bg-[#0C101B] border border-slate-800 rounded-xl p-6 space-y-3">
            <div className="text-xs font-bold text-slate-400 uppercase tracking-wider">
              Stage 01 · Without Login (Visitor)
            </div>
            <h3 className="text-base font-bold text-white">
              Live Market Pulse &amp; AI Teaser
            </h3>
            <ul className="space-y-2 text-xs text-slate-300 pt-1">
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <span>View live NSE/BSE spot quotes &amp; F&amp;O lot sizes</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <span>Test 1-prompt AI Strategy indicator detection</span>
              </li>
              <li className="flex items-start gap-2 text-slate-500">
                <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                <span>Trading Terminal, Backtester &amp; Bots locked until Sign In</span>
              </li>
            </ul>
          </div>

          <div className="bg-[#0C101B] border border-indigo-500/40 rounded-xl p-6 space-y-3">
            <div className="text-xs font-bold text-indigo-400 uppercase tracking-wider">
              Stage 02 · Free Login (Starter Tier)
            </div>
            <h3 className="text-base font-bold text-white">
              INR 10L Sandbox &amp; 2 Paper Bots
            </h3>
            <ul className="space-y-2 text-xs text-slate-300 pt-1">
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>Instant INR 10,00,000 virtual capital &amp; 2 active paper bots</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>6-Month Daily historical backtesting on pre-built strategies</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>1 Starter AI Signal preview &amp; live candlestick charts</span>
              </li>
            </ul>
          </div>

          <div className="bg-[#0C101B] border border-amber-500/40 rounded-xl p-6 space-y-3">
            <div className="text-xs font-bold text-amber-400 uppercase tracking-wider">
              Stage 03 · Pro &amp; Quant Elite Upgrades
            </div>
            <h3 className="text-base font-bold text-white">
              5Y Backtest, Tick Sim &amp; Quant Lab
            </h3>
            <ul className="space-y-2 text-xs text-slate-300 pt-1">
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span><strong>Pro (INR 1,499/mo):</strong> 10 bots, 5Y Daily &amp; 1Y Hourly backtest, Custom AI Strategy Studio, All AI Signals</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span><strong>Quant Elite (INR 3,499/mo):</strong> Unlimited bots, <strong>Tick-by-Tick Simulation Engine</strong> &amp; <strong>5-Module Quant Analytics Lab</strong></span>
              </li>
            </ul>
          </div>
        </div>
      </section>

      {/* 4. 3-Box Selling Strategy Pricing Section */}
      <section id="funnel-pricing-boxes" className="space-y-8">
        <div className="text-center max-w-2xl mx-auto">
          <div className="text-xs font-semibold text-indigo-400">
            Transparent 3-Tier Membership
          </div>
          <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight mt-1">
            Select the Plan That Matches Your Trading Ambition
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-2">
            Start free with INR 10,00,000 paper margin, upgrade to Pro for 5-year AI backtesting, or choose Quant Elite for Tick-by-Tick Simulation and the Institutional Quant Lab.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
          {/* Box 1: Starter Free */}
          <div className="bg-[#090D16] border border-slate-800 rounded-2xl p-6 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                  01. Starter (Free)
                </span>
                <span className="text-xs font-mono text-slate-500">Risk-Free Onboarding</span>
              </div>
              <div className="text-3xl font-extrabold text-white mt-3 font-mono tabular-nums">
                <Rupee amount={0} iconClassName="w-6 h-6 inline -mt-1 mr-0.5 text-slate-400" />
                <span className="text-xs text-slate-400 font-sans font-normal"> / forever</span>
              </div>
              <p className="text-xs text-slate-400 mt-2 pb-4 border-b border-slate-800">
                Ideal for beginners testing pre-deployed Indian Equity and F&amp;O paper strategies.
              </p>

              <ul className="space-y-2.5 text-xs text-slate-300 mt-4">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>INR 10,00,000 Virtual Paper Balance</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>2 Active Paper Bots</strong> (Pre-deployed strategies)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Daily Backtest up to <strong>6 Months</strong></span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>1 Starter AI Signal (&lt;82% confidence)</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>Locked: Custom AI Prompt Strategy Studio</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>Locked: 5Y Daily &amp; 1Y Hourly Backtests</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>Locked: Tick-by-Tick Simulator &amp; Quant Lab</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={() => setIsAuthModalOpen(true)}
              className="w-full mt-6 py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold text-xs transition-colors"
            >
              Sign In Free
            </button>
          </div>

          {/* Box 2: Pro Trader */}
          <div className="bg-[#0B1120] border-2 border-indigo-500/70 rounded-2xl p-6 flex flex-col justify-between shadow-lg">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-indigo-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>02. Pro Trader</span>
                </span>
                <span className="text-xs font-semibold text-indigo-300">Most Popular</span>
              </div>
              <div className="text-3xl font-extrabold text-white mt-3 font-mono tabular-nums">
                <Rupee amount={1499} iconClassName="w-6 h-6 inline -mt-1 mr-0.5 text-indigo-400" />
                <span className="text-xs text-slate-400 font-sans font-normal"> / month</span>
              </div>
              <p className="text-xs text-slate-300 mt-2 pb-4 border-b border-slate-800">
                Full AI Strategy Studio, 5-year daily &amp; 1-year hourly backtesting, and high-conviction signals.
              </p>

              <ul className="space-y-2.5 text-xs text-slate-200 mt-4">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>Up to <strong>10 Active Paper Bots</strong> across Equity &amp; F&amp;O</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>Custom AI Prompt-to-Strategy Studio</strong></span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>5-Year Daily Backtest</strong> (1,236 sessions) &amp; CSV Export</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>1-Year Hourly Backtest</strong> (~1,500 intraday bars)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span><strong>All High-Conviction AI Signals</strong> (&ge;85% score)</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>Locked: Tick-by-Tick Intra-Bar Simulation</span>
                </li>
                <li className="flex items-start gap-2 text-slate-500">
                  <Lock className="w-3.5 h-3.5 text-slate-600 shrink-0 mt-0.5" />
                  <span>Locked: 5-Module Quant Analytics Lab</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={() => setIsAuthModalOpen(true)}
              className="w-full mt-6 py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs transition-colors flex items-center justify-center gap-1.5"
            >
              <Zap className="w-3.5 h-3.5 text-amber-300" />
              <span>Start Pro Trader Plan</span>
            </button>
          </div>

          {/* Box 3: Quant Elite (Highest Package with Quant Lab + Tick-by-Tick Simulation) */}
          <div className="bg-gradient-to-b from-amber-950/25 to-[#090D16] border-2 border-amber-500/70 rounded-2xl p-6 flex flex-col justify-between shadow-xl">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                  <Crown className="w-3.5 h-3.5" />
                  <span>03. Quant Elite</span>
                </span>
                <span className="text-xs font-semibold text-amber-300">Institutional Flagship</span>
              </div>
              <div className="text-3xl font-extrabold text-white mt-3 font-mono tabular-nums">
                <Rupee amount={3499} iconClassName="w-6 h-6 inline -mt-1 mr-0.5 text-amber-400" />
                <span className="text-xs text-slate-400 font-sans font-normal"> / month</span>
              </div>
              <p className="text-xs text-slate-300 mt-2 pb-4 border-b border-slate-800">
                Unlocks the Tick-by-Tick Simulation Engine, 5-Module Quant Analytics Lab, and unlimited bots.
              </p>

              <ul className="space-y-2.5 text-xs text-slate-100 mt-4">
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Everything in Pro</strong> + <strong>Unlimited Paper Bots</strong></span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Tick-by-Tick Simulation Engine</strong> (Intra-candle Open &rarr; High/Low &rarr; Close replay)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Institutional Quant Analytics Lab</strong> (Multi-Leg Options Payoff &amp; Greeks)</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Monte Carlo 2,500-Path VaR</strong> &amp; Expected Shortfall</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>MAE / MFE Execution Scatter</strong> &amp; Market Regime Classifier</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span><strong>Priority Kotak Neo API Gateway</strong> &amp; Custom CSV Append</span>
                </li>
              </ul>
            </div>

            <button
              type="button"
              onClick={() => setIsAuthModalOpen(true)}
              className="w-full mt-6 py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs transition-colors flex items-center justify-center gap-1.5"
            >
              <Crown className="w-3.5 h-3.5" />
              <span>Unlock Quant Elite Suite</span>
            </button>
          </div>
        </div>
      </section>

      {/* 5. Core Platform Architecture */}
      <section id="funnel-capabilities" className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-[#0C101B] border border-slate-800 rounded-xl p-6 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">
              01. Single-File Incremental Storage
            </h3>
            <Database className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Zero bulk upfront downloads. Historical bars are fetched lazily on demand and appended chronologically into a single persistent <code className="text-slate-200">&lt;SYMBOL&gt;_&lt;interval&gt;.json</code> file.
          </p>
        </div>

        <div className="bg-[#0C101B] border border-slate-800 rounded-xl p-6 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">
              02. SEBI &amp; STT Tax Precision
            </h3>
            <Percent className="w-4 h-4 text-purple-400 shrink-0" />
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Every paper trade and backtest automatically deducts Indian STT, NSE exchange turnover charges, 18% GST, SEBI fees, and stamp duty for realistic net alpha.
          </p>
        </div>

        <div className="bg-[#0C101B] border border-slate-800 rounded-xl p-6 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">
              03. Role-Isolated Unified Login
            </h3>
            <Server className="w-4 h-4 text-cyan-400 shrink-0" />
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Single login gateway routes Traders to their package-scoped trading desk while isolating user governance and broadcast tools to Administrator credentials.
          </p>
        </div>
      </section>
    </div>
  );
};
