export function indicativeOptionExecutionPrice(input: { action: 'BUY' | 'SELL'; bid: number; ask: number }): number {
  if (!Number.isFinite(input.bid) || !Number.isFinite(input.ask) || input.bid <= 0 || input.ask <= 0 || input.ask < input.bid) {
    throw new Error('A valid two-sided option quote is required for a live order preview.');
  }
  return input.action === 'BUY' ? input.ask : input.bid;
}
