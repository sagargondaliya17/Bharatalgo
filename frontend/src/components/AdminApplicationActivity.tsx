import React, { useEffect, useState } from 'react';
import { Activity, RefreshCw, X } from 'lucide-react';

export const AdminApplicationActivity: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/admin/operational-log', { credentials: 'same-origin', cache: 'no-store' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || 'Operational log is unavailable.');
      setLog(payload);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Operational log is unavailable.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [open]);

  return <>
    <button
      type="button"
      aria-label="Open application activity"
      title="Application activity"
      onClick={() => setOpen(true)}
      className="fixed bottom-5 right-5 z-40 grid h-14 w-14 place-items-center rounded-full border border-cyan-400/60 bg-slate-950 text-cyan-200 shadow-xl transition hover:scale-105 hover:bg-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
    >
      <Activity className="h-6 w-6" aria-hidden="true" />
    </button>
    {open && <>
      <button type="button" aria-label="Close operational activity panel" onClick={() => setOpen(false)} className="fixed inset-0 z-40 cursor-default bg-black/50" />
      <aside className="fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col border-l border-slate-700 bg-[#080D18] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-white"><Activity className="h-4 w-4 text-cyan-300" />Application activity</h2>
            <p className="mt-1 text-[11px] text-slate-400">Downloads, backtests, pending database tasks and recent server events.</p>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => void refresh()} disabled={loading} aria-label="Refresh activity" className="rounded-lg border border-slate-700 p-2 text-slate-300 hover:bg-slate-800"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close activity" className="rounded-lg border border-slate-700 p-2 text-slate-300 hover:bg-slate-800"><X className="h-4 w-4" /></button>
          </div>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {error && <div className="rounded-lg border border-rose-800 bg-rose-950/40 p-3 text-xs text-rose-200">{error}</div>}
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Server</h3>
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs text-slate-300">
              {log?.server ? `PID ${log.server.pid} · uptime ${Math.floor(log.server.uptimeSeconds / 60)}m · refreshed ${new Date(log.timestamp).toLocaleTimeString()}` : 'Waiting for status…'}
              {log?.server?.dataDirectory && <div className="mt-1 break-all text-[10px] text-slate-500">Data directory: {log.server.dataDirectory}</div>}
              {log?.databaseStatus && <div className={`mt-2 text-[10px] ${Object.values(log.databaseStatus).every((state) => state === 'available') ? 'text-emerald-300' : 'text-rose-300'}`}>SQLite: {Object.entries(log.databaseStatus).map(([name, state]) => `${name} ${state}`).join(' · ')}</div>}
            </div>
          </section>
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Market feed</h3>
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs text-slate-300">
              <div className="flex items-center justify-between gap-3">
                <span>Dhan {log?.marketFeed?.configured ? 'configured' : 'not configured'}</span>
                <span className={log?.marketFeed?.state === 'live' ? 'text-emerald-300' : log?.marketFeed?.state === 'stale' ? 'text-amber-300' : 'text-rose-300'}>{log?.marketFeed?.state || 'unknown'}</span>
              </div>
              <div className="mt-1 text-[10px] text-slate-500">
                {log?.marketFeed?.lastSuccessAt ? `Last successful refresh ${new Date(log.marketFeed.lastSuccessAt).toLocaleTimeString()} · ${Math.floor((log.marketFeed.ageMs || 0) / 1000)}s ago` : 'No successful quote refresh recorded in this process'}
                {log?.marketFeed?.retryAfter ? ` · retry after ${new Date(log.marketFeed.retryAfter).toLocaleTimeString()}` : ''}
              </div>
              {log?.marketFeed?.stream && <div className="mt-1 text-[10px] text-slate-500">
                WebSocket {log.marketFeed.stream.state} · {log.marketFeed.stream.receivedInstruments}/{log.marketFeed.stream.subscribedInstruments} instruments
                {log.marketFeed.stream.lastMessageAt ? ` · last packet ${new Date(log.marketFeed.stream.lastMessageAt).toLocaleTimeString()}` : ''}
                {log.marketFeed.source ? ` · source ${log.marketFeed.source}` : ''}
                {log.marketFeed.stream.missingSymbols?.length ? ` · waiting for ${log.marketFeed.stream.missingSymbols.join(', ')}` : ''}
                {log.marketFeed.stream.lastError ? ` · ${log.marketFeed.stream.lastError}` : ''}
              </div>}
              {log?.marketFeed?.lastFailure && <div role="status" className="mt-2 text-[10px] text-rose-300">{log.marketFeed.failureCategory}: {log.marketFeed.lastFailure}</div>}
            </div>
          </section>
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Active downloads and backtests</h3>
            <div className="space-y-2">
              {(log?.activeJobs || []).map((job: any) => <div key={job.id} className="rounded-lg border border-amber-800/50 bg-amber-950/20 p-3">
                <div className="flex justify-between gap-3 text-xs"><span className="font-semibold text-amber-200">{job.symbol || job.source} · {job.phase}</span><span className="text-amber-300">{job.status}</span></div>
                <div className="mt-1 text-[11px] text-slate-400">{job.startDate || ''}{job.endDate ? ` → ${job.endDate}` : ''} · {job.progress}/{job.total || '—'} · job {job.id}</div>
                {job.error && <p className="mt-1 text-[11px] text-rose-300">{job.error}</p>}
              </div>)}
              {(log?.events || []).filter((event: any) => event.category === 'backtest' && event.status === 'running').map((event: any) => <div key={event.id} className="rounded-lg border border-cyan-800/50 bg-cyan-950/20 p-3 text-xs text-cyan-100"><div>{event.message} · {event.details?.symbol || ''} {event.details?.startDate || ''}{event.details?.endDate ? ` → ${event.details.endDate}` : ''}</div><div className="mt-1 text-[10px] text-cyan-300">{event.details?.phase ? `Phase: ${event.details.phase}` : ''}{event.details?.progress !== undefined ? ` · requests ${event.details.progress}/${event.details.total ?? '—'}` : ''}{event.details?.sqlStatus ? ` · SQL: ${event.details.sqlStatus}` : ''}{event.details?.cachedBars !== undefined ? ` · cached ${event.details.cachedBars} bars` : ''}{event.details?.downloadedBars !== undefined ? ` · downloaded ${event.details.downloadedBars} bars` : ''}{event.details?.bars !== undefined ? ` · ready ${event.details.bars} bars` : ''}</div>{event.details?.sqlError && <div role="alert" className="mt-1 text-[10px] text-rose-300">{event.details.sqlError}</div>}</div>)}
              {!log?.activeJobs?.length && !log?.events?.some((event: any) => event.category === 'backtest' && event.status === 'running') && <p className="rounded-lg border border-slate-800 p-3 text-xs text-slate-500">No active data downloads or backtests.</p>}
            </div>
          </section>
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Pending archive imports</h3>
            <div className="space-y-2">
              {(log?.pendingImports || []).map((job: any) => <div key={job.id} className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
                <div className="flex justify-between gap-2"><span className="text-slate-200">{job.symbol} option archive · {job.phase}</span><span className="text-amber-300">{job.status}</span></div>
                <div className="mt-1 text-[11px] text-slate-500">{job.progress}/{job.total || '—'} rows · job {job.id}</div>
                {job.error && <p className="mt-1 text-[11px] text-rose-300">{job.error}</p>}
              </div>)}
              {!log?.pendingImports?.length && <p className="rounded-lg border border-slate-800 p-3 text-xs text-slate-500">No pending archive imports.</p>}
            </div>
          </section>
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Pending database download tasks</h3>
            <div className="space-y-2">
              {(log?.pendingDownloadTasks || []).map((task: any) => <div key={`${task.jobId}:${task.taskKey}`} className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
                <div className="flex justify-between gap-2"><span className="break-all text-slate-200">{task.taskKey}</span><span className={task.status === 'failed' ? 'text-rose-300' : 'text-amber-300'}>{task.status}</span></div>
                <div className="mt-1 text-[11px] text-slate-500">job {task.jobId} · attempts {task.attempts} · {new Date(task.updatedAt).toLocaleString()}</div>
                {task.error && <p className="mt-1 break-words text-[11px] text-rose-300">{task.error}</p>}
              </div>)}
              {!log?.pendingDownloadTasks?.length && <p className="rounded-lg border border-slate-800 p-3 text-xs text-slate-500">No pending, running, or failed download tasks recorded in SQLite.</p>}
            </div>
          </section>
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Recent activity</h3>
            <div className="space-y-1.5">
              {(log?.events || []).map((event: any) => <details key={event.id} className="group rounded-lg border border-slate-800 bg-slate-900/50">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2.5 text-xs marker:hidden">
                  <span className="min-w-0"><span className="font-semibold capitalize text-slate-200">{event.category} · {event.message}</span><span className="ml-2 text-[10px] text-slate-500">{new Date(event.timestamp).toLocaleString()}{event.details?.symbol ? ` · ${event.details.symbol}` : ''}</span></span>
                  <span className={`shrink-0 ${event.status === 'failed' ? 'text-rose-300' : event.status === 'cancelled' || event.status === 'interrupted' ? 'text-slate-400' : event.status === 'running' ? 'text-amber-300' : 'text-emerald-300'}`}>{event.status}</span>
                </summary>
                {event.details && <div className="border-t border-slate-800 px-3 py-2 text-[10px] text-slate-400">
                  {event.details.engineMs !== undefined && <div>Engine {event.details.engineMs} ms · indicators {event.details.indicatorMs} ms · simulation {event.details.simulationMs} ms · aggregation {event.details.aggregationMs} ms</div>}
                  {event.details.dataPrepMs !== undefined && <div>Data preparation {event.details.dataPrepMs} ms</div>}
                  {event.details.durationMs !== undefined && <div>Duration {event.details.durationMs} ms</div>}
                  {event.details.trades !== undefined && <div>{event.details.trades} trades · P&amp;L {event.details.netProfit}</div>}
                  {Object.entries(event.details).filter(([key])=>!['engineMs','indicatorMs','simulationMs','aggregationMs','dataPrepMs','durationMs','trades','netProfit','symbol'].includes(key)).map(([key,value])=><div key={key}>{key}: {String(value)}</div>)}
                </div>}
              </details>)}
              {!log?.events?.length && <p className="rounded-lg border border-slate-800 p-3 text-xs text-slate-500">No recent application activity.</p>}
            </div>
          </section>
          <p className="text-[10px] text-slate-600">Recent activity rows expire after 24 hours. An interactive backtest still running when the server restarts is marked interrupted and is not resumed automatically.</p>
        </div>
      </aside>
    </>}
  </>;
};
