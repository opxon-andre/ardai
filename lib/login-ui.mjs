import { DEFAULT_BRAND } from './brand.mjs';

// Sign-in uses the configured public origin/prefix so Secure and scoped cookies
// are set on the address the browser will subsequently use. Without one, links stay relative.

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const TEXT = {
  de: {
    title: 'Anmelden', user: 'Benutzername', password: 'Passwort', submit: 'Anmelden', local: 'Lokaler Zugang', sso: 'Mit Keycloak anmelden', address: 'Anmeldung über',
    credentials: 'Benutzername oder Passwort ist falsch.', locked: 'Zu viele Fehlversuche. Bitte in einigen Minuten erneut versuchen.',
    invalid: 'Die Anfrage ist abgelaufen oder ungültig. Bitte erneut anmelden.',
    group: (g) => `Kein Zugriff: Dein Konto gehört nicht zur Gruppe „${g}“.`,
    'oidc-unavailable': 'Der Anmeldedienst ist nicht erreichbar. Bitte später erneut versuchen.', 'oidc-failed': 'Die Anmeldung über den Anmeldedienst ist fehlgeschlagen.',
  },
  en: {
    title: 'Sign in', user: 'Username', password: 'Password', submit: 'Sign in', local: 'Local access', sso: 'Sign in with Keycloak', address: 'Sign in through',
    credentials: 'Wrong username or password.', locked: 'Too many failed attempts. Please try again in a few minutes.',
    invalid: 'The request expired or is invalid. Please sign in again.',
    group: (g) => `No access: your account is not in the group "${g}".`,
    'oidc-unavailable': 'The sign-in service is unreachable. Please try again later.', 'oidc-failed': 'Signing in through the sign-in service failed.',
  },
};

export function buildLoginHtml({ brand = DEFAULT_BRAND, language = 'de', csrf = '', publicUrl = '', oidc = false, local = false, error = null, group = '' } = {}) {
  const t = TEXT[language === 'en' ? 'en' : 'de'];
  const target = (route) => publicUrl ? publicUrl.replace(/\/+$/, '') + '/' + route : route;
  const message = error ? (typeof t[error] === 'function' ? t[error](group) : t[error] || t.invalid) : '';
  return `<!doctype html>
<html lang="${language === 'en' ? 'en' : 'de'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(t.title)} · ${esc(brand.name)}</title>
<style>
:root { color-scheme:light dark; --bg:#f7f7f5; --fg:#1d1d1b; --muted:#6b6b66; --card:#fff; --line:#e3e3df; --bad:#b42318; --badbg:#fde8e6; --m-norm:#2a6fdb; }
@media (prefers-color-scheme: dark) { :root { --bg:#141413; --fg:#ecece8; --muted:#a3a39c; --card:#1e1e1c; --line:#33332f; --bad:#ff8a7d; --badbg:#3a1714; --m-norm:#5b95f0; } }
* { box-sizing:border-box; }
body { margin:0; min-height:100vh; display:grid; place-items:center; padding:16px; font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif; background:var(--bg); color:var(--fg); }
main { width:min(100%,380px); background:var(--card); border:1px solid var(--line); border-radius:10px; padding:24px; }
h1 { font-size:20px; margin:0 0 16px; } h2 { font-size:13px; margin:20px 0 8px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
label { display:block; margin:10px 0 4px; font-size:13px; }
input { width:100%; font:inherit; padding:9px 10px; border:1px solid var(--line); border-radius:6px; background:var(--bg); color:var(--fg); }
.btn { display:block; width:100%; margin-top:14px; padding:10px 12px; font:inherit; text-align:center; text-decoration:none; border-radius:6px; border:1px solid var(--m-norm); background:var(--m-norm); color:#fff; cursor:pointer; }
.btn.secondary { background:transparent; color:var(--m-norm); }
.btn:focus-visible, input:focus-visible { outline:2px solid var(--m-norm); outline-offset:2px; }
.error { margin:0 0 14px; padding:9px 12px; border-radius:6px; background:var(--badbg); color:var(--bad); }
</style></head><body><main>
<h1>${esc(brand.name)}</h1>
${message ? `<p class="error" role="alert">${esc(message)}</p>` : ''}
${publicUrl ? `<p>${esc(t.address)} <a href="${esc(target('login'))}">${esc(publicUrl)}</a></p>` : ''}
${oidc ? `<a class="btn" href="${esc(target('oidc/start'))}">${esc(t.sso)}</a>` : ''}
${local ? `${oidc ? `<h2>${esc(t.local)}</h2>` : ''}<form method="post" action="${esc(target('login'))}" autocomplete="on">
<input type="hidden" name="csrf" value="${esc(csrf)}">
<label for="username">${esc(t.user)}</label><input id="username" name="username" autocomplete="username" required${oidc ? '' : ' autofocus'}>
<label for="password">${esc(t.password)}</label><input id="password" name="password" type="password" autocomplete="current-password" required>
<button class="btn${oidc ? ' secondary' : ''}" type="submit">${esc(t.submit)}</button></form>` : ''}
</main></body></html>`;
}
