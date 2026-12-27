# FreeShow Connect over the internet

## At the presentation computer

Open **Settings → Connection** and enable the browser apps you plan to use. Select an app and use **Local network** for its usual LAN address and QR code. This works without the relay. The separate Remote Clicker and automation API retain their own switches.

For someone away from the venue, select **Internet**, choose a **Session duration** and select **Start sharing**. Internet sharing starts only when you request it. **Until stopped** is the default for all four apps. It has no time limit while the presentation computer stays connected. For automatic expiry, choose **1, 4, 8, 12 or 24 hours**.

Scan the new QR code or use **Copy link**. The recipient opens the complete link in a browser. The presentation PC only needs outbound HTTPS/WebSocket access to `freeshow.ccfii.org`. No router port forwarding, account, desktop key, or local tunnel is required. LAN clients can stay connected at the same time.

For a timed link, select **Extend session** on the presentation computer before it expires. Each extension adds the original duration to the current expiry. For example, a four-hour session ending at 2 pm will end at 6 pm after one extension. The link, QR code and connected viewers stay the same. Wait for the displayed expiry to update. If confirmation fails, the old expiry still applies and you can retry. After expiry, start sharing again and send the new link.

**Treat the link like a password.** Share it directly with trusted people. Anyone with a copy can reuse it until it expires or you revoke it. Each link belongs to one app on one PC. Multiple PCs can share at once. Remote and Stage passwords still apply. Send those separately and use unique passwords for each venue. Only enter a password on a link you received from the operator you trust. The relay does not verify the operator's identity.

| App         | Internet access                                                                                                                                                                                                                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RemoteShow  | Sign in if required, follow projects and shows, control slides, scripture and playback, browse and launch media within the configured roots. Generic automation, custom actions, show/project editing, template writes and PDF thumbnail requests are blocked. Some LAN-only controls remain visible. |
| StageShow   | Choose an enabled layout. Layout passwords, selected outputs and enabled mirror items govern access. Stage clients receive presentation data including show content, timers, events and variables. Action buttons and arbitrary dynamic-value requests are disabled.                                  |
| ControlShow | See presenter notes and previews, advance, clear, and draw. The link gives control directly.                                                                                                                                                                                                          |
| OutputShow  | View the selected output as compressed JPEG frames at up to 10 fps. Internet audio is disabled.                                                                                                                                                                                                       |

On an Internet Stage link, notes, lyrics and chords display as plain text. Markup and unresolved placeholders such as `{time_}` appear literally. Stage keeps line breaks, chord transposition, built-in icons, raster thumbnails and supported layout styles. It skips custom SVG, unsupported styles and media effects. LAN Stage keeps its usual rich formatting and dynamic values.

Closing the dialog keeps sharing active. Reopen the app and select **Stop sharing and revoke link** to disconnect internet viewers while leaving LAN access available. **Replace link** invalidates the old one immediately and starts a new session with the same duration. Restarting the servers, including toggling an app in Connection settings, invalidates all links. Editing a Remote password or Stage layout invalidates the respective share. Output list changes also end Stage sharing. Quitting FreeShow, restarting the relay or losing the host connection ends sharing even for **Until stopped**.

A browser removes the fragment from its address bar on load. Reopen the original invitation after a refresh. A short interruption on the viewer side retries the same invitation without queuing live commands. Saved browser logins from other invitations are ignored. Revocation cannot erase content a recipient already received.

## Relay service

Build on a machine with this repository's Node dependencies installed. Upgrade the relay before using the 1.16.7 desktop. Hosts through 1.16.6 still get four hours on the original `/host/<app>` route. New hosts specify `?duration=until-stopped` or one of the five hour counts. An older relay rejects the new route. Viewer links and the join protocol are unchanged.

```sh
npm run build:servers:prod
npm run connect:relay
```

The standalone command is `node scripts/connect-relay.mjs`. It listens on **127.0.0.1:5598**. A minimal service directory needs only that script, `ws` 8.23.4 installed with Node.js 22+ and the four generated directories `build/electron/{remote,stage,controller,output_stream}`. Preserve that relative layout. Run one instance under a dedicated unprivileged service user. All rooms live in process memory. Check liveness locally with `curl -fsS http://127.0.0.1:5598/healthz`.

On the relay host, route the dedicated hostname through the existing cloudflared tunnel. A locally managed ingress rule before the catch-all can use the following configuration.

```yaml
- hostname: freeshow.ccfii.org
  service: http://127.0.0.1:5598
```

Require HTTPS at the edge. Preserve the public Host header, browser Origin, CF-Connecting-IP and WebSocket upgrades. Disable caching, script injection and response rewriting for the hostname. Keep the origin loopback-only. Do not route any desktop LAN ports, Companion, REST, camera feeds or unrelated services through this hostname. Use a dedicated origin with no other applications or service workers. Configure edge abuse protection for public traffic, especially upgrades. Never log message bodies, invitation links or passwords.

## Trust and limits

The public paths serve only the four built app shells and a fixed asset list. The host registers a new room over a single outbound WebSocket. A fresh 32-byte random invitation is issued for that app and never supplied by the host. A viewer sends the fragment in its first WebSocket message. No client-selected host, port, HTTP route or Socket.IO namespace is forwarded. The desktop dispatches validated messages in process to its active app with a new connection identity per viewer. Password and layout grants come from the desktop. The host and browser connections use TLS to the edge. The edge and relay can read credentials and content. This is intended for small trusted groups.

There are at most 32 host sessions, eight per source IP, 128 WebSockets total, and ten internet viewers per invitation. The desktop app's connection limit counts LAN and internet viewers together. The relay accepts up to 300 HTTP requests and 90 upgrade attempts per IP per minute. Viewer packets are capped at 32 KiB, 120 messages and 256 KiB per second. Host packets are capped at 12 MiB, 800 messages and 24 MiB per second. Large shows and slow connections can drop data or disconnect. Each app limits password or layout submissions to 20 per minute across its invitation. Ten or more rejections in a minute produce one aggregate warning without identifiers. Check upload bandwidth and viewer limits before a service.

## Checks

Run `npm run test:unit:remote` and `npm run test:unit:playback`. After building the four clients, run `npm run test:connect:browser` with Playwright Chromium installed. The tests use temporary loopback ports. Before using a live service, test on a non-production presentation PC and a phone on mobile data. Confirm that a second PC has independent links, an old link stops receiving updates after replacement or Stop, and the LAN QR still works with internet sharing off.
