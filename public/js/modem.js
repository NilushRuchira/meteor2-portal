// AT command layer over the router's own vendor tool:
//   /bin/modem_status --at_cmd 'CMD1;+CMD2;...'
// allowed for the root login by luci-app-3ginfo-lite's ACL. Nothing is
// installed on the router.
//
// Facts verified on the device:
//  - modem_status splits the argument on ';' and runs each command in turn,
//    printing "AT command: <cmd>" followed by the reply.
//  - A failing command prints "run atcmd failed: <cmd>, ret = <n>".
//  - Settings (e.g. AT+CMGF) persist between calls.
//  - AT+CMGL (list all) fails with ret = -2 (reply too large), so messages
//    are read slot by slot with AT+CMGR=<index>.
//
// Every command is checked against a whitelist before it is sent. There is
// deliberately no way to send a free-form command from the UI.

import { ubus } from './ubus.js';

const TOOL = '/bin/modem_status';

const ALLOWED = [
  /^ATI$/,
  /^AT\+CSQ$/,
  /^AT\+CESQ$/,
  /^AT\+COPS\?$/,
  /^AT\+CREG\?$/,
  /^AT\+CEREG\?$/,
  /^AT\+C5GREG\?$/,
  /^AT\+CPIN\?$/,
  /^AT\+CNUM$/,
  /^AT\+CSCA\?$/,
  /^AT\+GTCCINFO\?$/,
  /^AT\+CPMS\?$/,
  /^AT\+CMGF=[01]$/,
  /^AT\+CMGF\?$/,
  /^AT\+CSCS="(GSM|IRA|UCS2)"$/,
  /^AT\+CMGR=\d{1,3}$/,
  /^AT\+CMGD=\d{1,3}$/,
  /^AT\+CMGS=\d{1,3}\r[0-9A-F]+\x1a$/,
  /^AT\+CUSD=1,"[0-9*#]{2,30}",15$/,
  /^AT\+CUSD=2$/,
];

export class ATError extends Error {}

function check(cmd) {
  if (!ALLOWED.some((re) => re.test(cmd))) throw new ATError(`Blocked AT command: ${JSON.stringify(cmd)}`);
  if (cmd.includes(';')) throw new ATError('";" not allowed inside a command');
}

// Parse modem_status output into one entry per command.
export function parseOutput(stdout) {
  const out = [];
  let cur = null;
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.replace(/\r/g, '').trimEnd();
    let m;
    if ((m = line.match(/^AT command: (.*)$/))) {
      cur = { cmd: m[1].trim(), lines: [], status: null, error: null };
      out.push(cur);
    } else if ((m = line.match(/^run atcmd failed: (.*), ret = (-?\d+)/))) {
      cur = { cmd: m[1].trim(), lines: [], status: 'FAIL', error: `modem_status ret ${m[2]}` };
      out.push(cur);
      cur = null;
    } else if (cur && line.trim() !== '') {
      const t = line.trim();
      if (t === 'OK') cur.status = 'OK';
      else if (/^(ERROR|\+CM[ES] ERROR:.*)$/.test(t)) { cur.status = 'ERROR'; cur.error = t; }
      else cur.lines.push(t);
    }
  }
  return out;
}

// One modem_status call at a time: the AT channel is shared with the
// router's own services, so never run two in parallel.
let chain = Promise.resolve();
function serial(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

// For other tools that also use the modem (e.g. 3ginfo-lite's script).
export const exclusive = serial;

// Run one or more AT commands in a single modem_status call.
// Returns an array of { cmd, lines, status, error }.
export function at(...cmds) {
  cmds.forEach(check);
  return serial(async () => {
    const arg = cmds.map((c, i) => (i === 0 ? c : c.replace(/^AT/, ''))).join(';');
    const r = await ubus.exec(TOOL, ['--at_cmd', arg]);
    const parsed = parseOutput(r.stdout);
    if (!parsed.length) {
      throw new ATError(`No reply from modem_status (exit ${r.code})${r.stderr ? ': ' + r.stderr.trim() : ''}`);
    }
    return parsed;
  });
}

// Convenience: run a single command and return its reply lines, throwing on error.
export async function at1(cmd) {
  const [r] = await at(cmd);
  if (!r || r.status !== 'OK') throw new ATError(`${cmd}: ${r?.error || 'no OK'}`);
  return r.lines;
}

// ---------------------------------------------------------------- parsers

export function field(lines, prefix) {
  const l = lines.find((x) => x.startsWith(prefix));
  return l ? l.slice(prefix.length).trim() : null;
}

export function splitCsv(s) {
  const out = []; let cur = ''; let q = false;
  for (const ch of s) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function parseCsq(lines) {
  const v = field(lines, '+CSQ:');
  if (!v) return null;
  const [rssi, ber] = v.split(',').map(Number);
  return { rssi, dbm: rssi === 99 ? null : -113 + 2 * rssi, ber };
}

export function parseCesq(lines) {
  const v = field(lines, '+CESQ:');
  if (!v) return null;
  const n = v.split(',').map(Number);
  // rxlev,ber,rscp,ecno,rsrq,rsrp[,ss_rsrq,ss_rsrp,ss_sinr]
  const out = {};
  if (n[4] !== 255 && n[4] != null) out.rsrq = -20 + n[4] * 0.5;
  if (n[5] !== 255 && n[5] != null) out.rsrp = -141 + n[5];
  if (n.length >= 9) {
    if (n[6] !== 255) out.nr_rsrq = -43 + n[6] * 0.5;
    if (n[7] !== 255) out.nr_rsrp = -157 + n[7];
    if (n[8] !== 255) out.nr_sinr = -23 + n[8] * 0.5;
  }
  return out;
}

const ACT = {
  0: 'GSM', 2: 'UMTS', 3: 'EDGE', 4: 'HSDPA', 5: 'HSUPA', 6: 'HSPA',
  7: 'LTE', 10: 'LTE (5GC)', 11: '5G NR (SA)', 12: '5G NR', 13: 'LTE + 5G NR (NSA)',
};

export function parseCops(lines) {
  const v = field(lines, '+COPS:');
  if (!v) return null;
  const p = splitCsv(v);
  return { mode: p[0], operator: p[2] || null, act: p[3] != null ? (ACT[p[3]] || `AcT ${p[3]}`) : null };
}

export function parseCpms(lines) {
  const v = field(lines, '+CPMS:');
  if (!v) return null;
  const p = splitCsv(v);
  return { mem: p[0], used: Number(p[1]), total: Number(p[2]) };
}

// Hide the IMEI (and IMEISV) in modem info output unless revealed.
export function maskImei(text) {
  return text.replace(/(IMEI(?:SV)?:\s*)(\d{4})\d+(\d{3})/gi, '$1$2••••••••$3');
}
