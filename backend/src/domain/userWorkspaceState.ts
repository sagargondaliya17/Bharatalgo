import type { AuthUser } from './authService';
import type { Strategy, UserTradingSettings } from '../types/trading';
import { validateOptionLegRisk } from './optionLegRisk';

export interface NormalizedUserWorkspacePayload {
  strategies: Strategy[];
  settings: UserTradingSettings;
}

const DEFAULT_SETTINGS: UserTradingSettings = {
  squareOffOnSlJump: true,
  enforceBuyFirstOrder: true,
  defaultProductType: 'MIS',
  maxDailyLossINR: 25_000,
  emailAlertsEnabled: true,
  telegramAlertsEnabled: false,
  defaultSlippagePercent: 0.05,
  defaultBidAskSpreadPercent: 0,
  defaultBrokeragePerOrder: 20,
  autoSquareOffTime: '15:15',
  requirePasswordOnKillSwitch: true,
  tradeNotifications: true,
};

const BOOLEAN_SETTINGS = [
  'squareOffOnSlJump', 'enforceBuyFirstOrder', 'emailAlertsEnabled', 'telegramAlertsEnabled',
  'requirePasswordOnKillSwitch', 'tradeNotifications',
] as const;
const NUMERIC_SETTINGS: Record<string, { min: number; max: number }> = {
  maxDailyLossINR: { min: 0, max: 1_000_000_000 },
  defaultSlippagePercent: { min: 0, max: 20 },
  defaultBidAskSpreadPercent: { min: 0, max: 20 },
  defaultBrokeragePerOrder: { min: 0, max: 10_000 },
};
const SENSITIVE_KEYS = new Set(['executionpassword', 'apikey', 'apisecret', 'accesstoken', 'refreshtoken', 'brokerconnection']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function sanitizeJson(value: unknown, depth = 0): unknown {
  if (depth > 20) throw new Error('Strategy configuration is nested too deeply.');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Strategy configuration contains a non-finite number.');
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 1000) throw new Error('Strategy configuration contains an oversized list.');
    return value.map((item) => sanitizeJson(item, depth + 1));
  }
  if (!isRecord(value)) throw new Error('Strategy configuration must contain JSON values only.');
  const clean: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype' || SENSITIVE_KEYS.has(key.toLowerCase())) continue;
    clean[key] = sanitizeJson(child, depth + 1);
  }
  return clean;
}

