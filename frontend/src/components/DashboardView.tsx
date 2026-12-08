import React, { useState } from 'react';
import { useTrading } from '../context/TradingContext';
import { getTierCapabilities, formatToIST, getOfficialNseLotSize } from '../core/calculations';
import { PaperBot } from '../types/trading';
import {
  Play,
  Pause,
  XCircle,
  TrendingUp,
  TrendingDown,
  Layers,
  Sparkles,
  Plus,
  Info,
  Sliders,
  ArrowUpRight,
  Lock,
  Crown,
  Pencil,
  Trash2,
  AlertCircle,
  X,
  ArrowRightLeft,
  AlertOctagon,
  Power,
  ShieldCheck,
} from 'lucide-react';
import { Rupee } from './Currency';
import { CumulativePnlChart } from './CumulativePnlChart';

interface DashboardViewProps {
  onNavigateToStudio: () => void;
  onNavigateToSuggestions: () => void;
  onNavigateToAnalytics?: () => void;
  onNavigateToOptions?: () => void;
  onNavigateToSettings?: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  onNavigateToStudio,
  onNavigateToSuggestions,
  onNavigateToAnalytics,
  onNavigateToOptions,
  onNavigateToSettings,
}) => {
  const {
    currentUser,
    activeSegment,
    isLiveFeedActive,
    marketSessionOpen,
    liveFeedError,
    paperBots,
    tradeHistory,
    pauseBot,
    resumeBot,
    squareOffBot,
    killSingleBot,
    deleteBot,
    updateBot,
    setIsUpgradeModalOpen,
    algoEngineHalted,
    resumeAlgoEngine,
    setIsKillSwitchModalOpen,
    lastRiskAlert,
    clearRiskAlert,
  } = useTrading();

  const caps = getTierCapabilities(currentUser.tier);
  const [notification, setNotification] = useState<string | null>(null);

  // Edit and Delete Bot Modal States
  const [editingBot, setEditingBot] = useState<PaperBot | null>(null);
  const [deleteConfirmBot, setDeleteConfirmBot] = useState<PaperBot | null>(null);
  const [editCapital, setEditCapital] = useState<number>(50000);
  const [editStopLoss, setEditStopLoss] = useState<number>(0);
  const [editTarget, setEditTarget] = useState<number>(0);
  const [editQuantity, setEditQuantity] = useState<number>(130);
  const [editLots, setEditLots] = useState<number>(2);

  const getBotSymbol = (bot: PaperBot): string => {
    const raw = (bot.contractDisplay || bot.strategyName || '').toUpperCase();
    if (raw.includes('BANKNIFTY')) return 'BANKNIFTY';
    if (raw.includes('FINNIFTY')) return 'FINNIFTY';
    if (raw.includes('MIDCPNIFTY')) return 'MIDCPNIFTY';
    if (raw.includes('SENSEX')) return 'SENSEX';
    if (raw.includes('NIFTY')) return 'NIFTY';
    if (raw.includes('RELIANCE')) return 'RELIANCE';
    if (raw.includes('TCS')) return 'TCS';
    if (raw.includes('INFY')) return 'INFY';
    if (raw.includes('HDFCBANK')) return 'HDFCBANK';
    return 'NIFTY';
  };

  const handleEditLotsChange = (lotsVal: number, botLotSize: number) => {
    const l = Math.max(1, lotsVal);
    setEditLots(l);
    setEditQuantity(l * botLotSize);
  };

  const handleEditQuantityChange = (qtyVal: number, botLotSize: number) => {
    const q = Math.max(1, qtyVal);
    setEditQuantity(q);
    setEditLots(Math.max(1, Math.round(q / botLotSize)));
  };

  // Filter bots by segment if selected
  const filteredBots = paperBots.filter((bot) => {
    if (activeSegment === 'ALL') return true;
    return bot.segment === activeSegment;
  });

  const filteredTrades = tradeHistory.filter((tr) => {
    if (activeSegment === 'ALL') return true;
    return tr.segment === activeSegment;
  });

  const activeBotCount = paperBots.filter((b) => b.status === 'active').length;
  const botLimit = caps.maxActiveBots >= 999 ? 'Unlimited' : String(caps.maxActiveBots);

  // Metrics
  const totalUnrealizedPnl = filteredBots.reduce(
    (acc, b) => (b.status === 'active' ? acc + b.currentPnl - (b.realizedPnl || 0) : acc),
    0
  );
  const totalRealizedPnl = filteredTrades.reduce((acc, t) => acc + t.netPnl, 0);
  const totalBrokAndTaxes = filteredTrades.reduce((acc, t) => acc + t.brokerageAndTaxes, 0);

  const totalTradesCount = filteredTrades.length;
  const winningTradesCount = filteredTrades.filter((t) => t.netPnl > 0).length;
  const winRate =
    totalTradesCount > 0
      ? Number(((winningTradesCount / totalTradesCount) * 100).toFixed(1))
      : 0;

  const handleActionToast = (msg: string) => {
    setNotification(msg);
    setTimeout(() => setNotification(null), 3500);
  };

  const openEditModal = (bot: PaperBot) => {
    setEditingBot(bot);
    setEditCapital(bot.allocatedCapital);
    setEditStopLoss(bot.activePosition?.stopLoss || 0);
    setEditTarget(bot.activePosition?.target || 0);

    const sym = getBotSymbol(bot);
    const lotSize = getOfficialNseLotSize(sym, bot.segment);
    const rawQty = bot.activePosition?.quantity || (bot.activeOptionPositions?.reduce((sum, leg) => sum + leg.quantity, 0) || 0) || (bot.segment === 'FNO' ? lotSize * 2 : 100);
    setEditQuantity(rawQty);
    setEditLots(Math.max(1, Math.round(rawQty / lotSize)));
  };

  const handleSaveEdit = () => {
    if (!editingBot) return;
    updateBot(editingBot.id, {
      allocatedCapital: editCapital,
      activePosition: editingBot.activePosition
        ? {
            ...editingBot.activePosition,
            stopLoss: Number(editStopLoss),
            target: Number(editTarget),
            quantity: Number(editQuantity),
          }
        : undefined,
    });
    handleActionToast(`Updated parameters for ${editingBot.strategyName}`);
    setEditingBot(null);
  };

  const handleConfirmDelete = () => {
    if (!deleteConfirmBot) return;
    const deleted = deleteBot(deleteConfirmBot.id);
    handleActionToast(deleted
      ? `Deleted deployed virtual strategy ${deleteConfirmBot.strategyName}`
      : 'The strategy was not deleted because an open paper position has no fresh verified quote for square-off.');
    setDeleteConfirmBot(null);
  };

  return (
    <div className="space-y-6">
      {/* Global Risk / Margin Fallback Alert */}
      {lastRiskAlert && (
        <div
          role="alert"
          className="p-3.5 bg-rose-950/70 border border-rose-600/70 text-rose-100 text-xs rounded-xl flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{lastRiskAlert}</span>
          </div>
          <button
            type="button"
            onClick={clearRiskAlert}
            className="text-rose-200 hover:text-white shrink-0"
            aria-label="Dismiss risk alert"
          >
            ✕
          </button>
        </div>
      )}

      {/* Algo Engine Halted Banner (After Emergency Kill Switch) */}
      {algoEngineHalted && (
        <div className="p-4 bg-rose-950/60 border-2 border-rose-600 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5">
            <AlertOctagon className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <strong className="text-white block">
                EMERGENCY KILL SWITCH ACTIVE — ALGO ENGINE HALTED
              </strong>
              <span className="text-rose-200">
                Local virtual bots are halted. No real broker positions were changed. Resume only after verifying your strategy rules.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={resumeAlgoEngine}
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold whitespace-nowrap shrink-0"
          >
            Resume Algo Engine
          </button>
        </div>
      )}

      {/* Compact Risk Governance & Broker Status Strip */}
      <div className="bg-[#0C111E] border border-slate-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-slate-300 font-semibold">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>
              SL Jump Market Exit:{' '}
              <strong className={currentUser.settings?.squareOffOnSlJump ? 'text-emerald-400' : 'text-amber-300'}>
                {currentUser.settings?.squareOffOnSlJump ? 'YES' : 'NO'}
              </strong>
            </span>
          </span>
          <span className="text-slate-600">|</span>
          <span className="text-slate-300">
            Sequence: <strong className="text-emerald-300 font-mono">BUY → SELL</strong>
          </span>
          <span className="text-slate-600">|</span>
          <span className="text-slate-300 font-mono tabular-nums">
            Avail Paper Margin:{' '}
            <strong className="text-white">
              <Rupee amount={Math.max(0, currentUser.virtualBalance - currentUser.utilizedMargin)} />
            </strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="px-3 py-1 rounded-lg border border-slate-700 bg-slate-900 text-slate-300 font-bold inline-flex items-center gap-1.5">
            <Power className="w-3.5 h-3.5" />
            <span>Virtual mode only</span>
          </span>

          <button
            type="button"
            onClick={() => setIsKillSwitchModalOpen(true)}
            className="px-3 py-1 rounded-lg bg-rose-700 hover:bg-rose-600 text-white font-bold inline-flex items-center gap-1.5 transition-colors"
          >
            <AlertOctagon className="w-3.5 h-3.5" />
            <span>Global Kill Switch</span>
          </button>
        </div>
      </div>

      {/* Toast alert */}
      {notification && (
        <div className="p-3 bg-indigo-950/80 border border-indigo-700/60 text-indigo-200 text-xs rounded-lg flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-indigo-400" />
            <span>{notification}</span>
          </div>
          <button
            onClick={() => setNotification(null)}
            className="text-slate-400 hover:text-white"
          >
            ✕
          </button>
        </div>
      )}

      {/* Portfolio Overview KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {/* Virtual Capital */}
        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="text-xs font-semibold text-slate-400 mb-1">
            Virtual Balance (INR)
          </div>
          <div className="text-xl font-bold font-mono text-white tabular-nums">
            <Rupee
              amount={currentUser.virtualBalance}
              iconClassName="w-4 h-4 inline -mt-0.5 mr-0.5 text-slate-300"
            />
          </div>
          <div className="text-[11px] text-slate-400 mt-1 flex items-center gap-1">
            <span>Paper Trading Margin</span>
          </div>
        </div>

        {/* Live Unrealized P&L */}
        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="text-xs font-semibold text-slate-400 mb-1">
            Unrealized Live P&L
          </div>
          <div
            className={`text-xl font-bold font-mono tabular-nums flex items-center gap-1.5 ${
              totalUnrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {totalUnrealizedPnl >= 0 ? (
              <TrendingUp className="w-5 h-5" />
            ) : (
              <TrendingDown className="w-5 h-5" />
            )}
            <Rupee
              amount={totalUnrealizedPnl}
              showPlusSign={true}
              iconClassName="w-4 h-4 inline -mt-0.5 mr-0.5"
            />
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {activeBotCount} Bot{activeBotCount === 1 ? '' : 's'} Active
          </div>
        </div>

        {/* Net Realized P&L */}
        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="text-xs font-semibold text-slate-400 mb-1">
            Net Realized P&L
          </div>
          <div
            className={`text-xl font-bold font-mono tabular-nums ${
              totalRealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            <Rupee
              amount={totalRealizedPnl}
              showPlusSign={true}
              iconClassName="w-4 h-4 inline -mt-0.5 mr-0.5"
            />
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Taxes & STT: <Rupee amount={totalBrokAndTaxes} iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5" />
          </div>
        </div>

        {/* Win Rate */}
        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="text-xs font-semibold text-slate-400 mb-1">
            Historical Win Rate
          </div>
          <div className="text-xl font-bold font-mono text-white tabular-nums">
            {winRate}%
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {winningTradesCount} of {totalTradesCount} Trades Won
          </div>
        </div>

        {/* Active Bots vs. Tier Limit */}
        <div className="bg-[#121A2D] border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-semibold text-slate-400">Bot Quota</span>
            {currentUser.tier !== 'elite' && (
              <button
                onClick={() => setIsUpgradeModalOpen(true)}
                className="text-[10px] text-indigo-400 hover:text-indigo-300 font-semibold"
              >
                Upgrade
              </button>
            )}
          </div>
          <div className="text-xl font-bold font-mono text-white tabular-nums">
            {activeBotCount} / {botLimit}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {caps.label} Package ({botLimit} Bots)
          </div>
        </div>
      </div>

      {/* Cumulative Strategy P&L Curve with Recharts */}
      <CumulativePnlChart onNavigateToAnalytics={onNavigateToAnalytics} />

      {/* Quant Analytics Suite Direct Access Banner */}
      {onNavigateToAnalytics && (
        <div className="bg-[#0C1222] border border-indigo-900/40 rounded-xl p-4 flex flex-col md:flex-row items-center justify-between gap-4 shadow-md">
          <div className="flex items-center gap-3">
            <span className="p-2.5 rounded-lg bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 shrink-0">
              <Sliders className="w-5 h-5" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-white">Quantitative Analytics Lab</span>
                {caps.allowQuantAnalyticsLab ? (
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    QUANT ELITE UNLOCKED
                  </span>
                ) : (
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/30 flex items-center gap-1">
                    <Lock className="w-2.5 h-2.5" />
                    <span>QUANT ELITE EXCLUSIVE</span>
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Multi-leg options payoff geometry, Monte Carlo 2,500-path VaR simulations, MAE/MFE execution scatter, Indian regulatory STT/GST friction waterfall, and live NIFTY regime classifier.
              </p>
            </div>
          </div>
          <button
            onClick={onNavigateToAnalytics}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm transition-all whitespace-nowrap flex items-center gap-1.5 shrink-0"
          >
            {caps.allowQuantAnalyticsLab ? (
              <>
                <span>Launch Quant Lab</span>
                <ArrowUpRight className="w-4 h-4" />
              </>
            ) : (
              <>
                <Crown className="w-3.5 h-3.5 text-amber-300" />
                <span>Inspect Quant Lab (Elite)</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Quick Launch & Suggestions Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-indigo-950/40 to-slate-900 border border-slate-800 rounded-xl p-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <span>Algorithmic Execution Studio</span>
            <span className="text-[11px] px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
              Indian Markets
            </span>
          </h2>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl">
            Build bespoke strategies for Equity (Cash) and F&O (Index Options / Futures) using natural language prompts, or execute pre-vetted AI swing trades.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {onNavigateToOptions && (
            <button
              onClick={onNavigateToOptions}
              className="px-4 py-2 text-xs font-semibold text-emerald-300 bg-emerald-950/70 hover:bg-emerald-900 border border-emerald-700/60 rounded-lg transition-colors flex items-center gap-1.5"
            >
              <Layers className="w-3.5 h-3.5 text-emerald-400" />
              <span>Options &amp; Heatmap</span>
            </button>
          )}
          <button
            onClick={onNavigateToSuggestions}
            className="px-4 py-2 text-xs font-semibold text-indigo-300 bg-indigo-950/80 hover:bg-indigo-900 border border-indigo-800/60 rounded-lg transition-colors flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
            <span>AI Suggestion Box</span>
          </button>
          <button
            onClick={onNavigateToStudio}
            className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg shadow-sm transition-colors flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Strategy</span>
          </button>
        </div>
      </div>

      {/* Active Running Paper Bots */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-white">
              Active Paper Trading Bots
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Virtual positions are marked from live underlying quotes. F&amp;O bots wait for real option quotes.
            </p>
          </div>
          <span className="font-mono text-xs text-slate-400 tabular-nums">
            {filteredBots.length} Deployed
          </span>
        </div>

        {!isLiveFeedActive && <div role="status" className={`border-t px-5 py-2 text-xs ${marketSessionOpen === false ? 'border-amber-900/70 bg-amber-950/30 text-amber-200' : 'border-rose-900/70 bg-rose-950/30 text-rose-200'}`}>
          {marketSessionOpen === false
            ? 'The market is closed. Showing Dhan’s last returned prices; live P&L updates resume during market hours.'
            : `Live market quotes are unavailable. Live P&amp;L updates are paused.${liveFeedError ? ` ${liveFeedError}` : ''}`}
        </div>}

        {filteredBots.length === 0 ? (
          <div className="p-8 text-center">
            <Layers className="w-10 h-10 text-slate-600 mx-auto mb-2" />
            <p className="text-sm font-semibold text-slate-300">
              No paper trading bots running in {activeSegment === 'ALL' ? 'any segment' : activeSegment}
            </p>
            <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
              Launch an algorithmic bot from the Strategy Studio or one-click deploy from the AI Suggestion Box.
            </p>
            <div className="mt-4 flex items-center justify-center gap-3">
              <button
                onClick={onNavigateToStudio}
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors"
              >
                Go to Strategy Studio
              </button>
              <button
                onClick={onNavigateToSuggestions}
                className="px-3.5 py-1.5 text-xs font-semibold text-indigo-300 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
              >
                View AI Suggestions
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800/80 bg-slate-900/50 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  <th className="py-3 px-4">Strategy & Instrument</th>
                  <th className="py-3 px-4">Segment</th>
                  <th className="py-3 px-4">Entry Time (IST)</th>
                  <th className="py-3 px-4">Position / Lots</th>
                  <th className="py-3 px-4 text-right">Entry Price</th>
                  <th className="py-3 px-4 text-right">Current Price</th>
                  <th className="py-3 px-4 text-right">Stop Loss / Target</th>
                  <th className="py-3 px-4 text-right">Live P&L</th>
                  <th className="py-3 px-4 text-center">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-xs font-mono">
                {filteredBots.map((bot) => {
                  const isPnlPositive = bot.currentPnl >= 0;
                  const isStopped = bot.status === 'stopped';
                  const isPaused = bot.status === 'paused';
                  const optionPositions = bot.activeOptionPositions || [];
                  const hasOpenPosition = Boolean(bot.activePosition || optionPositions.length);
                  const pauseReason = isPaused
                    ? [...(bot.orderSequenceLog || [])].reverse().find((line) => line.startsWith('PAUSED ·'))
                    : undefined;

                  return (
                    <tr
                      key={bot.id}
                      className="hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 font-sans">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-white">
                            {bot.strategyName}
                          </span>
                          {bot.executionMode === 'LIVE_BROKER' ? (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-600/60">
                              LIVE BROKER · {(bot.executionBroker || 'API').toUpperCase()}
                            </span>
                          ) : (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                              VIRTUAL PAPER
                            </span>
                          )}
                          {bot.killedIndividually && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-950 text-rose-300 border border-rose-700/60">
                              KILLED
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          {bot.contractDisplay}
                        </div>
                        {pauseReason && <div role="status" className="mt-1 max-w-[28rem] whitespace-normal break-words text-[10px] leading-4 text-amber-300">
                          {pauseReason.replace(/^PAUSED\s*·\s*/, '')}
                        </div>}
                      </td>

                      <td className="py-3 px-4 font-sans">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${
                            bot.segment === 'FNO'
                              ? 'bg-indigo-950 text-indigo-300 border border-indigo-800/50'
                              : 'bg-emerald-950 text-emerald-300 border border-emerald-800/50'
                          }`}
                        >
                          {bot.segment === 'FNO' ? 'F&O' : 'EQUITY'}
                        </span>
                      </td>

                      <td className="py-3 px-4 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                        {bot.activePosition?.entryTime || optionPositions[0]?.entryTime || (bot.createdAt ? formatToIST(bot.createdAt) : '-')}
                      </td>

                      <td className="py-3 px-4 tabular-nums text-slate-300">
                        {bot.activePosition ? (
                          <span>
                            {bot.activePosition.quantity}{' '}
                            {bot.segment === 'FNO' ? 'qty (lots)' : 'shares'}
                          </span>
                        ) : optionPositions.length ? (
                          <div className="space-y-1">
                            <div>{optionPositions.length} option leg{optionPositions.length === 1 ? '' : 's'}</div>
                            {optionPositions.map((position) => (
                              <div key={position.legId} className="text-[10px] text-slate-400">
                                {position.action} {position.tradingSymbol} · {position.quantity}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-slate-500 font-sans italic">
                            No open position
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right tabular-nums text-slate-300">
                        {bot.activePosition ? (
                          <Rupee
                            amount={bot.activePosition.entryPrice}
                            iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5"
                          />
                        ) : optionPositions.length ? (
                          <div className="space-y-1 text-[10px]">
                            {optionPositions.map((position) => <div key={position.legId}>{position.tradingSymbol}: <Rupee amount={position.entryPrice} /></div>)}
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>

                      <td className="py-3 px-4 text-right tabular-nums font-semibold text-slate-100">
                        {bot.activePosition ? (
                          <Rupee
                            amount={bot.activePosition.currentPrice}
                            iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5"
                          />
                        ) : optionPositions.length ? (
                          <div className="space-y-1 text-[10px]">
                            {optionPositions.map((position) => <div key={position.legId}>{position.tradingSymbol}: <Rupee amount={position.currentPrice} /></div>)}
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>

                      <td className="py-3 px-4 text-right tabular-nums text-[11px] text-slate-400">
                        {bot.activePosition ? (
                          <div>
                            <span className="text-rose-400">
                              SL: <Rupee amount={bot.activePosition.stopLoss} iconClassName="w-2 h-2 inline -mt-0.5" />
                            </span>
                            <span className="mx-1">/</span>
                            <span className="text-emerald-400">
                              TP: <Rupee amount={bot.activePosition.target} iconClassName="w-2 h-2 inline -mt-0.5" />
                            </span>
                          </div>
                        ) : optionPositions.length ? (
                          <div className="space-y-1 text-[10px]">
                            {optionPositions.map((position) => (
                              <div key={position.legId}>
                                <span className="text-rose-400">SL {position.stopLoss > 0 ? <Rupee amount={position.stopLoss} /> : 'off'}</span>
                                <span className="mx-1 text-slate-600">/</span>
                                <span className="text-emerald-400">TP {position.target > 0 ? <Rupee amount={position.target} /> : 'off'}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>

                      <td
                        className={`py-3 px-4 text-right tabular-nums font-bold ${
                          isPnlPositive ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {hasOpenPosition ? (
                          <div>
                            <Rupee
                              amount={bot.currentPnl}
                              showPlusSign={true}
                              iconClassName="w-3 h-3 inline -mt-0.5 mr-0.5"
                            />
                            <span className="text-[10px] ml-1 opacity-80">
                              ({isPnlPositive ? '+' : ''}
                              {bot.currentPnlPercent}%)
                            </span>
                          </div>
                        ) : (
                          '₹0.00'
                        )}
                      </td>

                      <td className="py-3 px-4 text-center font-sans">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                            bot.status === 'active'
                              ? 'bg-emerald-950/80 text-emerald-400 border border-emerald-800/60'
                              : isPaused
                              ? 'bg-amber-950/80 text-amber-400 border border-amber-800/60'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {bot.status.toUpperCase()}
                        </span>
                      </td>

                      <td className="py-3 px-4 text-right font-sans">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {/* Rule 9: Individual Strategy Killing Switch */}
                          {!isStopped && (
                            <button
                              type="button"
                              onClick={() => {
                                const res = killSingleBot(bot.id);
                                handleActionToast(res.message);
                              }}
                              className="px-2 py-1 text-[11px] font-bold text-white bg-rose-700 hover:bg-rose-600 rounded transition-colors flex items-center gap-1"
                              title="Individual Strategy Kill Switch: Square off & stop this strategy immediately"
                            >
                              <XCircle className="w-3 h-3" />
                              <span>Kill Strategy</span>
                            </button>
                          )}

                          {bot.status === 'active' && hasOpenPosition && (
                            <button
                              type="button"
                              onClick={() => {
                                const squaredOff = squareOffBot(bot.id);
                                handleActionToast(
                                  squaredOff ? `Squared off position for ${bot.contractDisplay}` : bot.segment === 'FNO' && bot.activePosition && !optionPositions.length
                                    ? 'Legacy F&O position remains open because it has no verified option contract.'
                                    : 'Position remains open because its verified quote is stale or unavailable.'
                                );
                              }}
                              className="px-2 py-1 text-[11px] font-medium text-rose-300 bg-rose-950/60 hover:bg-rose-900 border border-rose-800/60 rounded transition-colors"
                              title="Square Off Immediately"
                            >
                              Square Off
                            </button>
                          )}

                          {bot.status === 'active' ? (
                            <button
                              type="button"
                              onClick={() => {
                                pauseBot(bot.id);
                                handleActionToast(`Paused ${bot.strategyName}`);
                              }}
                              className="p-1 text-slate-400 hover:text-amber-400 hover:bg-slate-800 rounded transition-colors"
                              title="Pause Bot"
                            >
                              <Pause className="w-3.5 h-3.5" />
                            </button>
                          ) : isPaused ? (
                            <button
                              type="button"
                              onClick={() => {
                                resumeBot(bot.id);
                                handleActionToast(`Resumed ${bot.strategyName}`);
                              }}
                              className="p-1 text-slate-400 hover:text-emerald-400 hover:bg-slate-800 rounded transition-colors"
                              title="Resume Bot"
                            >
                              <Play className="w-3.5 h-3.5" />
                            </button>
                          ) : null}

                          <button
                            type="button"
                            onClick={() => openEditModal(bot)}
                            className="px-2 py-1 text-[11px] font-medium text-indigo-300 bg-indigo-950/60 hover:bg-indigo-900 border border-indigo-800/60 rounded transition-colors flex items-center gap-1"
                            title="Edit Parameters & Targets"
                          >
                            <Pencil className="w-3 h-3 text-indigo-400" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setDeleteConfirmBot(bot)}
                            className="px-2 py-1 text-[11px] font-medium text-rose-300 bg-rose-950/40 hover:bg-rose-900/60 border border-rose-800/50 rounded transition-colors flex items-center gap-1"
                            title="Delete Deployed Virtual Strategy"
                          >
                            <Trash2 className="w-3 h-3 text-rose-400" />
                            <span>Delete</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Completed Trades & STT Breakdown */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-white">
              Recent Executed Trades (Paper Ledger)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Includes simulated NSE brokerage, STT (Securities Transaction Tax), GST, and stamp duty
            </p>
          </div>
          <span className="font-mono text-xs text-slate-400 tabular-nums">
            {filteredTrades.length} Trades Completed
          </span>
        </div>

        {filteredTrades.length === 0 ? (
          <div className="p-8 text-center text-slate-500 text-xs">
            No completed paper trades yet. When active bots hit target, stop-loss, or square off, completed trade logs appear here.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800/80 bg-slate-900/50 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  <th className="py-3 px-4">Instrument</th>
                  <th className="py-3 px-4">Segment</th>
                  <th className="py-3 px-4">Entry Time (IST)</th>
                  <th className="py-3 px-4">Exit Time (IST)</th>
                  <th className="py-3 px-4">Side / Qty</th>
                  <th className="py-3 px-4 text-right">Entry Price</th>
                  <th className="py-3 px-4 text-right">Exit Price</th>
                  <th className="py-3 px-4 text-right">Gross P&L</th>
                  <th className="py-3 px-4 text-right">STT & Taxes</th>
                  <th className="py-3 px-4 text-right">Net Realized P&L</th>
                  <th className="py-3 px-4 text-center">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-xs font-mono">
                {filteredTrades.map((trade) => {
                  const isPositive = trade.netPnl >= 0;
                  return (
                    <tr
                      key={trade.id}
                      className="hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 font-sans">
                        <div className="font-semibold text-white">
                          {trade.contractDisplay}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {trade.strategyName}
                        </div>
                      </td>

                      <td className="py-3 px-4 font-sans">
                        <span className="text-[10px] text-slate-400">
                          {trade.segment}
                        </span>
                      </td>

                      <td className="py-3 px-4 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                        {trade.entryTime || '-'}
                      </td>

                      <td className="py-3 px-4 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                        {trade.exitTime || '-'}
                      </td>

                      <td className="py-3 px-4 tabular-nums">
                        <span
                          className={`font-semibold mr-1 ${
                            trade.side === 'BUY'
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {trade.side}
                        </span>
                        <span className="text-slate-400">{trade.quantity}</span>
                      </td>

                      <td className="py-3 px-4 text-right tabular-nums text-slate-300">
                        <Rupee amount={trade.entryPrice} iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5" />
                      </td>

                      <td className="py-3 px-4 text-right tabular-nums text-slate-300">
                        <Rupee amount={trade.exitPrice} iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5" />
                      </td>

                      <td className="py-3 px-4 text-right tabular-nums text-slate-400">
                        <Rupee amount={trade.grossPnl} iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5" />
                      </td>

                      <td className="py-3 px-4 text-right tabular-nums text-rose-400/80">
                        -<Rupee amount={trade.brokerageAndTaxes} iconClassName="w-2.5 h-2.5 inline -mt-0.5 mr-0.5" />
                      </td>

                      <td
                        className={`py-3 px-4 text-right tabular-nums font-bold ${
                          isPositive ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        <Rupee
                          amount={trade.netPnl}
                          showPlusSign={true}
                          iconClassName="w-3 h-3 inline -mt-0.5 mr-0.5"
                        />
                      </td>

                      <td className="py-3 px-4 text-center font-sans">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                            trade.status === 'TARGET_HIT'
                              ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                              : trade.status === 'SL_HIT'
                              ? 'bg-rose-950 text-rose-400 border border-rose-800'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {trade.status.replace('_', ' ')}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Edit Deployed Bot Modal */}
      {editingBot && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0F172A] border border-slate-700 rounded-2xl w-full max-w-lg p-6 shadow-2xl relative">
            <button
              onClick={() => setEditingBot(null)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2 mb-1">
              <Pencil className="w-4 h-4 text-indigo-400" />
              <h3 className="text-base font-bold text-white">Edit Deployed Virtual Strategy</h3>
            </div>
            <p className="text-xs text-slate-400 mb-5">
              Modify capital allocation and execution parameters for <strong>{editingBot.contractDisplay}</strong>.
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Strategy Title
                </label>
                <input
                  type="text"
                  disabled
                  value={editingBot.strategyName}
                  className="w-full bg-[#090D16] border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-400 font-mono"
                />
              </div>

              <div className="grid grid-cols-1 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Allocated Capital (INR)
                  </label>
                  <input
                    type="number"
                    value={editCapital}
                    onChange={(e) => setEditCapital(Number(e.target.value))}
                    className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white font-mono"
                  />
                </div>

                {/* Sizing Parameters (Lots ⇄ Quantity) */}
                {(() => {
                  const botSym = getBotSymbol(editingBot);
                  const botLotSize = getOfficialNseLotSize(botSym, editingBot.segment);

                  return editingBot.segment === 'FNO' ? (
                    <div className="p-3 bg-[#090D16] border border-slate-800 rounded-lg space-y-2">
                      <div className="flex items-center justify-between text-xs font-mono">
                        <span className="text-slate-300 font-semibold flex items-center gap-1.5">
                          <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-400" />
                          Position Sizing (Lots ⇄ Quantity)
                        </span>
                        <span className="text-emerald-400 text-[10px] bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20 font-bold">
                          1 Lot = {botLotSize} Units (NSE)
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-[11px] font-semibold text-slate-300">Lots</label>
                            <span className="text-[10px] text-slate-400 font-mono">1L = {botLotSize}</span>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleEditLotsChange(editLots - 1, botLotSize)}
                              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-xs font-mono"
                            >
                              -
                            </button>
                            <input
                              type="number"
                              min={1}
                              max={100}
                              value={editLots}
                              onChange={(e) => handleEditLotsChange(parseInt(e.target.value) || 1, botLotSize)}
                              className="w-full bg-[#05070D] border border-slate-700 rounded px-2 py-1 text-xs text-white font-mono text-center focus:outline-none focus:border-indigo-500"
                            />
                            <button
                              type="button"
                              onClick={() => handleEditLotsChange(editLots + 1, botLotSize)}
                              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-xs font-mono"
                            >
                              +
                            </button>
                          </div>
                        </div>

                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-[11px] font-semibold text-emerald-400">Total Quantity</label>
                            <span className="text-[10px] text-emerald-500 font-mono">Auto-syncs</span>
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleEditQuantityChange(editQuantity - botLotSize, botLotSize)}
                              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-xs font-mono"
                            >
                              -
                            </button>
                            <input
                              type="number"
                              min={botLotSize}
                              step={botLotSize}
                              value={editQuantity}
                              onChange={(e) => handleEditQuantityChange(parseInt(e.target.value) || botLotSize, botLotSize)}
                              className="w-full bg-[#05070D] border border-slate-700 rounded px-2 py-1 text-xs text-emerald-400 font-mono text-center focus:outline-none focus:border-emerald-500"
                            />
                            <button
                              type="button"
                              onClick={() => handleEditQuantityChange(editQuantity + botLotSize, botLotSize)}
                              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-xs font-mono"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="text-[10px] font-mono text-slate-400 flex items-center justify-between pt-1 border-t border-slate-800/80">
                        <span>Formula:</span>
                        <span className="text-emerald-400 font-semibold">{editLots} Lots × {botLotSize} Units = {editQuantity} Total Units</span>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1">
                          Quantity (Shares)
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={editQuantity}
                          onChange={(e) => {
                            const val = Math.max(1, Number(e.target.value) || 1);
                            setEditQuantity(val);
                            setEditLots(val);
                          }}
                          className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white font-mono"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs font-semibold text-slate-300">Lots (NSE Cash)</label>
                          <span className="text-[10px] text-slate-400 font-mono">1 Lot = 1 Share</span>
                        </div>
                        <input
                          type="number"
                          min={1}
                          value={editLots}
                          onChange={(e) => {
                            const val = Math.max(1, Number(e.target.value) || 1);
                            setEditLots(val);
                            setEditQuantity(val);
                          }}
                          className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white font-mono"
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>

              {editingBot.activePosition && (
                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-800">
                  <div>
                    <label className="block text-xs font-semibold text-rose-300 mb-1">
                      Stop Loss (INR Price)
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      value={editStopLoss}
                      onChange={(e) => setEditStopLoss(Number(e.target.value))}
                      className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-rose-400 font-mono"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-emerald-300 mb-1">
                      Target (INR Price)
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      value={editTarget}
                      onChange={(e) => setEditTarget(Number(e.target.value))}
                      className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-emerald-400 font-mono"
                    />
                  </div>
                </div>
              )}

              {editingBot.activeOptionPositions?.length ? (
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <div className="text-xs font-semibold text-slate-200">Open option basket</div>
                  <p className="text-[11px] text-slate-400">Contract quantities and per-leg stop/target levels are shown from the saved strategy and cannot be edited through the equity position controls.</p>
                  {editingBot.activeOptionPositions.map((position) => (
                    <div key={position.legId} className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg bg-slate-900/60 border border-slate-800 p-2 text-[10px] font-mono">
                      <span className="text-slate-200">{position.action} {position.tradingSymbol} · Qty {position.quantity}</span>
                      <span className="text-rose-300">SL {position.stopLoss > 0 ? `₹${position.stopLoss.toFixed(2)}` : 'off'}</span>
                      <span className="text-emerald-300">Target {position.target > 0 ? `₹${position.target.toFixed(2)}` : 'off'}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="p-3 bg-slate-900/60 border border-slate-800 rounded-lg text-[11px] text-slate-400">
                <span>Entry Timestamp (IST): </span>
                <strong className="text-slate-200 font-mono">
                  {editingBot.activePosition?.entryTime || editingBot.activeOptionPositions?.[0]?.entryTime || (editingBot.createdAt ? formatToIST(editingBot.createdAt) : '-')}
                </strong>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setEditingBot(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                className="px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg shadow-sm transition-colors"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirmBot && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0F172A] border border-rose-900/60 rounded-2xl w-full max-w-md p-6 shadow-2xl relative">
            <div className="flex items-center gap-2 mb-2 text-rose-400">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <h3 className="text-base font-bold text-white">Delete Deployed Virtual Strategy?</h3>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed mb-4">
              Are you sure you want to delete <strong>{deleteConfirmBot.strategyName}</strong> ({deleteConfirmBot.contractDisplay})?
            </p>
            {(deleteConfirmBot.activePosition || deleteConfirmBot.activeOptionPositions?.length) && (
              <div className="p-3 bg-rose-950/30 border border-rose-800/40 rounded-lg text-xs text-rose-300 mb-4">
                <strong>Notice:</strong> This bot has an active open position. It will be virtually squared off at its last fresh verified market price and logged in your paper trading ledger. If that quote is stale, deletion will be refused.
              </div>
            )}
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeleteConfirmBot(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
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

