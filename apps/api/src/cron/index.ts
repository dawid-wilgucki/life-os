import type { Env } from '../types';
import { remindMaintenance } from './maintenance';
import { remindSubscriptions } from './subscriptions';
import { cronFetchJobOffers } from './job-search';
import { refreshMovieDetails } from './movies';
import { pollShelly } from './shelly';

/** These must match `[triggers].crons` in wrangler.toml exactly. */
export const DAILY_CRON = '0 6-8 * * *';
export const SHELLY_CRON = '*/15 * * * *';

export type ScheduledJob = 'maintenance' | 'job-search' | 'subscriptions' | 'movies' | 'shelly';

/** Hour (0-23) in Europe/Warsaw, DST-aware. */
function warsawHour(date: Date): number {
  return Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Warsaw',
      hour: '2-digit',
      hour12: false,
    }).format(date),
  );
}

/**
 * Which jobs a trigger runs. One daily trigger covers several hours (UTC) to
 * stay within the account-wide cron limit:
 *   06:00 -> maintenance reminders
 *   06:00 or 07:00, whichever is 08:00 in Warsaw -> job-search fetch
 *   08:00 -> subscription renewal reminders, refresh of old film details
 */
export function jobsFor(cron: string, scheduledTime: number): ScheduledJob[] {
  if (cron === SHELLY_CRON) return ['shelly'];
  if (cron !== DAILY_CRON) return [];
  const date = new Date(scheduledTime);
  const jobs: ScheduledJob[] = [];
  if (date.getUTCHours() === 6) jobs.push('maintenance');
  if (warsawHour(date) === 8) jobs.push('job-search');
  if (date.getUTCHours() === 8) jobs.push('subscriptions', 'movies');
  return jobs;
}

const RUNNERS: Record<ScheduledJob, (env: Env) => Promise<void>> = {
  maintenance: remindMaintenance,
  'job-search': cronFetchJobOffers,
  subscriptions: remindSubscriptions,
  movies: refreshMovieDetails,
  shelly: pollShelly,
};

export async function handleScheduled(
  controller: Pick<ScheduledController, 'cron' | 'scheduledTime'>,
  env: Env,
): Promise<void> {
  const jobs = jobsFor(controller.cron, controller.scheduledTime);
  if (!jobs.length) console.warn(`[cron] no job for trigger "${controller.cron}"`);
  for (const job of jobs) {
    // One failing job must not cancel the others sharing its trigger.
    await RUNNERS[job](env).catch((error) => console.error(`[cron:${job}] failed`, error));
  }
}
