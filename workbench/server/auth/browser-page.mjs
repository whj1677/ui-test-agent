import { targetRequestAllowed } from '../project-target-access.mjs';

function hasLoginForm() {
  const visible = element => element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
  if ([...document.querySelectorAll('nav, [role="navigation"], [role="grid"], table tbody tr')].some(visible)) return false;
  return [...document.querySelectorAll('input[type="password"]')].filter(visible).some(password => {
    const container = password.form || password.closest('[role="dialog"], main') || document.body;
    return [...container.querySelectorAll('button, input[type="submit"], [role="button"]')].some(button =>
      visible(button) && /^(?:登录|登入|登錄|sign\s*in|log\s*in)$/i.test((button.innerText || button.value || button.getAttribute('aria-label') || '').trim().replace(/登\s+录/g, '登录')));
  });
}

// Monitoring an attached browser must never create, navigate or close tabs.
// This only notices visible logout; active access checks still guard execution.
export async function inspectAuthenticatedPages(context, environment) {
  for (const page of context.pages()) {
    if (page.isClosed() || !/^https?:/.test(page.url())) continue;
    try {
      const current = new URL(page.url()), login = new URL(environment.login_url), entry = new URL(environment.entry_url);
      if (current.origin !== environment.origin) continue;
      if (/(?:^|[\/#])(?:login|signin|sign-in|sso|oauth|authorize)(?:[\/#?]|$)/i.test(`${current.pathname}${current.hash}`) ||
          login.pathname !== entry.pathname && current.pathname === login.pathname) return 'LOGIN_REQUIRED';
      const loginForm = await page.evaluate(hasLoginForm);
      if (loginForm) return 'LOGIN_REQUIRED';
    } catch { /* A page may be navigating or closing during this passive sample. */ }
  }
  return null;
}

// A page-access check follows the user's explicit login confirmation. It does
// not claim to identify the account or verify a server-side role.
export async function probeAuthenticatedPage(context, environment, keepPage) {
  const page = await context.newPage();
  let kept = false;
  try {
    const response = await page.goto(environment.entry_url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    if (response?.status() === 401) return 'LOGIN_REQUIRED';
    if (response?.status() === 403) return 'PERMISSION_DENIED';
    if (response && !response.ok()) return 'PAGE_CHECK_UNAVAILABLE';
    await page.waitForFunction(() => Boolean(document.body?.innerText.trim()), null, { timeout: 15000 });
    // Give client-side authentication redirects a chance to finish.
    await page.waitForTimeout(1000);
    const current = new URL(page.url()), entry = new URL(environment.entry_url), login = new URL(environment.login_url);
    const route = `${current.pathname}${current.hash}`;
    if (current.origin !== environment.origin || !targetRequestAllowed({ ...environment, path_prefix: environment.path_prefix || '/' }, current.href)) return 'LOGIN_REQUIRED';
    if (/(?:^|[\/#])(?:login|signin|sign-in|sso|oauth|authorize)(?:[\/#?]|$)/i.test(route) ||
        login.pathname !== entry.pathname && current.pathname === login.pathname) return 'LOGIN_REQUIRED';
    if (await page.evaluate(hasLoginForm)) return 'LOGIN_REQUIRED';
    if (keepPage) { await keepPage(page); kept = true; }
    return null;
  } catch {
    return 'PAGE_CHECK_UNAVAILABLE';
  } finally {
    if (!kept) await page.close().catch(() => {});
  }
}
