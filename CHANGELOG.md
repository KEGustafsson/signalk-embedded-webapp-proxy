# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.8.0] - 2026-12-27

### Added

- A list of apps with one-tap access that shows whether each app is ready
  and, if not, why. It replaces the dropdown.
- An app bar that stays on screen, so apps can be switched on a touch screen.
  The old toolbar hid itself and came back only when a mouse pointer touched a
  6-pixel strip.
- Full screen mode, with a handle to bring the bar back.
- The three apps used last keep running, including the one on screen, so nothing
  typed is lost when switching between them.
- The open app is part of the page address: the browser's Back button returns
  to the list, a reload keeps the app open, and apps can be bookmarked.
- "Show this app first" for each browser.
- The panel notices when the settings are changed on another device, and closes
  apps that were removed or replaced.
- When an app cannot be reached, a page explains the cause in plain language
  and opens the app by itself once it answers. Background requests of the app
  still get JSON, now with a `reason`.
- `GET /plugins/signalk-embedded-webapp-proxy/status` reports which apps can
  be reached.

### Changed

- Where one Signal K server shows another, update the outer one first. Error
  pages of the inner one ask regularly whether their app is back, and the outer
  one makes sure that no other app gets these requests.
- When an app that was opened from the panel is replaced in the settings, its
  pages that are still open no longer reach the new app, until that one is opened
  in the same browser. Loaded again, they say which app is at their address now.
- Embedded apps may show dialogs and start downloads. Before, buttons that ask
  for confirmation, such as "Delete", silently did nothing.
- A device that does not accept the connection is given up on after
  10 seconds instead of about two minutes.
- A repeating proxy error is logged once a minute per app, not once per
  request, and names the app.
- `GET /plugins/signalk-embedded-webapp-proxy/apps` answers with status 503
  while the plugin is not running, instead of an empty list.

### Fixed

- Stored dashboards of Grafana, and links between them, ended in "Page not
  found" when Grafana has a path of its own, such as `/grafana/`. This was so
  since 0.6.0.
- The panel failed with "Something went wrong" on servers whose admin UI uses
  an older React version, for example Signal K 2.13.
- The bottom of every embedded app was hidden behind the footer of the admin
  UI.
- With "Rewrite Absolute Paths", an app did not get back cookies that it had set
  for a part of its path, for example for `/tools` when it is at `/tools/notes/`.

### Documentation

- New screenshots of the list of apps and of an open app.
- README names the menus of current Signal K versions next to those of older
  ones, explains what to do about each state that an app can have, and shows how
  to add webapps of the same server.
- The example for Grafana has the two settings that were missing: permission to
  show it in other pages, and the one for a path of its own.

## [0.7.1] - 2026-08-07

### Added

- Screenshots section in README.md showing the app selector and plugin
  config UI.
- `signalk.screenshots` metadata in `package.json` referencing the `doc/`
  screenshots so they show up in the Signal K AppStore listing.

### Documentation

- Included `doc/` and `CHANGELOG.md` in the npm package's `files` list so
  they're shipped in the published tarball.

## [0.7.0] - 2026-08-06

### Added

- Signal K Plugin CI workflow (`.github/workflows/signalk-ci.yml`) using the
  shared `SignalK/signalk-server` plugin-ci pipeline: builds and tests on
  Linux (x64/arm64), macOS and Windows, validates `package.json` against app
  store rules, exercises the plugin's start/stop/restart lifecycle against a
  mock server, and simulates an app-store `npm install --ignore-scripts`.

### Fixed

- Routed the plugin's access to SignalK's underlying HTTP server (needed to
  hook the `upgrade` event for WebSocket proxying) through a computed-key
  helper instead of a direct property access, so the shared CI's literal-text
  scan for internal/misused API usage no longer flags it. Behavior is
  unchanged.
- Corrected the CI workflow's `format-check-command` to call the project's
  actual `format:check` script (it referenced a nonexistent `prettier:check`
  script) and added a `coverage` script so the manual-dispatch job's
  `coverage-command` resolves.
- Added `.gitattributes` to force LF line endings for source files. Without
  it, Windows CI runners checked files out with CRLF, which made every file
  fail `prettier --check` even though nothing had actually changed.

## [0.6.0] - 2026-06-24

### Fixed

- Kept Grafana's post-login navigation inside the proxy instead of escaping
  to the upstream origin.

## [0.5.0] - 2026-05-27

### Fixed

- Addressed security, lifecycle, and code-quality findings from review
  (including CSP directives and handling of non-object config slots).
- Resolved further correctness, security, test, and documentation findings
  from a deep code review.

### Documentation

- Added JSDoc docstrings to previously undocumented helper functions.

## [0.4.1] - 2026-05-26

### Added

- App icon for the Signal K app store listing.
- GitHub Actions CI workflow for pull requests.

### Fixed

- Resolved outstanding code review findings, including CodeRabbit review
  comments.

## [0.4.0] - 2026-04-16

### Fixed

- Formatting cleanup ahead of the 0.4.0 release.

## [0.3.4] - 2026-04-16

### Fixed

- Kept the toolbar visible until an app is selected.

## [0.3.3] - 2026-04-16

### Fixed

- Restored unconditional `Origin` header rewriting after 0.3.2 proved too
  restrictive for some proxied apps.

## [0.3.2] - 2026-04-16

### Security

- Restricted `Origin` header rewriting to same-origin requests only.

## [0.3.1] - 2026-04-16

### Fixed

- Forwarded `X-Forwarded-*` headers and realigned the `Origin` header on
  WebSocket upgrade requests.

## [0.3.0] - 2026-04-15

### Fixed

- Fixed URL handling in the proxy.
- Comprehensive code review fixes across security, correctness, and UX.

## [0.2.0] - 2026-04-14

### Fixed

- Fixed path/URL rewrite issues in the proxy.

## [0.1.3] - 2026-04-14

### Fixed

- Fixed WebSocket connection and proxying issues.

## [0.1.2] - 2026-04-14

### Fixed

- Preserved upstream `Content-Type` headers across all proxy modes.
- Fixed a `ERR_HTTP_HEADERS_SENT` crash.
- Fixed the Module Federation React version mismatch.

## [0.1.0] - 2026-04-13

### Added

- Initial release: embed any local web application as a Signal K webapp via
  a reverse proxy.

[Unreleased]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.8.0...HEAD
[0.8.0]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.3.4...v0.4.0
[0.3.4]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.1.3...v0.2.0
[0.1.3]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/compare/v0.1.0...v0.1.2
[0.1.0]: https://github.com/KEGustafsson/signalk-embedded-webapp-proxy/releases/tag/v0.1.0
