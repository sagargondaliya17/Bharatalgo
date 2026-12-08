/** Pure range math shared by the browser UI and server storage layer. */
export function rangeToDurationMs(range: string): number {
  const dayMs = 86400 * 1000;
  const days: Record<string, number> = {
    '5y': 1825, '3y': 1095, '2y': 730, '1y': 365,
    '6mo': 182, '3mo': 92, '2mo': 60, '1mo': 31,
    '1wk': 7, '5d': 7, '1d': 1,
  };
  return (days[range.toLowerCase()] ?? 365) * dayMs;
}

export function rangeToMonths(range: string): number {
  const months: Record<string, number> = {
    '5y': 60, '3y': 36, '2y': 24, '1y': 12, '6mo': 6,
    '3mo': 3, '2mo': 2, '1mo': 1, '1wk': 0.25,
  };
  return months[range.toLowerCase()] ?? 12;
}

export function getExpectedBarsForRange(range: string, interval: string): number {
  const int = interval.toLowerCase();
  const req = range.toLowerCase();
  const weekly: Record<string, number> = { '5y': 260, '3y': 156, '2y': 104, '1y': 52, '6mo': 26, '3mo': 13 };
  const fourHour: Record<string, number> = { '2y': 1000, '1y': 500, '6mo': 250, '3mo': 125, '1mo': 44 };
  const hourly: Record<string, number> = { '2y': 3000, '1y': 1500, '6mo': 750, '3mo': 375, '1mo': 132, '1wk': 35, '5d': 35 };
  const intraday: Record<string, Record<string, number>> = {
    '30m': { '2mo': 550, '1mo': 275, '1wk': 65, '5d': 65, '1d': 13 },
    '15m': { '2mo': 1100, '1mo': 550, '1wk': 130, '5d': 130, '1d': 26 },
    '5m': { '2mo': 3300, '1mo': 1650, '1wk': 375, '5d': 375, '1d': 75 },
  };
  if (int === '1w' || int === 'weekly') return weekly[req] ?? 52;
  if (int === '4h') return fourHour[req] ?? 500;
  if (int === '1h') return hourly[req] ?? 1500;
  if (intraday[int]) return intraday[int][req] ?? Object.values(intraday[int])[1];
  const daily: Record<string, number> = { '5y': 1236, '3y': 740, '2y': 495, '1y': 250, '6mo': 125, '3mo': 63, '1mo': 22 };
  return daily[req] ?? 250;
}
