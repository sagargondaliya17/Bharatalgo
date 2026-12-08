import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { millisecondsUntilDailyLogPrune } from './operationalLogRetention';

const DAY_MS=24*60*60*1000;

test('nightly retention expires old terminal history while preserving active jobs and task rows',()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'operational-retention-'));
  const childScript=[
    "import { DatabaseSync } from 'node:sqlite';",
    "import { getDataFilePath } from './src/core/dataDirectory.ts';",
    "import { pruneOperationalLogs } from './src/core/operationalLogRetention.ts';",
    "const now=Date.parse('2026-11-30T12:00:00.000Z'),old=now-2*24*60*60*1000;",
    "const tasks=new DatabaseSync(getDataFilePath('dhan_historical_options.sqlite'));",
    "tasks.exec(\"CREATE TABLE dhan_option_download_tasks(job_id TEXT NOT NULL,task_key TEXT NOT NULL,status TEXT NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(job_id,task_key));\");",
    "tasks.exec(\"INSERT INTO dhan_option_download_tasks(job_id,task_key,status,updated_at) VALUES ('job','running','running',\"+old+\"),('job','pending','pending',\"+old+\"),('job','complete','complete',\"+old+\"),('job','failed','failed',\"+old+\");\");",
    "tasks.close();",
    "const jobs=new DatabaseSync(getDataFilePath('admin_export_jobs.sqlite'));",
    "jobs.exec('CREATE TABLE admin_export_jobs(id TEXT PRIMARY KEY,status TEXT NOT NULL,updated_at INTEGER NOT NULL);');",
    "jobs.exec(\"INSERT INTO admin_export_jobs(id,status,updated_at) VALUES ('queued','queued',\"+old+\"),('running','running',\"+old+\"),('downloading','downloading',\"+old+\"),('complete','complete',\"+old+\"),('failed','failed',\"+old+\"),('downloaded','downloaded',\"+old+\"),('cancelled','cancelled',\"+old+\");\");",
    "jobs.close();",
    "pruneOperationalLogs(now);",
    "const taskDb=new DatabaseSync(getDataFilePath('dhan_historical_options.sqlite'));",
    "const taskRows=taskDb.prepare('SELECT task_key,status FROM dhan_option_download_tasks ORDER BY task_key').all(); taskDb.close();",
    "const jobDb=new DatabaseSync(getDataFilePath('admin_export_jobs.sqlite'));",
    "const jobRows=jobDb.prepare('SELECT id,status FROM admin_export_jobs ORDER BY id').all(); jobDb.close();",
    "console.log(JSON.stringify({taskRows,jobRows}));",
  ].join('\n');
  try{
    const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',childScript],{
      cwd:process.cwd(),encoding:'utf8',env:{...process.env,ALGOTRADE_DATA_DIR:path.join(temp,'data')},
    });
    assert.equal(child.status,0,child.stderr||'retention verification subprocess failed');
    const result=JSON.parse(child.stdout.trim());
    assert.deepEqual(result.taskRows,[{task_key:'pending',status:'pending'},{task_key:'running',status:'running'}]);
    assert.deepEqual(result.jobRows,[{id:'downloading',status:'downloading'},{id:'queued',status:'queued'},{id:'running',status:'running'}]);
  }finally{fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
});

test('daily pruning timer targets 01:00 Asia/Kolkata and rolls to the next day at 01:00',()=>{
  const justBefore=Date.parse('2026-11-30T19:29:59.999Z');
  const atOneAm=Date.parse('2026-11-30T19:30:00.000Z');
  assert.equal(millisecondsUntilDailyLogPrune(justBefore),1);
  assert.equal(millisecondsUntilDailyLogPrune(atOneAm),DAY_MS);
});
