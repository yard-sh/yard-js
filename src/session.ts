import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as oauth from 'oauth4webapi';
import { errorFrom, YardError } from './error.js';
import { nameOf } from './name.js';
import { answerOf, sleep } from './send.js';

const SCOPES = 'openid email offline_access yard_account';
/** How long Yard keeps a sign-in that nobody has finished. */
const SIGN_IN_ENDS_MS = 60 * 60_000;
/** How long before it runs out a token is renewed, so that none does on its way. */
const RENEW_EARLY_MS = 60_000;
/** The longest to wait before asking again after Yard couldn't be asked. */
const MAX_BACKOFF_SECONDS = 10;

/**
 * Where your app keeps who is signed in. Use the system's keychain, not a file others can read, and
 * save the text as bytes: one entry in Windows holds 2,560 of them.
 */
export interface SessionStore {
  /** Answers what `save` was last given, or null when there is nothing. */
  load(): string | null | Promise<string | null>;
  /** Keeps a text in place of the one before. Null is a user who signed out: delete it. */
  save(session: string | null): void | Promise<void>;
}

export interface UserSessionOptions {
  /** Your project's sign-in address, `https://auth.yard.sh/PROJECT_ID`, as **Clients** shows it. */
  signInAddress: string;
  /**
   * The ID of a **Desktop or phone app** client, which lists `http://127.0.0.1/callback` under
   * **Return Addresses**, or of a **Device with no browser** client for `signInWithCode`. It is no
   * secret, so build it into your app.
   */
  clientId: string;
  /** Where to keep the sign-in between launches. Without one, it ends with your app. */
  store?: SessionStore;
  /** Opens an address in the user's browser. In Electron, give `shell.openExternal`. */
  openBrowser?: (url: string) => unknown;
  /** Your app's name and version, such as `MyApp/2.1`, which each call names beside the SDK's. */
  app?: string;
  /** What sends the requests, in place of the built-in `fetch`. */
  fetch?: typeof fetch;
}

/** What to show a user who signs in on another device. */
export interface SignInCode {
  /** Nine digits to type in at `address`. Show them in groups of three. */
  code: string;
  /** The page to open on a phone or computer. */
  address: string;
  /** When the code stops working. */
  expiresAt: Date;
}

/** Nobody is signed in, or their sign-in has ended. Sign them in again. */
export class SignedOutError extends YardError {
  override name = 'SignedOutError';
}

interface Tokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
}

/**
 * Your app's user, signed in with Yard Auth in their own browser, or with a code on another device.
 * Make one for your app, and use it in one process only: each renewal of a token ends the one
 * before.
 *
 * ```ts
 * const session = new UserSession({ signInAddress, clientId, store });
 * const yard = new Yard({ accessToken: session.accessToken });
 * if (!(await session.isSignedIn())) await session.signIn();
 * const user = await yard.yardAuth.getUserInfo({ team, project, clientId });
 * ```
 */
export class UserSession {
  readonly #options: UserSessionOptions;
  readonly #client: oauth.Client;
  #yard: Promise<oauth.AuthorizationServer> | null = null;
  #tokens: Promise<Tokens | null> | null = null;
  #renewing: Promise<string> | null = null;

  constructor(options: UserSessionOptions) {
    this.#options = options;
    this.#client = { client_id: options.clientId };
  }

