import React, { useEffect, useState } from 'react';
import { useTrading } from '../context/TradingContext';
import { ExecutionBrokerProvider } from '../types/trading';
import { SUPPORTED_EXECUTION_BROKERS } from '../core/executionGuards';
import {
  AlertOctagon,
  Bell,
  CheckCircle2,
  Crown,
  ShieldCheck,
  Sliders,
  User,
} from 'lucide-react';
import { Rupee } from './Currency';

interface SettingsViewProps {
  onNavigateToProfile: () => void;
}

interface DhanOrderReadiness {
  checked: boolean;
  tokenValid: boolean;
  funds?: {
    availableBalance: number;
    utilizedAmount: number | null;
    withdrawableBalance: number | null;
  } | null;
  staticIp: {
    ready: boolean;
    sourceConfigured: boolean;
    sourceIpValid: boolean;
    brokerPrimaryConfigured: boolean;
    brokerSecondaryConfigured: boolean;
    matchesWhitelistedIp: boolean;
    reason?: string;
  } | null;
  liveRoutingAvailable: false;
  blockers: string[];
}

interface DhanAccountActivity {
  refreshedAt: string;
  orders: Array<Record<string, string | number | null>>;
  trades: Array<Record<string, string | number | null>>;
  positions: Array<Record<string, string | number | null>>;
  truncated: { orders: boolean; trades: boolean; positions: boolean };
  discardedRows: { orders: number; trades: number; positions: number };
}

