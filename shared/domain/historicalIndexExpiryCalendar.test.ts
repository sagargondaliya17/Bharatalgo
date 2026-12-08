import test from 'node:test';
import assert from 'node:assert/strict';
import { dhanRollingContractIdentity, isVerifiedDhanRollingContractIdentity, resolveNseIndexOptionExpiry } from './historicalIndexExpiryCalendar';

test('NIFTY rolling weekly and monthly expiry resolve to the holiday-adjusted concrete contract',()=>{
  assert.equal(resolveNseIndexOptionExpiry('2026-11-02','NIFTY','WEEKLY',0)?.expiryDate,'2026-11-03');
  assert.deepEqual(resolveNseIndexOptionExpiry('2026-11-05','NIFTY','WEEKLY',0),
    {expiryDate:'2026-11-09',source:'NSE_CALENDAR_INFERENCE_V1:NIFTY:WEEKLY:0:2026-11-09',providerCycle:'WEEKLY',providerExpiryCode:1,evidenceLevel:'exchange-calendar-inference'});
  assert.equal(resolveNseIndexOptionExpiry('2026-11-05','NIFTY','WEEKLY',1)?.expiryDate,'2026-11-17');
  assert.equal(resolveNseIndexOptionExpiry('2026-11-05','NIFTY','WEEKLY',1)?.providerExpiryCode,2);
  assert.equal(resolveNseIndexOptionExpiry('2026-11-05','NIFTY','MONTHLY',0)?.expiryDate,'2026-11-23');
  assert.equal(resolveNseIndexOptionExpiry('2026-11-05','NIFTY','MONTHLY',1)?.expiryDate,'2026-12-29');
  assert.equal(resolveNseIndexOptionExpiry('2026-11-23','NIFTY','WEEKLY',0)?.expiryDate,'2026-11-23',
    'the month-end contract occupies the nearest weekly rolling window');
  assert.equal(resolveNseIndexOptionExpiry('2026-11-23','NIFTY','WEEKLY',0)?.providerCycle,'MONTHLY');
  assert.equal(resolveNseIndexOptionExpiry('2026-11-23','NIFTY','WEEKLY',1)?.expiryDate,'2026-12-01');
  assert.equal(resolveNseIndexOptionExpiry('2026-11-23','NIFTY','WEEKLY',1)?.providerExpiryCode,2,
    'Dhan WEEK code 1 is occupied by the expiring month-end contract on Nov 23');
  assert.equal(resolveNseIndexOptionExpiry('2026-10-21','NIFTY','WEEKLY',0)?.expiryDate,'2026-10-27');
  assert.equal(resolveNseIndexOptionExpiry('2026-10-21','NIFTY','WEEKLY',0)?.providerCycle,'MONTHLY');
  assert.equal(resolveNseIndexOptionExpiry('2026-10-21','NIFTY','WEEKLY',0)?.providerExpiryCode,1);
  assert.equal(resolveNseIndexOptionExpiry('2026-10-21','NIFTY','WEEKLY',1)?.expiryDate,'2026-11-03');
  assert.equal(resolveNseIndexOptionExpiry('2026-10-21','NIFTY','WEEKLY',1)?.providerCycle,'WEEKLY');
  assert.equal(resolveNseIndexOptionExpiry('2026-10-21','NIFTY','WEEKLY',1)?.providerExpiryCode,2,
    'Dhan WEEK code 1 is occupied by the Oct 27 monthly expiry');
  assert.equal(resolveNseIndexOptionExpiry('2026-10-21','NIFTY','MONTHLY',0)?.expiryDate,'2026-10-27');
  assert.equal(resolveNseIndexOptionExpiry('2026-10-28','NIFTY','MONTHLY',0)?.expiryDate,'2026-11-23');
});

test('monthly-only selections keep a concrete monthly provider identity after the expiry rolls',()=>{
  const resolved=resolveNseIndexOptionExpiry('2026-11-25','NIFTY','MONTHLY',0);
  assert.equal(resolved?.expiryDate,'2026-12-29');
  assert.equal(resolved?.providerCycle,'MONTHLY');
  assert.equal(resolved?.providerExpiryCode,1);
  const providerContractId=dhanRollingContractIdentity({sessionDate:'2026-11-25',symbol:'NIFTY',cycle:'MONTHLY',
    expiryStep:0,optionType:'CE',atmOffset:-2});
  assert.equal(providerContractId,
    'DHAN_ROLLING_CONTRACT_V1:NSE_CALENDAR_INFERENCE_V1:NIFTY:MONTHLY:0:2026-12-29:PROVIDER_MONTHLY_1:MONTHLY:0:CE:-2');
  assert.equal(isVerifiedDhanRollingContractIdentity({sessionDate:'2026-11-25',symbol:'NIFTY',cycle:'MONTHLY',
    expiryStep:0,optionType:'CE',atmOffset:-2,expiryDate:'2026-12-29',providerContractId}),true);
  assert.equal(isVerifiedDhanRollingContractIdentity({sessionDate:'2026-11-25',symbol:'NIFTY',cycle:'MONTHLY',
    expiryStep:0,optionType:'CE',atmOffset:-2,expiryDate:'2026-12-01',providerContractId}),false);
});

