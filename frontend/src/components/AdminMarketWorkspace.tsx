import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, CalendarDays, Check, ChevronDown, Database, FileArchive, Search, SlidersHorizontal, Upload } from 'lucide-react';
import { INSTRUMENT_REGISTRY, STRIKE_STEPS } from '../core/calculations';
import { BacktestView } from './BacktestView';

type MarketGroup = 'INDEX' | 'EQUITY';
type DatasetKind = 'option' | 'index' | 'spot';
type Props = { mode: 'download' | 'backtest'; ownerId: string; active: boolean };
const indexSymbols = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'SENSEX'];
const offsets = (below: number, above: number) => ['ATM', ...Array.from({ length: above }, (_, i) => `ATM+${i + 1}`), ...Array.from({ length: below }, (_, i) => `ATM-${i + 1}`)];
const formatEta = (milliseconds: number) => {
  const seconds = Math.max(1, Math.ceil(milliseconds / 1000));
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} sec`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ${Math.floor(seconds % 3600 / 60)} min`;
  return `${Math.floor(seconds / 86400)} days ${Math.floor(seconds % 86400 / 3600)} hr`;
};

type AdminMarketDraft = {
  marketGroup?: MarketGroup; kind?: DatasetKind; symbol?: string; interval?: string; startDate?: string; endDate?: string;
  optionTypes?: Array<'CE' | 'PE'>; expiryType?: 'CURRENT_WEEKLY' | 'CURRENT_MONTHLY'; strikes?: string[];
  historyBelow?: number; historyAbove?: number; chainExpiry?: string; captureSymbol?: string; captureInterval?: 1 | 5;
  snapshotFrom?: string; snapshotTo?: string; collectorBelow?: number; collectorAbove?: number; archiveSymbol?: string;
  dhanCycle?: 'WEEKLY' | 'MONTHLY'; dhanExpiryStep?: 0 | 1; dhanInterval?: '1m' | '5m' | '15m' | '1h';
  dhanOffsetBelow?: number; dhanOffsetAbove?: number; dhanOptionTypes?: Array<'CE' | 'PE'>;
};

function readAdminMarketDraft(mode: Props['mode'], ownerId: string): AdminMarketDraft {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(`algotrade:${ownerId}:admin-market-draft:${mode}`) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

const isDateInput = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const safeOffsets = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && /^(ATM|ATM[+-]\d+)$/.test(item)) : [];

