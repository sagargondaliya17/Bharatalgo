import React, { useEffect, useMemo, useState } from 'react';
import { Archive, Check, ChevronLeft, ChevronRight, Database, Download, RefreshCw, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';

const SYMBOLS=['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','SENSEX'];
const months=Array.from({length:12},(_,i)=>new Date(Date.UTC(2020,i,1)).toLocaleString('en',{month:'long',timeZone:'UTC'}));
const todayIST=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
const monthStart=(year:number,month:number)=>`${year}-${String(month+1).padStart(2,'0')}-01`;
const monthEnd=(year:number,month:number)=>new Date(Date.UTC(year,month+1,0)).toISOString().slice(0,10);
const formatEta=(ms:number)=>{const s=Math.max(1,Math.ceil(ms/1000));return s<60?`${s}s`:s<3600?`${Math.floor(s/60)}m ${s%60}s`:`${Math.floor(s/3600)}h ${Math.floor(s%3600/60)}m`;};
type YearBatchMonth={month:number;status:'pending'|'running'|'complete'|'partial'|'failed'|'skipped';attempts:number;jobId?:string;error?:string};
type YearBatch={year:number;symbol:string;cycle:'WEEKLY'|'MONTHLY';expiryStep:0|1;offsetBelow:number;offsetAbove:number;status:'running'|'paused'|'finished';months:YearBatchMonth[];updatedAt:number};

export const AdminOptionsDatabase:React.FC<{ownerId:string;active:boolean}>=({ownerId,active})=>{
  const now=todayIST();
  const preferenceKey=`algotrade:admin-options-database:${ownerId}`;
  const [savedPreferences]=useState<any>(()=>{try{return JSON.parse(localStorage.getItem(preferenceKey)||'{}');}catch{return {};}});
  const validSavedDate=(value:unknown,fallback:string)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?value:fallback;
  const [symbol,setSymbol]=useState(()=>SYMBOLS.includes(savedPreferences.symbol)?savedPreferences.symbol:'NIFTY');
  const [year,setYear]=useState(()=>Number.isInteger(savedPreferences.year)&&savedPreferences.year>=2017&&savedPreferences.year<=Number(now.slice(0,4))?savedPreferences.year:Number(now.slice(0,4)));
  const [month,setMonth]=useState(()=>Number.isInteger(savedPreferences.month)&&savedPreferences.month>=0&&savedPreferences.month<12?savedPreferences.month:Number(now.slice(5,7))-1);
  const [cycle,setCycle]=useState<'WEEKLY'|'MONTHLY'>(()=>savedPreferences.cycle==='MONTHLY'?'MONTHLY':'WEEKLY');
  const [expiryStep,setExpiryStep]=useState<0|1>(()=>savedPreferences.expiryStep===1?1:0);
  const interval='1m';
  const [coverage,setCoverage]=useState<any>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [rangeStart,setRangeStart]=useState(()=>validSavedDate(savedPreferences.rangeStart,monthStart(Number(now.slice(0,4)),Number(now.slice(5,7))-1)));
  const [rangeEnd,setRangeEnd]=useState(()=>validSavedDate(savedPreferences.rangeEnd,monthEnd(Number(now.slice(0,4)),Number(now.slice(5,7))-1)));
  const [jobId,setJobId]=useState(()=>{try{return localStorage.getItem('algotrade:admin-option-export-job')||'';}catch{return '';}});
  const [job,setJob]=useState<any>(null);
  const [operation,setOperation]=useState<'download'|'archive'|''>('');
  const [offsetBelow,setOffsetBelow]=useState(()=>Number.isInteger(savedPreferences.offsetBelow)?Math.max(0,Math.min(10,savedPreferences.offsetBelow)):10);
  const [offsetAbove,setOffsetAbove]=useState(()=>Number.isInteger(savedPreferences.offsetAbove)?Math.max(0,Math.min(10,savedPreferences.offsetAbove)):10);
  const [rangeAnchor,setRangeAnchor]=useState<string|null>(null);
  const yearBatchKey=`algotrade:admin-options-year-batch:${ownerId}`;
  const [yearBatch,setYearBatch]=useState<YearBatch|null>(()=>{try{const value=JSON.parse(localStorage.getItem(yearBatchKey)||'null');return value&&Array.isArray(value.months)?value:null;}catch{return null;}});
  const [yearBatchBusy,setYearBatchBusy]=useState(false);
  const saveYearBatch=(batch:YearBatch)=>{setYearBatch(batch);try{localStorage.setItem(yearBatchKey,JSON.stringify(batch));}catch{}};

  const loadCoverage=async(targetYear=year,targetMonth=month)=>{
    const query=new URLSearchParams({symbol,year:String(targetYear),month:String(targetMonth+1),interval,cycle,expiryStep:String(expiryStep),offsetBelow:String(offsetBelow),offsetAbove:String(offsetAbove)});
    const response=await fetch(`/api/admin/market-data/dhan-options/database?${query}`,{credentials:'same-origin'});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not read database coverage.');
    return data;
  };
  const refresh=async()=>{
    setBusy(true);setError('');
    try{setCoverage(await loadCoverage());}
    catch(e){setError(e instanceof Error?e.message:'Could not read database coverage.');}
    finally{setBusy(false);}
  };
  useEffect(()=>{if(active)void refresh();},[active,symbol,year,month,cycle,expiryStep,interval,offsetBelow,offsetAbove]);
  useEffect(()=>{if(!active||!jobId)return;let cancelled=false;
    const poll=async()=>{try{const response=await fetch(`/api/admin/market-data/export-jobs/${encodeURIComponent(jobId)}`,{credentials:'same-origin'});const data=await response.json();if(!cancelled&&response.ok){setJob(data);if(['complete','downloaded','failed','cancelled'].includes(data.status))setOperation('');}}catch{}}
    void poll();const timer=window.setInterval(()=>void poll(),1500);return()=>{cancelled=true;window.clearInterval(timer);};
  },[active,jobId]);
  useEffect(()=>{if(active)try{localStorage.setItem('algotrade:admin-option-export-job',jobId);}catch{}},[active,jobId]);
  useEffect(()=>{try{localStorage.setItem(preferenceKey,JSON.stringify({symbol,year,month,cycle,expiryStep,rangeStart,rangeEnd,offsetBelow,offsetAbove}));}catch{}},[preferenceKey,symbol,year,month,cycle,expiryStep,rangeStart,rangeEnd,offsetBelow,offsetAbove]);
  useEffect(()=>{if(active&&job?.status==='complete'&&job?.params?.databaseOnly===true)void refresh();},[active,job?.id,job?.status]);

  const dayMap=useMemo(()=>new Map((coverage?.days||[]).map((d:any)=>[d.date,d])),[coverage]);
  const calendarUnknownDates:string[]=coverage?.calendarUnknownDates||[];
  const cycleUnavailableDates:string[]=coverage?.cycleUnavailableDates||[];
  const firstOffset=new Date(Date.UTC(year,month,1)).getUTCDay();
  const dayCount=new Date(Date.UTC(year,month+1,0)).getUTCDate();
  const selectedDays=useMemo(()=>{if(!rangeStart||!rangeEnd)return 0;return Math.max(0,Math.floor((Date.parse(`${rangeEnd}T00:00:00Z`)-Date.parse(`${rangeStart}T00:00:00Z`))/86400000)+1);},[rangeStart,rangeEnd]);
  const setCellRange=(date:string)=>{
    if(!rangeAnchor){setRangeAnchor(date);setRangeStart(date);setRangeEnd(date);return;}
    setRangeStart(date<rangeAnchor?date:rangeAnchor);setRangeEnd(date<rangeAnchor?rangeAnchor:date);setRangeAnchor(null);
  };
  const selectMonth=()=>{setRangeAnchor(null);setRangeStart(monthStart(year,month));setRangeEnd(monthEnd(year,month)>now?now:monthEnd(year,month));};
  const requestBody=()=>({symbol,startDate:rangeStart,endDate:rangeEnd,interval,cycle,expiryStep,mode:'HYBRID',optionTypes:['CE','PE'],offsetBelow,offsetAbove});
  const beginDownload=async()=>{
    if(!rangeStart||!rangeEnd||rangeStart>rangeEnd)return;
    if(rangeStart.slice(0,7)!==rangeEnd.slice(0,7)){setError('Download one calendar month at a time. Select a month on the calendar, then start its persistent job.');return;}
    const selectedDate=new Date(`${rangeStart}T00:00:00Z`);
    if(!Number.isFinite(selectedDate.getTime())){setError('Choose a valid date range before starting the repair.');return;}
    let selectedCoverage:any;
    setBusy(true);setError('');
    try{
      // Date inputs can be edited independently of the visible calendar. Load
      // the selected month here so session checks never use stale coverage.
      selectedCoverage=await loadCoverage(selectedDate.getUTCFullYear(),selectedDate.getUTCMonth());
      setYear(selectedDate.getUTCFullYear());setMonth(selectedDate.getUTCMonth());
      setCoverage(selectedCoverage);
    }catch(e){setBusy(false);setError(e instanceof Error?e.message:'Could not read database coverage for the selected month.');return;}
    setBusy(false);
    const expectedSeries=(offsetBelow+offsetAbove+1)*2;
    const unavailableDates:string[]=selectedCoverage.cycleUnavailableDates||[];
    const unsupportedCycleSet=new Set(unavailableDates);
    const calendarDays:any[]=selectedCoverage.calendarDays||[];
    const auditRows:any[]=selectedCoverage.minuteAudit||[];
    const apiSessions:string[]=Array.isArray(selectedCoverage.sessionDates)?selectedCoverage.sessionDates:[];
    const verifiedSessionDates=apiSessions.length?apiSessions:auditRows.length?auditRows.map((row:any)=>row.date):
      calendarDays.filter((day:any)=>day.kind==='regular'||day.kind==='special').map((day:any)=>day.date);
    const sessions=verifiedSessionDates.filter((date:string)=>date>=rangeStart&&date<=rangeEnd&&!unsupportedCycleSet.has(date));
    const unknownCalendarDates:string[]=selectedCoverage.calendarUnknownDates||calendarDays.filter((day:any)=>day.kind==='calendar-unknown').map((day:any)=>day.date);
    const unknownDates=unknownCalendarDates.filter((date:string)=>date>=rangeStart&&date<=rangeEnd);
    if(unknownDates.length){setError(`Exchange session calendar is not verified for ${unknownDates.slice(0,5).join(', ')}${unknownDates.length>5?'…':''}. No download was started.`);return;}
    if(!sessions.length){
      const unavailable=unavailableDates.filter((date:string)=>date>=rangeStart&&date<=rangeEnd);
      setError(unavailable.length?`No ${cycle.toLowerCase()} ${symbol} options were listed for the selected range. Choose monthly expiry for later sessions.`:'The selected range has no verified trading sessions. No download was started.');
      return;
    }
    const audits=auditRows.filter((row:any)=>row.date>=rangeStart&&row.date<=rangeEnd);
    const noTimestampGaps=audits.every(row=>Number(row.missingCommonMinuteCount||0)===0&&Number(row.missingSeriesCandles||0)===0);
    const allStored=sessions.length>0&&sessions.every((date:string)=>Number(selectedCoverage.days?.find((day:any)=>day.date===date)?.series||0)>=expectedSeries)&&
      audits.length===sessions.length&&noTimestampGaps;
    if(allStored){setError('');setNotice('This selection is already covered in SQLite. Use the database ZIP action to export these stored rows.');return;}
    setJob(null);setJobId('');setOperation('download');setError('');setNotice('Checking provider coverage and preparing missing-candle repair…');
    try{
      const feasibilityResponse=await fetch('/api/admin/market-data/dhan-options/feasibility',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(requestBody())});
      const feasibility=await feasibilityResponse.json();if(!feasibilityResponse.ok)throw new Error(feasibility.error||'Provider check failed.');
      const cycleWarning=(feasibility.warnings||[]).find((warning:string)=>warning.includes('no listed'))||'';
      if(!feasibility.canDownload){
        const providerReason=[cycleWarning,feasibility.spotCacheError,feasibility.probes?.rollingApi?.message,feasibility.probes?.activeContract?.message]
          .find((value:any)=>typeof value==='string'&&value.trim());
        const dnsFailure=String(providerReason||'').match(/(?:getaddrinfo\s+)?(?:EAI_AGAIN|ENOTFOUND|EAI_FAIL|ENODATA)[^\s]*/i);
        throw new Error(dnsFailure
          ? `Dhan DNS lookup failed (${dnsFailure[0]}). No download job was created. Retry after the network resolver recovers.`
          : `No provider is currently eligible for this selection. ${providerReason||'No download job was created.'}`);
      }
      const response=await fetch('/api/admin/market-data/dhan-options/jobs',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({...requestBody(),allowPartial:true,databaseOnly:true,feasibilityFingerprint:feasibility.requestFingerprint})});
      const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not start the database download.');
      setJobId(data.id);setJob(data);setNotice(`Fetching missing one-minute rows into SQLite. ZIP creation is a separate database-only action.${cycleWarning?` ${cycleWarning}`:''}`);
    }catch(e){setOperation('');setNotice('');setError(e instanceof TypeError&&e.message==='Failed to fetch'?'The API server could not be reached. Start the project server, then retry; no repair job was started.':e instanceof Error?e.message:'Could not start the database download.');}
  };
  const runYearDownload=async(resume=false)=>{
    if(yearBatchBusy||ongoing)return;
    let batch:YearBatch;
    const matches=yearBatch&&yearBatch.year===year&&yearBatch.symbol===symbol&&yearBatch.cycle===cycle&&yearBatch.expiryStep===expiryStep&&
      yearBatch.offsetBelow===offsetBelow&&yearBatch.offsetAbove===offsetAbove;
    if(resume&&matches){
      batch={...yearBatch,status:'running',updatedAt:Date.now(),months:yearBatch.months.map(item=>item.status==='failed'||item.status==='partial'||(item.status==='running'&&!item.jobId)?{...item,status:'pending',attempts:0,jobId:undefined}:item)};
    }else{
      batch={year,symbol,cycle,expiryStep,offsetBelow,offsetAbove,status:'running',updatedAt:Date.now(),
        months:Array.from({length:12},(_,month)=>({month,status:'pending' as const,attempts:0}))};
    }
    saveYearBatch(batch);setYearBatchBusy(true);setOperation('download');setError('');setNotice(`${batch.symbol} ${batch.year}: starting sequential monthly collection.`);
    const saveMonth=(index:number,patch:Partial<YearBatchMonth>)=>{
      batch={...batch,updatedAt:Date.now(),months:batch.months.map((item,i)=>i===index?{...item,...patch}:item)};saveYearBatch(batch);
    };
    const requestJson=async(url:string,init?:RequestInit)=>{
      const response=await fetch(url,{credentials:'same-origin',...init});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||`Request failed (${response.status}).`);
      return data;
    };
    const waitForJob=async(id:string)=>{
      for(;;){
        const data=await requestJson(`/api/admin/market-data/export-jobs/${encodeURIComponent(id)}`);
        setJob(data);setJobId(id);
        if(['complete','failed','cancelled','downloaded'].includes(data.status))return data;
        await new Promise(resolve=>window.setTimeout(resolve,1800));
      }
    };
    const markMonth=(index:number,status:YearBatchMonth['status'],extra:Partial<YearBatchMonth>={})=>saveMonth(index,{status,...extra});
    let pausedForProvider=false;
    let pauseNotice='';
    try{
      for(let index=0;index<batch.months.length;index++){
        let item=batch.months[index];
        if(item.status==='complete'||item.status==='skipped')continue;
        const from=monthStart(batch.year,item.month),to=monthEnd(batch.year,item.month);
        setNotice(`${batch.symbol} ${batch.year}: checking ${months[item.month]} coverage.`);
        if(item.status==='running'&&item.jobId){
          try{
            const existing=await waitForJob(item.jobId);
            if(existing.status==='complete'){
              markMonth(index,'complete',{error:undefined});
              continue;
            }
            if(existing.status==='cancelled'){
              markMonth(index,'pending',{jobId:undefined,error:'Cancelled by operator; resume to continue.'});
              batch={...batch,status:'paused',updatedAt:Date.now()};saveYearBatch(batch);
              setNotice(`${months[item.month]} ${batch.year} was cancelled. Resume the saved batch to continue.`);
              return;
            }
            item={...item,status:'failed',error:existing.error||`Monthly job ${existing.status}.`};
            if(/SQLite still lacks \d+ expected one-minute candle/i.test(item.error||'')){
              markMonth(index,'partial',{error:item.error});
              setNotice(`${months[item.month]} ${batch.year} has real candles plus recorded gaps. Continuing to the next month.`);
              continue;
            }
            markMonth(index,'failed',{error:item.error});
          }catch{/* The persistent job can be resumed after connectivity returns. */
            batch={...batch,status:'paused',updatedAt:Date.now()};saveYearBatch(batch);
            setNotice(`${months[item.month]} ${batch.year} job is still saved. Resume the batch when the server connection is available.`);
            return;
          }
        }
        let finished=false;
        for(let attempt=(item.attempts||0)+1;attempt<=2&&!finished;attempt++){
          markMonth(index,'running',{attempts:attempt,jobId:undefined,error:undefined});
          try{
            const query=new URLSearchParams({symbol:batch.symbol,year:String(batch.year),month:String(item.month+1),interval:'1m',cycle:batch.cycle,
              expiryStep:String(batch.expiryStep),offsetBelow:String(batch.offsetBelow),offsetAbove:String(batch.offsetAbove)});
            const existing=await requestJson(`/api/admin/market-data/dhan-options/database?${query}`);
            if(existing.database?.quickCheck!=='ok'||Number(existing.database?.invalidRows||0)>0)throw new Error('SQLite health check did not pass. No provider download was submitted.');
            if((existing.calendarUnknownDates||[]).length)throw new Error(`Exchange calendar is unverified for ${(existing.calendarUnknownDates as string[]).slice(0,5).join(', ')}.`);
            const unsupported=new Set<string>(existing.cycleUnavailableDates||[]);
            const sessions=(existing.sessionDates||[]).filter((date:string)=>!unsupported.has(date));
            if(!sessions.length){markMonth(index,'skipped',{attempts:attempt,error:'No verified eligible exchange sessions for this expiry cycle.'});finished=true;continue;}
            const expectedSeries=(batch.offsetBelow+batch.offsetAbove+1)*2;
            const audits=(existing.minuteAudit||[]).filter((row:any)=>sessions.includes(row.date));
            const full=sessions.every((date:string)=>Number(existing.days?.find((day:any)=>day.date===date)?.series||0)>=expectedSeries)&&
              audits.length===sessions.length&&audits.every((row:any)=>Number(row.missingCommonMinuteCount||0)===0&&Number(row.missingSeriesCandles||0)===0);
            if(full){markMonth(index,'skipped',{attempts:attempt,error:'Already complete in SQLite.'});finished=true;continue;}
            const body={symbol:batch.symbol,startDate:from,endDate:to,interval:'1m',cycle:batch.cycle,expiryStep:batch.expiryStep,mode:'HYBRID',
              optionTypes:['CE','PE'],offsetBelow:batch.offsetBelow,offsetAbove:batch.offsetAbove};
            const feasibility=await requestJson('/api/admin/market-data/dhan-options/feasibility',{
              method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
            if(!feasibility.canDownload){
              const providerReason=[feasibility.spotCacheError,feasibility.probes?.rollingApi?.message,feasibility.probes?.activeContract?.message,
                ...(feasibility.warnings||[])].find((value:any)=>typeof value==='string'&&value.trim());
              throw new Error(`No eligible provider for ${months[item.month]} ${batch.year}. ${providerReason||'Feasibility returned no downloadable source.'}`);
            }
            const created=await requestJson('/api/admin/market-data/dhan-options/jobs',{
              method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,allowPartial:true,databaseOnly:true,feasibilityFingerprint:feasibility.requestFingerprint})});
            saveMonth(index,{status:'running',attempts:attempt,jobId:created.id,error:undefined});setJobId(created.id);setJob(created);
            setNotice(`${batch.symbol} ${batch.year}: downloading ${months[item.month]} (month ${item.month+1}/12, attempt ${attempt}/2).`);
            const completed=await waitForJob(created.id);
            if(completed.status==='complete'){
              markMonth(index,'complete',{jobId:completed.id,error:undefined});finished=true;
            }else{
              if(completed.status==='cancelled'){
                markMonth(index,'pending',{jobId:undefined,error:'Cancelled by operator; resume to continue.'});
                pausedForProvider=true;pauseNotice=`${months[item.month]} ${batch.year} was cancelled. Completed months remain stored; resume the batch to continue.`;finished=true;
                break;
              }
              const message=completed.error||`Monthly job ended with status ${completed.status}.`;
              item={...item,attempts:attempt,error:message,status:'failed',jobId:completed.id};
              if(/SQLite still lacks \d+ expected one-minute candle/i.test(message)){
                markMonth(index,'partial',{jobId:completed.id,error:message});item={...item,status:'partial'};finished=true;
              }else{
                markMonth(index,'failed',{jobId:completed.id,error:message});
              }
              if(/token.{0,30}(expired|invalid)|access token|Dhan rejected|authentication|unauthori[sz]ed|\b40[13]\b|EAI_|ENOTFOUND|DNS|ECONN|ETIMEDOUT|network|failed to fetch|fetch failed/i.test(message)){
                pausedForProvider=true;pauseNotice=`${months[item.month]} ${batch.year} stopped on a Dhan/network error. Completed months remain stored; fix the feed, then resume.`;finished=true;
              }
            }
          }catch(reason){
            const message=reason instanceof Error?reason.message:'Monthly download failed.';
            markMonth(index,'failed',{attempts:attempt,error:message});item={...item,attempts:attempt,error:message,status:'failed'};
            if(/token.{0,30}(expired|invalid)|access token|Dhan rejected|authentication|unauthori[sz]ed|\b40[13]\b|EAI_|ENOTFOUND|DNS|ECONN|ETIMEDOUT|network|failed to fetch|fetch failed/i.test(message)){
              pausedForProvider=true;pauseNotice=`${months[item.month]} ${batch.year} stopped on a Dhan/network error. Completed months remain stored; fix the feed, then resume.`;finished=true;
            }
          }
          if(!finished&&attempt<2)await new Promise(resolve=>window.setTimeout(resolve,2500));
        }
        if(pausedForProvider){
          setNotice(pauseNotice||`${months[item.month]} ${batch.year} paused. Completed months remain stored; resume after fixing the issue.`);
          break;
        }
        if(batch.months[index].status==='failed')setNotice(`${months[item.month]} ${batch.year} did not complete after retry. Continuing with the next month; failed months can be retried later.`);
      }
      const hasUnfinished=batch.months.some(item=>item.status==='pending'||item.status==='running');
      const partialCount=batch.months.filter(item=>item.status==='partial').length;
      const failedCount=batch.months.filter(item=>item.status==='failed').length;
      batch={...batch,status:hasUnfinished?'paused':'finished',updatedAt:Date.now()};saveYearBatch(batch);
      if(!hasUnfinished){setNotice(`${batch.symbol} ${batch.year} monthly batch finished: ${partialCount} partial month(s), ${failedCount} blocked month(s). Review exact gaps before treating the year as complete.`);}
    }catch(reason){
      const message=reason instanceof Error?reason.message:'Year download paused unexpectedly.';
      batch={...batch,status:'paused',updatedAt:Date.now()};saveYearBatch(batch);setError(message);setNotice('The batch is saved. Resume it after correcting the issue.');
    }finally{setYearBatchBusy(false);setOperation('');void refresh();}
  };
  const beginArchive=async()=>{
    if(!rangeStart||!rangeEnd||rangeStart>rangeEnd)return;
    setJob(null);setJobId('');setOperation('archive');setError('');setNotice('Preparing an archive from rows already stored in SQLite…');
    try{
      const offsets=Array.from({length:offsetBelow+offsetAbove+1},(_,i)=>i-offsetBelow);
      const response=await fetch('/api/admin/market-data/dhan-options/archive',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol,startDate:rangeStart,endDate:rangeEnd,interval,cycle,expiryStep,offsets,optionTypes:['CE','PE']})});
      const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not start the stored-data archive.');
      setJobId(data.id);setJob(data);setNotice('Database-only archive job started. It reads the current SQLite contents.');
    }catch(e){setOperation('');setNotice('');setError(e instanceof TypeError&&e.message==='Failed to fetch'?'The API server could not be reached. Start the project server, then retry; no archive job was started.':e instanceof Error?e.message:'Could not start the archive.');}
  };
  const deleteSelectedData=async()=>{
    if(!rangeStart||!rangeEnd||rangeStart>rangeEnd)return;
    const offsets=Array.from({length:offsetBelow+offsetAbove+1},(_,i)=>i-offsetBelow);
    const scope=`${symbol}, ${rangeStart} through ${rangeEnd}, ${cycle.toLowerCase()} expiry (${expiryStep?'next':'nearest'}), ${offsets.length} offsets × CE/PE`;
    if(!window.confirm(`Permanently delete matching one-minute option candles from SQLite?\n\n${scope}\n\nThis will not affect other indexes, ranges, expiry selections, or files.`))return;
    setBusy(true);setError('');setNotice('Deleting the selected SQLite rows…');
    try{
      const response=await fetch('/api/admin/market-data/dhan-options/database',{method:'DELETE',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol,startDate:rangeStart,endDate:rangeEnd,cycle,expiryStep,offsets,optionTypes:['CE','PE']})});
      const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not delete selected option candles.');
      setJob(null);setJobId('');setNotice(`Deleted ${Number(data.deletedRows||0).toLocaleString()} selected candles from SQLite.`);await refresh();
    }catch(e){setError(e instanceof Error?e.message:'Could not delete selected option candles.');setNotice('');}
    finally{setBusy(false);}
  };
  const downloadArchive=()=>{const p=job?.params||{};const a=document.createElement('a');a.href=`/api/admin/market-data/export-jobs/${encodeURIComponent(jobId)}/download`;a.download=`${p.symbol||symbol}_options_${p.startDate||rangeStart}_${p.endDate||rangeEnd}.zip`;document.body.appendChild(a);a.click();a.remove();setNotice('Archive transfer started.');};
  const moveMonth=(direction:number)=>{const d=new Date(Date.UTC(year,month+direction,1));setYear(d.getUTCFullYear());setMonth(d.getUTCMonth());};
  const selected=(date:string)=>Boolean(rangeStart&&rangeEnd&&date>=rangeStart&&date<=rangeEnd);
  const monthDays=Array.from({length:dayCount},(_,i)=>i+1);
  const monthRows=monthDays.reduce((s,d)=>s+Number((dayMap.get(`${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`) as any)?.bars||0),0);
  const exactGapDates=new Set((coverage?.minuteAudit||[]).filter((row:any)=>Number(row.missingCommonMinuteCount||0)>0||Number(row.missingSeriesCandles||0)>0).map((row:any)=>row.date));
  const monthComplete=monthDays.filter(d=>{const date=`${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;return (dayMap.get(date) as any)?.status==='complete'&&!exactGapDates.has(date);}).length;
  const percent=Math.round(monthComplete*100/dayCount);
  const ongoing=['queued','running'].includes(job?.status);
  const matchingYearBatch=Boolean(yearBatch&&yearBatch.year===year&&yearBatch.symbol===symbol&&yearBatch.cycle===cycle&&
    yearBatch.expiryStep===expiryStep&&yearBatch.offsetBelow===offsetBelow&&yearBatch.offsetAbove===offsetAbove);
  const yearBatchNeedsResume=Boolean(yearBatch?.months.some(item=>item.status==='pending'||item.status==='running'||item.status==='failed'||item.status==='partial'));
  const downloadPct=job?.total?Math.round(job.progress*100/job.total):0;
  const minuteAudit:any[]=coverage?.minuteAudit||[];
  const regularSessionCount=minuteAudit.filter(row=>row.kind==='regular').length;
  const specialSessionCount=minuteAudit.filter(row=>row.kind==='special').length;
  const missingCommonMinutes=minuteAudit.reduce((n,row)=>n+Number(row.missingCommonMinuteCount||0),0);
  const missingSeriesCandles=minuteAudit.reduce((n,row)=>n+Number(row.missingSeriesCandles||0),0);
  const sessionsWithGaps=minuteAudit.filter(row=>row.missingCommonMinuteCount>0||row.missingSeriesCandles>0).length;

  return <main className="mx-auto max-w-7xl space-y-5 text-slate-100">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[.18em] text-cyan-300">Admin · market data</p><h1 className="mt-1 text-2xl font-bold">Index options database</h1><p className="mt-1 max-w-3xl text-sm text-slate-400">Inspect stored coverage, find gaps, download one month at a time, then archive selected database ranges.</p></div><button onClick={()=>void refresh()} disabled={busy} className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-700 px-3 text-sm font-semibold hover:bg-slate-800 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${busy?'animate-spin':''}`}/>Refresh</button></header>

    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 lg:p-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-7">
        <label className="text-xs font-semibold text-slate-400">Index<select value={symbol} onChange={e=>setSymbol(e.target.value)} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white">{SYMBOLS.map(v=><option key={v}>{v}</option>)}</select></label>
        <label className="text-xs font-semibold text-slate-400">Year<select value={year} onChange={e=>setYear(Number(e.target.value))} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white">{Array.from({length:Number(now.slice(0,4))-2016},(_,i)=>Number(now.slice(0,4))-i).map(y=><option key={y}>{y}</option>)}</select></label>
        <label className="text-xs font-semibold text-slate-400">Expiry cycle<select value={cycle} onChange={e=>setCycle(e.target.value as typeof cycle)} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"><option value="WEEKLY">Weekly</option><option value="MONTHLY">Monthly</option></select></label>
        <label className="text-xs font-semibold text-slate-400">Expiry selection<select value={expiryStep} onChange={e=>setExpiryStep(Number(e.target.value) as 0|1)} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"><option value={0}>Nearest per session</option><option value={1}>Next per session</option></select></label>
        <div className="flex flex-col justify-end text-xs text-slate-400"><span>Database resolution</span><strong className="mt-1 flex h-10 items-center rounded-lg border border-cyan-900 bg-cyan-950/40 px-3 text-sm text-cyan-200">1 minute · canonical</strong></div>
        <label className="text-xs font-semibold text-slate-400">Strikes below ATM<input type="number" min="0" max="10" value={offsetBelow} onChange={e=>setOffsetBelow(Math.max(0,Math.min(10,Number(e.target.value)||0)))} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label>
        <label className="text-xs font-semibold text-slate-400">Strikes above ATM<input type="number" min="0" max="10" value={offsetAbove} onChange={e=>setOffsetAbove(Math.max(0,Math.min(10,Number(e.target.value)||0)))} className="mt-1 h-10 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-white"/></label>
      </div>
      <p className="mt-3 rounded-lg border border-indigo-900/70 bg-indigo-950/30 p-3 text-xs text-indigo-100">Weekly mode keeps the nearest/next weekly window and uses the month-end contract when it fills that window (27 October 2026 is the NIFTY month-end expiry). After that expiry it resumes the next weekly contract. Monthly mode collects month-end expiries only.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-400"><span className="rounded-full border border-cyan-900 bg-cyan-950/50 px-3 py-1 text-cyan-200">Target: {offsetBelow+offsetAbove+1} offsets × CE/PE = {(offsetBelow+offsetAbove+1)*2} series/day · ATM ±10 max</span><span className="rounded-full border border-amber-900 bg-amber-950/40 px-3 py-1 text-amber-200">Dhan rolling data supports ATM ±10; this workspace tracks that scope.</span></div>
    </section>

    <section className="rounded-2xl border border-cyan-900/70 bg-cyan-950/20 p-4 lg:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-xs font-bold uppercase tracking-[.15em] text-cyan-300">Sequential year download</p><h2 className="mt-1 text-lg font-bold">{symbol} options · {year}</h2><p className="mt-1 max-w-3xl text-xs text-slate-300">Processes January through December as separate persistent monthly jobs. Each month checks SQLite first, runs provider feasibility, retries transient errors once, verifies stored timestamps, and continues past coverage gaps. Progress is saved in this browser so you can resume after a page refresh.</p><p className="mt-1 text-[11px] text-slate-400">Scope: {cycle.toLowerCase()} / {expiryStep?'next':'nearest'} expiry, ATM −{offsetBelow} to +{offsetAbove}, CE + PE. A failing Dhan token or network pauses the batch to avoid repeating a feed outage.</p></div>
        <div className="flex flex-wrap gap-2">
          <button onClick={()=>void runYearDownload(false)} disabled={yearBatchBusy||ongoing||busy||Boolean(operation)} className="inline-flex h-10 items-center gap-2 rounded-lg bg-cyan-400 px-4 text-sm font-bold text-slate-950 disabled:opacity-45"><Download className="h-4 w-4"/>{yearBatchBusy?'Running monthly jobs…':`Download full ${year}`}</button>
          {yearBatch&&matchingYearBatch&&yearBatchNeedsResume&&<button onClick={()=>void runYearDownload(true)} disabled={yearBatchBusy||ongoing||busy||Boolean(operation)} className="h-10 rounded-lg border border-cyan-700 px-4 text-sm font-bold text-cyan-100 disabled:opacity-45">Resume saved batch ({yearBatch.year})</button>}
        </div>
      </div>
      {yearBatch&&<div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3"><div className="flex flex-wrap justify-between gap-2 text-xs"><strong>{yearBatch.symbol} {yearBatch.year} batch · {yearBatch.status}</strong><span>{yearBatch.months.filter(item=>item.status==='complete'||item.status==='skipped').length}/12 fully covered · {yearBatch.months.filter(item=>item.status==='partial').length} partial · {yearBatch.months.filter(item=>item.status==='failed').length} blocked</span></div><div className="mt-2 grid grid-cols-3 gap-1 sm:grid-cols-6 lg:grid-cols-12">{yearBatch.months.map(item=><div key={item.month} title={item.error||`${months[item.month]}: ${item.status}`} className={`rounded px-2 py-1 text-center text-[10px] ${item.status==='complete'||item.status==='skipped'?'bg-emerald-950 text-emerald-200':item.status==='running'?'bg-cyan-900 text-cyan-100':item.status==='partial'?'bg-amber-950 text-amber-200':item.status==='failed'?'bg-rose-950 text-rose-200':'bg-slate-800 text-slate-400'}`}>{months[item.month].slice(0,3)} · {item.status}</div>)}</div><p className="mt-2 text-[11px] text-slate-500">Partial months retain genuine rows and exact gaps in SQLite; they are not labeled full coverage. Resume retries partial/blocked months and continues pending months.</p></div>}
    </section>

    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4"><div className="text-xs text-slate-400">Stored bars · {symbol}</div><strong className="mt-1 block text-2xl tabular-nums">{Number(coverage?.database?.bars||0).toLocaleString()}</strong><span className="text-[11px] text-slate-500">Selected interval</span></div>
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4"><div className="text-xs text-slate-400">Calendar full-series days</div><strong className="mt-1 block text-2xl tabular-nums">{monthComplete}<span className="text-sm text-slate-500"> / {dayCount}</span></strong><span className="text-[11px] text-slate-500">{percent}% of calendar days in selected month</span></div>
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4"><div className="text-xs text-slate-400">Data range in database</div><strong className="mt-1 block text-sm">{coverage?.database?.firstTime?.slice(0,10)||'No rows'}{coverage?.database?.lastTime?` → ${coverage.database.lastTime.slice(0,10)}`:''}</strong><span className="text-[11px] text-slate-500">Current index and interval</span></div>
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4"><div className="text-xs text-slate-400">Data health</div><strong className={`mt-1 flex items-center gap-1.5 text-sm ${coverage?.database?.quickCheck==='ok'&&!coverage?.database?.invalidRows?'text-emerald-300':'text-amber-300'}`}>{coverage?.database?.quickCheck==='ok'&&!coverage?.database?.invalidRows?<ShieldCheck className="h-4 w-4"/>:<TriangleAlert className="h-4 w-4"/>}{coverage?.database?.quickCheck==='ok'?'SQLite readable':'Check required'} · {Number(coverage?.database?.invalidRows||0)} invalid</strong><span className="text-[11px] text-slate-500">Conflicts this month: {Number(coverage?.database?.conflictsInRange||0).toLocaleString()}</span></div>
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4"><div className="text-xs text-slate-400">Source & identity checks</div><strong className="mt-1 block text-sm">{Number(coverage?.database?.sources||0)} sources · {Number(coverage?.database?.jobs||0)} jobs</strong><span className="text-[11px] text-slate-500">Unresolved rolling/expiry rows: {Number(coverage?.database?.unresolvedRows||0).toLocaleString()}</span><span className="mt-1 block text-[11px] text-amber-200">Rows ignored for an expiry-label mismatch: {Number(coverage?.rowsExcludedForExpiryMismatch||0).toLocaleString()}</span><span className="mt-1 block text-[11px] text-amber-200">Provider retry ledger: {Number(coverage?.unresolvedGapCount||0).toLocaleString()} unresolved timestamps</span></div>
    </section>

    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 lg:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-[.15em] text-cyan-300">Coverage calendar</p><h2 className="mt-1 text-lg font-bold">{months[month]} {year} · {symbol}</h2><p className="mt-1 text-xs text-slate-400">Click a start date, then an end date to select a range. Use “Select month” for monthly collection chunks.</p><p className="mt-1 text-[11px] text-slate-500">The minute analyzer uses the exchange schedule for regular and special sessions; a series-presence count alone does not prove candle completeness.</p></div><div className="flex items-center gap-2"><button aria-label="Previous month" onClick={()=>moveMonth(-1)} className="rounded-lg border border-slate-700 p-2 hover:bg-slate-800"><ChevronLeft className="h-4 w-4"/></button><select aria-label="Month" value={month} onChange={e=>setMonth(Number(e.target.value))} className="h-9 rounded-lg border border-slate-700 bg-slate-950 px-2 text-sm">{months.map((m,i)=><option key={m} value={i}>{m}</option>)}</select><button aria-label="Next month" onClick={()=>moveMonth(1)} disabled={year===Number(now.slice(0,4))&&month===Number(now.slice(5,7))-1} className="rounded-lg border border-slate-700 p-2 hover:bg-slate-800 disabled:opacity-40"><ChevronRight className="h-4 w-4"/></button><button onClick={selectMonth} className="h-9 rounded-lg border border-cyan-800 px-3 text-xs font-bold text-cyan-200 hover:bg-cyan-950/50">Select month</button></div></div>
      <div className="mt-4 grid grid-cols-7 gap-1.5 text-center text-[10px] font-semibold uppercase tracking-wide text-slate-500">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=><div key={d}>{d}</div>)}</div>
      <div className="mt-2 grid grid-cols-7 gap-1.5">{Array.from({length:firstOffset},(_,i)=><div key={`blank-${i}`} className="min-h-[66px] rounded-lg bg-slate-950/40"/>)}{monthDays.map(d=>{
        const date=`${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;const info:any=dayMap.get(date);const session=coverage?.calendarDays?.find((item:any)=>item.date===date);const holiday=session?.kind==='holiday'?{name:session.label}:null;const special=session?.kind==='special';const calendarUnknown=session?.kind==='calendar-unknown';const weekday=new Date(Date.UTC(year,month,d)).getUTCDay();const weekend=weekday===0||weekday===6;const isFuture=date>now;const audit=minuteAudit.find(row=>row.date===date);const sessionGap=Number(audit?.missingCommonMinuteCount||0)>0||Number(audit?.missingSeriesCandles||0)>0;const cycleUnavailable=cycleUnavailableDates.includes(date);const full=!cycleUnavailable&&info?.status==='complete'&&!sessionGap;const partial=!cycleUnavailable&&((Boolean(info)&&!full)||sessionGap);const chosen=selected(date);const missingCandles=Number(audit?.missingSeriesCandles||0);const commonGaps=Number(audit?.missingCommonMinuteCount||0);const gapSummary=`${missingCandles} candle${missingCandles===1?'':'s'} missing${commonGaps?`; ${commonGaps} common minute gaps`:''}`;
        return <button type="button" key={date} onClick={()=>setCellRange(date)} disabled={isFuture} aria-pressed={chosen} title={`${date}: ${info?`${info.series}/${coverage?.expectedSeries} series · ${Number(info.bars).toLocaleString()} rows · ${info.expiries} expiries`:holiday?`Exchange holiday: ${holiday.name}`:special?`${session.label} · ${session.expectedMinutes} expected minutes`:calendarUnknown?'Exchange calendar unavailable':cycleUnavailable?'No weekly index-option contract was listed for this date':weekend?'Weekend':isFuture?'Future date':'No stored rows'}`} className={`min-h-[66px] rounded-lg border p-1.5 text-left transition focus:outline-none focus:ring-2 focus:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-35 ${chosen?'border-cyan-300 ring-1 ring-cyan-400/70 ':''}${full?'border-emerald-800 bg-emerald-950/60 hover:bg-emerald-900/70':partial?'border-amber-800 bg-amber-950/50 hover:bg-amber-900/70':holiday?'border-sky-700 bg-sky-950/55 hover:bg-sky-900/60':special?'border-cyan-700 bg-cyan-950/40 hover:bg-cyan-900/50':calendarUnknown?'border-amber-900 border-dashed bg-slate-950/60':cycleUnavailable?'border-slate-600 bg-slate-800/70':weekend?'border-slate-700 bg-slate-800/75 hover:bg-slate-700/80':isFuture?'border-slate-900 bg-slate-950/30':'border-slate-800 bg-slate-950/70 hover:bg-slate-800'}`}>
          <span className="flex items-center justify-between text-xs font-bold text-slate-200"><span>{d}</span>{full?<span aria-hidden="true" className="text-emerald-300">✓</span>:partial?<span aria-hidden="true" className="text-amber-300">◐</span>:<span aria-hidden="true" className="text-slate-600">·</span>}</span>
          <span className={`mt-2 block truncate text-[10px] tabular-nums ${holiday?'text-sky-200':special?'text-cyan-200':calendarUnknown?'text-amber-200':cycleUnavailable?'text-slate-300':weekend?'text-slate-300':'text-slate-400'}`}>{holiday?holiday.name:special?`${session.label} · ${sessionGap?gapSummary:`${audit?.expectedMinutes||session.expectedMinutes} min expected`}`:calendarUnknown?'Calendar unavailable':cycleUnavailable?'No weekly contracts':weekend?'Weekend':sessionGap?gapSummary:info?`${info.series}/${coverage?.expectedSeries} series`:'No rows'}</span><span className="block truncate text-[9px] tabular-nums text-slate-500">{info?`${Number(info.bars).toLocaleString()} bars`:''}</span>
        </button>;
      })}</div>
      <div className="mt-3 flex flex-wrap items-center gap-4 text-[11px] text-slate-400"><span><b className="mr-1 text-emerald-300">✓</b>All requested series recorded</span><span><b className="mr-1 text-amber-300">◐</b>Some requested series recorded</span><span><b className="mr-1 text-slate-500">·</b>No rows recorded</span><span>Cell text includes series count and actual bars; color is supplementary.</span></div>
      <p className="mt-3 text-[11px] text-slate-400"><span className="text-sky-300">Blue marks an exchange holiday</span> · <span className="text-cyan-300">cyan marks a special session</span> · <span className="text-amber-200">dashed amber means the exchange calendar is unverified</span>. NSE holidays are covered for 2021–2026; SENSEX also applies the verified June 2023 BSE holiday adjustment.</p>
      {cycleUnavailableDates.length>0&&<p role="status" className="mt-2 rounded-lg border border-slate-700 bg-slate-800/50 p-3 text-xs text-slate-200">Weekly index options were discontinued for {symbol} after their last listed expiry. These dates are marked ?No weekly contracts? and excluded from missing-candle checks; choose monthly expiry to collect later sessions.</p>}
      {calendarUnknownDates.length>0&&<p role="status" className="mt-2 rounded-lg border border-amber-800 bg-amber-950/30 p-3 text-xs text-amber-100">Exchange calendar unavailable for {calendarUnknownDates.slice(0,8).join(', ')}{calendarUnknownDates.length>8?'…':''}. Missing-data checks and provider downloads are blocked for these dates until the session calendar is verified.</p>}
      <div className="mt-4 grid gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-4 lg:grid-cols-[1fr_auto_auto] lg:items-end">
        <div><p className="text-xs font-semibold text-slate-300">Selected range · {selectedDays} calendar days{rangeAnchor?' · choose an end date':''}</p><div className="mt-2 flex flex-wrap gap-3"><label className="text-[11px] text-slate-500">From<input type="date" value={rangeStart} max={now} onChange={e=>{setRangeAnchor(null);setRangeStart(e.target.value);}} className="mt-1 block h-9 rounded-lg border border-slate-700 bg-slate-900 px-2 text-sm text-white"/></label><label className="text-[11px] text-slate-500">To<input type="date" value={rangeEnd} max={now} onChange={e=>{setRangeAnchor(null);setRangeEnd(e.target.value);}} className="mt-1 block h-9 rounded-lg border border-slate-700 bg-slate-900 px-2 text-sm text-white"/></label></div></div>
        <button onClick={()=>void beginDownload()} disabled={Boolean(operation)||busy||rangeStart>rangeEnd||!rangeStart||!rangeEnd||rangeStart.slice(0,7)!==rangeEnd.slice(0,7)} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 text-sm font-bold text-slate-950 disabled:opacity-45"><Download className="h-4 w-4"/>{operation==='download'?'Starting…':'Fetch missing into database'}</button>
        <button onClick={()=>void beginArchive()} disabled={Boolean(operation)||rangeStart>rangeEnd||!rangeStart||!rangeEnd} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-indigo-700 px-4 text-sm font-bold text-indigo-200 hover:bg-indigo-950/50 disabled:opacity-45"><Archive className="h-4 w-4"/>{operation==='archive'?'Preparing…':'Create ZIP from database'}</button>
        <button onClick={()=>void deleteSelectedData()} disabled={Boolean(operation)||busy||rangeStart>rangeEnd||!rangeStart||!rangeEnd} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-rose-700 px-4 text-sm font-bold text-rose-200 hover:bg-rose-950/40 disabled:opacity-45"><Trash2 className="h-4 w-4"/>Delete selected database data</button>
      </div>
      <p className="mt-2 text-xs text-slate-400">Fetch checks SQLite coverage and adds missing one-minute rows. Create ZIP reads stored rows only and never contacts Dhan.</p>
      <p className="mt-3 text-xs text-slate-500">Each fetch checks provider eligibility, then persists one server-side job. Weekly and monthly cycles are fetched separately; each rolls to the next expiry in that cycle after expiry day. Dhan rolling history is available for approximately the latest five years; provider gaps or incomplete responses remain visible and are never filled with generated candles.</p>
    {minuteAudit.length>0&&<details className={`rounded-xl border p-3 ${(missingCommonMinutes||missingSeriesCandles)?'border-amber-800 bg-amber-950/30':'border-emerald-900 bg-emerald-950/20'}`}><summary className="cursor-pointer text-sm font-bold">Minute completeness analyzer ({sessionsWithGaps} sessions, {missingCommonMinutes} common gaps)</summary><div className="pt-3"><p className="mt-1 text-sm text-slate-300">Checks {regularSessionCount} regular sessions and {specialSessionCount} special sessions using the effective-dated exchange F&amp;O timetable, across the selected {offsetBelow+offsetAbove+1} offsets and CE/PE.</p><p className="mt-2 text-sm">{sessionsWithGaps} of {minuteAudit.length} sessions have {missingCommonMinutes} timestamps absent across every selected series and {missingSeriesCandles} expected series candles missing overall. It also found {minuteAudit.reduce((n,row)=>n+Number(row.unresolvedSeriesRows||0),0).toLocaleString()} stored rows without a verified exact-contract identity.</p>{minuteAudit.filter(row=>row.missingCommonMinuteCount>0||row.missingSeriesCandles>0||row.unresolvedSeriesRows>0).map(row=><details key={row.date} className="mt-2 text-xs text-amber-200"><summary className="cursor-pointer">{row.date} ? {row.kind} ? {row.expectedMinutes} expected minutes: {row.missingCommonMinuteCount} common gaps; {row.partialMinuteCount} partial minutes; {row.missingSeriesCandles} missing series candles; {Number(row.unresolvedSeriesRows||0)} unresolved rows</summary><p className="mt-1">Common gaps: {row.missingCommonTimes.join(', ')||'none'}</p><p>Partial minutes: {row.partialTimes.join(', ')||'none'}</p>{(row.missingBySeries||[]).length>0&&<details className="mt-2 rounded border border-amber-900/70 p-2"><summary>Exact missing series and timestamps ({row.missingSeriesCandles})</summary><div className="mt-2 grid gap-1 sm:grid-cols-2">{row.missingBySeries.map((gap:any)=><div key={gap.series} className="rounded bg-slate-950/50 p-2"><strong>{gap.series}</strong> ? {gap.missingCount} missing<p className="mt-1 break-words text-slate-400">{gap.missingTimes.join(', ')}</p>{gap.reportedGapCount>0&&<p className="mt-1 text-amber-200">Provider attempts recorded for {gap.reportedGapCount} timestamps; maximum retries: {gap.maxAttempts}. Last attempt: {gap.lastAttemptAt?new Date(gap.lastAttemptAt).toLocaleString():'unknown'}. {gap.reasons}</p>}</div>)}</div></details>}</details>)}</div></details>}
    </section>

    {(job||notice||error)&&<section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4" aria-live="polite"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-bold">{job?.phase||'Database job'}</h2><span className="text-xs text-slate-400">{job?.status||operation||''}</span></div>{ongoing&&<><div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-800" role="progressbar" aria-label="Options database job progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={downloadPct}><div className="h-full bg-cyan-400 transition-all" style={{width:`${Math.max(2,downloadPct)}%`}}/></div><p className="mt-2 text-xs text-slate-400">{Number(job.progress||0).toLocaleString()} / {Number(job.total||0).toLocaleString()} {job.params?.databaseOnly===true?'verified series chunks':'archive units'} · {job.estimatedRemainingMs==null?'Estimating…':`${formatEta(job.estimatedRemainingMs)} remaining`}</p>{job.params?.databaseOnly===true&&<p className="text-[11px] text-slate-500">A series chunk counts complete only after its SQLite timestamps pass verification. Failed or partial responses remain retryable.</p>}<button onClick={async()=>{await fetch(`/api/admin/market-data/export-jobs/${encodeURIComponent(jobId)}/cancel`,{method:'POST',credentials:'same-origin'});setNotice('Cancellation requested. Completed rows remain stored.');}} className="mt-2 rounded-lg border border-slate-700 px-3 py-1.5 text-xs">Cancel job</button></>}{job?.status==='complete'&&job?.params?.databaseOnly!==true&&<button onClick={downloadArchive} className="mt-3 inline-flex items-center gap-2 rounded-lg bg-indigo-500 px-3 py-2 text-xs font-bold"><Archive className="h-4 w-4"/>Download ZIP archive</button>}{job?.error&&<p className="mt-2 text-xs text-amber-200">{job.error}</p>}{notice&&<p className="mt-2 text-xs text-slate-400">{notice}</p>}{error&&<p role="alert" className="mt-2 text-xs text-rose-300">{error}</p>}</section>}
  </main>;
};
