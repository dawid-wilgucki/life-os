import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DAILY_CRON, SHELLY_CRON, jobsFor } from '../src/cron';

const at = (iso: string) => Date.parse(iso);

describe('jobsFor', () => {
  it('fetches job offers at 08:00 Warsaw in winter and in summer, once a day', () => {
    expect(jobsFor(DAILY_CRON, at('2026-12-24T06:00:00Z'))).toEqual(['maintenance']);
    expect(jobsFor(DAILY_CRON, at('2026-12-24T07:00:00Z'))).toEqual(['job-search']);
    expect(jobsFor(DAILY_CRON, at('2026-12-24T08:00:00Z'))).toEqual(['subscriptions', 'movies']);
    expect(jobsFor(DAILY_CRON, at('2026-07-01T06:00:00Z'))).toEqual(['maintenance', 'job-search']);
    expect(jobsFor(DAILY_CRON, at('2026-07-01T07:00:00Z'))).toEqual([]);
    expect(jobsFor(DAILY_CRON, at('2026-07-01T08:00:00Z'))).toEqual(['subscriptions', 'movies']);
  });

  it('runs only Shelly on the quarter-hour trigger, also at 06:00', () => {
    expect(jobsFor(SHELLY_CRON, at('2026-12-24T06:00:00Z'))).toEqual(['shelly']);
  });

  it('matches the triggers deployed from wrangler.toml', () => {
    const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
    const deployed = JSON.parse(/^crons = (\[.*\])$/m.exec(toml)![1]);
    expect(deployed.sort()).toEqual([DAILY_CRON, SHELLY_CRON].sort());
  });
});
