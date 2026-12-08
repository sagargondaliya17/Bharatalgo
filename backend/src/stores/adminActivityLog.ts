import { DatabaseSync } from 'node:sqlite';
import { getDataFilePath } from './dataDirectory';

export type AdminActivityStatus = 'running'|'complete'|'failed'|'cancelled'|'interrupted'|'info';
export type AdminActivityCategory = 'system'|'download'|'backtest'|'database';
export interface AdminActivityEvent {
  id:string; timestamp:string; category:AdminActivityCategory; status:AdminActivityStatus; message:string;
  details?:Record<string,string|number|boolean|null>;
}

const MAX_EVENTS=250;
const ACTIVITY_RETENTION_MS=24*60*60*1000;
const events:AdminActivityEvent[]=[];
let sequence=0;
let initializedDatabasePath='';
let persistenceWarningLogged=false;

function activityCutoffIso(now=Date.now()):string{return new Date(now-ACTIVITY_RETENTION_MS).toISOString();}

function pruneMemory(cutoff:string):void{
  for(let index=events.length-1;index>=0;index--)if(events[index].timestamp<cutoff)events.splice(index,1);
}

function pruneDatabase(db:DatabaseSync,cutoff:string):void{
  db.prepare('DELETE FROM admin_activity_events WHERE timestamp < ?').run(cutoff);
}

function openDatabase():DatabaseSync{
  const filePath=getDataFilePath('admin_activity.sqlite');
  const db=new DatabaseSync(filePath);
  db.exec('PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL;');
  if(initializedDatabasePath!==filePath){
    db.exec(`CREATE TABLE IF NOT EXISTS admin_activity_events(
      id TEXT PRIMARY KEY,timestamp TEXT NOT NULL,category TEXT NOT NULL,status TEXT NOT NULL,
      message TEXT NOT NULL,details_json TEXT,process_pid INTEGER NOT NULL DEFAULT 0
    ); CREATE INDEX IF NOT EXISTS idx_admin_activity_timestamp ON admin_activity_events(timestamp DESC);`);
    const columns=db.prepare('PRAGMA table_info(admin_activity_events)').all() as Array<{name:string}>;
    if(!columns.some(column=>column.name==='process_pid'))db.exec('ALTER TABLE admin_activity_events ADD COLUMN process_pid INTEGER NOT NULL DEFAULT 0');
    initializedDatabasePath=filePath;
  }
  return db;
}

function safeDetails(input?:Record<string,unknown>):Record<string,string|number|boolean|null>|undefined{
  if(!input)return;
  const allowed=new Set(['symbol','interval','startDate','endDate','bars','legs','trades','netProfit','jobId','phase','progress','total','durationMs','httpStatus','errorCode','engineMs','indicatorMs','simulationMs','aggregationMs','dataPrepMs','sqlStatus','sqlError','cachedBars','downloadedBars','completeBars','requestedBars','cancelled','serverRestart']);
  const result:Record<string,string|number|boolean|null>={};
  for(const [key,value] of Object.entries(input)){
    if(!allowed.has(key)||value===undefined)continue;
    if(typeof value==='string')result[key]=value.slice(0,180);
    else if(typeof value==='number'&&Number.isFinite(value))result[key]=value;
    else if(typeof value==='boolean'||value===null)result[key]=value;
  }
  return Object.keys(result).length?result:undefined;
}

function persistEvent(event:AdminActivityEvent):void{
  try{
    const db=openDatabase();
    try{
      const cutoff=activityCutoffIso();
      pruneMemory(cutoff);
      pruneDatabase(db,cutoff);
      db.prepare(`INSERT INTO admin_activity_events(id,timestamp,category,status,message,details_json,process_pid) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET timestamp=excluded.timestamp,category=excluded.category,status=excluded.status,
          message=excluded.message,details_json=excluded.details_json,process_pid=excluded.process_pid`).run(event.id,event.timestamp,event.category,event.status,event.message,
        event.details?JSON.stringify(event.details):null,process.pid);
      db.prepare(`DELETE FROM admin_activity_events WHERE id NOT IN
        (SELECT id FROM admin_activity_events ORDER BY timestamp DESC LIMIT ?)`).run(MAX_EVENTS);
    }finally{db.close();}
  }catch(error){
    if(!persistenceWarningLogged){
      persistenceWarningLogged=true;
      console.warn('Admin activity could not be persisted to SQLite:',error instanceof Error?error.message:'database error');
    }
  }
}

