import type { DhanOptionContract } from './dhanHistoricalOptionStore';

/** Dhan's rolling series resolve an exact half-step spot tie to the lower ATM strike. */
export function dhanAtmStrike(spot:number,strikeInterval:number):number {
  if(!Number.isFinite(spot)||!Number.isFinite(strikeInterval)||spot<=0||strikeInterval<=0)return Number.NaN;
  const scaled=spot/strikeInterval;
  const lower=Math.floor(scaled);
  return (lower+(scaled-lower>0.5?1:0))*strikeInterval;
}

/** Derive the exchange strike interval from unique strikes in the supplied contract set. */
export function dhanOptionStrikeInterval(contracts: DhanOptionContract[]): number | null {
  const strikes = [...new Set(contracts.map((contract) => contract.strike).filter(Number.isFinite))].sort((a, b) => a - b);
  const differences = strikes.slice(1)
    .map((strike, index) => Number((strike - strikes[index]).toFixed(6)))
    .filter((value) => value > 0);
  return differences.length ? Math.min(...differences) : null;
}
