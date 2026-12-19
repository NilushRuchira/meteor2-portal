// SMS PDU codec (3GPP TS 23.040 / 23.038), runs in the browser so the
// router only has to pass raw hex.
//
//   decodePdu(hex)            -> { type, sender|recipient, time, text, concat, ... }
//   encodeSubmit(number, text) -> [{ pdu, tpduLength }]  (one per part)
//   smsInfo(text)             -> { encoding, parts, perPart, used }

// ------------------------------------------------------------ GSM 03.38

const GSM_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\x1bÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = { 0x0a: '\f', 0x14: '^', 0x28: '{', 0x29: '}', 0x2f: '\\', 0x3c: '[', 0x3d: '~', 0x3e: ']', 0x40: '|', 0x65: '€' };

const BASIC_INDEX = new Map([...GSM_BASIC].map((c, i) => [c, i]).filter(([c]) => c !== '\x1b'));
const EXT_INDEX = new Map(Object.entries(GSM_EXT).map(([k, v]) => [v, Number(k)]));

function septetsToText(septets) {
  let s = '';
  for (let i = 0; i < septets.length; i++) {
    const c = septets[i];
    if (c === 0x1b && i + 1 < septets.length) {
      const e = septets[++i];
      s += GSM_EXT[e] ?? GSM_BASIC[e];
    } else {
      s += GSM_BASIC[c];
    }
  }
  return s;
}

function textToSeptets(text) {
  const out = [];
  for (const ch of text) {
    if (BASIC_INDEX.has(ch)) out.push(BASIC_INDEX.get(ch));
    else if (EXT_INDEX.has(ch)) out.push(0x1b, EXT_INDEX.get(ch));
    else return null;
  }
  return out;
}

export function isGsm7(text) { return textToSeptets(text) !== null; }

// ------------------------------------------------------------ bit helpers

function hexToBytes(hex) {
  const clean = hex.replace(/\s+/g, '');
  if (!/^([0-9a-fA-F]{2})*$/.test(clean)) throw new Error('PDU is not valid hex');
  const b = new Uint8Array(clean.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(clean.substr(i * 2, 2), 16);
  return b;
}

const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

// Read `count` septets from `bytes`, starting at bit offset `bitPos` (LSB first).
function readSeptets(bytes, bitPos, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    let v = 0;
    for (let b = 0; b < 7; b++) {
      const p = bitPos + i * 7 + b;
      if ((bytes[p >> 3] >> (p & 7)) & 1) v |= 1 << b;
    }
    out.push(v);
  }
  return out;
}

function writeBits(buf, pos, value, n) {
  for (let b = 0; b < n; b++) if ((value >> b) & 1) buf[(pos + b) >> 3] |= 1 << ((pos + b) & 7);
}

function ucs2Decode(bytes) {
  let s = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  return s;
}

function semiOctets(bytes) {
  let s = '';
  for (const b of bytes) {
    s += (b & 0x0f).toString(16);
    const hi = b >> 4;
    if (hi !== 0x0f) s += hi.toString(16);
  }
  return s.toUpperCase();
}

// ------------------------------------------------------------ decoding

function alphabetOf(dcs) {
  const g = dcs >> 4;
  if (g <= 7) {
    if (dcs & 0x20) return 'compressed';
    return ['gsm7', '8bit', 'ucs2', 'gsm7'][(dcs >> 2) & 3];
  }
  if (g === 0xc || g === 0xd) return 'gsm7';
  if (g === 0xe) return 'ucs2';
  if (g === 0xf) return dcs & 0x04 ? '8bit' : 'gsm7';
  return 'gsm7';
}

class Reader {
  constructor(bytes) { this.b = bytes; this.i = 0; }
  u8() { if (this.i >= this.b.length) throw new Error('PDU too short'); return this.b[this.i++]; }
  take(n) { if (this.i + n > this.b.length) throw new Error('PDU too short'); const r = this.b.slice(this.i, this.i + n); this.i += n; return r; }
  rest() { return this.b.slice(this.i); }
}

function readAddress(r) {
  const len = r.u8(); // number of semi-octets (useful digits)
  const type = r.u8();
  const raw = r.take(Math.ceil(len / 2));
  const ton = (type >> 4) & 0x07;
  if (ton === 5) {
    // alphanumeric, GSM 7-bit packed
    return { value: septetsToText(readSeptets(raw, 0, Math.floor((len * 4) / 7))).replace(/@+$/, ''), alpha: true };
  }
  const digits = semiOctets(raw).slice(0, len);
  return { value: (ton === 1 ? '+' : '') + digits, alpha: false };
}

