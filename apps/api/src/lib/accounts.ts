// Who may use the app. Most modules are not scoped by account, so every account
// in `google_accounts` has access to all of the owner's data and devices.

import type { Env } from '../types';
import { createSupabase } from './supabase';

const normalize = (email: string) => email.trim().toLowerCase();

const allowlist = (env: Env) => (env.ALLOWED_EMAILS ?? '').split(',').map(normalize).filter(Boolean);

/**
 * Decide whether a Google account may sign in. A stored account always may, so
 * the owner is never locked out. A new one may when ALLOWED_EMAILS names it or,
 * without that list, when no account is stored yet (first setup).
 * Throws when the accounts cannot be read, so a database problem never lets
 * anyone in.
 */
export async function checkSignIn(env: Env, email: string): Promise<{ allowed: boolean; accountId?: string }> {
  // Emails are compared here rather than in the query: `email` is not unique in
  // the table, and a duplicate must not look like a missing account.
  const { data, error } = await createSupabase(env)
    .from('google_accounts')
    .select('id, email')
    .order('created_at');
  if (error || !data) throw new Error(`reading accounts failed: ${error?.message}`);

  const wanted = normalize(email);
  const existing = data.find((account) => normalize(account.email as string) === wanted);
  if (existing) return { allowed: true, accountId: existing.id as string };

  const allowed = allowlist(env);
  return { allowed: allowed.length ? allowed.includes(wanted) : data.length === 0 };
}

/** Whether the account is still stored. Throws when that cannot be checked. */
export async function accountExists(env: Env, accountId: string): Promise<boolean> {
  const { data, error } = await createSupabase(env)
    .from('google_accounts')
    .select('id')
    .eq('id', accountId)
    .maybeSingle();
  if (error) throw new Error(`checking the account failed: ${error.message}`);
  return !!data;
}
