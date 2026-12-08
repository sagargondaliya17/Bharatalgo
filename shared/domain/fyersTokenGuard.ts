import { DataBrokerProvider } from './calculations';

export interface FyersTokenCheckStatus {
  configured?: boolean;
  oauthReady?: boolean;
  tokenExpired?: boolean;
  authUrl?: string | null;
  sourceType?: string;
}

export interface FyersHandshakeResult {
  success: boolean;
  statusCode?: number;
  tokenInvalid?: boolean;
  message?: string;
  profileName?: string;
}

export type FyersSessionHealth =
  | 'valid'
  | 'expired'
  | 'invalid'
  | 'missing_token'
  | 'unconfigured';

export interface FyersValidityEvaluation {
  health: FyersSessionHealth;
  needsRelogin: boolean;
  reason: string;
}

/**
 * Determines whether a failed Fyers API response indicates an expired or invalid access token
 * rather than a transient network timeout.
 */
export function isFyersAuthFailureResponse(
  statusCode?: number,
  bodyCode?: number,
  message?: string
): boolean {
  if (statusCode === 401 || statusCode === 403) return true;
  if (bodyCode === -15 || bodyCode === -16 || bodyCode === -17 || bodyCode === -8) return true;
  if (message && /(token|unauthori[sz]ed|expired|invalid\s+app|authenticate|login\s+required)/i.test(message)) {
    return true;
  }
  return false;
}

/**
 * Evaluates Fyers status + optional live handshake result into a deterministic session health state.
 */
export function evaluateFyersSessionHealth(
  status: FyersTokenCheckStatus | null | undefined,
  handshake?: FyersHandshakeResult | null
): FyersValidityEvaluation {
  if (!status) {
    return {
      health: 'unconfigured',
      needsRelogin: false,
      reason: 'Fyers status check unavailable.',
    };
  }

  if (!status.oauthReady && !status.configured) {
    return {
      health: 'unconfigured',
      needsRelogin: false,
      reason: 'FYERS_APP_ID and FYERS_SECRET_KEY are not configured on the server.',
    };
  }

  if (status.tokenExpired) {
    return {
      health: 'expired',
      needsRelogin: Boolean(status.oauthReady),
      reason: 'Fyers daily access token expired at 06:30 AM IST. Re-login required.',
    };
  }

  if (!status.configured) {
    return {
      health: 'missing_token',
      needsRelogin: Boolean(status.oauthReady),
      reason: 'No active Fyers access token for today. Complete OAuth login to activate.',
    };
  }

  if (handshake && !handshake.success) {
    const authInvalid =
      Boolean(handshake.tokenInvalid) ||
      isFyersAuthFailureResponse(handshake.statusCode, undefined, handshake.message);
    if (authInvalid) {
      return {
        health: 'invalid',
        needsRelogin: Boolean(status.oauthReady),
        reason:
          handshake.message ||
          'Fyers access token was rejected by Fyers API v3. Re-login required.',
      };
    }
    return {
      health: 'valid',
      needsRelogin: false,
      reason: handshake.message || 'Temporary network check warning; token still present.',
    };
  }

  return {
    health: 'valid',
    needsRelogin: false,
    reason: handshake?.profileName
      ? `Fyers session active (${handshake.profileName}).`
      : 'Fyers daily access token is active.',
  };
}

/**
 * Decides whether TradingContext should automatically open the Fyers OAuth re-login flow.
 */
export function shouldTriggerFyersReloginPrompt(params: {
  isAuthenticated: boolean;
  dataBroker: DataBrokerProvider;
  evaluation: FyersValidityEvaluation;
  alreadyPromptedThisCycle: boolean;
}): boolean {
  if (!params.isAuthenticated) return false;
  if (params.dataBroker !== 'fyers') return false;
  if (!params.evaluation.needsRelogin) return false;
  if (params.alreadyPromptedThisCycle) return false;
  return true;
}
