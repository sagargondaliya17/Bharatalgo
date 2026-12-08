import React, { useState, useMemo } from 'react';
import type { OptionStrategyLeg, StrikeOffset, LegAdjustmentRule } from '../core/optionsAdjustmentEngine';
import { LegAdjustmentsConfig } from './LegAdjustmentsConfig';
import { calculateNseSpanMargin } from '../core/nseSpanMarginCalculator';
import { getOfficialNseLotSize } from '../core/calculations';
import {
  Layers, Plus, Trash2, Settings2, Play, Sparkles, TrendingUp, AlertTriangle, CheckCircle, BarChart3, Calculator
} from 'lucide-react';

interface MultiLegOptionsBuilderProps {
  currentSpot: number;
  lotSize?: number;
  symbol: string;
  onRunBacktest: (
    legs: OptionStrategyLeg[],
    timeframe: '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w',
    range: string,
    simulationMode: 'instant' | 'tick'
  ) => void;
  onSaveStrategy?: (legs: OptionStrategyLeg[]) => void;
  onOpenMarginCalculator?: () => void;
}

const defaultAdjustments: LegAdjustmentRule = {
  waitAndTradeEnabled: false,
  waitAndTradeType: 'POINTS_DOWN',
  waitAndTradeValue: 10,
  waitTimeoutMinutes: 30,
  trailingSlEnabled: true,
  trailingSlType: 'PERCENT',
  trailingTrigger: 25,
  trailingLockAt: 0,
  trailingStepGain: 10,
  trailingStepTrail: 5,
  reEntryEnabled: false,
  reEntryMode: 'ASAP',
  maxReEntries: 1
};