interface LiveOrderIntentView {
  id: string;
  strategyId: string;
  groupId?: string;
  status: string;
  request: { transactionType: string; exchangeSegment: string; securityId: string; quantity: number };
  filledQuantity: number;
  averageFillPrice?: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

interface LiveOrderEventView {
  status: string;
  filledQuantity: number;
  averageFillPrice?: number;
  eventCode?: string;
  createdAt: number;
}

function activityText(row: Record<string, string | number | null>, key: string): string {
  const value = row[key];
  return value === null || value === undefined || value === '' ? '-' : String(value);
}

function activityNumber(row: Record<string, string | number | null>, key: string): number | null {
  const value = row[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ onNavigateToProfile }) => {
  const {
    currentUser,
    updateUserSettings,
    requestAdminBrokerConnection,
    setIsKillSwitchModalOpen,
    algoEngineHalted,
    resumeAlgoEngine,
  } = useTrading();

  const settings = currentUser.settings || {
    squareOffOnSlJump: true,
    enforceBuyFirstOrder: true,
    defaultProductType: 'MIS' as const,
    maxDailyLossINR: 25000,
    emailAlertsEnabled: true,
    telegramAlertsEnabled: false,
    defaultSlippagePercent: 0.05,
    defaultBidAskSpreadPercent: 0,
    defaultBrokeragePerOrder: 20,
    autoSquareOffTime: '15:15',
    requirePasswordOnKillSwitch: true,
    tradeNotifications: true,
  };
  const conn = currentUser.brokerConnection;

  const [broker, setBroker] = useState<ExecutionBrokerProvider>(conn?.broker || 'zerodha');
  const [dhanClientId, setDhanClientId] = useState('');
  const [dhanAccessToken, setDhanAccessToken] = useState('');
  const [brokerConnectionStatus, setBrokerConnectionStatus] = useState<{
    credentialsStored: boolean; isConnected: boolean; clientIdMasked?: string; tokenExpiresAt?: string; tokenExpired: boolean;
  }>({ credentialsStored: false, isConnected: false, tokenExpired: false });
  const [credentialEncryptionConfigured, setCredentialEncryptionConfigured] = useState(false);
  const [credentialReadError, setCredentialReadError] = useState(false);
  const [isConnectingDhan, setIsConnectingDhan] = useState(false);
  const [isDisconnectingBroker, setIsDisconnectingBroker] = useState(false);
  const [isCheckingDhanReadiness, setIsCheckingDhanReadiness] = useState(false);
  const [dhanOrderReadiness, setDhanOrderReadiness] = useState<DhanOrderReadiness | null>(null);
  const [isRefreshingDhanActivity, setIsRefreshingDhanActivity] = useState(false);
  const [dhanActivity, setDhanActivity] = useState<DhanAccountActivity | null>(null);
  const [dhanActivityError, setDhanActivityError] = useState<string | null>(null);
  const [liveIntents, setLiveIntents] = useState<LiveOrderIntentView[] | null>(null);
  const [liveIntentsError, setLiveIntentsError] = useState<string | null>(null);
  const [liveIntentEvents, setLiveIntentEvents] = useState<Record<string, LiveOrderEventView[]>>({});
  const [loadingLiveIntentId, setLoadingLiveIntentId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(
    null
  );

  useEffect(() => {
    let cancelled = false;
    fetch('/api/broker/connection', { credentials: 'same-origin' })
      .then(async (response) => response.ok ? response.json() : null)
      .then((payload) => {
        if (cancelled || !payload) return;
        setBrokerConnectionStatus(payload.connection || { credentialsStored: false, isConnected: false, tokenExpired: false });
        if (payload.connection?.credentialsStored === true) setBroker('dhan');
        setCredentialEncryptionConfigured(payload.credentialEncryptionConfigured === true);
        setCredentialReadError(payload.credentialReadError === true);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const showNotice = (type: 'success' | 'error' | 'info', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 4000);
  };

  const connectDhanAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsConnectingDhan(true);
    try {
      const response = await fetch('/api/broker/dhan/connection', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: dhanClientId, accessToken: dhanAccessToken }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `Dhan verification failed (HTTP ${response.status}).`);
      setBrokerConnectionStatus(payload.connection);
      setBroker('dhan');
      setCredentialEncryptionConfigured(true);
      setDhanOrderReadiness(null);
      setDhanActivity(null);
      setDhanActivityError(null);
      setDhanAccessToken('');
      setDhanClientId('');
      showNotice('success', payload.message || 'Dhan token verified and stored securely on the server.');
    } catch (error) {
      showNotice('error', error instanceof Error ? error.message : 'Dhan connection could not be verified.');
    } finally {
      setIsConnectingDhan(false);
    }
  };

  const disconnectBrokerAccount = async () => {
    setIsDisconnectingBroker(true);
    try {
      const response = await fetch('/api/broker/connection', { method: 'DELETE', credentials: 'same-origin' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `Broker disconnect failed (HTTP ${response.status}).`);
      setBrokerConnectionStatus(payload.connection || { credentialsStored: false, isConnected: false, tokenExpired: false });
      setDhanOrderReadiness(null);
      setDhanActivity(null);
      setDhanActivityError(null);
      showNotice('success', 'The application removed its encrypted Dhan credential. No broker account settings were changed.');
    } catch (error) {
      showNotice('error', error instanceof Error ? error.message : 'The broker credential could not be removed.');
    } finally {
      setIsDisconnectingBroker(false);
    }
  };

  const checkDhanOrderReadiness = async () => {
    setIsCheckingDhanReadiness(true);
    try {
      const response = await fetch('/api/broker/order-readiness', { credentials: 'same-origin', cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `Read-only readiness check failed (HTTP ${response.status}).`);
      setDhanOrderReadiness(payload as DhanOrderReadiness);
    } catch (error) {
      setDhanOrderReadiness(null);
      showNotice('error', error instanceof Error ? error.message : 'Dhan order prerequisites could not be checked.');
    } finally {
      setIsCheckingDhanReadiness(false);
    }
  };

  const refreshDhanAccountActivity = async () => {
    setIsRefreshingDhanActivity(true);
    setDhanActivityError(null);
    try {
      const response = await fetch('/api/broker/account-activity', { credentials: 'same-origin', cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `Broker activity refresh failed (HTTP ${response.status}).`);
      setDhanActivity(payload as DhanAccountActivity);
    } catch (error) {
      setDhanActivity(null);
      setDhanActivityError(error instanceof Error ? error.message : 'Broker activity could not be refreshed.');
    } finally {
      setIsRefreshingDhanActivity(false);
    }
  };

  const refreshLiveIntents = async () => {
    setLiveIntentsError(null);
    try {
      const response = await fetch('/api/broker/live-intents?limit=100', { credentials: 'same-origin', cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `Live intent refresh failed (HTTP ${response.status}).`);
      setLiveIntents(Array.isArray(payload.intents) ? payload.intents as LiveOrderIntentView[] : []);
    } catch (error) {
      setLiveIntentsError(error instanceof Error ? error.message : 'Live order intents could not be loaded.');
    }
  };

  const loadLiveIntentEvents = async (intentId: string) => {
    setLoadingLiveIntentId(intentId);
    try {
      const response = await fetch(`/api/broker/live-intents/${encodeURIComponent(intentId)}/events`, { credentials: 'same-origin', cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `Order history failed (HTTP ${response.status}).`);
      setLiveIntentEvents((current) => ({ ...current, [intentId]: Array.isArray(payload.events) ? payload.events as LiveOrderEventView[] : [] }));
    } catch (error) {
      setLiveIntentsError(error instanceof Error ? error.message : 'Live order history could not be loaded.');
    } finally {
      setLoadingLiveIntentId(null);
    }
  };

  const reconcileLiveIntent = async (intentId: string) => {
    setLoadingLiveIntentId(intentId);
    setLiveIntentsError(null);
    try {
      const response = await fetch(`/api/broker/live-intents/${encodeURIComponent(intentId)}/reconcile`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `Order reconciliation failed (HTTP ${response.status}).`);
      if (payload.intent) setLiveIntents((current) => current?.map((intent) => intent.id === intentId ? payload.intent as LiveOrderIntentView : intent) || null);
      const eventsResponse = await fetch(`/api/broker/live-intents/${encodeURIComponent(intentId)}/events`, { credentials: 'same-origin', cache: 'no-store' });
      const eventsPayload = await eventsResponse.json().catch(() => ({}));
      if (eventsResponse.ok) setLiveIntentEvents((current) => ({ ...current, [intentId]: Array.isArray(eventsPayload.events) ? eventsPayload.events as LiveOrderEventView[] : [] }));
    } catch (error) {
      setLiveIntentsError(error instanceof Error ? error.message : 'Broker order status could not be reconciled.');
    } finally {
      setLoadingLiveIntentId(null);
    }
  };

  return (
    <div className="space-y-6 pb-10">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#0C111E] border border-slate-800 rounded-xl p-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center shrink-0">
            <Sliders className="w-5 h-5 text-indigo-400" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-white tracking-tight">
              Risk Governance, Execution &amp; Broker Settings
            </h1>
            <p className="text-xs text-slate-400">
              Configure virtual-trading risk controls, request personal broker setup, and manage account safeguards.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onNavigateToProfile}
          className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 self-start sm:self-auto"
        >
          <User className="w-3.5 h-3.5 text-indigo-400" />
          <span>Open /profile</span>
        </button>
      </div>

      {toast && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
            toast.type === 'success'
              ? 'bg-emerald-950/70 border-emerald-700 text-emerald-200'
              : toast.type === 'error'
              ? 'bg-rose-950/70 border-rose-700 text-rose-200'
              : 'bg-indigo-950/70 border-indigo-700 text-indigo-200'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toast.text}</span>
        </div>
      )}

      {/* Engine Halted Banner */}
      {algoEngineHalted && (
        <div className="p-4 rounded-xl bg-rose-950/50 border border-rose-600 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-rose-100">
            <AlertOctagon className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <strong>Algo Execution Engine is HALTED</strong>
              <p className="text-rose-200/80 mt-0.5">
                Emergency stop is active. Local virtual bots are halted; no broker positions were changed.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              resumeAlgoEngine();
              showNotice('info', 'Virtual trading engine reset to Ready.');
            }}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold whitespace-nowrap shrink-0"
          >
            Reset / Resume Engine
          </button>
        </div>
      )}

      {/* 1. Risk & SL Jump Protection Toggle (EXACT REQUIRED DESCRIPTION) */}
      <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-5">
        <div className="pb-3 border-b border-slate-800">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Stop-Loss Gap &amp; Execution Safeguards</span>
          </h2>
        </div>

        {/* Rule 2: SL Order Jumped Toggle */}
        <div className="p-4 rounded-xl bg-[#090D16] border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-sm font-bold text-white">
              Stop-Loss Order Jump Market Protection
            </div>
            <p className="text-xs text-slate-300">
              If SL order is jumped, then do you want to square off at the market or not?
            </p>
            <div className="text-[11px] font-mono text-slate-400 pt-1">
              Active Behavior:{' '}
              <span className={settings.squareOffOnSlJump ? 'text-emerald-400 font-bold' : 'text-amber-300 font-bold'}>
                {settings.squareOffOnSlJump
                  ? 'YES — Square off immediately at Market LTP when price gaps past SL'
                  : 'NO — Hold Limit SL order and wait for price recovery'}
              </span>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={settings.squareOffOnSlJump}
            aria-label="If SL order is jumped, then do you want to square off at the market or not?"
            onClick={() => {
              const next = !settings.squareOffOnSlJump;
              updateUserSettings({ squareOffOnSlJump: next });
              showNotice(
                'info',
                next
                  ? 'SL Jump Market Square-Off enabled across backtests, virtual bots, and live trades.'
                  : 'SL Jump Market Square-Off disabled: limit SL will wait if gapped.'
              );
            }}
            className={`px-4 py-2 rounded-lg text-xs font-extrabold transition-colors whitespace-nowrap shrink-0 border ${
              settings.squareOffOnSlJump
                ? 'bg-emerald-600 border-emerald-500 text-white'
                : 'bg-slate-800 border-slate-700 text-slate-300'
            }`}
          >
            {settings.squareOffOnSlJump ? 'YES · MARKET EXIT ON' : 'NO · HOLD LIMIT SL'}
          </button>
        </div>

        {/* Enforced Platform Rules: Rule 8 (Buy First) & Rule 7 (Insufficient Margin) */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="p-4 rounded-xl bg-[#090D16] border border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-white">Buy-First Execution Sequence</span>
              <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-700/60">
                ALWAYS ENFORCED
              </span>
            </div>
            <p className="text-slate-400 leading-relaxed">
              Always executes <strong className="text-emerald-300">BUY</strong> orders first and <strong className="text-rose-300">SELL</strong> orders after in every multi-leg basket, hedge, and adjustment cycle.
            </p>
          </div>

          <div className="p-4 rounded-xl bg-[#090D16] border border-slate-800 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-white">Insufficient Margin Guardrail</span>
              <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-700/60">
                ALWAYS ENFORCED
              </span>
            </div>
            <p className="text-slate-400 leading-relaxed">
              Automatically rejects order entry when available margin is insufficient—applies identically to both Virtual Paper and Real Broker live trades.
            </p>
          </div>
        </div>

        {/* General Default Preferences */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
          <div>
            <label htmlFor="settings-product-type" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Default Product Mode
            </label>
            <select
              id="settings-product-type"
              value={settings.defaultProductType}
              onChange={(e) => updateUserSettings({ defaultProductType: e.target.value as any })}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white"
            >
              <option value="MIS">MIS (Intraday Auto Square-Off)</option>
              <option value="NRML">NRML (F&amp;O Carry-Forward)</option>
              <option value="CNC">CNC (Equity Delivery)</option>
            </select>
          </div>

          <div>
            <label htmlFor="settings-max-loss" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Max Daily Loss Cap (INR)
            </label>
            <input
              id="settings-max-loss"
              type="number"
              min={1000}
              step={1000}
              value={settings.maxDailyLossINR}
              onChange={(e) => updateUserSettings({ maxDailyLossINR: Math.max(1000, Number(e.target.value) || 5000) })}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white tabular-nums"
            />
          </div>

          <div>
            <label htmlFor="settings-slippage" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Simulation Slippage (%)
            </label>
            <input
              id="settings-slippage"
              type="number"
              min={0}
              max={1}
              step={0.01}
              value={settings.defaultSlippagePercent}
              onChange={(e) => updateUserSettings({ defaultSlippagePercent: Math.max(0, Number(e.target.value) || 0) })}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white tabular-nums"
            />
          </div>

          <div>
            <label htmlFor="settings-option-spread" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Assumed Bid/Ask Spread (%)
            </label>
            <input
              id="settings-option-spread"
              type="number"
              min={0}
              max={5}
              step={0.01}
              value={settings.defaultBidAskSpreadPercent ?? 0}
              onChange={(e) => updateUserSettings({ defaultBidAskSpreadPercent: Math.min(5, Math.max(0, Number(e.target.value) || 0)) })}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white tabular-nums"
            />
            <p className="mt-1 text-[10px] leading-4 text-slate-500">Full spread width; half is applied adversely to each fill. Historical OHLC data has no bid/ask quotes.</p>
          </div>

          <div>
            <label htmlFor="settings-brokerage-per-order" className="block text-[11px] font-semibold text-slate-400 mb-1">
              Brokerage per Order (INR)
            </label>
            <input
              id="settings-brokerage-per-order"
              type="number"
              min={0}
              max={1000}
              step={1}
              value={settings.defaultBrokeragePerOrder ?? 20}
              onChange={(e) => updateUserSettings({ defaultBrokeragePerOrder: Math.min(1000, Math.max(0, Number(e.target.value) || 0)) })}
              className="w-full bg-[#090D16] border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-white tabular-nums"
            />
            <p className="mt-1 text-[10px] leading-4 text-slate-500">Applied to each entry or exit order; configure this to match your broker.</p>
          </div>
        </div>
      </div>

      {/* Personal broker connection */}
      <section className="rounded-xl border border-slate-800 bg-[#0F172A] p-5 space-y-4" aria-labelledby="broker-link-title">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 p-2 text-indigo-300"><ShieldCheck className="h-5 w-5" aria-hidden="true" /></div>
          <div>
            <h2 id="broker-link-title" className="text-sm font-bold text-white">Link your personal broker account</h2>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-300">Connect Dhan with a short-lived access token. The token is sent to the server for verification, encrypted at rest, and never returned to the browser. Connecting verifies read-only account identity; it does not enable live order routing or submit orders.</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,20rem)_auto] sm:items-end">
          <div>
            <label htmlFor="exec-broker-select" className="mb-1.5 block text-xs font-semibold text-slate-300">Broker</label>
            <select id="exec-broker-select" value={broker} onChange={(e) => setBroker(e.target.value as ExecutionBrokerProvider)} className="min-h-11 w-full rounded-lg border border-slate-700 bg-[#090D16] px-3 py-2 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400">
              {SUPPORTED_EXECUTION_BROKERS.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
        </div>
        {broker === 'dhan' ? (
          <form onSubmit={connectDhanAccount} className="grid gap-3 sm:grid-cols-2">
            {!credentialEncryptionConfigured && <p role="status" className="sm:col-span-2 rounded-lg border border-amber-700/50 bg-amber-950/20 px-3 py-2 text-sm text-amber-100">Server-side credential encryption is not configured, so Dhan credentials cannot be stored yet.</p>}
            <div>
              <label htmlFor="dhan-client-id" className="mb-1.5 block text-xs font-semibold text-slate-300">Dhan Client ID</label>
              <input id="dhan-client-id" inputMode="numeric" autoComplete="off" value={dhanClientId} onChange={(event) => setDhanClientId(event.target.value)} required pattern="[0-9]{5,15}" className="min-h-11 w-full rounded-lg border border-slate-700 bg-[#090D16] px-3 py-2 text-sm font-mono text-white" />
            </div>
            <div>
              <label htmlFor="dhan-access-token" className="mb-1.5 block text-xs font-semibold text-slate-300">Dhan Access Token</label>
              <input id="dhan-access-token" type="password" autoComplete="new-password" value={dhanAccessToken} onChange={(event) => setDhanAccessToken(event.target.value)} required minLength={20} maxLength={16384} className="min-h-11 w-full rounded-lg border border-slate-700 bg-[#090D16] px-3 py-2 text-sm font-mono text-white" />
            </div>
            <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
              <button type="submit" disabled={isConnectingDhan || !credentialEncryptionConfigured} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-4 py-2 text-sm font-semibold text-indigo-200 disabled:opacity-50">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                {isConnectingDhan ? 'Verifying token...' : 'Verify and store Dhan token'}
              </button>
              {brokerConnectionStatus.credentialsStored && <button type="button" disabled={isDisconnectingBroker} onClick={() => void disconnectBrokerAccount()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-rose-400/40 bg-rose-500/10 px-4 py-2 text-sm font-semibold text-rose-200 disabled:opacity-50">{isDisconnectingBroker ? 'Removing...' : 'Remove stored token'}</button>}
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={async () => {
              const result = await requestAdminBrokerConnection(broker);
              showNotice('info', result.message);
            }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-4 py-2 text-sm font-semibold text-indigo-200 transition-colors hover:bg-indigo-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300">
              <Bell className="h-4 w-4" aria-hidden="true" /> Request secure broker setup
            </button>
            <p className="text-xs text-slate-400">A verified {broker.toUpperCase()} execution adapter is not connected in this application.</p>
          </div>
        )}
        <div role="status" className="rounded-lg border border-amber-700/50 bg-amber-950/20 px-3 py-2.5 text-sm text-amber-100">
          {brokerConnectionStatus.isConnected
            ? `Dhan account ${brokerConnectionStatus.clientIdMasked || ''} is verified${brokerConnectionStatus.tokenExpiresAt ? ` until ${new Date(brokerConnectionStatus.tokenExpiresAt).toLocaleString()}` : ''}. Live order routing remains disabled.`
            : credentialReadError ? 'Stored Dhan credentials cannot be decrypted. Restore the original server encryption key before reconnecting.'
              : brokerConnectionStatus.tokenExpired ? 'The stored Dhan access token is expired. Replace it with a current token.'
                : brokerConnectionStatus.credentialsStored ? 'A Dhan token is stored but is not currently usable.' : 'No verified Dhan token is stored. Live broker order routing is currently unavailable.'}
        </div>
        {broker === 'dhan' && (
          <div className="space-y-2 rounded-lg border border-slate-700 bg-slate-950/40 p-3">
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => void checkDhanOrderReadiness()} disabled={isCheckingDhanReadiness} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                {isCheckingDhanReadiness ? 'Checking read-only prerequisites...' : 'Check Dhan order prerequisites'}
              </button>
              <span className="text-[11px] text-slate-400">Reads token, static-IP status, and available funds. It does not change Dhan settings or send orders.</span>
            </div>
            {dhanOrderReadiness && (
              <div role="status" className="space-y-1 text-[11px] leading-5 text-slate-300">
                <p>Dhan token: <strong className={dhanOrderReadiness.tokenValid ? 'text-emerald-300' : 'text-amber-300'}>{dhanOrderReadiness.tokenValid ? 'valid' : 'not verified'}</strong>. Static IP: <strong className={dhanOrderReadiness.staticIp?.ready ? 'text-emerald-300' : 'text-amber-300'}>{dhanOrderReadiness.staticIp?.ready ? 'server IP matches Dhan whitelist' : 'not ready'}</strong>. Live routing: <strong className="text-amber-300">disabled</strong>.</p>
                {dhanOrderReadiness.funds && <p>Available Dhan balance: <strong className="text-white">₹{dhanOrderReadiness.funds.availableBalance.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>{dhanOrderReadiness.funds.utilizedAmount !== null ? ` · utilized ₹${dhanOrderReadiness.funds.utilizedAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}. Read from the authenticated account; not a margin estimate for this strategy.</p>}
                <ul className="list-disc space-y-0.5 pl-5 text-slate-400">
                  {dhanOrderReadiness.blockers.map((blocker, index) => <li key={`${index}-${blocker}`}>{blocker}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}
        {broker === 'dhan' && (
          <div className="space-y-3 rounded-lg border border-slate-700 bg-slate-950/40 p-3">
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => void refreshLiveIntents()} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200">Refresh application order intents</button>
              <span className="text-[11px] text-slate-400">Local audit records. Reconciliation checks Dhan by correlation ID and never places or retries an order.</span>
            </div>
            {liveIntentsError && <p role="alert" className="text-xs text-rose-300">{liveIntentsError}</p>}
            {liveIntents && (liveIntents.length ? <div className="space-y-2">
              {liveIntents.map((intent) => <div key={intent.id} className="rounded-md border border-slate-800 bg-slate-950/60 p-2 text-[11px] text-slate-300">
                <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-white">{intent.status}</strong><span>{intent.request.transactionType} {intent.request.exchangeSegment} · ID {intent.request.securityId} · qty {intent.request.quantity}</span><button type="button" disabled={loadingLiveIntentId === intent.id} onClick={() => void loadLiveIntentEvents(intent.id)} className="rounded border border-slate-700 px-2 py-1 text-slate-200 disabled:opacity-50">{loadingLiveIntentId === intent.id ? 'Loading…' : 'Event history'}</button>{['UNKNOWN','DISPATCHING','PENDING','PART_TRADED'].includes(intent.status) && <button type="button" disabled={loadingLiveIntentId === intent.id} onClick={() => void reconcileLiveIntent(intent.id)} className="rounded border border-amber-700 px-2 py-1 text-amber-200 disabled:opacity-50">Refresh from Dhan</button>}</div>
                <p className="mt-1 text-slate-500">Strategy {intent.strategyId}{intent.groupId ? ` · group ${intent.groupId.slice(-10)}` : ''} · filled {intent.filledQuantity}{intent.averageFillPrice ? ` at ${intent.averageFillPrice}` : ''} · {new Date(intent.updatedAt).toLocaleString()}</p>
                {liveIntentEvents[intent.id] && <ol className="mt-2 space-y-1 border-l border-slate-700 pl-3 text-slate-400">{liveIntentEvents[intent.id].map((event, index) => <li key={`${event.createdAt}-${index}`}>{new Date(event.createdAt).toLocaleString()} · {event.status}{event.eventCode ? ` · ${event.eventCode}` : ''} · filled {event.filledQuantity}</li>)}</ol>}
              </div>)}
            </div> : <p className="text-[11px] text-slate-500">{liveIntents ? 'No local order intents are recorded.' : 'Refresh to load local order-intent history.'}</p>)}
          </div>
        )}
        {broker === 'dhan' && (
          <div className="space-y-3 rounded-lg border border-slate-700 bg-slate-950/40 p-3">
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => void refreshDhanAccountActivity()} disabled={isRefreshingDhanActivity || !brokerConnectionStatus.credentialsStored} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-50">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                {isRefreshingDhanActivity ? 'Refreshing read-only data...' : 'Refresh broker activity'}
              </button>
              <span className="text-[11px] text-slate-400">Read-only orders, trades, and open positions for this Dhan account. No order controls are available here.</span>
            </div>
            {dhanActivityError && <p role="alert" className="text-xs text-rose-300">{dhanActivityError}</p>}
            {dhanActivity && (
              <div className="space-y-2 text-xs text-slate-300">
                <p className="text-[11px] text-slate-500">Refreshed {new Date(dhanActivity.refreshedAt).toLocaleString()}. Data comes directly from Dhan and is not merged with paper bots.</p>
                {dhanActivity.discardedRows.orders + dhanActivity.discardedRows.trades + dhanActivity.discardedRows.positions > 0 && <p role="status" className="text-amber-300">Some provider rows without valid identifiers were omitted.</p>}
                {dhanActivity.truncated.orders && <p role="status" className="text-amber-300">The provider response exceeded the 500-order display limit.</p>}
                {dhanActivity.truncated.trades && <p role="status" className="text-amber-300">The provider response exceeded the 500-trade display limit.</p>}
                {dhanActivity.truncated.positions && <p role="status" className="text-amber-300">The provider response exceeded the 500-position display limit.</p>}

                <details className="rounded-md border border-slate-800 bg-slate-950/50 p-2">
                  <summary className="cursor-pointer font-semibold text-slate-200">Positions ({dhanActivity.positions.length})</summary>
                  {dhanActivity.positions.length ? <div className="mt-2 overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-[11px]"><thead className="text-slate-500"><tr><th className="py-1 pr-3">Contract</th><th className="py-1 pr-3">Product</th><th className="py-1 pr-3">Net qty</th><th className="py-1 pr-3">Realized P&amp;L</th><th className="py-1 pr-3">Unrealized P&amp;L</th></tr></thead><tbody>{dhanActivity.positions.slice(0, 20).map((row, index) => <tr key={`${activityText(row, 'securityId')}-${index}`} className="border-t border-slate-800"><td className="py-1.5 pr-3">{activityText(row, 'tradingSymbol')} <span className="text-slate-500">{activityText(row, 'expiryDate') !== '-' ? `${activityText(row, 'expiryDate')} ${activityText(row, 'optionType')} ${activityText(row, 'strikePrice')}` : ''}</span></td><td className="py-1.5 pr-3">{activityText(row, 'productType')}</td><td className="py-1.5 pr-3 tabular-nums">{activityText(row, 'netQuantity')}</td><td className="py-1.5 pr-3 tabular-nums">{activityNumber(row, 'realizedPnl') === null ? '-' : <Rupee amount={activityNumber(row, 'realizedPnl')!} />}</td><td className="py-1.5 pr-3 tabular-nums">{activityNumber(row, 'unrealizedPnl') === null ? '-' : <Rupee amount={activityNumber(row, 'unrealizedPnl')!} />}</td></tr>)}</tbody></table>{dhanActivity.positions.length > 20 && <p className="mt-1 text-[10px] text-slate-500">Showing 20 of {dhanActivity.positions.length} positions.</p>}</div> : <p className="mt-2 text-[11px] text-slate-500">No positions were returned.</p>}
                </details>

                <details className="rounded-md border border-slate-800 bg-slate-950/50 p-2">
                  <summary className="cursor-pointer font-semibold text-slate-200">Today's orders ({dhanActivity.orders.length})</summary>
                  {dhanActivity.orders.length ? <div className="mt-2 overflow-x-auto"><table className="w-full min-w-[42rem] text-left text-[11px]"><thead className="text-slate-500"><tr><th className="py-1 pr-3">Symbol</th><th className="py-1 pr-3">Side</th><th className="py-1 pr-3">Status</th><th className="py-1 pr-3">Filled / qty</th><th className="py-1 pr-3">Avg. fill</th><th className="py-1 pr-3">Updated</th></tr></thead><tbody>{dhanActivity.orders.slice(0, 20).map((row) => <tr key={activityText(row, 'orderId')} className="border-t border-slate-800"><td className="py-1.5 pr-3">{activityText(row, 'tradingSymbol')}</td><td className="py-1.5 pr-3">{activityText(row, 'side')}</td><td className="py-1.5 pr-3">{activityText(row, 'status')}</td><td className="py-1.5 pr-3 tabular-nums">{activityText(row, 'filledQuantity')} / {activityText(row, 'quantity')}</td><td className="py-1.5 pr-3 tabular-nums">{activityNumber(row, 'averageTradedPrice') === null ? '-' : <Rupee amount={activityNumber(row, 'averageTradedPrice')!} />}</td><td className="py-1.5 pr-3">{activityText(row, 'updatedAt')}</td></tr>)}</tbody></table>{dhanActivity.orders.length > 20 && <p className="mt-1 text-[10px] text-slate-500">Showing 20 of {dhanActivity.orders.length} orders.</p>}</div> : <p className="mt-2 text-[11px] text-slate-500">No orders were returned for today.</p>}
                </details>

                <details className="rounded-md border border-slate-800 bg-slate-950/50 p-2">
                  <summary className="cursor-pointer font-semibold text-slate-200">Today's trades ({dhanActivity.trades.length})</summary>
                  {dhanActivity.trades.length ? <div className="mt-2 overflow-x-auto"><table className="w-full min-w-[36rem] text-left text-[11px]"><thead className="text-slate-500"><tr><th className="py-1 pr-3">Symbol</th><th className="py-1 pr-3">Side</th><th className="py-1 pr-3">Quantity</th><th className="py-1 pr-3">Price</th><th className="py-1 pr-3">Exchange time</th></tr></thead><tbody>{dhanActivity.trades.slice(0, 20).map((row, index) => <tr key={`${activityText(row, 'tradeId')}-${index}`} className="border-t border-slate-800"><td className="py-1.5 pr-3">{activityText(row, 'tradingSymbol')}</td><td className="py-1.5 pr-3">{activityText(row, 'side')}</td><td className="py-1.5 pr-3 tabular-nums">{activityText(row, 'quantity')}</td><td className="py-1.5 pr-3 tabular-nums">{activityNumber(row, 'price') === null ? '-' : <Rupee amount={activityNumber(row, 'price')!} />}</td><td className="py-1.5 pr-3">{activityText(row, 'exchangeTime')}</td></tr>)}</tbody></table>{dhanActivity.trades.length > 20 && <p className="mt-1 text-[10px] text-slate-500">Showing 20 of {dhanActivity.trades.length} trades.</p>}</div> : <p className="mt-2 text-[11px] text-slate-500">No trades were returned for today.</p>}
                </details>
              </div>
            )}
          </div>
        )}
        <p className="text-[11px] leading-5 text-slate-500">Dhan access tokens are time-limited. Order placement, modification, and cancellation also require your Dhan account to whitelist the server’s static IP. These settings must be completed by you with Dhan; this app only reads the configured IP. Connection verification does not change broker settings.</p>
      </section>

      {/* 3. Rule 6: Global Emergency Kill Switch */}
      <div className="bg-[#0F172A] border border-rose-900/60 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-rose-950 border border-rose-600/60 flex items-center justify-center shrink-0">
            <AlertOctagon className="w-5 h-5 text-rose-400" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">
              Emergency Kill Switch (Global Circuit Breaker)
            </h2>
            <p className="text-xs text-slate-300 mt-0.5 max-w-2xl">
              In case of malfunction or abnormal market volatility, halt new paper strategy entries across this account. Open virtual equity positions are monitored for exits when verified quotes are available. No broker positions are changed. Password confirmation is required.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setIsKillSwitchModalOpen(true)}
          className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-extrabold whitespace-nowrap shrink-0 flex items-center gap-2 shadow-lg"
        >
          <AlertOctagon className="w-4 h-4" />
          <span>Emergency Kill Switch</span>
        </button>
      </div>
    </div>
  );
};
