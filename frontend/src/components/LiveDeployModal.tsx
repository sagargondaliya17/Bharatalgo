import React, { useState, useMemo, useEffect } from 'react';
import { useTrading } from '../context/TradingContext';
import { LiveDeployConditions, Strategy } from '../types/trading';
import {
  buildSequencedOrderPlan,
  estimateStrategyRequiredMargin,
  validateTradeMargin,
} from '../core/executionGuards';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  CheckCircle2,
  Clock,
  Lock,
  Plug,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import { Rupee } from './Currency';

interface LiveDeployModalProps {
  strategy: Strategy | null;
  onClose: () => void;
  onNavigateToSettings: () => void;
  onDeployedSuccess: () => void;
}

interface StrategyOrderPreview {
  intent: { id: string; status: string; expiresAt: number };
  previewHash: string;
  created: boolean;
  leg: { id: string; symbol: string; expiry: string; optionType: 'CE' | 'PE'; strike: number; action: 'BUY' | 'SELL';
    quantity: number; quotePrice: number; bid: number; ask: number; indicativeExecutionPrice: number;
    quoteReceivedAt: string; lastTradeAt: string | null; lastTradeTimestampAvailable: boolean };
}

interface StrategyMarginPreview {
  requiredMargin: number;
  availableBalance: number;
  spanMargin: number | null;
  exposureMargin: number | null;
  hedgeBenefit: number | null;
  currency: string;
  sufficient: boolean;
  shortfall: number;
  positionsIncluded: boolean;
  openOrdersIncluded: boolean;
  calculatedAt: string;
}

interface StrategyDailyRiskPreview {
  verified: boolean;
  enabled: boolean;
  maxDailyLossINR: number | null;
  realizedPnlINR?: number;
  unrealizedPnlINR?: number;
  netPnlINR?: number;
  remainingLossINR?: number | null;
  limitReached?: boolean;
  reason?: string;
}

