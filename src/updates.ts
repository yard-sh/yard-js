import type { DownloadFile, ReleaseSummary, UpdateRelease } from './generated/models/index.js';
import type { UpdatesApi, YardAuthApi } from './generated/apis/index.js';
import { YardError } from './error.js';

interface VersionCheck {
  /** Your team's ID, which never changes, or its username. */
  team: string;
  /** The project's ID, which never changes, or its slug. */
  project: string;
  /** The version of your app that is running. */
  currentVersion: string;
  /**
   * Which of two versions is newer: above zero when `a` is. Yard doesn't read meaning into your
   * releases' versions, so your app says how they sort. For versions like `v1.3.0-beta.1`, that is
   * `compare` from the `semver` package.
   */
  compareVersions: (a: string, b: string) => number;
  signal?: AbortSignal;
}

export interface UpdateCheckRequest extends VersionCheck {
  /** The user's license key. */
  licenseKey: string;
  /** The channel the user picked. Leave it out for the one your project serves. */
  channel?: string;
  /** The sandbox the key was bought in, for a test build. A release build leaves it out. */
  sandbox?: string;
}

export interface MyUpdateCheckRequest extends VersionCheck {
  /** The ID of the client your user signed in to your app with. */
  clientId: string;
}

/** A newer release, as it stands for a signed-in user. */
export interface MyUpdate extends ReleaseSummary {
  /**
   * Every file of the release. One whose `access.state` is `locked` isn't for this user, and the
   * rest of `access` says what unlocks it.
   */
  files: DownloadFile[];
}

// The channel is empty, or is no longer one the key may name.
const NOTHING_THERE = ['no_releases', 'channel_not_found'];

/**
 * The newest release for the key, from the channel the user picked or the one the project serves:
 * a channel can fall behind, once its releases have moved on. Null when the app is up to date.
 */
export async function checkForUpdate(
  updates: UpdatesApi,
  request: UpdateCheckRequest,
): Promise<UpdateRelease | null> {
  const { channel, currentVersion, compareVersions } = request;
  const found = await Promise.all(
    (channel ? [undefined, channel] : [undefined]).map((from) => latest(updates, request, from)),
  );
  const newest = found
    .filter((release) => release !== null)
    .sort((a, b) => compareVersions(b.version, a.version))[0];
  return newest && compareVersions(newest.version, currentVersion) > 0 ? newest : null;
}

async function latest(
  updates: UpdatesApi,
  { team, project, sandbox, licenseKey, signal }: UpdateCheckRequest,
  channel?: string,
): Promise<UpdateRelease | null> {
  try {
    return await updates.getLatestUpdate({ team, project, sandbox, channel }, async ({ init }) => ({
      headers: { ...init.headers, Authorization: `Bearer ${licenseKey}` },
      signal,
    }));
  } catch (error) {
    if (error instanceof YardError && NOTHING_THERE.includes(error.code ?? '')) return null;
    throw error;
  }
}

/** The release the project serves, with its files as they stand for the user. */
export async function checkForMyUpdate(
  yardAuth: YardAuthApi,
  { team, project, clientId, currentVersion, compareVersions, signal }: MyUpdateCheckRequest,
): Promise<MyUpdate | null> {
  const { release, items } = await yardAuth.listMyDownloads(
    { team, project, clientId },
    { signal },
  );
  if (!release || compareVersions(release.version, currentVersion) <= 0) return null;
  return { ...release, files: items };
}
