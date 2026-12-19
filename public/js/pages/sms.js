import { esc, $, toast, confirmBox, fmtTime, errText, busy, setSmsBadge } from '../ui.js';
import { readAllParts, readStorage, groupMessages, threads, markRead, deleteIndexes, sendSms, validNumber } from '../sms.js';
import { smsInfo } from '../pdu.js';

// Messages sent from this portal are not stored on the SIM, so keep a local log.
const SENT_KEY = 'sms_sent_log';
const sentLog = () => JSON.parse(localStorage.getItem(SENT_KEY) || '[]').map((m) => ({ ...m, time: new Date(m.time) }));
function addSent(peer, text) {
  const log = JSON.parse(localStorage.getItem(SENT_KEY) || '[]');
  log.push({ id: `sent|${Date.now()}`, peer, text, time: new Date().toISOString(), out: true, local: true, indexes: [] });
  localStorage.setItem(SENT_KEY, JSON.stringify(log.slice(-300)));
}
function removeSent(id) {
  const log = JSON.parse(localStorage.getItem(SENT_KEY) || '[]').filter((m) => m.id !== id);
  localStorage.setItem(SENT_KEY, JSON.stringify(log));
}

// Senders are compared loosely so "+9477…" and "077…" land in one thread.
const peerKey = (p) => (/^\+?\d+$/.test(p) ? p.replace(/^\+?94/, '0').replace(/^\+/, '') : p);

