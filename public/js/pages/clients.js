import { ubus } from '../ubus.js';
import { esc, $, errText, fmtDuration } from '../ui.js';

export default {
  title: 'Clients',
  render(main) {
    main.innerHTML = `<div class="page-head"><h1>Connected clients</h1><button class="btn" id="reload">Refresh</button></div>
      <div class="card"><div class="table-wrap" id="body"><p class="skeleton">Loading…</p></div></div>`;

    async function load() {
      const body = $('#body', main);
      try {
        const [leases, wdev, hints] = await Promise.all([
          ubus.call('luci-rpc', 'getDHCPLeases'),
          ubus.call('luci-rpc', 'getWirelessDevices').catch(() => ({})),
          ubus.call('luci-rpc', 'getHostHints').catch(() => ({})),
        ]);
        // Wi-Fi associations per interface
        const wifi = new Map();
        const ifnames = Object.values(wdev || {}).flatMap((r) => (r.interfaces || []).map((i) => ({ ifname: i.ifname, ssid: i.config?.ssid || i.iwinfo?.ssid })))
          .filter((i) => i.ifname);
        await Promise.all(ifnames.map(async ({ ifname, ssid }) => {
          try {
            const r = await ubus.call('iwinfo', 'assoclist', { device: ifname });
            (r.results || []).forEach((a) => wifi.set(a.mac.toLowerCase(), { ssid, signal: a.signal, rx: a.rx?.rate, tx: a.tx?.rate, inactive: a.inactive }));
          } catch { /* ignore */ }
        }));
        const rows = new Map();
        for (const l of leases.dhcp_leases || []) {
          const mac = (l.macaddr || '').toLowerCase();
          rows.set(mac || l.ipaddr, { name: l.hostname, ip: l.ipaddr, mac, expires: l.expires });
        }
        for (const [mac, w] of wifi) {
          if (!rows.has(mac)) {
            const h = hints?.[mac.toUpperCase()] || hints?.[mac] || {};
            rows.set(mac, { name: h.name, ip: (h.ipaddrs || h.ipv4 || [])[0], mac });
          }
        }
        const list = [...rows.values()].map((r) => ({ ...r, wifi: wifi.get(r.mac) }))
          .sort((a, b) => (b.wifi ? 1 : 0) - (a.wifi ? 1 : 0) || String(a.name || '~').localeCompare(String(b.name || '~')));
        if (!list.length) { body.innerHTML = '<p class="muted">No clients found.</p>'; return; }
        body.innerHTML = `<table>
          <thead><tr><th>Name</th><th>IP address</th><th>MAC</th><th>Connection</th><th>Lease left</th></tr></thead>
          <tbody>${list.map((c) => `<tr>
            <td>${esc(c.name || '–')}</td><td class="mono">${esc(c.ip || '–')}</td><td class="mono">${esc(c.mac || '–')}</td>
            <td>${c.wifi ? `Wi-Fi${c.wifi.ssid ? ' · ' + esc(c.wifi.ssid) : ''} · ${esc(c.wifi.signal)} dBm` : '<span class="muted">Wired / not associated</span>'}</td>
            <td>${c.expires == null ? '–' : c.expires < 0 ? 'static' : esc(fmtDuration(c.expires))}</td></tr>`).join('')}</tbody>
        </table><p class="muted small" style="margin-top:.6rem">${list.length} device(s). Wired devices show only while they hold a DHCP lease.</p>`;
      } catch (e) {
        body.innerHTML = `<div class="notice bad">${esc(errText(e))}</div>`;
      }
    }
    $('#reload', main).addEventListener('click', load);
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, 30000);
    return () => clearInterval(t);
  },
};
