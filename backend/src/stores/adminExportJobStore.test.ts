import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { createExportJob, createOrReuseActiveExportJob, getExportJob, listRecoverableExportJobs, updateExportJob } from './adminExportJobStore';

test('admin export jobs survive page/process reloads and cancelled jobs can be requeued', () => {
  const priorCwd = process.cwd(); const temp = fs.mkdtempSync(path.join(os.tmpdir(),'admin-export-job-'));
  const restoreDataDirectory = isolateTestDataDirectory(temp);
  try {
    process.chdir(temp);
    const created = createExportJob('admin-1',{ source:'DHAN_NIFTY_OPTIONS',symbol:'NIFTY',offsets:[-20,20] });
    updateExportJob(created.id,'admin-1',{ status:'running',phase:'Downloading',progress:4,total:10,updatedAt:Date.now() });
    const afterReload = getExportJob(created.id,'admin-1');
    assert.equal(afterReload?.status,'running');
    assert.equal(afterReload?.progress,4);
    assert.equal(listRecoverableExportJobs().some(job => job.id === created.id),true);
    updateExportJob(created.id,'admin-1',{ status:'cancelled',phase:'Cancelled',updatedAt:Date.now() });
    assert.equal(listRecoverableExportJobs().some(job => job.id === created.id),false);
    updateExportJob(created.id,'admin-1',{ status:'queued',phase:'Resume',updatedAt:Date.now() });
    assert.equal(listRecoverableExportJobs().some(job => job.id === created.id),true);
    assert.deepEqual(getExportJob(created.id,'admin-1')?.params.offsets,[-20,20]);
  } finally { restoreDataDirectory(); process.chdir(priorCwd); fs.rmSync(temp,{recursive:true,force:true}); }
});

test('identical active historical exports are reused per account and completed requests can be rerun', () => {
  const priorCwd = process.cwd(); const temp = fs.mkdtempSync(path.join(os.tmpdir(),'admin-export-dedupe-'));
  const restoreDataDirectory = isolateTestDataDirectory(temp);
  try {
    process.chdir(temp);
    const first = createOrReuseActiveExportJob('admin-1', { source:'DHAN_INDEX_OPTIONS', symbol:'NIFTY', request:{ offsets:[-1,0,1], cycle:'WEEKLY' } });
    const duplicate = createOrReuseActiveExportJob('admin-1', { request:{ cycle:'WEEKLY', offsets:[-1,0,1] }, symbol:'NIFTY', source:'DHAN_INDEX_OPTIONS' });
    assert.equal(first.reused, false);
    assert.equal(duplicate.reused, true);
    assert.equal(duplicate.job.id, first.job.id);
    const otherOwner = createOrReuseActiveExportJob('admin-2', { source:'DHAN_INDEX_OPTIONS', symbol:'NIFTY', request:{ offsets:[-1,0,1], cycle:'WEEKLY' } });
    assert.equal(otherOwner.reused, false);
    updateExportJob(first.job.id, 'admin-1', { status:'complete', phase:'Done', updatedAt:Date.now() });
    const rerun = createOrReuseActiveExportJob('admin-1', { source:'DHAN_INDEX_OPTIONS', symbol:'NIFTY', request:{ offsets:[-1,0,1], cycle:'WEEKLY' } });
    assert.equal(rerun.reused, false);
    assert.notEqual(rerun.job.id, first.job.id);
  } finally { restoreDataDirectory(); process.chdir(priorCwd); fs.rmSync(temp,{recursive:true,force:true}); }
});
