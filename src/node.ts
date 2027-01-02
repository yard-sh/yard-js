/** What an app in Node.js, or Electron's main process, can do that a web page can't. */
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { DownloadFile, UpdateFile } from './generated/models/index.js';
import { YardError } from './error.js';
import type { LicenseStore } from './licenses.js';
import type { Yard } from './yard.js';

export {
  SignedOutError,
  UserSession,
  type SessionStore,
  type SignInCode,
  type UserSessionOptions,
} from './session.js';

/**
 * This device's ID for license checks, kept in `file`: a random one, made the first time. Keep it
 * in your app's data folder, where an update of the app leaves it.
 */
export function deviceId(file: string): string {
  const kept = existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined;
  if (kept) return kept;
  const id = randomUUID();
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, id, { flag: kept === undefined ? 'wx' : 'w' });
    return id;
  } catch (error) {
    // Another copy of the app that started at the same moment has just made one.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return deviceId(file);
    throw error;
  }
}

/** Keeps the last license check in `file`, for `checkLicense`'s `store`. */
export function licenseFile(file: string): LicenseStore {
  return {
    load: () => (existsSync(file) ? readFileSync(file, 'utf8') : null),
    save: (text) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    },
  };
}

/**
 * Downloads a file of an update to `path`, which it appears at once it is complete and its SHA-256
 * is the one Yard has. Throws, and leaves nothing behind, when it isn't.
 */
export async function downloadTo(
  yard: Yard,
  file: UpdateFile | DownloadFile,
  path: string,
  {
    signal,
    onProgress,
  }: { signal?: AbortSignal; onProgress?: (receivedBytes: number, sizeBytes: number) => void } = {},
): Promise<void> {
  const response = await yard.download(file, { signal });
  const part = `${path}.part`;
  const hash = createHash('sha256');
  let received = 0;
  try {
    await pipeline(
      Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          received += chunk.length;
          onProgress?.(received, file.sizeBytes);
          yield chunk;
        }
      },
      createWriteStream(part),
      { signal },
    );
    if (file.contentHash && hash.digest('hex') !== file.contentHash.toLowerCase()) {
      throw new YardError(`${file.filename} didn't arrive as Yard has it`);
    }
    await rename(part, path);
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
}
