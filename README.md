# DeskUptime

**Desktop website monitor.** Check uptime, SSL certificates, and content changes from your terminal or desktop — no monthly SaaS fees.

```
npx @mahope/deskuptime check https://example.com
```

```
🔍 Checking 1 URL(s)...

✅ https://example.com
   Status:   200 — UP
   Response: 96ms
   🔒 SSL:     90d ✅
   🏷️ Issuer: SSL Corporation
   📜 Certificate covers example.com
   🔐 TLS: TLSv1.3 — TLS_AES_256_GCM_SHA384
   — Content: 559 bytes
```

<sub>A real run, pasted as it came. The day count falls as the certificate does.</sub>

## Features

- **Uptime checking** — HTTP status code + response time measurement
- **SSL certificate validation** — expiry countdown, issuer, hostname coverage and the negotiated TLS version, in the terminal and in `--json`
- **Content change detection** — SHA-256 hash comparison between checks
- **Cross-platform** — CLI (npm) + desktop app (Tauri, Mac/Windows)
- **Universal** — works on any website, any CMS, any stack
- **Free CLI** — check URLs from your terminal, no account needed

## Quick start

```bash
# Check a single URL
npx @mahope/deskuptime check https://yoursite.com

# Check multiple URLs
npx @mahope/deskuptime check https://site1.com https://site2.com

# Machine-readable output for scripts/CI (exit code 2 if any site is down)
npx @mahope/deskuptime check https://yoursite.com --json | jq '.[0].sslDaysRemaining'

# Budget the whole check — request, TLS handshake and page read (default 15s)
npx @mahope/deskuptime check https://yoursite.com --timeout 30000

# Security-header scan as JSON — pipe it into your own tooling
npx @mahope/deskuptime headers https://yoursite.com --json | jq '.security'

# Scan several sites in one run — as many URLs as you like, like `check`
npx @mahope/deskuptime headers https://kunde1.dk https://kunde2.dk

# `headers --timeout` gives up on a single slow response (per response, not per call)
npx @mahope/deskuptime headers https://yoursite.com --timeout 5000

# Monitor URLs in the background — alerts on UP/DOWN/SSL/content changes (free, up to 3 URLs)
npx @mahope/deskuptime watch https://yoursite.com --interval 300

# Run a single monitoring pass (great for cron) and exit
npx @mahope/deskuptime watch https://yoursite.com --once

# Show current status of monitored URLs without checking
npx @mahope/deskuptime watch --status
npx @mahope/deskuptime unwatch https://yoursite.com   # stop monitoring, free the slot

# Show help
npx @mahope/deskuptime --help
```

Watch mode stores state in `~/.deskuptime/state.json` (or the native user profile on Windows) and resumes where it left off.
The first pass records a baseline for every URL. `--once` runs exactly one pass, saves state, and exits with code `0` when all monitored URLs are healthy, `2` when any URL is DOWN, or `1` for invalid usage. `watch --status` only reads the saved state and never contacts monitored URLs. `unwatch <url>` stops monitoring a URL and frees its slot — its 35-day uptime history is kept, and monitoring it again starts the counters from zero.
It prints a line on every status change: site down 🚨, back up ✅, SSL expiring within 14 days ⚠️, or content changed 🔄. An SSL warning is emitted once per crossing of the 14-day threshold; recovery resets it.

## Status policy

A site is **healthy/UP** when a response was received with final HTTP status `200–399`.
HTTP `400–599`, timeouts, refused connections and other network failures are **DOWN**.
`reachable` in JSON only means that an HTTP response was received, so a `404` or `500`
has `reachable: true` but `healthy: false`. Redirects are followed and the final status
is evaluated. A multi-URL check validates every URL before sending any request; one
invalid URL fails the complete check with exit code `1`. `headers` follows the same
rule and the same `2` on a site it could not scan, whichever URL it was in the list.

`headers` takes any number of URLs, like `check`. With one URL its `--json` output is
the object `jq '.security'` reads; with several it is an array of those objects, in the
order you listed them.

