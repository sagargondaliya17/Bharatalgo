type RawPosition = Record<string, unknown>;

export interface LiveDailyLossAssessment {
  verified: boolean;
  enabled: boolean;
  maxDailyLossINR: number | null;
  realizedPnlINR?: number;
  unrealizedPnlINR?: number;
  netPnlINR?: number;
  remainingLossINR?: number | null;
  limitReached?: boolean;
  reason?: string;
}

function amount(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^-?\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Assess account daily loss from Dhan's current position P&L fields.
 * Missing rows/fields fail closed; this projection is read-only and does not
 * include estimated future losses or charges.
 */
export function assessLiveDailyLoss(input: {
  positions: unknown;
  maxDailyLossINR: unknown;
}): LiveDailyLossAssessment {
  const limit = amount(input.maxDailyLossINR);
  if (limit === null || limit < 0 || limit > 1_000_000_000) {
    return { verified: false, enabled: true, maxDailyLossINR: null, reason: 'The configured daily-loss limit is invalid.' };
  }
  if (limit === 0) {
    return { verified: true, enabled: false, maxDailyLossINR: 0, remainingLossINR: null, limitReached: false };
  }
  if (!Array.isArray(input.positions) || input.positions.length > 1_000) {
    return { verified: false, enabled: true, maxDailyLossINR: limit, reason: 'Dhan position data is unavailable or exceeds the supported row limit.' };
  }

  let realized = 0;
  let unrealized = 0;
  for (const value of input.positions) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { verified: false, enabled: true, maxDailyLossINR: limit, reason: 'Dhan returned a malformed position row.' };
    }
    const row = value as RawPosition;
    const realizedValue = amount(row.realizedProfit);
    const unrealizedValue = amount(row.unrealizedProfit);
    if (realizedValue === null || unrealizedValue === null) {
      return { verified: false, enabled: true, maxDailyLossINR: limit, reason: 'Dhan position P&L is incomplete; the daily-loss limit cannot be verified.' };
    }
    realized += realizedValue;
    unrealized += unrealizedValue;
  }

  const realizedPnlINR = Number(realized.toFixed(2));
  const unrealizedPnlINR = Number(unrealized.toFixed(2));
  const netPnlINR = Number((realizedPnlINR + unrealizedPnlINR).toFixed(2));
  const limitReached = netPnlINR <= -limit;
  return {
    verified: true,
    enabled: true,
    maxDailyLossINR: limit,
    realizedPnlINR,
    unrealizedPnlINR,
    netPnlINR,
    remainingLossINR: Number(Math.max(0, limit + netPnlINR).toFixed(2)),
    limitReached,
  };
}