function readTimestamp(r) {
  const t = r.take(7);
  const d = (b) => (b & 0x0f) * 10 + (b >> 4);
  const tzRaw = t[6];
  const q = (tzRaw & 0x07) * 10 + (tzRaw >> 4);
  const tz = (tzRaw & 0x08 ? -1 : 1) * q * 15; // minutes
  const [Y, M, D, h, m, s] = [d(t[0]), d(t[1]), d(t[2]), d(t[3]), d(t[4]), d(t[5])];
  const utc = Date.UTC(2000 + Y, M - 1, D, h, m, s) - tz * 60000;
  return { date: new Date(utc), tzMinutes: tz };
}

function parseUdh(udh) {
  const out = { concat: null, ies: [] };
  let i = 0;
  while (i + 1 < udh.length) {
    const iei = udh[i]; const l = udh[i + 1]; const v = udh.slice(i + 2, i + 2 + l);
    out.ies.push({ iei, data: v });
    if (iei === 0x00 && l === 3) out.concat = { ref: v[0], total: v[1], part: v[2] };
    if (iei === 0x08 && l === 4) out.concat = { ref: (v[0] << 8) | v[1], total: v[2], part: v[3] };
    i += 2 + l;
  }
  return out;
}

function readUserData(r, dcs, udhi, udl) {
  const alpha = alphabetOf(dcs);
  const ud = r.rest();
  let udh = null; let headerOctets = 0;
  if (udhi && ud.length) {
    headerOctets = ud[0] + 1;
    udh = parseUdh(ud.slice(1, headerOctets));
  }
  let text;
  if (alpha === 'gsm7') {
    const skip = Math.ceil((headerOctets * 8) / 7);
    text = septetsToText(readSeptets(ud, skip * 7, Math.max(0, udl - skip)));
  } else if (alpha === 'ucs2') {
    text = ucs2Decode(ud.slice(headerOctets, udl));
  } else {
    const data = ud.slice(headerOctets, udl);
    text = `[binary data: ${toHex(data)}]`;
  }
  return { text, alphabet: alpha, udh };
}

export function decodePdu(hex) {
  const r = new Reader(hexToBytes(hex));
  const smscLen = r.u8();
  const smscBytes = r.take(smscLen);
  const smsc = smscLen > 1 ? ((smscBytes[0] & 0x70) === 0x10 ? '+' : '') + semiOctets(smscBytes.slice(1)) : null;
  const fo = r.u8();
  const mti = fo & 0x03;
  const udhi = !!(fo & 0x40);

  if (mti === 0) {
    // SMS-DELIVER (received)
    const oa = readAddress(r);
    const pid = r.u8();
    const dcs = r.u8();
    const ts = readTimestamp(r);
    const udl = r.u8();
    const ud = readUserData(r, dcs, udhi, udl);
    return {
      type: 'deliver', smsc, sender: oa.value, senderAlpha: oa.alpha, pid, dcs,
      time: ts.date, text: ud.text, alphabet: ud.alphabet, concat: ud.udh?.concat || null,
      flash: (dcs & 0xf3) === 0x10 || (dcs & 0xf3) === 0xf0,
    };
  }
  if (mti === 1) {
    // SMS-SUBMIT (stored outgoing / draft)
    r.u8(); // message reference
    const da = readAddress(r);
    const pid = r.u8();
    const dcs = r.u8();
    const vpf = (fo >> 3) & 0x03;
    if (vpf === 2) r.take(1); else if (vpf === 1 || vpf === 3) r.take(7);
    const udl = r.u8();
    const ud = readUserData(r, dcs, udhi, udl);
    return { type: 'submit', smsc, recipient: da.value, pid, dcs, time: null, text: ud.text, alphabet: ud.alphabet, concat: ud.udh?.concat || null };
  }
  if (mti === 2) {
    // SMS-STATUS-REPORT
    const mr = r.u8();
    const ra = readAddress(r);
    const scts = readTimestamp(r);
    const dt = readTimestamp(r);
    const st = r.u8();
    return {
      type: 'status', smsc, sender: ra.value, time: scts.date, text: `Delivery report (ref ${mr}): ${st === 0 ? 'delivered' : 'status ' + st} at ${dt.date.toLocaleString()}`,
      concat: null,
    };
  }
  throw new Error(`Unsupported PDU type ${mti}`);
}

// ------------------------------------------------------------ encoding

