// Ticket 248. Cadence consent screen automation for test accounts A and B.
// Reads what the page shows, checks it against the expected account, client
// and scopes, and only then clicks Allow or Deny. Never logs page URLs.
import { AcceptanceError } from './test-account-sessions.mjs';

export const READ_SCOPE = 'cadence.read';
export const WRITE_SCOPES = Object.freeze(['cadence.occurrences.write', 'cadence.behaviors.write']);
export const ADVERTISED_SCOPES = Object.freeze([READ_SCOPE, ...WRITE_SCOPES]);
export const GRANTS = Object.freeze({
  read: Object.freeze([READ_SCOPE]),
  behaviors: Object.freeze([READ_SCOPE, 'cadence.behaviors.write']),
  occurrences: Object.freeze([READ_SCOPE, 'cadence.occurrences.write']),
  full: Object.freeze([READ_SCOPE, 'cadence.occurrences.write', 'cadence.behaviors.write']),
});

/** Launch the installed Chrome headless through playwright-core. */
export async function launchChrome({ headless = true, args = [] } = {}) {
  const { chromium } = await import('playwright-core');
  try {
    return await chromium.launch({ channel: 'chrome', headless, args });
  } catch {
    throw new AcceptanceError('chrome-launch-failed');
  }
}

/** What the consent form shows. Hidden account_id is the signed-in user's id. */
export async function readConsentView(page) {
  const form = page.locator('form:has(input[name="request_id"])');
  try { await form.waitFor({ state: 'attached', timeout: 30_000 }); } catch { throw new AcceptanceError('consent-form-missing'); }
  return form.evaluate((node) => {
    const value = (selector) => node.querySelector(selector)?.getAttribute('value') ?? null;
    const dd = [...node.querySelectorAll('dt')].find((dt) => dt.textContent?.trim() === 'Cadence account')?.nextElementSibling;
    const heading = node.querySelector('h1')?.textContent?.trim() ?? '';
    return {
      accountId: value('input[name="account_id"]'),
      email: dd?.textContent?.trim() ?? null,
      clientName: heading.startsWith('Connect ') ? heading.slice('Connect '.length) : null,
      verified: /Verified client/.test(node.textContent ?? '') && !/Unverified client/.test(node.textContent ?? ''),
      fixedScopes: [...node.querySelectorAll('input[type="hidden"][name="scope"]')].map((input) => input.getAttribute('value')),
      optionalScopes: [...node.querySelectorAll('input[type="checkbox"][name="scope"]')].map((input) => input.getAttribute('value')),
      // Each switch's state as the page first shows it, before any click.
      switches: Object.fromEntries([...node.querySelectorAll('input[type="checkbox"][name="scope"]')].map((input) => [input.getAttribute('value'), input.checked])),
      hasAllow: Boolean(node.querySelector('button[name="decision"][value="allow"]')),
      hasDeny: Boolean(node.querySelector('button[name="decision"][value="deny"]')),
    };
  });
}

/**
 * Pure check. Returns mismatch codes; an empty list means the page shows the
 * expected account and client, read as the fixed scope, and every requested
 * scope. Every scope shown must be advertised and appear once. Before Ticket 259
 * (PR #175) the screen shows only the requested scopes; after it, every
 * advertised scope with the writes on. Both pass; the caller then sets the
 * switches for the grant it chose.
 */
