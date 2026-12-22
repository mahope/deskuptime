/**
 * DeskUptime — Pro license activation and validation
 *
 * Talks to the Mahope license server (https://mahope.tools/api/license/*).
 * Licenses are bought via Stripe: https://buy.stripe.com/7sY9AS9eX3Iu418fJ5bMQ01
 * No secrets are needed client-side — the endpoints are public and keyed by
 * the license key + a stable device id.
 *
 * Network errors and 5xx answers are treated as transient: a previously
 * validated Pro status is kept for OFFLINE_GRACE_MS so a server outage never
 * locks paying customers out.
 */

import { hostname } from 'os';
import { PRODUCT } from './features.js';

// Product key, purchase link and API base are version-controlled in
// src/features.js, so no customer surface can quote a different product.
export const LICENSE_API_BASE = PRODUCT.licenseApiBase;
export const PRODUCT_KEY = PRODUCT.key;
export const BUY_URL = PRODUCT.buyUrl;
export const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** Hard per-attempt budget for one license call. A hanging server must not hang the CLI. */
export const LICENSE_TIMEOUT_MS = 10_000;

/**
 * One call plus at most one retry, and a short pause between them. A momentary
 * 429 or blip is a network event, not a verdict, and retrying once is the
 * difference between a paying customer keeping Pro and a support ticket about a
 * key that was never rejected. Never more than one retry: a retry storm against
 * a rate limiter is what turns a blip into an outage.
 */
export const LICENSE_ATTEMPTS = 2;
export const LICENSE_RETRY_DELAY_MS = 400;

/** A `Retry-After` longer than this means "come back later", not "retry now". */
const RETRY_AFTER_CAP_MS = 2_000;

/**
 * The five states `deskuptime status` can report. Mirrored in
 * docs/license-lifecycle.md.
 *
 * UNVERIFIED is the honest word for a key the server never got to judge: the
 * license server was unreachable for longer than the grace period. Calling that
 * `invalid` (as this CLI did) reads as "your key was rejected", and a customer
 * who believes that buys a second license.
 */
export const LICENSE_STATUS = {
  ACTIVE: 'active',
  CACHED: 'cached',
  UNVERIFIED: 'unverified',
  INVALID: 'invalid',
  FREE: 'free',
  // The seat was released on this machine on purpose (`deskuptime deactivate`).
  // The key is gone, but the machine is not a prospect: it is a machine that
  // already paid, and it must never be answered with a checkout link.
  RELEASED: 'released',
};

/** The states that entitle the machine to Pro. Everything else is free tier. */
export const PRO_STATUSES = [LICENSE_STATUS.ACTIVE, LICENSE_STATUS.CACHED];

const KEY_PATTERN = /^[a-f0-9]{32}$/;

/**
 * Answers that carry no verdict. Paying customers keep cached Pro for
 * OFFLINE_GRACE_MS, so back-pressure and server faults are never a verdict.
 */
const TRANSIENT_HTTP = new Set([408, 425, 429]);

const STATUS_MESSAGES = {
  400: 'Invalid license key format',
  403: 'License key is expired, revoked or for another product',
  404: 'Unknown license key',
  409: 'Device limit reached — deactivate another machine first',
  408: 'License server timed out — try again later',
  429: 'License server is rate limiting requests — try again later',
  503: 'License server temporarily unavailable — try again later',
};

/** Trim + lowercase, as the license server expects. */
export function normalizeKey(key) {
  return String(key ?? '').trim().toLowerCase();
}

/**
 * Strip secrets from anything that can reach a terminal or a log file.
 * Server errors and fetch messages can echo the submitted key or the machine
 * name, so every error string we return passes through here.
 */
export function redactSecrets(text) {
  return String(text ?? '')
    .replace(/[a-f0-9]{32}/gi, '«key»')
    .replace(/deskuptime-[a-z0-9._-]+/gi, 'deskuptime-«device»');
}

/**
 * Stable per-machine id. Same scheme as the desktop app, so the CLI and the
 * desktop app on one machine share a single activation seat.
 *
 * On native Windows we must prefer COMPUTERNAME. `os.hostname()` returns the
 * NetBIOS name there, which Windows truncates to 15 characters, so a machine
 * called `WORKSTATION-NORD-01` would get `deskuptime-workstatio-nord-01` from
 * the CLI while the desktop app — which reads COMPUTERNAME — sends
 * `deskuptime-workstation-nord-01`. Two ids, one machine, two of three seats.
 *
 * Arguments are injectable so the scheme can be pinned by a golden fixture
 * (test/fixtures/device-id.golden.json) that the desktop repo can also run.
 */
