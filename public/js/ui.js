// Small DOM helpers shared by the pages.

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(msg, kind = 'info', ms = 4500) {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.append(box); }
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  t.textContent = msg;
  box.append(t);
  setTimeout(() => t.remove(), ms);
}

export function confirmBox(message, { ok = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'confirm';
    d.innerHTML = `<p>${esc(message)}</p><div class="row end">
      <button type="button" class="btn ghost" value="no">Cancel</button>
      <button type="button" class="btn ${danger ? 'danger' : 'primary'}" value="yes">${esc(ok)}</button></div>`;
    document.body.append(d);
    d.addEventListener('click', (e) => {
      const v = e.target.closest('button')?.value;
      if (v) { d.close(); d.remove(); resolve(v === 'yes'); }
    });
    d.addEventListener('cancel', () => { d.remove(); resolve(false); });
    d.showModal();
  });
}

export function fmtBytes(n) {
  if (n == null || isNaN(n)) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = Number(n);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i ? 2 : v < 100 && i ? 1 : 0)} ${u[i]}`;
}

export function fmtDuration(sec) {
  if (sec == null) return '–';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`].filter(Boolean).join(' ');
}

export function fmtTime(date) {
  if (!date) return '';
  const now = new Date();
  const same = date.toDateString() === now.toDateString();
  return same
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function errText(e) { return e?.message || String(e); }

// Run an async action with the button disabled and a busy label.
export async function busy(btn, fn, label = 'Working…') {
  const old = btn.textContent; btn.disabled = true; btn.textContent = label;
  try { return await fn(); } finally { btn.disabled = false; btn.textContent = old; }
}

export function setSmsBadge(n) {
  const b = $('#sms-badge');
  if (!b) return;
  b.hidden = !n; b.textContent = n || '';
}

export function kv(rows) {
  return `<dl class="kv">${rows.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
}