test('NIFTY keeps Thursday expiries through August 2025 and changes to Tuesday from September',()=>{
  assert.equal(resolveNseIndexOptionExpiry('2025-01-02','NIFTY','WEEKLY')?.expiryDate,'2025-01-02');
  assert.equal(resolveNseIndexOptionExpiry('2025-04-03','NIFTY','WEEKLY')?.expiryDate,'2025-04-03',
    'the proposed Monday revision was deferred and did not take effect');
  assert.equal(resolveNseIndexOptionExpiry('2025-04-10','NIFTY','WEEKLY')?.expiryDate,'2025-04-10');
  assert.equal(resolveNseIndexOptionExpiry('2025-08-28','NIFTY','WEEKLY')?.expiryDate,'2025-08-28');
  assert.equal(resolveNseIndexOptionExpiry('2025-09-02','NIFTY','WEEKLY')?.expiryDate,'2025-09-02');
  assert.equal(resolveNseIndexOptionExpiry('2025-09-02','NIFTY','MONTHLY')?.expiryDate,'2025-09-30');
});

test('NSE product expiry changes are applied by effective date',()=>{
  assert.equal(resolveNseIndexOptionExpiry('2024-02-02','BANKNIFTY','MONTHLY')?.expiryDate,'2024-02-29');
  assert.equal(resolveNseIndexOptionExpiry('2024-03-01','BANKNIFTY','MONTHLY')?.expiryDate,'2024-03-27');
  assert.equal(resolveNseIndexOptionExpiry('2025-01-02','BANKNIFTY','MONTHLY')?.expiryDate,'2025-01-30');
  assert.equal(resolveNseIndexOptionExpiry('2025-09-01','BANKNIFTY','MONTHLY')?.expiryDate,'2025-09-30');
  assert.equal(resolveNseIndexOptionExpiry('2024-12-02','FINNIFTY','MONTHLY')?.expiryDate,'2024-12-31');
  assert.equal(resolveNseIndexOptionExpiry('2025-01-02','FINNIFTY','MONTHLY')?.expiryDate,'2025-01-30');
  assert.equal(resolveNseIndexOptionExpiry('2023-04-24','MIDCPNIFTY','MONTHLY')?.expiryDate,'2023-04-25');
  assert.equal(resolveNseIndexOptionExpiry('2023-04-26','MIDCPNIFTY','MONTHLY')?.expiryDate,'2023-05-31');
  assert.equal(resolveNseIndexOptionExpiry('2023-04-24','MIDCPNIFTY','WEEKLY')?.expiryDate,'2023-04-26');
  assert.equal(resolveNseIndexOptionExpiry('2023-08-01','MIDCPNIFTY','MONTHLY')?.expiryDate,'2023-08-28');
  assert.equal(resolveNseIndexOptionExpiry('2023-08-16','MIDCPNIFTY','WEEKLY')?.expiryDate,'2023-08-16');
  assert.equal(resolveNseIndexOptionExpiry('2023-08-17','MIDCPNIFTY','WEEKLY')?.expiryDate,'2023-08-21');
});

test('NIFTY and BANKNIFTY long-dated expiry families use their own schedules',()=>{
  assert.equal(resolveNseIndexOptionExpiry('2024-09-02','NIFTY','QUARTERLY')?.expiryDate,'2024-09-26');
  assert.equal(resolveNseIndexOptionExpiry('2024-09-02','NIFTY','HALF_YEARLY')?.expiryDate,'2024-12-26');
  assert.equal(resolveNseIndexOptionExpiry('2025-09-02','NIFTY','QUARTERLY')?.expiryDate,'2025-09-30');
  assert.equal(resolveNseIndexOptionExpiry('2025-09-02','NIFTY','HALF_YEARLY')?.expiryDate,'2025-12-30');
  assert.equal(resolveNseIndexOptionExpiry('2025-06-02','BANKNIFTY','QUARTERLY')?.expiryDate,'2025-06-26');
  assert.equal(resolveNseIndexOptionExpiry('2025-09-02','BANKNIFTY','QUARTERLY')?.expiryDate,'2025-09-30');
  assert.equal(resolveNseIndexOptionExpiry('2026-11-05','BANKNIFTY','HALF_YEARLY'),null);
});

test('resolver stays silent outside verified product/exchange scope and after weekly discontinuation',()=>{
  assert.equal(resolveNseIndexOptionExpiry('2026-11-05','SENSEX','WEEKLY'),null);
  assert.equal(resolveNseIndexOptionExpiry('2017-04-03','NIFTY','MONTHLY'),null);
  assert.equal(resolveNseIndexOptionExpiry('2024-11-20','FINNIFTY','WEEKLY'),null);
  assert.equal(resolveNseIndexOptionExpiry('2024-11-19','FINNIFTY','WEEKLY',1),null);
  assert.equal(resolveNseIndexOptionExpiry('2027-01-05','NIFTY','WEEKLY'),null);
});