export const LiveDeployModal: React.FC<LiveDeployModalProps> = ({
  strategy,
  onClose,
  onNavigateToSettings,
  onDeployedSuccess,
}) => {
  const {
    currentUser,
    instruments,
    deployLiveBot,
    requestAdminBrokerConnection,
    toggleBrokerConnection,
  } = useTrading();

  const conn = currentUser.brokerConnection;
  const userSettings = currentUser.settings;

  const [execStartTime, setExecStartTime] = useState('09:15');
  const [execEndTime, setExecEndTime] = useState(strategy?.autoSquareOffTime || '15:15');
  const [productType, setProductType] = useState<'MIS' | 'NRML' | 'CNC'>(
    strategy?.productType || userSettings?.defaultProductType || 'MIS'
  );
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [lots, setLots] = useState<number>(
    strategy?.multiLegs?.[0]?.lots || strategy?.fnoConfig?.numLots || 1
  );
  const [capitalAllocatedINR, setCapitalAllocatedINR] = useState<number>(100000);
  const [maxDailyLossINR, setMaxDailyLossINR] = useState<number>(
    userSettings?.maxDailyLossINR || 25000
  );
  const [password, setPassword] = useState('');
  const [statusMessage, setStatusMessage] = useState<{
    type: 'error' | 'info' | 'success';
    text: string;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewMessage, setPreviewMessage] = useState<string | null>(null);
  const [previewGroupId, setPreviewGroupId] = useState<string | null>(null);
  const [orderPreviews, setOrderPreviews] = useState<StrategyOrderPreview[]>([]);
  const [previewMargin, setPreviewMargin] = useState<StrategyMarginPreview | null>(null);
  const [previewDailyRisk, setPreviewDailyRisk] = useState<StrategyDailyRiskPreview | null>(null);
  const [previewExecutionBlockers, setPreviewExecutionBlockers] = useState<string[]>([]);
  const [previewExecutionEligible, setPreviewExecutionEligible] = useState(false);
  const [canResumeDispatch, setCanResumeDispatch] = useState(false);
  const [liveControlHalted, setLiveControlHalted] = useState(true);
  const [serverRoutingEnabled, setServerRoutingEnabled] = useState(false);
  const [liveControlPhrase, setLiveControlPhrase] = useState('');
  const [liveConfirmPhrase, setLiveConfirmPhrase] = useState('');

  const inst = useMemo(
    () => instruments.find((i) => i.symbol === strategy?.symbol) || instruments[0],
    [instruments, strategy?.symbol]
  );

  const requiredMarginINR = useMemo(() => {
    if (!strategy) return 0;
    return Math.max(
      capitalAllocatedINR,
      estimateStrategyRequiredMargin(strategy, inst.lastPrice, lots)
    );
  }, [strategy, inst.lastPrice, capitalAllocatedINR, lots]);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/broker/live-control', { credentials: 'same-origin' }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Live controls are unavailable.');
      if (!cancelled) {
        setLiveControlHalted(result.halted !== false);
        setServerRoutingEnabled(result.serverRoutingEnabled === true);
      }
    }).catch(() => {
      if (!cancelled) { setLiveControlHalted(true); setServerRoutingEnabled(false); }
    });
    return () => { cancelled = true; };
  }, []);

  const orderSequence = useMemo(() => {
    if (!strategy) return [];
    return buildSequencedOrderPlan(strategy, inst.lastPrice);
  }, [strategy, inst.lastPrice]);

  if (!strategy) return null;

  const hasCredentials = Boolean(conn?.apiKey && conn?.clientId);
  const isAdminApproved = Boolean(conn?.adminApproved || currentUser.role === 'admin');
  const isBrokerOn = Boolean(conn?.isConnected);
  const liveRoutingAvailable = false;
  const availableLiveMargin = conn?.availableLiveMargin || 0;

  const marginCheck = validateTradeMargin({
    tradeKind: 'REAL_BROKER',
    availableMargin: availableLiveMargin,
    requiredMargin: requiredMarginINR,
    symbol: strategy.symbol,
  });

  const handleRequestAdmin = async () => {
    const res = await requestAdminBrokerConnection(conn?.broker);
    setStatusMessage({ type: 'info', text: res.message });
  };

  const handleCreateOrderPreview = async () => {
    if (!strategy) return;
    setPreviewBusy(true);
    setPreviewMessage(null);
    setPreviewGroupId(null);
    setOrderPreviews([]);
    setPreviewMargin(null);
    setPreviewDailyRisk(null);
    setPreviewExecutionBlockers([]);
    setPreviewExecutionEligible(false);
    setCanResumeDispatch(false);
    try {
      const response = await fetch('/api/broker/live-preview', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strategyId: strategy.id, idempotencyKey: globalThis.crypto.randomUUID() }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Preview failed (${response.status}).`);
      setPreviewGroupId(typeof result.groupId === 'string' ? result.groupId : null);
      setOrderPreviews(Array.isArray(result.previews) ? result.previews as StrategyOrderPreview[] : []);
      setPreviewMargin(result.margin && typeof result.margin === 'object' ? result.margin as StrategyMarginPreview : null);
      setPreviewDailyRisk(result.dailyRisk && typeof result.dailyRisk === 'object' ? result.dailyRisk as StrategyDailyRiskPreview : null);
      setPreviewExecutionBlockers(Array.isArray(result.executionBlockers)
        ? result.executionBlockers.filter((item: unknown): item is string => typeof item === 'string') : []);
      setPreviewExecutionEligible(result.executionEligible === true);
      setPreviewMessage(result.message || 'Preview created. No broker order was submitted.');
    } catch (error) {
      setPreviewMessage(error instanceof Error ? error.message : 'Could not create the strategy order preview.');
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleSetLiveControl = async (halted: boolean) => {
    setPreviewBusy(true);
    try {
      const response = await fetch('/api/broker/live-control', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ halted, password,
          confirmationText: liveControlPhrase }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Live safety control update failed (${response.status}).`);
      setLiveControlHalted(result.halted !== false);
      setServerRoutingEnabled(result.serverRoutingEnabled === true);
      setPreviewExecutionEligible(false);
      setLiveControlPhrase('');
      setPassword('');
      setPreviewMessage(result.halted ? 'Live order kill switch is active.' : 'Live order routing is enabled for this account. Create a fresh preview before dispatch.');
    } catch (error) {
      setPreviewMessage(error instanceof Error ? error.message : 'Live order control update failed.');
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleDispatchPreview = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!previewGroupId || !orderPreviews.length || liveConfirmPhrase !== 'PLACE THIS LIVE STRATEGY') return;
    setIsSubmitting(true);
    setPreviewMessage(null);
    try {
      const response = await fetch('/api/broker/live-deploy', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupId: previewGroupId, password, confirmationText: liveConfirmPhrase,
          previews: orderPreviews.map(({ intent, previewHash }) => ({ intentId: intent.id, previewHash })) }),
      });
      const result = await response.json();
      const updatedIntents = new Map((Array.isArray(result.intents) ? result.intents : [])
        .map((intent: any) => [intent.id, intent]));
      if (updatedIntents.size) setOrderPreviews((current) => current.map((item) => {
        const updated = updatedIntents.get(item.intent.id) as any;
        return updated ? { ...item, intent: { ...item.intent, status: updated.status } } : item;
      }));
      setPreviewExecutionEligible(false);
      setCanResumeDispatch(result.status === 'INCOMPLETE' || result.status === 'RISK_BLOCKED');
      setLiveConfirmPhrase('');
      if (!response.ok && result.status !== 'RISK_BLOCKED') throw new Error(result.error || `Dispatch failed (${response.status}).`);
      setPreviewMessage(result.message || result.error || `Live dispatch status: ${result.status || 'INCOMPLETE'}. Check broker activity before another action.`);
    } catch (error) {
      setPreviewMessage(error instanceof Error ? error.message : 'Live dispatch did not complete. Check broker activity before retrying.');
    } finally {
      setIsSubmitting(false);
      setPassword('');
    }
  };

  const handleDeployLive = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMessage(null);
    setIsSubmitting(true);
    try {
      const conditions: LiveDeployConditions = {
        broker: conn?.broker || 'fyers',
        executionStartTime: execStartTime,
        executionEndTime: execEndTime,
        productType,
        orderType,
        lots,
        capitalAllocated: capitalAllocatedINR,
        maxDailyLoss: maxDailyLossINR,
        squareOffOnSlJump: userSettings?.squareOffOnSlJump ?? true,
        buyFirstEnforced: true,
        deployedAt: new Date().toISOString(),
      };
      const res = await deployLiveBot(strategy.id, conditions, password);
      if (!res.success) {
        setStatusMessage({ type: 'error', text: res.message });
      } else {
        setStatusMessage({ type: 'success', text: res.message });
        setTimeout(() => {
          onDeployedSuccess();
          onClose();
        }, 700);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="live-deploy-title"
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="bg-[#0C111E] border border-slate-700/80 rounded-2xl w-full max-w-2xl p-6 shadow-2xl relative my-8">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Live Broker Deploy Modal"
          className="absolute top-4 right-4 text-slate-400 hover:text-white p-1.5 rounded-lg bg-slate-800/80"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Modal Header */}
        <div className="flex items-start gap-3 mb-5 pb-4 border-b border-slate-800">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center shrink-0">
            <Zap className="w-5 h-5 text-amber-400" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="live-deploy-title" className="text-base font-bold text-white">
                Live Strategy Preview and Dispatch
              </h2>
              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-amber-950/80 text-amber-300 border border-amber-500/40">
                Quant Elite Feature
              </span>
            </div>

            <div role="status" className="rounded-lg border border-amber-800 bg-amber-950/40 p-3 text-xs leading-5 text-amber-200">
              Automated strategy scheduling remains unavailable. A saved F&amp;O preview can be dispatched only when server checks pass, the account kill switch is enabled, and you enter your password plus the exact confirmation phrase.
            </div>
            {strategy.segment === 'FNO' && Boolean(strategy.multiLegs?.length) && (
              <div className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/70 p-4">
                <div>
                  <h3 className="text-sm font-bold text-white">Contract and order preview</h3>
                  <p className="mt-1 text-xs leading-5 text-slate-400">Resolve saved legs from the current contract master, refresh bid/ask from a timestamped Dhan feed, and calculate margin and daily risk. Previewing does not submit an order. Dispatch requires separate password and typed confirmation after all server checks pass.</p>
                </div>
                <button type="button" disabled={previewBusy} onClick={() => void handleCreateOrderPreview()}
                  className="rounded-lg border border-cyan-700 bg-cyan-950/50 px-3 py-2 text-xs font-bold text-cyan-200 disabled:opacity-50">
                  {previewBusy ? 'Resolving current contracts…' : 'Preview saved F&O strategy'}
                </button>
                {previewMessage && <p role="status" className="text-xs text-slate-300">{previewMessage}</p>}
                <div className="rounded-lg border border-slate-700 bg-slate-900/50 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className={liveControlHalted ? 'text-rose-300' : 'text-emerald-300'}>
                      Live kill switch: <strong>{liveControlHalted ? 'HALTED' : 'ENABLED'}</strong> · Server routing: <strong>{serverRoutingEnabled ? 'enabled' : 'disabled'}</strong>
                    </p>
                    {liveControlHalted ? <span className="text-slate-400">Enable only after reviewing account readiness.</span>
                      : <span className="text-slate-400">Halting does not cancel existing broker orders.</span>}
                  </div>
                  <label htmlFor="live-control-password" className="mt-2 block text-[11px] text-slate-300">Account password for the live safety control</label>
                  <input id="live-control-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" />
                  <label htmlFor="live-control-confirmation" className="mt-2 block text-[11px] text-slate-300">
                    Type <strong>{liveControlHalted ? 'ENABLE LIVE ORDER ROUTING' : 'HALT LIVE ORDER ROUTING'}</strong>
                  </label>
                  <div className="mt-1 flex flex-wrap gap-2">
                    <input id="live-control-confirmation" value={liveControlPhrase} onChange={(event) => setLiveControlPhrase(event.target.value)}
                      className="min-w-[240px] flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white" />
                    <button type="button" disabled={previewBusy || !password || liveControlPhrase !== (liveControlHalted ? 'ENABLE LIVE ORDER ROUTING' : 'HALT LIVE ORDER ROUTING') || (liveControlHalted && !serverRoutingEnabled)}
                      onClick={() => void handleSetLiveControl(!liveControlHalted)}
                      className="rounded-lg border border-amber-700 bg-amber-950/50 px-3 py-2 text-xs font-bold text-amber-200 disabled:opacity-40">
                      {liveControlHalted ? 'Enable live routing' : 'HALT live routing'}
                    </button>
                  </div>
                  {!serverRoutingEnabled && liveControlHalted && <p className="mt-2 text-[11px] text-amber-300">The server flag DHAN_LIVE_ROUTING_ENABLED is off; live routing cannot be enabled from this account yet.</p>}
                </div>
                {previewExecutionBlockers.length > 0 && <ul className="list-disc space-y-1 rounded-lg border border-amber-800 bg-amber-950/20 px-4 py-3 text-xs text-amber-200">{previewExecutionBlockers.map((blocker, index) => <li key={`${index}-${blocker}`}>{blocker}</li>)}</ul>}
                {previewGroupId && <p className="text-[10px] text-slate-500">Strategy preview group {previewGroupId.slice(-10)} · all legs are stored as one atomic group.</p>}
                {previewMargin && <div role="status" className={`rounded-lg border p-3 text-xs ${previewMargin.sufficient ? 'border-emerald-800 bg-emerald-950/20 text-emerald-200' : 'border-rose-800 bg-rose-950/20 text-rose-200'}`}>
                  <p>Dhan multi-leg margin estimate: <strong>₹{previewMargin.requiredMargin.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong> · available balance: <strong>₹{previewMargin.availableBalance.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong> · {previewMargin.sufficient ? 'sufficient for these legs' : <>short by ₹{previewMargin.shortfall.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</>}.</p>
                  <p className="mt-1 text-[10px] opacity-80">Current-session estimate at {new Date(previewMargin.calculatedAt).toLocaleTimeString()}. {previewMargin.positionsIncluded ? 'Existing positions' : 'Existing positions excluded'} and {previewMargin.openOrdersIncluded ? 'open orders are included' : 'open orders are excluded'}. The server recalculates margin immediately before any confirmed dispatch.</p>
                </div>}
                {previewDailyRisk && <div role="status" className={`rounded-xl border p-3 text-xs ${!previewDailyRisk.verified || previewDailyRisk.limitReached ? 'border-rose-800 bg-rose-950/20 text-rose-200' : 'border-slate-700 bg-slate-900/60 text-slate-200'}`}>
                  {!previewDailyRisk.verified
                    ? <p>Account daily-loss status is unverified: {previewDailyRisk.reason || 'Dhan position P&amp;L is incomplete.'} No live dispatch is available.</p>
                    : !previewDailyRisk.enabled
                    ? <p>Account daily-loss limit is disabled (₹0 configured). This is a read-only preview; live dispatch remains disabled.</p>
                    : <p>Account daily P&amp;L from Dhan positions: <strong>₹{(previewDailyRisk.netPnlINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                      {' '} (realized ₹{(previewDailyRisk.realizedPnlINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}, open ₹{(previewDailyRisk.unrealizedPnlINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})
                      {' '}against ₹{(previewDailyRisk.maxDailyLossINR || 0).toLocaleString('en-IN')} limit; ₹{(previewDailyRisk.remainingLossINR || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} loss allowance remains.
                      {previewDailyRisk.limitReached && <strong> Limit reached; stop live entries.</strong>}</p>}
                  <p className="mt-1 text-[10px] opacity-75">Broker-reported position P&amp;L is a current snapshot. The server verifies it again before every new strategy leg.</p>
                </div>}
                {orderPreviews.length > 0 && <div className="overflow-x-auto rounded-lg border border-slate-800">
                  <table className="w-full min-w-[700px] text-left text-xs">
                    <thead className="bg-slate-900 text-slate-400"><tr><th className="p-2">Side</th><th className="p-2">Contract</th><th className="p-2">Qty</th><th className="p-2">LTP</th><th className="p-2">Indicative book price</th><th className="p-2">Intent</th></tr></thead>
                    <tbody>{orderPreviews.map((item) => <tr key={item.intent.id} className="border-t border-slate-800 text-slate-200">
                      <td className="p-2">{item.leg.action}</td><td className="p-2">{item.leg.symbol} {item.leg.expiry} {item.leg.strike} {item.leg.optionType}</td>
                      <td className="p-2 tabular-nums">{item.leg.quantity}</td><td className="p-2 tabular-nums">₹{item.leg.quotePrice.toFixed(2)}</td>
                      <td className="p-2 tabular-nums">₹{item.leg.indicativeExecutionPrice.toFixed(2)} <span className="block text-[10px] text-slate-500">bid ₹{item.leg.bid.toFixed(2)} / ask ₹{item.leg.ask.toFixed(2)}</span></td>
                      <td className="p-2 font-mono text-[10px]">{item.intent.status} · {item.intent.id.slice(-8)}</td>
                    </tr>)}</tbody>
                  </table>
                  <p className="border-t border-slate-800 p-2 text-[10px] text-slate-500">Feed packet received {new Date(orderPreviews[0].leg.quoteReceivedAt).toLocaleTimeString()}; last trade {orderPreviews[0].leg.lastTradeAt ? new Date(orderPreviews[0].leg.lastTradeAt).toLocaleTimeString() : 'not reported'}. BUY estimates use ask; SELL estimates use bid. These are indicative, not fill prices. No order has been sent.</p>
                </div>}
                {orderPreviews.length > 0 && (previewExecutionEligible || canResumeDispatch) && !liveControlHalted && serverRoutingEnabled && <form onSubmit={handleDispatchPreview}
                  className="space-y-2 rounded-lg border border-rose-800 bg-rose-950/30 p-3">
                  <p className="text-xs font-semibold text-rose-200">{canResumeDispatch ? 'Reconcile prior broker status, then continue any remaining confirmed legs in order.' : 'Final live order confirmation · all preview legs will be dispatched in the displayed order.'}</p>
                  <label htmlFor="live-dispatch-confirmation" className="block text-[11px] text-slate-300">Type <strong>PLACE THIS LIVE STRATEGY</strong></label>
                  <input id="live-dispatch-confirmation" value={liveConfirmPhrase} onChange={(event) => setLiveConfirmPhrase(event.target.value)}
                    className="w-full rounded-lg border border-rose-800 bg-slate-950 px-3 py-2 text-xs text-white" />
                  <button type="submit" disabled={isSubmitting || !password || liveConfirmPhrase !== 'PLACE THIS LIVE STRATEGY'}
                    className="rounded-lg bg-rose-700 px-4 py-2 text-xs font-extrabold text-white disabled:opacity-40">
                    {isSubmitting ? 'Checking and dispatching…' : canResumeDispatch ? 'Reconcile and continue confirmed group' : 'Place confirmed live strategy orders'}
                  </button>
                  <p className="text-[10px] text-slate-400">The server rechecks password, margin, account P&amp;L, contract identity, token, and static IP before dispatch.</p>
                </form>}
              </div>
            )}
            <p className="text-xs text-slate-400 mt-0.5">
              Strategy: <strong className="text-slate-200">{strategy.name}</strong> · {strategy.symbol} ({strategy.segment})
            </p>
          </div>
        </div>

        {/* Gate 1: Quant Elite Package Required */}
        {!liveRoutingAvailable ? (
          <div className="bg-amber-950/25 border border-amber-500/40 rounded-xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <Lock className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-white">
                  Automated live strategy scheduling is unavailable
                </h3>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                  This panel does not start an automated strategy. F&amp;O orders require a separate current preview, server safety checks, your password, and the exact confirmation phrase above. Nothing is submitted unless the final order button is enabled and pressed.
                </p>
              </div>
            </div>
            {statusMessage && <div role="status" className="rounded-lg border border-slate-700 bg-slate-950/70 p-3 text-xs text-slate-200">{statusMessage.text}</div>}
            <div className="flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void handleRequestAdmin()}
                className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold flex items-center gap-1.5"
              >
                <Bell className="w-3.5 h-3.5" />
                <span>Request admin review</span>
              </button>
            </div>
          </div>
        ) : !hasCredentials || !isAdminApproved ? (
          /* Gate 2: Must Contact Admin & Connect Broker First */
          <div className="space-y-4">
            <div className="bg-amber-950/35 border border-amber-500/50 rounded-xl p-5 space-y-3">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <h3 className="text-sm font-bold text-amber-200">
                    Contact Admin &amp; Connect Broker First
                  </h3>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    Before deploying <strong className="text-white">{strategy.name}</strong> into live trading, you must register your personal broker API credentials in <strong className="text-indigo-300">/settings</strong> and have the <strong className="text-amber-300">Administrator</strong> verify and activate your broker link.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 text-xs">
                <div className="p-2.5 rounded-lg bg-[#090D16] border border-slate-800 flex items-center justify-between">
                  <span className="text-slate-400">API Credentials:</span>
                  <span className={hasCredentials ? 'text-emerald-400 font-semibold' : 'text-rose-400 font-semibold'}>
                    {hasCredentials ? `Saved (${conn?.broker.toUpperCase()})` : 'Not Entered'}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#090D16] border border-slate-800 flex items-center justify-between">
                  <span className="text-slate-400">Admin Broker Link:</span>
                  <span className={isAdminApproved ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
                    {conn?.adminConnectionRequested ? 'Pending Admin Approval' : 'Awaiting Connection'}
                  </span>
                </div>
              </div>
            </div>

            {statusMessage && (
              <div className="p-3 rounded-lg bg-indigo-950/70 border border-indigo-700/60 text-xs text-indigo-200">
                {statusMessage.text}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={handleRequestAdmin}
                className="px-4 py-2 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 text-xs font-bold flex items-center gap-1.5"
              >
                <Bell className="w-3.5 h-3.5" />
                <span>
                  {conn?.adminConnectionRequested
                    ? 'Admin Notification Sent'
                    : 'Notify Admin to Connect Broker'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onNavigateToSettings();
                }}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5"
              >
                <Plug className="w-3.5 h-3.5" />
                <span>Configure Broker in /settings</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : (
          /* Gate 3: Connected & Approved -> Collect Conditions + Password */
          <form onSubmit={handleDeployLive} className="space-y-4">
            {/* Broker Connection OFF warning */}
            {!isBrokerOn && (
              <div className="p-3.5 rounded-xl bg-rose-950/40 border border-rose-600/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="text-rose-200">
                  <strong>Broker Connection is currently OFF.</strong> No real orders will be sent until you turn Connection with Broker ON.
                </div>
                <button
                  type="button"
                  onClick={() => toggleBrokerConnection(true)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold whitespace-nowrap shrink-0"
                >
                  Switch Broker ON Now
                </button>
              </div>
            )}

            {/* Safety Enforcement Readout */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-[#090D16] border border-slate-800 space-y-1">
                <div className="text-[11px] font-semibold text-slate-400 uppercase">
                  Order Sequence (Rule 8: Buy First)
                </div>
                <div className="font-mono text-emerald-300 font-semibold">
                  {orderSequence.map((leg) => `#${leg.sequenceNumber} ${leg.action} ${leg.label}`).join(' → ')}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[#090D16] border border-slate-800 space-y-1">
                <div className="text-[11px] font-semibold text-slate-400 uppercase">
                  Live Broker Margin Check (Rule 7)
                </div>
                <div className="font-mono tabular-nums flex items-center justify-between">
                  <span className="text-slate-300">
                    Avail: <Rupee amount={availableLiveMargin} />
                  </span>
                  <span className={marginCheck.allowed ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                    Req: <Rupee amount={requiredMarginINR} />
                  </span>
                </div>
              </div>
            </div>

            {!marginCheck.allowed && (
              <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-700 text-xs text-rose-200 font-medium">
                {marginCheck.reason}
              </div>
            )}

            {/* Execution Conditions */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="live-start-time" className="block text-[11px] font-semibold text-slate-400 mb-1">
                  <Clock className="w-3 h-3 inline mr-1" />
                  Execution Start (IST)
                </label>
                <input
                  id="live-start-time"
                  type="time"
                  value={execStartTime}
                  onChange={(e) => setExecStartTime(e.target.value)}
                  className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>

              <div>
                <label htmlFor="live-end-time" className="block text-[11px] font-semibold text-slate-400 mb-1">
                  <Clock className="w-3 h-3 inline mr-1" />
                  Execution Square-Off (IST)
                </label>
                <input
                  id="live-end-time"
                  type="time"
                  value={execEndTime}
                  onChange={(e) => setExecEndTime(e.target.value)}
                  className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white"
                />
              </div>

              <div>
                <label htmlFor="live-product-type" className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Product Type
                </label>
                <select
                  id="live-product-type"
                  value={productType}
                  onChange={(e) => setProductType(e.target.value as any)}
                  className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="MIS">MIS (Intraday)</option>
                  <option value="NRML">NRML (F&amp;O Overnight)</option>
                  <option value="CNC">CNC (Equity Delivery)</option>
                </select>
              </div>

              <div>
                <label htmlFor="live-order-type" className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Order Execution Type
                </label>
                <select
                  id="live-order-type"
                  value={orderType}
                  onChange={(e) => setOrderType(e.target.value as any)}
                  className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="MARKET">MARKET Order</option>
                  <option value="LIMIT">LIMIT Order</option>
                </select>
              </div>

              <div>
                <label htmlFor="live-lots" className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Lots / Units Multiplier
                </label>
                <input
                  id="live-lots"
                  type="number"
                  min={1}
                  value={lots}
                  onChange={(e) => setLots(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="live-max-loss" className="block text-[11px] font-semibold text-slate-400 mb-1">
                  Max Daily Loss Limit (INR)
                </label>
                <input
                  id="live-max-loss"
                  type="number"
                  min={1000}
                  step={500}
                  value={maxDailyLossINR}
                  onChange={(e) => setMaxDailyLossINR(Math.max(500, Number(e.target.value) || 5000))}
                  className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-rose-300 tabular-nums"
                />
              </div>
            </div>

            <div>
              <label htmlFor="live-capital" className="block text-[11px] font-semibold text-slate-400 mb-1">
                Capital Allocated to Live Broker Strategy (INR)
              </label>
              <input
                id="live-capital"
                type="number"
                min={10000}
                step={10000}
                value={capitalAllocatedINR}
                onChange={(e) => setCapitalAllocatedINR(Math.max(1000, Number(e.target.value) || 50000))}
                className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white tabular-nums"
              />
            </div>

            {/* Password Verification (Required) */}
            <div className="pt-2 border-t border-slate-800">
              <label htmlFor="live-deploy-password" className="block text-xs font-semibold text-slate-300 mb-1.5">
                Confirm Execution Password to Place Live Strategy in {conn?.broker.toUpperCase()}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="live-deploy-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your account password"
                  className="w-full bg-[#070A12] border border-slate-700 focus:border-emerald-500 rounded-xl pl-9 pr-3 py-2.5 text-xs text-white focus:outline-none"
                />
              </div>
              <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span>
                  SL Jump Policy: <strong>{userSettings?.squareOffOnSlJump ? 'Market Square-Off Enabled' : 'Hold Limit Order'}</strong>
                </span>
              </p>
            </div>

            {statusMessage && (
              <div
                className={`p-3 rounded-lg text-xs font-medium border ${
                  statusMessage.type === 'error'
                    ? 'bg-rose-950/70 border-rose-700 text-rose-200'
                    : statusMessage.type === 'success'
                    ? 'bg-emerald-950/70 border-emerald-700 text-emerald-200'
                    : 'bg-indigo-950/70 border-indigo-700 text-indigo-200'
                }`}
              >
                {statusMessage.text}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled
                className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-extrabold flex items-center gap-1.5 transition-colors"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Live orders unavailable</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
