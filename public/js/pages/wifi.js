import { ubus } from '../ubus.js';
import { esc, $, $$, toast, confirmBox, errText, busy, kv } from '../ui.js';

const ENC = [
  ['psk2', 'WPA2-PSK (recommended)'], ['psk-mixed', 'WPA/WPA2-PSK mixed'],
  ['sae', 'WPA3-SAE'], ['sae-mixed', 'WPA2/WPA3 mixed'], ['none', 'Open (no password)'],
];
const utf8Len = (s) => new TextEncoder().encode(s).length;

export default {
  title: 'Wi-Fi',
  render(main) {
    main.innerHTML = `<div class="page-head"><h1>Wi-Fi</h1><button class="btn" id="reload">Reload</button></div><div id="body" class="stack"><p class="skeleton">Loading…</p></div>`;

    async function load() {
      const body = $('#body', main);
      try {
        const { values } = await ubus.call('uci', 'get', { config: 'wireless' });
        const sections = Object.values(values || {}).sort((a, b) => a['.index'] - b['.index']);
        const radios = sections.filter((s) => s['.type'] === 'wifi-device');
        const ifaces = sections.filter((s) => s['.type'] === 'wifi-iface');
        if (!ifaces.length) { body.innerHTML = '<p class="muted">No Wi-Fi networks configured.</p>'; return; }
        body.innerHTML = `
          <div class="notice warn small">Saving applies the change at once. Devices connected over Wi-Fi will drop and must reconnect with the new name or password.</div>
          ${radios.map((r) => `
            <section class="card">
              <div class="row" style="justify-content:space-between"><h2 style="margin:0">Radio ${esc(r['.name'])}</h2>
              <span class="pill ${r.disabled === '1' ? 'bad' : 'ok'}">${r.disabled === '1' ? 'Off' : 'On'}</span></div>
              <div style="margin:.6rem 0">${kv([
                ['Band', esc(r.band || r.hwmode || '–')], ['Channel', esc(r.channel || 'auto')],
                ['Width', esc(r.htmode || '–')], ['Country', esc(r.country || '–')],
              ])}</div>
              ${ifaces.filter((i) => i.device === r['.name']).map(ifaceForm).join('')}
            </section>`).join('')}
          ${ifaces.filter((i) => !radios.some((r) => r['.name'] === i.device)).map((i) => `<section class="card">${ifaceForm(i)}</section>`).join('')}`;
        $$('form[data-sec]', body).forEach(bind);
      } catch (e) {
        body.innerHTML = `<div class="notice bad">${esc(errText(e))}</div>`;
      }
    }

    function ifaceForm(i) {
      const id = i['.name'];
      const enc = (i.encryption || 'none').split('+')[0];
      return `
        <form class="card" style="box-shadow:none;margin-top:.8rem" data-sec="${esc(id)}">
          <h3>${esc(i.ssid || id)} <span class="muted small">(${esc(i.mode || 'ap')}${i.network ? ' · ' + esc(i.network) : ''})</span></h3>
          <label for="ssid-${esc(id)}">Network name (SSID)</label>
          <input id="ssid-${esc(id)}" name="ssid" value="${esc(i.ssid || '')}" maxlength="32" required>
          <label for="enc-${esc(id)}">Security</label>
          <select id="enc-${esc(id)}" name="encryption">
            ${ENC.map(([v, l]) => `<option value="${v}" ${v === enc ? 'selected' : ''}>${l}</option>`).join('')}
            ${ENC.some(([v]) => v === enc) ? '' : `<option value="${esc(enc)}" selected>${esc(i.encryption)} (current)</option>`}
          </select>
          <label for="key-${esc(id)}">Password</label>
          <div class="row" style="flex-wrap:nowrap"><input id="key-${esc(id)}" name="key" type="password" value="${esc(i.key || '')}" autocomplete="new-password">
          <button type="button" class="btn small" data-show>Show</button></div>
          <label class="check"><input type="checkbox" name="hidden" ${i.hidden === '1' ? 'checked' : ''}> Hide network name</label>
          <label class="check"><input type="checkbox" name="disabled" ${i.disabled === '1' ? 'checked' : ''}> Turn this network off</label>
          <div class="row end" style="margin-top:.8rem"><button class="btn primary" type="submit">Save &amp; apply</button></div>
        </form>`;
    }

    function bind(form) {
      const sec = form.dataset.sec;
      $('[data-show]', form).addEventListener('click', (e) => {
        const k = form.elements.key; const show = k.type === 'password';
        k.type = show ? 'text' : 'password'; e.target.textContent = show ? 'Hide' : 'Show';
      });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = form.elements;
        const ssid = f.ssid.value; const key = f.key.value; const encryption = f.encryption.value;
        if (!ssid || utf8Len(ssid) > 32) { toast('SSID must be 1–32 bytes.', 'error'); return; }
        if (encryption !== 'none' && (key.length < 8 || key.length > 63)) { toast('Password must be 8–63 characters.', 'error'); return; }
        if (encryption === 'none' && !(await confirmBox('Make this network open, with no password? Anyone nearby could join.', { ok: 'Make it open', danger: true }))) return;
        if (f.disabled.checked && !(await confirmBox('Turn this Wi-Fi network off? If this PC uses it, you will lose access to the portal.', { ok: 'Turn off', danger: true }))) return;
        if (!(await confirmBox('Apply Wi-Fi changes now? Wi-Fi will restart and connected devices will drop briefly.', { ok: 'Apply' }))) return;
        const values = { ssid, encryption, hidden: f.hidden.checked ? '1' : '0', disabled: f.disabled.checked ? '1' : '0' };
        if (encryption !== 'none') values.key = key;
        await busy(e.submitter, async () => {
          try {
            await ubus.call('uci', 'set', { config: 'wireless', section: sec, values });
            if (encryption === 'none') await ubus.call('uci', 'delete', { config: 'wireless', section: sec, option: 'key' }).catch(() => {});
            await ubus.call('uci', 'apply', { rollback: false });
            toast('Saved. Wi-Fi is restarting.', 'ok');
            setTimeout(load, 4000);
          } catch (err) {
            toast(errText(err), 'error', 9000);
            await ubus.call('uci', 'revert', { config: 'wireless' }).catch(() => {});
          }
        }, 'Applying…');
      });
    }

    $('#reload', main).addEventListener('click', load);
    load();
  },
};
