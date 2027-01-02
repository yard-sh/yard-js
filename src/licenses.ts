import type { LicenseValidation } from './generated/models/index.js';
import type { LicensesApi } from './generated/apis/index.js';
import { YardError } from './error.js';

const CHECK_TIMEOUT_MS = 10_000;

export interface LicenseCheckRequest {
  /** Your team's ID, which never changes, or its username. */
  team: string;
  /** The project's ID, which never changes, or its slug. */
  project: string;
  licenseKey: string;
  /** What tells this device from others. When you send one, the check activates it. */
  deviceId?: string;
  /** A name for the device that your user will recognize. */
  deviceName?: string;
  /** The sandbox the key was bought in, for a test build. A release build leaves it out. */
  sandbox?: string;
  /**
   * Where to keep what Yard said of the key, for the launches when Yard can't be asked. In Node.js,
   * `licenseFile` from `@yard-sh/sdk/node` keeps it in a file, and a web page has `localStorage`.
   * The text has the key in it. A store that fails doesn't fail the check.
   */
  store?: LicenseStore;
  signal?: AbortSignal;
}

/** Where your app keeps the last license check. */
export interface LicenseStore {
  /** Answers what `save` was last given, or null when there is nothing. */
  load(): string | null | Promise<string | null>;
  /** Keeps a text in place of the one before. */
  save(text: string): void | Promise<void>;
}

/** What Yard last said of a license key. A trial that has ended since isn't valid. */
export interface KnownLicense {
  valid: boolean;
  /** Why the key wasn't valid, as a stable code to branch on. Null when it was. */
  code: string | null;
  /** Why, in words to show to people. Null when it was valid. */
  message: string | null;
  /** When Yard said so, by this device's clock. Your app decides how long that counts. */
  checkedAt: Date;
}

/**
 * What a license check found. Lock your app on `invalid` alone: `not_checked` says nothing about
 * the key, so go by what was last known and check again later.
 */
export type LicenseCheck =
  | { status: 'valid'; license: LicenseValidation }
  | {
      status: 'invalid';
      /** Why, as a stable code to branch on, such as `max_activations_reached`. */
      code: string;
      /** Why, in words to show to people. */
      message: string;
      license: LicenseValidation;
    }
  | {
      status: 'not_checked';
      /** What kept the check from happening. */
      error: unknown;
      /** What the last check of this key found. Null when there was none, or no `store`. */
      lastKnown: KnownLicense | null;
    };

export async function checkLicense(
  licenses: LicensesApi,
  request: LicenseCheckRequest,
): Promise<LicenseCheck> {
  const { licenseKey, store } = request;
  const check = await ask(licenses, request);
  if (check.status === 'not_checked') {
    return { ...check, lastKnown: await lastKnown(licenseKey, store) };
  }
  await remember(licenseKey, check.license, store);
  return check;
}

async function ask(
  licenses: LicensesApi,
  { team, project, licenseKey, deviceId, deviceName, sandbox, signal }: LicenseCheckRequest,
): Promise<LicenseCheck> {
  const late = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  let license: LicenseValidation;
  try {
    license = await licenses.validateLicense(
      { team, project, sandbox, validateLicenseRequest: { licenseKey, deviceId, deviceName } },
      { signal: signal ? AbortSignal.any([signal, late]) : late },
    );
  } catch (error) {
    return { status: 'not_checked', error, lastKnown: null };
  }
  if (license.valid) return { status: 'valid', license };
  const code = license.errorCode ?? '';
  const message = license.error ?? 'Invalid license key';
  // The team's plan has no license keys at the moment, whatever this key is.
  if (code === 'license_validation_disabled') {
    const error = new YardError(message, { status: 200, code });
    return { status: 'not_checked', error, lastKnown: null };
  }
  return { status: 'invalid', code, message, license };
}

interface Kept {
  licenseKey: string;
  valid: boolean;
  code: string | null;
  message: string | null;
  trialExpiresAt: Date | null;
  checkedAt: Date;
}

async function remember(licenseKey: string, license: LicenseValidation, store?: LicenseStore) {
  const kept: Kept = {
    licenseKey: asYardReads(licenseKey),
    valid: license.valid,
    code: license.errorCode,
    message: license.error,
    trialExpiresAt: license.trialExpiresAt,
    checkedAt: new Date(),
  };
  try {
    await store?.save(JSON.stringify(kept));
  } catch {
    // The check was made all the same.
  }
}

async function lastKnown(licenseKey: string, store?: LicenseStore): Promise<KnownLicense | null> {
  const kept = await load(store);
  if (kept?.licenseKey !== asYardReads(licenseKey)) return null;
  const { valid, code, message, trialExpiresAt } = kept;
  const checkedAt = new Date(kept.checkedAt);
  if (valid && trialExpiresAt && new Date(trialExpiresAt) <= new Date()) {
    return { valid: false, code: 'trial_expired', message: 'Trial period has expired', checkedAt };
  }
  return { valid, code, message, checkedAt };
}

/** What was kept, or null when it isn't something this SDK wrote. */
async function load(store?: LicenseStore): Promise<Kept | null> {
  try {
    return JSON.parse((await store?.load()) ?? 'null');
  } catch {
    return null;
  }
}

/** Yard takes a key in any letter case, and with spaces around it. */
const asYardReads = (licenseKey: string) => licenseKey.trim().toUpperCase();
