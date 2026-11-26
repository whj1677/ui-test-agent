import { caseAccountPlan, selectedAccountPlan } from '../../web-v2/test-accounts.js';

export async function bindTaskAccounts(sessions, scope, items, submitted = []) {
  const required = selectedAccountPlan(items);
  if (!Array.isArray(submitted) || submitted.length !== required.length) throw Error('NATIVE_DSH_ACCOUNTS_REQUIRED');
  const resolved = new Map();
  for (const slot of required) {
    const choice = submitted.find(row => row?.key === slot.key);
    if (!choice || !choice.account || !choice.session_version || (slot.account && choice.account !== slot.account)) throw Error('NATIVE_DSH_ACCOUNTS_REQUIRED');
    const session = await sessions.check({ ...scope, account: choice.account });
    if (session.status !== 'VALID' || session.session_version !== choice.session_version || !session.identity_confirmation) throw Error('NATIVE_DSH_ACCOUNT_LOGIN_REQUIRED');
    resolved.set(slot.key, { key: slot.key, account: choice.account, session_version: session.session_version, confirmation: session.identity_confirmation });
  }
  for (const item of items) {
    const { slots, fresh } = caseAccountPlan(item.content);
    if (new Set(slots.map(slot => resolved.get(slot.key).account)).size !== slots.length) throw Error('NATIVE_DSH_ACCOUNT_IDENTITIES_OVERLAP');
    if (slots.length || fresh.length) item.account_plan = { accounts: slots.map(s => ({ ...resolved.get(s.key), steps: s.steps })), fresh };
  }
}

export function protectTaskAccounts(sessions, scope, items) {
  const releases = [], seen = new Set();
  try {
    for (const item of items) for (const entry of item.account_plan?.accounts || []) {
      if (seen.has(entry.account)) continue;
      releases.push(sessions.beginTaskProtection({ ...scope, account: entry.account }, entry.session_version));
      seen.add(entry.account);
    }
  } catch (error) { for (const release of releases) release(); throw error; }
  return () => { for (const release of releases) release(); };
}
