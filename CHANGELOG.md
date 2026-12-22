# Changelog

What changed for you in each version of the DeskUptime CLI. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.2.9] - 2026-12-22

### Upgrade notes

- **Pro keys are now checked by `mahope.tools`.** Version 0.2.8 cannot activate a key
  bought today. Upgrade, then run `deskuptime activate <key>`.
- **Node.js 24 or newer is required.**
- **`check` exits 2 on HTTP 4xx and 5xx**, not only when a site cannot be reached. In
  the GitHub Action, `down-count` counts those sites too.

### Added

- `deskuptime report`: a client-ready uptime report in Markdown or JSON (Pro).
- `deskuptime deactivate`: frees this machine's Pro seat for another machine.
- `deskuptime unwatch`: stops monitoring a URL and frees its slot.
- `watch --once` runs a single pass for cron, and `watch --status` shows the saved
  status without network calls.
- `headers` scans several URLs in one run, and `check` and `headers` accept `--timeout`.
- `status` shows whether your license is active, cached, unverified or rejected, and
  when it expires.
- Alerts when a site gets a new certificate or a new certificate authority. The TLS
  version and whether the certificate covers the address are shown as well.
- The curl installer finds the newest CLI release and verifies its checksum.

### Changed

- If the license server is unavailable, Pro keeps working for 7 days after the last
  successful check.
- Webhook alerts that could not be delivered are saved and sent again on the next pass.
- Alerts from a site that keeps flapping are limited to one per hour of each kind.

### Fixed

- A site that answers `HEAD` requests with 403 but loads normally is no longer reported
  as down.
- The CLI and the desktop app now count as one machine on Windows.
- `deactivate` tells the license server which product the key belongs to, like the
  other license calls.
- State and history files that cannot be read are never overwritten.
- URLs containing a password are neither saved nor shown in reports.

[0.2.9]: https://github.com/mahope/deskuptime/releases/tag/v0.2.9
