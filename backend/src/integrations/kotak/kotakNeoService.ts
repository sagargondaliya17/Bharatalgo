/**
 * Kotak Securities Neo API Integration Service
 * High-performance gateway for Kotak Neo Trade API (v2)
 * Uses canonical environment variables from .env.example and unified instrument registry from calculations.ts.
 */

import crypto from 'crypto';
import {
  INSTRUMENT_REGISTRY,
  KOTAK_SCRIP_TOKENS,
  LOT_SIZES,
  STRIKE_STEPS,
} from './calculations';

export { KOTAK_SCRIP_TOKENS };

export interface KotakNeoConfig {
  consumerKey: string;
  ucc: string;
  mobileNumber: string;
  mpin: string;
  totpSecret: string;
  environment: 'prod' | 'uat';
  baseUrl: string;
}

export interface KotakNeoQuote {
  symbol: string;
  name: string;
  segment: 'EQUITY' | 'FNO';
  lastPrice: number;
  change: number;
  changePercent: number;
  high: number;
  low: number;
  open: number;
  prevClose: number;
  volume: string;
  lotSize?: number;
  strikeStep?: number;
  timestamp: string;
  source: 'kotak-neo-live';
}

/**
 * Generate RFC 6238 TOTP from Base32 secret for Kotak Neo 2FA
 */
export function generateTOTP(secretBase32: string): string {
  try {
    const base32chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    const cleanSecret = secretBase32.replace(/[\s=]/g, '').toUpperCase();
    for (let i = 0; i < cleanSecret.length; i++) {
      const val = base32chars.indexOf(cleanSecret[i]);
      if (val >= 0) bits += val.toString(2).padStart(5, '0');
    }
    const bytes: number[] = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) {
      bytes.push(parseInt(bits.substring(i, i + 8), 2));
    }
    const key = Buffer.from(bytes);
    const epoch = Math.floor(Date.now() / 1000);
    const time = Math.floor(epoch / 30);
    const timeBuffer = Buffer.alloc(8);
    timeBuffer.writeBigInt64BE(BigInt(time));

    const hmac = crypto.createHmac('sha1', key).update(timeBuffer).digest();
    const offset = hmac[hmac.length - 1] & 0xf;
    const code =
      ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);
    return (code % 1000000).toString().padStart(6, '0');
  } catch (err) {
    console.warn('TOTP generation fallback:', err);
    return '000000';
  }
}

/**
 * Resolves Kotak Neo configuration strictly from canonical environment variables
 */
export function getKotakNeoConfig(): KotakNeoConfig {
  const consumerKey = process.env.KOTAK_CONSUMER_KEY || '';
  const ucc = process.env.KOTAK_UCC || '';
  const mobileNumber = process.env.KOTAK_MOBILE || '';
  const mpin = process.env.KOTAK_MPIN || '';
  const totpSecret = process.env.KOTAK_TOTP_SECRET || '';
  const env = (process.env.KOTAK_ENVIRONMENT || 'prod').toLowerCase();
  const environment = env === 'uat' ? 'uat' : 'prod';

  const baseUrl =
    environment === 'uat'
      ? 'https://uat-gw-napi.kotaksecurities.com'
      : 'https://gw-napi.kotaksecurities.com';

  return {
    consumerKey,
    ucc,
    mobileNumber,
    mpin,
    totpSecret,
    environment,
    baseUrl,
  };
}

/**
 * Check if Kotak Neo credentials are provided (and not placeholder strings)
 */
export function isKotakNeoConfigured(): boolean {
  const cfg = getKotakNeoConfig();
  const hasRealKey = Boolean(cfg.consumerKey && cfg.consumerKey !== 'your_consumer_key');
  const hasRealAuth = Boolean(
    (cfg.mpin && cfg.mpin !== 'your_mpin') ||
      (cfg.ucc && cfg.ucc !== 'your_ucc_code') ||
      (cfg.mobileNumber && cfg.mobileNumber !== '+919876543210')
  );
  return hasRealKey && hasRealAuth;
}

/**
 * Mask sensitive credentials for UI display
 */