  /**
   * Opens the user's browser for them to sign in, and answers once they have and come back. It
   * never hears of a user who closes the page, so offer a way to stop, with `signal`, or to begin
   * again. Throws a {@link YardError} whose `code` is `access_denied` when they turn it down, and
   * `timed_out` when they didn't finish within an hour.
   */
  async signIn({ signal }: { signal?: AbortSignal } = {}): Promise<void> {
    const yard = await this.#discovered();
    const verifier = oauth.generateRandomCodeVerifier();
    const state = oauth.generateRandomState();
    const browser = await listen(state, signal);
    const url = new URL(yard.authorization_endpoint!);
    url.search = `${new URLSearchParams({
      response_type: 'code',
      client_id: this.#client.client_id,
      redirect_uri: browser.returnAddress,
      scope: SCOPES,
      state,
      code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    })}`;
    try {
      await (this.#options.openBrowser ?? openBrowser)(url.href);
      const { answer, show } = await browser.back;
      try {
        const tokens = await understood(async () =>
          oauth.processAuthorizationCodeResponse(
            yard,
            this.#client,
            await oauth.authorizationCodeGrantRequest(
              yard,
              this.#client,
              oauth.None(),
              oauth.validateAuthResponse(yard, this.#client, answer, state),
              browser.returnAddress,
              verifier,
              this.#sending(),
            ),
          ),
        );
        await this.#signedIn(tokensOf(tokens));
        show("You're signed in", 'You can close this page and go back to the app.');
      } catch (error) {
        show("You're not signed in", 'Go back to the app and try again.');
        throw error;
      }
    } finally {
      browser.stop();
    }
  }

  /**
   * Signs the user in on another device, for a game console, a TV or a computer with no browser:
   * hands you a code to `show`, and answers once they have typed it in and said yes. Needs the ID
   * of a **Device with no browser** client. Throws a {@link YardError} whose `code` is `timed_out`
   * when nobody confirmed the code before it ran out, and then you can ask for another.
   */
  async signInWithCode({
    show,
    signal,
  }: {
    show: (code: SignInCode) => unknown;
    signal?: AbortSignal;
  }): Promise<void> {
    signal?.throwIfAborted();
    const yard = await this.#discovered();
    const device = await understood(async () =>
      oauth.processDeviceAuthorizationResponse(
        yard,
        this.#client,
        await oauth.deviceAuthorizationRequest(
          yard,
          this.#client,
          oauth.None(),
          { scope: SCOPES },
          { ...this.#sending(), signal },
        ),
      ),
    );
    const expiresAt = new Date(Date.now() + device.expires_in * 1000);
    await show({ code: device.user_code, address: device.verification_uri, expiresAt });
    for (let wait = device.interval ?? 5; new Date() <= expiresAt;) {
      try {
        const answer = await understood(async () =>
          oauth.processDeviceCodeResponse(
            yard,
            this.#client,
            await oauth.deviceCodeGrantRequest(
              yard,
              this.#client,
              oauth.None(),
              device.device_code,
              { ...this.#sending(), signal },
            ),
          ),
        );
        return await this.#signedIn(tokensOf(answer));
      } catch (error) {
        if (!(error instanceof YardError)) throw error;
        const { code, status } = error;
        if (code === 'expired_token') break;
        if (code === 'slow_down') {
          wait += 5;
        } else if (status === null || status === 429 || status >= 500) {
          wait = Math.max(wait, Math.min(wait * 2, MAX_BACKOFF_SECONDS));
        } else if (code !== 'authorization_pending') {
          throw error;
        }
      }
      await sleep(wait * 1000, signal);
    }
    throw new YardError('Nobody confirmed the code in time', { code: 'timed_out' });
  }

  /**
   * The user's access token, renewed first when it is about to run out. Give this to `Yard` as its
   * `accessToken`, or send it to your project's services as `Authorization: Bearer`. Throws a
   * {@link SignedOutError} when nobody is signed in.
   */
  readonly accessToken = async (): Promise<string> => {
    const tokens = await this.#held();
    if (!tokens) throw new SignedOutError('Nobody is signed in');
    if (Date.now() < tokens.expiresAt - RENEW_EARLY_MS) return tokens.accessToken;
    this.#renewing ??= this.#renew(tokens).finally(() => (this.#renewing = null));
    return this.#renewing;
  };

  /** Whether your app has a user's sign-in. Yard may have ended it since, which a call finds out. */
  async isSignedIn(): Promise<boolean> {
    return (await this.#held()) !== null;
  }

  /**
   * Signs the user out of your app, and then ends the sign-in at Yard. When that throws, as with no
   * connection, they are signed out of your app all the same.
   */
  async signOut(): Promise<void> {
    await this.#renewing?.catch(() => {});
    const tokens = await this.#held();
    if (!tokens) return;
    this.#tokens = Promise.resolve(null);
    await this.#keep(null);
    await understood(async () => {
      const yard = await this.#discovered();
      const token = tokens.refreshToken ?? tokens.accessToken;
      await oauth.processRevocationResponse(
        await oauth.revocationRequest(yard, this.#client, oauth.None(), token, this.#sending()),
      );
    });
  }

  async #signedIn(tokens: Tokens): Promise<void> {
    await this.#renewing?.catch(() => {});
    await this.#keep(tokens);
    this.#tokens = Promise.resolve(tokens);
  }

  /** A refresh token works once, so nothing may ask for a second renewal beside this one. */
  async #renew({ refreshToken }: Tokens): Promise<string> {
    const renewed = refreshToken ? await this.#renewedWith(refreshToken) : null;
    this.#tokens = Promise.resolve(renewed);
    await this.#keep(renewed);
    if (!renewed) throw new SignedOutError('The sign-in has ended');
    return renewed.accessToken;
  }

  /** The next tokens, or null when Yard has ended the sign-in. */
  async #renewedWith(refreshToken: string): Promise<Tokens | null> {
    try {
      const yard = await this.#discovered();
      const answer = await understood(async () =>
        oauth.processRefreshTokenResponse(
          yard,
          this.#client,
          await oauth.refreshTokenGrantRequest(
            yard,
            this.#client,
            oauth.None(),
            refreshToken,
            this.#sending(),
          ),
        ),
      );
      return tokensOf(answer, refreshToken);
    } catch (error) {
      if (error instanceof YardError && error.code === 'invalid_grant') return null;
      throw error;
    }
  }

  #held(): Promise<Tokens | null> {
    this.#tokens ??= (async () => parse((await this.#options.store?.load()) ?? null))().catch(
      (error) => {
        this.#tokens = null;
        throw error;
      },
    );
    return this.#tokens;
  }

  async #keep(tokens: Tokens | null): Promise<void> {
    await this.#options.store?.save(tokens && JSON.stringify(tokens));
  }