export const AdminMarketWorkspace: React.FC<Props> = ({ mode, ownerId, active }) => {
  const [draft] = useState(() => readAdminMarketDraft(mode, ownerId));
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const [marketGroup, setMarketGroup] = useState<MarketGroup>(draft.marketGroup === 'EQUITY' ? 'EQUITY' : 'INDEX');
  const [kind, setKind] = useState<DatasetKind>(['option', 'index', 'spot'].includes(draft.kind || '') ? draft.kind! : 'option');
  const [symbol, setSymbol] = useState(typeof draft.symbol === 'string' ? draft.symbol : 'NIFTY');
  const [interval, setInterval] = useState(typeof draft.interval === 'string' ? draft.interval : '1m');
  const [startDate, setStartDate] = useState(isDateInput(draft.startDate) ? draft.startDate : '2017-01-01');
  const [endDate, setEndDate] = useState(isDateInput(draft.endDate) ? draft.endDate : today);
  const [optionTypes, setOptionTypes] = useState<Array<'CE' | 'PE'>>(() => draft.optionTypes?.filter(type => type === 'CE' || type === 'PE') || ['CE','PE']);
  const [expiryType, setExpiryType] = useState<'CURRENT_WEEKLY' | 'CURRENT_MONTHLY'>(draft.expiryType === 'CURRENT_MONTHLY' ? 'CURRENT_MONTHLY' : 'CURRENT_WEEKLY');
  const [strikes, setStrikes] = useState<string[]>(() => safeOffsets(draft.strikes).length ? safeOffsets(draft.strikes) : offsets(20, 20));
  const [historyBelow, setHistoryBelow] = useState(Number.isInteger(draft.historyBelow) ? Math.max(0, Math.min(100, draft.historyBelow!)) : 20);
  const [historyAbove, setHistoryAbove] = useState(Number.isInteger(draft.historyAbove) ? Math.max(0, Math.min(100, draft.historyAbove!)) : 20);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [chainExpiry, setChainExpiry] = useState(typeof draft.chainExpiry === 'string' ? draft.chainExpiry : '');
  const [captureSymbol, setCaptureSymbol] = useState(indexSymbols.includes(draft.captureSymbol || '') ? draft.captureSymbol! : 'NIFTY');
  const [chainExpiries, setChainExpiries] = useState<string[]>([]);
  const [captureInterval, setCaptureInterval] = useState<1 | 5>(draft.captureInterval === 5 ? 5 : 1);
  const [collector, setCollector] = useState<any>(null);
  const [snapshotFrom, setSnapshotFrom] = useState(isDateInput(draft.snapshotFrom) ? draft.snapshotFrom : today);
  const [snapshotTo, setSnapshotTo] = useState(isDateInput(draft.snapshotTo) ? draft.snapshotTo : today);
  const [snapshotBusy, setSnapshotBusy] = useState(false);
  const [collectorBelow, setCollectorBelow] = useState(Number.isInteger(draft.collectorBelow) ? Math.max(0, Math.min(100, draft.collectorBelow!)) : 30);
  const [collectorAbove, setCollectorAbove] = useState(Number.isInteger(draft.collectorAbove) ? Math.max(0, Math.min(100, draft.collectorAbove!)) : 30);
  const collectorPrefsLoaded = useRef(Object.keys(draft).length > 0);
  const [exportJobId, setExportJobId] = useState(() => { try { return localStorage.getItem('algotrade:admin-option-export-job') || ''; } catch { return ''; } });
  const [exportJob, setExportJob] = useState<any>(null);
  const [archiveImportId, setArchiveImportId] = useState(() => { try { return localStorage.getItem('algotrade:historical-option-import-job') || ''; } catch { return ''; } });
  const [archiveImport, setArchiveImport] = useState<any>(null);
  const [archiveStatus, setArchiveStatus] = useState<any>(null);
  const [archiveSymbol, setArchiveSymbol] = useState(indexSymbols.includes(draft.archiveSymbol || '') ? draft.archiveSymbol! : 'NIFTY');
  const [archiveUploadProgress, setArchiveUploadProgress] = useState(0);
  const [archiveUploading, setArchiveUploading] = useState(false);
  const [dhanCycle, setDhanCycle] = useState<'WEEKLY'|'MONTHLY'>(draft.dhanCycle === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY');
  const [dhanExpiryStep, setDhanExpiryStep] = useState<0|1>(draft.dhanExpiryStep === 1 ? 1 : 0);
  const [dhanInterval, setDhanInterval] = useState<'1m'|'5m'|'15m'|'1h'>(['1m','5m','15m','1h'].includes(draft.dhanInterval || '') ? draft.dhanInterval! : '1m');
  const [dhanOffsetBelow, setDhanOffsetBelow] = useState(Number.isInteger(draft.dhanOffsetBelow) ? Math.max(0, Math.min(100, draft.dhanOffsetBelow!)) : 20);
  const [dhanOffsetAbove, setDhanOffsetAbove] = useState(Number.isInteger(draft.dhanOffsetAbove) ? Math.max(0, Math.min(100, draft.dhanOffsetAbove!)) : 20);
  const [dhanOptionTypes, setDhanOptionTypes] = useState<Array<'CE'|'PE'>>(() => draft.dhanOptionTypes?.filter(type => type === 'CE' || type === 'PE') || ['CE','PE']);
  const [dhanFeasibility, setDhanFeasibility] = useState<any>(null);
  const [dhanChecking, setDhanChecking] = useState(false);
  const [dhanPartialConfirmed, setDhanPartialConfirmed] = useState(false);
  const archiveFileRef = useRef<HTMLInputElement>(null);
  const maxOffsets = offsets(historyBelow, historyAbove);
  const isDhanIndexHistoricalOptions = marketGroup === 'INDEX' && kind === 'option' && indexSymbols.includes(symbol.trim().toUpperCase());
  const dhanPartialNeeded = Boolean(dhanFeasibility?.partial);
  const availableSymbols = useMemo(() => Object.values(INSTRUMENT_REGISTRY).filter(x => marketGroup === 'INDEX' ? indexSymbols.includes(x.symbol) : x.segment === 'EQUITY'), [marketGroup]);
  const selectedCount = optionTypes.length * strikes.length;

  useEffect(() => {
    try {
      sessionStorage.setItem(`algotrade:${ownerId}:admin-market-draft:${mode}`, JSON.stringify({
        marketGroup, kind, symbol, interval, startDate, endDate, optionTypes, expiryType, strikes,
        historyBelow, historyAbove, chainExpiry, captureSymbol, captureInterval, snapshotFrom, snapshotTo,
        collectorBelow, collectorAbove, archiveSymbol, dhanCycle, dhanExpiryStep, dhanInterval,
        dhanOffsetBelow, dhanOffsetAbove, dhanOptionTypes,
      } satisfies AdminMarketDraft));
    } catch { /* the workspace remains usable if browser storage is unavailable */ }
  }, [mode, ownerId, marketGroup, kind, symbol, interval, startDate, endDate, optionTypes, expiryType, strikes,
    historyBelow, historyAbove, chainExpiry, captureSymbol, captureInterval, snapshotFrom, snapshotTo,
    collectorBelow, collectorAbove, archiveSymbol, dhanCycle, dhanExpiryStep, dhanInterval,
    dhanOffsetBelow, dhanOffsetAbove, dhanOptionTypes]);

  const chooseGroup = (group: MarketGroup) => {
    setMarketGroup(group);
    if (group === 'EQUITY') { setKind('spot'); setSymbol('RELIANCE'); }
    else { setKind('option'); setSymbol('NIFTY'); }
    setOptionTypes(['CE','PE']); setStrikes(offsets(historyBelow, historyAbove));
  };
  const toggleType = (type: 'CE' | 'PE') => setOptionTypes(current => current.includes(type) ? current.filter(x => x !== type) : [...current, type]);
  const toggleDhanType = (type: 'CE'|'PE') => setDhanOptionTypes(current => current.includes(type) ? current.filter(x=>x!==type) : [...current,type]);
  const toggleStrike = (strike: string) => setStrikes(current => current.includes(strike) ? current.filter(x => x !== strike) : [...current, strike]);

  useEffect(() => { setStrikes(current => current.filter(value => maxOffsets.includes(value))); }, [historyBelow, historyAbove]);
  useEffect(() => { setDhanFeasibility(null); setDhanPartialConfirmed(false); }, [symbol,startDate,endDate,dhanOptionTypes,dhanOffsetBelow,dhanOffsetAbove,dhanCycle,dhanInterval]);

  const refreshCollector = async () => {
    const response = await fetch('/api/admin/option-snapshot-collector', { credentials: 'same-origin' });
    if (response.ok) {
      const data = await response.json();
      setCollector(data);
      if (!collectorPrefsLoaded.current) {
        setCollectorBelow(data.offsetBelow ?? 30); setCollectorAbove(data.offsetAbove ?? 30);
        setCaptureSymbol(data.symbol || 'NIFTY');
        setChainExpiry(data.expiry || '');
        void refreshExpiries(data.symbol || 'NIFTY');
        collectorPrefsLoaded.current = true;
      }
    }
  };
  const refreshExpiries = async (selectedSymbol: string) => {
    try {
      const response = await fetch(`/api/market/options-expiries?symbol=${encodeURIComponent(selectedSymbol)}`);
      const data = await response.json();
      if (response.ok && Array.isArray(data.expiries)) {
        setChainExpiries(data.expiries);
        setChainExpiry(current => data.expiries.includes(current) ? current : data.expiries[0] || '');
      }
    } catch { /* the collector panel reports its availability when started */ }
  };
  useEffect(() => { if (active) void refreshCollector(); }, [active]);
  const refreshArchiveStatus = async (selectedSymbol = archiveSymbol) => {
    try {
      const response = await fetch(`/api/admin/market-data/historical-option-archive?symbol=${encodeURIComponent(selectedSymbol)}`, { credentials: 'same-origin' });
      if (response.ok) {
        const data = await response.json();
        if (data.symbol === archiveSymbol) setArchiveStatus(data);
      }
    } catch { /* archive status is retried */ }
  };
  useEffect(() => { if (active) void refreshArchiveStatus(archiveSymbol); }, [active, archiveSymbol]);
  useEffect(() => {
    if (!active || !archiveImportId) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/admin/market-data/historical-option-imports/${encodeURIComponent(archiveImportId)}`, { credentials: 'same-origin' });
        const data = await response.json();
        if (!cancelled && response.ok) {
          setArchiveImport(data);
          if (data.status === 'complete' || data.status === 'failed') void refreshArchiveStatus();
        }
      } catch { /* retry import status */ }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1200);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [active, archiveImportId]);
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => void refreshCollector(), 15_000);
    return () => window.clearInterval(id);
  }, [active]);
  useEffect(() => {
    if (!active || !exportJobId) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/admin/market-data/export-jobs/${encodeURIComponent(exportJobId)}`, { credentials: 'same-origin' });
        const data = await response.json();
        if (!cancelled && response.ok) {
          setExportJob(data);
          if (data.status === 'downloaded') {
            try { localStorage.removeItem('algotrade:admin-option-export-job'); } catch {}
            setExportJobId('');
          }
        }
      } catch { /* status will be retried */ }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1200);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [active, exportJobId]);
  const controlCollector = async (action: 'start' | 'stop') => {
    setSnapshotBusy(true);
    try {
      const response = await fetch('/api/admin/option-snapshot-collector', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, symbol: captureSymbol, expiry: chainExpiry, intervalMinutes: captureInterval, offsetBelow: collectorBelow, offsetAbove: collectorAbove }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not update snapshot collector.');
      setCollector(data); setMessage(action === 'start' ? 'Live option-chain capture started. It runs during NSE market hours while this server stays online.' : 'Snapshot capture stopped.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not update snapshot collector.'); }
    finally { setSnapshotBusy(false); }
  };
  const downloadSnapshots = async () => {
    setSnapshotBusy(true);
    setExportJob(null);
    try {
      const response = await fetch('/api/admin/market-data/export-jobs', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: captureSymbol, startDate: snapshotFrom, endDate: snapshotTo, optionTypes: ['CE','PE'], strikeSelection: offsets(collectorBelow, collectorAbove) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not start snapshot export.');
      setExportJobId(data.id); setExportJob(data);
      try { localStorage.setItem('algotrade:admin-option-export-job', data.id); } catch {}
      setMessage('Snapshot archive started. Progress is saved on the server and survives page reloads.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Snapshot export failed.'); }
    finally { setSnapshotBusy(false); }
  };

  const importHistoricalArchive = (file?: File) => {
    if (!file) return;
    const extension = file.name.toLowerCase().split('.').pop();
    if (!['zip', 'txt'].includes(extension || '')) { setMessage('Choose a .zip archive or a .txt option-history file.'); return; }
    if (file.size > 50 * 1024 * 1024) { setMessage('The source file must be 50 MB or smaller.'); return; }
    setArchiveUploading(true); setArchiveUploadProgress(0); setMessage('Uploading the historical option archive…');
    const request = new XMLHttpRequest();
    request.open('POST', '/api/admin/market-data/historical-option-imports');
    request.withCredentials = true;
    request.setRequestHeader('Content-Type', extension === 'zip' ? 'application/zip' : 'text/plain');
    request.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    request.setRequestHeader('X-Underlying', archiveSymbol);
    request.upload.onprogress = event => { if (event.lengthComputable) setArchiveUploadProgress(Math.round(event.loaded * 100 / event.total)); };
    request.onerror = () => { setArchiveUploading(false); setMessage('Upload failed. Check the connection and retry.'); };
    request.onload = () => {
      setArchiveUploading(false);
      let result: any = {};
      try { result = JSON.parse(request.responseText); } catch { /* response may not be JSON */ }
      if (request.status < 200 || request.status >= 300) { setMessage(result.error || `Could not upload archive (${request.status}).`); return; }
      setArchiveImportId(result.id); setArchiveImport(result);
      try { localStorage.setItem('algotrade:historical-option-import-job', result.id); } catch { /* server keeps import state */ }
      setMessage(`Upload saved on the server. Historical rows are being matched to cached ${archiveSymbol} spot bars; you can reload this page while it runs.`);
    };
    request.send(file);
  };

  const download = async () => {
    if (startDate > endDate) { setMessage('Choose a start date on or before the end date.'); return; }
    if (kind === 'option' && (!optionTypes.length || !strikes.length)) { setMessage('Select at least one option side and strike.'); return; }
    if (selectedCount > 402) { setMessage('Select no more than 402 option side and strike combinations.'); return; }
    if (kind === 'option' && marketGroup === 'INDEX') {
      setBusy(true); setExportJob(null); setMessage('Starting a server-side archive job. It will keep running if you reload this page.');
      try {
        const response = await fetch('/api/admin/market-data/export-jobs', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol: symbol.trim().toUpperCase(), startDate, endDate, optionTypes, strikeSelection: strikes }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `Could not start archive (${response.status}).`);
        setExportJobId(data.id); setExportJob(data);
        try { localStorage.setItem('algotrade:admin-option-export-job', data.id); } catch { /* server retains job by account */ }
        setMessage('Archive job started. Progress is saved on the server and will resume on this page after a reload.');
      } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not start historical archive.'); }
      finally { setBusy(false); }
      return;
    }
    setBusy(true);
    setMessage(kind === 'option' ? `Fetching ${selectedCount} option series. The server will package CSVs by financial year and month; long minute histories can take time.` : 'Fetching history and packaging month-wise CSVs by financial year…');
    try {
      const params = new URLSearchParams({ kind, symbol: symbol.trim().toUpperCase(), interval, startDate, endDate });
      if (kind === 'option') {
        params.set('expiryType', expiryType);
        optionTypes.forEach(value => params.append('optionType', value));
        strikes.forEach(value => params.append('strikeSelection', value));
      }
      const response = await fetch(`/api/admin/market-data/export.zip?${params}`, { credentials: 'same-origin' });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || `Download failed (${response.status}).`);
      }
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement('a'); anchor.href = href;
      anchor.download = `${symbol}_${kind}_${startDate}_${endDate}.zip`;
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(href), 1000);
      setMessage(`Archive ready · ${selectedCount} option combination${selectedCount === 1 ? '' : 's'} · ${(blob.size / 1024 / 1024).toFixed(1)} MB. Source bars are cached on the server.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Historical download failed.'); }
    finally { setBusy(false); }
  };

  const downloadReadyArchive = async () => {
    if (!exportJobId) return;
    try {
      const anchor = document.createElement('a');
      anchor.href = `/api/admin/market-data/export-jobs/${encodeURIComponent(exportJobId)}/download`;
      anchor.download = `${exportJob?.params?.symbol || symbol}_historical_options_${exportJob?.params?.startDate || startDate}_${exportJob?.params?.endDate || endDate}.zip`;
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setExportJob((current: any) => ({ ...current, status: 'downloading', phase: 'Download started' }));
      setMessage('Browser download started. The server keeps the archive until transfer completes.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Archive download failed.'); }
  };

  const dhanRequest = () => ({ symbol: symbol.trim().toUpperCase(), startDate, endDate, interval:dhanInterval,
    cycle: dhanCycle, expiryStep:dhanExpiryStep, mode: 'HYBRID', optionTypes:dhanOptionTypes, offsetBelow: dhanOffsetBelow, offsetAbove: dhanOffsetAbove });
  const checkDhanFeasibility = async () => {
    setDhanChecking(true); setDhanPartialConfirmed(false); setDhanFeasibility(null);
    try {
      const response = await fetch('/api/admin/market-data/dhan-options/feasibility', {
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(dhanRequest()),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Feasibility check failed (${response.status}).`);
      setDhanFeasibility(data);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Dhan feasibility check failed.'); }
    finally { setDhanChecking(false); }
  };
  const startDhanDownload = async () => {
    setBusy(true);
    try {
      const response = await fetch('/api/admin/market-data/dhan-options/jobs', {
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({ ...dhanRequest(), allowPartial:dhanPartialConfirmed, feasibilityFingerprint:dhanFeasibility?.requestFingerprint }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (data.feasibility) setDhanFeasibility(data.feasibility);
        throw new Error(data.error || `Could not start the Dhan download (${response.status}).`);
      }
      setExportJobId(data.id); setExportJob(data);
      try { localStorage.setItem('algotrade:admin-option-export-job', data.id); } catch {}
      setMessage('Dhan option history is downloading on the server and will continue after page reload.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not start Dhan historical download.'); }
    finally { setBusy(false); }
  };
  const controlExportJob = async (action: 'cancel'|'resume') => {
    if (!exportJobId) return;
    try {
      const response = await fetch(`/api/admin/market-data/export-jobs/${encodeURIComponent(exportJobId)}/${action}`, {
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Could not ${action} the archive job.`);
      setExportJob((current: any) => ({ ...current, status:data.status,phase:action === 'cancel' ? 'Cancelled' : 'Queued to resume' }));
      setMessage(action === 'cancel' ? 'The download was cancelled. Completed contract requests are saved and can be resumed.' : 'The download is resuming from completed contract requests.');
    } catch (error) { setMessage(error instanceof Error ? error.message : `Could not ${action} archive job.`); }
  };

  const dhanSeriesRows = dhanFeasibility
    ? (['CE','PE'] as const).flatMap(side => (dhanFeasibility.seriesCoverage?.bySide?.[side]?.series || []).map((row:any) => ({side,...row,
      actual:dhanFeasibility.candleCoverage?.bySeries?.find((item:any)=>item.optionType===side&&item.offset===row.offset)}))) : [];
  const formatDhanOffset = (offset:number) => offset===0?'ATM':`ATM${offset>0?'+':''}${offset}`;

  if (mode === 'backtest') return <BacktestView isAdmin />;

  return <main className="mx-auto max-w-7xl space-y-5">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div><p className="text-xs font-bold uppercase tracking-[.18em] text-emerald-300">Research data desk</p><h1 className="mt-1 text-2xl font-bold text-white">Historical data downloads</h1><p className="mt-1 max-w-3xl text-sm text-slate-400">Build analysis-ready, month-partitioned archives. Imported contract files include OHLCV and matched spot; live snapshots include chain metrics. Server caches remain available for backtests.</p></div>
      <div className="flex rounded-xl border border-slate-700 bg-slate-900 p-1" role="group" aria-label="Market segment">
        {(['INDEX', 'EQUITY'] as MarketGroup[]).map(group => <button key={group} type="button" onClick={() => chooseGroup(group)} aria-pressed={marketGroup === group} className={`rounded-lg px-5 py-2 text-sm font-bold transition ${marketGroup === group ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'}`}>{group === 'INDEX' ? 'Index' : 'Equity'}</button>)}
      </div>
    </header>

    <section className="rounded-2xl border border-indigo-800/60 bg-indigo-950/20 p-5 lg:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-[.16em] text-indigo-300">Live collector · future snapshots only</p><h2 className="mt-1 text-lg font-bold text-white">Collect option-chain snapshots from now</h2><p className="mt-1 max-w-3xl text-sm leading-5 text-slate-300">Choose the live ATM strike range and collection frequency. Dhan snapshots are saved during NSE market hours while the server is online; this does not backfill historical contract candles.</p></div><span className={`rounded-full border px-3 py-1 text-xs font-semibold ${collector?.running ? 'border-emerald-700 bg-emerald-950/40 text-emerald-300' : 'border-slate-700 bg-slate-900 text-slate-400'}`}>{collector?.running ? 'Collector running' : 'Collector stopped'}</span></div>
      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-7">
        <label className="text-xs font-semibold text-slate-400">Index<select value={captureSymbol} onChange={e => { setCaptureSymbol(e.target.value); setChainExpiry(''); void refreshExpiries(e.target.value); }} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white">{indexSymbols.map(v => <option key={v}>{v}</option>)}</select></label>
        <label className="text-xs font-semibold text-slate-400">Expiry<select value={chainExpiry} onChange={e => setChainExpiry(e.target.value)} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white">{chainExpiries.map(v => <option key={v}>{v}</option>)}</select></label>
        <label className="text-xs font-semibold text-slate-400">Strikes below ATM<input type="number" min={0} max={100} value={collectorBelow} onChange={e => setCollectorBelow(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label>
        <label className="text-xs font-semibold text-slate-400">Strikes above ATM<input type="number" min={0} max={100} value={collectorAbove} onChange={e => setCollectorAbove(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label>
        <label className="text-xs font-semibold text-slate-400">Capture frequency<select value={captureInterval} onChange={e => setCaptureInterval(Number(e.target.value) as 1 | 5)} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"><option value={1}>Every minute</option><option value={5}>Every 5 minutes</option></select></label>
        <div className="flex items-end gap-2"><button disabled={snapshotBusy || collector?.running || !chainExpiry || collectorBelow + collectorAbove === 0} onClick={() => void controlCollector('start')} className="h-10 flex-1 rounded-lg bg-emerald-500 px-3 text-sm font-bold text-slate-950 disabled:opacity-50">Start capture</button><button disabled={snapshotBusy || !collector?.running} onClick={() => void controlCollector('stop')} className="h-10 rounded-lg border border-slate-700 px-3 text-sm font-semibold text-slate-200 disabled:opacity-50">Stop</button></div>
        <div className="text-xs leading-5 text-slate-400">Stored captures: <strong className="text-white">{collector?.stored?.captures ?? 0}</strong><br/>Rows: {collector?.stored?.rows ?? 0}<br/>Last: {collector?.lastCapture ? new Date(collector.lastCapture).toLocaleString() : '—'}</div>
      </div>
      {collector?.lastError && <p role="alert" className="mt-3 text-xs text-rose-300">Latest capture error: {collector.lastError}</p>}
      <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-indigo-900/60 pt-4"><label className="text-xs font-semibold text-slate-400">From<input type="date" value={snapshotFrom} onChange={e => setSnapshotFrom(e.target.value)} className="mt-1 block h-10 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label><label className="text-xs font-semibold text-slate-400">To<input type="date" value={snapshotTo} onChange={e => setSnapshotTo(e.target.value)} className="mt-1 block h-10 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label><button disabled={snapshotBusy || snapshotFrom > snapshotTo} onClick={() => void downloadSnapshots()} className="inline-flex h-10 items-center gap-2 rounded-lg bg-indigo-500 px-4 text-sm font-bold text-white disabled:opacity-50"><ArrowDownToLine className="h-4 w-4"/>Prepare snapshot archive</button><p className="text-xs text-slate-400">Pre-capture dates have no chain data. This archive uses the configured strike range and both CE and PE.</p></div>
    </section>

    <section className="rounded-2xl border border-emerald-900/60 bg-emerald-950/15 p-5 lg:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-3xl"><p className="text-xs font-bold uppercase tracking-[.16em] text-emerald-300">Historical option source</p><h2 className="mt-1 text-lg font-bold text-white">Import contract OHLCV history</h2><p className="mt-1 text-sm leading-5 text-slate-300">Upload the nested monthly ZIP or a contract TXT file. Select its index so the importer can match each option minute to cached spot data and calculate its ATM offset. Option bars without matching spot minutes are retained, but cannot be included in ATM-offset downloads until matching spot history is available.</p></div>
        <input ref={archiveFileRef} type="file" accept=".zip,.txt,application/zip,text/plain" className="hidden" onChange={event => { const file = event.target.files?.[0]; if (file) importHistoricalArchive(file); event.target.value = ''; }}/>
        <div className="flex flex-wrap items-end gap-2"><label className="text-xs font-semibold text-slate-400">Archive underlying<select value={archiveSymbol} onChange={event => setArchiveSymbol(event.target.value)} className="mt-1 block h-10 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white">{indexSymbols.map(value => <option key={value}>{value}</option>)}</select></label><button type="button" disabled={archiveUploading || ['queued','running'].includes(archiveImport?.status)} onClick={() => archiveFileRef.current?.click()} className="inline-flex h-10 items-center gap-2 rounded-lg bg-emerald-500 px-4 text-sm font-bold text-slate-950 disabled:opacity-50"><Upload className="h-4 w-4"/>{archiveUploading ? 'Uploading…' : 'Import ZIP or TXT'}</button></div>
      </div>
      <div className="mt-4 grid gap-4 border-t border-emerald-900/50 pt-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex items-start gap-2 text-sm text-slate-300"><Database className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300"/><div>Imported {archiveSymbol} bars: <strong className="text-white">{Number(archiveStatus?.rows || 0).toLocaleString()}</strong> · ATM mapped: <strong className="text-white">{Number(archiveStatus?.mappedRows || 0).toLocaleString()}</strong>{archiveStatus?.firstDate && <span> · raw dates {archiveStatus.firstDate} to {archiveStatus.lastDate}</span>}<p className="mt-1 text-xs text-slate-400">{archiveStatus?.mappedFirstDate ? `ATM coverage ${archiveStatus.mappedFirstDate} to ${archiveStatus.mappedLastDate} · observed offsets ATM${archiveStatus.minMappedOffset > 0 ? '+' : ''}${archiveStatus.minMappedOffset} to ATM${archiveStatus.maxMappedOffset > 0 ? '+' : ''}${archiveStatus.maxMappedOffset}. ` : ''}ATM is calculated from the nearest {STRIKE_STEPS[archiveSymbol] || 'configured'}-point strike to the matching one-minute {archiveSymbol} spot close.</p></div></div>
        {(archiveUploading || archiveImport) && <div className="space-y-2" aria-live="polite">
          <div className="flex justify-between gap-3 text-xs"><span className="font-semibold text-slate-200">{archiveUploading ? 'Uploading source file' : `${archiveImport.fileName || 'Historical source'} · ${archiveImport.phase || archiveImport.status}`}</span><span className="text-slate-400">{archiveUploading ? `${archiveUploadProgress}%` : archiveImport.total ? `${Math.round(archiveImport.progress * 100 / archiveImport.total)}%` : archiveImport.status}</span></div>
          <div role="progressbar" aria-label="Historical option import progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={archiveUploading ? archiveUploadProgress : archiveImport.total ? Math.round(archiveImport.progress * 100 / archiveImport.total) : 0} className="h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${archiveUploading ? Math.max(2, archiveUploadProgress) : archiveImport.total ? Math.max(2, archiveImport.progress * 100 / archiveImport.total) : archiveImport.status === 'complete' ? 100 : 6}%` }}/></div>
          {archiveImport?.rowsImported != null && <p className="text-[11px] text-slate-400">{Number(archiveImport.rowsImported).toLocaleString()} rows imported · {Number(archiveImport.rowsMapped || 0).toLocaleString()} ATM mapped · {Number(archiveImport.rowsSkipped || 0).toLocaleString()} malformed skipped</p>}
          {archiveImport?.error && <p role="alert" className="text-xs text-rose-300">{archiveImport.error}</p>}
        </div>}
      </div>
      <p className="mt-3 text-[11px] leading-4 text-slate-500">Import runs on the server and continues after reload. Source file limit: 50 MB. The uploaded archive is retained on the server for restart recovery.</p>
    </section>

    <section className="overflow-hidden rounded-2xl border border-slate-800 bg-[#0F172A] shadow-xl">
      <div className={`grid gap-6 p-5 ${isDhanIndexHistoricalOptions ? 'lg:grid-cols-1' : 'lg:grid-cols-[minmax(0,1fr)_300px]'} lg:p-7`}>
        <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <label className="text-xs font-semibold text-slate-400">Dataset<select value={kind} onChange={e => setKind(e.target.value as DatasetKind)} className="mt-1.5 block h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white">{marketGroup === 'INDEX' ? <><option value="option">Index options</option><option value="index">Index spot OHLCV</option></> : <><option value="spot">Equity spot OHLCV</option><option value="option">Equity options</option></>}</select></label>
            <label className="text-xs font-semibold text-slate-400">Search instrument<div className="relative mt-1.5"><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-500"/><input list="admin-instrument-list" value={symbol} onChange={e => setSymbol(e.target.value.toUpperCase())} placeholder="Search symbol or company" className="h-11 w-full rounded-lg border border-slate-700 bg-slate-950 pl-9 pr-3 text-sm text-white placeholder:text-slate-600"/><datalist id="admin-instrument-list">{availableSymbols.map(item => <option key={item.symbol} value={item.symbol}>{item.name}</option>)}</datalist></div></label>
            {!isDhanIndexHistoricalOptions && <label className="text-xs font-semibold text-slate-400">Candle interval<select value={interval} onChange={e => setInterval(e.target.value)} className="mt-1.5 block h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white">{(kind === 'option' ? ['1m','5m','15m','30m','1h'] : ['1m','5m','15m','30m','1h','4h','1d','1w']).map(v => <option key={v}>{v}</option>)}</select></label>}
            {!isDhanIndexHistoricalOptions && <label className="text-xs font-semibold text-slate-400">From<input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="mt-1.5 block h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white" /></label>}
            {!isDhanIndexHistoricalOptions && <label className="text-xs font-semibold text-slate-400">To<input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="mt-1.5 block h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white" /></label>}
            {kind === 'option' && marketGroup === 'EQUITY' && <label className="text-xs font-semibold text-slate-400">Expiry cycle<select value={expiryType} onChange={e => setExpiryType(e.target.value as typeof expiryType)} className="mt-1.5 block h-11 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"><option value="CURRENT_WEEKLY">Rolling weekly</option><option value="CURRENT_MONTHLY">Rolling monthly</option></select></label>}
          </div>

          {kind === 'option' && !isDhanIndexHistoricalOptions && <div className="grid gap-5 border-t border-slate-800 pt-5 md:grid-cols-2">
            <fieldset><legend className="mb-2 text-xs font-semibold text-slate-300">Option side <span className="font-normal text-slate-500">Select CE, PE or both</span></legend><div className="flex gap-2">{(['CE','PE'] as const).map(type => <label key={type} className={`flex min-h-11 flex-1 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm font-semibold ${optionTypes.includes(type) ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200' : 'border-slate-700 bg-slate-950 text-slate-400'}`}><input type="checkbox" checked={optionTypes.includes(type)} onChange={() => toggleType(type)} className="accent-emerald-400"/>{type === 'CE' ? 'Call (CE)' : 'Put (PE)'}</label>)}</div></fieldset>
            <fieldset className="space-y-3"><div className="flex items-center justify-between gap-2"><legend className="text-xs font-semibold text-slate-300">Historical strike offsets</legend><label className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-indigo-200"><input type="checkbox" checked={strikes.length === maxOffsets.length} onChange={e => setStrikes(e.target.checked ? maxOffsets : [])} className="accent-indigo-400"/>Select all</label></div><div className="grid grid-cols-2 gap-3"><label className="text-xs text-slate-400">Offsets below ATM<input type="number" min={0} max={20} value={historyBelow} onChange={e => setHistoryBelow(Math.max(0, Math.min(20, Number(e.target.value) || 0)))} className="mt-1 block h-9 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 text-white"/></label><label className="text-xs text-slate-400">Offsets above ATM<input type="number" min={0} max={20} value={historyAbove} onChange={e => setHistoryAbove(Math.max(0, Math.min(20, Number(e.target.value) || 0)))} className="mt-1 block h-9 w-full rounded-lg border border-slate-700 bg-slate-950 px-2 text-white"/></label></div><div className="grid max-h-64 grid-cols-3 gap-2 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-2 sm:grid-cols-4">{maxOffsets.map(strike => <label key={strike} className={`flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs ${strikes.includes(strike) ? 'bg-indigo-500/15 text-indigo-200' : 'text-slate-400 hover:bg-slate-900'}`}><input type="checkbox" checked={strikes.includes(strike)} onChange={() => toggleStrike(strike)} className="accent-indigo-400"/>{strike}</label>)}</div><p className="text-[11px] text-slate-500">Select ATM-relative offsets available from imported OHLCV files or live snapshots. Upper and lower ranges are configurable independently, up to ATM ±20.</p></fieldset>
          </div>}
        </div>

        {!isDhanIndexHistoricalOptions && <aside className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
          <div className="flex items-center gap-2 text-sm font-bold text-white"><FileArchive className="h-4 w-4 text-emerald-300"/>Archive layout</div>
          <div className="rounded-lg border border-slate-800 bg-[#0B1220] p-3 font-mono text-[11px] leading-5 text-slate-400">{symbol || 'SYMBOL'}.zip<br/>└─ FY2017-18/<br/>&nbsp;&nbsp;└─ 2017-04-April/<br/>&nbsp;&nbsp;&nbsp;&nbsp;└─ CE_ATM.csv</div>
          <p className="text-xs leading-5 text-slate-400">Financial years run April through March. Captured option snapshots are grouped by month, option side, and selected ATM offset.</p>
          {kind === 'option' && marketGroup === 'INDEX' && <p className="rounded-lg border border-amber-900/70 bg-amber-950/20 p-3 text-[11px] leading-4 text-amber-200">Index option archives combine imported historical OHLCV files and live snapshots. Dhan does not backfill old option-chain snapshots; legacy contract rows need matching NIFTY spot candles to calculate ATM offsets.</p>}
          <div className="border-t border-slate-800 pt-3 text-xs text-slate-400"><SlidersHorizontal className="mr-1 inline h-3.5 w-3.5"/>Selected series <strong className="text-white">{kind === 'option' ? selectedCount : 1}</strong></div>
          <button type="button" onClick={() => void download()} disabled={busy || !symbol.trim()} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-wait disabled:opacity-60">{busy ? <><span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-950/30 border-t-slate-950"/>Starting archive…</> : <><ArrowDownToLine className="h-4 w-4"/>{kind === 'option' && marketGroup === 'INDEX' ? 'Prepare historical archive' : 'Download ZIP'}</>}</button>
          {exportJob && <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0B1220] p-3" aria-live="polite">
            <div className="flex items-center justify-between gap-3 text-xs"><span className="font-semibold text-slate-200">{exportJob.phase || exportJob.status}</span><span className="tabular-nums text-slate-400">{exportJob.total ? `${Math.round(exportJob.progress * 100 / exportJob.total)}%` : exportJob.status === 'queued' ? 'Queued' : 'Preparing'}</span></div>
            <div role="progressbar" aria-label="Historical archive progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={exportJob.total ? Math.round(exportJob.progress * 100 / exportJob.total) : 0} className="h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-emerald-400 transition-all duration-500" style={{ width: `${exportJob.total ? Math.max(2, Math.min(100, exportJob.progress * 100 / exportJob.total)) : exportJob.status === 'queued' ? 3 : 8}%` }}/></div>
            {exportJob.status === 'running' && <p className="text-[11px] text-slate-400">{exportJob.progress.toLocaleString()} / {exportJob.total.toLocaleString()} records · {exportJob.estimatedRemainingMs == null ? 'Estimating time…' : `about ${formatEta(exportJob.estimatedRemainingMs)} remaining`}</p>}
            {exportJob.status === 'queued' && <p className="text-[11px] text-slate-400">The server is preparing this job. It continues if you reload or leave this page.</p>}
            {exportJob.status === 'downloading' && <p className="text-[11px] text-slate-400">The browser is receiving the file. The server will keep it available if transfer needs to be retried.</p>}
            {exportJob.status === 'complete' && <button type="button" onClick={() => void downloadReadyArchive()} disabled={busy} className="min-h-9 w-full rounded-lg bg-indigo-500 px-3 text-xs font-bold text-white disabled:opacity-50">Download completed archive</button>}
            {exportJob.status === 'failed' && <p role="alert" className="text-[11px] text-rose-300">{exportJob.error}</p>}
          </div>}
          <p role="status" aria-live="polite" className="min-h-8 text-xs leading-5 text-slate-400">{message}</p>
        </aside>}
      </div>
    </section>
    {isDhanIndexHistoricalOptions && <section className="rounded-2xl border border-cyan-900/60 bg-cyan-950/10 p-5 lg:p-6">
      <div className="max-w-4xl"><p className="text-xs font-bold uppercase tracking-[.16em] text-cyan-300">Historical {symbol} options</p><h2 className="mt-1 text-lg font-bold text-white">Check and download ATM ±20 option history</h2><p className="mt-1 text-sm leading-5 text-slate-300">Expiry selection rolls by trading session: 0 uses that session’s nearest weekly/monthly expiry, and +1 uses the next expiry. Dhan rolling history supplies expired ATM ±10. Expired outer strikes (ATM ±11 to ±20) use FYERS when configured; active outer contracts use exact Dhan Security IDs. Feasibility and downloaded coverage count actual candles by provider.</p></div>
      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <label className="text-xs font-semibold text-slate-400">From<input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label>
        <label className="text-xs font-semibold text-slate-400">To<input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label>
        <fieldset><legend className="mb-1 text-xs font-semibold text-slate-400">Option side</legend><div className="flex h-10 gap-2">{(['CE','PE'] as const).map(type => <label key={type} className={`flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-semibold ${dhanOptionTypes.includes(type) ? 'border-cyan-500/50 bg-cyan-500/10 text-cyan-100' : 'border-slate-700 bg-slate-950 text-slate-400'}`}><input type="checkbox" checked={dhanOptionTypes.includes(type)} onChange={() => toggleDhanType(type)} className="accent-cyan-400"/>{type}</label>)}</div></fieldset>
        <label className="text-xs font-semibold text-slate-400">Strikes below ATM<input type="number" min={0} max={20} value={dhanOffsetBelow} onChange={e => setDhanOffsetBelow(Math.max(0, Math.min(20, Number(e.target.value) || 0)))} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label>
        <label className="text-xs font-semibold text-slate-400">Strikes above ATM<input type="number" min={0} max={20} value={dhanOffsetAbove} onChange={e => setDhanOffsetAbove(Math.max(0, Math.min(20, Number(e.target.value) || 0)))} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label>
        <label className="text-xs font-semibold text-slate-400">Expiry cycle<select value={dhanCycle} onChange={e => setDhanCycle(e.target.value as typeof dhanCycle)} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"><option value="WEEKLY">Weekly</option><option value="MONTHLY">Monthly</option></select></label>
        <label className="text-xs font-semibold text-slate-400">Expiry offset<select value={dhanExpiryStep} onChange={e => { setDhanExpiryStep(Number(e.target.value) as 0|1); setDhanFeasibility(null); setDhanPartialConfirmed(false); }} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"><option value={0}>0 · Nearest expiry</option><option value={1}>+1 · Next expiry</option></select></label>
        <label className="text-xs font-semibold text-slate-400">Candle interval<select value={dhanInterval} onChange={e => setDhanInterval(e.target.value as typeof dhanInterval)} className="mt-1 block h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"><option value="1m">1 minute</option><option value="5m">5 minutes</option><option value="15m">15 minutes</option><option value="1h">1 hour</option></select></label>
        <div className="flex items-end"><button type="button" onClick={() => void checkDhanFeasibility()} disabled={dhanChecking || busy || startDate > endDate || !dhanOptionTypes.length} className="h-10 w-full rounded-lg border border-cyan-700 bg-cyan-900/40 px-4 text-sm font-bold text-cyan-100 disabled:opacity-50">{dhanChecking ? 'Checking providers and spot history…' : 'Check data feasibility'}</button></div>
      </div>
      {dhanFeasibility && <div className="mt-4 space-y-4 rounded-xl border border-slate-800 bg-slate-950/70 p-4" aria-live="polite">
        <div className="grid gap-3 text-xs text-slate-300 sm:grid-cols-2 xl:grid-cols-4">
          <div>Spot data<strong className="mt-1 block text-sm text-white">{dhanFeasibility.spot?.bars?.toLocaleString() || 0} bars · {dhanFeasibility.spot?.sessions || 0} sessions</strong><span className="mt-1 block text-[11px] text-slate-500">{dhanFeasibility.spotFetched ? `Fetched and cached (${dhanFeasibility.spotFetchRequests} request${dhanFeasibility.spotFetchRequests === 1 ? '' : 's'}).` : 'Read from server cache.'}</span></div>
          <div>Selected date mapping<strong className="mt-1 block text-sm text-white">{dhanFeasibility.diagnostic?.matchedContracts || 0}/{dhanFeasibility.diagnostic?.expectedContracts || 0} exact contracts</strong><span className="mt-1 block text-[11px] text-slate-500">{dhanFeasibility.diagnostic?.selectedDate || 'No spot date'} · ATM {dhanFeasibility.diagnostic?.atm ?? 'unavailable'} · expiry {dhanFeasibility.diagnostic?.expiry || 'unresolved'}</span></div>
          <div>Instrument master<strong className="mt-1 block text-sm text-white">{dhanFeasibility.instrumentMaster?.contractCount?.toLocaleString() || 0} current-cycle rows · {dhanFeasibility.instrumentMaster?.archivedExpiredContractIds || 0} expired IDs</strong><span className="mt-1 block text-[11px] text-slate-500">Expiry dates {dhanFeasibility.instrumentMaster?.firstExpiry || '—'} to {dhanFeasibility.instrumentMaster?.lastExpiry || '—'}</span></div>
          <div>Estimated requests<strong className="mt-1 block text-sm text-white">{dhanFeasibility.expectedRequests?.toLocaleString() || 0} total · {dhanFeasibility.requestPlan?.cachedRequests || 0} Dhan cached chunks</strong><span className="mt-1 block text-[11px] text-slate-500">Dhan rolling {dhanFeasibility.requestPlan?.rollingRequests||0} · active IDs {dhanFeasibility.requestPlan?.individualRequests||0} · FYERS cold-cache estimate {dhanFeasibility.requestPlan?.fyersEstimatedRequests||0} ({dhanFeasibility.requestPlan?.fyersHistoryRequests||0} candle calls, local ceiling {dhanFeasibility.requestPlan?.fyersDailyLimit || 'unlimited'}/day; {dhanFeasibility.requestPlan?.fyersDailyRemaining ?? '—'} left today). ETA {formatEta(dhanFeasibility.requestPlan?.estimatedMs || 0)} includes the configured FYERS quota wait.</span></div>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-3">
          <h3 className="text-sm font-bold text-white">Series and stored candle coverage</h3>
          <p className="mt-1 text-[11px] leading-4 text-slate-400">Coverage is reported for configured offsets on both CE and PE sides. The default ATM ±20 range is 41 CE + 41 PE = 82 series. Exact master mapping and actual stored candles are reported separately.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {(['CE','PE'] as const).map(side => { const mapping=dhanFeasibility.seriesCoverage?.bySide?.[side], bars=dhanFeasibility.candleCoverage?.bySide?.[side]; return <div key={side} className="rounded-md border border-slate-800 bg-slate-950 p-2 text-xs text-slate-300"><strong className="text-white">{side}: {mapping?.requested || 0} offsets</strong><div className="mt-1">Eligible dates full {mapping?.fullyCovered || 0} · partial {mapping?.partiallyCovered || 0} · unavailable {mapping?.unavailable || 0}</div><div>Exact master mapping full {mapping?.masterFullyMapped || 0} · partial {mapping?.masterPartiallyMapped || 0} · missing {mapping?.masterUnavailable || 0}</div><div>Stored {bars?.actualBars?.toLocaleString() || 0}/{bars?.expectedSpotAlignedBars?.toLocaleString() || 0} spot-aligned bars ({bars?.percent || 0}%) · missing {bars?.missingBars?.toLocaleString() || 0}</div></div>; })}
            <div className="rounded-md border border-slate-800 bg-slate-950 p-2 text-xs text-slate-300"><strong className="text-white">Total: {dhanFeasibility.seriesCoverage?.total?.requested || 0} series</strong><div className="mt-1">Eligible dates full {dhanFeasibility.seriesCoverage?.total?.fullyCovered || 0} · partial {dhanFeasibility.seriesCoverage?.total?.partiallyCovered || 0} · unavailable {dhanFeasibility.seriesCoverage?.total?.unavailable || 0}</div><div>Master maps full {dhanFeasibility.seriesCoverage?.total?.masterFullyMapped || 0} · partial {dhanFeasibility.seriesCoverage?.total?.masterPartiallyMapped || 0} · missing {dhanFeasibility.seriesCoverage?.total?.masterUnavailable || 0}</div><div>Stored {dhanFeasibility.candleCoverage?.actualBars?.toLocaleString() || 0}/{dhanFeasibility.candleCoverage?.expectedSpotAlignedBars?.toLocaleString() || 0} · missing {dhanFeasibility.candleCoverage?.missingBars?.toLocaleString() || 0}</div></div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
            {(['inner','outer'] as const).flatMap(band=>(['CE','PE'] as const).map(side=>{const row=dhanFeasibility.coverageBands?.[band]?.bySide?.[side];return <div key={`${band}-${side}`} className="rounded-md border border-slate-800 bg-slate-950 p-2 text-xs text-slate-300"><strong className="text-white">{band==='inner'?'Inner ±10':'Outer ±11–20'} {side}</strong><div className="mt-1">Actual candles {row?.actualBars?.toLocaleString()||0}/{row?.expectedSpotAlignedBars?.toLocaleString()||0} ({row?.percent||0}%)</div><div>Missing {row?.missingBars?.toLocaleString()||0} · eligible full {row?.sourceFull||0}, partial {row?.sourcePartial||0}, unavailable {row?.sourceUnavailable||0}</div></div>;}))}
            <div className="rounded-md border border-slate-800 bg-slate-950 p-2 text-xs text-slate-300"><strong className="text-white">Total · {2*(dhanOffsetBelow+dhanOffsetAbove+1)} side/offset series</strong><div className="mt-1">Actual {((dhanFeasibility.coverageBands?.inner?.actualBars||0)+(dhanFeasibility.coverageBands?.outer?.actualBars||0)).toLocaleString()}/{((dhanFeasibility.coverageBands?.inner?.expectedSpotAlignedBars||0)+(dhanFeasibility.coverageBands?.outer?.expectedSpotAlignedBars||0)).toLocaleString()} ({dhanFeasibility.candleCoverage?.percent||0}%)</div><div>Missing {((dhanFeasibility.coverageBands?.inner?.missingBars||0)+(dhanFeasibility.coverageBands?.outer?.missingBars||0)).toLocaleString()}</div></div>
          </div>
          <p className="mt-2 text-[10px] leading-4 text-slate-500">Missing spot-aligned bars are an estimate because option minutes with no trades may naturally be absent. {dhanFeasibility.candleCoverage?.basis}</p>
          <details className="mt-3"><summary className="cursor-pointer text-xs font-semibold text-cyan-200">View all {dhanSeriesRows.length} side/offset series</summary><div className="mt-2 max-h-72 overflow-auto rounded-md border border-slate-800"><table className="w-full min-w-[850px] text-left text-[11px]"><thead className="sticky top-0 bg-slate-900 text-slate-400"><tr><th className="p-2">Side</th><th className="p-2">Offset</th><th className="p-2">Source eligibility</th><th className="p-2">Master mapping</th><th className="p-2">Exact / expected</th><th className="p-2">Stored bars</th><th className="p-2">Missing bars</th><th className="p-2">Coverage</th></tr></thead><tbody>{dhanSeriesRows.map((row:any)=><tr key={`${row.side}|${row.offset}`} className="border-t border-slate-800 text-slate-300"><td className="p-2">{row.side}</td><td className="p-2">{formatDhanOffset(row.offset)}</td><td className="p-2">{row.status}{row.selected?' · selected':''}</td><td className="p-2">{row.mappingStatus}</td><td className="p-2">{row.mappedMappings}/{row.expectedMappings}</td><td className="p-2">{row.actual?.actualBars||0}</td><td className="p-2">{row.actual?.missingBars||0}</td><td className="p-2">{row.actual?.percent||0}%</td></tr>)}</tbody></table></div></details>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-slate-800 pt-3 text-[11px] text-slate-400">
          <span>Active individual: HTTP {dhanFeasibility.probes?.activeContract?.status ?? 'not tested'} · {dhanFeasibility.probes?.activeContract?.candleCount || 0} candles</span>
          <span>Expired individual: {dhanFeasibility.probes?.expiredContract?.status == null ? 'not tested' : `HTTP ${dhanFeasibility.probes.expiredContract.status}`} · {dhanFeasibility.probes?.expiredContract?.candleCount || 0} candles</span>
          <span>Rolling API: HTTP {dhanFeasibility.probes?.rollingApi?.status ?? 'not tested'} · {dhanFeasibility.probes?.rollingApi?.candleCount || 0} candles · ATM ±{dhanFeasibility.api?.rollingOffsetLimit || 10}</span>
          <span>FYERS expired outer: {dhanFeasibility.providers?.fyers?.configured ? 'configured; candle coverage not yet verified' : 'not configured'} · estimate {dhanFeasibility.requestPlan?.fyersEstimatedRequests||0} requests</span>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {(['activeContract','expiredContract','rollingApi'] as const).map(key=>{const probe=dhanFeasibility.probes?.[key];return <div key={key} className="rounded-md border border-slate-800 bg-slate-900/50 p-3 text-[11px] text-slate-400"><strong className="text-slate-200">{key==='activeContract'?'Active contract':key==='expiredContract'?'Expired individual contract':'Rolling expired-options endpoint'}</strong>{probe?.contract?.tradingSymbol&&<div className="mt-1">{probe.contract.tradingSymbol} · ID {probe.contract.securityId}</div>}<div className="mt-1">HTTP {probe?.status??'not tested'} · {probe?.candleCount||0} candles · {probe?.firstTimestamp||'—'} to {probe?.lastTimestamp||'—'}</div>{probe?.message&&<div className="mt-1 text-amber-200">{probe.message}</div>}{probe?.sample&&<div className="mt-1">Sample OHLCV: {probe.sample.open}/{probe.sample.high}/{probe.sample.low}/{probe.sample.close}/{probe.sample.volume}</div>}</div>;})}
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs text-slate-300"><strong className="text-white">Historical limits</strong><p className="mt-1">Dhan rolling history starts at {dhanFeasibility.api?.apiRangeStart} and supports ATM ±10. Individual intraday candles require an active contract; the available Dhan master was captured {dhanFeasibility.master?.historicalAvailability?.firstCapturedAt || 'at an unknown date'} and contains expiries from {dhanFeasibility.master?.historicalAvailability?.firstExpiry || 'unknown'}. FYERS expired-history requests start at {dhanFeasibility.api?.fyersExpiredHistoryStart || '2018-10-10'}; configuration does not guarantee candles, and account-plan limits apply.</p><p className="mt-1">Dhan docs allow 30-day rolling requests, but a live two-date request returned candles while a three-date request returned DH-905. Estimates use adjacent two-date groups and retry single dates if Dhan rejects a pair.</p></div>
        {!!dhanFeasibility.warnings?.length && <div className="rounded-lg border border-amber-800/70 bg-amber-950/20 p-3 text-xs leading-5 text-amber-200"><strong>Coverage limits</strong><ul className="ml-4 list-disc">{dhanFeasibility.warnings.map((warning: string, index: number) => <li key={index}>{warning}</li>)}</ul></div>}
        {dhanFeasibility.spotCacheError && <p role="alert" className="text-xs text-rose-300">Spot history request: {dhanFeasibility.spotCacheError}</p>}
        <details className="rounded-lg border border-slate-800 bg-slate-900/50 p-3"><summary className="cursor-pointer text-sm font-semibold text-white">Selected-date contract mapping · {dhanFeasibility.diagnostic?.missingContracts?.length || 0} missing</summary><div className="mt-2 max-h-72 overflow-auto rounded-md border border-slate-800"><table className="w-full min-w-[700px] text-left text-[11px]"><thead className="sticky top-0 bg-slate-900 text-slate-400"><tr><th className="p-2">Side</th><th className="p-2">Offset</th><th className="p-2">Required strike</th><th className="p-2">Expiry</th><th className="p-2">Security ID</th><th className="p-2">Status / reason</th></tr></thead><tbody>{(dhanFeasibility.diagnostic?.requirements||[]).map((item:any)=><tr key={`${item.optionType}|${item.offset}`} className="border-t border-slate-800 text-slate-300"><td className="p-2">{item.optionType}</td><td className="p-2">{formatDhanOffset(item.offset)}</td><td className="p-2">{item.strike}</td><td className="p-2">{item.expiryDate||'unresolved'}</td><td className="p-2">{item.securityId||'—'}</td><td className="p-2">{item.reason||'Exact contract mapped'}</td></tr>)}</tbody></table></div></details>
        <details className="rounded-lg border border-slate-800 bg-slate-900/50 p-3"><summary className="cursor-pointer text-sm font-semibold text-white">Instrument-master diagnostics · {dhanFeasibility.master?.diagnostics?.rowsShown || 0} actual rows shown</summary><p className="mt-1 text-[11px] text-slate-400">Source: {dhanFeasibility.master?.diagnostics?.source} · {dhanFeasibility.master?.diagnostics?.rowsAvailable?.toLocaleString() || 0} matching rows · selected session {dhanFeasibility.master?.diagnostics?.selectedDate || '—'}.</p><div className="mt-2 max-h-80 overflow-auto rounded-md border border-slate-800"><table className="w-full min-w-[1050px] text-left text-[11px]"><thead className="sticky top-0 bg-slate-900 text-slate-400"><tr><th className="p-2">Trading symbol</th><th className="p-2">Security ID</th><th className="p-2">Underlying</th><th className="p-2">Strike</th><th className="p-2">Expiry</th><th className="p-2">Type</th><th className="p-2">Exchange segment</th><th className="p-2">Mapping</th><th className="p-2">Reason for rejection / non-match</th></tr></thead><tbody>{(dhanFeasibility.master?.diagnostics?.examples||[]).map((row:any,index:number)=><tr key={`${row.securityId}|${index}`} className="border-t border-slate-800 align-top text-slate-300"><td className="p-2">{row.tradingSymbol||'—'}</td><td className="p-2">{row.securityId||'—'}</td><td className="p-2">{row.underlying||'—'}</td><td className="p-2">{row.strike??'—'}</td><td className="p-2">{row.expiry||'—'}</td><td className="p-2">{row.optionType||'—'}</td><td className="p-2">{row.exchangeSegment||'—'} · {row.instrument||'—'}</td><td className="p-2">{row.mappingStatus}</td><td className="p-2">{row.rejectionReason||'Exact requested contract.'}</td></tr>)}</tbody></table></div></details>
        <div className={`rounded-lg border p-3 text-xs ${dhanFeasibility.canDownload ? 'border-emerald-800/70 bg-emerald-950/20 text-emerald-200' : 'border-rose-800/70 bg-rose-950/20 text-rose-200'}`}>{dhanFeasibility.canDownload ? 'Feasibility passed: at least one configured source returned probe candles or is eligible for a checked retrieval. This does not certify complete series coverage; actual returned candles determine archive coverage.' : 'Not ready: no selected series has an eligible source with a successful candle probe. Download is disabled.'}</div>
        {dhanPartialNeeded && <label className="flex cursor-pointer items-start gap-2 text-xs leading-5 text-amber-200"><input type="checkbox" checked={dhanPartialConfirmed} onChange={e => setDhanPartialConfirmed(e.target.checked)} className="mt-1 accent-amber-400"/><span>I acknowledge this may be a partial archive. {dhanFeasibility.seriesCoverage?.total?.partiallyCovered || 0} series have partial source eligibility and {dhanFeasibility.seriesCoverage?.total?.unavailable || 0} are unavailable. FYERS outer history is not candle-verified until returned; current stored coverage is {dhanFeasibility.candleCoverage?.percent || 0}% and all missing candles remain gaps.</span></label>}
        <button type="button" onClick={() => void startDhanDownload()} disabled={busy || !dhanFeasibility.canDownload || (dhanPartialNeeded && !dhanPartialConfirmed) || exportJob?.status === 'running'} className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 text-sm font-bold text-slate-950 disabled:cursor-not-allowed disabled:opacity-40"><ArrowDownToLine className="h-4 w-4"/>{busy ? 'Starting download…' : `Download checked ${dhanOffsetBelow} below / ${dhanOffsetAbove} above ATM`}</button>
      </div>}
      {['DHAN_NIFTY_OPTIONS','DHAN_INDEX_OPTIONS'].includes(String(exportJob?.params?.source)) && <div className="mt-4 space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-4" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="font-semibold text-white">{exportJob.phase || exportJob.status}</span><span className="text-xs tabular-nums text-slate-300">{exportJob.total ? `${Math.round(exportJob.progress * 100 / exportJob.total)}%` : exportJob.status}</span></div>
        <div role="progressbar" aria-label="Dhan option history download progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={exportJob.total ? Math.round(exportJob.progress * 100 / exportJob.total) : 0} className="h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-cyan-400 transition-all" style={{width:`${exportJob.total ? Math.max(2,Math.min(100,exportJob.progress*100/exportJob.total)) : 3}%`}}/></div>
        {['queued','running'].includes(exportJob.status) && <p className="text-xs text-slate-400">{exportJob.progress.toLocaleString()} / {exportJob.total.toLocaleString()} {exportJob.phase === 'Building streamed ZIP archive' ? 'archive rows' : 'mapped download chunks'} · {exportJob.estimatedRemainingMs == null ? 'Estimating remaining time…' : `${formatEta(exportJob.estimatedRemainingMs)} remaining`}</p>}
        {exportJob.error && <p role="alert" className="text-xs text-amber-200">{exportJob.error}</p>}
        <div className="flex flex-wrap gap-2">{['queued','running'].includes(exportJob.status) && <button type="button" onClick={() => void controlExportJob('cancel')} className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200">Cancel download</button>}{(['cancelled','failed'].includes(exportJob.status) || (exportJob.status === 'complete' && exportJob.failedTaskCount > 0)) && <button type="button" onClick={() => void controlExportJob('resume')} className="rounded-md border border-cyan-700 px-3 py-1.5 text-xs font-semibold text-cyan-200">{exportJob.status === 'complete' ? 'Retry failed requests' : 'Resume saved job'}</button>}{exportJob.status === 'complete' && <button type="button" onClick={() => void downloadReadyArchive()} className="rounded-md bg-indigo-500 px-3 py-1.5 text-xs font-bold text-white">Download TXT ZIP</button>}</div>
      </div>}
      <p className="mt-3 text-[11px] leading-4 text-slate-500">Automatic source selection: Dhan rolling history for ATM ±10; FYERS expired contracts for ATM ±11–20; Dhan Security IDs for supported active outer contracts. Provider-rejected or missing candles remain gaps.</p>
    </section>}
  </main>;
};