function normalizeStrategies(value: unknown): Strategy[] {
  if (!Array.isArray(value) || value.length > 250) throw new Error('Workspace must include at most 250 strategies.');
  const ids = new Set<string>();
  return value.map((item) => {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id.trim() || item.id.length > 128 ||
        typeof item.name !== 'string' || !item.name.trim() || item.name.length > 240 ||
        typeof item.symbol !== 'string' || !item.symbol.trim() || item.symbol.length > 40 ||
        !['EQUITY', 'FNO'].includes(String(item.segment))) {
      throw new Error('Each strategy must have an ID, name, supported segment, and symbol.');
    }
    if (ids.has(item.id)) throw new Error('Strategy IDs must be unique within a workspace.');
    ids.add(item.id);
    const strategy = sanitizeJson(item) as Strategy;
    if ((strategy.entryRuleLogic !== undefined && !['AND', 'OR'].includes(strategy.entryRuleLogic)) ||
        (strategy.exitRuleLogic !== undefined && !['AND', 'OR'].includes(strategy.exitRuleLogic))) {
      throw new Error(`Strategy ${strategy.id} has an invalid condition-combination setting.`);
    }
    if (strategy.multiLegs !== undefined) {
      if (strategy.segment !== 'FNO' || !Array.isArray(strategy.multiLegs) || strategy.multiLegs.length > 6) {
        throw new Error(`Strategy ${strategy.id} must use at most six F&O legs.`);
      }
      const legIds = new Set<string>();
      for (const leg of strategy.multiLegs) {
        if (!leg || typeof leg.id !== 'string' || !leg.id.trim() || leg.id.length > 128 || legIds.has(leg.id) ||
            !['BUY', 'SELL'].includes(leg.action) || !['CE', 'PE', 'FUT'].includes(leg.optionType) ||
            !['CURRENT_WEEKLY', 'NEXT_WEEKLY', 'CURRENT_MONTHLY', 'NEXT_MONTHLY'].includes(leg.expiryType) ||
            !['ATM', 'ITM_1', 'ITM_2', 'ITM_3', 'ITM_4', 'ITM_5', 'OTM_1', 'OTM_2', 'OTM_3', 'OTM_4', 'OTM_5',
              'PREMIUM_CLOSEST', 'DELTA_CLOSEST', 'POINTS_OFFSET'].includes(leg.strikeSelection) ||
            !Number.isSafeInteger(leg.lots) || leg.lots < 1 || leg.lots > 100_000 ||
            !Number.isSafeInteger(leg.lotSize) || leg.lotSize < 1 || leg.lotSize > 1_000_000) {
          throw new Error(`Strategy ${strategy.id} contains an invalid option leg.`);
        }
        legIds.add(leg.id);
        if (leg.strikeSelection === 'PREMIUM_CLOSEST' && (!Number.isFinite(leg.targetPremium) || (leg.targetPremium || 0) <= 0)) {
          throw new Error(`Leg ${leg.id} needs a positive target premium.`);
        }
        if (leg.strikeSelection === 'DELTA_CLOSEST' && (!Number.isFinite(leg.targetDelta) || Math.abs(leg.targetDelta || 0) > 1 ||
            leg.optionType === 'CE' && (leg.targetDelta || 0) < 0 || leg.optionType === 'PE' && (leg.targetDelta || 0) > 0)) {
          throw new Error(`Leg ${leg.id} needs a signed target delta between -1 and 1 that matches its option type.`);
        }
        if (leg.strikeSelection === 'POINTS_OFFSET' && (!Number.isFinite(leg.strikePrice) || (leg.strikePrice || 0) <= 0)) {
          throw new Error(`Leg ${leg.id} needs a positive exact strike price.`);
        }
        const quantity = leg.lots * leg.lotSize;
        if (!Number.isSafeInteger(quantity) || quantity > 1_000_000 ||
            (leg.quantity !== undefined && leg.quantity !== quantity)) {
          throw new Error(`Leg ${leg.id} has a quantity that does not match its lots and lot size.`);
        }
        const riskIssues = validateOptionLegRisk(leg);
        if (riskIssues.length) throw new Error(`Leg ${leg.id} has invalid risk settings: ${riskIssues.join(' ')}`);
      }
    }
    return strategy;
  });
}

function normalizeSettings(value: unknown): UserTradingSettings {
  if (!isRecord(value)) throw new Error('Workspace settings must be an object.');
  const settings: UserTradingSettings = { ...DEFAULT_SETTINGS };
  for (const key of BOOLEAN_SETTINGS) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'boolean') throw new Error('Invalid workspace setting: ' + key + '.');
      settings[key] = value[key];
    }
  }
  for (const [key, bounds] of Object.entries(NUMERIC_SETTINGS)) {
    if (value[key] !== undefined) {
      const number = value[key];
      if (typeof number !== 'number' || !Number.isFinite(number) || number < bounds.min || number > bounds.max) {
        throw new Error('Invalid workspace setting: ' + key + '.');
      }
      (settings as unknown as Record<string, unknown>)[key] = number;
    }
  }
  if (value.defaultProductType !== undefined) {
    if (!['MIS', 'CNC', 'NRML'].includes(String(value.defaultProductType))) throw new Error('Invalid default product type.');
    settings.defaultProductType = value.defaultProductType as UserTradingSettings['defaultProductType'];
  }
  if (value.autoSquareOffTime !== undefined) {
    if (typeof value.autoSquareOffTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.autoSquareOffTime)) {
      throw new Error('Square-off time must be a valid 24-hour HH:mm value.');
    }
    settings.autoSquareOffTime = value.autoSquareOffTime;
  }
  return settings;
}

export function normalizeUserWorkspacePayload(value: unknown, _user: AuthUser): NormalizedUserWorkspacePayload {
  if (!isRecord(value) || !Array.isArray(value.strategies)) throw new Error('Workspace state must include a strategies array.');
  const normalized = { strategies: normalizeStrategies(value.strategies), settings: normalizeSettings(value.settings) };
  if (JSON.stringify(normalized).length > 900_000) throw new Error('Workspace state is too large to save.');
  return normalized;
}
