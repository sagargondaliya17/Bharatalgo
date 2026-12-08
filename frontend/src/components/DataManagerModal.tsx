import React, { useState, useEffect } from 'react';
import { useTrading } from '../context/TradingContext';
import {
  Database,
  Radio,
  RefreshCw,
  Download,
  CheckCircle,
  Server,
  Zap,
  Code2,
  Check,
  Copy,
  X,
  Eye,
  ExternalLink,
  KeyRound,
  AlertTriangle,
} from 'lucide-react';
import { Rupee } from './Currency';
import { DataBrokerProvider } from '../core/calculations';

interface StoredFileMeta {
  fileName: string;
  symbol: string;
  interval: string;
  totalStoredBars: number;
  earliestBarTime: string;
  latestBarTime: string;
  lastUpdatedIso: string;
}

interface StoredCandle {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const DataManagerModal: React.FC = () => {
  const {
    isDataManagerOpen,
    setIsDataManagerOpen,
    dataBroker,
    setDataBroker,
    activeQuoteSource,
    fyersStatus: ctxFyersStatus,
    kotakStatus: ctxKotakStatus,
    fyersSessionHealth,
    fyersReloginReason,
    isCheckingFyersSession,
    checkFyersTokenValidity,
    dismissFyersReloginBanner,
    refreshBrokerStatuses,
    dataSourceMode,
    liveFeedError,
    isLiveFeedActive,
    marketSessionOpen,
    setDataSourceMode,
    liveFeedLatency,
    refreshLiveQuotes,
    instruments,
    selectedInstrument,
    setSelectedInstrument,
  } = useTrading();

  const [activeTab, setActiveTab] = useState<'live' | 'historical' | 'broker'>('live');
  const [selectedSymbol, setSelectedSymbol] = useState<string>(selectedInstrument.symbol || 'NIFTY');
  const [selectedInterval, setSelectedInterval] = useState<'1d' | '1h'>('1d');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isTestingBroker, setIsTestingBroker] = useState(false);
  const [brokerTestResult, setBrokerTestResult] = useState<any | null>(null);
  const [selectedBroker, setSelectedBroker] = useState<'fyers' | 'kotak' | 'zerodha' | 'upstox' | 'angelone' | 'dhan'>('zerodha');
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [copiedEnv, setCopiedEnv] = useState(false);
  const [copiedFyersEnv, setCopiedFyersEnv] = useState(false);
  const [storedFiles, setStoredFiles] = useState<StoredFileMeta[]>([]);
  const [isLoadingStoredFiles, setIsLoadingStoredFiles] = useState(false);
  const [previewFile, setPreviewFile] = useState<StoredFileMeta | null>(null);
  const [previewCandles, setPreviewCandles] = useState<StoredCandle[]>([]);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [storedFileError, setStoredFileError] = useState<string | null>(null);

  // Kotak Neo Live API State
  const [kotakNeoStatus, setKotakNeoStatus] = useState<any | null>(ctxKotakStatus);
  const [isTestingKotakNeo, setIsTestingKotakNeo] = useState(false);
  const [kotakNeoTestResult, setKotakNeoTestResult] = useState<any | null>(null);

  // Fyers API v3 State & Daily OAuth Token Flow
  const [fyersStatus, setFyersStatus] = useState<any | null>(ctxFyersStatus);
  const [isTestingFyers, setIsTestingFyers] = useState(false);
  const [fyersTestResult, setFyersTestResult] = useState<any | null>(null);
  const [fyersAuthInput, setFyersAuthInput] = useState('');
  const [isExchangingFyersAuth, setIsExchangingFyersAuth] = useState(false);
  const [fyersAuthResult, setFyersAuthResult] = useState<{ success: boolean; message: string } | null>(null);
  const [copiedFyersAuthUrl, setCopiedFyersAuthUrl] = useState(false);
  const [showFyersDailyFlow, setShowFyersDailyFlow] = useState(false);
  const [dhanStatus, setDhanStatus] = useState<any | null>(ctxFyersStatus);
  const [dhanClientId, setDhanClientId] = useState('');
  const [dhanAccessToken, setDhanAccessToken] = useState('');
  const [isSavingDhan, setIsSavingDhan] = useState(false);
  const [isTestingDhan, setIsTestingDhan] = useState(false);
  const [isRenewingDhan, setIsRenewingDhan] = useState(false);
  const [dhanResult, setDhanResult] = useState<any | null>(null);

  useEffect(() => setFyersStatus(ctxFyersStatus), [ctxFyersStatus]);
  useEffect(() => setKotakNeoStatus(ctxKotakStatus), [ctxKotakStatus]);

