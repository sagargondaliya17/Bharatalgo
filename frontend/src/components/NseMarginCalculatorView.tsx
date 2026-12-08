import React, { useState, useMemo } from 'react';
import type { OptionStrategyLeg, StrikeOffset } from '../core/optionsAdjustmentEngine';
import {
  calculateNseSpanMargin,
  getNseMarginRates,
  type NseMarginCalculationResult
} from '../core/nseSpanMarginCalculator';
import {
  Calculator, ShieldCheck, TrendingDown, ArrowDownRight, ArrowUpRight,
  Sparkles, AlertCircle, Layers, CheckCircle2, ChevronRight, BarChart3,
  Percent, Plus, Trash2, ArrowRight, Info
} from 'lucide-react';

interface NseMarginCalculatorViewProps {
  currentSpot: number;
  symbol: string;
  initialLegs?: OptionStrategyLeg[];
  onApplyToBuilder?: (legs: OptionStrategyLeg[]) => void;
  onSaveStrategy?: (legs: OptionStrategyLeg[]) => void;
}

import { getOfficialNseLotSize } from '../core/calculations';

export const NseMarginCalculatorView: React.FC<NseMarginCalculatorViewProps> = ({
  currentSpot = 0,
  symbol = 'NIFTY',
  initialLegs,
  onApplyToBuilder,
  onSaveStrategy
}) => {
  const strikeInterval = symbol === 'BANKNIFTY' ? 100 : 50;
  const atmStrike = Math.round(currentSpot / strikeInterval) * strikeInterval;
  const lotSize = getOfficialNseLotSize(symbol, 'FNO');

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
      default: return atmStrike;
    }
  };

  const estimatePremium = (strike: number, type: 'CE' | 'PE'): number => {
    const diff = type === 'CE' ? currentSpot - strike : strike - currentSpot;
    const intrinsic = Math.max(0, diff);
    const timeValue = Math.max(25, 120 - Math.abs(currentSpot - strike) * 0.15);
    return Math.round((intrinsic + timeValue) * 10) / 10;
  };

  // State for active legs inside the calculator
  const [legs, setLegs] = useState<OptionStrategyLeg[]>(() => {
    if (initialLegs && initialLegs.length > 0) return initialLegs;
    // Default preset: Iron Condor to immediately showcase NSE spread margin benefits
    const sellCe = atmStrike + strikeInterval;
    const buyCe = atmStrike + strikeInterval * 3;
    const sellPe = atmStrike - strikeInterval;
    const buyPe = atmStrike - strikeInterval * 3;
    return [
      {
        id: 'leg-1',
        name: `Sell ${sellCe} CE`,
        action: 'SELL',
        optionType: 'CE',
        strikeOffset: 'OTM1',
        strikePrice: sellCe,
        lotSize,
        lots: 2,
        entryPrice: estimatePremium(sellCe, 'CE')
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
        entryPrice: estimatePremium(buyCe, 'CE')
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
        entryPrice: estimatePremium(sellPe, 'PE')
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
        entryPrice: estimatePremium(buyPe, 'PE')
      }
    ];
  });

  const [activePreset, setActivePreset] = useState<string>('IRON_CONDOR');

  // Compute live NSE SPAN margin result
  const marginResult: NseMarginCalculationResult = useMemo(() => {
    return calculateNseSpanMargin(legs, currentSpot, symbol);
  }, [legs, currentSpot, symbol]);

  const marginRates = getNseMarginRates(symbol);

  // Strategy Presets handler
  const applyPreset = (presetName: string) => {
    setActivePreset(presetName);
    let newLegs: OptionStrategyLeg[] = [];

    if (presetName === 'IRON_CONDOR') {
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
          entryPrice: estimatePremium(sellCe, 'CE')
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
          entryPrice: estimatePremium(buyCe, 'CE')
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
          entryPrice: estimatePremium(sellPe, 'PE')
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
          entryPrice: estimatePremium(buyPe, 'PE')
        }
      ];
    } else if (presetName === 'SHORT_STRADDLE') {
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
          entryPrice: estimatePremium(atmStrike, 'CE')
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
          entryPrice: estimatePremium(atmStrike, 'PE')
        }
      ];
    } else if (presetName === 'BULL_CALL_SPREAD') {
      const sellCe = calculateStrikeFromOffset('OTM2', 'CE');
      newLegs = [
        {
          id: 'leg-1',
          name: `Buy ATM ${atmStrike} CE`,
          action: 'BUY',
          optionType: 'CE',
          strikeOffset: 'ATM',
          strikePrice: atmStrike,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(atmStrike, 'CE')
        },
        {
          id: 'leg-2',
          name: `Sell OTM ${sellCe} CE`,
          action: 'SELL',
          optionType: 'CE',
          strikeOffset: 'OTM2',
          strikePrice: sellCe,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(sellCe, 'CE')
        }
      ];
    } else if (presetName === 'BEAR_PUT_SPREAD') {
      const sellPe = calculateStrikeFromOffset('OTM2', 'PE');
      newLegs = [
        {
          id: 'leg-1',
          name: `Buy ATM ${atmStrike} PE`,
          action: 'BUY',
          optionType: 'PE',
          strikeOffset: 'ATM',
          strikePrice: atmStrike,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(atmStrike, 'PE')
        },
        {
          id: 'leg-2',
          name: `Sell OTM ${sellPe} PE`,
          action: 'SELL',
          optionType: 'PE',
          strikeOffset: 'OTM2',
          strikePrice: sellPe,
          lotSize,
          lots: 2,
          entryPrice: estimatePremium(sellPe, 'PE')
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
          entryPrice: estimatePremium(atmStrike, 'CE')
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
          entryPrice: estimatePremium(atmStrike, 'PE')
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
          entryPrice: estimatePremium(hedgeCe, 'CE')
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
          entryPrice: estimatePremium(hedgePe, 'PE')
        }
      ];
    }
    setLegs(newLegs);
  };

  const updateLegLots = (lots: number) => {
    const validLots = Math.max(1, Math.min(50, lots));
    setLegs(legs.map((l) => ({ ...l, lots: validLots })));
  };

  const removeLeg = (id: string) => {
    if (legs.length <= 1) return;
    setLegs(legs.filter((l) => l.id !== id));
  };

  const addHedgeWing = (type: 'CE' | 'PE') => {
    const offset: StrikeOffset = 'OTM3';
    const strike = calculateStrikeFromOffset(offset, type);
    const newLeg: OptionStrategyLeg = {
      id: `hedge-${Date.now()}`,
      name: `Buy ${strike} ${type} (Hedge)`,
      action: 'BUY',
      optionType: type,
      strikeOffset: offset,
      strikePrice: strike,
      lotSize,
      lots: legs[0]?.lots || 2,
      entryPrice: estimatePremium(strike, type)
    };
    setLegs([...legs, newLeg]);
  };

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="bg-[#0B1220] border border-neutral-800 rounded-2xl p-6">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 font-mono text-xs border border-emerald-500/30 font-semibold flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" />
                NSE SPAN &amp; EXPOSURE ENGINE
              </span>
              <span className="px-2 py-0.5 rounded bg-neutral-800 text-neutral-300 font-mono text-xs border border-neutral-700">
                SEBI Cross-Margining Circular Parity
              </span>
            </div>
            <h1 className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
              <Calculator className="w-5 h-5 text-emerald-400" />
              Upfront Multi-Leg Margin Requirement Calculator
            </h1>
            <p className="text-xs text-neutral-400 mt-1 max-w-2xl">
              Calculates real-time exchange upfront margin (SPAN Margin + Exposure Margin / ELM) with automated multi-leg spread relief and calendar/straddle offsets compliant with NSE Clearing House standards.
            </p>
          </div>

          {/* Quick Presets Strip */}
          <div className="flex flex-wrap items-center gap-2 bg-neutral-900/90 p-2 rounded-xl border border-neutral-800">
            <span className="text-xs text-neutral-400 font-medium px-1">Presets:</span>
            {[
              { id: 'IRON_CONDOR', label: 'Iron Condor' },
              { id: 'IRON_FLY', label: 'Iron Fly' },
              { id: 'SHORT_STRADDLE', label: 'Short Straddle' },
              { id: 'BULL_CALL_SPREAD', label: 'Bull Call Spread' },
              { id: 'BEAR_PUT_SPREAD', label: 'Bear Put Spread' }
            ].map((p) => (
              <button
                key={p.id}
                onClick={() => applyPreset(p.id)}
                className={`px-2.5 py-1 text-xs font-mono rounded-lg transition-all ${
                  activePreset === p.id
                    ? 'bg-emerald-600 text-white font-bold shadow-sm'
                    : 'bg-neutral-800 text-neutral-300 hover:bg-neutral-700'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Hero Metric Cards Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total Upfront Margin */}
        <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-2xl relative overflow-hidden group hover:border-emerald-500/40 transition-all">
          <div className="flex items-center justify-between text-xs font-mono text-neutral-400 mb-2">
            <span>TOTAL UPFRONT MARGIN</span>
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[10px] font-bold">
              NSE BLOCKED
            </span>
          </div>
          <div className="text-2xl font-bold font-mono text-emerald-400 tabular-nums">
            ₹{marginResult.totalUpfrontMargin.toLocaleString('en-IN')}
          </div>
          <div className="mt-2 text-xs font-mono text-neutral-400 flex items-center justify-between border-t border-neutral-800/80 pt-2">
            <span>SPAN: ₹{marginResult.portfolioSpanMargin.toLocaleString('en-IN')}</span>
            <span>Exposure: ₹{marginResult.portfolioExposureMargin.toLocaleString('en-IN')}</span>
          </div>
        </div>

        {/* Spread / Hedging Benefit */}
        <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-2xl relative overflow-hidden group hover:border-sky-500/40 transition-all">
          <div className="flex items-center justify-between text-xs font-mono text-neutral-400 mb-2">
            <span>HEDGING BENEFIT SAVED</span>
            <span className="px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-400 border border-sky-500/20 text-[10px] font-bold">
              {marginResult.hedgingBenefitPercent}% RELIEF
            </span>
          </div>
          <div className="text-2xl font-bold font-mono text-sky-400 tabular-nums">
            ₹{marginResult.hedgingBenefitAmount.toLocaleString('en-IN')}
          </div>
          <div className="mt-2 text-xs font-mono text-neutral-400 flex items-center justify-between border-t border-neutral-800/80 pt-2">
            <span>Gross Standalone:</span>
            <span className="line-through text-neutral-500">₹{marginResult.grossStandaloneMargin.toLocaleString('en-IN')}</span>
          </div>
        </div>

        {/* Premium Flow */}
        <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-2xl relative overflow-hidden group hover:border-amber-500/40 transition-all">
          <div className="flex items-center justify-between text-xs font-mono text-neutral-400 mb-2">
            <span>PREMIUM CASH FLOW</span>
            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
              marginResult.isNetCredit 
                ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' 
                : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
            }`}>
              {marginResult.isNetCredit ? 'NET CREDIT' : 'NET DEBIT'}
            </span>
          </div>
          <div className={`text-2xl font-bold font-mono tabular-nums ${
            marginResult.isNetCredit ? 'text-emerald-400' : 'text-rose-400'
          }`}>
            {marginResult.isNetCredit ? '+' : ''}₹{marginResult.premiumFlow.toLocaleString('en-IN')}
          </div>
          <div className="mt-2 text-xs font-mono text-neutral-400 flex items-center justify-between border-t border-neutral-800/80 pt-2">
            <span>Settlement:</span>
            <span>{marginResult.isNetCredit ? 'Credited on T+1' : 'Debited on Entry'}</span>
          </div>
        </div>

        {/* Capital Leverage & ROM */}
        <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-2xl relative overflow-hidden group hover:border-purple-500/40 transition-all">
          <div className="flex items-center justify-between text-xs font-mono text-neutral-400 mb-2">
            <span>CAPITAL LEVERAGE</span>
            <span className="px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-400 border border-purple-500/20 text-[10px] font-bold">
              ROM: {marginResult.returnOnMarginPotential}%
            </span>
          </div>
          <div className="text-2xl font-bold font-mono text-purple-400 tabular-nums">
            {marginResult.leverageMultiplier}x
          </div>
          <div className="mt-2 text-xs font-mono text-neutral-400 flex items-center justify-between border-t border-neutral-800/80 pt-2">
            <span>Notional Contract:</span>
            <span className="text-neutral-300 font-semibold">₹{(marginResult.totalNotionalValue / 100000).toFixed(2)} Lakh</span>
          </div>
        </div>
      </div>

      {/* Visual Margin Efficiency Bar */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-3">
        <div className="flex flex-wrap items-center justify-between text-xs font-mono">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-emerald-400" />
            <span className="font-semibold text-white">NSE Margin Optimization &amp; Spread Offset</span>
          </div>
          <div className="text-neutral-400">
            Current {symbol} Spot: <span className="text-emerald-400 font-bold tabular-nums">₹{currentSpot.toLocaleString('en-IN')}</span> | Rate: SPAN {(marginRates.spanRate * 100).toFixed(1)}% + ELM {(marginRates.exposureRate * 100).toFixed(1)}%
          </div>
        </div>

        <div className="w-full h-4 bg-neutral-950 rounded-full overflow-hidden flex border border-neutral-800">
          <div
            style={{ width: `${Math.min(100, Math.max(10, (marginResult.portfolioSpanMargin / Math.max(1, marginResult.grossStandaloneMargin)) * 100))}%` }}
            className="bg-emerald-500 h-full transition-all"
            title={`Portfolio SPAN Margin: ₹${marginResult.portfolioSpanMargin.toLocaleString('en-IN')}`}
          />
          <div
            style={{ width: `${Math.min(100, Math.max(5, (marginResult.portfolioExposureMargin / Math.max(1, marginResult.grossStandaloneMargin)) * 100))}%` }}
            className="bg-teal-500 h-full transition-all"
            title={`Exposure Margin: ₹${marginResult.portfolioExposureMargin.toLocaleString('en-IN')}`}
          />
          <div
            style={{ width: `${marginResult.hedgingBenefitPercent}%` }}
            className="bg-sky-500/40 h-full border-l border-sky-400/40 transition-all"
            title={`Spread Relief Saved: ₹${marginResult.hedgingBenefitAmount.toLocaleString('en-IN')}`}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between text-[11px] font-mono text-neutral-400 pt-1">
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></span>
              SPAN Margin: ₹{marginResult.portfolioSpanMargin.toLocaleString('en-IN')}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-teal-500 inline-block"></span>
              Exposure Margin: ₹{marginResult.portfolioExposureMargin.toLocaleString('en-IN')}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-sky-500/60 inline-block"></span>
              Hedging Benefit: ₹{marginResult.hedgingBenefitAmount.toLocaleString('en-IN')} ({marginResult.hedgingBenefitPercent}%)
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-neutral-400">Total Lot Multiplier:</span>
            <div className="flex items-center gap-1 bg-neutral-950 px-2 py-0.5 rounded border border-neutral-800">
              {[1, 2, 5, 10].map((lot) => (
                <button
                  key={lot}
                  onClick={() => updateLegLots(lot)}
                  className={`px-1.5 py-0.5 text-[10px] rounded ${
                    legs[0]?.lots === lot ? 'bg-emerald-600 text-white font-bold' : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  {lot}x
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Itemized Leg-by-Leg Margin Breakdown Table */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-white">Itemized Leg-by-Leg NSE SPAN Breakdown</h3>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => addHedgeWing('CE')}
              className="flex items-center gap-1 px-2.5 py-1 text-xs font-mono rounded-md bg-neutral-800 hover:bg-neutral-700 text-neutral-300 border border-neutral-700 transition-colors"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-400" />
              <span>Add Call Hedge</span>
            </button>
            <button
              onClick={() => addHedgeWing('PE')}
              className="flex items-center gap-1 px-2.5 py-1 text-xs font-mono rounded-md bg-neutral-800 hover:bg-neutral-700 text-neutral-300 border border-neutral-700 transition-colors"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-400" />
              <span>Add Put Hedge</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-neutral-400 bg-neutral-950/60">
                <th className="px-3 py-2.5 font-medium">Leg / Contract</th>
                <th className="px-3 py-2.5 font-medium">Action</th>
                <th className="px-3 py-2.5 font-medium">Qty (Lots)</th>
                <th className="px-3 py-2.5 font-medium">Strike</th>
                <th className="px-3 py-2.5 font-medium">Premium</th>
                <th className="px-3 py-2.5 font-medium">Standalone (Naked)</th>
                <th className="px-3 py-2.5 font-medium text-emerald-400">Hedged SPAN</th>
                <th className="px-3 py-2.5 font-medium text-teal-400">Exposure</th>
                <th className="px-3 py-2.5 font-medium text-sky-400">Relief Saved</th>
                <th className="px-3 py-2.5 font-medium">Hedge Role</th>
                <th className="px-3 py-2.5 font-medium text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/60">
              {marginResult.legs.map((leg) => {
                const isShort = leg.action === 'SELL';
                return (
                  <tr key={leg.legId} className="hover:bg-neutral-800/30 transition-colors">
                    <td className="px-3 py-3 font-medium text-white">
                      {leg.legName}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        isShort ? 'bg-rose-500/10 text-rose-400 border border-rose-500/30' : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                      }`}>
                        {leg.action} {leg.optionType}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-neutral-300">
                      {leg.totalQuantity} ({leg.lots}L)
                    </td>
                    <td className="px-3 py-3 text-neutral-200">
                      ₹{leg.strike.toLocaleString('en-IN')}
                    </td>
                    <td className="px-3 py-3 text-neutral-300">
                      ₹{leg.premiumAmount.toLocaleString('en-IN')}
                    </td>
                    <td className="px-3 py-3 text-neutral-400">
                      {isShort ? `₹${leg.standaloneTotalMargin.toLocaleString('en-IN')}` : `₹${leg.premiumAmount.toLocaleString('en-IN')}`}
                    </td>
                    <td className="px-3 py-3 text-emerald-400 font-bold">
                      {isShort ? `₹${leg.hedgedSpanMargin.toLocaleString('en-IN')}` : '₹0'}
                    </td>
                    <td className="px-3 py-3 text-teal-400 font-bold">
                      {isShort ? `₹${leg.hedgedExposureMargin.toLocaleString('en-IN')}` : '₹0'}
                    </td>
                    <td className="px-3 py-3 font-bold text-sky-400">
                      {leg.marginBenefit > 0 ? `-₹${leg.marginBenefit.toLocaleString('en-IN')}` : '—'}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        leg.hedgeRole === 'HEDGED_SHORT' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30' :
                        leg.hedgeRole === 'HEDGE_WING' ? 'bg-sky-500/10 text-sky-400 border border-sky-500/30' :
                        leg.hedgeRole === 'LONG_PREMIUM' ? 'bg-teal-500/10 text-teal-400 border border-teal-500/30' :
                        'bg-rose-500/10 text-rose-400 border border-rose-500/30'
                      }`}>
                        {leg.hedgeRole.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right">
                      <button
                        onClick={() => removeLeg(leg.legId)}
                        disabled={legs.length <= 1}
                        className="p-1 text-neutral-500 hover:text-rose-400 disabled:opacity-20 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-neutral-700 bg-neutral-950 font-bold text-neutral-200">
                <td colSpan={5} className="px-3 py-3 text-right text-xs uppercase tracking-wider text-neutral-400">
                  Total Upfront Margin Required:
                </td>
                <td className="px-3 py-3 text-neutral-400 line-through text-xs">
                  ₹{marginResult.grossStandaloneMargin.toLocaleString('en-IN')}
                </td>
                <td className="px-3 py-3 text-emerald-400 text-xs">
                  ₹{marginResult.portfolioSpanMargin.toLocaleString('en-IN')}
                </td>
                <td className="px-3 py-3 text-teal-400 text-xs">
                  ₹{marginResult.portfolioExposureMargin.toLocaleString('en-IN')}
                </td>
                <td className="px-3 py-3 text-sky-400 text-xs">
                  -₹{marginResult.hedgingBenefitAmount.toLocaleString('en-IN')}
                </td>
                <td colSpan={2} className="px-3 py-3 text-right text-emerald-400 text-sm">
                  ₹{marginResult.totalUpfrontMargin.toLocaleString('en-IN')}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Stress / What-if Scenarios Grid */}
      <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-xl space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-400" />
            <h3 className="text-sm font-semibold text-white">Stress Test &amp; Market Volatility Margin Buffers</h3>
          </div>
          <span className="text-xs text-neutral-400 font-mono">
            NSE Price Scan Range (PSR) Shock Testing
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {marginResult.stressScenarios.map((scen, idx) => {
            const isNegative = scen.marginDiff < 0;
            return (
              <div key={idx} className="p-4 bg-neutral-950/70 border border-neutral-800 rounded-xl space-y-2">
                <div className="flex items-center justify-between text-xs font-mono font-bold text-white">
                  <span>{scen.scenarioName}</span>
                </div>
                <p className="text-[11px] text-neutral-400 leading-relaxed min-h-[32px]">
                  {scen.description}
                </p>
                <div className="space-y-1 text-xs font-mono pt-2 border-t border-neutral-800">
                  <div className="flex justify-between text-neutral-400">
                    <span>Simulated Spot:</span>
                    <span className="text-white font-semibold">₹{scen.simulatedSpot.toLocaleString('en-IN')}</span>
                  </div>
                  <div className="flex justify-between text-neutral-400">
                    <span>Estimated Margin:</span>
                    <span className="text-emerald-400 font-bold">₹{scen.estimatedMargin.toLocaleString('en-IN')}</span>
                  </div>
                  <div className="flex justify-between text-neutral-400">
                    <span>Buffer Required:</span>
                    <span className={`font-semibold ${scen.marginDiff === 0 ? 'text-neutral-400' : isNegative ? 'text-emerald-400' : 'text-amber-400'}`}>
                      {scen.marginDiff > 0 ? `+₹${scen.marginDiff.toLocaleString('en-IN')}` : scen.marginDiff < 0 ? `-₹${Math.abs(scen.marginDiff).toLocaleString('en-IN')}` : '₹0'}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Regulatory Rule Explainer & Action Footer */}
      <div className="p-5 bg-[#0D1526] border border-sky-900/40 rounded-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <Info className="w-5 h-5 text-sky-400 shrink-0 mt-0.5" />
          <div className="text-xs text-neutral-300 space-y-1">
            <span className="font-semibold text-white">SEBI Peak Margin &amp; Execution Sequence Rule:</span>
            <p className="text-neutral-400 leading-relaxed">
              To guarantee that your broker applies the spread margin relief upfront (blocking only <span className="text-emerald-400 font-semibold font-mono">₹{marginResult.totalUpfrontMargin.toLocaleString('en-IN')}</span> instead of <span className="text-rose-400 font-semibold font-mono">₹{marginResult.grossStandaloneMargin.toLocaleString('en-IN')}</span>), always execute the <span className="text-sky-300 font-semibold">BUY hedge legs first</span> before placing the SELL legs.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onApplyToBuilder && (
            <button
              onClick={() => onApplyToBuilder(legs)}
              className="flex items-center gap-1.5 px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-semibold rounded-lg border border-neutral-700 transition-colors"
            >
              <span>Apply to Strategy Builder</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}

          {onSaveStrategy && (
            <button
              onClick={() => onSaveStrategy(legs)}
              className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg transition-colors shadow-sm"
            >
              <Sparkles className="w-3.5 h-3.5 text-sky-300" />
              <span>Save as Strategy</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