export const MultiLegOptionsBuilder: React.FC<MultiLegOptionsBuilderProps> = ({
  currentSpot = 0,
  lotSize: propLotSize,
  symbol = 'NIFTY',
  onRunBacktest,
  onSaveStrategy,
  onOpenMarginCalculator
}) => {
  const lotSize = propLotSize || getOfficialNseLotSize(symbol, 'FNO');
  const strikeInterval = symbol === 'BANKNIFTY' ? 100 : 50;
  const atmStrike = Math.round(currentSpot / strikeInterval) * strikeInterval;

  const calculateStrikeFromOffset = (offset: StrikeOffset, type: 'CE' | 'PE'): number => {
    switch (offset) {
      case 'ATM': return atmStrike;
      case 'OTM1': return type === 'CE' ? atmStrike + strikeInterval : atmStrike - strikeInterval;
      case 'OTM2': return type === 'CE' ? atmStrike + strikeInterval * 2 : atmStrike - strikeInterval * 2;
      case 'OTM3': return type === 'CE' ? atmStrike + strikeInterval * 3 : atmStrike - strikeInterval * 3;
      case 'OTM4': return type === 'CE' ? atmStrike + strikeInterval * 4 : atmStrike - strikeInterval * 4;
      case 'OTM5': return type === 'CE' ? atmStrike + strikeInterval * 5 : atmStrike - strikeInterval * 5;
      case 'ITM1': return type === 'CE' ? atmStrike - strikeInterval : atmStrike + strikeInterval;
      case 'ITM2': return type === 'CE' ? atmStrike - strikeInterval * 2 : atmStrike + strikeInterval * 2;
      case 'ITM3': return type === 'CE' ? atmStrike - strikeInterval * 3 : atmStrike + strikeInterval * 3;
      case 'ITM4': return type === 'CE' ? atmStrike - strikeInterval * 4 : atmStrike + strikeInterval * 4;
      case 'ITM5': return type === 'CE' ? atmStrike - strikeInterval * 5 : atmStrike + strikeInterval * 5;
      default: return atmStrike;
    }
  };

  const estimatePremium = (strike: number, type: 'CE' | 'PE'): number => {
    const diff = type === 'CE' ? currentSpot - strike : strike - currentSpot;
    const intrinsic = Math.max(0, diff);
    const timeValue = Math.max(25, 120 - Math.abs(currentSpot - strike) * 0.15);
    return Math.round((intrinsic + timeValue) * 10) / 10;
  };

  // Initial Strategy: Institutional Short Straddle
  const [legs, setLegs] = useState<OptionStrategyLeg[]>([
    {
      id: 'leg-1',
      name: `${symbol} ATM Call`,
      action: 'SELL',
      optionType: 'CE',
      strikeOffset: 'ATM',
      strikePrice: atmStrike,
      lotSize,
      lots: 2,
      entryPrice: estimatePremium(atmStrike, 'CE'),
      stopLossPercent: 25,
      takeProfitPercent: 75,
      adjustments: { ...defaultAdjustments }
    },
    {
      id: 'leg-2',
      name: `${symbol} ATM Put`,
      action: 'SELL',
      optionType: 'PE',
      strikeOffset: 'ATM',
      strikePrice: atmStrike,
      lotSize,
      lots: 2,
      entryPrice: estimatePremium(atmStrike, 'PE'),
      stopLossPercent: 25,
      takeProfitPercent: 75,
      adjustments: { ...defaultAdjustments }
    }
  ]);

  const [activeAdjustLegId, setActiveAdjustLegId] = useState<string | null>(null);
  const [selectedTimeframe, setSelectedTimeframe] = useState<'5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w'>('1d');
  const [selectedRange, setSelectedRange] = useState<string>('1y');
  const [simulationMode, setSimulationMode] = useState<'instant' | 'tick'>('instant');

  // Strategy Presets
  const applyPreset = (presetName: string) => {
    let newLegs: OptionStrategyLeg[] = [];
    if (presetName === 'SHORT_STRADDLE') {
      newLegs = [
        {
          id: 'leg-1',
          name: `${symbol} ATM Call`,
          action: 'SELL',
          optionType: 'CE',
          strikeOffset: 'ATM',
          strikePrice: atmStrike,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(atmStrike, 'CE'),
          stopLossPercent: 25,
          takeProfitPercent: 75,
          adjustments: { ...defaultAdjustments }
        },
        {
          id: 'leg-2',
          name: `${symbol} ATM Put`,
          action: 'SELL',
          optionType: 'PE',
          strikeOffset: 'ATM',
          strikePrice: atmStrike,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(atmStrike, 'PE'),
          stopLossPercent: 25,
          takeProfitPercent: 75,
          adjustments: { ...defaultAdjustments }
        }
      ];
    } else if (presetName === 'SHORT_STRANGLE') {
      const ceStrike = calculateStrikeFromOffset('OTM2', 'CE');
      const peStrike = calculateStrikeFromOffset('OTM2', 'PE');
      newLegs = [
        {
          id: 'leg-1',
          name: `${symbol} OTM2 Call`,
          action: 'SELL',
          optionType: 'CE',
          strikeOffset: 'OTM2',
          strikePrice: ceStrike,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(ceStrike, 'CE'),
          stopLossPercent: 30,
          takeProfitPercent: 80,
          adjustments: { ...defaultAdjustments }
        },
        {
          id: 'leg-2',
          name: `${symbol} OTM2 Put`,
          action: 'SELL',
          optionType: 'PE',
          strikeOffset: 'OTM2',
          strikePrice: peStrike,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(peStrike, 'PE'),
          stopLossPercent: 30,
          takeProfitPercent: 80,
          adjustments: { ...defaultAdjustments }
        }
      ];
    } else if (presetName === 'IRON_CONDOR') {
      const sellCe = calculateStrikeFromOffset('OTM1', 'CE');
      const buyCe = calculateStrikeFromOffset('OTM3', 'CE');
      const sellPe = calculateStrikeFromOffset('OTM1', 'PE');
      const buyPe = calculateStrikeFromOffset('OTM3', 'PE');
      newLegs = [
        {
          id: 'leg-1',
          name: `Sell ${sellCe} CE`,
          action: 'SELL',
          optionType: 'CE',
          strikeOffset: 'OTM1',
          strikePrice: sellCe,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(sellCe, 'CE'),
          stopLossPercent: 30,
          adjustments: { ...defaultAdjustments }
        },
        {
          id: 'leg-2',
          name: `Buy ${buyCe} CE (Hedge)`,
          action: 'BUY',
          optionType: 'CE',
          strikeOffset: 'OTM3',
          strikePrice: buyCe,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(buyCe, 'CE'),
          adjustments: { ...defaultAdjustments, trailingSlEnabled: false }
        },
        {
          id: 'leg-3',
          name: `Sell ${sellPe} PE`,
          action: 'SELL',
          optionType: 'PE',
          strikeOffset: 'OTM1',
          strikePrice: sellPe,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(sellPe, 'PE'),
          stopLossPercent: 30,
          adjustments: { ...defaultAdjustments }
        },
        {
          id: 'leg-4',
          name: `Buy ${buyPe} PE (Hedge)`,
          action: 'BUY',
          optionType: 'PE',
          strikeOffset: 'OTM3',
          strikePrice: buyPe,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(buyPe, 'PE'),
          adjustments: { ...defaultAdjustments, trailingSlEnabled: false }
        }
      ];
    } else if (presetName === 'IRON_FLY') {
      const hedgeCe = calculateStrikeFromOffset('OTM3', 'CE');
      const hedgePe = calculateStrikeFromOffset('OTM3', 'PE');
      newLegs = [
        {
          id: 'leg-1',
          name: `Sell ATM ${atmStrike} CE`,
          action: 'SELL',
          optionType: 'CE',
          strikeOffset: 'ATM',
          strikePrice: atmStrike,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(atmStrike, 'CE'),
          stopLossPercent: 25,
          adjustments: { ...defaultAdjustments }
        },
        {
          id: 'leg-2',
          name: `Sell ATM ${atmStrike} PE`,
          action: 'SELL',
          optionType: 'PE',
          strikeOffset: 'ATM',
          strikePrice: atmStrike,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(atmStrike, 'PE'),
          stopLossPercent: 25,
          adjustments: { ...defaultAdjustments }
        },
        {
          id: 'leg-3',
          name: `Buy OTM ${hedgeCe} CE`,
          action: 'BUY',
          optionType: 'CE',
          strikeOffset: 'OTM3',
          strikePrice: hedgeCe,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(hedgeCe, 'CE'),
          adjustments: { ...defaultAdjustments, trailingSlEnabled: false }
        },
        {
          id: 'leg-4',
          name: `Buy OTM ${hedgePe} PE`,
          action: 'BUY',
          optionType: 'PE',
          strikeOffset: 'OTM3',
          strikePrice: hedgePe,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(hedgePe, 'PE'),
          adjustments: { ...defaultAdjustments, trailingSlEnabled: false }
        }
      ];
    }
    setLegs(newLegs);
  };

  const addLeg = () => {
    const newId = `leg-${Date.now()}`;
    const newLeg: OptionStrategyLeg = {
      id: newId,
      name: `${symbol} Leg ${legs.length + 1}`,
      action: 'SELL',
      optionType: 'CE',
      strikeOffset: 'OTM1',
      strikePrice: calculateStrikeFromOffset('OTM1', 'CE'),
      lotSize,
      lots: 1,
      entryPrice: estimatePremium(calculateStrikeFromOffset('OTM1', 'CE'), 'CE'),
      stopLossPercent: 25,
      adjustments: { ...defaultAdjustments }
    };
    setLegs([...legs, newLeg]);
  };

  const updateLeg = (id: string, updates: Partial<OptionStrategyLeg>) => {
    setLegs(legs.map((l) => {
      if (l.id !== id) return l;
      const updated = { ...l, ...updates };
      // If offset or option type changed, recalculate strike and estimated premium
      if (updates.strikeOffset || updates.optionType) {
        updated.strikePrice = calculateStrikeFromOffset(updated.strikeOffset, updated.optionType);
        updated.entryPrice = estimatePremium(updated.strikePrice, updated.optionType);
      }
      return updated;
    }));
  };

  const removeLeg = (id: string) => {
    if (legs.length <= 1) return;
    setLegs(legs.filter((l) => l.id !== id));
  };

  // Payoff Diagram calculations at Expiry
  const payoffData = useMemo(() => {
    if (legs.length === 0) return { points: [], maxProfit: 0, maxLoss: 0, breakevens: [], netCredit: 0 };

    const minRange = Math.round(currentSpot * 0.94);
    const maxRange = Math.round(currentSpot * 1.06);
    const step = 20;

    let netCredit = 0;
    legs.forEach((l) => {
      const lotMultiplier = l.lotSize * l.lots;
      if (l.action === 'SELL') {
        netCredit += l.entryPrice * lotMultiplier;
      } else {
        netCredit -= l.entryPrice * lotMultiplier;
      }
    });

    const points: Array<{ price: number; pnl: number }> = [];
    let maxProfit = -Infinity;
    let maxLoss = Infinity;

    for (let p = minRange; p <= maxRange; p += step) {
      let totalPnl = 0;
      legs.forEach((leg) => {
        const lotMult = leg.lotSize * leg.lots;
        let payoffAtExpiry = 0;
        if (leg.optionType === 'CE') {
          payoffAtExpiry = Math.max(0, p - leg.strikePrice);
        } else {
          payoffAtExpiry = Math.max(0, leg.strikePrice - p);
        }

        if (leg.action === 'BUY') {
          totalPnl += (payoffAtExpiry - leg.entryPrice) * lotMult;
        } else {
          totalPnl += (leg.entryPrice - payoffAtExpiry) * lotMult;
        }
      });

      points.push({ price: p, pnl: Math.round(totalPnl) });
      if (totalPnl > maxProfit) maxProfit = totalPnl;
      if (totalPnl < maxLoss) maxLoss = totalPnl;
    }

    // Find breakeven crossings
    const breakevens: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const curr = points[i];
      if ((prev.pnl <= 0 && curr.pnl >= 0) || (prev.pnl >= 0 && curr.pnl <= 0)) {
        breakevens.push(Math.round((prev.price + curr.price) / 2));
      }
    }

    return {
      points,
      maxProfit: Math.round(maxProfit),
      maxLoss: Math.round(maxLoss),
      breakevens,
      netCredit: Math.round(netCredit)
    };
  }, [legs, currentSpot]);

  const quickMargin = useMemo(() => {
    return calculateNseSpanMargin(legs, currentSpot, symbol);
  }, [legs, currentSpot, symbol]);

  const activeAdjustLeg = legs.find((l) => l.id === activeAdjustLegId);

  // SVG Payoff Chart dimensions
  const svgWidth = 600;
  const svgHeight = 200;
  const padding = { top: 20, right: 30, bottom: 30, left: 50 };

  const chartPoints = useMemo(() => {
    if (payoffData.points.length === 0) return { path: '', zeroY: 0, spotX: 0 };
    const minPnl = Math.min(...payoffData.points.map((p) => p.pnl), -1000);
    const maxPnl = Math.max(...payoffData.points.map((p) => p.pnl), 1000);
    const minPrice = payoffData.points[0].price;
    const maxPrice = payoffData.points[payoffData.points.length - 1].price;

    const scaleX = (price: number) =>
      padding.left + ((price - minPrice) / (maxPrice - minPrice)) * (svgWidth - padding.left - padding.right);

    const scaleY = (pnl: number) =>
      svgHeight - padding.bottom - ((pnl - minPnl) / (maxPnl - minPnl)) * (svgHeight - padding.top - padding.bottom);

    const pathD = payoffData.points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${scaleX(pt.price)} ${scaleY(pt.pnl)}`)
      .join(' ');

    const zeroY = scaleY(0);
    const spotX = scaleX(currentSpot);

    return { path: pathD, zeroY, spotX, scaleX, scaleY };
  }, [payoffData, currentSpot]);

  return (
    <div className="space-y-6">
      {/* Top Header Card */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="p-1 rounded-md bg-emerald-500/10 text-emerald-400 font-mono text-xs border border-emerald-500/20">
              {symbol}
            </span>
            <h2 className="text-lg font-semibold text-white">Multi-Leg Options Strategy Studio</h2>
          </div>
          <p className="text-xs text-neutral-400">
            Design multi-leg combinations with institutional adjustments (Wait-and-Trade, Re-entry, Trailing SL).
          </p>
        </div>

        {/* Quick Presets */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-neutral-400 font-medium mr-1">Presets:</span>
          <button
            onClick={() => applyPreset('SHORT_STRADDLE')}
            className="px-2.5 py-1 text-xs font-mono font-medium rounded-md bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700 transition-colors"
          >
            Short Straddle
          </button>
          <button
            onClick={() => applyPreset('SHORT_STRANGLE')}
            className="px-2.5 py-1 text-xs font-mono font-medium rounded-md bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700 transition-colors"
          >
            Strangle
          </button>
          <button
            onClick={() => applyPreset('IRON_FLY')}
            className="px-2.5 py-1 text-xs font-mono font-medium rounded-md bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700 transition-colors"
          >
            Iron Fly
          </button>
          <button
            onClick={() => applyPreset('IRON_CONDOR')}
            className="px-2.5 py-1 text-xs font-mono font-medium rounded-md bg-neutral-800 hover:bg-neutral-700 text-neutral-200 border border-neutral-700 transition-colors"
          >
            Iron Condor
          </button>
        </div>
      </div>

      {/* Payoff Geometry & Strategy Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* SVG Payoff Curve */}
        <div className="lg:col-span-2 p-5 bg-neutral-900 border border-neutral-800 rounded-xl flex flex-col justify-between">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-emerald-400" />
              <span className="text-sm font-semibold text-white">Expiry Payoff Profile</span>
            </div>
            <div className="text-xs text-neutral-400 font-mono">
              Current Spot: <span className="text-emerald-400 font-bold tabular-nums">₹{currentSpot.toLocaleString('en-IN')}</span>
            </div>
          </div>

          <div className="relative w-full h-[220px] bg-neutral-950/80 rounded-lg border border-neutral-800/80 p-2 overflow-hidden">
            <svg
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full h-full"
              preserveAspectRatio="none"
            >
              {/* Zero PnL Reference Line */}
              <line
                x1={padding.left}
                y1={chartPoints.zeroY}
                x2={svgWidth - padding.right}
                y2={chartPoints.zeroY}
                stroke="#374151"
                strokeWidth="1.5"
                strokeDasharray="4 4"
              />

              {/* Spot Price Vertical Line */}
              <line
                x1={chartPoints.spotX}
                y1={padding.top}
                x2={chartPoints.spotX}
                y2={svgHeight - padding.bottom}
                stroke="#10b981"
                strokeWidth="1.5"
                strokeDasharray="3 3"
              />

              {/* Breakeven Vertical Lines */}
              {payoffData.breakevens.map((be, idx) => (
                <line
                  key={idx}
                  x1={chartPoints.scaleX ? chartPoints.scaleX(be) : 0}
                  y1={padding.top}
                  x2={chartPoints.scaleX ? chartPoints.scaleX(be) : 0}
                  y2={svgHeight - padding.bottom}
                  stroke="#f59e0b"
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
              ))}

              {/* Payoff Curve Line */}
              <path
                d={chartPoints.path}
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>

            {/* In-chart Labels */}
            <div className="absolute top-3 left-4 flex items-center gap-3 text-[11px] font-mono">
              <span className="flex items-center gap-1 text-sky-400">
                <span className="w-2.5 h-0.5 bg-sky-400 inline-block"></span> Expiry Payoff
              </span>
              <span className="flex items-center gap-1 text-emerald-400">
                <span className="w-2.5 h-0.5 bg-emerald-400 inline-block"></span> Spot
              </span>
              <span className="flex items-center gap-1 text-amber-400">
                <span className="w-2.5 h-0.5 bg-amber-400 inline-block"></span> Breakevens
              </span>
            </div>
          </div>

          {/* Breakevens readout */}
          <div className="mt-3 flex flex-wrap items-center justify-between text-xs text-neutral-400 font-mono">
            <span>
              Breakevens: {payoffData.breakevens.length > 0 
                ? payoffData.breakevens.map((b) => `₹${b.toLocaleString('en-IN')}`).join(' | ') 
                : 'None'}
            </span>
            <span className="text-neutral-500 text-[11px]">Calculated at Expiry (T+0 Black-Scholes curve available in Greeks suite)</span>
          </div>
        </div>

        {/* Strategy Stat Metrics */}
        <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl flex flex-col justify-between space-y-4">
          <h3 className="text-sm font-semibold text-white">Position Geometry & Margin</h3>

          <div className="space-y-3">
            <div className="p-3 rounded-lg bg-neutral-950/60 border border-neutral-800 flex justify-between items-center">
              <span className="text-xs text-neutral-400">Net Premium Flow</span>
              <span className={`text-sm font-mono font-bold tabular-nums ${payoffData.netCredit >= 0 ? 'text-emerald-400' : 'text-crimson-400'}`}>
                {payoffData.netCredit >= 0 ? '+' : ''}₹{payoffData.netCredit.toLocaleString('en-IN')} {payoffData.netCredit >= 0 ? '(Credit)' : '(Debit)'}
              </span>
            </div>

            <div className="p-3 rounded-lg bg-neutral-950/60 border border-neutral-800 flex justify-between items-center">
              <span className="text-xs text-neutral-400">Max Theoretical Profit</span>
              <span className="text-sm font-mono font-bold text-emerald-400 tabular-nums">
                {payoffData.maxProfit > 1000000 ? 'Unlimited' : `₹${payoffData.maxProfit.toLocaleString('en-IN')}`}
              </span>
            </div>

            <div className="p-3 rounded-lg bg-neutral-950/60 border border-neutral-800 flex justify-between items-center">
              <span className="text-xs text-neutral-400">Max Theoretical Risk</span>
              <span className="text-sm font-mono font-bold text-rose-400 tabular-nums">
                {payoffData.maxLoss < -1000000 ? 'Undefined (SL Guarded)' : `₹${Math.abs(payoffData.maxLoss).toLocaleString('en-IN')}`}
              </span>
            </div>

            <div className="p-3 rounded-lg bg-neutral-950/60 border border-neutral-800 space-y-2">
              <div className="flex justify-between items-center">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-neutral-400">NSE Upfront Margin</span>
                  {quickMargin.hedgingBenefitPercent > 0 && (
                    <span className="px-1.5 py-0.2 rounded bg-sky-500/10 text-sky-400 border border-sky-500/20 text-[10px] font-bold">
                      {quickMargin.hedgingBenefitPercent}% Off
                    </span>
                  )}
                </div>
                <span className="text-sm font-mono font-bold text-emerald-400 tabular-nums">
                  ₹{quickMargin.totalUpfrontMargin.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="flex justify-between text-[11px] font-mono text-neutral-500 border-t border-neutral-800/60 pt-1">
                <span>SPAN: ₹{quickMargin.portfolioSpanMargin.toLocaleString('en-IN')}</span>
                <span>ELM: ₹{quickMargin.portfolioExposureMargin.toLocaleString('en-IN')}</span>
              </div>
              {onOpenMarginCalculator && (
                <button
                  type="button"
                  onClick={onOpenMarginCalculator}
                  className="w-full text-center text-[10px] font-mono text-sky-400 hover:text-sky-300 flex items-center justify-center gap-1 pt-1 border-t border-neutral-800/60 transition-colors"
                >
                  <Calculator className="w-3 h-3" />
                  <span>Open Full Margin Calculator &amp; Stress Test</span>
                </button>
              )}
            </div>
          </div>

          {/* Multi-Timeframe Windows & Range Selector (Stockmock/AlgoTest Parity) */}
          <div className="space-y-3 pt-2 border-t border-neutral-800">
            {/* Timeframe Window Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider">Timeframe Window</span>
                <span className="text-[10px] font-mono text-emerald-400 font-semibold px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20">
                  {selectedTimeframe}
                </span>
              </div>
              <div className="grid grid-cols-7 gap-1">
                {(['5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const).map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setSelectedTimeframe(tf)}
                    className={`py-1 text-center font-mono text-[11px] rounded transition-all ${
                      selectedTimeframe === tf
                        ? 'bg-emerald-600 text-white font-bold shadow-sm'
                        : 'bg-neutral-800/80 text-neutral-300 hover:bg-neutral-700'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>

            {/* Backtest Range / Horizon */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider">Historical Horizon</span>
                <span className="text-[10px] font-mono text-sky-400 font-semibold px-1.5 py-0.5 rounded bg-sky-500/10 border border-sky-500/20">
                  {selectedRange}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {(['1wk', '1mo', '3mo', '6mo', '1y', '2y', '3y', '5y'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setSelectedRange(r)}
                    className={`py-1 text-center font-mono text-[11px] rounded transition-all ${
                      selectedRange === r
                        ? 'bg-sky-600 text-white font-bold shadow-sm'
                        : 'bg-neutral-800/80 text-neutral-300 hover:bg-neutral-700'
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            {/* Simulation Engine Toggle */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-mono text-neutral-400 uppercase tracking-wider">Simulation Engine</span>
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-neutral-950 rounded-lg border border-neutral-800">
                <button
                  type="button"
                  onClick={() => setSimulationMode('instant')}
                  className={`py-1 px-2 text-center text-[11px] font-medium rounded transition-all ${
                    simulationMode === 'instant'
                      ? 'bg-neutral-800 text-white shadow-sm'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  ⚡ Instant Matrix
                </button>
                <button
                  type="button"
                  onClick={() => setSimulationMode('tick')}
                  className={`py-1 px-2 text-center text-[11px] font-medium rounded transition-all ${
                    simulationMode === 'tick'
                      ? 'bg-emerald-600 text-white font-bold shadow-sm'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  ⏱️ Tick-by-Tick Replay
                </button>
              </div>
            </div>
          </div>

          {/* Action Trigger Buttons */}
          <div className="pt-2 space-y-2">
            <button
              onClick={() => onRunBacktest(legs, selectedTimeframe, selectedRange, simulationMode)}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg transition-colors shadow-sm"
            >
              <Play className="w-4 h-4 fill-white" />
              {simulationMode === 'tick' ? `Launch ${selectedTimeframe} Tick Simulation` : `Run ${selectedTimeframe} Backtest & Heatmap`}
            </button>
            {onSaveStrategy && (
              <button
                onClick={() => onSaveStrategy(legs)}
                className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium rounded-lg border border-neutral-700 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                Save as Strategy
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Legs Construction Table */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">Strategy Legs ({legs.length})</h3>
          </div>
          <button
            onClick={addLeg}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-200 rounded-lg border border-neutral-700 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Leg
          </button>
        </div>

        <div className="overflow-x-auto border border-neutral-800 rounded-lg">
          <table className="w-full text-xs text-left">
            <thead className="bg-neutral-950/80 text-neutral-400 font-mono uppercase tracking-wider border-b border-neutral-800">
              <tr>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Strike Offset</th>
                <th className="px-4 py-3">Strike (₹)</th>
                <th className="px-4 py-3">Lots ⇄ Qty</th>
                <th className="px-4 py-3">Premium (₹)</th>
                <th className="px-4 py-3">Stop Loss</th>
                <th className="px-4 py-3">Take Profit</th>
                <th className="px-4 py-3">Adjustments</th>
                <th className="px-4 py-3 text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/80">
              {legs.map((leg) => {
                const activeAdjustmentCount = 
                  (leg.adjustments?.waitAndTradeEnabled ? 1 : 0) +
                  (leg.adjustments?.trailingSlEnabled ? 1 : 0) +
                  (leg.adjustments?.reEntryEnabled ? 1 : 0);
                const currentLotMultiplier = leg.lotSize || lotSize || 65;
                const totalUnits = leg.lots * currentLotMultiplier;

                return (
                  <tr key={leg.id} className="hover:bg-neutral-800/40 transition-colors">
                    {/* Action BUY / SELL */}
                    <td className="px-4 py-3">
                      <button
                        onClick={() => updateLeg(leg.id, { action: leg.action === 'BUY' ? 'SELL' : 'BUY' })}
                        className={`px-2 py-1 font-mono font-bold rounded-md text-[11px] border ${
                          leg.action === 'BUY'
                            ? 'bg-sky-500/10 text-sky-400 border-sky-500/30'
                            : 'bg-rose-500/10 text-rose-400 border-rose-500/30'
                        }`}
                      >
                        {leg.action}
                      </button>
                    </td>

                    {/* Type CE / PE */}
                    <td className="px-4 py-3">
                      <button
                        onClick={() => updateLeg(leg.id, { optionType: leg.optionType === 'CE' ? 'PE' : 'CE' })}
                        className={`px-2 py-1 font-mono font-bold rounded-md text-[11px] border ${
                          leg.optionType === 'CE'
                            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                            : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                        }`}
                      >
                        {leg.optionType}
                      </button>
                    </td>

                    {/* Strike Offset */}
                    <td className="px-4 py-3">
                      <select
                        value={leg.strikeOffset}
                        onChange={(e) => updateLeg(leg.id, { strikeOffset: e.target.value as any })}
                        className="bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1 text-xs text-neutral-200 font-mono focus:outline-none focus:border-emerald-500"
                      >
                        <option value="ITM3">ITM 3</option>
                        <option value="ITM2">ITM 2</option>
                        <option value="ITM1">ITM 1</option>
                        <option value="ATM">ATM (At The Money)</option>
                        <option value="OTM1">OTM 1</option>
                        <option value="OTM2">OTM 2</option>
                        <option value="OTM3">OTM 3</option>
                        <option value="OTM4">OTM 4</option>
                        <option value="OTM5">OTM 5</option>
                      </select>
                    </td>

                    {/* Calculated Strike */}
                    <td className="px-4 py-3 font-mono font-medium text-neutral-200 tabular-nums">
                      ₹{leg.strikePrice.toLocaleString('en-IN')}
                    </td>

                    {/* Dual Lots ⇄ Quantity Sizing */}
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <div className="flex items-center" title="Input Lots">
                          <input
                            type="number"
                            min={1}
                            max={100}
                            value={leg.lots}
                            onChange={(e) => updateLeg(leg.id, { lots: Math.max(1, Number(e.target.value) || 1) })}
                            className="w-12 bg-neutral-900 border border-neutral-700 rounded px-1 py-1 text-xs text-neutral-200 font-mono tabular-nums text-center focus:outline-none focus:border-emerald-500"
                          />
                          <span className="ml-1 text-[10px] text-neutral-400 font-mono font-semibold">L</span>
                        </div>
                        <span className="text-neutral-600 text-xs">⇄</span>
                        <div className="flex items-center" title="Input Total Quantity (Units)">
                          <input
                            type="number"
                            min={currentLotMultiplier}
                            step={currentLotMultiplier}
                            value={totalUnits}
                            onChange={(e) => {
                              const newQty = Math.max(1, Number(e.target.value) || currentLotMultiplier);
                              const newLots = Math.max(1, Math.round(newQty / currentLotMultiplier));
                              updateLeg(leg.id, { lots: newLots });
                            }}
                            className="w-16 bg-neutral-900 border border-neutral-700 rounded px-1.5 py-1 text-xs text-emerald-400 font-mono tabular-nums text-center focus:outline-none focus:border-emerald-500"
                          />
                          <span className="ml-1 text-[10px] text-neutral-400 font-mono font-semibold">Q</span>
                        </div>
                      </div>
                      <div className="text-[10px] text-neutral-500 font-mono mt-0.5 whitespace-nowrap">
                        1L = {currentLotMultiplier} units (NSE)
                      </div>
                    </td>

                    {/* Premium */}
                    <td className="px-4 py-3 font-mono text-neutral-300 tabular-nums">
                      ₹{leg.entryPrice}
                    </td>

                    {/* Stop Loss % */}
                    <td className="px-4 py-3">
                      <div className="relative w-20">
                        <input
                          type="number"
                          value={leg.stopLossPercent || ''}
                          placeholder="SL %"
                          onChange={(e) => updateLeg(leg.id, { stopLossPercent: Number(e.target.value) || undefined })}
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1 text-xs text-neutral-200 font-mono tabular-nums focus:outline-none focus:border-rose-500"
                        />
                      </div>
                    </td>

                    {/* Take Profit % */}
                    <td className="px-4 py-3">
                      <div className="relative w-20">
                        <input
                          type="number"
                          value={leg.takeProfitPercent || ''}
                          placeholder="TP %"
                          onChange={(e) => updateLeg(leg.id, { takeProfitPercent: Number(e.target.value) || undefined })}
                          className="w-full bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1 text-xs text-neutral-200 font-mono tabular-nums focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </td>

                    {/* Institutional Adjustments Button */}
                    <td className="px-4 py-3">
                      <button
                        onClick={() => setActiveAdjustLegId(leg.id)}
                        className={`flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono rounded-md border transition-colors ${
                          activeAdjustmentCount > 0
                            ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                            : 'bg-neutral-800 text-neutral-400 border-neutral-700 hover:text-white'
                        }`}
                      >
                        <Settings2 className="w-3.5 h-3.5" />
                        <span>Rules ({activeAdjustmentCount})</span>
                      </button>
                    </td>

                    {/* Delete Leg */}
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => removeLeg(leg.id)}
                        disabled={legs.length <= 1}
                        className="p-1.5 text-neutral-500 hover:text-rose-400 disabled:opacity-30 disabled:hover:text-neutral-500 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Adjustments Modal */}
      {activeAdjustLeg && (
        <LegAdjustmentsConfig
          isOpen={true}
          legName={activeAdjustLeg.name}
          rule={activeAdjustLeg.adjustments || defaultAdjustments}
          onClose={() => setActiveAdjustLegId(null)}
          onChange={(newRule) => updateLeg(activeAdjustLeg.id, { adjustments: newRule })}
        />
      )}
    </div>
  );
};