  const refreshStoredFiles = async () => {
    setIsLoadingStoredFiles(true);
    setStoredFileError(null);
    try {
      const response = await fetch('/api/market/cache-status');
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(data.files)) throw new Error(data.error || 'Could not read local cache status.');
      setStoredFiles(data.files);
    } catch (error) {
      setStoredFileError(error instanceof Error ? error.message : 'Could not read local cache status.');
    } finally {
      setIsLoadingStoredFiles(false);
    }
  };

  const inspectStoredFile = async (file: StoredFileMeta) => {
    setPreviewFile(file);
    setPreviewCandles([]);
    setIsLoadingPreview(true);
    setStoredFileError(null);
    try {
      const params = new URLSearchParams({ symbol: file.symbol, interval: file.interval });
      const response = await fetch(`/api/market/cache-file?${params}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(data.candles)) throw new Error(data.error || 'Could not read this cache file.');
      setPreviewCandles(data.candles);
    } catch (error) {
      setStoredFileError(error instanceof Error ? error.message : 'Could not read this cache file.');
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const downloadStoredFile = (file: StoredFileMeta) => {
    const params = new URLSearchParams({ symbol: file.symbol, interval: file.interval });
    const link = document.createElement('a');
    link.href = `/api/market/cache-file.csv?${params}`;
    link.download = `${file.symbol}_${file.interval}_Persistent_Candles.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const checkBrokerStatuses = async () => {
    try {
      const dhanRes = await fetch('/api/dhan/status').catch(() => null);
      if (dhanRes?.ok) setDhanStatus(await dhanRes.json());
      await refreshBrokerStatuses();
    } catch (e) {
      console.warn('Failed to fetch broker statuses:', e);
    }
  };

  useEffect(() => {
    if (isDataManagerOpen) {
      checkBrokerStatuses();
      if (activeTab === 'historical') refreshStoredFiles();
      if (fyersReloginReason) {
        setActiveTab('live');
        setShowFyersDailyFlow(true);
      }
    }
  }, [isDataManagerOpen, fyersReloginReason, activeTab]);

  if (!isDataManagerOpen) return null;

  const handleTestKotakNeo = async () => {
    setIsTestingKotakNeo(true);
    setKotakNeoTestResult(null);
    try {
      const res = await fetch('/api/kotak-neo/test', { method: 'POST' });
      const data = await res.json();
      setKotakNeoTestResult(data);
    } catch (e: any) {
      setKotakNeoTestResult({ success: false, message: e.message || 'Handshake failed' });
    } finally {
      setIsTestingKotakNeo(false);
    }
  };

  const handleTestFyers = async () => {
    setIsTestingFyers(true);
    setFyersTestResult(null);
    try {
      const res = await fetch('/api/fyers/test', { method: 'POST' });
      const data = await res.json();
      setFyersTestResult(data);
    } catch (e: any) {
      setFyersTestResult({ success: false, message: e.message || 'Fyers handshake failed' });
    } finally {
      setIsTestingFyers(false);
    }
  };

  const handleSaveDhan = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingDhan(true);
    setDhanResult(null);
    try {
      const response = await fetch('/api/dhan/configure', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: dhanClientId, accessToken: dhanAccessToken }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not save Dhan credentials.');
      setDhanStatus(data.status);
      setDhanClientId('');
      setDhanAccessToken('');
      setDhanResult({ success: true, message: 'Credentials saved on the server. Run the handshake to verify the Data API subscription.' });
      await refreshBrokerStatuses();
      await refreshLiveQuotes('dhan');
    } catch (error) {
      setDhanResult({ success: false, message: error instanceof Error ? error.message : 'Could not save Dhan credentials.' });
    } finally { setIsSavingDhan(false); }
  };

  const handleTestDhan = async () => {
    setIsTestingDhan(true);
    setDhanResult(null);
    try {
      const response = await fetch('/api/dhan/test', { method: 'POST' });
      const data = await response.json();
      setDhanResult(data);
      if (data.success) {
        if (data.status) setDhanStatus(data.status);
        await refreshLiveQuotes('dhan');
      }
    } catch (error) {
      setDhanResult({ success: false, message: error instanceof Error ? error.message : 'Dhan handshake failed.' });
    } finally { setIsTestingDhan(false); }
  };

  const handleRenewDhan = async () => {
    setIsRenewingDhan(true);
    setDhanResult(null);
    try {
      const response = await fetch('/api/dhan/renew', { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Dhan token renewal failed.');
      setDhanStatus(data.status);
      setDhanResult({ success: true, message: `Dhan token renewed${data.expiresAt ? ` until ${new Date(data.expiresAt).toLocaleString()}` : ''}.` });
      await refreshLiveQuotes('dhan');
    } catch (error) {
      setDhanResult({ success: false, message: error instanceof Error ? error.message : 'Dhan token renewal failed.' });
    } finally { setIsRenewingDhan(false); }
  };

  const handleExchangeFyersAuthCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fyersAuthInput.trim()) {
      setFyersAuthResult({
        success: false,
        message: 'Paste the full Fyers redirect URL or auth_code first.',
      });
      return;
    }
    setIsExchangingFyersAuth(true);
    setFyersAuthResult(null);
    try {
      const res = await fetch('/api/fyers/exchange-authcode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ authCodeOrUrl: fyersAuthInput.trim() }),
      });
      const data = await res.json();
      if (data.status) setFyersStatus(data.status);
      if (data.handshake) setFyersTestResult(data.handshake);
      setFyersAuthResult({
        success: Boolean(data.success),
        message: data.message || (data.success ? 'Daily access token activated.' : 'Token exchange failed.'),
      });
      if (data.success) {
        setFyersAuthInput('');
        setShowFyersDailyFlow(false);
        await refreshBrokerStatuses();
        await refreshLiveQuotes('fyers');
      }
    } catch (err: any) {
      setFyersAuthResult({
        success: false,
        message: err?.message || 'Network error while exchanging Fyers auth_code.',
      });
    } finally {
      setIsExchangingFyersAuth(false);
    }
  };

  const handleClearFyersToken = async () => {
    try {
      const res = await fetch('/api/fyers/clear-token', { method: 'POST' });
      const data = await res.json();
      if (data.status) setFyersStatus(data.status);
      setFyersTestResult(null);
      setFyersAuthResult(null);
      setShowFyersDailyFlow(true);
      await refreshBrokerStatuses();
    } catch (err) {
      console.warn('Failed to clear Fyers token:', err);
    }
  };

  const copyFyersAuthUrl = () => {
    if (!fyersStatus?.authUrl) return;
    navigator.clipboard.writeText(fyersStatus.authUrl);
    setCopiedFyersAuthUrl(true);
    setTimeout(() => setCopiedFyersAuthUrl(false), 2000);
  };

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    await refreshLiveQuotes(dataBroker);
    setTimeout(() => setIsRefreshing(false), 500);
  };

  const handleTestBroker = async () => {
    setIsTestingBroker(true);
    setBrokerTestResult(null);
    if (selectedBroker !== 'dhan') {
      setBrokerTestResult({
        success: false,
        message: `${selectedBroker} gateway verification is not integrated. No connection was attempted.`,
        latencyMs: 0,
      });
      setIsTestingBroker(false);
      return;
    }
    try {
      const res = await fetch('/api/dhan/test', { method: 'POST', credentials: 'same-origin' });
      const data = await res.json();
      setBrokerTestResult({
        success: Boolean(res.ok && data.success),
        message: data.message || data.error || 'Dhan handshake did not complete.',
        latencyMs: Number(data.latencyMs) || 0,
      });
    } catch (e: any) {
      setBrokerTestResult({ success: false, message: e.message || 'Dhan connection check failed.', latencyMs: 0 });
    } finally {
      setIsTestingBroker(false);
    }
  };

  const handleDownloadCsv = () => {
    const range = selectedInterval === '1h' ? '1y' : '5y';
    window.location.href = `/api/market/download-csv?symbol=${selectedSymbol}&interval=${selectedInterval}&range=${range}&broker=${encodeURIComponent(
      dataBroker
    )}`;
  };

  const fyersEnvTemplate = `# Fyers API v3 Historical & Live Market Data (.env)
FYERS_APP_ID="your_fyers_app_id"
FYERS_SECRET_KEY="your_fyers_secret_key"
FYERS_ACCESS_TOKEN="your_fyers_access_token"
FYERS_REDIRECT_URI="http://localhost:3000/api/fyers/callback"`;

  const kotakEnvTemplate = `# Kotak Securities Neo API Configuration (.env)
KOTAK_CONSUMER_KEY="your_consumer_key"
KOTAK_UCC="your_ucc_code"
KOTAK_MOBILE="+919876543210"
KOTAK_MPIN="your_mpin"
KOTAK_TOTP_SECRET="your_base32_totp_secret"
KOTAK_ENVIRONMENT="prod"`;

  const fyersPythonSnippet = `# Fyers API v3 Daily OAuth Token Generation & Historical/Live Pipeline
from fyers_apiv3 import fyersModel
import os

client_id = os.getenv("FYERS_APP_ID")
secret_key = os.getenv("FYERS_SECRET_KEY")
redirect_uri = os.getenv("FYERS_REDIRECT_URI", "https://trade.fyers.in/api-login/redirect-uri/index.html")

# 1. Generate Daily Auth Code URL (Tokens expire every day at 6:30 AM IST)
session = fyersModel.SessionModel(
    client_id=client_id,
    secret_key=secret_key,
    redirect_uri=redirect_uri,
    response_type="code",
    grant_type="authorization_code"
)
print("Open Fyers Login URL:", session.generate_authcode())

# 2. Exchange auth_code for daily access_token
# session.set_token(auth_code)
# token_resp = session.generate_token()
# access_token = token_resp["access_token"]

fyers = fyersModel.FyersModel(
    client_id=client_id,
    token=os.getenv("FYERS_ACCESS_TOKEN"),
    is_async=False
)

# 3. Fetch Historical Candles & Live Quotes
history_resp = fyers.history(data={
    "symbol": "NSE:NIFTY50-INDEX",
    "resolution": "D",
    "date_format": "1",
    "range_from": "2024-01-01",
    "range_to": "2026-11-01",
    "cont_flag": "1"
})
print(f"Fyers Candles Loaded: {len(history_resp.get('candles', []))}")`;

  const kotakPythonSnippet = `# Kotak Securities Neo API Live Tick Stream & Order Execution
from neo_api_client import NeoAPI
import os

client = NeoAPI(
    consumer_key=os.getenv("KOTAK_CONSUMER_KEY", "your_consumer_key"),
    environment=os.getenv("KOTAK_ENVIRONMENT", "prod")
)

# 1. Login with registered mobile & MPIN
client.login(
    mobilenumber=os.getenv("KOTAK_MOBILE", "+919876543210"),
    password=os.getenv("KOTAK_MPIN", "YOUR_MPIN")
)

# 2. Live Market Tick Stream (NIFTY 50 & BANKNIFTY)
def on_ticks(ticks):
    for tick in ticks:
        print(f"Kotak Neo Tick: {tick.get('trading_symbol')} LTP: ₹{tick.get('ltp')}")

client.on_message = on_ticks
client.subscribe(instrument_tokens=[
    {"instrument_token": "26000", "exchange_segment": "nse_cm"},  # NIFTY 50
    {"instrument_token": "26009", "exchange_segment": "nse_cm"},  # BANK NIFTY
    {"instrument_token": "2885", "exchange_segment": "nse_cm"}    # RELIANCE
], is_index=True)`;

  const pythonSnippet = `# Multi-Broker WebSocket Tick Ingestion Pipeline
from kiteconnect import KiteTicker
import os

kws = KiteTicker(os.getenv("BROKER_API_KEY"), os.getenv("BROKER_ACCESS_TOKEN"))

def on_ticks(ws, ticks):
    for tick in ticks:
        print(f"LTP: {tick['last_price']} | Volume: {tick['volume_traded']}")

def on_connect(ws, response):
    ws.subscribe([256265, 260105])
    ws.set_mode(ws.MODE_FULL, [256265, 260105])

kws.on_ticks = on_ticks
kws.on_connect = on_connect
kws.connect()`;

  const copyToClipboard = () => {
    const textToCopy =
      selectedBroker === 'fyers'
        ? fyersPythonSnippet
        : selectedBroker === 'kotak'
        ? kotakPythonSnippet
        : pythonSnippet;
    navigator.clipboard.writeText(textToCopy);
    setCopiedSnippet(true);
    setTimeout(() => setCopiedSnippet(false), 2000);
  };

  const copyEnvToClipboard = () => {
    navigator.clipboard.writeText(kotakEnvTemplate);
    setCopiedEnv(true);
    setTimeout(() => setCopiedEnv(false), 2000);
  };

  const copyFyersEnvToClipboard = () => {
    navigator.clipboard.writeText(fyersEnvTemplate);
    setCopiedFyersEnv(true);
    setTimeout(() => setCopiedFyersEnv(false), 2000);
  };

  const brokerOptions: { id: DataBrokerProvider; label: string; subtitle: string }[] = [
    { id: 'dhan', label: 'Dhan Data APIs', subtitle: 'Historical OHLCV + Rolling Expired Options + Live Quotes' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-950/50">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">
                Market Data & Incremental Storage Engine
              </h2>
              <p className="text-xs text-slate-400">
                Configure live exchange tick streams, broker WebSockets, and on-demand incremental historical archives.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsDataManagerOpen(false)}
            aria-label="Close Data Manager"
            className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-slate-800 bg-slate-950/30 px-6 gap-2 pt-2">
          <button
            type="button"
            onClick={() => setActiveTab('live')}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-t-lg transition-all border-b-2 whitespace-nowrap shrink-0 ${
              activeTab === 'live'
                ? 'border-indigo-500 text-indigo-400 bg-indigo-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Radio className="w-4 h-4" />
            <span>Live Market Feed</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('historical')}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-t-lg transition-all border-b-2 whitespace-nowrap shrink-0 ${
              activeTab === 'historical'
                ? 'border-indigo-500 text-indigo-400 bg-indigo-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Database className="w-4 h-4" />
            <span>On-Demand Incremental Store (5Y Daily / 1Y Hourly)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('broker')}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-t-lg transition-all border-b-2 whitespace-nowrap shrink-0 ${
              activeTab === 'broker'
                ? 'border-indigo-500 text-indigo-400 bg-indigo-500/5'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Server className="w-4 h-4" />
            <span>Broker Connect Hub</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1">
          {activeTab === 'live' && (
            <div className="space-y-5">
              <form onSubmit={handleSaveDhan} className="p-5 rounded-xl bg-slate-950 border border-indigo-500/40 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-bold text-white">Dhan Data APIs — sole market-data provider</div>
                    <p className="text-xs text-slate-400 mt-1 max-w-3xl">
                      Subscribe to Data APIs in Dhan Web, then enter the Client ID and Access Token below. Credentials entered here are saved on the server. Values placed in .env.example are only a template and are not loaded; use .env or this form instead.
                    </p>
                    <div className={`text-xs mt-2 font-semibold ${dhanStatus?.tokenExpired ? 'text-rose-300' : dhanStatus?.configured ? 'text-emerald-400' : 'text-amber-300'}`}>
                      {dhanStatus?.configured
                        ? dhanStatus.tokenExpired
                          ? `Token expired (${dhanStatus.clientId})${dhanStatus.tokenExpiresAt ? ` · expired ${new Date(dhanStatus.tokenExpiresAt).toLocaleString()}` : ''} · enter a fresh token from Dhan Web`
                          : `Configured (${dhanStatus.clientId})${dhanStatus.tokenExpiresAt ? ` · token expires ${new Date(dhanStatus.tokenExpiresAt).toLocaleString()}` : ''}${dhanStatus.automaticRenewal ? ' · automatic renewal enabled' : ''}`
                        : 'Awaiting Dhan Data API credentials'}
                    </div>
                  </div>
                  <a href="https://web.dhan.co/" target="_blank" rel="noreferrer" className="text-xs text-indigo-300 underline whitespace-nowrap">Open Dhan Web</a>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <input value={dhanClientId} onChange={(event) => setDhanClientId(event.target.value)} autoComplete="off" placeholder="Dhan Client ID" className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white outline-none focus:border-indigo-500" />
                  <input value={dhanAccessToken} onChange={(event) => setDhanAccessToken(event.target.value)} autoComplete="new-password" type="password" placeholder="Dhan Access Token (daily token)" className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white outline-none focus:border-indigo-500" />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={isSavingDhan || !dhanClientId || !dhanAccessToken} className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold">
                    {isSavingDhan ? 'Saving securely…' : 'Save Dhan Credentials'}
                  </button>
                  <button type="button" onClick={handleTestDhan} disabled={isTestingDhan || !dhanStatus?.configured} className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white text-xs font-bold">
                    {isTestingDhan ? 'Testing…' : 'Test Dhan Data Handshake'}
                  </button>
                  <button type="button" onClick={handleRenewDhan} disabled={isRenewingDhan || !dhanStatus?.configured} className="px-4 py-2 rounded-lg bg-emerald-800 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold">
                    {isRenewingDhan ? 'Renewing…' : 'Renew Dhan Token'}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500">Tokens generated from Dhan Web are renewed automatically before expiry. Manual renewal is available here. A token that has already expired must be replaced with a fresh Dhan Web token.</p>
                {dhanResult && <div className={`text-xs rounded-lg px-3 py-2 border ${dhanResult.success ? 'text-emerald-300 bg-emerald-950/30 border-emerald-800' : 'text-rose-300 bg-rose-950/30 border-rose-800'}`}>{dhanResult.message || dhanResult.error}</div>}
              </form>

              {/* Active Data Broker Toggle */}
              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-300">
                      Active Market &amp; Historical Data Broker
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Dhan is the sole source for live quotes, historical candles, backtesting, and CSV exports. There are no broker or generated-data fallbacks.
                    </p>
                  </div>
                  <div className="text-[11px] font-mono text-indigo-400">
                    Active Feed: <strong>{activeQuoteSource}</strong>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {brokerOptions.map((opt) => {
                    const isSelected = dataBroker === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDataBroker(opt.id)}
                        className={`p-3 rounded-xl border text-left transition-all ${
                          isSelected
                            ? 'bg-indigo-600/20 border-indigo-500 text-white shadow-sm'
                            : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold">{opt.label}</span>
                          {isSelected && (
                            <span className="text-[10px] font-mono uppercase text-indigo-300 font-bold">
                              Selected
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-1">{opt.subtitle}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-semibold text-white">
                    Gateway:{' '}
                    DhanHQ v2 Data Engine
                  </div>
                  <div className="text-xs text-slate-400 flex items-center gap-3 mt-0.5 font-mono tabular-nums">
                    <span>Latency: <strong className="text-emerald-400">{liveFeedLatency}ms</strong></span>
                    <span>·</span>
                    <span>Update Interval: <strong>Persistent WebSocket; paced REST fallback</strong></span>
                  </div>
                </div>
                {liveFeedError && <div role="status" className="mt-2 text-xs text-rose-300">Quote refresh error: {liveFeedError}</div>}

                <button
                  type="button"
                  onClick={handleManualRefresh}
                  disabled={isRefreshing}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium rounded-lg transition-colors border border-slate-700"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                  <span>Refresh Quotes</span>
                </button>
              </div>

              {/* Legacy provider credential UI is intentionally retired from the data-provider flow. */}
              {false && <div className="p-4 rounded-xl bg-slate-950/80 border border-indigo-500/30 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="p-2 rounded-lg bg-indigo-600/15 border border-indigo-500/30 text-indigo-400 shrink-0 mt-0.5">
                      <Database className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-white">Fyers API v3 (Historical &amp; Live Data)</span>
                        <span
                          className={`text-xs font-medium ${
                            fyersStatus?.configured
                              ? 'text-emerald-400'
                              : fyersStatus?.tokenExpired
                              ? 'text-rose-400'
                              : 'text-amber-400'
                          }`}
                        >
                          ·{' '}
                          {fyersStatus?.configured
                            ? `Active (Valid until ${fyersStatus?.tokenExpiresAtIst || '06:30 AM IST'})`
                            : fyersStatus?.tokenExpired
                            ? 'Expired at 06:30 AM IST'
                            : fyersStatus?.oauthReady
                            ? 'Daily Token Needed (Expires 06:30 AM IST)'
                            : 'Awaiting .env Configuration'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                        {fyersStatus?.configured
                          ? `App ID ${fyersStatus.appId} · Access Token ${fyersStatus.accessToken}. Powers multi-year chunked OHLCV history and live quotes.`
                          : fyersStatus?.oauthReady
                          ? `App ID ${fyersStatus.appId} & Secret configured. Generate a fresh daily access token once each morning (resets 06:30 AM IST).`
                          : 'Set FYERS_APP_ID and FYERS_SECRET_KEY in .env to enable Fyers OAuth daily token generation & market data.'}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {fyersStatus?.configured ? (
                      <>
                        <button
                          type="button"
                          onClick={handleTestFyers}
                          disabled={isTestingFyers}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition-colors whitespace-nowrap"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isTestingFyers ? 'animate-spin' : ''}`} />
                          <span>{isTestingFyers ? 'Testing...' : 'Test Fyers Handshake'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowFyersDailyFlow((v) => !v)}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap"
                        >
                          <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                          <span>Refresh Daily Token</span>
                        </button>
                      </>
                    ) : fyersStatus?.oauthReady ? (
                      <button
                        type="button"
                        onClick={() => setShowFyersDailyFlow((v) => !v)}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-slate-950 rounded-lg text-xs font-bold transition-colors whitespace-nowrap"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>{showFyersDailyFlow ? 'Hide Token Generator' : 'Generate Daily Token'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={copyFyersEnvToClipboard}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        {copiedFyersEnv ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedFyersEnv ? 'Copied Fyers .env' : 'Copy Fyers .env'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Daily OAuth Auth-Code Generator & Exchange Panel */}
                {fyersStatus?.oauthReady && (!fyersStatus?.configured || showFyersDailyFlow) && (
                  <div className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-3">
                    {fyersReloginReason && (
                      <div className="p-2.5 rounded-lg bg-amber-950/50 border border-amber-500/40 flex items-start justify-between gap-2 text-xs text-amber-200">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-bold text-amber-300">Automated Session Guard:</span>{' '}
                            <span>{fyersReloginReason}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={dismissFyersReloginBanner}
                          aria-label="Dismiss Fyers re-login notice"
                          className="text-amber-300/70 hover:text-amber-200 shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>
                          Daily Fyers OAuth Token Flow (Expires 06:30 AM IST)
                          {fyersSessionHealth === 'expired' ? ' · EXPIRED' : fyersSessionHealth === 'invalid' ? ' · INVALID' : ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => checkFyersTokenValidity({ triggerReloginOnFailure: false })}
                          disabled={isCheckingFyersSession}
                          className="text-[11px] font-semibold text-indigo-300 hover:text-indigo-200 underline whitespace-nowrap"
                        >
                          {isCheckingFyersSession ? 'Validating...' : 'Re-Check Session'}
                        </button>
                        <span className="text-[11px] font-mono text-slate-400 truncate max-w-xs" title={fyersStatus.redirectUri}>
                          Redirect: {fyersStatus.redirectUri}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {fyersStatus.authUrl && (
                        <a
                          href={fyersStatus.authUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition-colors whitespace-nowrap"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>1. Open Fyers Login (Generate Auth Code)</span>
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={copyFyersAuthUrl}
                        className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap"
                      >
                        {copiedFyersAuthUrl ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedFyersAuthUrl ? 'Copied Login URL' : 'Copy Auth URL'}</span>
                      </button>
                      {fyersStatus.configured && (
                        <button
                          type="button"
                          onClick={handleClearFyersToken}
                          className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-950 hover:bg-rose-950/60 text-slate-400 hover:text-rose-300 border border-slate-800 rounded-lg text-xs font-medium transition-colors whitespace-nowrap"
                        >
                          <span>Clear Cached Token</span>
                        </button>
                      )}
                    </div>

                    <form onSubmit={handleExchangeFyersAuthCode} className="space-y-2">
                      <label htmlFor="fyers-auth-code-input" className="block text-[11px] text-slate-300 font-medium">
                        2. After logging in on Fyers, paste the redirected URL (containing <code className="text-indigo-300">auth_code=...</code>) or the raw <code className="text-indigo-300">auth_code</code> below:
                      </label>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          id="fyers-auth-code-input"
                          type="text"
                          value={fyersAuthInput}
                          onChange={(e) => setFyersAuthInput(e.target.value)}
                          placeholder="https://trade.fyers.in/api-login/redirect-uri/index.html?s=ok&code=200&auth_code=..."
                          className="flex-1 bg-slate-950 border border-slate-700 focus:border-indigo-500 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 outline-none"
                        />
                        <button
                          type="submit"
                          disabled={isExchangingFyersAuth}
                          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0"
                        >
                          <KeyRound className={`w-3.5 h-3.5 ${isExchangingFyersAuth ? 'animate-pulse' : ''}`} />
                          <span>{isExchangingFyersAuth ? 'Activating...' : '2. Activate Daily Token'}</span>
                        </button>
                      </div>
                    </form>

                    {fyersAuthResult?.message && (
                      <div
                        className={`p-2.5 rounded-lg border text-xs font-medium flex items-center gap-2 ${
                          fyersAuthResult!.success
                            ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                            : 'bg-rose-950/40 border-rose-500/30 text-rose-300'
                        }`}
                      >
                        <CheckCircle className="w-4 h-4 shrink-0" />
                        <span>{fyersAuthResult!.message}</span>
                      </div>
                    )}
                  </div>
                )}

                {fyersTestResult && (
                  <div
                    className={`mt-2 pt-3 border-t border-slate-800 flex items-center gap-2 text-xs font-medium ${
                      fyersTestResult.success ? 'text-emerald-400' : 'text-amber-300'
                    }`}
                  >
                    <CheckCircle className="w-4 h-4 shrink-0" />
                    <span>{fyersTestResult.message} ({fyersTestResult.latencyMs}ms)</span>
                  </div>
                )}
              </div>}

              {/* Kotak Securities Neo API Direct Feed Banner (Intact) */}
              {false && <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="p-2 rounded-lg bg-red-600/10 border border-red-500/30 text-red-400 shrink-0 mt-0.5">
                      <Zap className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-white">Kotak Securities Neo API</span>
                        <span className="text-xs text-slate-400">
                          · {kotakNeoStatus?.configured ? `Connected (${kotakNeoStatus.environment})` : 'Awaiting .env Configuration'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                        {kotakNeoStatus?.configured
                          ? `Active Direct Account: Consumer Key ${kotakNeoStatus.consumerKey} · Mobile ${kotakNeoStatus.mobileNumber}. Live Quotes & Order Execution (historical data routed via Fyers/Exchange).`
                          : 'Configure your Kotak Neo API keys in .env for live market ticks & order execution (historical OHLCV routed via Fyers/Exchange).'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {kotakNeoStatus?.configured ? (
                      <button
                        type="button"
                        onClick={handleTestKotakNeo}
                        disabled={isTestingKotakNeo}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-lg text-xs font-bold transition-colors"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isTestingKotakNeo ? 'animate-spin' : ''}`} />
                        <span>{isTestingKotakNeo ? 'Testing...' : 'Test Neo Handshake'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={copyEnvToClipboard}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors"
                      >
                        {copiedEnv ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedEnv ? 'Copied .env Keys' : 'Copy .env Template'}</span>
                      </button>
                    )}
                  </div>
                </div>
                {kotakNeoTestResult && (
                  <div className="mt-3 pt-3 border-t border-slate-800 flex items-center gap-2 text-xs font-medium text-emerald-400">
                    <CheckCircle className="w-4 h-4 shrink-0" />
                    <span>{kotakNeoTestResult.message} ({kotakNeoTestResult.latencyMs}ms)</span>
                  </div>
                )}
              </div>}

              {/* Data Source Selector */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={() => setDataSourceMode('live')}
                  className={`p-4 rounded-xl border text-left transition-all ${
                    dataSourceMode === 'live'
                      ? 'bg-indigo-500/10 border-indigo-500/40 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-bold flex items-center gap-2 text-white">
                      <Radio className="w-4 h-4 text-emerald-400" />
                      <span>Live Market Quotes (Default)</span>
                    </span>
                    {dataSourceMode === 'live' && (
                      <span className={`text-[11px] font-bold ${isLiveFeedActive ? 'text-emerald-400' : 'text-amber-300'}`}>
                        {isLiveFeedActive ? 'Live' : marketSessionOpen === false ? 'Market closed' : 'Unavailable'}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Fetches live market quotes from the connected Dhan Data APIs account; on failure no substitute feed is used.
                  </p>
                </button>

                {false && (
                <button
                  type="button"
                  onClick={() => setDataSourceMode('live')}
                  className={`p-4 rounded-xl border text-left transition-all ${
                    dataSourceMode === 'simulated'
                      ? 'bg-indigo-500/10 border-indigo-500/40 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-bold flex items-center gap-2 text-white">
                      <Zap className="w-4 h-4 text-amber-400" />
                      <span>Live Data Only</span>
                    </span>
                    {dataSourceMode === 'simulated' && (
                      <span className="text-[11px] font-bold text-indigo-400">Active</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Simulated or generated market data is disabled. If Dhan is unavailable, the app will show an error and will not substitute another source.
                  </p>
                </button>
                )}
              </div>

              {/* Live Tracked Instruments Table */}
              <div className="rounded-xl border border-slate-800 bg-slate-950 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                    Tracked Instruments ({instruments.length} Canonical Symbols)
                  </h3>
                  <span className="text-[11px] text-slate-500">Single Unified Registry</span>
                </div>
                <div className="divide-y divide-slate-800 max-h-56 overflow-y-auto">
                  {instruments.map((inst) => {
                    const isPositive = inst.change >= 0;
                    return (
                      <button
                        key={inst.symbol}
                        type="button"
                        onClick={() => setSelectedInstrument(inst)}
                        className={`w-full flex items-center justify-between px-4 py-2.5 hover:bg-slate-900/50 text-left transition-colors ${
                          selectedInstrument.symbol === inst.symbol ? 'bg-indigo-950/20' : ''
                        }`}
                      >
                        <div>
                          <div className="text-xs font-bold text-white flex items-center gap-2">
                            <span>{inst.symbol}</span>
                            <span className="text-[11px] font-normal text-slate-400">· {inst.segment}</span>
                          </div>
                          <div className="text-[11px] text-slate-400">{inst.name}</div>
                        </div>
                        <div className="text-right font-mono tabular-nums">
                          <div className="text-xs font-bold text-white">
                            {inst.lastPrice > 0 ? <Rupee amount={inst.lastPrice} /> : 'N/A'}
                          </div>
                          <div className={`text-[11px] font-semibold ${isPositive ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {inst.lastPrice > 0 ? `${isPositive ? '+' : ''}${inst.change} (${isPositive ? '+' : ''}${inst.changePercent}%)` : 'No Dhan quote'}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'historical' && (
            <div className="space-y-5">
              <div className="bg-[#0F172A] border border-slate-800 rounded-xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                      <Database className="w-4 h-4 text-emerald-400" />
                      Persistent Incremental Candle Files on Disk (Single File per Symbol+Interval)
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Admin-only view of stored market candles. Inspect and download the local files without requesting broker data.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void refreshStoredFiles()}
                    disabled={isLoadingStoredFiles}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-[11px] font-semibold flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStoredFiles ? 'animate-spin' : ''}`} />
                    Refresh Files
                  </button>
                </div>

                {storedFileError && <p className="text-xs text-rose-300">{storedFileError}</p>}
                {!storedFiles.length && !isLoadingStoredFiles && !storedFileError && (
                  <p className="text-xs text-slate-500">No persistent candle files are stored yet.</p>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 text-xs font-mono tabular-nums">
                  {storedFiles.map((file) => (
                    <div key={file.fileName} className="bg-[#090D16] border border-slate-800 rounded-lg p-3 flex flex-col justify-between">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-white truncate">{file.fileName}</span>
                          <span className="text-emerald-400 font-semibold whitespace-nowrap">{file.totalStoredBars} bars</span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-1">Range: {file.earliestBarTime} → {file.latestBarTime}</div>
                      </div>
                      <div className="flex items-center gap-2 mt-2.5 pt-2 border-t border-slate-800/80">
                        <button
                          type="button"
                          onClick={() => downloadStoredFile(file)}
                          className="flex-1 py-1 px-2 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center justify-center gap-1"
                        >
                          <Download className="w-3 h-3 text-indigo-400" /> Download
                        </button>
                        <button
                          type="button"
                          onClick={() => void inspectStoredFile(file)}
                          className="flex-1 py-1 px-2 rounded bg-cyan-950/60 hover:bg-cyan-900/80 text-cyan-300 border border-cyan-800/40 text-[11px] font-semibold flex items-center justify-center gap-1"
                        >
                          <Eye className="w-3 h-3" /> Inspect
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {previewFile && (
                  <div className="border border-slate-800 rounded-lg overflow-hidden">
                    <div className="flex items-center justify-between gap-3 px-3 py-2 bg-slate-950">
                      <div className="text-xs text-white font-semibold">
                        {previewFile.fileName} <span className="text-slate-500 font-normal">· {isLoadingPreview ? 'Loading local file…' : `${previewCandles.length} bars`}</span>
                      </div>
                      <button type="button" onClick={() => setPreviewFile(null)} className="text-slate-400 hover:text-white text-xs">Close</button>
                    </div>
                    {!isLoadingPreview && previewCandles.length > 0 && (
                      <div className="max-h-64 overflow-auto">
                        <table className="w-full text-[11px] font-mono">
                          <thead className="sticky top-0 bg-[#0A0F1D] text-slate-400">
                            <tr>{['Time', 'Open', 'High', 'Low', 'Close', 'Volume'].map((heading) => <th key={heading} className="px-3 py-2 text-right first:text-left">{heading}</th>)}</tr>
                          </thead>
                          <tbody>
                            {previewCandles.slice(-100).map((candle) => (
                              <tr key={candle.timestamp} className="border-t border-slate-800/70 text-slate-300">
                                <td className="px-3 py-1.5 text-left">{candle.time}</td>
                                <td className="px-3 py-1.5 text-right">{candle.open.toFixed(2)}</td>
                                <td className="px-3 py-1.5 text-right">{candle.high.toFixed(2)}</td>
                                <td className="px-3 py-1.5 text-right">{candle.low.toFixed(2)}</td>
                                <td className="px-3 py-1.5 text-right text-white">{candle.close.toFixed(2)}</td>
                                <td className="px-3 py-1.5 text-right">{candle.volume.toLocaleString()}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <div className="px-3 py-2 text-[10px] text-slate-500 border-t border-slate-800">Showing the latest 100 rows from the local file.</div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="p-4 rounded-xl bg-indigo-500/10 border border-indigo-500/20">
                <div className="flex items-start gap-3">
                  <Database className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      Zero Bulk Pre-Download · Single-File Incremental Append Architecture
                    </h3>
                    <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                      Historical OHLCV data is never downloaded all at once at startup. When you request a backtest or export, the engine checks <code className="text-indigo-300">data/market_cache/&lt;SYMBOL&gt;_&lt;interval&gt;.json</code>, updates the existing file, and appends only newly formed or missing bars.
                    </p>
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Select Instrument & Run Horizon to Export
                  </h4>
                  <div className="inline-flex rounded-lg bg-slate-900 p-0.5 border border-slate-800 text-xs">
                    <button
                      type="button"
                      onClick={() => setSelectedInterval('1d')}
                      className={`px-3 py-1 rounded-md font-semibold ${
                        selectedInterval === '1d' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Daily (5Y Max Window)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedInterval('1h')}
                      className={`px-3 py-1 rounded-md font-semibold ${
                        selectedInterval === '1h' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Hourly (1Y Max Window)
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {instruments.map((inst) => (
                    <button
                      key={inst.symbol}
                      type="button"
                      onClick={() => setSelectedSymbol(inst.symbol)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                        selectedSymbol === inst.symbol
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                      }`}
                    >
                      {inst.symbol}
                    </button>
                  ))}
                </div>

                <div className="pt-3 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-800">
                  <div className="text-xs text-slate-400">
                    Target File: <strong className="text-white font-mono">{selectedSymbol}_{selectedInterval}.json</strong> · Max Window:{' '}
                    <strong className="text-emerald-400">
                      {selectedInterval === '1d' ? '5 Years (1,236 Daily Bars)' : '1 Year (~1,500 Hourly Bars)'}
                    </strong>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadCsv}
                    className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    <span>
                      Export {selectedInterval === '1d' ? '5Y Daily' : '1Y Hourly'} CSV ({selectedSymbol})
                    </span>
                  </button>
                </div>
              </div>

            </div>
          )}

          {activeTab === 'broker' && (
            <div className="space-y-5">
              <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Execution Broker Connections
                  </h4>
                  <span className="text-[11px] text-slate-400">Market data is routed exclusively through Dhan Data APIs.</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  {[
                    { id: 'zerodha', name: 'Zerodha Kite' },
                    { id: 'upstox', name: 'Upstox v2' },
                    { id: 'angelone', name: 'Angel One' },
                    { id: 'dhan', name: 'Dhan HQ' },
                  ].map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        setSelectedBroker(b.id as any);
                        setBrokerTestResult(null);
                      }}
                      className={`p-3 rounded-xl text-center border transition-all ${
                        selectedBroker === b.id
                          ? 'bg-indigo-600/20 border-indigo-500 text-white font-bold'
                          : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      <div className="text-xs font-semibold">{b.name}</div>
                    </button>
                  ))}
                </div>

                {selectedBroker === 'fyers' ? (
                  <div className="space-y-4 pt-2">
                    <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-bold text-white">
                          Fyers API v3 Data &amp; History (OAuth v3 Daily Cycle)
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
                          App ID: {fyersStatus?.appId || 'Not Configured'} · Access Token:{' '}
                          <strong className="text-white">{fyersStatus?.accessToken || 'Not Configured'}</strong> · Reset:{' '}
                          <span className="text-amber-300">{fyersStatus?.tokenExpiresAtIst || '06:30 AM IST Daily'}</span>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {fyersStatus?.authUrl && (
                          <a
                            href={fyersStatus.authUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-slate-950 rounded-lg text-xs font-bold transition-colors whitespace-nowrap"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Open Fyers Login</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={handleTestFyers}
                          disabled={isTestingFyers}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition-colors whitespace-nowrap"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isTestingFyers ? 'animate-spin' : ''}`} />
                          <span>{isTestingFyers ? 'Testing...' : 'Test Fyers Handshake'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={copyFyersEnvToClipboard}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap"
                        >
                          {copiedFyersEnv ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedFyersEnv ? 'Copied' : 'Copy .env Schema'}</span>
                        </button>
                      </div>
                    </div>

                    {fyersStatus?.oauthReady && (
                      <form onSubmit={handleExchangeFyersAuthCode} className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2">
                        <label htmlFor="fyers-hub-auth-input" className="block text-[11px] text-slate-300 font-medium">
                          Daily Access Token Activation — Paste Fyers Redirect URL or <code className="text-indigo-300">auth_code</code>:
                        </label>
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            id="fyers-hub-auth-input"
                            type="text"
                            value={fyersAuthInput}
                            onChange={(e) => setFyersAuthInput(e.target.value)}
                            placeholder="https://trade.fyers.in/api-login/redirect-uri/index.html?s=ok&code=200&auth_code=..."
                            className="flex-1 bg-slate-950 border border-slate-700 focus:border-indigo-500 rounded-lg px-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 outline-none"
                          />
                          <button
                            type="submit"
                            disabled={isExchangingFyersAuth}
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>{isExchangingFyersAuth ? 'Activating...' : 'Activate Daily Token'}</span>
                          </button>
                        </div>
                        {fyersAuthResult && (
                          <div
                            className={`p-2 rounded-lg border text-xs font-medium flex items-center gap-2 ${
                              fyersAuthResult.success
                                ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                                : 'bg-rose-950/40 border-rose-500/30 text-rose-300'
                            }`}
                          >
                            <CheckCircle className="w-4 h-4 shrink-0" />
                            <span>{fyersAuthResult.message}</span>
                          </div>
                        )}
                      </form>
                    )}

                    {fyersTestResult && (
                      <div
                        className={`p-3 rounded-lg border text-xs font-medium flex items-center gap-2 ${
                          fyersTestResult.success
                            ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-400'
                            : 'bg-amber-950/30 border-amber-500/30 text-amber-300'
                        }`}
                      >
                        <CheckCircle className="w-4 h-4 shrink-0" />
                        <span>{fyersTestResult.message} ({fyersTestResult.latencyMs}ms)</span>
                      </div>
                    )}
                  </div>
                ) : selectedBroker === 'kotak' ? (
                  <div className="space-y-4 pt-2">
                    <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-bold text-white">
                          Kotak Securities Neo API (.env Configuration)
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
                          Consumer Key: {kotakNeoStatus?.consumerKey || 'Not Configured'} · Environment:{' '}
                          <strong className="text-white">{kotakNeoStatus?.environment || 'PROD'}</strong>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleTestKotakNeo}
                          disabled={isTestingKotakNeo}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-lg text-xs font-bold transition-colors"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isTestingKotakNeo ? 'animate-spin' : ''}`} />
                          <span>{isTestingKotakNeo ? 'Testing...' : 'Test Handshake'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={copyEnvToClipboard}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors"
                        >
                          {copiedEnv ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedEnv ? 'Copied' : 'Copy .env Schema'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={handleTestBroker}
                      disabled={isTestingBroker}
                      className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-lg transition-colors"
                    >
                      {isTestingBroker ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle className="w-3.5 h-3.5" />
                      )}
                      <span>{selectedBroker === 'dhan' ? 'Test Dhan Data API' : 'Check integration status'}</span>
                    </button>

                    {brokerTestResult && (
                      <div className={`text-xs font-medium flex items-center gap-1.5 ${brokerTestResult.success ? 'text-emerald-400' : 'text-amber-300'}`} role="status">
                        {brokerTestResult.success ? <CheckCircle className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                        <span>{brokerTestResult.message}{brokerTestResult.latencyMs ? ` (${brokerTestResult.latencyMs}ms)` : ''}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-300">
                    <Code2 className="w-4 h-4 text-indigo-400" />
                    <span>
                      {selectedBroker === 'fyers'
                        ? 'Fyers API v3 Historical & Quotes SDK Pipeline (Python fyers_apiv3)'
                        : selectedBroker === 'kotak'
                        ? 'Kotak Securities Neo API SDK Pipeline (Python neo_api_client)'
                        : 'Production WebSocket Tick Pipeline'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={copyToClipboard}
                    className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-white px-2.5 py-1 rounded bg-slate-900 border border-slate-800 transition-colors"
                  >
                    {copiedSnippet ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedSnippet ? 'Copied' : 'Copy Code'}</span>
                  </button>
                </div>
                <pre className="p-4 text-[11px] font-mono text-slate-300 overflow-x-auto bg-slate-950/80 leading-relaxed max-h-52">
                  {selectedBroker === 'fyers'
                    ? fyersPythonSnippet
                    : selectedBroker === 'kotak'
                    ? kotakPythonSnippet
                    : pythonSnippet}
                </pre>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-6 py-4 border-t border-slate-800 bg-slate-950/50">
          <span className="text-xs text-slate-400">
            Incremental Cache Engine Active · Daily Max 5Y · Hourly Max 1Y
          </span>
          <button
            type="button"
            onClick={() => setIsDataManagerOpen(false)}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-bold transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