`unwatch` takes any number of URLs too, and it follows the same exit-code rule: `0`
when every address you listed stopped being monitored, `2` when at least one of them
was not monitored, and `1` when none of them were. The addresses it did remove are
removed either way — a partial run never undoes its own work — so a script that counts
freed free-tier slots can trust the code it gets back.

`--timeout <ms>` is a budget for the **whole** check — the reachability request, the
TLS handshake and the page read share it, so `--timeout 500` cannot take 30 seconds.
Each leg still has its own maximum (15 s / 10 s / 20 s by default), so a larger budget
only ever helps; it never makes a check slower than the default would.

## Free vs Pro

DeskUptime is free and complete for the core job: checking your sites. Pro removes the
limits and adds alerts that reach you when you are not at the terminal.

<!-- BEGIN GENERATED: matrix -->
| Feature | Free CLI (MIT) | Pro ($19 one-time, 3 machines) | Status |
| --- | --- | --- | --- |
| `check` and `headers` on any number of URLs | ✅ | ✅ | In both tiers |
| SSL expiry countdown, issuer, negotiated TLS version, hostname coverage and content-change detection | ✅ | ✅ | In both tiers |
| GitHub Action with JSON output, `down-count` and job summary | ✅ | ✅ | In both tiers |
| JSON output (`--json`) for scripts and CI | ✅ | ✅ | In both tiers |
| `watch` background monitoring | 3 URLs, min. 60s interval | Unlimited URLs, min. 30s interval | In both tiers |
| Terminal alerts on up/down/SSL/content change | ✅ | ✅ | In both tiers |
| `deskuptime status` — license state and monitored URLs, read-only | ✅ | ✅ | In both tiers |
| Webhook alerts on every event — a flapping site is held to 1/hour per kind, after 4 changes in the hour; a site whose page or certificate changes on every pass is held to 1/hour from the first (`--webhook`) | — | ✅ | Pro only |
| Local desktop notification (macOS in the CLI, all platforms in the desktop app) | — | ✅ | Pro only |
| Desktop app: tray, background loop, activity view | — | ✅ | Pro only — private desktop app |
| Shareable status page / customer report (`report`, Markdown + JSON) | — | ✅ | Pro only |
<!-- END GENERATED: matrix -->

Rows for channels that are not built — email, Slack/Discord/Teams, shareable status
page, batch jobs — are deliberately left out of the table above, so this README cannot
promise something that does not exist. The full matrix, including what is *not* built,
is [`docs/pro-alerts.md`](docs/pro-alerts.md) §1, which also specifies the webhook
payload and the offline behaviour. `deskuptime --help` and the npm page are generated
from the same source as this table, so they cannot drift apart.

## Client report (Pro)

`deskuptime report` turns the passes `watch` already made into a document you can send
to a customer. It reads state on this machine only — no account, no upload — and it
redacts usernames and passwords out of the URLs it prints, so the file is safe to
forward.

```bash
deskuptime report --title "Acme — uptime September" > acme-september.md
deskuptime report --days 7 --title "Acme — this week" > acme-week.md
deskuptime report --json | jq '.summary.up'    # same numbers, for your own tooling
```

A real run, pasted as it came:

```
# Acme — uptime September

Generated 2026-09-29 02:09 UTC by DeskUptime Pro (DeskUptime CLI).

| Site | Status | Uptime (all) | Uptime (window) | Response | SSL | Content | Last check |
| --- | --- | --- | --- | --- | --- | --- | --- |
| https://shop.kunde.dk/ | DOWN (503) | 99.75% (1204 checks, 3 failed) | 95% (30 recorded d, 1200 checks, 60 failed) | 890 ms | — | — | 2026-09-29 02:09 UTC |
| https://kunde.dk/ | UP (200) | 99.92% (1204 checks, 1 failed) | 100% (30 recorded d, 1200 checks) | 142 ms | — | stable · 18402 bytes | 2026-09-29 02:09 UTC |

**2 site(s) · 1 up · 1 down · 2408 checks · 4 failed**
```

