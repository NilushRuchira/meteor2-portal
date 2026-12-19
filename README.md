# Router portal (client-only)

A web portal for the **5G_modem_Gen2** router (OpenWrt 19.07, Fibocom FG360) that
runs entirely on your PC. **Nothing is installed or changed on the router.**

```
Browser ──► node server.js (127.0.0.1:8088) ──► router /ubus (uhttpd + rpcd, already there)
                                                   ├─ file exec /bin/modem_status --at_cmd …   (SMS, USSD, signal)
                                                   ├─ system / network.interface / luci-rpc / iwinfo
                                                   └─ uci (Wi-Fi), /sbin/logread, /sbin/reboot
```

How AT commands reach the modem without installing anything: the vendor tool
`/bin/modem_status --at_cmd` is already allowed for the root login by
`luci-app-3ginfo-lite`'s ACL. The portal only sends commands from a fixed whitelist
([public/js/modem.js](public/js/modem.js)); there is no free-form AT box.

## Run

Needs Node 18+ (no npm packages).

```powershell
node server.js
```

Then open http://127.0.0.1:8088 and sign in with the router's root login.

If the router isn't at `192.168.1.1`:

```powershell
node server.js --router=http://192.168.8.1
```

### Try it without the router

```powershell
node dev/mock-router.mjs
```
```powershell
node server.js --router=http://127.0.0.1:8099 --port=8090
```

Open http://127.0.0.1:8090 and sign in as `root` / `test` (fake data).

## Pages

| Page | Source on the router | Status |
|---|---|---|
| Dashboard | `AT+CSQ`, `AT+CESQ`, `AT+COPS?`, `AT+CEREG?`, `system.*`, `network.interface dump`, `luci-rpc getNetworkDevices` | AT parts are standard; check on the device |
| SMS inbox | `AT+CMGF=0` + `AT+CMGR=<n>` slot by slot, decoded in the browser | `CMGR` in PDU mode verified |
| Delete SMS | `AT+CMGD=<n>` | Standard; check on the device |
| Send SMS | `AT+CMGS=<len>\r<pdu>\x1a` in one `modem_status` call | **Not verified** (see below) |
| USSD | `AT+CUSD=1,"<code>",15` | **Not verified** (reply may come after the tool returns) |
| Wi-Fi | `uci get/set wireless` + `uci apply` | Uses LuCI's own ACL |
| Clients | `luci-rpc getDHCPLeases`, `iwinfo assoclist` | Uses LuCI's own ACL |
| System | `system.board/info`, `/sbin/logread`, `/sbin/reboot` | Uses LuCI's own ACL |

What we know about `modem_status` (from testing on the device):
- It splits its argument on `;` and runs each command in turn (`AT+CMGF=0;+CMGR=5`).
- Settings like `AT+CMGF` persist between calls.
- `AT+CMGL` (list all) fails with `ret = -2`, so the inbox is read one slot at a time.
- It prints the IMEI for `ATI`. The portal masks it unless you click "Show IMEI".

## First checks on the real router

1. **Dashboard:** signal, operator, WAN IP and SMS storage show.
2. **SMS:** the inbox loads and the multipart messages read correctly. Opening a
   message marks it read on the SIM, which is how all SIM readers work.
3. **Free SIM space.** Storage was 25/25, so new SMS can't arrive. Delete a few old
   messages and check the counter drops.
4. **Send one short test to your own phone.** If it fails, the error shows the
   modem's raw reply. Paste that back so the send step can be adjusted.
5. **USSD:** try `*#456#`. If you get "OK" with no text, `modem_status` returned
   before the network answered.

## Security

- The server listens on `127.0.0.1` only, and `/ubus` rejects requests from other
  origins.
- The password is sent to the router to get a session, and only the session id is
  kept (in `sessionStorage`, cleared when the tab closes).
- The root login can do anything on the router. Change the root password if it was
  ever shared (`passwd` over SSH), and don't expose this portal beyond your PC.

## Files

```
server.js              local static server + /ubus proxy
public/js/ubus.js      JSON-RPC client (login, call, exec)
public/js/modem.js     modem_status wrapper, AT whitelist, reply parsers
public/js/pdu.js       SMS PDU decoder/encoder (GSM 7-bit, UCS-2, multipart)
public/js/sms.js       read / group / delete / send SMS
public/js/pages/*.js   one file per page
dev/mock-router.mjs    fake router for offline testing
```
