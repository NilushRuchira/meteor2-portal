import { ubus } from '../ubus.js';
import { esc, $, toast, confirmBox, errText, kv, fmtDuration, fmtBytes, busy } from '../ui.js';

export default {
  title: 'System',
  render(main) {
    main.innerHTML = `
      <div class="page-head"><h1>System</h1></div>
      <div class="grid">
        <section class="card" id="info"><h2>Router</h2><p class="skeleton">Loading…</p></section>
        <section class="card">
          <h2>Restart</h2>
          <p class="muted small">Reboots the router. Internet and Wi-Fi drop for about a minute.</p>
          <button class="btn danger" id="reboot">Reboot router</button>
        </section>
        <section class="card">
          <h2>Security</h2>
          <p class="small">If the root password was ever shared, change it from an SSH session with <code>passwd</code>.</p>
          <p class="small">Keep this portal on your own PC. It listens only on <code>127.0.0.1</code>.</p>
        </section>
      </div>
      <section class="card" style="margin-top:1rem">
        <div class="row" style="justify-content:space-between">
          <h2 style="margin:0">System log</h2>
          <div class="row"><input id="filter" placeholder="Filter…" style="width:14rem"><button class="btn small" id="logbtn">Load log</button></div>
        </div>
        <div id="log" style="margin-top:.6rem"><p class="muted small">Click “Load log” to read the last log lines.</p></div>
      </section>`;

    let logLines = [];
    const drawLog = () => {
      const f = $('#filter', main).value.toLowerCase();
      const lines = f ? logLines.filter((l) => l.toLowerCase().includes(f)) : logLines;
      $('#log', main).innerHTML = `<pre class="log">${esc(lines.slice(-400).join('\n') || '(nothing)')}</pre>`;
      const pre = $('.log', main); pre.scrollTop = pre.scrollHeight;
    };

    (async () => {
      try {
        const [b, i] = await Promise.all([ubus.call('system', 'board'), ubus.call('system', 'info')]);
        $('#info', main).innerHTML = `<h2>Router</h2>${kv([
          ['Hostname', esc(b.hostname)], ['Model', esc(b.model)], ['Firmware', esc(b.release?.description)],
          ['Kernel', esc(b.kernel)], ['Target', esc(b.release?.target)],
          ['Uptime', esc(fmtDuration(i.uptime))], ['Local time', esc(new Date(i.localtime * 1000).toISOString().replace('T', ' ').slice(0, 19))],
          ['Memory free', esc(fmtBytes(i.memory?.free + (i.memory?.cached || 0)))],
          i.root && ['Overlay free', esc(fmtBytes(i.root.free * 1024))],
        ])}`;
      } catch (e) { $('#info', main).innerHTML = `<h2>Router</h2><div class="notice bad">${esc(errText(e))}</div>`; }
    })();

    $('#logbtn', main).addEventListener('click', async (e) => {
      await busy(e.target, async () => {
        try {
          const r = await ubus.exec('/sbin/logread');
          logLines = (r.stdout || '').split('\n').filter(Boolean);
          drawLog();
        } catch (err) { $('#log', main).innerHTML = `<div class="notice bad">${esc(errText(err))}</div>`; }
      }, 'Loading…');
    });
    $('#filter', main).addEventListener('input', () => { if (logLines.length) drawLog(); });

    $('#reboot', main).addEventListener('click', async (e) => {
      if (!(await confirmBox('Reboot the router now? Internet and Wi-Fi will be down for about a minute.', { ok: 'Reboot', danger: true }))) return;
      await busy(e.target, async () => {
        try {
          await ubus.exec('/sbin/reboot');
          toast('Rebooting… sign in again in about a minute.', 'ok', 10000);
        } catch (err) { toast(errText(err), 'error'); }
      }, 'Rebooting…');
    });
  },
};
