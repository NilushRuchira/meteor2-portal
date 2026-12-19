import { at, splitCsv } from '../modem.js';
import { decodeUssdText } from '../pdu.js';
import { esc, $, toast, errText, busy } from '../ui.js';

const PRESETS_KEY = 'ussd_presets';
const presets = () => JSON.parse(localStorage.getItem(PRESETS_KEY) || '["*#456#"]');
const savePresets = (p) => localStorage.setItem(PRESETS_KEY, JSON.stringify(p));
const valid = (c) => /^[0-9*#]{2,30}$/.test(c);

export default {
  title: 'USSD',
  render(main) {
    main.innerHTML = `
      <div class="page-head"><h1>USSD</h1></div>
      <div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
        <form class="card" id="f">
          <h2>Run a code</h2>
          <label for="code">Code</label>
          <input id="code" inputmode="tel" placeholder="*#456#" autocomplete="off">
          <div class="row" style="margin-top:.8rem">
            <button class="btn primary" type="submit" id="run">Send</button>
            <button class="btn" type="button" id="cancel">End session</button>
            <button class="btn ghost" type="button" id="save">Save as shortcut</button>
          </div>
          <div id="presets" class="row" style="margin-top:1rem"></div>
          <p class="muted small" style="margin-top:1rem">USSD through the router is <strong>not yet verified</strong>. If the reply is empty, the modem may deliver it after the tool has already returned.</p>
        </form>
        <section class="card"><h2>Reply</h2><div id="out" class="muted">No request yet.</div></section>
      </div>`;

    const code = $('#code', main);

    function drawPresets() {
      $('#presets', main).innerHTML = presets().map((p) =>
        `<span class="row" style="gap:0"><button type="button" class="btn small" data-p="${esc(p)}">${esc(p)}</button><button type="button" class="btn small ghost" data-x="${esc(p)}" aria-label="Remove ${esc(p)}">×</button></span>`).join('');
    }
    drawPresets();

    $('#presets', main).addEventListener('click', (e) => {
      const p = e.target.closest('[data-p]')?.dataset.p;
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (p) { code.value = p; code.focus(); }
      if (x) { savePresets(presets().filter((v) => v !== x)); drawPresets(); }
    });
    $('#save', main).addEventListener('click', () => {
      const c = code.value.trim();
      if (!valid(c)) { toast('Codes may contain only digits, * and #.', 'error'); return; }
      savePresets([...new Set([...presets(), c])]); drawPresets();
    });
    $('#cancel', main).addEventListener('click', async (e) => {
      await busy(e.target, async () => {
        try { await at('AT+CUSD=2'); toast('USSD session ended.'); } catch (err) { toast(errText(err), 'error'); }
      });
    });

    $('#f', main).addEventListener('submit', async (e) => {
      e.preventDefault();
      const c = code.value.trim();
      if (!valid(c)) { toast('Codes may contain only digits, * and #.', 'error'); return; }
      const out = $('#out', main);
      out.className = ''; out.innerHTML = '<p class="skeleton">Waiting for the network…</p>';
      await busy($('#run', main), async () => {
        try {
          const [r] = await at(`AT+CUSD=1,"${c}",15`);
          const line = r.lines.find((l) => l.startsWith('+CUSD:'));
          if (line) {
            const [m, str, dcs] = splitCsv(line.slice(6));
            const text = decodeUssdText(str || '', Number(dcs));
            out.innerHTML = `<pre style="font-family:inherit;font-size:1rem">${esc(text)}</pre>
              <p class="muted small">${m === '1' ? 'The network is waiting for a reply: enter it as the code and send.' : 'Session finished.'}</p>`;
          } else {
            out.innerHTML = `<p>The modem answered <strong>${esc(r.status || '?')}</strong>${r.error ? ` (${esc(r.error)})` : ''} with no USSD text.</p>
              ${r.lines.length ? `<pre>${esc(r.lines.join('\n'))}</pre>` : ''}
              <p class="muted small">The reply probably arrived after modem_status returned. Check SMS too: some operators answer by SMS.</p>`;
          }
        } catch (err) {
          out.innerHTML = `<div class="notice bad">${esc(errText(err))}</div>`;
        }
      }, 'Sending…');
    });
  },
};
