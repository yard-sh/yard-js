import * as apis from './generated/apis/index.js';
import type { UpdateFile, UpdateRelease } from './generated/models/index.js';
import { Configuration, type Middleware } from './generated/runtime.js';
import { SDK_VERSION, YARD_VERSION } from './generated/version.js';
import { checkLicense, type LicenseCheck, type LicenseCheckRequest } from './licenses.js';
import { sender, type Send } from './send.js';
import { checkForUpdate, type UpdateCheckRequest } from './updates.js';

/** A credential, or what answers it at the moment of a call. */
export type Credential = string | (() => string | Promise<string>);

export interface YardOptions {
  /**
   * An API key of your team. An app you ship may hold one with integration scopes alone, which
   * check license keys and read a project's public metadata. Keep any other on your server.
   */
  apiKey?: Credential;
  /** Your user's license key, for the calls in `updates`. */
  licenseKey?: Credential;
  /** The Yard Auth access token your app got for its user, for the calls in `yardAuth`. */
  accessToken?: Credential;
  /** Your app's name and version, such as `MyApp/2.1`, which each call names beside the SDK's. */
  app?: string;
  /**
   * The longest to wait, in seconds, when Yard asks a call to slow down. It is then sent again, up
   * to twice. 60 unless you say otherwise, and 0 to never wait.
   */
  maxWaitSeconds?: number;
  /** Where the API is. Only for a Yard of your own, such as one for tests. */
  baseUrl?: string;
  /** What sends the requests, in place of the built-in `fetch`. */
  fetch?: typeof fetch;
}

// What `sender` throws is the whole story, which the generated code would wrap in an error of its own.
const asThrown: Middleware = {
  onError: async ({ error }) => {
    throw error;
  },
};

/**
 * Yard's API. Each property holds the calls of one group, as the
 * [API reference](https://docs.yard.sh/api/getting-started/introduction) has them, and the methods do the work an app would
 * otherwise write around them.
 *
 * ```ts
 * const yard = new Yard({ apiKey: process.env.YARD_API_KEY });
 * const sale = await yard.transactions.getTransaction({ team: 'acme', transactionId });
 * ```
 */
export class Yard {
  readonly channels: apis.ChannelsApi;
  readonly coupons: apis.CouponsApi;
  readonly fulfillments: apis.FulfillmentsApi;
  readonly licenses: apis.LicensesApi;
  readonly projects: apis.ProjectsApi;
  readonly releases: apis.ReleasesApi;
  readonly sandboxes: apis.SandboxesApi;
  readonly services: apis.ServicesApi;
  readonly subscriptions: apis.SubscriptionsApi;
  readonly transactions: apis.TransactionsApi;
  readonly updates: apis.UpdatesApi;
  readonly users: apis.UsersApi;
  readonly yardAuth: apis.YardAuthApi;

  readonly #send: Send;
  readonly #headers: Record<string, string>;
  /** An app waits for its license check to start, so this one never waits for Yard's rate limit. */
  readonly #licensesAtOnce: apis.LicensesApi;

  constructor(options: YardOptions = {}) {
    // Called as a plain function: browsers refuse their `fetch` as a method of something else.
    const ask = options.fetch ?? ((url, init) => fetch(url, init));
    this.#send = sender(ask, options.maxWaitSeconds ?? 60);
    this.#headers = nameOf(options.app);

    const configuration = (fetchApi: Send) =>
      new Configuration({
        basePath: options.baseUrl ?? 'https://api.yard.sh',
        fetchApi: (url, init) => fetchApi(String(url), init),
        headers: this.#headers,
        middleware: [asThrown],
        apiKey: YARD_VERSION,
        accessToken: (scheme) => credentialFor(options, scheme),
      });
    const api = configuration(this.#send);
    this.channels = new apis.ChannelsApi(api);
    this.coupons = new apis.CouponsApi(api);
    this.fulfillments = new apis.FulfillmentsApi(api);
    this.licenses = new apis.LicensesApi(api);
    this.projects = new apis.ProjectsApi(api);
    this.releases = new apis.ReleasesApi(api);
    this.sandboxes = new apis.SandboxesApi(api);
    this.services = new apis.ServicesApi(api);
    this.subscriptions = new apis.SubscriptionsApi(api);
    this.transactions = new apis.TransactionsApi(api);
    this.updates = new apis.UpdatesApi(api);
    this.users = new apis.UsersApi(api);
    this.yardAuth = new apis.YardAuthApi(api);
    this.#licensesAtOnce = new apis.LicensesApi(configuration(sender(ask, 0)));
  }

  /**
   * Checks a license key, and activates the device you name. It never throws: when Yard couldn't
   * be asked, it says so, which is not the same as an invalid key. Check once at launch and keep
   * the answer, since every install shares your API key's rate limit.
   */
  checkLicense(request: LicenseCheckRequest): Promise<LicenseCheck> {
    return checkLicense(this.#licensesAtOnce, request);
  }

  /**
   * Looks for a newer release, in the channel the user picked and in the one your project serves.
   * Answers null when there is none. Get the channels to pick from with
   * `updates.listUpdateChannels`.
   */
  checkForUpdate(request: UpdateCheckRequest): Promise<UpdateRelease | null> {
    return checkForUpdate(this.updates, request);
  }

  /**
   * Downloads a file of an update. Its address carries what it needs, so no credential is sent with
   * it. In Node.js, `downloadTo` from `@yard-sh/sdk/node` saves it and checks that it arrived whole.
   */
  download(
    file: Pick<UpdateFile, 'downloadUrl'>,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<Response> {
    return this.#send(file.downloadUrl, { headers: this.#headers, signal });
  }
}

/** A web page has the browser's name for it, and may not set another across sites. */
function nameOf(app?: string): Record<string, string> {
  if ('location' in globalThis && globalThis.location) return {};
  const name = `yard-js/${SDK_VERSION} (${YARD_VERSION})`;
  return { 'User-Agent': app ? `${name} ${app}` : name };
}

/** The credential for one of the document's security schemes, or none. */
async function credentialFor(options: YardOptions, scheme = ''): Promise<string> {
  const credentials: Record<string, Credential | undefined> = {
    BearerAuth: options.apiKey,
    LicenseKeyAuth: options.licenseKey,
    YardAuthToken: options.accessToken,
  };
  const credential = credentials[scheme];
  return (typeof credential === 'function' ? await credential() : credential) ?? '';
}
