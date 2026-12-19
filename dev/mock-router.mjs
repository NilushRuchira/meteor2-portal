// Fake router for trying the portal without the real device.
//   node dev/mock-router.mjs              (listens on 127.0.0.1:8099)
//   set ROUTER=http://127.0.0.1:8099 and run server.js
// Login: root / test. Simulates ubus + modem_status replies, including the
// "AT+CMGL fails, AT+CMGR works" behaviour seen on the real router.

import http from 'node:http';
import { encodeSubmit } from '../public/js/pdu.js';

const PORT = 8099;
const SID = 'f'.repeat(32);


function deliver(from, text, minsAgo, ref) {
  // Turn SUBMIT PDUs into DELIVER PDUs with a timestamp.
  const d = new Date(Date.now() - minsAgo * 60000);
  const so = (n) => { const s = String(n).padStart(2, '0'); return s[1] + s[0]; };
  const ts = so(d.getUTCFullYear() % 100) + so(d.getUTCMonth() + 1) + so(d.getUTCDate()) + so(d.getUTCHours()) + so(d.getUTCMinutes()) + so(d.getUTCSeconds()) + '00';
  return encodeSubmit(from, text, ref).map(({ pdu }) => {
    const t = pdu.slice(2);
    const fo = parseInt(t.slice(0, 2), 16);
    const daLen = parseInt(t.slice(4, 6), 16);
    const daEnd = 6 + 2 + Math.ceil(daLen / 2) * 2;
    const da = t.slice(4, daEnd);
    const pid = t.slice(daEnd, daEnd + 2); const dcs = t.slice(daEnd + 2, daEnd + 4);
    const ud = t.slice(daEnd + 6); // skip VP
    const dfo = (0x04 | (fo & 0x40)).toString(16).padStart(2, '0');
    return '00' + dfo + da + pid + dcs + ts + ud;
  });
}

// Generated test messages (no real data).
const slots = new Map();
let i = 0;
const put = (pdus, stat) => pdus.forEach((p) => { while (slots.has(i)) i++; slots.set(i, { stat, pdu: p }); });
put(deliver('+94771234567', 'Hi! Are you coming tonight?', 30), 0);
put(deliver('+94771234567', 'ආයුබෝවන්! වණක්කම් 😀 Unicode test', 10), 0);
put(deliver('+94712223334', 'This is a long multipart message. '.repeat(8).trim(), 120, 42), 1);
put(deliver('+94712223334', 'Second long one, part order shuffled? '.repeat(6).trim(), 100, 43).reverse(), 1);
for (let n = 0; n < 8; n++) put(deliver('+9411' + (2000000 + n), `Promo message ${n + 1}`, 2000 + n * 60), 1);

function modem(cmdArg) {
  let out = 'stop log print.\n';
  for (let c of cmdArg.split(';')) {
    if (c.startsWith('+')) c = 'AT' + c;
    const say = (s) => { out += `AT command: ${c}\n${s}\n\n\n`; };
    let m;
    if (c === 'AT+CMGF=0' || c === 'AT+CMGF=1') say('OK');
    else if (c === 'AT+CPMS?') say(`+CPMS: "SM", ${slots.size}, 25, "SM", ${slots.size}, 25, "SM", ${slots.size}, 25\nOK`);
    else if ((m = c.match(/^AT\+CMGR=(\d+)$/))) {
      const s = slots.get(Number(m[1]));
      if (!s) say('+CMS ERROR: 321');
      else { say(`+CMGR: ${s.stat},, ${s.pdu.length / 2 - 1}\n${s.pdu}\n\n\nOK`); s.stat = s.stat === 0 ? 1 : s.stat; }
    } else if ((m = c.match(/^AT\+CMGD=(\d+)$/))) { slots.delete(Number(m[1])); say('OK'); }
    else if (c.startsWith('AT+CMGS=')) say('+CMGS: 17\nOK');
    else if (c.startsWith('AT+CMGL')) out += `run atcmd failed: ${c}, ret = -2\n`;
    else if (c === 'AT+CSQ') say('+CSQ: 22,99\nOK');
    else if (c === 'AT+CESQ') say('+CESQ: 99,99,255,255,25,48,30,70,60\nOK');
    else if (c === 'AT+COPS?') say('+COPS: 0,0,"Mobitel",13\nOK');
    else if (c === 'AT+CEREG?') say('+CEREG: 0,1\nOK');
    else if (c === 'AT+C5GREG?') say('+CME ERROR: 4');
    else if (c === 'ATI') say('Manufacturer: Fibocom\nModel: FG360-EAU-11\nRevision: 81107.7000.00.08.01.19\nSVN: 19\nIMEI: 123456789012345\nOK');
    else if (c.startsWith('AT+CUSD=1')) say('OK\n+CUSD: 0,"Your balance is Rs. 123.45. Valid till 2027-01-31",15');
    else if (c === 'AT+CUSD=2') say('OK');
    else say('ERROR');
  }
  return out;
}

