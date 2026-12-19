// Minimal client for the router's ubus JSON-RPC endpoint (/ubus), reached
// through the local proxy in server.js.

const NULL_SID = '00000000000000000000000000000000';
const STATUS = {
  1: 'Invalid command', 2: 'Invalid argument', 3: 'Method not found',
  4: 'Not found', 5: 'No data', 6: 'Permission denied', 7: 'Timeout',
  8: 'Not supported', 9: 'Unknown error', 10: 'Connection failed',
};

export class UbusError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

let seq = 1;

export const ubus = {
  sid: sessionStorage.getItem('ubus_sid') || null,
  user: sessionStorage.getItem('ubus_user') || null,
  onExpired: null,

  async raw(sid, object, method, params = {}) {
    let r;
    try {
      r = await fetch('/ubus', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: seq++, method: 'call', params: [sid, object, method, params] }),
      });
    } catch (e) {
      throw new UbusError('Local portal server is not running.', 'network');
    }
    let j;
    try { j = await r.json(); } catch { throw new UbusError(`Bad reply from router (HTTP ${r.status})`, 'http'); }
    if (j.proxy_error) throw new UbusError(j.proxy_error, 'proxy');
    if (j.error) {
      // -32002 = access denied (expired session or missing ACL)
      throw new UbusError(j.error.message || 'RPC error', j.error.code);
    }
    const [code, data] = j.result || [];
    if (code !== 0) throw new UbusError(`${object}.${method}: ${STATUS[code] || 'error ' + code}`, code);
    return data ?? {};
  },

  async call(object, method, params = {}) {
    if (!this.sid) throw new UbusError('Not logged in', 'auth');
    try {
      return await this.raw(this.sid, object, method, params);
    } catch (e) {
      if (e.code === -32002 && object !== 'session') {
        // Distinguish "session expired" from "this call is not allowed".
        const alive = await this.raw(this.sid, 'session', 'access', {}).then(() => true, () => false);
        if (!alive) { this.clear(); this.onExpired?.(); throw new UbusError('Session expired. Please log in again.', 'auth'); }
        throw new UbusError(`${object}.${method}: not allowed for this login`, 6);
      }
      throw e;
    }
  },

  async login(username, password) {
    const r = await this.raw(NULL_SID, 'session', 'login', { username, password, timeout: 1800 });
    if (!r.ubus_rpc_session) throw new UbusError('Login failed', 'auth');
    this.sid = r.ubus_rpc_session;
    this.user = username;
    sessionStorage.setItem('ubus_sid', this.sid);
    sessionStorage.setItem('ubus_user', username);
    return r;
  },

  async logout() {
    if (this.sid) await this.raw(this.sid, 'session', 'destroy', {}).catch(() => {});
    this.clear();
  },

  clear() {
    this.sid = null; this.user = null;
    sessionStorage.removeItem('ubus_sid');
    sessionStorage.removeItem('ubus_user');
  },

  // rpcd "file exec": runs a program allowed by the router's ACL files.
  async exec(command, params) {
    const args = { command };
    if (params && params.length) args.params = params;
    return this.call('file', 'exec', args); // { code, stdout, stderr }
  },
};
