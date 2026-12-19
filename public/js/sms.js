// Reading, grouping, deleting and sending SMS over modem_status.

import { at, parseCpms, ATError } from './modem.js';
import { decodePdu, encodeSubmit } from './pdu.js';

const BATCH = 5; // AT+CMGR per modem_status call (keeps replies small)

export async function readStorage() {
  const res = await at('AT+CMGF=0', 'AT+CPMS?');
  const c = res.find((r) => r.cmd.startsWith('AT+CPMS'));
  const st = c && parseCpms(c.lines);
  if (!st) throw new ATError(`Could not read SMS storage${c?.error ? ': ' + c.error : ''}`);
  return st;
}

/** Read every stored message slot by slot. Returns { storage, parts, errors }. */
export async function readAllParts(onProgress) {
  const storage = await readStorage();
  const parts = [];
  const errors = [];
  if (!storage.used) return { storage, parts, errors };
  // Indexes may start at 0 or 1 depending on the modem, so scan 0..total.
  for (let i = 0; i <= storage.total && parts.length < storage.used; i += BATCH) {
    const idx = [];
    for (let n = i; n < Math.min(i + BATCH, storage.total + 1); n++) idx.push(n);
    const res = await at('AT+CMGF=0', ...idx.map((n) => `AT+CMGR=${n}`));
    // If modem_status stopped the chain early (e.g. at an empty slot), read
    // the slots it skipped one by one.
    const seen = new Set(res.map((r) => r.cmd));
    for (const n of idx) {
      if (!seen.has(`AT+CMGR=${n}`)) res.push(...(await at(`AT+CMGR=${n}`)));
    }
    for (const r of res) {
      const m = r.cmd.match(/^AT\+CMGR=(\d+)/);
      if (!m || r.status !== 'OK') continue; // empty slot -> +CMS ERROR: 321
      const index = Number(m[1]);
      const head = r.lines.find((l) => l.startsWith('+CMGR:'));
      const pdu = r.lines.find((l) => /^[0-9A-Fa-f]{10,}$/.test(l));
      if (!head || !pdu) continue;
      const stat = Number(head.slice(6).split(',')[0]);
      try {
        parts.push({ index, stat, ...decodePdu(pdu) });
      } catch (e) {
        errors.push({ index, error: e.message, pdu });
        parts.push({ index, stat, type: 'unknown', sender: '?', time: null, text: `[could not decode: ${e.message}]`, concat: null });
      }
    }
    onProgress?.(parts.length, storage.used);
  }
  return { storage, parts, errors };
}

const UNREAD_KEY = 'sms_unread_ids';
const unreadSet = () => new Set(JSON.parse(localStorage.getItem(UNREAD_KEY) || '[]'));
const saveUnread = (s) => localStorage.setItem(UNREAD_KEY, JSON.stringify([...s]));

/** Join multipart messages and work out read/unread. */
export function groupMessages(parts) {
  const map = new Map();
  for (const p of parts) {
    const peer = p.type === 'submit' ? p.recipient : p.sender;
    const key = p.concat ? `${peer}|${p.concat.ref}|${p.concat.total}` : `slot|${p.index}`;
    if (!map.has(key)) map.set(key, { key, peer, out: p.type === 'submit', parts: [], total: p.concat?.total || 1 });
    map.get(key).parts.push(p);
  }
  const unread = unreadSet();
  const msgs = [];
  for (const g of map.values()) {
    g.parts.sort((a, b) => (a.concat?.part || 0) - (b.concat?.part || 0));
    const have = new Set(g.parts.map((p) => p.concat?.part || 1));
    let text = '';
    for (let n = 1; n <= g.total; n++) {
      const p = g.parts.find((x) => (x.concat?.part || 1) === n);
      text += p ? p.text : `[part ${n} of ${g.total} not received yet]`;
    }
    const first = g.parts[0];
    const time = g.parts.map((p) => p.time).filter(Boolean).sort((a, b) => a - b)[0] || null;
    const id = `${g.peer}|${time ? time.getTime() : 'x'}|${first.concat?.ref ?? first.index}`;
    if (g.parts.some((p) => p.stat === 0)) unread.add(id); // 0 = REC UNREAD before we read it
    msgs.push({
      id, peer: g.peer || '(unknown)', out: g.out, time, text,
      indexes: g.parts.map((p) => p.index), complete: have.size === g.total,
      unread: unread.has(id), alphabet: first.alphabet, type: first.type,
    });
  }
  saveUnread(unread);
  return msgs.sort((a, b) => (b.time || 0) - (a.time || 0));
}

export function markRead(ids) {
  const s = unreadSet();
  ids.forEach((id) => s.delete(id));
  saveUnread(s);
}

/** Group messages into threads by keyFn(peer), newest thread first. */
export function threads(msgs, keyFn = (p) => p) {
  const map = new Map();
  for (const m of msgs) {
    const key = keyFn(m.peer);
    if (!map.has(key)) map.set(key, { key, peer: m.peer, msgs: [] });
    map.get(key).msgs.push(m);
  }
  return [...map.values()]
    .map((t) => {
      t.msgs.sort((a, b) => (a.time || 0) - (b.time || 0));
      return { ...t, last: t.msgs[t.msgs.length - 1], unread: t.msgs.filter((m) => m.unread).length };
    })
    .sort((a, b) => (b.last.time || 0) - (a.last.time || 0));
}

export async function deleteIndexes(indexes) {
  const failed = [];
  for (let i = 0; i < indexes.length; i += BATCH) {
    const res = await at(...indexes.slice(i, i + BATCH).map((n) => `AT+CMGD=${n}`));
    res.filter((r) => r.status !== 'OK').forEach((r) => failed.push(`${r.cmd}: ${r.error}`));
  }
  if (failed.length) throw new ATError(`Some deletes failed: ${failed.join('; ')}`);
}

export const validNumber = (n) => /^\+?\d{3,20}$/.test(n);

/**
 * Send an SMS in PDU mode. Each part is one modem_status call:
 *   AT+CMGF=0 ; AT+CMGS=<len>\r<pdu>\x1a
 * NOTE: not yet verified on this router (depends on how modem_status handles
 * the "> " prompt). Returns message references.
 */
export async function sendSms(number, text, onPart) {
  if (!validNumber(number)) throw new Error('Enter a phone number: digits only, optional leading +');
  const parts = encodeSubmit(number, text);
  const refs = [];
  for (let i = 0; i < parts.length; i++) {
    const { pdu, tpduLength } = parts[i];
    const res = await at('AT+CMGF=0', `AT+CMGS=${tpduLength}\r${pdu}\x1a`);
    const r = res.find((x) => x.cmd.startsWith('AT+CMGS'));
    const ref = r?.lines.map((l) => l.match(/\+CMGS:\s*(\d+)/)).find(Boolean);
    if (!r || r.status !== 'OK' || !ref) {
      const raw = res.map((x) => `${x.cmd.split('\r')[0]} -> ${x.status} ${x.error || ''} ${x.lines.join(' ')}`).join(' | ');
      throw new ATError(`Part ${i + 1} of ${parts.length} was not confirmed by the modem. Reply: ${raw}`);
    }
    refs.push(Number(ref[1]));
    onPart?.(i + 1, parts.length);
  }
  return refs;
}