export default {
  title: 'SMS',
  render(main) {
    let state = { msgs: [], storage: null, selected: null, composing: false, loading: false };
    let timer = null;

    main.innerHTML = `
      <div class="page-head">
        <h1>SMS</h1>
        <div class="row">
          <button class="btn" id="refresh">Refresh</button>
          <button class="btn" id="clean">Delete all read…</button>
          <button class="btn primary" id="new">New message</button>
        </div>
      </div>
      <div id="storage" class="card" style="margin-bottom:1rem"><span class="skeleton">Reading SIM storage…</span></div>
      <div class="sms">
        <div class="card threads"><div class="list" id="threads"><p class="muted" style="padding:1rem">Loading messages…</p></div></div>
        <div class="card" id="pane"><p class="muted">Select a conversation, or start a new message.</p></div>
      </div>`;

    const allMsgs = () => {
      const sim = state.msgs;
      return [...sim, ...sentLog()];
    };

    function renderStorage() {
      const s = state.storage;
      if (!s) return;
      const pct = s.total ? Math.round((s.used / s.total) * 100) : 0;
      const full = s.used >= s.total;
      $('#storage', main).innerHTML = `
        <div class="row" style="justify-content:space-between">
          <strong>SIM storage (${esc(s.mem)})</strong>
          <span class="${full ? 'pill bad' : pct >= 80 ? 'pill warn' : 'pill ok'}">${s.used} / ${s.total}</span>
        </div>
        <div class="meter ${full ? 'full' : ''}" style="margin:.5rem 0"><i style="width:${pct}%"></i></div>
        ${full ? '<div class="notice bad small"><strong>Storage is full.</strong> New SMS cannot arrive until you delete some messages. Use “Delete all read…” or delete conversations.</div>' : ''}`;
    }

    function renderThreads() {
      const list = threads(allMsgs(), peerKey);
      state.threads = list;
      setSmsBadge(list.reduce((n, t) => n + t.unread, 0));
      const el = $('#threads', main);
      if (!list.length) { el.innerHTML = '<p class="muted" style="padding:1rem">No messages.</p>'; return; }
      el.innerHTML = list.map((t) => `
        <button class="thread ${t.unread ? 'unread' : ''} ${state.selected === t.key ? 'active' : ''}" data-key="${esc(t.key)}">
          <div class="top"><span class="name">${esc(t.peer)}</span><span class="muted small">${esc(fmtTime(t.last.time))}</span></div>
          <div class="preview">${t.last.out ? 'You: ' : ''}${esc(t.last.text.slice(0, 90))}</div>
        </button>`).join('');
    }

    function composer(number = '') {
      return `
        <form id="send" class="stack" style="margin-top:1rem">
          ${number ? `<input type="hidden" id="to" value="${esc(number)}">` : `<div><label for="to">To</label><input id="to" inputmode="tel" placeholder="07XXXXXXXX or +94…" autocomplete="off"></div>`}
          <div>
            <label for="text">Message</label>
            <textarea id="text" placeholder="Type a message"></textarea>
            <div class="row" style="justify-content:space-between;margin-top:.3rem">
              <span class="counter" id="counter">0 characters</span>
              <button class="btn primary" type="submit" id="sendbtn">Send</button>
            </div>
          </div>
          <p class="muted small">Sending through the router is <strong>not yet verified</strong> on this device. Send a short test to your own phone first.</p>
        </form>`;
    }

    function bindComposer() {
      const form = $('#send', main);
      if (!form) return;
      const ta = $('#text', form);
      const upd = () => {
        const i = smsInfo(ta.value);
        $('#counter', form).textContent = i.used ? `${i.used} chars · ${i.encoding} · ${i.parts} SMS part${i.parts > 1 ? 's' : ''} (${i.perPart}/part)` : '0 characters';
      };
      ta.addEventListener('input', upd);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const to = $('#to', form).value.replace(/[\s-]/g, '');
        const text = ta.value;
        if (!validNumber(to)) { toast('Enter a valid number (digits, optional +).', 'error'); return; }
        if (!text.trim()) { toast('Message is empty.', 'error'); return; }
        const info = smsInfo(text);
        if (!(await confirmBox(`Send ${info.parts} SMS part${info.parts > 1 ? 's' : ''} to ${to}?`, { ok: 'Send' }))) return;
        const btn = $('#sendbtn', form);
        await busy(btn, async () => {
          try {
            await sendSms(to, text, (n, of) => { btn.textContent = `Sending ${n}/${of}…`; });
            addSent(to, text);
            toast('Message sent.', 'ok');
            state.composing = false; state.selected = peerKey(to);
            renderThreads(); renderPane();
          } catch (err) {
            toast(errText(err), 'error', 12000);
          }
        }, 'Sending…');
      });
    }

    function renderPane() {
      const pane = $('#pane', main);
      if (state.composing) {
        pane.innerHTML = `<h2>New message</h2>${composer()}`;
        bindComposer();
        $('#to', pane)?.focus();
        return;
      }
      const t = state.threads?.find((x) => x.key === state.selected);
      if (!t) { pane.innerHTML = '<p class="muted">Select a conversation, or start a new message.</p>'; return; }
      const canReply = validNumber(t.peer.replace(/[\s-]/g, ''));
      pane.innerHTML = `
        <div class="row" style="justify-content:space-between;margin-bottom:.8rem">
          <h2 style="margin:0">${esc(t.peer)}</h2>
          <button class="btn small danger" id="delthread">Delete conversation</button>
        </div>
        <div class="convo">
          ${t.msgs.map((m) => `
            <div class="msg ${m.out ? 'out' : ''}">${esc(m.text)}
              <div class="meta"><span>${esc(m.time ? m.time.toLocaleString() : '')}${m.local ? ' · sent from portal' : ''}${m.out && !m.local ? ' · stored on SIM' : ''}${m.complete === false ? ' · incomplete' : ''}</span>
              <button data-del="${esc(m.id)}" aria-label="Delete message">Delete</button></div>
            </div>`).join('')}
        </div>
        ${canReply ? composer(t.peer) : '<p class="muted small" style="margin-top:1rem">This sender is a name, so you can’t reply to it.</p>'}`;
      bindComposer();
      const unreadIds = t.msgs.filter((m) => m.unread).map((m) => m.id);
      if (unreadIds.length) {
        markRead(unreadIds);
        t.msgs.forEach((m) => { m.unread = false; });
        state.msgs.forEach((m) => { if (unreadIds.includes(m.id)) m.unread = false; });
        renderThreads();
      }
      pane.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => delMessages(t.msgs.filter((m) => m.id === b.dataset.del))));
      $('#delthread', pane).addEventListener('click', () => delMessages(t.msgs, `Delete all ${t.msgs.length} messages with ${t.peer}?`));
    }

    async function delMessages(msgs, question) {
      const idx = msgs.flatMap((m) => m.indexes);
      if (!(await confirmBox(question || 'Delete this message? This cannot be undone.', { ok: 'Delete', danger: true }))) return;
      try {
        if (idx.length) await deleteIndexes(idx);
        msgs.filter((m) => m.local).forEach((m) => removeSent(m.id));
        toast('Deleted.', 'ok');
        await load();
      } catch (err) { toast(errText(err), 'error', 9000); await load(); }
    }

    async function load() {
      if (state.loading) return;
      state.loading = true;
      const btn = $('#refresh', main); btn.disabled = true;
      try {
        const { storage, parts, errors } = await readAllParts((n, of) => { btn.textContent = `Reading ${n}/${of}…`; });
        state.storage = storage; state.msgs = groupMessages(parts);
        renderStorage(); renderThreads(); renderPane();
        if (errors.length) toast(`${errors.length} message(s) could not be decoded.`, 'error');
      } catch (err) {
        $('#threads', main).innerHTML = `<div class="notice bad" style="margin:1rem">${esc(errText(err))}</div>`;
      } finally {
        state.loading = false; btn.disabled = false; btn.textContent = 'Refresh';
      }
    }

    // Light poll: only re-read everything when the storage count changes.
    async function poll() {
      if (state.loading || document.hidden) return;
      try {
        const s = await readStorage();
        if (!state.storage || s.used !== state.storage.used) { await load(); if (state.storage && s.used > 0) toast('Messages updated.'); }
      } catch { /* ignore */ }
    }

    $('#refresh', main).addEventListener('click', load);
    $('#new', main).addEventListener('click', () => { state.composing = true; state.selected = null; renderThreads(); renderPane(); });
    $('#threads', main).addEventListener('click', (e) => {
      const b = e.target.closest('.thread'); if (!b) return;
      state.selected = b.dataset.key; state.composing = false; renderThreads(); renderPane();
    });
    $('#clean', main).addEventListener('click', async () => {
      const read = state.msgs.filter((m) => !m.unread && !m.out);
      if (!read.length) { toast('No read messages to delete.'); return; }
      await delMessages(read, `Delete ${read.length} read message(s) from the SIM? This cannot be undone.`);
    });

    load();
    timer = setInterval(poll, 60000);
    return () => clearInterval(timer);
  },
};
