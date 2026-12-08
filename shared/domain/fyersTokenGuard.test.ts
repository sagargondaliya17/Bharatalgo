import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  isFyersAuthFailureResponse,
  evaluateFyersSessionHealth,
  shouldTriggerFyersReloginPrompt,
} from './fyersTokenGuard';

describe('Fyers Token Validity Guard Tests', () => {
  test('isFyersAuthFailureResponse detects 401/403, Fyers auth codes, and token messages', () => {
    assert.strictEqual(isFyersAuthFailureResponse(401, undefined, undefined), true);
    assert.strictEqual(isFyersAuthFailureResponse(403, undefined, undefined), true);
    assert.strictEqual(isFyersAuthFailureResponse(200, -16, 'Could not authenticate'), true);
    assert.strictEqual(isFyersAuthFailureResponse(200, undefined, 'Invalid token provided'), true);
    assert.strictEqual(isFyersAuthFailureResponse(503, undefined, 'Upstream network timeout'), false);
  });

  test('evaluateFyersSessionHealth handles expired, missing, invalid, valid, and unconfigured states', () => {
    const expired = evaluateFyersSessionHealth({
      configured: false,
      oauthReady: true,
      tokenExpired: true,
    });
    assert.strictEqual(expired.health, 'expired');
    assert.strictEqual(expired.needsRelogin, true);

    const missing = evaluateFyersSessionHealth({
      configured: false,
      oauthReady: true,
      tokenExpired: false,
    });
    assert.strictEqual(missing.health, 'missing_token');
    assert.strictEqual(missing.needsRelogin, true);

    const invalid = evaluateFyersSessionHealth(
      { configured: true, oauthReady: true, tokenExpired: false },
      { success: false, statusCode: 401, tokenInvalid: true, message: 'Token expired' }
    );
    assert.strictEqual(invalid.health, 'invalid');
    assert.strictEqual(invalid.needsRelogin, true);

    const networkGlitch = evaluateFyersSessionHealth(
      { configured: true, oauthReady: true, tokenExpired: false },
      { success: false, message: 'Network timeout' }
    );
    assert.strictEqual(networkGlitch.health, 'valid');
    assert.strictEqual(networkGlitch.needsRelogin, false);

    const valid = evaluateFyersSessionHealth(
      { configured: true, oauthReady: true, tokenExpired: false },
      { success: true, statusCode: 200, profileName: 'Vikramaditya' }
    );
    assert.strictEqual(valid.health, 'valid');
    assert.strictEqual(valid.needsRelogin, false);

    const unconfigured = evaluateFyersSessionHealth({
      configured: false,
      oauthReady: false,
      tokenExpired: false,
    });
    assert.strictEqual(unconfigured.health, 'unconfigured');
    assert.strictEqual(unconfigured.needsRelogin, false);
  });

  test('shouldTriggerFyersReloginPrompt gates on auth, active broker, needsRelogin, and deduplication', () => {
    const expiredEval = evaluateFyersSessionHealth({
      configured: false,
      oauthReady: true,
      tokenExpired: true,
    });

    assert.strictEqual(
      shouldTriggerFyersReloginPrompt({
        isAuthenticated: false,
        dataBroker: 'fyers',
        evaluation: expiredEval,
        alreadyPromptedThisCycle: false,
      }),
      false
    );

    assert.strictEqual(
      shouldTriggerFyersReloginPrompt({
        isAuthenticated: true,
        dataBroker: 'kotak',
        evaluation: expiredEval,
        alreadyPromptedThisCycle: false,
      }),
      false
    );

    assert.strictEqual(
      shouldTriggerFyersReloginPrompt({
        isAuthenticated: true,
        dataBroker: 'fyers',
        evaluation: expiredEval,
        alreadyPromptedThisCycle: true,
      }),
      false
    );

    assert.strictEqual(
      shouldTriggerFyersReloginPrompt({
        isAuthenticated: true,
        dataBroker: 'fyers',
        evaluation: expiredEval,
        alreadyPromptedThisCycle: false,
      }),
      true
    );
  });
});