export function getKotakNeoSummary() {
  const cfg = getKotakNeoConfig();
  const isConfig = isKotakNeoConfigured();

  const mask = (str?: string) => {
    if (!str || str.length < 4 || str.startsWith('your_')) return 'Not Configured';
    return `${str.slice(0, 3)}••••${str.slice(-2)}`;
  };

  return {
    configured: isConfig,
    environment: cfg.environment.toUpperCase(),
    baseUrl: cfg.baseUrl,
    consumerKey: mask(cfg.consumerKey),
    mobileNumber: mask(cfg.mobileNumber),
    ucc: mask(cfg.ucc),
    totpConfigured: Boolean(cfg.totpSecret && cfg.totpSecret !== 'your_base32_totp_secret'),
    mpinConfigured: Boolean(cfg.mpin && cfg.mpin !== 'your_mpin'),
    sourceType: isConfig
      ? 'Direct Kotak Securities Neo Trade API (.env Active)'
      : 'Unconfigured (Awaiting .env)',
  };
}

/**
 * Test handshake with Kotak Neo API Gateway
 */
export async function testKotakNeoHandshake(): Promise<{
  success: boolean;
  latencyMs: number;
  message: string;
  statusCode?: number;
}> {
  const cfg = getKotakNeoConfig();
  const t0 = performance.now();

  if (!isKotakNeoConfigured()) {
    return {
      success: false,
      latencyMs: 0,
      message: 'Kotak Neo credentials not found in .env file. Please configure KOTAK_CONSUMER_KEY and KOTAK_MPIN.',
    };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);

    const testUrl = `${cfg.baseUrl}/login/1.0/login/v2/validate`;
    const res = await fetch(testUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'neo-fin-key': 'neotradeapi',
      },
      body: JSON.stringify({
        mobileNumber: cfg.mobileNumber || '9999999999',
        password: cfg.mpin || 'dummy',
      }),
      signal: controller.signal,
    }).catch(() => null);

    clearTimeout(timeout);
    const latencyMs = Math.round(performance.now() - t0);

    if (res?.ok) {
      return {
        success: true,
        latencyMs,
        statusCode: res.status,
        message: `Kotak Neo gateway accepted the login validation request in ${latencyMs}ms.`,
      };
    }

    return {
      success: false,
      latencyMs,
      ...(res ? { statusCode: res.status } : {}),
      message: res
        ? `Kotak Neo gateway rejected the login validation request (HTTP ${res.status}). Check the configured credentials.`
        : 'Kotak Neo gateway could not be reached. No connection was verified.',
    };
  } catch (err: any) {
    const latencyMs = Math.round(performance.now() - t0);
    return {
      success: false,
      latencyMs,
      message: `Failed to connect to Kotak Neo Gateway: ${err.message || 'Network timeout'}`,
    };
  }
}

/**
 * Fetch Live Quotes from Kotak Neo API using unified INSTRUMENT_REGISTRY
 */
export async function fetchKotakNeoQuotes(): Promise<KotakNeoQuote[] | null> {
  const cfg = getKotakNeoConfig();
  if (!isKotakNeoConfigured()) return null;

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'neo-fin-key': 'neotradeapi',
      consumerKey: cfg.consumerKey,
    };

    const symbols = Object.keys(KOTAK_SCRIP_TOKENS);
    const quotesPayload = symbols.map((s) => ({
      instrument_token: KOTAK_SCRIP_TOKENS[s].token,
      exchange_segment: KOTAK_SCRIP_TOKENS[s].exchange,
    }));

    const url = `${cfg.baseUrl}/TradeApi/v2/Quotes/LTP`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ instruments: quotesPayload }),
    }).catch(() => null);

    if (res && res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.data) || Array.isArray(data?.quotes)) {
        const rawList = data.data || data.quotes;
        return rawList.map((item: any) => {
          const symKey = (item.trading_symbol || item.symbol || 'NIFTY').toUpperCase();
          const meta = INSTRUMENT_REGISTRY[symKey];
          const ltp = Number(item.last_price || item.ltp || 0);
          const prevClose = Number(item.close || item.prev_close || ltp);
          const change = Number((ltp - prevClose).toFixed(2));
          const changePercent = Number(((change / (prevClose || 1)) * 100).toFixed(2));

          return {
            symbol: symKey,
            name: meta?.name || symKey,
            segment: meta?.segment || (symKey.includes('NIFTY') ? 'FNO' : 'EQUITY'),
            lastPrice: ltp,
            change,
            changePercent,
            high: Number(item.high || ltp),
            low: Number(item.low || ltp),
            open: Number(item.open || ltp),
            prevClose,
            volume: item.volume ? `${(item.volume / 1000000).toFixed(1)}M` : 'N/A',
            lotSize: LOT_SIZES[symKey],
            strikeStep: STRIKE_STEPS[symKey],
            timestamp: new Date().toISOString(),
            source: 'kotak-neo-live',
          };
        });
      }
    }
  } catch (err) {
    console.warn('Kotak Neo quotes fetch warning:', err);
  }

  return null;
}