<sub>The uptime columns are the share of passes that answered HTTP 200–399. A site that
was monitored for only part of the window is named below the table with both counts, so
the number is never read as covering days nobody watched — and a cell that is a `—`
names the missing thing rather than sitting there looking like a measurement. Sites
with something to act on — a certificate near its deadline, one replaced or answered
by a new authority, a page that changed and was then left alone — are named under the
table, because the uptime columns do not cover them.</sub>

The window is 30 days by default (`--days`), counted from a separate daily history file,
so a site added last week shows `7 recorded d` rather than a 30-day number nobody
watched for. A pass is what fills it: the report is built from passes `watch` has
already made, so a site that was just added has one day of history today and one more
each day after that. The full format, the JSON fields and what is deliberately left
out are in [`docs/agency-report.md`](docs/agency-report.md).

## Pro license

A one-time $19 purchase unlocks unlimited URLs, webhook alerts and the desktop app on
up to 3 machines. The desktop app is a separate, closed-source download
([latest release](https://github.com/mahope/deskuptime/releases/latest),
macOS + Windows); unlock it with your license key.

**[Buy DeskUptime Pro](https://buy.stripe.com/7sY9AS9eX3Iu418fJ5bMQ01)** — one-time $19, key shown right after checkout and sent by email.

```bash
deskuptime activate <license-key>   # unlock Pro on this machine
deskuptime deactivate               # free this machine's seat for another one
```

Just bought, and you want to start watching right away? One command does both — it
activates the key and starts the loop as Pro, in the same terminal:

```bash
deskuptime watch https://yoursite.com --activate <license-key>
```

The two ways to activate write the same license record, so `deskuptime status` reads
the same afterwards either way. If the license server cannot be reached, the command
says nothing was changed, your existing Pro state is untouched, and the loop starts
on the free tier — it never spends a seat on a key the server has not confirmed.

### What leaves your machine

<!-- BEGIN GENERATED: license data -->
The license server receives exactly three fields per call: `license_key`, `device_id`, `product`. Never: monitored URLs, page content, check results, IP addresses or history.

| Field | What it is |
| --- | --- |
| `license_key` | Your 32-character license key |
| `device_id` | A machine id derived from the computer name (`deskuptime-` + name, max. 128 chars) |
| `product` | The product key `deskuptime-pro` |
<!-- END GENERATED: license data -->

The CLI and the desktop app on the same machine share one seat. The license is re-checked
daily; if the license server is unreachable, Pro keeps working from a cached status for
7 days, so an outage never locks you out. `deskuptime status` tells you which state you
are in — `active`, `cached/offline`, `invalid` or `free` — and a rejected key is never
silently deleted. Details: [`docs/license-lifecycle.md`](docs/license-lifecycle.md).

Like the free tools? [Support open source development](https://donate.stripe.com/7sYeVcbn50wieFM8gDbMQ0c).

## How it works

```
┌──────────┐    ┌──────────┐    ┌──────────┐
│  ping.js │    │  ssl.js  │    │ content  │
│ HTTP     │    │ TLS cert │    │ .js      │
│ status   │    │ validity │    │ hash     │
│ time     │    │ issuer   │    │ compare  │
└──────────┘    └──────────┘    └──────────┘
       │              │              │
       └──────────────┼──────────────┘
                      ▼
             ┌────────────────┐
             │   engine.js    │
             │  (universal)   │
             └───┬──────┬────┘
                 │      │
         ┌───────┘      └───────┐
         ▼                      ▼
   ┌──────────┐          ┌──────────┐
   │ cli.js   │          │ Tauri    │
   │ (npm)    │          │ desktop  │
   └──────────┘          └──────────┘
```

The engine is **universal** — same logic powers the CLI, the desktop app, and any future
integration (API, CI/CD, Homebrew). No platform lock-in.

## Use in GitHub Actions

Run uptime checks in your CI — the job fails if a site is down, and a status
table lands in the job summary. No account, no API key:

```yaml
name: Monitor
on:
  schedule:
    - cron: '*/30 * * * *'   # every 30 minutes
  workflow_dispatch:

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - uses: mahope/deskuptime@main
        with:
          urls: |
            https://yoursite.com
            https://api.yoursite.com/health
      - name: Alert on failure
        if: failure()
        run: echo "A monitored site is down!" # POST to your own webhook here
```

The example uses `@main`, which always resolves. You can pin it to a release tag
(`@v0.2.8`) — that pins that release's behaviour, including an older meaning of
`down-count` than the table below describes.

Inputs:

| Input | Default | Description |
|-------|---------|-------------|
| `urls` | (required) | Space- or newline-separated URLs |
| `fail-on-down` | `true` | Fail the step (exit 2) if any URL returns HTTP 4xx/5xx or has a network error |
| `fail-on-ssl-expiry-days` | `0` | Also fail if SSL expires within N days (`0` = off) |
| `summary` | `true` | Write a Markdown table to the job summary |

Outputs: `json` (full results array) and `down-count`.

Exit codes: `0` all up · `2` one or more down · `3` SSL expiring/invalid.

## Install

Requires Node.js 24 or newer.

**Homebrew (macOS/Linux):**

```bash
brew install mahope/tap/deskuptime
```

**curl (macOS/Linux, no package manager needed):**

```bash
curl -fsSL https://raw.githubusercontent.com/mahope/deskuptime/main/tools/install.sh | bash
```

Installs the `deskuptime` CLI to `~/.local/bin`. The script picks the newest published
CLI release and checks its `sha256` before unpacking; a mismatch aborts the install.
Set `DESKUPTIME_VERSION=x.y.z` to pin a version, or `DESKUPTIME_REQUIRE_CHECKSUM=1` to
refuse a release that has no published checksum.

**npm:**

```bash
npx @mahope/deskuptime check <url>
```

## Development

```bash
git clone https://github.com/mahope/deskuptime
cd deskuptime
npm test
```

## Links

- Product page: **https://deskuptime.com/**
- This repository: the free CLI — `npm i -g @mahope/deskuptime` or `npx @mahope/deskuptime`
- Desktop app download: **https://github.com/mahope/deskuptime/releases/latest**
- Buy Pro: **https://buy.stripe.com/7sY9AS9eX3Iu418fJ5bMQ01**

## Releasing

`npm run release -- patch` (or `minor`/`major`) bumps the version, commits and pushes the tag.
CI publishes to npm and creates the GitHub release. If `package.json` already holds the
new version, tag that commit instead: `git tag -a v0.2.9 -m v0.2.9 && git push origin v0.2.9`.
A separate `vX.Y.Z-cli` tag on the same commit builds the curl/Homebrew tarball and
updates the tap. What changed in each version is in [`CHANGELOG.md`](CHANGELOG.md).

`releases/latest` is the desktop app download, so both CLI workflows create their
releases with `--latest=false`; only a desktop release may be marked as latest.

### One-time npm setup (Trusted Publishing)

[`publish.yml`](.github/workflows/publish.yml) signs in to npm with GitHub OIDC, so there
is no npm token in the repository. npm has to be told once which workflow to trust:

1. Open [the package settings](https://www.npmjs.com/package/@mahope/deskuptime/access)
   on npmjs.com (Package settings → Trusted Publisher) and choose **GitHub Actions**.
2. Fill in exactly:
   - Organization or user: `mahope`
   - Repository: `deskuptime`
   - Workflow filename: `publish.yml` (the filename only, not the path)
   - Environment name: leave empty
   - Allowed actions: tick **`npm publish`**. New configurations only allow
     `npm stage publish` by default, and this workflow publishes directly.
3. Push the version tag within 2 days. A new configuration expires if its first
   publish has not succeeded by then, and must be deleted and created again.
4. After the first successful publish, set Publishing access to "Require two-factor
   authentication and disallow tokens" and delete the unused `NPM_TOKEN` repository secret.

A mismatch in any field shows up as `E404 Not Found` from `npm publish`, even though the
package exists. The Homebrew tarball workflow does not use npm; it needs the `TAP_TOKEN`
secret (a GitHub token with write access to `mahope/homebrew-tap`).

## License

MIT — the core engine is open source. Pro features require a license key.

## Author

Built by Mads Holst Jensen — developer and technical partner for small businesses, Odense, Denmark. https://mahoje.dk
