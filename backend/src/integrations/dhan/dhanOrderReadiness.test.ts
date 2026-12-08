import test from 'node:test';
import assert from 'node:assert/strict';
import { assessDhanOrderIpReadiness } from './dhanOrderReadiness';

test('Dhan order IP readiness matches a server IPv4 address with either read-only whitelisted slot', () => {
  const result = assessDhanOrderIpReadiness('203.0.113.7', { primaryIP: '203.0.113.8', secondaryIP: '203.0.113.7' });
  assert.equal(result.ready, true);
  assert.equal(result.matchesWhitelistedIp, true);
  assert.equal(result.brokerPrimaryConfigured, true);
  assert.equal(result.brokerSecondaryConfigured, true);
  assert.equal(JSON.stringify(result).includes('203.0.113'), false);
});

test('Dhan order IP readiness canonicalizes equivalent IPv6 forms and wrapped response payloads', () => {
  const result = assessDhanOrderIpReadiness('2001:db8::1', {
    data: { primaryIP: '2001:0db8:0000:0000:0000:0000:0000:0001', secondaryIP: '' },
  });
  assert.equal(result.ready, true);
  assert.equal(result.matchesWhitelistedIp, true);
});

test('Dhan order IP readiness fails closed when the server address is missing or invalid', () => {
  const missing = assessDhanOrderIpReadiness(undefined, { primaryIP: '203.0.113.7' });
  assert.equal(missing.ready, false);
  assert.equal(missing.sourceConfigured, false);
  assert.match(missing.reason || '', /DHAN_ORDER_SOURCE_IP/);

  const invalid = assessDhanOrderIpReadiness('not-an-ip', { primaryIP: '203.0.113.7' });
  assert.equal(invalid.ready, false);
  assert.equal(invalid.sourceIpValid, false);
});

test('Dhan order IP readiness fails closed when no broker static IP matches', () => {
  const result = assessDhanOrderIpReadiness('203.0.113.7', { primaryIP: '203.0.113.8', secondaryIP: 'not-an-ip' });
  assert.equal(result.ready, false);
  assert.equal(result.matchesWhitelistedIp, false);
  assert.match(result.reason || '', /does not match/);
});
