import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';

const DAY_MS=24*60*60*1000;

/** Prune operational/job history while leaving market data and user records untouched. */
export function pruneOperationalLogs(now=Date.now()):void{
  const cutoffMs=now-DAY_MS;
  const cutoffIso=new Date(cutoffMs).toISOString();
  prune('admin_activity.sqlite',cutoffMs,cutoffIso,(db,ms,iso)=>{
    if(tableExists(db,'admin_activity_events'))db.prepare('DELETE FROM admin_activity_events WHERE timestamp < ?').run(iso);
  });
  prune('dhan_historical_options.sqlite',cutoffMs,cutoffIso,(db,ms,iso)=>{
    // Keep in-flight task records even if a long job has not advanced recently.
    // Terminal task rows are operational history and expire after 24 hours.
    if(tableExists(db,'dhan_option_download_tasks'))db.prepare(`DELETE FROM dhan_option_download_tasks
      WHERE updated_at < ? AND status NOT IN ('pending','running')`).run(ms);
    if(tableExists(db,'dhan_option_master_probe_log'))db.prepare('DELETE FROM dhan_option_master_probe_log WHERE attempted_at < ?').run(iso);
  });
  prune('admin_export_jobs.sqlite',cutoffMs,cutoffIso,(db,ms)=>{
    if(!tableExists(db,'admin_export_jobs'))return;
    // Job records are logs only after they reach a terminal state. Preserve
    // queued/running work and an active archive transfer regardless of age.
    db.prepare(`DELETE FROM admin_export_jobs WHERE updated_at < ?
      AND status NOT IN ('queued','running','downloading')`).run(ms);
  });
}

function prune(file:string,cutoffMs:number,cutoffIso:string,action:(db:DatabaseSync,ms:number,iso:string)=>void):void{
  let db:DatabaseSync|undefined;
  try{db=new DatabaseSync(getDataFilePath(file));db.exec('PRAGMA busy_timeout=10000;');action(db,cutoffMs,cutoffIso);}
  finally{db?.close();}
}

function tableExists(db:DatabaseSync,name:string):boolean{
  return Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

/** Next 01:00 Asia/Kolkata wall-clock time (UTC+05:30, no DST). */
export function millisecondsUntilDailyLogPrune(now=Date.now()):number{
  const istNow=new Date(now+330*60_000);
  const nextIstOneAm=Date.UTC(istNow.getUTCFullYear(),istNow.getUTCMonth(),istNow.getUTCDate()+(istNow.getUTCHours()>=1?1:0),1,0,0,0);
  return Math.max(1,nextIstOneAm-(now+330*60_000));
}