export function getDeviceId({ platform = process.platform, env = process.env, host = hostname() } = {}) {
  const fromEnv = String(env?.COMPUTERNAME ?? '').trim();
  const name = platform === 'win32' && fromEnv ? fromEnv : host;
  return `deskuptime-${String(name ?? '').trim().toLowerCase() || 'unknown'}`.slice(0, 128);
}

/** Retry-After in ms, if the server sent a small enough one to act on. */
function retryAfterMs(response) {
  const raw = response.headers?.get?.('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.min(Math.max(seconds * 1000, 0), RETRY_AFTER_CAP_MS);
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.min(Math.max(at - Date.now(), 0), RETRY_AFTER_CAP_MS) : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One license API call, always bounded in time.
 *
 * A 200 whose body is not a JSON object with `ok: true` is NOT a verdict: a
 * captive portal, a Cloudflare HTML page or a truncated proxy answer must not
 * read as "revoked", because that would switch Pro off for a paying customer.
 * Those answers come back as `malformed: true` and are treated as transient.
 *
 * Transient and malformed answers are retried once (see LICENSE_ATTEMPTS); a
 * verdict of any kind is returned as-is and never re-asked.
 *
 * @returns {Promise<{status:number, data:object, transient:boolean, malformed:boolean, error:?string, attempts:number}>}
 */
async function post(endpoint, body, { timeoutMs = LICENSE_TIMEOUT_MS, attempts = LICENSE_ATTEMPTS, retryDelayMs = LICENSE_RETRY_DELAY_MS } = {}) {
  let attempt = 0;
  for (;;) {
    const result = await postOnce(endpoint, body, timeoutMs);
    attempt += 1;
    const retryable = result.transient || result.malformed;
    if (attempt >= attempts || !retryable || result.retryAfterTooLong) {
      return { ...result, attempts: attempt };
    }
    await sleep(result.retryAfterMs ?? retryDelayMs);
  }
}

async function postOnce(endpoint, body, timeoutMs) {
  let response;
  try {
    response = await fetch(`${LICENSE_API_BASE}/${endpoint}`, {
      method: 'POST',
      headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      status: 0,
      data: {},
      transient: true,
      malformed: false,
      retryAfterTooLong: false,
      retryAfterMs: null,
      error: timedOut
        ? `License server did not answer within ${timeoutMs}ms`
        : `Network error: ${redactSecrets(err?.message ?? err)}`,
    };
  }

  let data = {};
  let parsed = false;
  try {
    const body = await response.json();
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      data = body;
      parsed = true;
    }
  } catch { /* non-JSON body (HTML error page, empty reply, …) */ }

  const transient = TRANSIENT_HTTP.has(response.status) || response.status >= 500;
  const malformed = response.ok && !(parsed && data.ok === true);
  const error = response.ok
    ? null
    : (data.error || data.message || STATUS_MESSAGES[response.status] || `License server error (HTTP ${response.status})`);

  // A rate limiter that asks for a long wait is answered by the cached grace
  // window, not by hammering it once more from inside the same CLI call.
  const after = retryAfterMs(response);
  return {
    status: response.status,
    data,
    transient,
    malformed,
    retryAfterTooLong: transient && after === RETRY_AFTER_CAP_MS,
    retryAfterMs: transient ? after : null,
    error,
  };
}

const MALFORMED_ERROR = 'Unreadable answer from the license server — nothing was changed. Try again.';

/**
 * Activate a license key for this machine.
 * @param {string} licenseKey - key from the purchase email
 * @param {string} [deviceId] - defaults to getDeviceId()
 * @returns {Promise<object>} { valid, activated, key, deviceId, meta?, error?, status?, transient? }
 */
export async function activateLicense(licenseKey, deviceId = getDeviceId(), { timeoutMs, attempts, retryDelayMs } = {}) {
  const key = normalizeKey(licenseKey);
  if (!KEY_PATTERN.test(key)) {
    return { valid: false, activated: false, transient: false, error: 'Invalid license key format (expected 32 hex characters)' };
  }
  const r = await post('activate', { license_key: key, device_id: deviceId, product: PRODUCT_KEY }, { timeoutMs, attempts, retryDelayMs });
  if (r.status === 200 && r.data.ok === true && r.data.activated === true) {
    return {
      valid: true,
      activated: true,
      key,
      deviceId,
      meta: {
        plan: r.data.plan ?? null,
        expiresAt: r.data.expires_at ?? null,
        devicesInUse: r.data.devices_in_use ?? null,
      },
    };
  }
  // A 200 that is not an explicit `activated: true|false` carries no verdict.
  if (r.malformed || (r.status === 200 && typeof r.data.activated !== 'boolean')) {
    return { valid: false, activated: false, status: r.status, transient: true, error: MALFORMED_ERROR };
  }
  return {
    valid: false,
    activated: false,
    status: r.status,
    transient: r.transient,
    error: redactSecrets(r.error || 'License activation failed'),
  };
}

/**
 * Check whether a license key is still valid for this machine.
 * @returns {Promise<object>} { valid, transient, plan?, expiresAt?, error? }
 *   transient === true means "could not reach a verdict" (network error /
 *   timeout / 408 / 429 / 5xx / unreadable 200).
 */
export async function validateLicense(licenseKey, deviceId = getDeviceId(), { timeoutMs, attempts, retryDelayMs } = {}) {
  const key = normalizeKey(licenseKey);
  if (!KEY_PATTERN.test(key)) {
    return { valid: false, transient: false, error: 'Invalid license key format' };
  }
  const r = await post('validate', { license_key: key, device_id: deviceId, product: PRODUCT_KEY }, { timeoutMs, attempts, retryDelayMs });
  // `valid` is the whole point of the call. An answer without it is no verdict,
  // not a silent revocation.
  const verdict = r.status === 200 && r.data.ok === true && typeof r.data.valid === 'boolean';
  if (verdict) {
    return {
      valid: r.data.valid === true,
      transient: false,
      plan: r.data.plan ?? null,
      expiresAt: r.data.expires_at ?? null,
      error: r.data.valid === true ? null : redactSecrets(r.data.reason || 'License is no longer valid'),
    };
  }
  if (r.malformed || r.status === 200) {
    return { valid: false, transient: true, error: MALFORMED_ERROR };
  }
  return { valid: false, transient: r.transient, error: redactSecrets(r.error || 'License validation failed') };
}

/**
 * Free this machine's activation seat. The caller must only drop local state
 * when `deactivated === true` — a seat that is not released server-side is
 * still occupied.
 */
export async function deactivateLicense(licenseKey, deviceId = getDeviceId(), { timeoutMs, attempts, retryDelayMs } = {}) {
  const key = normalizeKey(licenseKey);
  if (!KEY_PATTERN.test(key)) {
    return { deactivated: false, error: 'Stored license key is malformed — nothing was sent to the server' };
  }
  const r = await post('deactivate', { license_key: key, device_id: deviceId, product: PRODUCT_KEY }, { timeoutMs, attempts, retryDelayMs });
  if (r.status === 200 && r.data.ok === true) {
    return { deactivated: r.data.deactivated === true, devicesInUse: r.data.devices_in_use ?? null, error: null };
  }
  if (r.malformed) {
    return { deactivated: false, error: MALFORMED_ERROR };
  }
  return { deactivated: false, transient: r.transient, error: redactSecrets(r.error || 'License deactivation failed') };
}

/**
 * The license server's answer about when this key runs out, as a change to the
 * stored record.
 *
 * `validateLicense` hands back the raw `expires_at`, and it has three shapes
 * that mean three different things — see `refreshLicense`. Only two of them
 * may change the file, and both callers that write a term (the `activate`
 * command and the `--activate` option of the watch loop) go through here, so a
 * stored date is written one way and not another.
 *
 * The record keeps `expiresAtVerified` alongside the date: the note in
 * `licenseTermNote` has to say *when* it read the term, and after this change
 * that is not always the activation. Without it the only honest thing to print
 * would be the activation time, which is a fact about a moment the file may
 * have been corrected since — the same trap as the seat count, which is why
 * that one is labelled "when activated" too.
 *
 * @param {string|null|undefined} answer — the server's `expires_at`, raw
 * @param {object} previous — the record as stored, for the keep-what-we-have case
 * @returns {object} the fields to spread over the stored license
 */
export function readTerm(answer, previous) {
  if (answer === null) {
    // The server says this key has no end date. That is a lifetime purchase, and
    // it is an answer — so a date left over from an earlier term goes with it.
    return { expiresAt: undefined, expiresAtVerified: true };
  }
  if (typeof answer !== 'string' || !Number.isFinite(Date.parse(answer))) {
    // Absent, or something this file cannot read. Silence is not a term, so the
    // stored reading stands and the note keeps saying when it was taken.
    return previous?.expiresAt ? {} : { expiresAt: undefined, expiresAtVerified: true };
  }
  return { expiresAt: new Date(answer).toISOString(), expiresAtVerified: true };
}

/**
 * Re-validate a stored license ({ key, instance, status, validatedAt }) and
 * decide Pro status.
 *
 * - valid answer        → pro, status 'active', validatedAt bumped
 * - no verdict (timeout / 408 / 429 / 5xx / unreadable 200) → pro only while
 *   the last successful validation is younger than OFFLINE_GRACE_MS, status
 *   'cached'; past that pro is off and the status is 'unverified' — the key was
 *   never judged, so it is not called invalid
 * - definitive invalid (400/403/404/409 or `valid: false`) → pro off at once,
 *   status 'invalid'
 *
 * The stored key is never discarded, so a later successful check restores Pro
 * and support can still tell which key a customer is on.
 *
 * A valid answer also carries the term the server holds *now*, and that reading
 * is written back, because otherwise the stored date is frozen at the moment
 * the machine first activated. Measured 2026-09-28: a yearly customer who paid
 * again kept `expiresAt 2026-09-26` in `state.json` through every pass, because
 * the pass asked the server — which answered `expires_at 2027-09-26` — and threw
 * the answer away. `status` then read its own honest sentence about a date two
 * years dead: `Pro license: active, … term ended 2026-09-26 as reported at
 * activation`, on the same line that said the license was active. A renewal the
 * server had already accepted was invisible to the only surface that shows the
 * term, and the note grew more wrong the longer the machine ran.
 *
 * The three answers are kept apart, because only one of them is a term:
 *
 *   - a parseable `expires_at`  → the server named an end date; store it
 *   - `expires_at: null`        → the server said there is no end date, which is
 *                                 what a lifetime key answers; drop a stale one
 *   - the field absent          → the server did not report it; keep what we
 *                                 have, because silence is not an answer
 *
 * @returns {Promise<{ pro: boolean, license: object, reason: string|null, status: string }>}
 */
export async function refreshLicense(license, { now = Date.now() } = {}) {
  if (!license?.key) return { pro: false, license, reason: 'No license key', status: LICENSE_STATUS.FREE };
  const res = await validateLicense(license.key, license.instance || getDeviceId());
  if (res.valid) {
    return {
      pro: true,
      license: { ...license, status: LICENSE_STATUS.ACTIVE, validatedAt: new Date(now).toISOString(), ...readTerm(res.expiresAt, license) },
      reason: null,
      status: LICENSE_STATUS.ACTIVE,
    };
  }
  if (res.transient) {
    const last = Date.parse(license.validatedAt ?? '');
    const withinGrace = Number.isFinite(last) && now - last < OFFLINE_GRACE_MS;
    if (withinGrace) {
      // Keep the key and the last good timestamp, so a later success — or a
      // restart before the grace runs out — keeps the customer on Pro.
      return { pro: true, license: { ...license, status: LICENSE_STATUS.CACHED }, reason: res.error, status: LICENSE_STATUS.CACHED };
    }
    return { pro: false, license: { ...license, status: LICENSE_STATUS.UNVERIFIED }, reason: res.error, status: LICENSE_STATUS.UNVERIFIED };
  }
  return { pro: false, license: { ...license, status: LICENSE_STATUS.INVALID }, reason: res.error, status: LICENSE_STATUS.INVALID };
}

/**
 * Validate a license object read from disk. Anything that is not a well-formed
 * license record is treated as "no license": a corrupt state file must not
 * hand out Pro, and must not crash the CLI either.
 *
 * A *release receipt* — the record a confirmed `deskuptime deactivate` leaves
 * behind — is the one keyless record that is not "no license". It carries no key
 * and no Pro, only the fact that this machine gave a seat up on purpose, so the
 * CLI can stop answering a paying customer with a checkout link. A record that
 * still has a usable key is read as the license it is: deactivating removes the
 * key, so `released: true` next to one is a stale flag, not a receipt.
 */
export function normalizeLicense(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const key = normalizeKey(value.key);
  if (!KEY_PATTERN.test(key)) return value.released === true ? normalizeRelease(value) : null;
  const instance = String(value.instance ?? '').trim();
  if (!instance || instance.length > 128) return null;
  const validatedAt = typeof value.validatedAt === 'string' && Number.isFinite(Date.parse(value.validatedAt))
    ? new Date(value.validatedAt).toISOString()
    : null;
  const status = Object.values(LICENSE_STATUS).includes(value.status) ? value.status : null;
  return {
    key,
    instance,
    ...(status ? { status } : {}),
    ...(validatedAt ? { validatedAt } : {}),
    ...(typeof value.plan === 'string' ? { plan: value.plan } : {}),
    // The seat count and expiry the license server answered with, kept so a
    // customer can see them again instead of only in the activate output. The
    // expiry is no longer only the activation's: every successful validation
    // writes the server's current term over it, so the file says which of the
    // two the note may name.
    ...(Number.isSafeInteger(value.machinesInUse) && value.machinesInUse >= 0 ? { machinesInUse: value.machinesInUse } : {}),
    ...(typeof value.expiresAt === 'string' && Number.isFinite(Date.parse(value.expiresAt))
      ? { expiresAt: new Date(value.expiresAt).toISOString() }
      : {}),
    // Absent on a record written before the term was ever re-read, which is
    // exactly the record whose date can only be called an activation's.
    ...(value.expiresAtVerified === true ? { expiresAtVerified: true } : {}),
  };
}

function normalizeRelease(value) {
  const releasedAt = typeof value.releasedAt === 'string' && Number.isFinite(Date.parse(value.releasedAt))
    ? new Date(value.releasedAt).toISOString()
    : null;
  return {
    released: true,
    ...(releasedAt ? { releasedAt } : {}),
    ...(typeof value.plan === 'string' ? { plan: value.plan } : {}),
    ...(Number.isSafeInteger(value.machinesInUse) && value.machinesInUse >= 0 ? { machinesInUse: value.machinesInUse } : {}),
  };
}

/**
 * The record a confirmed deactivation leaves in place of the license: when the
 * seat was given up, and how many of the license's machines were still in use
 * afterwards. No key — the customer released it, so it is not kept on the
 * machine that gave it up.
 */
export function releaseReceipt({ plan = null, machinesInUse = null, releasedAt = new Date().toISOString() } = {}) {
  return normalizeRelease({
    released: true,
    releasedAt,
    plan,
    machinesInUse,
  });
}

/**
 * The state `deskuptime status` reports, derived from stored data only —
 * status makes no network call, so it can never lock the CLI up.
 *
 * A state written before this field existed (no `status`) is classified by its
 * age exactly like refreshLicense would classify it: within the grace window
 * it is 'active', past it 'unverified'.
 */
export function describeLicense(license, { now = Date.now() } = {}) {
  const stored = normalizeLicense(license);
  if (!stored) {
    return { status: LICENSE_STATUS.FREE, detail: null, validatedAt: null };
  }
  // A released seat is read before anything else: it is the one state where the
  // machine is *not* on the free tier and still has nothing to buy.
  if (stored.released) {
    const when = stored.releasedAt ? `seat released on this machine on ${stored.releasedAt.slice(0, 10)}` : 'seat released on this machine';
    const seats = stored.machinesInUse === undefined ? null : `${stored.machinesInUse} of ${PRODUCT.machines} machines in use`;
    return {
      status: LICENSE_STATUS.RELEASED,
      validatedAt: null,
      detail: seats ? `${when}, ${seats}` : when,
    };
  }
  const validatedAt = stored.validatedAt ?? null;
  const verifiedOn = validatedAt ? validatedAt.slice(0, 10) : null;
  const withinWindow = withinGrace(stored, now);
  // A stored Pro word is a claim about a check DeskUptime has not made *since*.
  // `status` is read-only, so a word nobody has re-checked keeps claiming a state
  // the next check may well drop. That was already true for `cached` and false
  // for `active` — measured on one state file, 41 days old, same machine, same
  // second, the only difference being the stored word:
  //
  //   {status: 'active', validatedAt: 41 d ago} → "Pro license: active, last verified 2026-08-16"
  //   {status: 'cached', validatedAt: 41 d ago} → "Pro license: unverified — not verified for 41 days"
  //
  // `active` is the *stronger* word — the server confirmed the key — so measuring it
  // against nothing is the worse of the two, and `active` with no `validatedAt` at
  // all printed "Pro license: active, not verified yet". A record with no
  // verification time has no verification, so it is not Pro either.
  //
  // Nothing is lost by downgrading: the key stays on disk, the detail keeps saying
  // when it was last confirmed, and the next successful check restores `active` —
  // exactly the path a stale `cached` already had.
  const proWords = !stored.status || stored.status === LICENSE_STATUS.ACTIVE || stored.status === LICENSE_STATUS.CACHED;
  const status = proWords && !withinWindow ? LICENSE_STATUS.UNVERIFIED : (stored.status ?? LICENSE_STATUS.ACTIVE);

  if (status === LICENSE_STATUS.ACTIVE) {
    // The seat count is what the server answered when this machine activated,
    // and validate does not report it — so it is labelled as a fact about that
    // moment rather than as the state of the seats right now.
    const seats = stored.machinesInUse === undefined
      ? []
      : [`${stored.machinesInUse} of ${PRODUCT.machines} machines in use when activated`];
    return {
      status,
      validatedAt,
      detail: [
        verifiedOn ? `last verified ${verifiedOn}` : 'not verified yet — run "deskuptime watch" to re-check',
        ...seats,
        ...licenseTermNote(stored, now),
      ].join(', '),
    };
  }
  if (status === LICENSE_STATUS.CACHED) {
    const until = validatedAt ? new Date(Date.parse(validatedAt) + OFFLINE_GRACE_MS).toISOString().slice(0, 10) : null;
    return {
      status,
      validatedAt,
      detail: `license server unreachable; Pro keeps running on the cached status${until ? ` until ${until}` : ''}`,
    };
  }
  // Never getting a verdict (grace expired) is not the same as being rejected, and
  // saying otherwise would send support chasing a revoked key that still works.
  if (status === LICENSE_STATUS.UNVERIFIED) {
    return {
      status,
      validatedAt,
      detail: stored.status === LICENSE_STATUS.UNVERIFIED
        ? `the license server has not been reachable${verifiedOn ? ` since ${verifiedOn}` : ''}; the key was never rejected`
        : (validatedAt
          ? `not verified for ${Math.floor((now - Date.parse(validatedAt)) / 86_400_000)} days; the key has not been rejected`
          : 'never verified against the license server'),
    };
  }
  return {
    status,
    validatedAt,
    detail: 'the license server rejected this key',
  };
}

function withinGrace(license, now) {
  const last = Date.parse(license?.validatedAt ?? '');
  return Number.isFinite(last) && now - last < OFFLINE_GRACE_MS;
}

/**
 * When this license runs out — as a note, or nothing at all.
 *
 * The server has answered `expires_at` on every activation since the key was
 * stored, and `activate` has written it into `state.json` the whole time. No
 * surface read it: `docs/license-lifecycle.md` has said for days that "`status`
 * kan vise pladserne og udløbsdatoen bagefter", and the seats showed while the
 * date did not. Measured 2026-09-28 with the real CLI and a real activation
 * answer — the same two commands, one probe apart, and only one of them prints
 * anything about when the year is up:
 *
 *   state.json   "expiresAt": "2027-09-26T00:00:00.000Z"
 *   activate     ✅ Pro activated (3 of 3 machines in use).
 *   status       Pro license: active, last verified 2026-09-28, 3 of 3 machines in use when activated
 *
 * A yearly customer is never told the date, so the renewal is invisible until
 * the server starts refusing the key. A license with no `expires_at` — a
 * lifetime one — is the same silence with nothing to say, which is the honest
 * reading: `expires_at: null` means there is no end date, not that we lost it.
 * So the note is the date, and its absence is not a gap to fill.
 *
 * Two rules the word itself has to hold to, because the date is a *stored*
 * reading and the verdict above is a live one:
 *
 *   - it never demotes the status. A record whose date has passed is still
 *     whatever the server last said, because that server may have renewed the
 *     license and this file never heard. Deciding Pro from a cached date is how
 *     a paying customer gets locked out of a product they paid for; the next
 *     pass asks the authority again.
 *   - it never says "expires" about a day that is already behind us. That would
 *     be a line reading `Pro license: active, … expires 2026-08-01`, which
 *     contradicts itself in the same breath.
 *
 * A third rule came with the renewal fix, and it is the only one about *where*
 * the date came from. `expiresAt` used to be whatever the activation said, so
 * "as reported at activation" was a true label. It no longer is: every
 * successful validation overwrites it with the server's current term, so the
 * label is now a fact about the record, `expiresAtVerified`, and it is only
 * printed when the date is still the activation's own reading. On a record
 * whose term the server has confirmed, the note is the bare date — the line
 * already says `last verified <date>`, which is the moment it was read.
 *
 * @returns {string[]} one note, or none when the license carries no end date
 */
function licenseTermNote(stored, now) {
  const end = Date.parse(stored?.expiresAt ?? '');
  if (!Number.isFinite(end)) return [];
  const day = new Date(end).toISOString().slice(0, 10);
  // A term the server has since restated needs no qualifier: the sentence in
  // front of it already carries the time it was read. Only a date this file has
  // never had corrected is the activation's, and then it is named as one.
  const source = stored?.expiresAtVerified ? '' : ' as reported at activation';
  return [end < now ? `term ended ${day}${source}` : `expires ${day}${source}`];
}

/**
 * The single answer a customer gets when a Pro-only feature is gated.
 *
 * `describeLicense` already separates the five states, and the difference is not
 * cosmetic: a key the server never rejected must never be answered with a
 * checkout link, because that is the message that makes an existing customer buy
 * a second license. Every gate — the `report` command, `--webhook` — goes
 * through this function, so a gate can never contradict `deskuptime status`.
 *
 * The subject and its verb are two fields, not one string, because the two gates
 * do not agree in number. Measured 2026-09-28 through the real CLI, a real
 * `~/.deskuptime` and a real webhook receiver, on the free tier and on a released
 * seat:
 *
 *   ⚠️  No webhook was sent. webhook alerts needs an active Pro license. Pro unlocks it here: …
 *   ❌ Error: the client report needs an active Pro license. Pro unlocks it here: …
 *
 * The same five sentences, byte for byte, on both gates — one of which names a
 * singular feature and one a plural one. The owner held the noun and the verb
 * apart, so the verb could only ever be the singular `needs`, and the plural
 * feature was the one that paid for it: `webhook alerts needs`. It was wrong in
 * all four gated states, and it was wrong in the sentence that tells a customer
 * who already paid whether to buy a second license. Both callers' own fallback
 * strings — the ones this function replaces whenever it returns a message — had
 * the verb right (`Webhook alerts need an active Pro license.`), so the text a
 * free user saw depended on which branch produced it.
 *
 * @param {object} license — state.license, as stored (may be absent)
 * @param {object} feature — `{ subject, verb }`, the gated feature as the customer
 *   knows it, with the verb that agrees with it: `{ subject: 'webhook alerts',
 *   verb: 'need' }`, `{ subject: 'the client report', verb: 'needs' }`
 * @returns {string|null} the message to print, or null when the license is Pro
 */
export function proGateMessage(license, feature, { now = Date.now() } = {}) {
  const { status, detail } = describeLicense(license, { now });
  if (PRO_STATUSES.includes(status)) return null;

  const gate = `${feature.subject} ${feature.verb} an active Pro license`;
  if (status === LICENSE_STATUS.FREE) {
    return `${gate}. Pro unlocks it here: ${BUY_URL} — then "deskuptime activate <key>".`;
  }
  if (status === LICENSE_STATUS.RELEASED) {
    // This machine released its seat on purpose, so the license is paid for and
    // the key still exists. Sending it to the checkout is the one reply that
    // would make the customer buy a second license for a seat they are holding.
    // `deskuptime status` names the date and the seat count; the gate says the
    // state, so the two cannot be read as different answers.
    return `${gate} — ${detail}. Activate the same key again to get Pro back here: deskuptime activate <license-key>`;
  }
  if (status === LICENSE_STATUS.UNVERIFIED) {
    // This customer has already paid: the server is the problem, not the key.
    // The state is named, so this reads as the same answer `status` gives.
    return `${gate}. This machine is ${LICENSE_STATUS.UNVERIFIED} with the license server (${detail}). The key is still stored — re-check it with: deskuptime activate <license-key>`;
  }
  return `${gate}: ${detail}. The key is still stored — re-check it with: deskuptime activate <license-key>. If you have not bought yet: ${BUY_URL}`;
}
