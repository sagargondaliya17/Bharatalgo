import React, { useState } from 'react';
import { useTrading } from '../context/TradingContext';
import {
  MarketSegment,
  Strategy,
  IndicatorConfig,
  RuleCondition,
  StrategyType,
  StrategyOptionLeg,
  OrbBreakoutConfig,
  StrategyAdjustmentRule,
  ExpiryType,
  StrikeSelectionType,
  ProductType,
} from '../types/trading';
import { LOT_SIZES, getTierCapabilities, getOfficialNseLotSize, calculateQuantityAndLots } from '../core/calculations';
import { Rupee } from './Currency';
import {
  Sparkles,
  Play,
  Save,
  Sliders,
  CheckCircle,
  Plus,
  Trash2,
  BarChart2,
  Lock,
  Crown,
  Pencil,
  AlertCircle,
  X,
  Cpu,
  ArrowRightLeft,
  Info,
  Layers,
  Repeat,
  Clock,
  Target,
  ShieldAlert,
  TrendingUp,
  Compass,
  Zap,
} from 'lucide-react';

interface StrategyBuilderProps {
  onRunBacktest: (strat: Strategy) => void;
  onDeployBot: (stratId: string) => void;
  onDeployLive?: (strat: Strategy) => void;
}

export const StrategyBuilderView: React.FC<StrategyBuilderProps> = ({
  onRunBacktest,
  onDeployBot,
  onDeployLive,
}) => {
  const {
    strategies,
    addStrategy,
    updateStrategy,
    deleteStrategy,
    instruments,
    currentUser,
    setIsUpgradeModalOpen,
  } = useTrading();
  const caps = getTierCapabilities(currentUser.tier);

  const [segment, setSegment] = useState<MarketSegment>('FNO');
  const [prompt, setPrompt] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [editingStrategyId, setEditingStrategyId] = useState<string | null>(null);
  const [deleteConfirmStrat, setDeleteConfirmStrat] = useState<Strategy | null>(null);
  const [aiEngineStatus, setAiEngineStatus] = useState<'gemini' | 'rule-engine'>('gemini');

  // Strategy form state
  const [strategyType, setStrategyType] = useState<StrategyType>('INDICATOR_CROSSOVER');
  const [promptOriginal, setPromptOriginal] = useState<string>('');
  const [name, setName] = useState('NIFTY 9/21 EMA Bullish Momentum');
  const [description, setDescription] = useState(
    'Buys ATM Call Options on 5-min timeframe when 9 EMA crosses above 21 EMA with RSI > 55.'
  );
  const [symbol, setSymbol] = useState('NIFTY');
  const [timeframe, setTimeframe] = useState<string>('5m');
  const [productType, setProductType] = useState<ProductType>('MIS');

  // Multi-Leg Options Config (Tradetron / AlgoTest Standard)
  const [multiLegs, setMultiLegs] = useState<StrategyOptionLeg[]>([
    {
      id: 'leg-1',
      name: 'Leg 1 (CE)',
      action: 'SELL',
      optionType: 'CE',
      expiryType: 'NEXT_WEEKLY',
      strikeSelection: 'PREMIUM_CLOSEST',
      targetPremium: 25,
      lots: 10,
      lotSize: 65,
      quantity: 650,
      stopLossType: 'PREMIUM_PRICE',
      stopLossValue: 30,
      reEntryMode: 'ASAP',
      maxReEntries: 99,
    },
    {
      id: 'leg-2',
      name: 'Leg 2 (PE)',
      action: 'SELL',
      optionType: 'PE',
      expiryType: 'NEXT_WEEKLY',
      strikeSelection: 'PREMIUM_CLOSEST',
      targetPremium: 25,
      lots: 10,
      lotSize: 65,
      quantity: 650,
      stopLossType: 'PREMIUM_PRICE',
      stopLossValue: 30,
      reEntryMode: 'ASAP',
      maxReEntries: 99,
    },
  ]);

  // Modular Engine Activation Toggles (Demand-Driven, No Siloed Tabs)
  const [timeRangeTriggerEnabled, setTimeRangeTriggerEnabled] = useState(false);
  const [indicatorsEnabled, setIndicatorsEnabled] = useState(false);
  const [adjustmentLoopEnabled, setAdjustmentLoopEnabled] = useState(true);

  // Opening Range Breakout (ORB) Config
  const [orbConfig, setOrbConfig] = useState<OrbBreakoutConfig>({
    enabled: true,
    rangeStartTime: '09:15',
    rangeEndTime: '09:30',
    referenceCandleTimeframe: '15m',
    breakoutType: 'HIGH_LOW_BREAKOUT',
    upperBreakoutAction: 'BUY_CE',
    lowerBreakdownAction: 'BUY_PE',
    strikeOffset: 'ATM',
    lots: 2,
    sameDaySquareOff: true,
    squareOffTime: '15:15',
  });

  // Strategy Adjustment & Continuous Repeating Loop Rules
  const [adjustmentRules, setAdjustmentRules] = useState<StrategyAdjustmentRule[]>([
    {
      triggerType: 'ANY_LEG_PRICE_REACHED',
      triggerValue: 30,
      actionOnTrigger: 'SQUARE_OFF_ALL_AND_REENTER',
      reEntryMode: 'ASAP_SAME_RULE',
      continuousRepeat: true,
      maxRepeats: 99,
    },
  ]);

  // F&O configs & Sizing Modes (Lots ⇄ Quantity)
  const [contractType, setContractType] = useState<'CE' | 'PE' | 'FUT'>('CE');
  const [strikeOffset, setStrikeOffset] = useState<'ATM' | 'ITM_1' | 'ITM_2' | 'OTM_1' | 'OTM_2'>('ATM');
  const [numLots, setNumLots] = useState(2);
  const [fnoQuantity, setFnoQuantity] = useState(130); // 2 * 65 for NIFTY
  const [fnoInputMode, setFnoInputMode] = useState<'LOTS' | 'QUANTITY'>('LOTS');

  // Equity configs & Sizing Modes (Shares ⇄ Lots)
  const [equityShares, setEquityShares] = useState(100);
  const [equityLots, setEquityLots] = useState(100); // On NSE Cash Equity, 1 share = 1 lot
  const [equityInputMode, setEquityInputMode] = useState<'QUANTITY' | 'LOTS'>('QUANTITY');

  // Current official lot sizes based on SEBI / NSE rules
  const currentFnoLotSize = getOfficialNseLotSize(symbol, 'FNO');
  const currentEquityLotSize = getOfficialNseLotSize(symbol, 'EQUITY'); // 1 in cash segment

  const handleLotsChange = (lotsVal: number) => {
    const l = Math.max(1, lotsVal);
    setNumLots(l);
    setFnoQuantity(l * currentFnoLotSize);
    if (multiLegs.length > 0) {
      setMultiLegs((prev) =>
        prev.map((leg) => ({
          ...leg,
          lots: l,
          quantity: l * currentFnoLotSize,
        }))
      );
    }
  };

  const handleFnoQuantityChange = (qtyVal: number) => {
    const q = Math.max(1, qtyVal);
    setFnoQuantity(q);
    const l = Math.max(1, Math.round(q / currentFnoLotSize));
    setNumLots(l);
    if (multiLegs.length > 0) {
      setMultiLegs((prev) =>
        prev.map((leg) => ({
          ...leg,
          lots: l,
          quantity: q,
        }))
      );
    }
  };

  const handleEquitySharesChange = (sharesVal: number) => {
    const s = Math.max(1, sharesVal);
    setEquityShares(s);
    setEquityLots(s);
  };

  const handleEquityLotsChange = (lotsVal: number) => {
    const l = Math.max(1, lotsVal);
    setEquityLots(l);
    setEquityShares(l);
  };

  const handleSymbolChange = (newSym: string) => {
    setSymbol(newSym);
    const newLotSize = getOfficialNseLotSize(newSym, segment);
    if (fnoInputMode === 'LOTS') {
      setFnoQuantity(numLots * newLotSize);
    } else {
      setNumLots(Math.max(1, Math.round(fnoQuantity / newLotSize)));
    }
    setMultiLegs((prev) =>
      prev.map((leg) => ({
        ...leg,
        lotSize: newLotSize,
        quantity: leg.lots * newLotSize,
      }))
    );
  };

  // Leg Management Helpers
  const handleUpdateLeg = (index: number, patch: Partial<StrategyOptionLeg>) => {
    setMultiLegs((prev) =>
      prev.map((l, i) => (i === index ? { ...l, ...patch } : l))
    );
  };

  const handleAddLeg = () => {
    const newId = `leg-${Date.now()}`;
    const nextType: 'CE' | 'PE' = multiLegs.length % 2 === 0 ? 'CE' : 'PE';
    setMultiLegs((prev) => [
      ...prev,
      {
        id: newId,
        name: `Leg ${prev.length + 1} (${nextType})`,
        action: 'SELL',
        optionType: nextType,
        expiryType: 'NEXT_WEEKLY',
        strikeSelection: 'PREMIUM_CLOSEST',
        targetPremium: 25,
        lots: numLots,
        lotSize: currentFnoLotSize,
        quantity: numLots * currentFnoLotSize,
        stopLossType: 'PREMIUM_PRICE',
        stopLossValue: 30,
        reEntryMode: 'ASAP',
        maxReEntries: 99,
      },
    ]);
  };

  const handleRemoveLeg = (index: number) => {
    setMultiLegs((prev) => prev.filter((_, i) => i !== index));
  };

  const handleUpdateAdjustmentRule = (index: number, patch: Partial<StrategyAdjustmentRule>) => {
    setAdjustmentRules((prev) =>
      prev.map((rule, i) => (i === index ? { ...rule, ...patch } : rule))
    );
  };

  const handleUpdateOrb = (patch: Partial<OrbBreakoutConfig>) => {
    setOrbConfig((prev) => ({ ...prev, ...patch }));
  };

  // Risk configs
  const [stopLossPercent, setStopLossPercent] = useState(15);
  const [targetPercent, setTargetPercent] = useState(30);
  const [trailingSL, setTrailingSL] = useState(10);
  const [autoSquareOff, setAutoSquareOff] = useState('15:15');

  // Indicators
  const [indicators, setIndicators] = useState<IndicatorConfig[]>([
    { type: 'EMA', period: 9 },
    { type: 'EMA', period: 21 },
    { type: 'RSI', period: 14 },
    { type: 'VWAP', period: 1 },
  ]);

  // Entry rules
  const [entryRules, setEntryRules] = useState<RuleCondition[]>([
    { id: '1', indicatorA: 'EMA_9', operator: 'CROSSES_ABOVE', indicatorB: 'EMA_21' },
    { id: '2', indicatorA: 'RSI_14', operator: 'GREATER_THAN', indicatorB: 'VALUE', thresholdValue: 55 },
  ]);
  const [entryRuleLogic, setEntryRuleLogic] = useState<'AND' | 'OR'>('AND');
  const [exitRules, setExitRules] = useState<RuleCondition[]>([]);
  const [exitRuleLogic, setExitRuleLogic] = useState<'AND' | 'OR'>('OR');

  const presetPrompts = [
    {
      title: 'NIFTY INR 25 Strangle (+1 Wkly, Loop on 30)',
      tag: 'Multi-Leg Options',
      seg: 'FNO' as MarketSegment,
      text: 'Sell INR 25 options of CE and PE both of current +1 expiry of Nifty 50 in 10 lots and adjust when any option price increases to 30 square off every trades and then reenter again with the same rule and continue repeating the same.',
    },
    {
      title: 'NIFTY 9:15-9:30 Range Breakout (ORB)',
      tag: 'Opening Range',
      seg: 'FNO' as MarketSegment,
      text: 'Wait for 9:15 to 9:30, mark high or low of nifty and buy CE or PE on either side breakout according to the direction. Square off on the same day.',
    },
    {
      title: 'NIFTY 9/21 EMA Call Buyer',
      tag: 'Indicators',
      seg: 'FNO' as MarketSegment,
      text: 'Buy NIFTY ATM CE on 5m candle when 9 EMA crosses above 21 EMA with RSI > 55. Stop loss 15 points, Target 30 points.',
    },
    {
      title: 'BANKNIFTY Supertrend Breakdown',
      tag: 'Indicators',
      seg: 'FNO' as MarketSegment,
      text: 'Buy BANKNIFTY ITM Put option on 15m candle when price breaks below Supertrend (7, 3) and RSI < 45. Stop loss 20 points, target 45 points.',
    },
    {
      title: 'Tata Motors 200 EMA Swing',
      tag: 'Cash Swing',
      seg: 'EQUITY' as MarketSegment,
      text: 'Swing buy Tata Motors in Cash/CNC when daily price is above 200 EMA and RSI pulls back to 40. Target 6.5%, Stop loss 2.2%.',
    },
    {
      title: 'Reliance VWAP Intraday Reversion',
      tag: 'Cash Scalp',
      seg: 'EQUITY' as MarketSegment,
      text: 'Intraday MIS long on Reliance when 5m price bounces above VWAP with RSI above 50. Stop loss 0.8%, Target 1.8%.',
    },
  ];

  const handleGenerateFromPrompt = async () => {
    if (!caps.allowAiStrategyBuilder) {
      setIsUpgradeModalOpen(true);
      return;
    }
    if (!prompt.trim()) return;

    setIsGenerating(true);
    try {
      const response = await fetch('/api/ai/strategy-from-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          segment,
          defaultSymbol: symbol,
        }),
      });

      const data = await response.json();
      if (data.strategy) {
        const s = data.strategy as Strategy;
        if (data.source === 'gemini') {
          setAiEngineStatus('gemini');
        } else {
          setAiEngineStatus('rule-engine');
        }
        setName(s.name || name);
        setDescription(s.description || description);
        if (s.symbol) setSymbol(s.symbol);
        if (s.timeframe) setTimeframe(s.timeframe);
        if (s.productType) setProductType(s.productType);
        if (s.stopLossPercent) setStopLossPercent(s.stopLossPercent);
        if (s.targetPercent) setTargetPercent(s.targetPercent);
        if (s.trailingStopLossPercent) setTrailingSL(s.trailingStopLossPercent);
        if (s.indicators) setIndicators(s.indicators);
        setEntryRules(s.entryRules || []);
        setEntryRuleLogic(s.entryRuleLogic || (
          s.strategyType === 'ORB_BREAKOUT' || /\b(or|either)\b/i.test(prompt)
            ? 'OR'
            : (s.entryRules?.length || 0) > 1 ? 'AND' : 'OR'
        ));
        setExitRules(s.exitRules || []);
        setExitRuleLogic(s.exitRuleLogic || ((s.exitRules?.length || 0) > 1 ? 'AND' : 'OR'));

        // Architecture mapping
        if (s.strategyType) {
          setStrategyType(s.strategyType);
        }
        setPromptOriginal(prompt);

        if (s.orbConfig && s.orbConfig.enabled) {
          setOrbConfig(s.orbConfig);
          setTimeRangeTriggerEnabled(true);
          if (s.orbConfig.lots) {
            setNumLots(s.orbConfig.lots);
            setFnoQuantity(s.orbConfig.lots * currentFnoLotSize);
          }
        } else {
          setTimeRangeTriggerEnabled(false);
        }

        if (s.multiLegs && s.multiLegs.length > 0) {
          setMultiLegs(s.multiLegs);
          if (s.multiLegs[0]?.lots) {
            setNumLots(s.multiLegs[0].lots);
            setFnoQuantity(s.multiLegs[0].lots * currentFnoLotSize);
          }
        }

        if (s.adjustmentRules && s.adjustmentRules.length > 0) {
          setAdjustmentRules(s.adjustmentRules);
          setAdjustmentLoopEnabled(true);
        } else {
          setAdjustmentLoopEnabled(false);
        }

        if (s.indicators && s.indicators.length > 0) {
          setIndicators(s.indicators);
          setIndicatorsEnabled(true);
        } else {
          setIndicatorsEnabled(false);
        }

        if (s.entryRules && s.entryRules.length > 0) {
          setEntryRules(s.entryRules);
          setIndicatorsEnabled(true);
        }

        if (segment === 'FNO' && s.fnoConfig) {
          setContractType(s.fnoConfig.contractType || 'CE');
          setStrikeOffset(s.fnoConfig.strikeOffset || 'ATM');
          if (s.fnoConfig.numLots) setNumLots(s.fnoConfig.numLots);
        } else if (segment === 'EQUITY' && s.equityShares) {
          setEquityShares(s.equityShares);
        }

        setSuccessToast(`Strategy "${s.name}" synthesized via ${data.source === 'gemini' ? 'Google Gemini AI' : 'Autonomous Quant Engine'}!`);
        setTimeout(() => setSuccessToast(null), 4000);
      }
    } catch (err) {
      console.error('Failed to parse strategy via AI:', err);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleApplyPreset = (preset: typeof presetPrompts[0]) => {
    setSegment(preset.seg);
    setPrompt(preset.text);
    if (preset.seg === 'FNO') {
      setSymbol(preset.text.includes('BANKNIFTY') ? 'BANKNIFTY' : 'NIFTY');
    } else {
      setSymbol(preset.text.includes('Tata') ? 'TATAMOTORS' : 'RELIANCE');
    }
  };

  const constructCurrentStrategyObject = (): Strategy => {
    const derivedStrategyType: StrategyType = timeRangeTriggerEnabled
      ? 'ORB_BREAKOUT'
      : multiLegs.length > 1
      ? 'MULTI_LEG_OPTIONS'
      : indicatorsEnabled
      ? 'INDICATOR_CROSSOVER'
      : 'MULTI_LEG_OPTIONS';

    return {
      id: editingStrategyId || `strat-${Date.now()}`,
      name,
      description,
      segment,
      symbol,
      timeframe: timeframe as Strategy['timeframe'],
      productType,
      strategyType: derivedStrategyType,
      promptOriginal: prompt || promptOriginal,
      indicators: indicatorsEnabled ? indicators : [],
      entryRules: indicatorsEnabled ? entryRules : [],
      entryRuleLogic,
      exitRules,
      exitRuleLogic,
      stopLossPercent,
      targetPercent,
      trailingStopLossPercent: trailingSL,
      autoSquareOffTime: autoSquareOff,
      fnoConfig:
        segment === 'FNO'
          ? {
              contractType: multiLegs[0]?.optionType || contractType,
              strikeOffset: (multiLegs[0]?.strikeSelection as any) || strikeOffset,
              expiry: multiLegs[0]?.expiryType === 'NEXT_WEEKLY' ? 'Next Weekly (+1)' : 'Current Weekly',
              lotSize: currentFnoLotSize,
              numLots,
              quantity: fnoQuantity,
              inputMode: fnoInputMode,
            }
          : undefined,
      equityShares: segment === 'EQUITY' ? equityShares : undefined,
      multiLegs: segment === 'FNO' ? multiLegs : undefined,
      orbConfig: timeRangeTriggerEnabled ? { ...orbConfig, enabled: true } : undefined,
      adjustmentRules: adjustmentLoopEnabled && adjustmentRules.length > 0 ? adjustmentRules : undefined,
      createdAt: new Date().toISOString(),
    };
  };

  const handleSaveStrategy = () => {
    if (!caps.allowAiStrategyBuilder) {
      setIsUpgradeModalOpen(true);
      return;
    }
    const strat = constructCurrentStrategyObject();
    if (editingStrategyId) {
      updateStrategy(strat);
      setSuccessToast(`Strategy "${name}" updated successfully in library.`);
      setEditingStrategyId(null);
    } else {
      addStrategy(strat);
      setSuccessToast(`Strategy "${name}" saved to your quantitative library.`);
    }
    setTimeout(() => setSuccessToast(null), 4000);
  };

  const handleLoadStrategyForEdit = (strat: Strategy) => {
    setEditingStrategyId(strat.id);
    setName(strat.name);
    setDescription(strat.description || '');
    setSegment(strat.segment);
    setSymbol(strat.symbol);
    setTimeframe((strat.timeframe as any) || '5m');
    setProductType((strat.productType as any) || 'MIS');
    setStopLossPercent(strat.stopLossPercent || 15);
    setTargetPercent(strat.targetPercent || 30);
    setTrailingSL(strat.trailingStopLossPercent || 10);
    setAutoSquareOff(strat.autoSquareOffTime || '15:15');
    if (strat.strategyType) {
      setStrategyType(strat.strategyType);
    } else {
      setStrategyType('INDICATOR_CROSSOVER');
    }
    if (strat.multiLegs && strat.multiLegs.length > 0) {
      setMultiLegs(strat.multiLegs);
    }
    if (strat.orbConfig && strat.orbConfig.enabled) {
      setOrbConfig(strat.orbConfig);
      setTimeRangeTriggerEnabled(true);
    } else {
      setTimeRangeTriggerEnabled(false);
    }
    if (strat.adjustmentRules && strat.adjustmentRules.length > 0) {
      setAdjustmentRules(strat.adjustmentRules);
      setAdjustmentLoopEnabled(true);
    } else {
      setAdjustmentLoopEnabled(false);
    }
    if (strat.indicators && strat.indicators.length > 0) {
      setIndicators(strat.indicators);
      setIndicatorsEnabled(true);
    } else {
      setIndicatorsEnabled(false);
    }
    setEntryRuleLogic(strat.entryRuleLogic || 'OR');
    setExitRules(strat.exitRules || []);
    setExitRuleLogic(strat.exitRuleLogic || 'OR');
    setEntryRules(strat.entryRules || []);
    if (strat.entryRules && strat.entryRules.length > 0) setIndicatorsEnabled(true);
    if (strat.promptOriginal) {
      setPrompt(strat.promptOriginal);
      setPromptOriginal(strat.promptOriginal);
    }
    if (strat.segment === 'FNO' && strat.fnoConfig) {
      setContractType(strat.fnoConfig.contractType || 'CE');
      setStrikeOffset(strat.fnoConfig.strikeOffset || 'ATM');
      const lots = strat.fnoConfig.numLots || 2;
      const lotSize = strat.fnoConfig.lotSize || getOfficialNseLotSize(strat.symbol, 'FNO');
      const qty = strat.fnoConfig.quantity || lots * lotSize;
      setNumLots(lots);
      setFnoQuantity(qty);
      if (strat.fnoConfig.inputMode) setFnoInputMode(strat.fnoConfig.inputMode);
    } else if (strat.equityShares) {
      setEquityShares(strat.equityShares);
      setEquityLots(strat.equityShares);
    }
    const formEl = document.getElementById('strategy-form-container');
    if (formEl) formEl.scrollIntoView({ behavior: 'smooth' });
  };

  const handleCancelEdit = () => {
    setEditingStrategyId(null);
    setName('NIFTY 9/21 EMA Bullish Momentum');
    setDescription('Buys ATM Call Options on 5-min timeframe when 9 EMA crosses above 21 EMA with RSI > 55.');
  };

  const handleDirectDeploy = () => {
    const strat = constructCurrentStrategyObject();
    addStrategy(strat);
    onDeployBot(strat.id);
  };

  const handleDirectBacktest = () => {
    const strat = constructCurrentStrategyObject();
    onRunBacktest(strat);
  };

  const addIndicator = () => {
    setIndicators((prev) => [...prev, { type: 'EMA', period: 50 }]);
  };

  const removeIndicator = (index: number) => {
    setIndicators((prev) => prev.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-6">
      {/* Toast Alert */}
      {successToast && (
        <div className="p-3 bg-emerald-950/90 border border-emerald-700/60 text-emerald-200 text-xs rounded-lg flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-4 h-4 text-emerald-400" />
            <span>{successToast}</span>
          </div>
          <button
            onClick={() => setSuccessToast(null)}
            className="text-slate-400 hover:text-white"
          >
            ✕
          </button>
        </div>
      )}

      {/* Package Restriction Notice for Starter Free Tier */}
      {!caps.allowAiStrategyBuilder && (
        <div className="bg-indigo-950/40 border border-indigo-500/40 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Lock className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-xs font-bold text-white flex items-center gap-2">
                <span>Custom AI Strategy Synthesizer is Locked on Starter (Free)</span>
                <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  PRO TRADER / QUANT ELITE
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-1">
                Starter (Free) accounts can deploy up to 2 bots from the Pre-Deployed Strategies Catalog below. Upgrade to Pro Trader (INR 1,499/mo) or Quant Elite (INR 3,499/mo) to synthesize custom natural-language strategies.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsUpgradeModalOpen(true)}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold whitespace-nowrap shrink-0 flex items-center gap-1.5"
          >
            <Crown className="w-3.5 h-3.5 text-amber-300" />
            <span>Unlock Pro Studio</span>
          </button>
        </div>
      )}

      {/* Target Zone & Prompt Studio Card */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-4 pb-4 border-b border-slate-800">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-400" />
              <span>AI Prompt-to-Strategy Builder</span>
              {!caps.allowAiStrategyBuilder && (
                <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-slate-800 text-amber-300 border border-amber-500/30 flex items-center gap-1">
                  <Lock className="w-2.5 h-2.5" />
                  <span>PRO</span>
                </span>
              )}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Type your trading thesis in plain English. The AI Quant engine parses it into mathematical indicator rules and Indian execution parameters.
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400 bg-[#090D16] border border-slate-800 rounded-lg px-3 py-1.5">
              <Cpu className="w-3.5 h-3.5 text-indigo-400" />
              <span>AI Engine: <strong className="text-white">Google Gemini 3.8 Flash</strong> via <code className="text-indigo-300">@google/genai</code> SDK</span>
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
              <span className="text-[10px] text-emerald-400">Server Proxy Active (Autonomous Quant Fallback Protected)</span>
            </div>
          </div>

          {/* Segment Selector for strategy */}
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400 font-semibold uppercase">
              Target Zone:
            </span>
            <div className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setSegment('EQUITY');
                  setSymbol('RELIANCE');
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                  segment === 'EQUITY'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Equity (Cash / CNC / MIS)
              </button>
              <button
                type="button"
                onClick={() => {
                  setSegment('FNO');
                  setSymbol('NIFTY');
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                  segment === 'FNO'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                F&O (Index & Stock Derivatives)
              </button>
            </div>
          </div>
        </div>

        {/* Prompt Input Box */}
        <div className="space-y-3">
          <label className="block text-xs font-semibold text-slate-300">
            Prompt Your Quantitative Logic
          </label>
          <div className="relative">
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                segment === 'FNO'
                  ? 'e.g. Buy NIFTY ATM CE on 5-min chart when 9 EMA crosses 21 EMA with RSI above 58. Stop loss 15 pts, Target 30 pts.'
                  : 'e.g. Buy Tata Motors in cash swing when daily price is above 200 EMA and RSI bounces off 40. Target 6%, Stop loss 2%.'
              }
              className="w-full bg-[#090D16] border border-slate-700/80 rounded-lg p-3 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500 font-sans"
            />
          </div>

          {/* Presets and Generate Button */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-500 font-medium">Try Presets:</span>
              {presetPrompts
                .filter((p) => p.seg === segment)
                .map((preset, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className="text-[11px] px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 transition-colors"
                  >
                    {preset.title}
                  </button>
                ))}
            </div>

            {caps.allowAiStrategyBuilder ? (
              <button
                type="button"
                onClick={handleGenerateFromPrompt}
                disabled={isGenerating || !prompt.trim()}
                className={`px-4 py-2 text-xs font-semibold text-white rounded-lg flex items-center gap-1.5 transition-all shadow-sm ${
                  isGenerating || !prompt.trim()
                    ? 'bg-indigo-900/60 text-slate-400 cursor-not-allowed'
                    : 'bg-indigo-600 hover:bg-indigo-500'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{isGenerating ? 'Synthesizing Rules...' : 'Synthesize Strategy'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIsUpgradeModalOpen(true)}
                className="px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg flex items-center gap-1.5 transition-all shadow-sm"
              >
                <Lock className="w-3.5 h-3.5 text-amber-300" />
                <span>Unlock AI Synthesizer (Pro)</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Visual Rule Editor & Parameters */}
      <div id="strategy-form-container" className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-6">
        {editingStrategyId && (
          <div className="p-3 bg-amber-950/40 border border-amber-600/50 rounded-xl flex items-center justify-between text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <Pencil className="w-4 h-4 text-amber-400" />
              <span>Currently Editing Strategy: <strong>{name}</strong></span>
            </div>
            <button
              type="button"
              onClick={handleCancelEdit}
              className="px-2.5 py-1 text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-300 rounded font-semibold transition-colors"
            >
              Cancel Edit
            </button>
          </div>
        )}

        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Sliders className="w-4 h-4 text-emerald-400" />
              <span>Visual Rule & Execution Configuration</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Fine-tune the mathematical parameters and risk controls before paper testing or deploying
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleSaveStrategy}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 ${
                editingStrategyId
                  ? 'bg-amber-600 hover:bg-amber-500 text-slate-950 font-bold shadow-sm'
                  : 'text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700'
              }`}
            >
              <Save className="w-3.5 h-3.5" />
              <span>{editingStrategyId ? 'Update Strategy' : 'Save Strategy'}</span>
            </button>
            <button
              onClick={handleDirectBacktest}
              className="px-3 py-1.5 text-xs font-semibold text-indigo-300 bg-indigo-950/80 hover:bg-indigo-900 border border-indigo-700/60 rounded-lg transition-colors flex items-center gap-1.5"
            >
              <BarChart2 className="w-3.5 h-3.5" />
              <span>Run Backtest</span>
            </button>
            <button
              onClick={handleDirectDeploy}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg transition-colors flex items-center gap-1.5 shadow-sm"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Deploy Paper Bot</span>
            </button>
            {onDeployLive && (
              <button
                type="button"
                onClick={() => onDeployLive(constructCurrentStrategyObject())}
                className="px-3.5 py-1.5 text-xs font-bold text-indigo-200 bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/50 rounded-lg transition-colors flex items-center gap-1.5"
              >
                {caps.allowLiveBrokerDeploy || currentUser.role === 'admin' ? (
                  <Crown className="w-3.5 h-3.5 text-amber-300" />
                ) : (
                  <Lock className="w-3.5 h-3.5 text-amber-300" />
                )}
                <span>Deploy Live</span>
              </button>
            )}
          </div>
        </div>

        {/* Basic Metadata */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              Strategy Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              Target Instrument
            </label>
            <select
              value={symbol}
              onChange={(e) => handleSymbolChange(e.target.value)}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
            >
              {instruments
                .filter((i) => (segment === 'FNO' ? i.segment === 'FNO' : true))
                .map((inst) => (
                  <option key={inst.symbol} value={inst.symbol}>
                    {inst.symbol} - {inst.name}
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 mb-1">
              Candle Timeframe
            </label>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as any)}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
            >
              <option value="1m">1 Minute (Scalping)</option>
              <option value="2m">2 Minutes</option>
              <option value="3m">3 Minutes</option>
              <option value="5m">5 Minutes (Intraday Trend)</option>
              <option value="10m">10 Minutes</option>
              <option value="15m">15 Minutes (Breakouts)</option>
              <option value="20m">20 Minutes</option>
              <option value="30m">30 Minutes</option>
              <option value="45m">45 Minutes</option>
              <option value="1h">1 Hour (Momentum)</option>
              <option value="1D">1 Day (Swing / Positional)</option>
            </select>
          </div>
        </div>

        {/* Unified Quantitative Architecture Engine Header */}
        <div className="p-4 bg-gradient-to-r from-slate-900/95 via-indigo-950/30 to-slate-900/95 border border-slate-800 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center shrink-0">
              <Layers className="w-5 h-5 text-indigo-400" />
            </div>
            <div>
              <div className="text-xs font-bold text-white flex items-center gap-2">
                <span>Unified Quantitative Architecture Engine</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                  Demand-Driven Execution
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Every strategy is fully generalized on user demand. Synthesize multi-leg option strangles, custom time & range breakout windows (09:15–09:30), continuous adjustment loops, or technical indicators freely.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs font-mono">
            <span className="px-2.5 py-1 rounded-md bg-slate-950 border border-slate-800 text-slate-300">
              {symbol} · {segment} · {timeframe}
            </span>
            <span className="px-2.5 py-1 rounded-md bg-indigo-950/60 border border-indigo-800/60 text-indigo-300 font-bold">
              1 Lot = {currentFnoLotSize} Qty
            </span>
          </div>
        </div>

        {/* 1. TRADE EXECUTION UNITS & SIZING MATRIX */}
        {segment === 'FNO' ? (
          <div className="space-y-4">
            {/* Multi-Leg Table */}
            <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Repeat className="w-4 h-4 text-indigo-400" />
                    <span>Options Multi-Leg Matrix</span>
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                    {multiLegs.length} Active Legs
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    Official NSE Lot: {currentFnoLotSize} units
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25">
                    Rule 8: Buy legs execute before Sell legs
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleAddLeg}
                  className="px-2.5 py-1 text-xs font-semibold text-indigo-300 bg-indigo-950/80 hover:bg-indigo-900 border border-indigo-700/60 rounded-md transition-colors flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Leg</span>
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] text-slate-400 font-mono">
                      <th className="py-2 px-3">Leg</th>
                      <th className="py-2 px-3">Action</th>
                      <th className="py-2 px-3">Option</th>
                      <th className="py-2 px-3">Expiry Cycle</th>
                      <th className="py-2 px-3">Strike / Premium Target</th>
                      <th className="py-2 px-3">Lots (NSE {currentFnoLotSize})</th>
                      <th className="py-2 px-3">Leg SL (₹ / Pts)</th>
                      <th className="py-2 px-3 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {multiLegs.map((leg, idx) => (
                      <tr key={leg.id || idx} className="hover:bg-slate-800/30 font-sans">
                        <td className="py-2.5 px-3 font-mono font-bold text-slate-300">
                          #{idx + 1}
                        </td>
                        <td className="py-2.5 px-3">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateLeg(idx, {
                                action: leg.action === 'SELL' ? 'BUY' : 'SELL',
                              })
                            }
                            className={`px-2 py-1 text-[11px] font-bold rounded ${
                              leg.action === 'SELL'
                                ? 'bg-rose-950 text-rose-300 border border-rose-800/60'
                                : 'bg-emerald-950 text-emerald-300 border border-emerald-800/60'
                            }`}
                          >
                            {leg.action}
                          </button>
                        </td>
                        <td className="py-2.5 px-3">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateLeg(idx, {
                                optionType: leg.optionType === 'CE' ? 'PE' : 'CE',
                                ...(leg.strikeSelection === 'DELTA_CLOSEST'
                                  ? { targetDelta: Math.abs(leg.targetDelta ?? 0.3) * (leg.optionType === 'CE' ? -1 : 1) }
                                  : {}),
                              })
                            }
                            className={`px-2 py-1 text-[11px] font-bold rounded ${
                              leg.optionType === 'CE'
                                ? 'bg-indigo-950 text-indigo-300 border border-indigo-800/60'
                                : 'bg-amber-950 text-amber-300 border border-amber-800/60'
                            }`}
                          >
                            {leg.optionType}
                          </button>
                        </td>
                        <td className="py-2.5 px-3">
                          <select
                            value={leg.expiryType}
                            onChange={(e) =>
                              handleUpdateLeg(idx, {
                                expiryType: e.target.value as ExpiryType,
                              })
                            }
                            className="bg-[#090D16] border border-slate-700 rounded px-2 py-1 text-xs text-white"
                          >
                            <option value="CURRENT_WEEKLY">Current Weekly</option>
                            <option value="NEXT_WEEKLY">Current +1 Expiry (Next Weekly)</option>
                            <option value="CURRENT_MONTHLY">Current Monthly</option>
                            <option value="NEXT_MONTHLY">Next Monthly</option>
                          </select>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1.5">
                            <select
                              value={leg.strikeSelection}
                              onChange={(e) => {
                                const strikeSelection = e.target.value as StrikeSelectionType;
                                handleUpdateLeg(idx, {
                                  strikeSelection,
                                  ...(strikeSelection === 'PREMIUM_CLOSEST' && !leg.targetPremium ? { targetPremium: 25 } : {}),
                                  ...(strikeSelection === 'DELTA_CLOSEST' && leg.targetDelta === undefined
                                    ? { targetDelta: leg.optionType === 'CE' ? 0.3 : -0.3 }
                                    : {}),
                                });
                              }}
                              className="bg-[#090D16] border border-slate-700 rounded px-2 py-1 text-xs text-white"
                            >
                              <option value="PREMIUM_CLOSEST">Target Premium (Closest)</option>
                              <option value="DELTA_CLOSEST">Target Delta (Closest)</option>
                              <option value="ATM">At The Money (ATM)</option>
                              <option value="POINTS_OFFSET">Exact Strike</option>
                              {[1, 2, 3, 4, 5].map(offset => <option key={`otm-${offset}`} value={`OTM_${offset}`}>OTM {offset}</option>)}
                              {[1, 2, 3, 4, 5].map(offset => <option key={`itm-${offset}`} value={`ITM_${offset}`}>ITM {offset}</option>)}
                            </select>
                            {leg.strikeSelection === 'PREMIUM_CLOSEST' && (
                              <div className="flex items-center bg-[#090D16] border border-slate-700 rounded px-2 py-1">
                                <span className="text-[11px] text-slate-400 font-mono mr-1">₹</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={5000}
                                  value={leg.targetPremium ?? 25}
                                  onChange={(e) =>
                                    handleUpdateLeg(idx, {
                                      targetPremium: parseFloat(e.target.value) || 25,
                                    })
                                  }
                                  className="w-14 bg-transparent text-xs font-mono text-emerald-400 font-bold focus:outline-none"
                                />
                              </div>
                            )}
                            {leg.strikeSelection === 'DELTA_CLOSEST' && (
                              <div className="flex items-center bg-[#090D16] border border-slate-700 rounded px-2 py-1">
                                <span className="text-[10px] text-slate-400 font-mono mr-1">Δ</span>
                                <input
                                  aria-label={`${leg.optionType} target delta for leg ${idx + 1}`}
                                  type="number"
                                  min={leg.optionType === 'CE' ? 0 : -1}
                                  max={leg.optionType === 'CE' ? 1 : 0}
                                  step="0.05"
                                  value={leg.targetDelta ?? (leg.optionType === 'CE' ? 0.3 : -0.3)}
                                  onChange={(e) => handleUpdateLeg(idx, { targetDelta: Number(e.target.value) })}
                                  className="w-16 bg-transparent text-xs font-mono text-emerald-400 font-bold focus:outline-none"
                                />
                              </div>
                            )}
                            {leg.strikeSelection === 'POINTS_OFFSET' && (
                              <input
                                aria-label={`Exact strike for leg ${idx + 1}`}
                                type="number"
                                min={1}
                                step="any"
                                value={leg.strikePrice ?? ''}
                                onChange={(e) => handleUpdateLeg(idx, { strikePrice: Number(e.target.value) })}
                                className="w-24 bg-[#090D16] border border-slate-700 rounded px-2 py-1 text-xs font-mono text-emerald-400"
                                placeholder="Strike"
                              />
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1.5 font-mono">
                            <input
                              type="number"
                              min={1}
                              max={100}
                              value={leg.lots}
                              onChange={(e) => {
                                const l = Math.max(1, parseInt(e.target.value) || 1);
                                handleUpdateLeg(idx, {
                                  lots: l,
                                  quantity: l * (leg.lotSize || currentFnoLotSize),
                                });
                              }}
                              className="w-14 bg-[#090D16] border border-slate-700 rounded px-2 py-1 text-xs text-white text-center"
                            />
                            <span className="text-[10px] text-slate-400">
                              = {leg.lots * (leg.lotSize || currentFnoLotSize)} Qty
                            </span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center bg-[#090D16] border border-slate-700 rounded px-2 py-1 font-mono">
                            <span className="text-[10px] text-rose-400 mr-1">₹</span>
                            <input
                              type="number"
                              step="0.5"
                              value={leg.stopLossValue ?? 30}
                              onChange={(e) =>
                                handleUpdateLeg(idx, {
                                  stopLossValue: parseFloat(e.target.value) || 30,
                                })
                              }
                              className="w-14 bg-transparent text-xs text-rose-400 font-bold focus:outline-none"
                            />
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            disabled={multiLegs.length <= 1}
                            onClick={() => handleRemoveLeg(idx)}
                            className={`p-1 rounded transition-colors ${
                              multiLegs.length <= 1
                                ? 'text-slate-600 cursor-not-allowed'
                                : 'text-slate-500 hover:text-rose-400'
                            }`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Sizing Summary Banner */}
              <div className="flex flex-wrap items-center justify-between px-3 py-2 bg-[#060911] border border-slate-800 rounded-lg text-xs font-mono">
                <div className="flex items-center gap-2 text-slate-400">
                  <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Strangle Formula:</span>
                  <span className="text-white font-semibold">
                    {multiLegs.map((l) => `${l.action} ₹${l.targetPremium || l.strikeSelection} ${l.optionType}`).join(' + ')}
                  </span>
                </div>
                <div className="text-emerald-400 font-bold tabular-nums">
                  Expiry: {multiLegs[0]?.expiryType === 'NEXT_WEEKLY' ? 'Next Weekly (+1 Expiry)' : 'Current Weekly'} · {multiLegs[0]?.lots || numLots} Lots ({fnoQuantity} Contracts)
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* Equity Cash Position & Sizing */
          <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl space-y-3">
            <div className="text-xs font-bold text-slate-300 flex items-center justify-between">
              <span>Cash Equity Position & Sizing (NSE Cash Segment)</span>
              <span className="text-[11px] font-mono text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                1 Share = 1 Lot
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Product Type
                </label>
                <select
                  value={productType}
                  onChange={(e) => setProductType(e.target.value as any)}
                  className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="MIS">MIS (Intraday Leverage)</option>
                  <option value="CNC">CNC (Cash Delivery Swing)</option>
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-semibold text-slate-300">
                    Quantity (Shares)
                  </label>
                  <span className="text-[10px] text-slate-400 font-mono">Cash Shares</span>
                </div>
                <input
                  type="number"
                  min={1}
                  value={equityShares}
                  onChange={(e) => handleEquitySharesChange(parseInt(e.target.value) || 1)}
                  className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white font-mono"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-semibold text-slate-300">
                    Lots (NSE Cash)
                  </label>
                  <span className="text-[10px] text-slate-400 font-mono">1 Lot = 1 Share</span>
                </div>
                <input
                  type="number"
                  min={1}
                  value={equityLots}
                  onChange={(e) => handleEquityLotsChange(parseInt(e.target.value) || 1)}
                  className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Estimated Order Value
                </label>
                <div className="bg-[#090D16] border border-slate-800 rounded px-2.5 py-1.5 text-xs font-mono text-slate-200 tabular-nums">
                  ≈ <Rupee
                    amount={
                      equityShares *
                      (instruments.find((i) => i.symbol === symbol)?.lastPrice || 0)
                    }
                    iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 px-3 py-2 bg-[#060911] border border-slate-800/80 rounded-lg text-xs font-mono text-slate-400">
              <Info className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>On the National Stock Exchange (NSE) cash segment, lot size is strictly 1 share. You can trade any exact quantity or lot of shares freely.</span>
            </div>
          </div>
        )}

        {/* 2. UNIVERSAL CONDITIONS & TRIGGER ENGINE (DEMAND-DRIVEN) */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                <Sliders className="w-4 h-4 text-emerald-400" />
                <span>Universal Conditions & Trigger Engine</span>
              </h4>
              <p className="text-[11px] text-slate-400">
                Configure time windows, price breakouts, and technical indicators freely based on your strategy prompt.
              </p>
            </div>
          </div>

          {/* 2A. INTRADAY TIME & RANGE TRIGGER (09:15–09:30 OR CUSTOM) */}
          <div className="p-4 bg-gradient-to-r from-slate-900/90 to-amber-950/20 border border-slate-800 rounded-xl space-y-3">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="text-xs font-bold text-white">
                  Intraday Time & Range Trigger (09:15–09:30 or Custom Window)
                </span>
                <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                  timeRangeTriggerEnabled
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/30 font-semibold'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}>
                  {timeRangeTriggerEnabled ? 'ACTIVE (RANGE TRIGGER ENABLED)' : 'DISABLED'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setTimeRangeTriggerEnabled(!timeRangeTriggerEnabled)}
                className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors ${
                  timeRangeTriggerEnabled
                    ? 'bg-amber-600 hover:bg-amber-500 text-white'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
                }`}
              >
                {timeRangeTriggerEnabled ? 'Disable Range Trigger' : 'Enable Range Trigger'}
              </button>
            </div>

            {timeRangeTriggerEnabled ? (
              <div className="space-y-3 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                      Range Start Time (IST)
                    </label>
                    <input
                      type="text"
                      value={orbConfig.rangeStartTime}
                      onChange={(e) => handleUpdateOrb({ rangeStartTime: e.target.value })}
                      className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                      Range End Time (IST)
                    </label>
                    <input
                      type="text"
                      value={orbConfig.rangeEndTime}
                      onChange={(e) => handleUpdateOrb({ rangeEndTime: e.target.value })}
                      className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-amber-400 font-mono font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                      Reference Candle Timeframe
                    </label>
                    <select
                      value={orbConfig.referenceCandleTimeframe}
                      onChange={(e) => handleUpdateOrb({ referenceCandleTimeframe: e.target.value as any })}
                      className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white font-mono"
                    >
                      <option value="15m">15 Minutes (09:15–09:30 Candle)</option>
                      <option value="5m">5 Minutes (09:15–09:20 Candle)</option>
                      <option value="30m">30 Minutes (09:15–09:45 Candle)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                      Same-Day Auto Square-off (IST)
                    </label>
                    <input
                      type="text"
                      value={orbConfig.squareOffTime}
                      onChange={(e) => handleUpdateOrb({ squareOffTime: e.target.value })}
                      className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-rose-400 font-mono font-semibold"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 font-mono text-xs">
                  <div className="p-3 bg-[#090D16] border border-emerald-900/50 rounded-lg space-y-1">
                    <div className="flex items-center justify-between text-emerald-400 font-bold">
                      <span>Bullish Upside Breakout</span>
                      <span className="text-[10px] bg-emerald-950 px-2 py-0.5 rounded border border-emerald-800">
                        BULLISH
                      </span>
                    </div>
                    <p className="text-slate-300 text-[11px]">
                      When spot price crosses above <strong>{orbConfig.rangeStartTime}–{orbConfig.rangeEndTime} High</strong> ➔ Automatically executes <strong className="text-emerald-400">BUY {symbol} ATM Call Option (CE)</strong>.
                    </p>
                  </div>

                  <div className="p-3 bg-[#090D16] border border-rose-900/50 rounded-lg space-y-1">
                    <div className="flex items-center justify-between text-rose-400 font-bold">
                      <span>Bearish Downside Breakdown</span>
                      <span className="text-[10px] bg-rose-950 px-2 py-0.5 rounded border border-rose-800">
                        BEARISH
                      </span>
                    </div>
                    <p className="text-slate-300 text-[11px]">
                      When spot price crosses below <strong>{orbConfig.rangeStartTime}–{orbConfig.rangeEndTime} Low</strong> ➔ Automatically executes <strong className="text-rose-400">BUY {symbol} ATM Put Option (PE)</strong>.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div
                onClick={() => setTimeRangeTriggerEnabled(true)}
                className="py-2 px-3 bg-[#090D16]/60 border border-dashed border-slate-800 hover:border-amber-500/50 rounded-lg text-xs text-slate-400 cursor-pointer flex items-center justify-between transition-colors"
              >
                <span>Time & Intraday Range Trigger is currently inactive. Click to enable or prompt a range breakout (e.g. 09:15 to 09:30).</span>
                <span className="text-amber-400 text-[11px] font-semibold">+ Enable Trigger</span>
              </div>
            )}
          </div>

          {/* 2B. TECHNICAL INDICATORS & CROSSOVER STACK */}
          <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl space-y-3">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="text-xs font-bold text-white">
                  Technical Indicators & Crossover Conditions
                </span>
                <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                  indicatorsEnabled
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30 font-semibold'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}>
                  {indicatorsEnabled ? `${indicators.length} ACTIVE INDICATORS` : 'DISABLED'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {indicatorsEnabled && (
                  <button
                    type="button"
                    onClick={addIndicator}
                    className="text-xs text-indigo-400 hover:text-indigo-300 flex items-center gap-1 font-semibold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Indicator</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIndicatorsEnabled(!indicatorsEnabled)}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors ${
                    indicatorsEnabled
                      ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
                  }`}
                >
                  {indicatorsEnabled ? 'Disable Indicators' : 'Enable Indicators'}
                </button>
              </div>
            </div>

            {indicatorsEnabled ? (
              <div className="space-y-3 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
                  {indicators.map((ind, idx) => (
                    <div
                      key={idx}
                      className="bg-[#090D16] border border-slate-800 p-3 rounded-lg flex items-center justify-between"
                    >
                      <div>
                        <span className="text-xs font-bold text-white tracking-wide">
                          {ind.type}
                        </span>
                        <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                          Period: {ind.period} {ind.multiplier ? `· Mult: ${ind.multiplier}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeIndicator(idx)}
                        className="text-slate-500 hover:text-rose-400 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                {/* Entry Rules Display */}
                {entryRules.length > 0 && (
                  <div className="p-3 bg-[#060911] border border-slate-800 rounded-lg space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-[10px] text-slate-400 uppercase font-mono">Entry Crossover Rules</div>
                      {entryRules.length > 1 && <label className="flex items-center gap-2 text-[10px] text-slate-400">Combine conditions
                        <select aria-label="Combine entry conditions" value={entryRuleLogic} onChange={(event) => setEntryRuleLogic(event.target.value as 'AND' | 'OR')} className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200">
                          <option value="AND">All must match (AND)</option><option value="OR">Any can match (OR)</option>
                        </select>
                      </label>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {entryRules.map((rule, idx) => (
                        <span key={rule.id || idx} className="text-xs font-mono px-2.5 py-1 rounded bg-slate-900 border border-slate-700 text-slate-200">
                          {rule.indicatorA} {rule.operator} {rule.indicatorB || rule.thresholdValue}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {exitRules.length > 0 && <div className="p-3 bg-[#060911] border border-slate-800 rounded-lg space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[10px] text-slate-400 uppercase font-mono">Exit Conditions</div>
                    {exitRules.length > 1 && <label className="flex items-center gap-2 text-[10px] text-slate-400">Combine conditions
                      <select aria-label="Combine exit conditions" value={exitRuleLogic} onChange={(event) => setExitRuleLogic(event.target.value as 'AND' | 'OR')} className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200">
                        <option value="AND">All must match (AND)</option><option value="OR">Any can match (OR)</option>
                      </select>
                    </label>}
                  </div>
                  <div className="flex flex-wrap gap-2">{exitRules.map((rule, idx) => <span key={rule.id || idx} className="text-xs font-mono px-2.5 py-1 rounded bg-slate-900 border border-slate-700 text-slate-200">{rule.indicatorA} {rule.operator} {rule.indicatorB || rule.thresholdValue}</span>)}</div>
                </div>}
              </div>
            ) : (
              <div
                onClick={() => setIndicatorsEnabled(true)}
                className="py-2 px-3 bg-[#090D16]/60 border border-dashed border-slate-800 hover:border-emerald-500/50 rounded-lg text-xs text-slate-400 cursor-pointer flex items-center justify-between transition-colors"
              >
                <span>Indicator Crossover Conditions are currently inactive. Click to enable or prompt technical indicators (e.g. EMA, RSI, VWAP).</span>
                <span className="text-emerald-400 text-[11px] font-semibold">+ Enable Indicators</span>
              </div>
            )}
          </div>
        </div>

        {/* 3. AUTONOMOUS ADJUSTMENT & CONTINUOUS RE-ENTRY ENGINE */}
        <div className="p-4 bg-gradient-to-r from-slate-900/90 to-indigo-950/40 border border-indigo-500/30 rounded-xl space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="text-xs font-bold text-white">
                Autonomous Adjustment & Continuous Re-Entry Engine
              </span>
              <span className={`text-[10px] font-mono px-2 py-0.5 rounded border flex items-center gap-1 font-semibold ${
                adjustmentLoopEnabled
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                  : 'bg-slate-800 text-slate-400 border-slate-700'
              }`}>
                {adjustmentLoopEnabled && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>}
                <span>{adjustmentLoopEnabled ? 'Continuous Repeat Loop Active' : 'DISABLED'}</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setAdjustmentLoopEnabled(!adjustmentLoopEnabled)}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors ${
                adjustmentLoopEnabled
                  ? 'bg-indigo-600 hover:bg-indigo-500 text-white'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
              }`}
            >
              {adjustmentLoopEnabled ? 'Disable Adjustment Loop' : 'Enable Adjustment Loop'}
            </button>
          </div>

          {adjustmentLoopEnabled ? (
            <div className="space-y-3 pt-1">
              {/* Visual Flow diagram */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs font-mono">
                <div className="p-2.5 bg-[#090D16] border border-slate-800 rounded-lg">
                  <div className="text-[10px] text-slate-500 uppercase">Trigger Event</div>
                  <div className="text-rose-400 font-bold mt-1 flex items-center gap-1">
                    <span>Any Option Price ≥ ₹</span>
                    <input
                      type="number"
                      step="1"
                      value={adjustmentRules[0]?.triggerValue ?? 30}
                      onChange={(e) =>
                        handleUpdateAdjustmentRule(0, {
                          triggerValue: parseFloat(e.target.value) || 30,
                        })
                      }
                      className="w-12 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-xs text-rose-300 font-mono text-center focus:outline-none focus:border-rose-500"
                    />
                  </div>
                </div>

                <div className="p-2.5 bg-[#090D16] border border-slate-800 rounded-lg">
                  <div className="text-[10px] text-slate-500 uppercase">Action On Trigger</div>
                  <div className="text-amber-300 font-bold mt-1">
                    Square Off All Trades
                  </div>
                </div>

                <div className="p-2.5 bg-[#090D16] border border-slate-800 rounded-lg">
                  <div className="text-[10px] text-slate-500 uppercase">Re-Entry Mode</div>
                  <div className="text-emerald-400 font-bold mt-1">
                    Re-enter ₹{multiLegs[0]?.targetPremium ?? 25} Strangle ASAP
                  </div>
                </div>

                <div className="p-2.5 bg-[#090D16] border border-slate-800 rounded-lg">
                  <div className="text-[10px] text-slate-500 uppercase">Execution Loop</div>
                  <div className="text-indigo-300 font-bold mt-1 flex items-center gap-1">
                    <Repeat className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                    <span>Repeat Continuously</span>
                  </div>
                </div>
              </div>

              <div className="text-[11px] text-slate-400 flex items-center gap-1.5 pt-1">
                <Info className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span>
                  This rule is applied in backtests and paper simulations that support option legs. This app does not monitor live F&amp;O positions or send broker orders.
                </span>
              </div>
            </div>
          ) : (
            <div
              onClick={() => setAdjustmentLoopEnabled(true)}
              className="py-2 px-3 bg-[#090D16]/60 border border-dashed border-slate-800 hover:border-indigo-500/50 rounded-lg text-xs text-slate-400 cursor-pointer flex items-center justify-between transition-colors"
            >
              <span>Autonomous Adjustment & Continuous Loop is currently inactive. Click to enable or prompt a price threshold loop (e.g. 'when price increases to 30 square off and reenter').</span>
              <span className="text-indigo-400 text-[11px] font-semibold">+ Enable Adjustment Loop</span>
            </div>
          )}
        </div>

        {/* Risk Management & Targets */}
        <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-xl space-y-4">
          <div className="text-xs font-bold text-slate-300">
            Risk & Profit Targets
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Stop Loss {segment === 'FNO' ? '(Points / %)' : '(%)'}
              </label>
              <input
                type="number"
                step="0.1"
                value={stopLossPercent}
                onChange={(e) => setStopLossPercent(parseFloat(e.target.value) || 1)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-rose-400 font-mono font-semibold"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Take Profit Target {segment === 'FNO' ? '(Points / %)' : '(%)'}
              </label>
              <input
                type="number"
                step="0.1"
                value={targetPercent}
                onChange={(e) => setTargetPercent(parseFloat(e.target.value) || 2)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-emerald-400 font-mono font-semibold"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Trailing SL (%)
              </label>
              <input
                type="number"
                step="0.1"
                value={trailingSL}
                onChange={(e) => setTrailingSL(parseFloat(e.target.value) || 1)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-slate-300 font-mono"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Auto Square-Off (IST)
              </label>
              <input
                type="text"
                value={autoSquareOff}
                onChange={(e) => setAutoSquareOff(e.target.value)}
                className="w-full bg-[#090D16] border border-slate-700 rounded px-2.5 py-1.5 text-xs text-slate-300 font-mono"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Pre-Deployed Quantitative Strategies Catalog */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5">
        <div className="mb-4">
          <h3 className="text-sm font-bold text-white">
            Pre-Deployed Strategies Catalog
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Institutional-grade algorithms ready for instant backtesting and paper execution
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {strategies.map((strat) => (
            <div
              key={strat.id}
              className="bg-[#090D16] border border-slate-800 p-4 rounded-xl flex flex-col justify-between gap-3 hover:border-slate-700 transition-colors"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="font-bold text-white text-xs">
                    {strat.name}
                  </span>
                  <div className="flex items-center gap-1">
                    {strat.strategyType === 'MULTI_LEG_OPTIONS' && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded font-mono font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                        MULTI-LEG
                      </span>
                    )}
                    {strat.strategyType === 'ORB_BREAKOUT' && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded font-mono font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                        ORB 15M
                      </span>
                    )}
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded font-bold ${
                        strat.segment === 'FNO'
                          ? 'bg-indigo-950 text-indigo-300 border border-indigo-800/50'
                          : 'bg-emerald-950 text-emerald-300 border border-emerald-800/50'
                      }`}
                    >
                      {strat.segment} · {strat.symbol}
                    </span>
                  </div>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {strat.description}
                </p>

                {/* Multi-Leg / Adjustment Badge */}
                {strat.multiLegs && strat.multiLegs.length > 0 && (
                  <div className="mt-2 px-2.5 py-1.5 bg-[#060911] border border-slate-800/80 rounded-lg text-[11px] font-mono text-slate-300 space-y-1">
                    <div className="text-indigo-300 flex items-center gap-1 font-semibold">
                      <Repeat className="w-3 h-3 text-indigo-400" />
                      <span>Legs: {strat.multiLegs.map((l) => `${l.action} ${l.targetPremium ? `₹${l.targetPremium}` : l.strikeSelection} ${l.optionType}`).join(' + ')}</span>
                    </div>
                    {strat.adjustmentRules && strat.adjustmentRules[0] && (
                      <div className="text-amber-400 text-[10px] flex items-center gap-1">
                        <Zap className="w-2.5 h-2.5 text-amber-400" />
                        <span>Adjustment: Any Leg ≥ ₹{strat.adjustmentRules[0].triggerValue} ➔ Square Off All & Re-enter Loop</span>
                      </div>
                    )}
                  </div>
                )}

                {/* ORB Breakout Badge */}
                {strat.orbConfig && (
                  <div className="mt-2 px-2.5 py-1.5 bg-[#060911] border border-slate-800/80 rounded-lg text-[11px] font-mono text-amber-300 flex items-center gap-1.5">
                    <Clock className="w-3 h-3 text-amber-400" />
                    <span>Range {strat.orbConfig.rangeStartTime}–{strat.orbConfig.rangeEndTime} IST · Dual Breakout · Square-off {strat.orbConfig.squareOffTime} IST</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 mt-3 text-[11px] font-mono text-slate-400">
                  <span>TF: {strat.timeframe}</span>
                  <span>·</span>
                  <span>SL: {strat.stopLossPercent}%</span>
                  <span>·</span>
                  <span>Target: {strat.targetPercent}%</span>
                  {strat.fnoConfig && <span>· Lots: {strat.fnoConfig.numLots}</span>}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800/80">
                <button
                  type="button"
                  onClick={() => handleLoadStrategyForEdit(strat)}
                  className="px-2.5 py-1.5 text-xs font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors flex items-center gap-1"
                  title="Edit Strategy Specification"
                >
                  <Pencil className="w-3 h-3 text-indigo-400" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteConfirmStrat(strat)}
                  className="px-2.5 py-1.5 text-xs font-semibold text-rose-300 bg-rose-950/40 hover:bg-rose-900/60 border border-rose-800/50 rounded-md transition-colors flex items-center gap-1"
                  title="Delete Strategy"
                >
                  <Trash2 className="w-3 h-3 text-rose-400" />
                  <span>Delete</span>
                </button>
                <button
                  type="button"
                  onClick={() => onRunBacktest(strat)}
                  className="px-3 py-1.5 text-xs font-semibold text-indigo-300 bg-indigo-950/60 hover:bg-indigo-900 border border-indigo-800/60 rounded-md transition-colors"
                >
                  Backtest
                </button>
                <button
                  type="button"
                  onClick={() => onDeployBot(strat.id)}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-md transition-colors flex items-center gap-1"
                >
                  <Play className="w-3 h-3" />
                  <span>Deploy Bot</span>
                </button>
                {onDeployLive && (
                  <button
                    type="button"
                    onClick={() => onDeployLive(strat)}
                    className="px-3 py-1.5 text-xs font-bold text-indigo-200 bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/50 rounded-md transition-colors flex items-center gap-1"
                  >
                    {caps.allowLiveBrokerDeploy || currentUser.role === 'admin' ? (
                      <Crown className="w-3 h-3 text-amber-300" />
                    ) : (
                      <Lock className="w-3 h-3 text-amber-300" />
                    )}
                    <span>Deploy Live</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Delete Strategy Confirmation Modal */}
      {deleteConfirmStrat && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0F172A] border border-rose-900/60 rounded-2xl w-full max-w-md p-6 shadow-2xl relative">
            <div className="flex items-center gap-2 mb-2 text-rose-400">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <h3 className="text-base font-bold text-white">Delete Strategy from Library?</h3>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed mb-4">
              Are you sure you want to permanently delete <strong>{deleteConfirmStrat.name}</strong>?
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeleteConfirmStrat(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  deleteStrategy(deleteConfirmStrat.id);
                  setSuccessToast(`Deleted strategy "${deleteConfirmStrat.name}"`);
                  setDeleteConfirmStrat(null);
                  setTimeout(() => setSuccessToast(null), 3000);
                }}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-500 rounded-lg transition-colors flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Strategy</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
