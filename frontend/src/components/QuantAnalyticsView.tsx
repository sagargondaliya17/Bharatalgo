import React, { useState, useMemo, useEffect } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  LineChart,
  Line,
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Cell,
  Legend,
} from 'recharts';
import {
  TrendingUp,
  Activity,
  ShieldAlert,
  Percent,
  Sliders,
  Compass,
  ArrowUpRight,
  ArrowDownRight,
  RefreshCw,
  Plus,
  Trash2,
  Info,
  CheckCircle2,
  AlertTriangle,
  Zap,
  Lock,
  Crown,
} from 'lucide-react';
import { Rupee, formatINR } from './Currency';
import { useTrading } from '../context/TradingContext';
import { getTierCapabilities } from '../core/calculations';
import {
  OptionLeg,
  calculateMultiLegPayoff,
  runMonteCarloSimulation,
  computeFrictionDecomposition,
  classifyMarketRegime,
  generateMaeMfeData,
} from '../core/quantAnalytics';

type AnalyticsModule =
  | 'payoff'
  | 'monte_carlo'
  | 'mae_mfe'
  | 'friction'
  | 'regime';

export const QuantAnalyticsView: React.FC = () => {
  const { instruments, currentUser, setIsUpgradeModalOpen } = useTrading();
  const caps = getTierCapabilities(currentUser.tier);
  const isEliteUnlocked = caps.allowQuantAnalyticsLab || currentUser.role === 'admin';
  const [activeModule, setActiveModule] = useState<AnalyticsModule>('payoff');

  // --- Module 1: Options Payoff State ---
  const [selectedUnderlying, setSelectedUnderlying] = useState<'NIFTY' | 'BANKNIFTY'>('NIFTY');
  const currentSpot = useMemo(() => {
    const inst = instruments?.find((item) => item.symbol === selectedUnderlying);
    return inst?.lastPrice || 0;
  }, [instruments, selectedUnderlying]);

  const [daysToExpiry, setDaysToExpiry] = useState<number>(4);
  const [targetDaysRemaining, setTargetDaysRemaining] = useState<number>(2);
  const [ivShift, setIvShift] = useState<number>(0); // in % e.g. -2% to +5%
  const [optionExpiries, setOptionExpiries] = useState<string[]>([]);
  const [optionExpiry, setOptionExpiry] = useState('');
  const [optionChain, setOptionChain] = useState<any | null>(null);
  const [optionChainError, setOptionChainError] = useState('');
  const [isLoadingOptionChain, setIsLoadingOptionChain] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setOptionExpiries([]);
    setOptionExpiry('');
    setOptionChain(null);
    setOptionChainError('');
    fetch(`/api/market/options-expiries?symbol=${selectedUnderlying}`)
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || 'Live option expiries are unavailable.');
        if (!cancelled) {
          const dates: string[] = Array.isArray(body.expiries) ? body.expiries : [];
          setOptionExpiries(dates);
          setOptionExpiry(dates[0] || '');
        }
      })
      .catch((error) => { if (!cancelled) setOptionChainError(error instanceof Error ? error.message : 'Live option data is unavailable.'); });
    return () => { cancelled = true; };
  }, [selectedUnderlying]);

  const loadOptionChain = async () => {
    if (!optionExpiry) return;
    setIsLoadingOptionChain(true);
    setOptionChainError('');
    try {
      const res = await fetch(`/api/market/options-chain?symbol=${selectedUnderlying}&expiry=${optionExpiry}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'Live option chain is unavailable.');
      setOptionChain(body);
    } catch (error) {
      setOptionChainError(error instanceof Error ? error.message : 'Live option chain is unavailable.');
    } finally {
      setIsLoadingOptionChain(false);
    }
  };

  const useLiveAtmStraddle = () => {
    const quotes = optionChain?.quotes || [];
    const findAtm = (type: 'CE' | 'PE') => quotes
      .filter((quote: any) => quote.optionType === type && quote.lastPrice > 0)
      .sort((a: any, b: any) => Math.abs(a.strike - optionChain.underlyingPrice) - Math.abs(b.strike - optionChain.underlyingPrice))[0];
    const call = findAtm('CE');
    const put = findAtm('PE');
    if (!call || !put) return;
    const lotSize = selectedUnderlying === 'NIFTY' ? 65 : 30;
    setLegs([
      { id: `live-ce-${Date.now()}`, type: 'CE', action: 'BUY', strike: call.strike, premium: call.lastPrice, lotSize, numLots: 1, iv: call.impliedVolatility },
      { id: `live-pe-${Date.now()}-pe`, type: 'PE', action: 'BUY', strike: put.strike, premium: put.lastPrice, lotSize, numLots: 1, iv: put.impliedVolatility },
    ]);
  };

  // Keep it empty so sample premiums/IV cannot be mistaken for market data.
  const [legs, setLegs] = useState<OptionLeg[]>([]);

  const payoffResult = useMemo(() => {
    return calculateMultiLegPayoff(
      legs,
      currentSpot,
      targetDaysRemaining,
      daysToExpiry,
      ivShift,
      selectedUnderlying === 'NIFTY' ? 0.05 : 0.07
    );
  }, [legs, currentSpot, targetDaysRemaining, daysToExpiry, ivShift, selectedUnderlying]);

  // --- Module 2: Monte Carlo State ---
  const [mcHorizonDays, setMcHorizonDays] = useState<number>(30);
  const [mcWinRate, setMcWinRate] = useState<number>(58);
  const [mcStressFactor, setMcStressFactor] = useState<number>(1.0);
  const [mcSimCount, setMcSimCount] = useState<number>(1000);

  const monteCarloResult = useMemo(() => {
    return runMonteCarloSimulation({
      initialCapital: 1000000, // 10 Lakh INR virtual base
      numSimulations: mcSimCount,
      tradingDays: mcHorizonDays,
      winRate: mcWinRate / 100,
      avgWinPercent: 2.5,
      avgLossPercent: 1.3,
      tradesPerDay: 2,
      stressFactor: mcStressFactor,
    });
  }, [mcHorizonDays, mcWinRate, mcStressFactor, mcSimCount]);

  // --- Module 3: Trade Quality & MAE/MFE ---
  const maeMfeTrades = useMemo(() => generateMaeMfeData(), []);

  // --- Module 4: Regulatory Drag & Friction ---
  const [customGrossPnl, setCustomGrossPnl] = useState<number>(34500);
  const [customTurnover, setCustomTurnover] = useState<number>(8500000);
  const [customOrders, setCustomOrders] = useState<number>(42);
  const [customLots, setCustomLots] = useState<number>(68);

  const frictionData = useMemo(() => {
    return computeFrictionDecomposition(
      customGrossPnl,
      customTurnover,
      customOrders,
      customLots
    );
  }, [customGrossPnl, customTurnover, customOrders, customLots]);

  // Friction breakdown for BarChart
  const frictionChartData = useMemo(() => {
    return [
      { name: 'STT', amount: frictionData.stt, color: '#f59e0b' },
      { name: 'Brokerage', amount: frictionData.brokerage, color: '#6366f1' },
      { name: 'GST (18%)', amount: frictionData.gst, color: '#8b5cf6' },
      { name: 'Exch & SEBI', amount: frictionData.exchangeCharges + frictionData.sebiTurnover, color: '#3b82f6' },
      { name: 'Stamp Duty', amount: frictionData.stampDuty, color: '#06b6d4' },
      { name: 'Slippage', amount: frictionData.slippageCost, color: '#ef4444' },
    ];
  }, [frictionData]);

  // --- Module 5: Market Regime Classifier ---
  const [regimeSymbol, setRegimeSymbol] = useState<'NIFTY' | 'BANKNIFTY'>('NIFTY');
  const regimeData = useMemo(() => classifyMarketRegime(regimeSymbol), [regimeSymbol]);

  if (!isEliteUnlocked) {
    return (
      <div className="space-y-6 pb-12">
        <div className="bg-[#0C1222] border border-amber-500/40 rounded-2xl p-6 sm:p-8 shadow-2xl">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 pb-6 border-b border-slate-800">
            <div className="space-y-2 max-w-2xl">
              <div className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2.5 py-1 rounded">
                <Crown className="w-3.5 h-3.5 text-amber-400" />
                <span>Quant Elite Exclusive · Box 3 Institutional Package</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
                Quantitative Analytics Lab is Locked on {caps.label}
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed">
                Your current active package is <strong className="text-white">{caps.label}</strong>. The 5-Module Institutional Quantitative Analytics Lab and Tick-by-Tick Simulation Engine are reserved exclusively for <strong className="text-amber-300">Quant Elite (INR 3,499/month)</strong> subscribers.
              </p>
            </div>

            <div className="flex flex-col items-start lg:items-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsUpgradeModalOpen(true)}
                className="px-6 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm transition-colors flex items-center gap-2 shadow-lg shadow-amber-600/20"
              >
                <Crown className="w-4 h-4" />
                <span>Upgrade to Quant Elite — INR 3,499/mo</span>
              </button>
              <span className="text-[11px] text-slate-400 font-mono">
                Instant activation · Includes Unlimited Bots &amp; Tick-by-Tick Simulation
              </span>
            </div>
          </div>

          {/* 5 Modules Preview Grid */}
          <div className="mt-6">
            <div className="text-xs font-mono uppercase tracking-wider text-slate-400 mb-4">
              What You Unlock Inside the 5-Module Quantitative Analytics Lab:
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <TrendingUp className="w-4 h-4 text-indigo-400" />
                    <span>1. Multi-Leg Options Payoff &amp; Greeks</span>
                  </span>
                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Model Iron Condors, Short Straddles, and Strangles on NIFTY &amp; BANKNIFTY with live Portfolio Delta, Gamma, Theta decay, Vega, and IV shift sliders.
                </p>
              </div>

              <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Activity className="w-4 h-4 text-violet-400" />
                    <span>2. Monte Carlo 2,500-Path VaR Engine</span>
                  </span>
                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Stress-test your strategy across 2,500 stochastic equity trajectories to compute 95%/99% Value at Risk (VaR), CVaR, and Probability of Ruin.
                </p>
              </div>

              <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Compass className="w-4 h-4 text-cyan-400" />
                    <span>3. MAE / MFE Execution Scatter</span>
                  </span>
                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Analyze Maximum Adverse Excursion vs. Maximum Favorable Excursion to calibrate optimal stop-loss placement without premature whipsaws.
                </p>
              </div>

              <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Percent className="w-4 h-4 text-amber-400" />
                    <span>4. SEBI &amp; STT Friction Waterfall</span>
                  </span>
                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Exact audit of Indian Securities Transaction Tax (STT), 18% GST, NSE exchange turnover charges, stamp duty, and bid-ask slippage drag.
                </p>
              </div>

              <div className="bg-[#090D16] border border-slate-800 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-emerald-400" />
                    <span>5. Market Regime &amp; VIX Classifier</span>
                  </span>
                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Real-time ADX trend strength vs. India VIX volatility regime detection recommending whether to deploy trend-following or mean-reversion bots.
                </p>
              </div>

              <div className="bg-amber-950/20 border border-amber-500/30 rounded-xl p-4 flex flex-col justify-between">
                <div>
                  <span className="text-xs font-bold text-amber-300 block">
                    Plus: Tick-by-Tick Simulation Engine
                  </span>
                  <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                    Quant Elite also unlocks live 4-phase intra-candle tick replay (Open → Low/High → High/Low → Close) in the Backtest &amp; Tick Sim workspace.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsUpgradeModalOpen(true)}
                  className="mt-3 w-full py-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 text-xs font-bold transition-colors"
                >
                  Compare All 3 Packages →
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Banner & Module Navigation Header */}
      <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-5 shadow-lg">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="p-1.5 rounded-lg bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
                <Sliders className="w-5 h-5" />
              </span>
              <h1 className="text-xl font-bold text-white tracking-tight">
                Quantitative Analytics Lab
              </h1>
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/10 text-amber-300 border border-amber-500/30">
                QUANT ELITE SUITE
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Institutional-grade risk modeling, multi-leg options payoff geometry, Monte Carlo simulations, execution friction, and regime classification for Indian markets.
            </p>
          </div>

          {/* Market Status Pulse */}
          <div className="flex items-center gap-3 bg-slate-900/80 border border-slate-800 px-3.5 py-2 rounded-lg shrink-0">
            <div>
              <span className="text-[10px] uppercase text-slate-400 font-semibold block">Live Spot Benchmark</span>
              <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
                <span>{selectedUnderlying}: {currentSpot > 0 ? <Rupee amount={currentSpot} /> : 'N/A'}</span>
                <span className="text-slate-600">|</span>
                <span className="text-indigo-300">India VIX: not connected</span>
              </div>
            </div>
          </div>
        </div>

        {/* 5-Tab Navigation Ribbon */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 mt-5 pt-4 border-t border-slate-800/80">
          <button
            onClick={() => setActiveModule('payoff')}
            className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-all ${
              activeModule === 'payoff'
                ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                : 'bg-slate-900/60 hover:bg-slate-800 text-slate-300 border border-slate-800'
            }`}
          >
            <TrendingUp className="w-4 h-4 shrink-0 text-indigo-300" />
            <span className="truncate">Options Payoff & Greeks</span>
          </button>

          <button
            onClick={() => setActiveModule('monte_carlo')}
            className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-all ${
              activeModule === 'monte_carlo'
                ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                : 'bg-slate-900/60 hover:bg-slate-800 text-slate-300 border border-slate-800'
            }`}
          >
            <Activity className="w-4 h-4 shrink-0 text-violet-300" />
            <span className="truncate">Monte Carlo & VaR</span>
          </button>

          <button
            onClick={() => setActiveModule('mae_mfe')}
            className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-all ${
              activeModule === 'mae_mfe'
                ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                : 'bg-slate-900/60 hover:bg-slate-800 text-slate-300 border border-slate-800'
            }`}
          >
            <Compass className="w-4 h-4 shrink-0 text-cyan-300" />
            <span className="truncate">MAE / MFE Execution</span>
          </button>

          <button
            onClick={() => setActiveModule('friction')}
            className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-all ${
              activeModule === 'friction'
                ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                : 'bg-slate-900/60 hover:bg-slate-800 text-slate-300 border border-slate-800'
            }`}
          >
            <Percent className="w-4 h-4 shrink-0 text-amber-300" />
            <span className="truncate">Regulatory Friction</span>
          </button>

          <button
            onClick={() => setActiveModule('regime')}
            className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold transition-all ${
              activeModule === 'regime'
                ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                : 'bg-slate-900/60 hover:bg-slate-800 text-slate-300 border border-slate-800'
            }`}
          >
            <ShieldAlert className="w-4 h-4 shrink-0 text-emerald-300" />
            <span className="truncate">Regime & Volatility</span>
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-slate-700 bg-slate-900/70 px-4 py-3 flex flex-wrap items-center gap-3 text-xs">
        <span className="font-semibold text-slate-200">Live option market</span>
        <select aria-label="Option expiry" value={optionExpiry} onChange={(event) => setOptionExpiry(event.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200">
          {optionExpiries.map((expiry) => <option key={expiry} value={expiry}>{expiry}</option>)}
        </select>
        <button type="button" onClick={loadOptionChain} disabled={!optionExpiry || isLoadingOptionChain} className="rounded bg-indigo-600 px-3 py-1.5 font-semibold text-white disabled:opacity-50">
          {isLoadingOptionChain ? 'Loading…' : optionChain ? 'Refresh chain' : 'Load live chain'}
        </button>
        {optionChain && <>
          <span className="text-emerald-300">Spot {optionChain.underlyingPrice.toLocaleString('en-IN')} · {optionChain.quotes.length} contracts</span>
          <span className="text-slate-500">Updated {new Date(optionChain.updatedAt).toLocaleTimeString('en-IN')}</span>
          <button type="button" onClick={useLiveAtmStraddle} className="rounded border border-emerald-700 px-3 py-1.5 font-semibold text-emerald-300">Use live ATM straddle</button>
        </>}
        {optionChainError && <span role="status" className="text-amber-300">{optionChainError}</span>}
      </div>

      {/* ======================================================== */}
      {/* MODULE 1: MULTI-LEG OPTIONS PAYOFF & PORTFOLIO GREEKS */}
      {/* ======================================================== */}
      {activeModule === 'payoff' && (
        <div className="space-y-5">
          {/* Strategy Configuration & Presets Bar */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-400">Underlying:</span>
              <div className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800">
                <button
                  onClick={() => setSelectedUnderlying('NIFTY')}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-all ${
                    selectedUnderlying === 'NIFTY' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  NIFTY 50
                </button>
                <button
                  onClick={() => setSelectedUnderlying('BANKNIFTY')}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-all ${
                    selectedUnderlying === 'BANKNIFTY' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  BANKNIFTY
                </button>
              </div>
            </div>

          </div>

          {/* Greeks and Risk Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Net Delta (Δ)</span>
              <div className="text-base font-bold text-white mt-1">
                {payoffResult.netGreeks.delta > 0 ? `+${payoffResult.netGreeks.delta}` : payoffResult.netGreeks.delta}
              </div>
              <span className="text-[10px] text-slate-500">Portfolio directional bias</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Net Gamma (Γ)</span>
              <div className="text-base font-bold text-white mt-1">
                {payoffResult.netGreeks.gamma}
              </div>
              <span className="text-[10px] text-slate-500">Delta acceleration rate</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Net Theta (Θ)</span>
              <div className={`text-base font-bold mt-1 ${payoffResult.netGreeks.theta >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {payoffResult.netGreeks.theta >= 0 ? '+' : ''}<Rupee amount={payoffResult.netGreeks.theta} /> / day
              </div>
              <span className="text-[10px] text-slate-500">Time decay P&L gain</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Net Vega (V)</span>
              <div className="text-base font-bold text-white mt-1">
                <Rupee amount={payoffResult.netGreeks.vega} /> / 1% IV
              </div>
              <span className="text-[10px] text-slate-500">Sensitivity to volatility</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Max Profit</span>
              <div className="text-base font-bold text-emerald-400 mt-1">
                {typeof payoffResult.maxProfit === 'number' ? <Rupee amount={payoffResult.maxProfit} /> : 'Unlimited'}
              </div>
              <span className="text-[10px] text-slate-500">Best case outcome</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Max Loss</span>
              <div className="text-base font-bold text-rose-400 mt-1">
                {typeof payoffResult.maxLoss === 'number' ? <Rupee amount={Math.abs(payoffResult.maxLoss)} /> : 'Unlimited'}
              </div>
              <span className="text-[10px] text-slate-500">Worst case tail risk</span>
            </div>
          </div>

          {/* Interactive Recharts Payoff Chart */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-5 shadow-lg">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span>Strategy Payoff Curve at Expiry & Target Date</span>
                  <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-normal">
                    Break-evens: {payoffResult.breakEvens.length > 0 ? payoffResult.breakEvens.map((b) => `₹ ${b}`).join(', ') : 'None'}
                  </span>
                </h3>
                <p className="text-[11px] text-slate-400">
                  Solid green/red line is P&L at final expiry. Cyan dashed line represents mark-to-market Black-Scholes valuation at Target Date ({targetDaysRemaining} days remaining).
                </p>
              </div>

              {/* Legend Badges */}
              <div className="flex items-center gap-3 text-xs">
                <span className="flex items-center gap-1.5 text-slate-300">
                  <span className="w-3 h-0.5 bg-emerald-400 inline-block"></span> Expiry P&L
                </span>
                <span className="flex items-center gap-1.5 text-cyan-300">
                  <span className="w-3 h-0.5 border-t-2 border-dashed border-cyan-400 inline-block"></span> Target Date (T+{daysToExpiry - targetDaysRemaining})
                </span>
              </div>
            </div>

            <div className="h-80 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={payoffResult.points} margin={{ top: 10, right: 20, left: 15, bottom: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                  <XAxis
                    dataKey="spotPrice"
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11 }}
                    domain={['dataMin', 'dataMax']}
                    tickFormatter={(val) => `${val}`}
                  />
                  <YAxis
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11 }}
                    tickFormatter={(val) => (val >= 0 ? `+${val}` : `-${Math.abs(val)}`)}
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || !payload.length) return null;
                      const data = payload[0].payload;
                      return (
                        <div className="bg-[#090D16] border border-slate-700/80 p-3 rounded-lg shadow-xl text-xs space-y-1.5">
                          <div className="font-bold text-slate-200 border-b border-slate-800 pb-1">
                            Underlying Spot: ₹ {formatINR(data.spotPrice, 2)}
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-slate-400">Expiry P&L:</span>
                            <span className={`font-bold ${data.pnlExpiry >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {data.pnlExpiry >= 0 ? '+' : ''}₹ {formatINR(data.pnlExpiry, 2)}
                            </span>
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-cyan-400">Target Date P&L:</span>
                            <span className={`font-bold ${data.pnlTargetDate >= 0 ? 'text-cyan-300' : 'text-rose-400'}`}>
                              {data.pnlTargetDate >= 0 ? '+' : ''}₹ {formatINR(data.pnlTargetDate, 2)}
                            </span>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <ReferenceLine y={0} stroke="#475569" strokeDasharray="4 4" />
                  <ReferenceLine x={currentSpot} stroke="#818CF8" label={{ value: 'Current Spot', fill: '#818CF8', fontSize: 10, position: 'top' }} />

                  {/* Lines */}
                  <Line
                    type="monotone"
                    dataKey="pnlExpiry"
                    stroke="#10B981"
                    strokeWidth={2.5}
                    dot={false}
                    name="Expiry P&L"
                  />
                  <Line
                    type="monotone"
                    dataKey="pnlTargetDate"
                    stroke="#06B6D4"
                    strokeWidth={2}
                    strokeDasharray="4 4"
                    dot={false}
                    name="Target Date P&L"
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>

            {/* Interactive Sliders: Days to Target & IV Shift */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-slate-800/80 mt-2">
              <div>
                <div className="flex justify-between text-xs text-slate-400 font-semibold mb-1">
                  <span>Target Date (Days Remaining)</span>
                  <span className="text-white font-bold">{targetDaysRemaining} days</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max={daysToExpiry}
                  step="0.5"
                  value={targetDaysRemaining}
                  onChange={(e) => setTargetDaysRemaining(parseFloat(e.target.value))}
                  className="w-full accent-indigo-500 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-500 mt-0.5">
                  <span>Expiry (0d)</span>
                  <span>Today ({daysToExpiry}d)</span>
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs text-slate-400 font-semibold mb-1">
                  <span>IV Shift (Implied Volatility)</span>
                  <span className={`font-bold ${ivShift >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {ivShift >= 0 ? `+${ivShift}%` : `${ivShift}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min="-10"
                  max="15"
                  step="1"
                  value={ivShift}
                  onChange={(e) => setIvShift(parseFloat(e.target.value))}
                  className="w-full accent-indigo-500 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-500 mt-0.5">
                  <span>-10% (IV Crush)</span>
                  <span>+15% (Vol Spike)</span>
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs text-slate-400 font-semibold mb-1">
                  <span>Total Strategy Duration</span>
                  <span className="text-white font-bold">{daysToExpiry} days</span>
                </div>
                <input
                  type="range"
                  min="1"
                  max="30"
                  step="1"
                  value={daysToExpiry}
                  onChange={(e) => {
                    const newExpiry = parseInt(e.target.value);
                    setDaysToExpiry(newExpiry);
                    if (targetDaysRemaining > newExpiry) setTargetDaysRemaining(newExpiry);
                  }}
                  className="w-full accent-indigo-500 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-500 mt-0.5">
                  <span>Weekly (4d)</span>
                  <span>Monthly (30d)</span>
                </div>
              </div>
            </div>
          </div>

          {/* Legs Table & Leg Configurator */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-5 shadow-lg">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <span>Active Strategy Legs ({legs.length})</span>
                <span className="text-xs text-slate-400 font-normal">Edit strikes, premiums, and lot sizes</span>
              </h3>
              <button
                onClick={() => {
                  const newLeg: OptionLeg = {
                    id: `leg-${Date.now()}`,
                    type: 'CE',
                    action: 'BUY',
                    strike: Math.round(currentSpot / 50) * 50,
                    premium: 0,
                    lotSize: selectedUnderlying === 'NIFTY' ? 25 : 15,
                    numLots: 1,
                    iv: 0,
                  };
                  setLegs([...legs, newLeg]);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-indigo-600/80 hover:bg-indigo-600 text-white text-xs font-semibold transition-all"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Leg</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-900/80 text-slate-400 font-semibold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-2.5 px-3">Action</th>
                    <th className="py-2.5 px-3">Option Type</th>
                    <th className="py-2.5 px-3">Strike Price</th>
                    <th className="py-2.5 px-3">Premium (₹)</th>
                    <th className="py-2.5 px-3">Lots</th>
                    <th className="py-2.5 px-3">Total Qty</th>
                    <th className="py-2.5 px-3">IV (%)</th>
                    <th className="py-2.5 px-3 text-right">Delete</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {legs.map((leg) => (
                    <tr key={leg.id} className="hover:bg-slate-900/40">
                      <td className="py-2 px-3">
                        <select
                          value={leg.action}
                          onChange={(e) => {
                            setLegs(
                              legs.map((l) =>
                                l.id === leg.id ? { ...l, action: e.target.value as 'BUY' | 'SELL' } : l
                              )
                            );
                          }}
                          className={`rounded px-2 py-1 font-bold text-[11px] bg-slate-900 border ${
                            leg.action === 'BUY'
                              ? 'text-emerald-400 border-emerald-500/30'
                              : 'text-rose-400 border-rose-500/30'
                          }`}
                        >
                          <option value="BUY">BUY</option>
                          <option value="SELL">SELL</option>
                        </select>
                      </td>
                      <td className="py-2 px-3">
                        <select
                          value={leg.type}
                          onChange={(e) => {
                            setLegs(
                              legs.map((l) =>
                                l.id === leg.id ? { ...l, type: e.target.value as 'CE' | 'PE' } : l
                              )
                            );
                          }}
                          className="rounded px-2 py-1 text-[11px] bg-slate-900 border border-slate-700 text-slate-200"
                        >
                          <option value="CE">Call (CE)</option>
                          <option value="PE">Put (PE)</option>
                        </select>
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          step={selectedUnderlying === 'NIFTY' ? 50 : 100}
                          value={leg.strike}
                          onChange={(e) => {
                            setLegs(
                              legs.map((l) =>
                                l.id === leg.id ? { ...l, strike: parseFloat(e.target.value) || 0 } : l
                              )
                            );
                          }}
                          className="w-24 rounded px-2 py-1 bg-slate-900 border border-slate-700 text-white font-mono"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          step="0.5"
                          value={leg.premium}
                          onChange={(e) => {
                            setLegs(
                              legs.map((l) =>
                                l.id === leg.id ? { ...l, premium: parseFloat(e.target.value) || 0 } : l
                              )
                            );
                          }}
                          className="w-20 rounded px-2 py-1 bg-slate-900 border border-slate-700 text-white font-mono"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          min="1"
                          max="50"
                          value={leg.numLots}
                          onChange={(e) => {
                            setLegs(
                              legs.map((l) =>
                                l.id === leg.id ? { ...l, numLots: parseInt(e.target.value) || 1 } : l
                              )
                            );
                          }}
                          className="w-16 rounded px-2 py-1 bg-slate-900 border border-slate-700 text-white font-mono"
                        />
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-300">
                        {leg.lotSize * leg.numLots}
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="number"
                          step="0.5"
                          value={leg.iv || 14}
                          onChange={(e) => {
                            setLegs(
                              legs.map((l) =>
                                l.id === leg.id ? { ...l, iv: parseFloat(e.target.value) || 14 } : l
                              )
                            );
                          }}
                          className="w-16 rounded px-2 py-1 bg-slate-900 border border-slate-700 text-white font-mono"
                        />
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          onClick={() => setLegs(legs.filter((l) => l.id !== leg.id))}
                          disabled={legs.length <= 1}
                          className="p-1 rounded text-slate-500 hover:text-rose-400 disabled:opacity-30 disabled:hover:text-slate-500 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODULE 2: MONTE CARLO RISK SIMULATION & VaR ENGINE */}
      {/* ======================================================== */}
      {activeModule === 'monte_carlo' && (
        <div className="space-y-5">
          {/* Simulation Controls Strip */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <div className="flex justify-between text-xs text-slate-400 font-semibold mb-1">
                <span>Simulation Horizon</span>
                <span className="text-white font-bold">{mcHorizonDays} Days</span>
              </div>
              <input
                type="range"
                min="10"
                max="60"
                step="5"
                value={mcHorizonDays}
                onChange={(e) => setMcHorizonDays(parseInt(e.target.value))}
                className="w-full accent-indigo-500 cursor-pointer"
              />
              <span className="text-[10px] text-slate-500">Trading sessions modeled</span>
            </div>

            <div>
              <div className="flex justify-between text-xs text-slate-400 font-semibold mb-1">
                <span>Strategy Win Rate</span>
                <span className="text-emerald-400 font-bold">{mcWinRate}%</span>
              </div>
              <input
                type="range"
                min="35"
                max="80"
                step="1"
                value={mcWinRate}
                onChange={(e) => setMcWinRate(parseInt(e.target.value))}
                className="w-full accent-indigo-500 cursor-pointer"
              />
              <span className="text-[10px] text-slate-500">Historical trade success rate</span>
            </div>

            <div>
              <div className="flex justify-between text-xs text-slate-400 font-semibold mb-1">
                <span>Volatility Stress Factor</span>
                <span className={`font-bold ${mcStressFactor > 1 ? 'text-amber-400' : 'text-slate-300'}`}>
                  {mcStressFactor}x
                </span>
              </div>
              <input
                type="range"
                min="0.8"
                max="2.5"
                step="0.1"
                value={mcStressFactor}
                onChange={(e) => setMcStressFactor(parseFloat(e.target.value))}
                className="w-full accent-indigo-500 cursor-pointer"
              />
              <span className="text-[10px] text-slate-500">Black Swan / tail loss multiplier</span>
            </div>

            <div>
              <div className="flex justify-between text-xs text-slate-400 font-semibold mb-1">
                <span>Simulated Paths</span>
                <span className="text-indigo-400 font-bold">{mcSimCount} runs</span>
              </div>
              <div className="flex items-center gap-2 mt-1">
                <button
                  onClick={() => setMcSimCount(1000)}
                  className={`flex-1 py-1 rounded text-xs font-semibold ${
                    mcSimCount === 1000 ? 'bg-indigo-600 text-white' : 'bg-slate-900 text-slate-400'
                  }`}
                >
                  1K
                </button>
                <button
                  onClick={() => setMcSimCount(2500)}
                  className={`flex-1 py-1 rounded text-xs font-semibold ${
                    mcSimCount === 2500 ? 'bg-indigo-600 text-white' : 'bg-slate-900 text-slate-400'
                  }`}
                >
                  2.5K
                </button>
              </div>
              <span className="text-[10px] text-slate-500">Sample density</span>
            </div>
          </div>

          {/* VaR & Risk Metrics KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">1-Day VaR (95%)</span>
              <div className="text-base font-bold text-rose-400 mt-1">
                <Rupee amount={monteCarloResult.oneDayVaR95} />
              </div>
              <span className="text-[10px] text-slate-500">Max loss in 95% of trading days</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">30-Day VaR (99%)</span>
              <div className="text-base font-bold text-rose-400 mt-1">
                <Rupee amount={monteCarloResult.horizonVaR99} />
              </div>
              <span className="text-[10px] text-slate-500">99% extreme monthly risk threshold</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Expected Shortfall (CVaR)</span>
              <div className="text-base font-bold text-amber-400 mt-1">
                <Rupee amount={monteCarloResult.cVaR95} />
              </div>
              <span className="text-[10px] text-slate-500">Mean loss when VaR is breached</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Probability of Ruin</span>
              <div className={`text-base font-bold mt-1 ${monteCarloResult.probabilityOfRuin > 5 ? 'text-rose-400' : 'text-emerald-400'}`}>
                {monteCarloResult.probabilityOfRuin}%
              </div>
              <span className="text-[10px] text-slate-500">Risk of &gt;20% portfolio drawdown</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Projected Return (50th)</span>
              <div className={`text-base font-bold mt-1 ${monteCarloResult.projectedMedianReturn >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {monteCarloResult.projectedMedianReturn >= 0 ? '+' : ''}{monteCarloResult.projectedMedianReturn}%
              </div>
              <span className="text-[10px] text-slate-500">Median cumulative trajectory</span>
            </div>
          </div>

          {/* Monte Carlo Fan Chart */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-5 shadow-lg">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span>Monte Carlo Equity Projection (Percentile Fan Chart)</span>
                  <span className="text-xs px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-400 font-normal border border-indigo-500/20">
                    {mcSimCount} Paths
                  </span>
                </h3>
                <p className="text-[11px] text-slate-400">
                  Shows dispersion of portfolio capital across 5th (tail risk), 25th, 50th (median), 75th, and 95th (optimal run) percentiles.
                </p>
              </div>

              {/* Fan Chart Legend */}
              <div className="flex items-center gap-3 text-xs">
                <span className="flex items-center gap-1.5 text-emerald-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></span> 95th Percentile
                </span>
                <span className="flex items-center gap-1.5 text-indigo-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-indigo-500 inline-block"></span> 50th (Median)
                </span>
                <span className="flex items-center gap-1.5 text-rose-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500 inline-block"></span> 5th Percentile
                </span>
              </div>
            </div>

            <div className="h-80 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={monteCarloResult.percentileCurves} margin={{ top: 10, right: 20, left: 20, bottom: 20 }}>
                  <defs>
                    <linearGradient id="fanUpper" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
                    </linearGradient>
                    <linearGradient id="fanLower" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#6366f1" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#f43f5e" stopOpacity={0.2} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                  <XAxis
                    dataKey="day"
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11 }}
                    tickFormatter={(d) => `Day ${d}`}
                  />
                  <YAxis
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11 }}
                    domain={['auto', 'auto']}
                    tickFormatter={(val) => `₹${(val / 100000).toFixed(1)}L`}
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || !payload.length) return null;
                      const d = payload[0].payload;
                      return (
                        <div className="bg-[#090D16] border border-slate-700/80 p-3 rounded-lg shadow-xl text-xs space-y-1">
                          <div className="font-bold text-slate-200 border-b border-slate-800 pb-1">
                            Trading Session: Day {d.day}
                          </div>
                          <div className="text-emerald-400 flex justify-between gap-4">
                            <span>95th Percentile:</span>
                            <span className="font-mono font-bold">₹ {formatINR(d.p95, 0)}</span>
                          </div>
                          <div className="text-indigo-300 flex justify-between gap-4">
                            <span>75th Percentile:</span>
                            <span className="font-mono font-bold">₹ {formatINR(d.p75, 0)}</span>
                          </div>
                          <div className="text-white flex justify-between gap-4">
                            <span>50th (Median):</span>
                            <span className="font-mono font-bold">₹ {formatINR(d.p50, 0)}</span>
                          </div>
                          <div className="text-amber-400 flex justify-between gap-4">
                            <span>25th Percentile:</span>
                            <span className="font-mono font-bold">₹ {formatINR(d.p25, 0)}</span>
                          </div>
                          <div className="text-rose-400 flex justify-between gap-4">
                            <span>5th (Tail Risk):</span>
                            <span className="font-mono font-bold">₹ {formatINR(d.p5, 0)}</span>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <ReferenceLine y={1000000} stroke="#475569" strokeDasharray="3 3" label={{ value: 'Base Capital (₹10L)', fill: '#64748B', fontSize: 10 }} />
                  <Area type="monotone" dataKey="p95" stroke="#10b981" strokeWidth={1.5} fill="url(#fanUpper)" />
                  <Area type="monotone" dataKey="p50" stroke="#6366f1" strokeWidth={2.5} fill="transparent" />
                  <Area type="monotone" dataKey="p5" stroke="#f43f5e" strokeWidth={1.5} fill="url(#fanLower)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Drawdown Probability Distribution */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-5 shadow-lg">
            <h3 className="text-sm font-bold text-white mb-2">
              Maximum Drawdown Distribution (% of Simulated Runs)
            </h3>
            <p className="text-[11px] text-slate-400 mb-4">
              Shows likelihood of enduring specific portfolio drawdown depths before reaching session horizon.
            </p>
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={monteCarloResult.maxDrawdownDistribution} margin={{ top: 10, right: 20, left: 10, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                  <XAxis dataKey="bucket" stroke="#64748B" tick={{ fill: '#94A3B8', fontSize: 11 }} />
                  <YAxis stroke="#64748B" tick={{ fill: '#94A3B8', fontSize: 11 }} tickFormatter={(v) => `${v}%`} />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || !payload.length) return null;
                      const d = payload[0].payload;
                      return (
                        <div className="bg-[#090D16] border border-slate-700/80 p-2.5 rounded-lg text-xs">
                          <span className="text-slate-400">Drawdown Depth: </span>
                          <span className="font-bold text-white">{d.bucket}</span>
                          <div className="text-indigo-400 font-bold mt-1">
                            {d.frequency}% of simulations
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="frequency" radius={[4, 4, 0, 0]}>
                    {monteCarloResult.maxDrawdownDistribution.map((entry, idx) => (
                      <Cell
                        key={`cell-${idx}`}
                        fill={idx >= 4 ? '#ef4444' : idx >= 2 ? '#f59e0b' : '#6366f1'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODULE 3: TRADE QUALITY & EXECUTION ANALYTICS (MAE/MFE) */}
      {/* ======================================================== */}
      {activeModule === 'mae_mfe' && (
        <div className="space-y-5">
          {/* Executive Summary Metrics */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Entry Efficiency</span>
              <div className="text-base font-bold text-emerald-400 mt-1">88.4%</div>
              <span className="text-[10px] text-slate-500">Proximity to lowest adverse dip</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Exit Efficiency</span>
              <div className="text-base font-bold text-indigo-400 mt-1">82.1%</div>
              <span className="text-[10px] text-slate-500">Capture of peak favorable run</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Win/Loss Payoff Ratio</span>
              <div className="text-base font-bold text-white mt-1">1:2.4</div>
              <span className="text-[10px] text-slate-500">Average win vs average loss</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Premature Exit Rate</span>
              <div className="text-base font-bold text-amber-400 mt-1">14.2%</div>
              <span className="text-[10px] text-slate-500">Closed with &gt;40% left on table</span>
            </div>
          </div>

          {/* MAE vs MFE Scatter Plot */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-5 shadow-lg">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span>Maximum Adverse Excursion (MAE) vs Maximum Favorable Excursion (MFE)</span>
                </h3>
                <p className="text-[11px] text-slate-400">
                  X-Axis: Deepest unrealized loss suffered (Adverse Excursion). Y-Axis: Peak unrealized gain achieved (Favorable Excursion).
                </p>
              </div>

              <div className="flex items-center gap-3 text-xs">
                <span className="flex items-center gap-1.5 text-emerald-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></span> Winning Trade
                </span>
                <span className="flex items-center gap-1.5 text-rose-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500 inline-block"></span> Losing Trade
                </span>
              </div>
            </div>

            <div className="h-80 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 20, right: 30, left: 15, bottom: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis
                    type="number"
                    dataKey="maePercent"
                    name="MAE"
                    unit="%"
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11 }}
                    domain={[-16, 0]}
                    tickFormatter={(v) => `${v}%`}
                  />
                  <YAxis
                    type="number"
                    dataKey="mfePercent"
                    name="MFE"
                    unit="%"
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11 }}
                    domain={[0, 32]}
                    tickFormatter={(v) => `+${v}%`}
                  />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    content={({ active, payload }) => {
                      if (!active || !payload || !payload.length) return null;
                      const t = payload[0].payload as typeof maeMfeTrades[0];
                      return (
                        <div className="bg-[#090D16] border border-slate-700/80 p-3 rounded-lg shadow-xl text-xs space-y-1">
                          <div className="font-bold text-white border-b border-slate-800 pb-1">
                            {t.symbol} ({t.strategyName})
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-slate-400">Realized P&L:</span>
                            <span className={`font-bold ${t.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {t.pnl >= 0 ? '+' : ''}₹ {formatINR(t.pnl, 2)} ({t.returnPercent}%)
                            </span>
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-rose-400">Max Adverse Dip (MAE):</span>
                            <span className="font-mono">{t.maePercent}%</span>
                          </div>
                          <div className="flex justify-between gap-4">
                            <span className="text-emerald-400">Peak Gain Run (MFE):</span>
                            <span className="font-mono">+{t.mfePercent}%</span>
                          </div>
                          <div className="flex justify-between gap-4 text-slate-400 pt-1 border-t border-slate-800">
                            <span>Holding Time:</span>
                            <span>{t.holdingDurationMinutes}m</span>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Scatter data={maeMfeTrades}>
                    {maeMfeTrades.map((entry, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={entry.isWinner ? '#10b981' : '#f43f5e'}
                      />
                    ))}
                  </Scatter>
                </ScatterChart>
              </ResponsiveContainer>
            </div>

            {/* Quadrant Insights */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 pt-4 border-t border-slate-800/80 mt-2 text-xs">
              <div className="bg-slate-900/50 p-2.5 rounded-lg border border-slate-800">
                <span className="text-emerald-400 font-bold block mb-0.5">Top-Left Quadrant</span>
                <p className="text-slate-400 text-[11px]">
                  <strong>Ideal Alpha:</strong> Low adverse drawdown (&lt; 2%) with massive favorable run (&gt; 15%). Precision timing.
                </p>
              </div>

              <div className="bg-slate-900/50 p-2.5 rounded-lg border border-slate-800">
                <span className="text-amber-400 font-bold block mb-0.5">Bottom-Right Quadrant</span>
                <p className="text-slate-400 text-[11px]">
                  <strong>Lagging Exits:</strong> High adverse excursion endured without corresponding reward. Tighten hard stop-loss.
                </p>
              </div>

              <div className="bg-slate-900/50 p-2.5 rounded-lg border border-slate-800">
                <span className="text-indigo-400 font-bold block mb-0.5">Top-Right Quadrant</span>
                <p className="text-slate-400 text-[11px]">
                  <strong>Volatile Runners:</strong> Deep interim drawdowns before recovering. Consider trailing stops to protect gains.
                </p>
              </div>

              <div className="bg-slate-900/50 p-2.5 rounded-lg border border-slate-800">
                <span className="text-slate-300 font-bold block mb-0.5">Edge Ratio</span>
                <p className="text-slate-400 text-[11px]">
                  <strong>MFE/MAE Index: 2.85x</strong>. System captures 2.85x more upside excursion than adverse heat absorbed.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODULE 4: INDIAN REGULATORY DRAG & FRICTION BREAKDOWN */}
      {/* ======================================================== */}
      {activeModule === 'friction' && (
        <div className="space-y-5">
          {/* Controls Strip */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <label className="text-xs text-slate-400 font-semibold block mb-1">
                Gross Trading P&L (₹)
              </label>
              <input
                type="number"
                value={customGrossPnl}
                onChange={(e) => setCustomGrossPnl(parseFloat(e.target.value) || 0)}
                className="w-full rounded bg-slate-900 border border-slate-700 px-3 py-1.5 text-white font-mono text-sm"
              />
            </div>

            <div>
              <label className="text-xs text-slate-400 font-semibold block mb-1">
                Total Turnover (₹)
              </label>
              <input
                type="number"
                value={customTurnover}
                onChange={(e) => setCustomTurnover(parseFloat(e.target.value) || 0)}
                className="w-full rounded bg-slate-900 border border-slate-700 px-3 py-1.5 text-white font-mono text-sm"
              />
            </div>

            <div>
              <label className="text-xs text-slate-400 font-semibold block mb-1">
                Executed Orders
              </label>
              <input
                type="number"
                value={customOrders}
                onChange={(e) => setCustomOrders(parseInt(e.target.value) || 1)}
                className="w-full rounded bg-slate-900 border border-slate-700 px-3 py-1.5 text-white font-mono text-sm"
              />
            </div>

            <div>
              <label className="text-xs text-slate-400 font-semibold block mb-1">
                Total Lots Traded
              </label>
              <input
                type="number"
                value={customLots}
                onChange={(e) => setCustomLots(parseInt(e.target.value) || 1)}
                className="w-full rounded bg-slate-900 border border-slate-700 px-3 py-1.5 text-white font-mono text-sm"
              />
            </div>
          </div>

          {/* Friction KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Total Frictions</span>
              <div className="text-base font-bold text-rose-400 mt-1">
                <Rupee amount={frictionData.totalFrictions} />
              </div>
              <span className="text-[10px] text-slate-500">All taxes, brokerages & slippage</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Net In-Pocket P&L</span>
              <div className={`text-base font-bold mt-1 ${frictionData.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {frictionData.netPnl >= 0 ? '+' : ''}<Rupee amount={frictionData.netPnl} />
              </div>
              <span className="text-[10px] text-slate-500">Realized post-regulatory bottom line</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Alpha Drag %</span>
              <div className="text-base font-bold text-amber-400 mt-1">
                {frictionData.dragPercentageOnGross}%
              </div>
              <span className="text-[10px] text-slate-500">Percentage of gross alpha lost</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Break-Even Hurdle / Lot</span>
              <div className="text-base font-bold text-indigo-400 mt-1">
                <Rupee amount={frictionData.breakEvenHurdlePerLot} />
              </div>
              <span className="text-[10px] text-slate-500">Minimum gross profit needed per lot</span>
            </div>
          </div>

          {/* Breakdown Bar Chart */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-5 shadow-lg">
            <h3 className="text-sm font-bold text-white mb-2">
              Granular Fee & Tax Component Decomposition
            </h3>
            <p className="text-[11px] text-slate-400 mb-4">
              Breakdown across Securities Transaction Tax (STT), Brokerage, 18% GST, Exchange Turnover, SEBI Fees, Stamp Duty, and Execution Slippage.
            </p>

            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={frictionChartData} margin={{ top: 10, right: 20, left: 10, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                  <XAxis dataKey="name" stroke="#64748B" tick={{ fill: '#94A3B8', fontSize: 11 }} />
                  <YAxis stroke="#64748B" tick={{ fill: '#94A3B8', fontSize: 11 }} tickFormatter={(v) => `₹${v}`} />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || !payload.length) return null;
                      const d = payload[0].payload;
                      return (
                        <div className="bg-[#090D16] border border-slate-700/80 p-2.5 rounded-lg text-xs space-y-1">
                          <span className="text-slate-400 font-medium">{d.name}</span>
                          <div className="font-bold text-white text-sm">
                            ₹ {formatINR(d.amount, 0)}
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="amount" radius={[4, 4, 0, 0]}>
                    {frictionChartData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            {/* Statutory Details Table */}
            <div className="mt-4 pt-4 border-t border-slate-800/80 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3 text-xs">
              <div className="bg-slate-900/60 p-2.5 rounded border border-slate-800">
                <span className="text-slate-400 block text-[10px]">STT (Securities Tax)</span>
                <span className="text-amber-400 font-bold"><Rupee amount={frictionData.stt} /></span>
              </div>
              <div className="bg-slate-900/60 p-2.5 rounded border border-slate-800">
                <span className="text-slate-400 block text-[10px]">Flat Brokerage</span>
                <span className="text-indigo-400 font-bold"><Rupee amount={frictionData.brokerage} /></span>
              </div>
              <div className="bg-slate-900/60 p-2.5 rounded border border-slate-800">
                <span className="text-slate-400 block text-[10px]">GST (18% on fees)</span>
                <span className="text-purple-400 font-bold"><Rupee amount={frictionData.gst} /></span>
              </div>
              <div className="bg-slate-900/60 p-2.5 rounded border border-slate-800">
                <span className="text-slate-400 block text-[10px]">Exchange Turnover</span>
                <span className="text-blue-400 font-bold"><Rupee amount={frictionData.exchangeCharges} /></span>
              </div>
              <div className="bg-slate-900/60 p-2.5 rounded border border-slate-800">
                <span className="text-slate-400 block text-[10px]">Stamp Duty</span>
                <span className="text-cyan-400 font-bold"><Rupee amount={frictionData.stampDuty} /></span>
              </div>
              <div className="bg-slate-900/60 p-2.5 rounded border border-slate-800">
                <span className="text-slate-400 block text-[10px]">Estimated Slippage</span>
                <span className="text-rose-400 font-bold"><Rupee amount={frictionData.slippageCost} /></span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* MODULE 5: MARKET REGIME & VOLATILITY CLASSIFIER */}
      {/* ======================================================== */}
      {activeModule === 'regime' && (
        <div className="space-y-5">
          {/* Symbol Selector */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="text-xs font-semibold text-slate-400">Select Benchmark:</span>
              <div className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800">
                <button
                  onClick={() => setRegimeSymbol('NIFTY')}
                  className={`px-3 py-1 text-xs font-semibold rounded-md transition-all ${
                    regimeSymbol === 'NIFTY' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  NIFTY 50
                </button>
                <button
                  onClick={() => setRegimeSymbol('BANKNIFTY')}
                  className={`px-3 py-1 text-xs font-semibold rounded-md transition-all ${
                    regimeSymbol === 'BANKNIFTY' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  BANKNIFTY
                </button>
              </div>
            </div>

            {/* Current Regime Badge */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400 font-medium">Classified Regime:</span>
              <span
                className={`px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider ${
                  regimeData.regime === 'TRENDING_BULLISH'
                    ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                    : regimeData.regime === 'TRENDING_BEARISH'
                    ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                    : 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                }`}
              >
                {regimeData.regime.replace(/_/g, ' ')}
              </span>
            </div>
          </div>

          {/* Regime Key Indicators Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">Trend Strength (ADX)</span>
              <div className="text-base font-bold text-white mt-1">
                {regimeData.adx}
              </div>
              <span className="text-[10px] text-slate-500">
                {regimeData.adx > 25 ? 'Strong Directional Trend' : 'Weak / Rangebound Chop'}
              </span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">India VIX Band</span>
              <div className="text-base font-bold text-indigo-400 mt-1">
                {regimeData.indiaVix} ({regimeData.vixRegime})
              </div>
              <span className="text-[10px] text-slate-500">Implied market volatility</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">CPR Width</span>
              <div className="text-base font-bold text-white mt-1">
                {regimeData.cprWidthPercent}% ({regimeData.cprType})
              </div>
              <span className="text-[10px] text-slate-500">Central Pivot Range spread</span>
            </div>

            <div className="bg-[#0C1222] border border-slate-800 p-3.5 rounded-xl">
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">DI Spread (+DI / -DI)</span>
              <div className="text-base font-bold text-white mt-1">
                {regimeData.plusDi} / {regimeData.minusDi}
              </div>
              <span className="text-[10px] text-slate-500">Directional movement divergence</span>
            </div>
          </div>

          {/* Strategy Fit Matrix */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-5 shadow-lg">
            <h3 className="text-sm font-bold text-white mb-2">
              Algorithmic Strategy Fit Matrix for {regimeSymbol}
            </h3>
            <p className="text-[11px] text-slate-400 mb-4">
              Real-time suitability scores based on market structure, directional momentum, and options volatility environment.
            </p>

            <div className="space-y-3">
              {regimeData.strategyFit.map((strat, i) => (
                <div
                  key={i}
                  className="bg-slate-900/70 border border-slate-800/80 rounded-lg p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-white">{strat.name}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                          strat.status === 'OPTIMAL'
                            ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                            : strat.status === 'ACCEPTABLE'
                            ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                            : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                        }`}
                      >
                        {strat.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">{strat.reason}</p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right">
                      <span className="text-[10px] uppercase text-slate-500 block">Fit Score</span>
                      <span className="text-sm font-bold text-white">{strat.suitabilityScore} / 100</span>
                    </div>
                    <div className="w-24 bg-slate-800 h-2 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          strat.suitabilityScore >= 75
                            ? 'bg-emerald-500'
                            : strat.suitabilityScore >= 50
                            ? 'bg-amber-500'
                            : 'bg-rose-500'
                        }`}
                        style={{ width: `${strat.suitabilityScore}%` }}
                      ></div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Actionable Algorithmic Directives */}
          <div className="bg-[#0C1222] border border-slate-800 rounded-xl p-5 shadow-lg">
            <h3 className="text-sm font-bold text-white flex items-center gap-2 mb-3">
              <Zap className="w-4 h-4 text-amber-400" />
              <span>Real-Time Algorithmic Execution Directives</span>
            </h3>
            <ul className="space-y-2">
              {regimeData.algorithmicDirectives.map((directive, index) => (
                <li
                  key={index}
                  className="flex items-start gap-2.5 text-xs text-slate-300 bg-slate-900/50 p-2.5 rounded-lg border border-slate-800/80"
                >
                  <CheckCircle2 className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                  <span>{directive}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
};