export function checkConsentView(view, { userId, email = null, clientName, requestedScopes, advertisedScopes = ADVERTISED_SCOPES }) {
  const problems = [];
  if (!view || view.accountId !== userId) problems.push('account');
  if (email !== null && view?.email?.toLowerCase() !== email.toLowerCase()) problems.push('email');
  if (clientName !== undefined && view?.clientName !== clientName) problems.push('client');
  const shown = [...(view?.fixedScopes ?? []), ...(view?.optionalScopes ?? [])];
  const wanted = requestedScopes.filter((scope) => scope !== 'offline_access');
  if (JSON.stringify(view?.fixedScopes ?? []) !== JSON.stringify([READ_SCOPE]) || new Set(shown).size !== shown.length
    || !Array.isArray(advertisedScopes) || !advertisedScopes.every((scope) => ADVERTISED_SCOPES.includes(scope))
    || !shown.every((scope) => advertisedScopes.includes(scope)) || !wanted.every((scope) => shown.includes(scope))) problems.push('scopes');
  if (!view?.hasAllow || !view?.hasDeny) problems.push('buttons');
  return problems;
}

const SCOPE_NAME = /^[a-z][a-z_.]{0,63}$/;
const sorted = (values) => [...values].sort();

/**
 * The scopes a client asked for, from the `scope` parameter of its authorize
 * URL. Every other parameter (client, state, PKCE, redirect) is dropped, and
 * only scope-shaped words are kept.
 */
export function requestedScopesFrom(url) {
  let value = null;
  try { value = new URL(url).searchParams.get('scope'); } catch { value = null; }
  return (value ?? '').split(/\s+/).filter((scope) => SCOPE_NAME.test(scope));
}

/**
 * Evidence for one consent screen, recorded before Allow or Deny: what the
 * client requested, what the page offered, each switch's starting state and
 * what the run will leave on. IDs and scope names only.
 */
export function consentRecord({ view, requestedScopes, decision, grantScopes = [] }) {
  const offered = [...(view?.fixedScopes ?? []), ...(view?.optionalScopes ?? [])];
  const switches = view?.switches ?? {};
  return {
    decision, requestedScopes: requestedScopes === null ? null : [...requestedScopes],
    offeredScopes: sorted(offered),
    // A list, not an object: ledger keys cannot hold the scope names' dots.
    initialSwitches: sorted(Object.keys(switches)).map((scope) => ({ scope, on: switches[scope] === true })),
    chosenScopes: decision === 'allow' ? sorted(grantScopes.filter((scope) => offered.includes(scope))) : [],
  };
}

/** Set the write-scope checkboxes for the grant, then click Allow or Deny. */
export async function submitConsent(page, { decision, grantScopes = [] }) {
  if (!['allow', 'deny'].includes(decision)) throw new AcceptanceError('decision-invalid');
  // No wait for hydration: since Ticket 379 the form also works as a plain form post.
  for (const scope of WRITE_SCOPES) {
    const box = page.locator(`input[type="checkbox"][name="scope"][value="${scope}"]`);
    if (await box.count() === 0) {
      if (decision === 'allow' && grantScopes.includes(scope)) throw new AcceptanceError('scope-not-offered');
      continue;
    }
    await box.setChecked(decision === 'allow' && grantScopes.includes(scope));
  }
  await page.locator(`button[name="decision"][value="${decision}"]`).click();
}

/**
 * Intercept the client's loopback redirect inside the browser context so the
 * authorization response never reaches a network listener or a log.
 * Resolves with a URL object held only in memory.
 */
export async function captureRedirect(context, redirectUri, timeoutMs = 60_000) {
  const target = new URL(redirectUri);
  const matches = (url) => url.protocol === target.protocol && url.hostname === target.hostname &&
    url.port === target.port && url.pathname === target.pathname;
  let resolve;
  const captured = new Promise((r) => { resolve = r; });
  const handler = async (route) => {
    resolve(new URL(route.request().url()));
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'Cadence acceptance: response captured.' }).catch(() => {});
  };
  await context.route(matches, handler);
  return {
    wait: () => {
      let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new AcceptanceError('redirect-timeout')), timeoutMs); });
      return Promise.race([captured, timeout]).finally(() => clearTimeout(timer));
    },
    peek: () => Promise.race([captured, Promise.resolve(null)]),
    dispose: () => context.unroute(matches, handler).catch(() => {}),
  };
}
