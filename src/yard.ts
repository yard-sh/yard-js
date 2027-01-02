import * as apis from './generated/apis/index.js';
import type {
  DownloadFile,
  PendingFulfillment,
  UpdateFile,
  UpdateRelease,
} from './generated/models/index.js';
import { Configuration, type Middleware } from './generated/runtime.js';
import { YARD_VERSION } from './generated/version.js';
import { YardError } from './error.js';
import { checkLicense, type LicenseCheck, type LicenseCheckRequest } from './licenses.js';
import { nameOf } from './name.js';
import {
  deliverMyPurchases,
  deliverPurchases,
  type Deliveries,
  type DeliverMyPurchasesRequest,
  type DeliverPurchasesRequest,
  type UndeliveredPurchase,
} from './purchases.js';
import { sender, type Send } from './send.js';
import {
  checkForMyUpdate,
  checkForUpdate,
  type MyUpdate,
  type MyUpdateCheckRequest,
  type UpdateCheckRequest,
} from './updates.js';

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
  /**
   * The Yard Auth access token your app got for its user, for the calls in `yardAuth`. In Node.js
   * and Electron, `UserSession` from `@yard-sh/sdk/node` signs the user in and has it.
   */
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
  readonly #accessToken: () => Promise<string>;
  /** An app waits for its license check to start, so this one never waits for Yard's rate limit. */
  readonly #licensesAtOnce: apis.LicensesApi;

  constructor(options: YardOptions = {}) {
    // Called as a plain function: browsers refuse their `fetch` as a method of something else.
    const ask = options.fetch ?? ((url, init) => fetch(url, init));
    this.#send = sender(ask, options.maxWaitSeconds ?? 60);
    this.#headers = nameOf(options.app);
    this.#accessToken = () => credentialFor(options, 'YardAuthToken');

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
   * be asked, it says so, which is not the same as an invalid key, and with a `store` also what the
   * last check found. Check once at launch and keep the answer, since every install shares your API
   * key's rate limit.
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
   * Looks for a newer release for the user who signed in with Yard Auth, in an app without license
   * keys. Answers null when there is none. Needs the `accessToken`.
   */
  checkForMyUpdate(request: MyUpdateCheckRequest): Promise<MyUpdate | null> {
    return checkForMyUpdate(this.yardAuth, request);
  }

  /**
   * Downloads a file that `checkForUpdate` or `checkForMyUpdate` answered. One for a signed-in user
   * is asked for with their access token, which Yard alone gets, and throws a {@link YardError}
   * whose `code` is `download_locked` when it isn't for them. In Node.js, `downloadTo` from
   * `@yard-sh/sdk/node` saves the file and checks that it arrived whole.
   */
  async download(
    file: Pick<UpdateFile, 'downloadUrl'> | DownloadFile,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<Response> {
    if (!('access' in file))
      return this.#send(file.downloadUrl, { headers: this.#headers, signal });
    if (!file.downloadUrl) {
      throw new YardError(`This user may not download ${file.filename}`, {
        code: 'download_locked',
      });
    }
    const headers = { ...this.#headers, Authorization: `Bearer ${await this.#accessToken()}` };
    return this.#send(file.downloadUrl, { headers, signal });
  }

  /**
   * Gives every purchase of a consumable that is waiting to be delivered to its buyer, with your
   * `deliver`, and then tells Yard. Run it on your server, when a purchase's webhook arrives and
   * now and then besides, one at a time. Goes on past one that fails, which comes again next time.
   */
  deliverPurchases(request: DeliverPurchasesRequest): Promise<Deliveries<PendingFulfillment>> {
    return deliverPurchases(this.fulfillments, request);
  }

  /**
   * Gives the signed-in user the consumables they bought and haven't got yet, with your `deliver`,
   * and then tells Yard. For an app that keeps what it gives on the user's own device: run it at
   * launch and after a checkout. Needs the `accessToken`.
   */
  deliverMyPurchases(request: DeliverMyPurchasesRequest): Promise<Deliveries<UndeliveredPurchase>> {
    return deliverMyPurchases(this.yardAuth, request);
  }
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