export function smsInfo(text) {
  const septets = textToSeptets(text);
  if (septets) {
    const used = septets.length;
    const perPart = used <= 160 ? 160 : 153;
    return { encoding: 'GSM 7-bit', used, perPart, parts: used === 0 ? 0 : used <= 160 ? 1 : Math.ceil(used / 153) };
  }
  const used = text.length; // UTF-16 code units
  return { encoding: 'Unicode (UCS-2)', used, perPart: used <= 70 ? 70 : 67, parts: used === 0 ? 0 : used <= 70 ? 1 : Math.ceil(used / 67) };
}

function encodeAddress(number) {
  const intl = number.startsWith('+');
  const digits = number.replace(/^\+/, '');
  if (!/^\d{1,20}$/.test(digits)) throw new Error('Invalid phone number');
  let sw = '';
  const d = digits.length % 2 ? digits + 'F' : digits;
  for (let i = 0; i < d.length; i += 2) sw += d[i + 1] + d[i];
  return digits.length.toString(16).padStart(2, '0') + (intl ? '91' : '81') + sw;
}

// Split GSM septets into chunks without breaking an escape (0x1B x) pair.
function chunkSeptets(septets, size) {
  const out = []; let i = 0;
  while (i < septets.length) {
    let end = Math.min(i + size, septets.length);
    if (end < septets.length && septets[end - 1] === 0x1b) end--;
    out.push(septets.slice(i, end)); i = end;
  }
  return out;
}

// Split UTF-16 text without breaking a surrogate pair.
function chunkUcs2(text, size) {
  const out = []; let i = 0;
  while (i < text.length) {
    let end = Math.min(i + size, text.length);
    const c = text.charCodeAt(end - 1);
    if (end < text.length && c >= 0xd800 && c <= 0xdbff) end--;
    out.push(text.slice(i, end)); i = end;
  }
  return out;
}

/**
 * Build SMS-SUBMIT PDUs for AT+CMGS in PDU mode.
 * Returns [{ pdu, tpduLength }] – send each with AT+CMGS=<tpduLength>.
 */
export function encodeSubmit(number, text, ref = Math.floor(Math.random() * 256)) {
  if (!text) throw new Error('Message is empty');
  const septets = textToSeptets(text);
  const gsm = septets !== null;
  const single = gsm ? septets.length <= 160 : text.length <= 70;
  const chunks = gsm
    ? (single ? [septets] : chunkSeptets(septets, 153))
    : (single ? [text] : chunkUcs2(text, 67));
  if (chunks.length > 255) throw new Error('Message too long');
  const da = encodeAddress(number);

  return chunks.map((chunk, idx) => {
    const multi = chunks.length > 1;
    const fo = 0x01 | 0x10 | (multi ? 0x40 : 0); // SUBMIT, relative VP, UDHI
    const udh = multi ? [0x05, 0x00, 0x03, ref & 0xff, chunks.length, idx + 1] : [];
    let ud; let udl;
    if (gsm) {
      const headerBits = udh.length * 8;
      const start = Math.ceil(headerBits / 7) * 7; // septet-aligned
      udl = start / 7 + chunk.length;
      const buf = new Uint8Array(Math.ceil((start + chunk.length * 7) / 8));
      udh.forEach((b, i) => { buf[i] = b; });
      chunk.forEach((s, i) => writeBits(buf, start + i * 7, s, 7));
      ud = buf;
    } else {
      const body = [];
      for (let i = 0; i < chunk.length; i++) { const c = chunk.charCodeAt(i); body.push(c >> 8, c & 0xff); }
      ud = Uint8Array.from([...udh, ...body]);
      udl = ud.length;
    }
    const tpdu =
      fo.toString(16).padStart(2, '0') +
      '00' + // message reference (set by modem)
      da +
      '00' + // PID
      (gsm ? '00' : '08') + // DCS
      'AA' + // validity: 4 days
      udl.toString(16).padStart(2, '0') +
      toHex(ud);
    return { pdu: ('00' + tpdu).toUpperCase(), tpduLength: tpdu.length / 2 };
  });
}

// USSD replies may come back as hex (UCS2) depending on the DCS.
export function decodeUssdText(str, dcs) {
  if (/^[0-9A-Fa-f]+$/.test(str) && str.length % 4 === 0 && (dcs === 72 || (dcs & 0x0c) === 0x08)) {
    try { return ucs2Decode(hexToBytes(str)); } catch { /* fall through */ }
  }
  return str;
}
