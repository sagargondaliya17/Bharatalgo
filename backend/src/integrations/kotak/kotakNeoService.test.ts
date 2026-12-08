import assert from 'node:assert/strict';
import test from 'node:test';
import { testKotakNeoHandshake } from './kotakNeoService';

const configKeys = ['KOTAK_CONSUMER_KEY', 'KOTAK_UCC', 'KOTAK_MOBILE', 'KOTAK_MPIN', 'KOTAK_TOTP_SECRET', 'KOTAK_ENVIRONMENT'] as const;

async function withKotakConfig(run: () => Promise<void>) {
  const prior = Object.fromEntries(configKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  process.env.KOTAK_CONSUMER_KEY = 'test-consumer-key';
  process.env.KOTAK_UCC = 'test-ucc';
  process.env.KOTAK_MOBILE = '9000000000';
  process.env.KOTAK_MPIN = '123456';
  process.env.KOTAK_ENVIRONMENT = 'uat';
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of configKeys) {
      const value = prior[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('Kotak handshake reports unavailable gateway as failure', async () => {
  await withKotakConfig(async () => {
    globalThis.fetch = async () => { throw new Error('network unreachable'); };
    const result = await testKotakNeoHandshake();
    assert.equal(result.success, false);
    assert.match(result.message, /could not be reached/i);
  });
});

test('Kotak handshake does not report rejected credentials as verified', async () => {
  await withKotakConfig(async () => {
    globalThis.fetch = async () => new Response('{}', { status: 401 });
    const result = await testKotakNeoHandshake();
    assert.equal(result.success, false);
    assert.equal(result.statusCode, 401);
  });
});