  /** What Yard says of its own addresses, asked for once. */
  #discovered(): Promise<oauth.AuthorizationServer> {
    const issuer = new URL(this.#options.signInAddress);
    this.#yard ??= understood(async () =>
      oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, this.#sending())),
    ).catch((error) => {
      this.#yard = null;
      throw error;
    });
    return this.#yard;
  }

  #sending() {
    const ask = this.#options.fetch ?? fetch;
    return {
      headers: nameOf(this.#options.app),
      // Only a Yard of your own, such as one for tests, has an address like that.
      [oauth.allowInsecureRequests]: this.#options.signInAddress.startsWith('http:'),
      [oauth.customFetch]: async (url: string, init: object) => {
        const response = await answerOf(ask, url, init);
        if (response.status === 429 || response.status >= 500) throw await errorFrom(response);
        return response;
      },
    };
  }
}

function tokensOf(answer: oauth.TokenEndpointResponse, refreshToken: string | null = null): Tokens {
  return {
    accessToken: answer.access_token,
    refreshToken: answer.refresh_token ?? refreshToken,
    expiresAt: Date.now() + (answer.expires_in ?? 0) * 1000,
  };
}

/** What was kept, or null when it isn't something this version of the SDK wrote. */
function parse(kept: string | null): Tokens | null {
  try {
    const tokens = JSON.parse(kept ?? 'null') as Tokens | null;
    return typeof tokens?.accessToken === 'string' ? tokens : null;
  } catch {
    return null;
  }
}

/** Turns what the OAuth library throws into the SDK's own errors. */
async function understood<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (cause) {
    if (cause instanceof oauth.ResponseBodyError) {
      const { status, error: code, error_description: message = code } = cause;
      throw new YardError(message, { status, code, cause });
    }
    if (cause instanceof oauth.AuthorizationResponseError) {
      const { error: code, error_description: message = code } = cause;
      throw new YardError(message, { code, cause });
    }
    if (cause instanceof oauth.OperationProcessingError) {
      throw new YardError('Something other than Yard answered', { cause });
    }
    throw cause;
  }
}

interface Back {
  /** What Yard sent the browser back with. */
  answer: URLSearchParams;
  /** Shows the user how it went, in the browser. */
  show(title: string, next: string): void;
}

/** Listens on this computer alone, for the browser to come back from signing in. */
async function listen(state: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const server = createServer();
  let stop = () => {};
  const back = new Promise<Back>((resolve, reject) => {
    const late = setTimeout(
      () => reject(new YardError('Nobody signed in within an hour', { code: 'timed_out' })),
      SIGN_IN_ENDS_MS,
    ).unref();
    const abort = () => reject(signal?.reason);
    signal?.addEventListener('abort', abort);
    stop = () => {
      clearTimeout(late);
      signal?.removeEventListener('abort', abort);
      server.close();
    };
    server.on('request', (request, response) => {
      const [path, query] = (request.url ?? '').split('?', 2);
      const answer = new URLSearchParams(query);
      // Any page the user has open can call this, but only Yard knows the state.
      if (path !== '/callback' || answer.get('state') !== state) {
        response.writeHead(404, { Connection: 'close' }).end();
        return;
      }
      const show = (title: string, next: string) => {
        // A browser may hold more connections open, which would keep the app running.
        response.on('close', () => server.closeAllConnections());
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'close',
        });
        response.end(page(title, next));
      };
      resolve({ answer, show });
    });
  });
  // Opening the browser can fail first, and then nothing waits for this.
  back.catch(() => server.closeAllConnections());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { returnAddress: `http://127.0.0.1:${port}/callback`, back, stop };
}

const page = (title: string, next: string) => `<!doctype html>
<html lang="en">
  <meta name="viewport" content="width=device-width">
  <meta name="color-scheme" content="light dark">
  <title>${title}</title>
  <body style="margin: 20vh 1rem; text-align: center; font-family: system-ui, sans-serif">
    <h1 style="font-size: 1.5rem">${title}</h1>
    <p>${next}</p>
`;

async function openBrowser(url: string): Promise<void> {
  const [command, args] = {
    darwin: ['open', [url]] as const,
    win32: ['rundll32', ['url.dll,FileProtocolHandler', url]] as const,
  }[process.platform as string] ?? ['xdg-open', [url]];
  const opened = spawn(command, args, { stdio: 'ignore', detached: true });
  try {
    await once(opened, 'spawn');
  } catch (cause) {
    throw new YardError("Couldn't open the browser", { cause });
  }
  opened.unref();
}