const uciWireless = {
  radio0: { '.type': 'wifi-device', '.name': 'radio0', '.index': 0, band: '2g', channel: 'auto', htmode: 'HT40', country: 'LK' },
  radio1: { '.type': 'wifi-device', '.name': 'radio1', '.index': 1, band: '5g', channel: '36', htmode: 'VHT80' },
  default_radio0: { '.type': 'wifi-iface', '.name': 'default_radio0', '.index': 2, device: 'radio0', mode: 'ap', network: 'lan', ssid: '5G_Router', encryption: 'psk2', key: 'password123' },
  default_radio1: { '.type': 'wifi-iface', '.name': 'default_radio1', '.index': 3, device: 'radio1', mode: 'ap', network: 'lan', ssid: '5G_Router_5G', encryption: 'psk2', key: 'password123' },
};

function call(sid, obj, method, p) {
  if (obj === 'session' && method === 'login') return p.password === 'test' ? [0, { ubus_rpc_session: SID }] : [6];
  if (sid !== SID) return { error: { code: -32002, message: 'Access denied' } };
  const k = `${obj}.${method}`;
  switch (k) {
    case 'session.access': case 'session.destroy': return [0, {}];
    case 'file.exec':
      if (p.command === '/bin/modem_status') return [0, { code: 0, stdout: modem(p.params[1]) }];
      if (p.command === '/sbin/logread') return [0, { code: 0, stdout: Array.from({ length: 50 }, (_, n) => `Thu Dec 19 10:${String(n).padStart(2, '0')}:00 2026 daemon.info demo[${n}]: log line ${n}`).join('\n') }];
      if (p.command === '/sbin/reboot') return [0, { code: 0 }];
      return [6];
    case 'system.board': return [0, { hostname: '5G_modem_Gen2', model: 'MediaTek evb6890v1 (mock)', kernel: '4.19.98', release: { description: 'OpenWrt 19.07.7 r11306-c4a6851c72', target: 'mt6890/evb6890v1_64_cpe' } }];
    case 'system.info': return [0, { uptime: 93784, localtime: Math.floor(Date.now() / 1000), load: [12000, 9000, 8000], memory: { total: 512e6, free: 210e6, buffered: 10e6, cached: 80e6 }, root: { free: 120000 } }];
    case 'network.interface.dump': return [0, { interface: [
      { interface: 'loopback', up: true },
      { interface: 'lan', up: true, l3_device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], route: [], uptime: 93000 },
      { interface: 'wan', up: true, l3_device: 'ccmni2', 'ipv4-address': [{ address: '10.88.4.21', mask: 30 }], 'dns-server': ['8.8.8.8'], route: [{ target: '0.0.0.0', mask: 0 }], uptime: 90000 },
    ] }];
    case 'luci-rpc.getNetworkDevices': return [0, { ccmni2: { name: 'ccmni2', stats: { rx_bytes: 12.4e9, tx_bytes: 1.3e9 } } }];
    case 'luci-rpc.getDHCPLeases': return [0, { dhcp_leases: [
      { hostname: 'my-laptop', ipaddr: '192.168.1.120', macaddr: 'AA:BB:CC:00:11:22', expires: 40000 },
      { hostname: 'phone', ipaddr: '192.168.1.130', macaddr: 'AA:BB:CC:00:11:33', expires: 30000 },
    ] }];
    case 'luci-rpc.getWirelessDevices': return [0, { radio0: { interfaces: [{ ifname: 'wlan0', config: { ssid: '5G_Router' } }] } }];
    case 'luci-rpc.getHostHints': return [0, {}];
    case 'iwinfo.assoclist': return [0, { results: [{ mac: 'AA:BB:CC:00:11:33', signal: -52 }] }];
    case 'uci.get': return [0, { values: uciWireless }];
    case 'uci.set': Object.assign(uciWireless[p.section], p.values); return [0, {}];
    case 'uci.apply': case 'uci.delete': return [0, {}];
    default: return [3];
  }
}

http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => {
    const j = JSON.parse(b || '{}');
    const [sid, obj, method, p] = j.params || [];
    const r = call(sid, obj, method, p || {});
    const body = Array.isArray(r) ? { jsonrpc: '2.0', id: j.id, result: r } : { jsonrpc: '2.0', id: j.id, ...r };
    setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }, obj === 'file' ? 250 : 30);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`mock router on http://127.0.0.1:${PORT} (login root / test)`));
