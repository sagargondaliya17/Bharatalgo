import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateTestDataDirectory } from './testDataDirectory';
import { deleteBrokerCredentials, getBrokerConnectionStatus, getDhanCredentials, saveDhanCredentials } from './brokerCredentialStore';

const key = 'a'.repeat(64);

test('broker credentials are encrypted at rest, account-scoped, and never included in public status', () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-broker-credentials-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  try {
    process.chdir(tempDirectory);
    const accessToken = 'secret-access-token-never-returned-to-browser';
    const status = saveDhanCredentials('usr_a', { clientId: '123456789', accessToken }, key);
    assert.equal(status.credentialsStored, true);
    assert.equal(status.clientIdMasked, '••••6789');
    assert.equal(JSON.stringify(status).includes(accessToken), false);
    const databaseBytes = fs.readFileSync(path.join(tempDirectory, 'data', 'broker_connections.sqlite'));
    assert.equal(databaseBytes.includes(Buffer.from(accessToken)), false);
    assert.deepEqual(getDhanCredentials('usr_a', key), { clientId: '123456789', accessToken });
    assert.equal(getDhanCredentials('usr_b', key), null);
    assert.equal(getBrokerConnectionStatus('usr_a').isConnected, true);
    assert.equal(deleteBrokerCredentials('usr_a'), true);
    assert.equal(getDhanCredentials('usr_a', key), null);
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});

test('expired tokens and key rotation fail closed', () => {
  const originalCwd = process.cwd();
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'algotrade-broker-token-expiry-'));
  const restoreDataDirectory = isolateTestDataDirectory(tempDirectory);
  try {
    process.chdir(tempDirectory);
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    saveDhanCredentials('usr_a', { clientId: '123456789', accessToken: 'another-secret-access-token', tokenExpiresAt: expiresAt }, key);
    assert.equal(getBrokerConnectionStatus('usr_a', Date.parse(expiresAt) + 1).tokenExpired, true);
    assert.throws(() => getDhanCredentials('usr_a', 'b'.repeat(64)), /could not be decrypted/);
    assert.throws(() => saveDhanCredentials('usr_b', { clientId: '123456789', accessToken: 'short' }, key), /token format/);
    assert.throws(() => saveDhanCredentials('usr_b', { clientId: '123456789', accessToken: 'valid-long-access-token-value' }), /BROKER_CREDENTIALS_ENCRYPTION_KEY/);
  } finally {
    restoreDataDirectory();
    process.chdir(originalCwd);
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});
