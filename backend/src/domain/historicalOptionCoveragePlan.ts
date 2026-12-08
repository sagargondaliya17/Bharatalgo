export interface HistoricalOptionCoverageRange {
  from: string;
  to: string;
}

export type ExpectedOptionMinute = { time:string; timestamp:number };
export type OptionSide = 'CE'|'PE';
export type StoredOptionMinute = { time:string; timestamp:number; optionType:OptionSide; atmOffset:number };
export type MissingOptionSeriesMinutes = { date:string; optionType:OptionSide; atmOffset:number; missing:ExpectedOptionMinute[] };

export function isOptionDateCovered(ranges: HistoricalOptionCoverageRange[], date: string): boolean {
  return ranges.some((range) => range.from <= date && range.to >= date);
}

export function isOptionRangeCovered(ranges: HistoricalOptionCoverageRange[], from: string, to: string): boolean {
  return ranges.some((range) => range.from <= from && range.to >= to);
}

export function datesMissingOptionCoverage(dates: string[], ranges: HistoricalOptionCoverageRange[]): string[] {
  return [...new Set(dates)].filter((date) => !isOptionDateCovered(ranges, date)).sort();
}

/** Compare every requested rolling side/offset against an explicit exchange-session grid, independent of task scheduling. */
export function findMissingOptionSeriesMinutes(input:{dates:readonly string[];optionTypes:readonly OptionSide[];offsets:readonly number[];
  expectedByDate:ReadonlyMap<string,readonly ExpectedOptionMinute[]>;storedRows:readonly StoredOptionMinute[]}):MissingOptionSeriesMinutes[]{
  const present=new Map<string,Set<number>>();
  for(const row of input.storedRows){const key=`${row.time.slice(0,10)}|${row.optionType}|${row.atmOffset}`;
    const timestamps=present.get(key)||new Set<number>();timestamps.add(row.timestamp);present.set(key,timestamps);}
  const gaps:MissingOptionSeriesMinutes[]=[];
  for(const date of input.dates){const expected=input.expectedByDate.get(date)||[];
    for(const optionType of input.optionTypes)for(const atmOffset of input.offsets){
      const timestamps=present.get(`${date}|${optionType}|${atmOffset}`)||new Set<number>();
      const missing=expected.filter(candle=>!timestamps.has(candle.timestamp));
      if(missing.length)gaps.push({date,optionType,atmOffset,missing});
    }
  }
  return gaps;
}