function loadPersistedEvents():void{
  try{
    const db=openDatabase();
    try{
      pruneDatabase(db,activityCutoffIso());
      const now=new Date().toISOString();
      const running=db.prepare("SELECT id,details_json FROM admin_activity_events WHERE status='running' AND process_pid!=?").all(process.pid) as Array<{id:string;details_json:string|null}>;
      const update=db.prepare("UPDATE admin_activity_events SET timestamp=?,status='interrupted',message='Interrupted by server restart',details_json=?,process_pid=? WHERE id=?");
      for(const row of running){
        let details:Record<string,unknown>={};
        try{details=row.details_json?JSON.parse(row.details_json):{};}catch{}
        const safe=safeDetails({...details,serverRestart:true});
        update.run(now,safe?JSON.stringify(safe):null,process.pid,row.id);
      }
      // Older export handlers marked an activity green even when candle-grid
      // verification had failed the parent export job. Correct only that
      // explicit failure phase; do not refresh its retention timestamp.
      const completedExports=db.prepare(`SELECT id,details_json FROM admin_activity_events
        WHERE category='download' AND status='complete' AND details_json IS NOT NULL`).all() as Array<{id:string;details_json:string}>;
      const correctFailedExport=db.prepare(`UPDATE admin_activity_events SET status='failed',
        message='Historical data export failed candle verification' WHERE id=?`);
      for(const row of completedExports){
        try{if(JSON.parse(row.details_json)?.phase==='Stored candle verification found gaps')correctFailedExport.run(row.id);}catch{}
      }
      const rows=db.prepare('SELECT id,timestamp,category,status,message,details_json FROM admin_activity_events ORDER BY timestamp DESC LIMIT ?').all(MAX_EVENTS) as Array<{
        id:string;timestamp:string;category:AdminActivityCategory;status:AdminActivityStatus;message:string;details_json:string|null;
      }>;
      for(const row of rows){
        let details:AdminActivityEvent['details'];
        try{details=row.details_json?safeDetails(JSON.parse(row.details_json)):undefined;}catch{}
        events.push({id:row.id,timestamp:row.timestamp,category:row.category,status:row.status,message:row.message,details});
      }
    }finally{db.close();}
  }catch(error){
    if(!persistenceWarningLogged){
      persistenceWarningLogged=true;
      console.warn('Admin activity history could not be loaded from SQLite:',error instanceof Error?error.message:'database error');
    }
  }
}

loadPersistedEvents();

export function startAdminActivity(category:AdminActivityCategory,message:string,details?:Record<string,unknown>):string{
  const id=`activity_${Date.now().toString(36)}_${(++sequence).toString(36)}`;
  const event:AdminActivityEvent={id,timestamp:new Date().toISOString(),category,status:'running',message:message.slice(0,220),details:safeDetails(details)};
  events.unshift(event);
  if(events.length>MAX_EVENTS)events.length=MAX_EVENTS;
  persistEvent(event);
  return id;
}

export function finishAdminActivity(id:string,status:Exclude<AdminActivityStatus,'running'>,message?:string,details?:Record<string,unknown>):void{
  const event=events.find(item=>item.id===id);if(!event)return;
  event.timestamp=new Date().toISOString();event.status=status;
  if(message)event.message=message.slice(0,220);
  event.details={...(event.details||{}),...(safeDetails(details)||{})};
  persistEvent(event);
}

export function updateAdminActivity(id:string,message:string,details?:Record<string,unknown>):void{
  const event=events.find(item=>item.id===id);if(!event||event.status!=='running')return;
  event.timestamp=new Date().toISOString();event.message=message.slice(0,220);
  event.details={...(event.details||{}),...(safeDetails(details)||{})};
  persistEvent(event);
}

export function recordAdminActivity(category:AdminActivityCategory,status:Exclude<AdminActivityStatus,'running'>,message:string,details?:Record<string,unknown>):void{
  const id=startAdminActivity(category,message,details);finishAdminActivity(id,status,message,details);
}

export function listAdminActivityEvents(limit=100):AdminActivityEvent[]{
  const cutoff=activityCutoffIso();
  pruneMemory(cutoff);
  try{const db=openDatabase();try{pruneDatabase(db,cutoff);}finally{db.close();}}
  catch(error){
    if(!persistenceWarningLogged){persistenceWarningLogged=true;console.warn('Expired admin activity could not be pruned from SQLite:',error instanceof Error?error.message:'database error');}
  }
  return events.slice(0,Math.max(0,Math.min(MAX_EVENTS,Math.floor(limit)))).map(event=>({...event,details:event.details?{...event.details}:undefined}));
}
