# LocalSwitch 2.4.0 · Local proxy switching

[简体中文](README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md)　·　[♡ Sponsor LocalSwitch](#sponsor)

A Chrome Manifest V3 extension for switching local proxies, routing by domain, and diagnosing failed requests. Requires Chrome 106 or later. The extension runs directly from its source files and needs no build or runtime dependencies.

[Domain selection](main-domain.png) · [Add rule confirmation](confirm.png) · [Timeout alerts](timeout.png) · [Failed requests](failures.png) · [Popup](popup.png) · [Settings](options.png) · [Privacy statement (Simplified Chinese)](PRIVACY.md)

## Install or upgrade

1. Open `chrome://extensions/` and enable **Developer mode**.
2. Select **Load unpacked** and choose the repository's `extension` folder. If using a ZIP, extract it to a permanent location and select the folder that directly contains `manifest.json`.
3. To upgrade an unpacked copy, use the reload button on its extension card and check that the version is 2.4.0. Uninstalling clears local data. Loading from a different folder may change the extension ID and leave existing settings under the old ID.
4. Pin LocalSwitch to the toolbar. Chrome keeps its current proxy configuration until you select a mode. You can enable **Auto** immediately, with direct connections as the initial fallback.

## Interface language

LocalSwitch follows Chrome's interface language by default and falls back to English if the language is unsupported. Use the language menu at the top of Settings to pick 简体中文, English, 日本語, 한국어, or **Use browser language**. This preference stays on the device and is excluded from proxy backups. The extension name and description on Chrome's extensions page always follow Chrome's language.

## Switch modes and add domains

**Failed page resources.** Enable Monitor and reload the page. The badge and popup show affected domains, resource types, reduced addresses and network or HTTP errors. This includes images, scripts, stylesheets, fonts, media, objects and subframes. HTTP errors from ordinary API calls are excluded. Choose Add to review the rule or Not now to dismiss the suggestion. HTTP and element errors are unchecked by default. No prompt is inserted into the website.

For resources that fail even after an HTTP success, enable **Detect element errors**, grant the separate optional `scripting` permission and reload. A bundled isolated listener observes image, external script, stylesheet and media errors in regular top-level HTTP(S) pages without reading page text or changing the page. A proxy may not resolve missing files, invalid formats or site policy restrictions.

From 2.4.0, monitoring also covers WebSocket handshakes and polling requests at the default `/socket.io/` endpoint. Network errors, HTTP errors when Chrome exposes a status, and slow responses appear as WebSocket or Socket.IO. Chrome may report a rejected handshake only as a generic connection failure. Query parameters are used only for in-memory classification and are not stored. Connection closure, message frames, WebTransport, WebRTC, and ordinary API HTTP errors are outside this release.

Hosts covered by an enabled explicit rule or an unexpired temporary rule are omitted from failure suggestions, timeout alerts and badge counts. Saving a rule clears matching alerts across tabs. The fallback alone does not count as a rule. After disabling or deleting a rule, new failures can appear again.

[LocalSwitch · 2.4.0](elements.png)

- Add a local proxy in Settings using `127.0.0.1` or `::1`, the service port, and the protocol Chrome uses to connect to it (HTTP, HTTPS, SOCKS4, or SOCKS5). LocalSwitch requires an existing proxy service. It stores no proxy credentials.
- **Global** sends traffic that Chrome can proxy through the selected local proxy. The selector switches the active proxy immediately. **Direct** forces a direct connection. **Release control** removes LocalSwitch's proxy settings so Chrome can use its previous configuration, including a system proxy if configured. LocalSwitch can control proxies in regular Chrome windows only.
- **Auto** tries temporary rules first, then enabled saved rules from top to bottom, then the fallback. The popup's proxy selector sets the destination for quick additions. Saved rules keep their own destinations.
- **Add proxy & reload** previews the domain, destination, and scope. By default, it selects the registrable domain and includes its subdomains. Adding `www.anthropic.com` therefore covers both `anthropic.com` and `api.anthropic.com`. Deselect the main-domain option to keep the original hostname and its subdomains, or choose the exact-host scope to match the original hostname only. Cancel or press Esc to dismiss the preview. Confirming enables Auto, places the new or matching rule at the top, and attempts a reload. **Undo last add** restores the previous rules and mode until the next configuration edit, mode switch, or end of the session.
- **Use direct here** applies the same domain/scope preview and creates a top-priority saved rule whose destination is **Direct**, then enables Auto. When a saved rule matches without a covering temporary rule, **Disable matched rule & reload** disables only that rule; later rules or the fallback take over.
- Single and batch temporary actions share a 5, 30, or 60-minute duration. They apply immediately and reload without a preview or main-domain shortening, and do not create saved rules. Rules cover the original hostname and its subdomains across regular tabs in Auto mode and can be canceled early. **Save rule** preserves the hostname, scope, and destination in a permanent rule that can be undone. PAC enforces expiration. Chrome may still use an unexpired temporary rule before LocalSwitch starts after a restart.

Quick additions attempt to reload the current page. Switching modes or changing the Global proxy retries the current page only while it is loading. LocalSwitch uses the pending URL, including its path and query, when the new document has yet to open. Once the document opens, it can reload while bypassing the cache. It skips ambiguous or inactive tabs and detected form submissions. Check the address bar before a manual reload. Reloading may discard unsaved input.

## Diagnose slow or failed requests

1. Turn on **Monitor** in the popup and grant the optional permissions. Monitoring starts with new requests, so reload the affected page. Restricting site access may hide cross-origin failures.
2. Under **Timeout alerts** in Settings, enter a whole number from 1 to 25 seconds. The default is 5 seconds. Set 0 to keep actual errors and turn off early alerts. This setting is included in backups.
3. The badge counts distinct domains on the current page that have failed or are still awaiting response headers past the threshold. Alerts clear when headers arrive. If a network error follows, it replaces the alert without double counting. Alerts neither interrupt requests nor change routing. Browser suspension may delay alerts, and the setting leaves Chrome's connection timeout unchanged.
4. Use **+** or select multiple domains to add them. The confirmation applies the selected scope to the batch and combines matching registrable domains by default. You can also apply a temporary proxy, copy domains, or ignore them. Remove ignored domains in Settings.
5. DNS failures, timeouts, and refused or reset connections may appear. Proxy failures are flagged for inspection and left unselected by default. Ad blocking, manual cancellation, certificate errors, and loopback requests are excluded. Chrome-protected pages, requests outside granted permissions, and some long requests spanning background suspension may be unavailable. The list shows up to 32 domains per page and five distinct URLs per domain. A failure alone does not establish that the domain needs a proxy.

Turning off **Monitor** clears diagnostics and requests removal of the optional permissions. Release proxy control separately if needed.

## Rules and backups

| Rule | Example | Match |
| --- | --- | --- |
| Exact hostname | `example.com` | This hostname only |
| Domain and subdomains | `example.com` | The hostname and all subdomain levels |
| Wildcard | `*.example.com` | Subdomains of `example.com`, excluding the base domain. `?` matches one character. |
| Domain regex | `^api[0-9]+\.example\.com$` | Hostnames such as `api1.example.com` |

Rules match hostnames case-insensitively. Use ASCII or Punycode for internationalized domains. PAC cannot route HTTPS requests by path or query. Saved rules from older versions, manual edits, and temporary rules retain the chosen hostname. Quick additions resolve a registrable domain locally using the bundled [Public Suffix List](https://publicsuffix.org/list/). For example, `static.team.github.io` becomes `team.github.io`. IP addresses, single-label hostnames, and unknown suffixes stay as entered. Check the preview for shared hosting domains.

Wildcards allow up to two asterisks. Regular expressions are limited to 160 ASCII characters, two quantifiers, eight alternation separators, and explicit repetition counts up to 99. Backreferences, lookarounds, and repeated groups are unsupported. You can save up to 32 proxies, 500 rules (50 regular expressions), 100 temporary rules, and 500 ignored domains.

You can search, reorder, and disable rules, or select filtered rules to enable, disable, delete, or retarget them in bulk. The match tester simulates saved rules and the fallback locally without making a network request. LocalSwitch JSON backups are limited to 1 MiB, include `schemaVersion:1`, and remain compatible with older backups. Import previews additions, updates, and removals for replacement or merging. Merge preserves current-only entries, uses imported values for matching keys, and appends new entries; invalid merges are blocked while replacement remains available. Confirming downloads `localswitch-before-import.json` first. Only import trusted files. Backups exclude permissions, diagnostics, temporary rules, undo history, and the interface language. SwitchyOmega backups use a different format.

## Permissions and development

Required permissions are `proxy`, `storage`, and `activeTab`. Monitor optionally requests `webRequest` plus HTTP/HTTPS and WS/WSS handshake access. LocalSwitch uses no remote PAC, telemetry, cloud sync, or request bodies. Your chosen proxy may see or forward traffic. [Privacy statement (Simplified Chinese)](PRIVACY.md)

- Run `npm test` with Node.js 22 or later for unit tests.
- Run `npm run test:browser` with Playwright 1.58.2 and the matching Chrome for Testing. Set `PLAYWRIGHT_PATH` if using an existing Playwright installation. The browser tests use a temporary profile, local services, and locally resolved `.test` domains.
- `npm run test:languages` checks browser-language detection, all four languages, saved settings and proxy status.
- Run `npm run test:diagnostics` for timeout alerts and failed-request actions with pregranted permissions in a temporary copy. This does not exercise Chrome's native permission prompt. Run `npm run test:loading` to check retries while the main document or a subresource is loading.
- Run `npm run test:protocols` against local WebSocket Upgrade and Socket.IO services for 101 responses, handshake failures, polling HTTP errors, slow-response cleanup, ordinary API exclusion, and redaction.
- Run `node scripts/build-suffixes.mjs` to regenerate `extension/public-suffixes.js` offline from `public_suffix_list.dat`. The bundled list uses MPL 2.0. [License for the bundled list](extension/MPL-2.0.txt)

<a id="sponsor"></a>

## Sponsor LocalSwitch

If LocalSwitch helps you, consider supporting its development and maintenance. Sponsorship is optional. All features are free to use.

**[Sponsor via PayPal ↗](https://paypal.me/klj890)**

## License

The original LocalSwitch code, documentation and artwork are available under the [MIT License](LICENSE). Commercial use, modification and redistribution are allowed. Include the copyright and license notices in copies or substantial portions.

The following files remain under the [MPL 2.0](extension/MPL-2.0.txt).

[public_suffix_list.dat](public_suffix_list.dat) · [extension/public-suffixes.js](extension/public-suffixes.js)
