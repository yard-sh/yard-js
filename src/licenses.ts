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
  signal?: AbortSignal;
}

/**
 * What a license check found. Lock your app on `invalid` alone: `not_checked` says nothing about
 * the key, so keep what you last knew and check again later.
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
    };

export async function checkLicense(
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
    return { status: 'not_checked', error };
  }
  if (license.valid) return { status: 'valid', license };
  const code = license.errorCode ?? '';
  const message = license.error ?? 'Invalid license key';
  // The team's plan has no license keys at the moment, whatever this key is.
  if (code === 'license_validation_disabled') {
    return { status: 'not_checked', error: new YardError(message, { status: 200, code }) };
  }
  return { status: 'invalid', code, message, license };
}
