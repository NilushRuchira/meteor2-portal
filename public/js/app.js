import { ubus } from './ubus.js';
import { esc, $, toast, errText } from './ui.js';
import dashboard from './pages/dashboard.js';
import sms from './pages/sms.js';
import ussd from './pages/ussd.js';
import wifi from './pages/wifi.js';
import clients from './pages/clients.js';
import system from './pages/system.js';

const PAGES = { dashboard, sms, ussd, wifi, clients, system };
const NAV = [
  ['dashboard', 'Dashboard'], ['sms', 'SMS'], ['ussd', 'USSD'],
  ['wifi', 'Wi-Fi'], ['clients', 'Clients'], ['system', 'System'],
];

const app = $('#app');
let dispose = null;

function renderLogin(message) {
  dispose?.(); dispose = null;
  app.innerHTML = `
  <div class="login"><form class="card" id="login">
    <h1>Router portal</h1>
    <p class="muted small">Sign in with the router's login (the same as LuCI).</p>
    ${message ? `<div class="notice bad small">${esc(message)}</div>` : ''}
    <label for="u">Username</label><input id="u" name="u" value="root" autocomplete="username" required>
    <label for="p">Password</label><input id="p" name="p" type="password" autocomplete="current-password" required autofocus>
    <div class="row end" style="margin-top:1rem"><button class="btn primary" type="submit">Sign in</button></div>
  </form></div>`;
  $('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true; btn.textContent = 'Signing in…';
    try {
      await ubus.login($('#u').value.trim(), $('#p').value);
      route();
    } catch (err) {
      renderLogin(err.code === 6 ? 'Wrong username or password.' : errText(err));
    }
  });
}

function renderShell() {
  app.innerHTML = `
  <div class="shell">
    <nav class="nav" aria-label="Main">
      <div class="brand"><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2 20h3v-4H2zm5 0h3v-8H7zm5 0h3V8h-3zm5 0h3V4h-3z"/></svg>Router portal</div>
      ${NAV.map(([id, label]) => `<a href="#/${id}" data-id="${id}"><span>${label}</span>${id === 'sms' ? '<span class="badge" id="sms-badge" hidden></span>' : ''}</a>`).join('')}
      <div class="spacer"></div>
      <div class="who">Signed in as ${esc(ubus.user)}</div>
      <a href="#" id="logout"><span>Sign out</span></a>
    </nav>
    <main id="main"></main>
  </div>`;
  $('#logout').addEventListener('click', async (e) => {
    e.preventDefault(); await ubus.logout(); location.hash = ''; renderLogin();
  });
}

function route() {
  if (!ubus.sid) { renderLogin(); return; }
  if (!$('.shell')) renderShell();
  const id = (location.hash.match(/^#\/(\w+)/) || [])[1] || 'dashboard';
  const page = PAGES[id] || dashboard;
  document.querySelectorAll('.nav a[data-id]').forEach((a) => {
    a.classList.toggle('active', a.dataset.id === id);
    if (a.dataset.id === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  dispose?.();
  const main = $('#main');
  main.innerHTML = '';
  document.title = `${page.title} · Router portal`;
  try {
    dispose = page.render(main) || null;
  } catch (e) {
    main.innerHTML = `<div class="notice bad">${esc(errText(e))}</div>`;
  }
}

ubus.onExpired = () => { toast('Session expired. Please sign in again.', 'error'); renderLogin('Your session expired.'); };
window.addEventListener('hashchange', route);
route();
