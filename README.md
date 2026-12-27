# signalk-embedded-webapp-proxy

SignalK embedded webapp plugin that acts as a general reverse proxy, letting you embed any web application into the SignalK admin UI.

Configure one or more applications (Portainer CE, Grafana, Node-RED, etc.). They appear as a list of apps in the SignalK webapp panel, where you can open them and switch between them with one tap.

## Screenshots

| List of apps | Open app |
| --- | --- |
| ![List of apps in the SignalK admin UI, with the state of each app](doc/webui.jpg) | ![An open app, below the bar for switching to other apps](doc/app.jpg) |

Plugin configuration:

![Plugin configuration form for an embedded app](doc/config.jpg)

## Prerequisites

- [SignalK server](https://github.com/SignalK/signalk-server) (v2.x or later)
- Node.js >= 20
- The web applications you want to embed, accessible from the SignalK host

## Installation

### Via SignalK Appstore (recommended)

1. Open the SignalK admin UI
2. Navigate to **Apps & Plugins** > **Store** (**Appstore** in older versions)
3. Search for **embedded-webapp-proxy**
4. Click **Install**
5. Restart SignalK server

### Via npm

```bash
cd ~/.signalk
npm install signalk-embedded-webapp-proxy
```

Then restart the SignalK server.

## Plugin Configuration

After installation, configure the plugin in the SignalK admin UI:

1. Navigate to **Apps & Plugins** > **Configuration** (**Server** > **Plugin Config** in older versions)
2. Find **Embedded Webapp Proxy** in the plugin list
3. Enable the plugin
4. Add one or more applications under **Web Applications**:

| Field                              | Description                                                                          | Default              |
| ---------------------------------- | ------------------------------------------------------------------------------------ | -------------------- |
| **Name**                           | Display name shown in the list of apps                                               | `My App`             |
| **Proxy Path**                     | Custom path identifier (e.g. `portainer`). When set, the app is also accessible at `/plugins/signalk-embedded-webapp-proxy/proxy/<appPath>`. Must start with a letter; only letters, digits, and hyphens allowed. Values are normalised to lowercase, so `Portainer` and `portainer` resolve to the same path; configuring two apps that differ only in case is rejected. | _(none)_ |
| **Application URL**                | URL with protocol and host required; port is optional (defaults to `80` for http, `443` for https); base path is optional — e.g. `http://192.168.1.100:9000`, `https://myapp.local/admin` | `http://127.0.0.1` |
| **Allow Self-Signed Certificates** | Accept self-signed TLS certs (HTTPS only)                                            | `false`              |
| **Rewrite Absolute Paths**         | Inject a script into HTML responses that rewrites absolute API paths (e.g. `/api/auth`) so they route through the proxy. Enable for SPAs like Portainer or Grafana — eliminates the need for `--base-url` on the target container. | `false` |
| **Proxy Timeout**                  | `apps[].timeout` — milliseconds to wait for the target before returning a 502. `0` disables the timeout. E.g. `5000` for 5 s. A device that does not accept the connection is given up on after 10 seconds at the latest. | `0` |

5. Click **Save Configuration** (**Submit** in older versions)

### Example: Portainer CE + Grafana

```json
{
  "apps": [
    {
      "name": "Portainer CE",
      "appPath": "portainer",
      "url": "https://127.0.0.1:9443",
      "allowSelfSigned": true,
      "rewritePaths": true
    },
    {
      "name": "Grafana",
      "url": "http://127.0.0.1:3000",
      "rewritePaths": true
    }
  ]
}
```

## Usage

Once the plugin is enabled and configured:

1. Open the SignalK admin UI
2. Navigate to **Webapps**
3. Click **Embedded Webapp Proxy**
4. Tap an app to open it

The list shows for each app whether it is ready and, if not, why, for example _Not running_ or _Certificate not trusted_. For this, the plugin asks each app for its start page every 15 seconds while the list is on screen. [Troubleshooting](#an-app-is-not-ready) explains what each state means and what to do about it.

**Add or change apps**, above the list, leads to the plugin configuration.

While an app is open, a bar above it lets you:

- **Switch to another app.** The three apps you used last keep running, so switching back to them is instant and nothing you typed is lost.
- **Go back to the list** with **Apps**, or with the browser's Back button.
- **Use the full screen.** The bar is then hidden; tap the small handle at the top of the screen to get it back.
- **Do more** from the **⋮** menu: reload the app, open it in a browser tab of its own, add or change apps, or show this app first whenever you open the panel in this browser. After a change of its address or of how it is reached, or when there is a second entry with the same settings, the panel asks you to choose again.

If only one app is configured, it opens right away, unless you had chosen another one to see first. The address in the browser always points to the open app, so you can bookmark it. When you leave the panel for another page of the admin UI and return with the Back button, it shows that app again.

If an app cannot be reached, a page explains the problem and what to do about it. Leave the page open: the app appears by itself as soon as it answers. Only where opening the page a second time could do harm, for example in the middle of a login, it says that the app is ready and leaves the rest to you.

When the settings are changed on another device, the panel shows the new list within a minute, and closes apps that were removed or replaced. It does not open a replacement by itself, and pages of the old app that are still open cannot reach the new one until you open that in the same browser.

## Proxy URL structure

Each application is accessible by its numeric index:

```text
/plugins/signalk-embedded-webapp-proxy/proxy/{index}/
```

If an `appPath` is configured, the app is also accessible at:

```text
/plugins/signalk-embedded-webapp-proxy/proxy/{appPath}/
```

| App | Proxy URLs |
|-----|-----------|
| First app (index 0, appPath `portainer`)  | `/plugins/signalk-embedded-webapp-proxy/proxy/0/` or `/plugins/signalk-embedded-webapp-proxy/proxy/portainer/` |
| Second app (index 1, no appPath) | `/plugins/signalk-embedded-webapp-proxy/proxy/1/` |

The list of configured apps (name, index, appPath) is also available as JSON:

```http
GET /plugins/signalk-embedded-webapp-proxy/apps
```

Whether each app can be reached right now, and if not, why:

```http
GET /plugins/signalk-embedded-webapp-proxy/status
```

```json
[
  { "index": 0, "id": "3f1c0a9be2d4", "online": true },
  { "index": 1, "id": "b07d5521c8ee", "online": false, "reason": "refused" }
]
```

`reason` is one of `refused`, `not-found`, `timeout`, `certificate`, `protocol`, `closed`, `no-page` or `unknown`. `id` is also part of the list of apps. It changes when the address of the app or the way it is reached is changed in the settings. `addressId`, in the list of apps, changes only with the address.

Background requests to an app that cannot be reached get status 502 and JSON with a `reason`, too. It is one of the same values and says why that request failed.

While the plugin is not running, all addresses in this section answer with status 503.

## Application-specific setup notes

### Grafana

Grafana does not let other pages show it unless you set `GF_SECURITY_ALLOW_EMBEDDING=true` (`allow_embedding` in `grafana.ini`). With that and `rewritePaths: true`, it works. However, if you set Grafana's `root_url` (via the `GF_SERVER_ROOT_URL` environment variable), links generated by Grafana (e.g. dashboard share links, alert notification URLs) will use that root URL as their base.

When Grafana is served through this proxy, the effective URL is:

```text
/plugins/signalk-embedded-webapp-proxy/proxy/grafana/
```

If you want Grafana-generated links to point to the proxied path, set `GF_SERVER_ROOT_URL` to match the full proxy path on your SignalK host:

```bash
docker run -d \
  -p 127.0.0.1:3001:3000 \
  --name grafana \
  --restart=always \
  -e GF_SECURITY_ALLOW_EMBEDDING=true \
  -e GF_SERVER_ROOT_URL="%(protocol)s://%(domain)s/grafana/" \
  -e GF_SERVER_SERVE_FROM_SUB_PATH=true \
  grafana/grafana
```

`GF_SERVER_SERVE_FROM_SUB_PATH` is needed for a `root_url` with a path, such as `/grafana/` here. The application URL in the plugin configuration has to end with the same path.

With `127.0.0.1` in front of the port, only the SignalK host reaches Grafana directly. To open Grafana from other devices without SignalK, too, use `-p 3001:3000`. Because of `GF_SECURITY_ALLOW_EMBEDDING`, any web page can then show it in a frame to people who can reach this port.

> **Note:** `GF_SERVER_ROOT_URL` only affects how Grafana constructs outgoing links (share URLs, email notifications, OAuth redirects). It does not change how Grafana serves its assets or API — the proxy handles that via path rewriting. If you don't need correct share links or OAuth callbacks, you can omit both `GF_SERVER_` settings. The application URL is then `http://127.0.0.1:3001/`, without a path, and `rewritePaths` stays enabled.

Plugin configuration example:

```json
{
  "name": "Grafana",
  "appPath": "grafana",
  "url": "http://127.0.0.1:3001/grafana/",
  "rewritePaths": true
}
```

### Portainer CE

Portainer's frontend makes API calls using absolute paths (e.g. `POST /api/auth`). Without path rewriting these requests bypass the proxy and hit the SignalK server, causing login to fail silently.

**Fix:** Enable **Rewrite Absolute Paths** (`rewritePaths: true`) in the plugin config. The proxy automatically injects a script into HTML responses that rewrites absolute API paths through the proxy. No `--base-url` flag is needed on the Portainer container.

```bash
# HTTPS (default for Portainer CE v2.9+)
docker run -d \
  -p 9443:9443 \
  --name portainer \
  --restart=always \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v portainer_data:/data \
  portainer/portainer-ce:lts

# HTTP (legacy / manually enabled)
docker run -d \
  -p 9000:9000 \
  --name portainer \
  --restart=always \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v portainer_data:/data \
  portainer/portainer-ce:lts \
  --http-enabled
```

> The same applies to other SPAs like Grafana that use absolute API paths. Enable `rewritePaths` for any application where login or POST requests fail silently.

### Webapps of the same SignalK server

Webapps that are installed on the same SignalK server, such as Freeboard-SK, can be in the list, too. Leave **Rewrite Absolute Paths** off for them, because they use the paths of SignalK itself. With it, Freeboard-SK, for example, does not find the server.

```json
{
  "name": "Freeboard-SK",
  "appPath": "freeboard-sk",
  "url": "http://127.0.0.1:3000/@signalk/freeboard-sk/",
  "rewritePaths": false
}
```

## Security considerations

- **Only proxy trusted internal applications.** The plugin performs no authentication of its own; any app reachable at the configured host:port will be forwarded to anyone with access to the SignalK UI.
- **iframe same-origin access.** The embedded iframe uses `allow-same-origin` in its sandbox so that cookie and session-based authentication works in proxied apps (e.g. Portainer). This means proxied content runs at the SignalK admin origin and can read admin-origin cookies, `localStorage`, and `sessionStorage`. Only configure apps you fully trust. The sandbox also lets apps show dialogs and download files: without that, “Delete” buttons that ask first would do nothing, for example. It does not protect Signal K from an app.
- **Content-Security-Policy is preserved, not stripped.** When `rewritePaths` is enabled, the proxy injects a small inline script into HTML responses. Rather than deleting the upstream app's `Content-Security-Policy` (which would also remove the app's own XSS containment), the proxy adds a per-response `nonce` to the policy's `script-src` and tags the injected script with the same nonce. A policy that already allows inline scripts via `'unsafe-inline'` is left untouched. Note: a CSP delivered via an in-page `<meta>` tag is not modified — if such an app fails to run with `rewritePaths`, configure it without `rewritePaths` (see below).
- **Replacing an app by another one.** Give the new app a different **Proxy Path**. Cookies belong to the path, and browser tabs of the old app that are still open keep using it, so both would otherwise reach the new app. The plugin stops tabs of apps that were opened from the panel, until you open the new app in the same browser. If Signal K is used without https behind another web server, that has to pass on the host with its port for this, for example with `proxy_set_header Host $http_host;` in nginx.
- **Stable numeric indices.** If one app entry fails validation, the remaining apps keep their original positional index (`/proxy/2/` stays `/proxy/2/` even if the app at index 1 was rejected) rather than silently shifting. If you change the order of the apps, a number leads to another app. In a browser that has opened both, the plugin asks once before it opens that app by its number, and refuses all other requests to that number until then. For URLs that must survive config edits, prefer a custom **Proxy Path** (`appPath`) over the numeric index.
- **Port is optional.** If omitted from the URL, the port defaults to `80` for `http` and `443` for `https`. An invalid host causes the app entry to be skipped and logged via `app.error`.
- **Cloud metadata endpoints are blocked.** The following hosts (and case/dot variants) are rejected at config-validation time to prevent SSRF against cloud instance metadata APIs:
  - `169.254.169.254` (AWS, GCP, OpenStack, DigitalOcean)
  - `metadata.google.internal` (GCP)
  - `100.100.100.200` (Alibaba Cloud)
  - `192.0.0.192` (Oracle Cloud)
  - `168.63.129.16` (Azure wireserver)

  DNS rebinding (a configured hostname later resolving to one of these IPs) is not addressed — restrict the plugin to trusted internal apps.
- **Status line discloses upstream hosts.** The plugin's status message in the SignalK admin UI lists every configured `scheme://host:port` so admins can verify their config. This means internal hostnames are visible to anyone with SignalK admin access.
- **Maximum 16 apps.** Configurations with more than 16 apps have the overflow silently dropped (with an error log per dropped entry); add a smaller second instance of the plugin if you need more.
- **Client-supplied `X-Forwarded-*` headers are not preserved.** The plugin overwrites `X-Forwarded-For` with the directly-observed remote address and accepts only `http`/`https`/`ws`/`wss` for `X-Forwarded-Proto`. Do not deploy this plugin behind another reverse proxy that you expect to extend a forwarded chain through to upstream apps.
- **Apps get one header of the plugin.** When a page is opened, `X-EWP-Via` tells the app through which entries this happened, by short ids. Another Signal K server with this plugin needs that, so that its error pages do not end up at an app that has taken its place. A web server between the two has to pass it on, as most do by default. Otherwise this protection is missing, or, with three servers in a row, these pages say that the settings were changed. If one Signal K server shows another, update the outer one first, and go back to an older version in the opposite order.
- **WebSocket support needs `app.server`.** WebSocket upgrades are proxied only when the SignalK server exposes its underlying HTTP server to the plugin. If it doesn't, HTTP proxying still works but WebSocket-dependent features (e.g. Portainer container console, Node-RED) won't; the plugin logs a warning and the status line shows _"WebSocket support unavailable"_.

## Supported applications and limitations

This plugin serves an app at a sub-path it doesn't natively know about (`/plugins/signalk-embedded-webapp-proxy/proxy/<app>/`) by rewriting HTML/headers and injecting a runtime script that reroutes absolute paths. This works well for server-rendered apps and classic SPAs (Portainer, Grafana, Node-RED), but the technique cannot intercept everything. With `rewritePaths` enabled, the following are **not** rewritten and may not work:

- **Service Workers** and code running in **Web Workers / Worklets** (the runtime patches only apply to the page context).
- **WebAssembly** fetches and **static ES module imports / `<script type="importmap">`** (resolved by the HTML parser, not a patchable JS API).
- **Subresource Integrity (`integrity=`)** assets and **`<meta>`-tag CSP** (modifying surrounding bytes or the absence of the header-CSP nonce can cause rejection).
- **Hard-coded absolute origins** (`https://my-host:3000/api`) — only same-host absolute URLs are rewritten.
- **Shadow DOM** subtrees (the MutationObserver does not pierce shadow roots).
- **Non-UTF-8 HTML.** Responses declaring a charset other than UTF-8/ASCII are streamed through unmodified (no script injection) to avoid corrupting their bytes.
- **`__Host-` cookies** keep `Path=/` (the prefix forbids any other path), so they are scoped to the whole SignalK origin rather than to the app's proxy subtree.

**Preferred approach where supported:** if the upstream app can be told its base path natively — Grafana `serve_from_sub_path` + `root_url`, Node-RED `httpRoot`, etc. — configure it that way and leave `rewritePaths` **off**. Native base-path support is strictly more robust than path rewriting (none of the limitations above apply). Use `rewritePaths` as the zero-config fallback for apps that can't be reconfigured.

## Troubleshooting

### An app is not ready

The list of apps says why. If you open the app anyway, a page in its place explains the problem, and the exact error is in the server log. Only _Page not found_ is different: the app itself answers then, so you see its own page, and nothing is logged.

| State | What it means | What to do |
| --- | --- | --- |
| Not running | The device answered, but no app is running at this address. | Start the app. If it is running, check the port number in its URL. With Docker, the port has to be published, e.g. `-p 9443:9443`. |
| Address not found | There is no device with this name on the network. | Check the spelling, or use the IP address instead of the name. |
| Not answering | The device did not answer in time. | Check that it is switched on and connected to the network, that it still has this address, and that no firewall blocks the port. |
| Certificate not trusted | The certificate cannot be verified. This is normal for apps on your own network. | If this is your own app, turn on **Allow Self-Signed Certificates**. |
| Address needs http:// | The URL starts with `https://`, but the app does not use a secure connection. | Change `https://` to `http://`. |
| Connection dropped | The app closed the connection without answering. | If the app has just been started, wait a moment. If it needs a secure connection, change `http://` to `https://`. |
| Page not found | The app is running, but it has no page at this address. | Check the last part of the URL, after the port number. |
| Not available | The app could not be opened for another reason. | Check that the app is running and that its URL is correct. |

To test whether the SignalK host reaches the app at all, run `curl http://127.0.0.1:<port>` there, with the address of the app.

### The list of apps does not appear

If the panel says that SignalK or this plugin is not running, check that the plugin is enabled in the plugin configuration.

### Login or POST requests hang

The application's frontend is making API calls with absolute paths that bypass the proxy. Enable **Rewrite Absolute Paths** (`rewritePaths: true`) in the plugin config for that app. This injects a script that rewrites `/api/...` calls to go through the proxy. See the **Portainer CE** section above.

### Container console/terminal not working (WebSocket)

- WebSocket upgrade connections are proxied automatically per app
- Ensure no upstream reverse proxy is stripping `Upgrade` / `Connection` headers

### Blank page or assets not loading

- Clear browser cache and reload
- Check the browser developer console for errors
- Ensure the application is fully started before accessing it

## Development

### Setup

```bash
git clone https://github.com/KEGustafsson/signalk-embedded-webapp-proxy.git
cd signalk-embedded-webapp-proxy
npm install
```

### Build

```bash
npm run build          # Build both plugin and UI
npm run build:plugin   # Build plugin only (TypeScript)
npm run build:ui       # Build UI only (webpack)
```

### Test

```bash
npm test               # Run all tests with coverage
npm run test:watch     # Run tests in watch mode
```

### Lint & Format

```bash
npm run lint           # Check for lint errors
npm run lint:fix       # Auto-fix lint errors
npm run format         # Format code with Prettier
npm run format:check   # Check formatting
```

### Link for local development

```bash
npm run build
cd ~/.signalk
npm link /path/to/signalk-embedded-webapp-proxy
```

Then restart SignalK server. Changes to the plugin source require rebuilding and restarting.

## License

[MIT](LICENSE)
