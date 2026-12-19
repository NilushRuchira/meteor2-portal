import { ubus } from '../ubus.js';
import { at, parseCsq, parseCesq, parseCops, parseCpms, maskImei, exclusive } from '../modem.js';
import { esc, $, kv, fmtBytes, fmtDuration, errText } from '../ui.js';

function bars(dbm) {
  // RSSI from AT+CSQ: >= -65 excellent, -75 good, -85 fair, -95 poor
  const n = dbm == null ? 0 : dbm >= -65 ? 4 : dbm >= -75 ? 3 : dbm >= -85 ? 2 : dbm >= -95 ? 1 : 0;
  return `<span class="bars" role="img" aria-label="${n} of 4 bars">${[1, 2, 3, 4].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>`;
}

const fail = (e) => `<div class="notice bad small">${esc(errText(e))}</div>`;

export default {
  title: 'Dashboard',
  render(main) {
    main.innerHTML = `
      <div class="page-head"><h1>Dashboard</h1><button class="btn" id="refresh">Refresh</button></div>
      <div class="grid">
        <section class="card" id="c-signal"><h2>Signal</h2><p class="skeleton">Loading…</p></section>
        <section class="card" id="c-net"><h2>Mobile network</h2><p class="skeleton">Loading…</p></section>
        <section class="card" id="c-wan"><h2>Internet</h2><p class="skeleton">Loading…</p></section>
        <section class="card" id="c-sys"><h2>Router</h2><p class="skeleton">Loading…</p></section>
        <section class="card" id="c-data"><h2>Data usage</h2><p class="skeleton">Loading…</p></section>
        <section class="card" id="c-sms"><h2>SMS storage</h2><p class="skeleton">Loading…</p></section>
      </div>
      <section class="card" style="margin-top:1rem" id="c-detail">
        <div class="row" style="justify-content:space-between"><h2 style="margin:0">Modem details</h2>
        <div class="row"><button class="btn small" id="show3g">Band / cell info (3ginfo)</button><button class="btn small" id="showati">Modem identity</button></div></div>
        <div id="detail" style="margin-top:.6rem"></div>
      </section>`;

    let devStats = null;

    async function loadModem() {
      try {
        // Commands most likely to be unsupported go last, in case modem_status
        // stops the chain at the first failure.
        const res = await at('AT+CSQ', 'AT+COPS?', 'AT+CMGF=0', 'AT+CPMS?', 'AT+CEREG?', 'AT+CESQ', 'AT+C5GREG?');
        const get = (p) => res.find((r) => r.cmd.startsWith(p))?.lines || [];
        const csq = parseCsq(get('AT+CSQ'));
        const cesq = parseCesq(get('AT+CESQ')) || {};
        const cops = parseCops(get('AT+COPS?'));
        const cpms = parseCpms(get('AT+CPMS?'));
        const reg = (lines, pre) => {
          const v = lines.find((l) => l.startsWith(pre)); if (!v) return null;
          const s = Number(v.slice(pre.length).split(',')[1]);
          return { 1: 'Registered (home)', 5: 'Registered (roaming)', 2: 'Searching', 3: 'Denied', 0: 'Not registered', 4: 'Unknown' }[s] ?? null;
        };
        $('#c-signal', main).innerHTML = `<h2>Signal</h2>
          <div class="row" style="gap:1rem"><span class="big">${csq?.dbm != null ? csq.dbm + ' dBm' : '–'}</span>${bars(csq?.dbm)}</div>
          ${kv([
            cesq.rsrp != null && ['LTE RSRP', `${cesq.rsrp} dBm`],
            cesq.rsrq != null && ['LTE RSRQ', `${cesq.rsrq} dB`],
            cesq.nr_rsrp != null && ['5G RSRP', `${cesq.nr_rsrp} dBm`],
            cesq.nr_rsrq != null && ['5G RSRQ', `${cesq.nr_rsrq} dB`],
            cesq.nr_sinr != null && ['5G SINR', `${cesq.nr_sinr} dB`],
            ['CSQ', csq ? `${csq.rssi}` : '–'],
          ])}`;
        $('#c-net', main).innerHTML = `<h2>Mobile network</h2>${kv([
          ['Operator', esc(cops?.operator || '–')],
          ['Technology', esc(cops?.act || '–')],
          ['LTE', esc(reg(get('AT+CEREG?'), '+CEREG:') || '–')],
          ['5G', esc(reg(get('AT+C5GREG?'), '+C5GREG:') || '–')],
        ])}`;
        if (cpms) {
          const full = cpms.used >= cpms.total;
          const pct = Math.round((cpms.used / cpms.total) * 100);
          $('#c-sms', main).innerHTML = `<h2>SMS storage</h2>
            <div class="row" style="justify-content:space-between"><span class="big">${cpms.used} / ${cpms.total}</span>
            <span class="pill ${full ? 'bad' : pct >= 80 ? 'warn' : 'ok'}">${full ? 'Full' : pct + '%'}</span></div>
            <div class="meter ${full ? 'full' : ''}" style="margin:.6rem 0"><i style="width:${pct}%"></i></div>
            ${full ? '<p class="small">New messages cannot arrive. <a href="#/sms">Free up space</a></p>' : '<p class="small"><a href="#/sms">Open inbox</a></p>'}`;
        } else {
          $('#c-sms', main).innerHTML = `<h2>SMS storage</h2><p class="muted">Not available</p>`;
        }
      } catch (e) {
        $('#c-signal', main).innerHTML = `<h2>Signal</h2>${fail(e)}`;
        $('#c-net', main).innerHTML = `<h2>Mobile network</h2>${fail(e)}`;
        $('#c-sms', main).innerHTML = `<h2>SMS storage</h2>${fail(e)}`;
      }
    }

    async function loadRouter() {
      const [board, info, ifs, devs] = await Promise.allSettled([
        ubus.call('system', 'board'),
        ubus.call('system', 'info'),
        ubus.call('network.interface', 'dump'),
        ubus.call('luci-rpc', 'getNetworkDevices'),
      ]);
      if (board.status === 'fulfilled' || info.status === 'fulfilled') {
        const b = board.value || {}; const i = info.value || {};
        const mem = i.memory;
        $('#c-sys', main).innerHTML = `<h2>Router</h2>${kv([
          ['Model', esc(b.model || '–')],
          ['Firmware', esc(b.release?.description || '–')],
          ['Uptime', esc(fmtDuration(i.uptime))],
          ['Load', esc(i.load ? i.load.map((l) => (l / 65536).toFixed(2)).join(' ') : '–')],
          mem && ['Memory', esc(`${fmtBytes(mem.total - mem.free - (mem.buffered || 0) - (mem.cached || 0))} used of ${fmtBytes(mem.total)}`)],
        ])}`;
      } else {
        $('#c-sys', main).innerHTML = `<h2>Router</h2>${fail(board.reason)}`;
      }

      if (ifs.status === 'fulfilled') {
        const list = (ifs.value.interface || []).filter((x) => x.interface !== 'loopback' && x.up);
        const wan = list.filter((x) => (x.route || []).some((r) => r.target === '0.0.0.0' && r.mask === 0));
        const show = wan.length ? wan : list.filter((x) => (x['ipv4-address'] || []).length);
        $('#c-wan', main).innerHTML = `<h2>Internet</h2>
          <p><span class="pill ${wan.length ? 'ok' : 'bad'}">${wan.length ? 'Connected' : 'No default route'}</span></p>
          ${show.map((x) => kv([
            ['Interface', esc(`${x.interface} (${x.l3_device || x.device || '?'})`)],
            ['IPv4', esc((x['ipv4-address'] || []).map((a) => `${a.address}/${a.mask}`).join(', ') || '–')],
            (x['ipv6-address'] || []).length && ['IPv6', esc(x['ipv6-address'].map((a) => a.address).join(', '))],
            ['DNS', esc((x['dns-server'] || []).join(', ') || '–')],
            ['Up for', esc(fmtDuration(x.uptime))],
          ])).join('<hr style="border:0;border-top:1px solid var(--line)">')}`;
        devStats = { wanDevs: show.map((x) => x.l3_device || x.device).filter(Boolean) };
      } else {
        $('#c-wan', main).innerHTML = `<h2>Internet</h2>${fail(ifs.reason)}`;
      }

      if (devs.status === 'fulfilled') {
        const names = devStats?.wanDevs?.length ? devStats.wanDevs : ['ccmni2'];
        const rows = names.map((n) => devs.value[n]).filter(Boolean);
        $('#c-data', main).innerHTML = `<h2>Data usage</h2>
          ${rows.length ? rows.map((d) => kv([
            ['Device', esc(d.name)],
            ['Downloaded', esc(fmtBytes(d.stats?.rx_bytes))],
            ['Uploaded', esc(fmtBytes(d.stats?.tx_bytes))],
          ])).join('') : '<p class="muted">No WAN device statistics.</p>'}
          <p class="muted small">Since the interface came up (resets on reboot).</p>`;
      } else {
        $('#c-data', main).innerHTML = `<h2>Data usage</h2>${fail(devs.reason)}`;
      }
    }

    async function loadAll() {
      const btn = $('#refresh', main); btn.disabled = true;
      await Promise.allSettled([loadRouter(), loadModem()]);
      btn.disabled = false;
    }

    $('#refresh', main).addEventListener('click', loadAll);

    $('#showati', main).addEventListener('click', async (e) => {
      const d = $('#detail', main);
      d.innerHTML = '<p class="skeleton">Asking the modem…</p>';
      try {
        const [r] = await at('ATI');
        const text = r.lines.join('\n');
        d.innerHTML = `<pre id="ati">${esc(maskImei(text))}</pre>
          <button class="btn small" id="reveal" style="margin-top:.5rem">Show IMEI</button>`;
        $('#reveal', d).addEventListener('click', (ev) => {
          const pre = $('#ati', d);
          const shown = ev.target.dataset.shown === '1';
          pre.textContent = shown ? maskImei(text) : text;
          ev.target.dataset.shown = shown ? '0' : '1';
          ev.target.textContent = shown ? 'Show IMEI' : 'Hide IMEI';
        });
      } catch (err) { d.innerHTML = fail(err); }
    });

    $('#show3g', main).addEventListener('click', async () => {
      const d = $('#detail', main);
      d.innerHTML = '<p class="skeleton">Running 3ginfo-lite (can take ~10 s)…</p>';
      try {
        const r = await exclusive(() => ubus.exec('/usr/share/3ginfo-lite/3ginfo.sh'));
        let data;
        try { data = JSON.parse(r.stdout); } catch { d.innerHTML = `<pre>${esc(maskImei(r.stdout || r.stderr || 'No output'))}</pre>`; return; }
        const hide = /imei|imsi|iccid/i;
        const rows = Object.entries(data)
          .filter(([k, v]) => v !== '' && v != null && typeof v !== 'object' && !hide.test(k))
          .map(([k, v]) => [k, esc(v)]);
        d.innerHTML = `<div class="table-wrap">${kv(rows)}</div><p class="muted small">IMEI, IMSI and ICCID are hidden.</p>`;
      } catch (err) { d.innerHTML = fail(err); }
    });

    loadAll();
    const t1 = setInterval(() => { if (!document.hidden) loadRouter(); }, 15000);
    const t2 = setInterval(() => { if (!document.hidden) loadModem(); }, 30000);
    return () => { clearInterval(t1); clearInterval(t2); };
  },
};
