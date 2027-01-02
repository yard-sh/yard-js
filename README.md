# Yard SDK for JavaScript and TypeScript

License keys, updates, sign-in, webhooks and the whole [Yard API](https://docs.yard.sh/api/getting-started/introduction).

```sh
npm install @yard-sh/sdk
```

It runs in Node.js 22 and later, Electron, Workers and web pages.

## Check a license key

```ts
import { Yard } from '@yard-sh/sdk';
import { deviceId } from '@yard-sh/sdk/node';

const yard = new Yard({ apiKey: 'yard_...', app: 'MyApp/2.1' });

const check = await yard.checkLicense({
  team: 'TEAM_ID',
  project: 'PROJECT_ID',
  licenseKey,
  deviceId: deviceId(join(app.getPath('userData'), 'device')),
});
switch (check.status) {
  case 'valid':
    return unlock();
  case 'invalid':
    return lock(check.message);
  case 'not_checked':
    return keepWhatYouLastKnew();
}
```

- **Lock your app on `invalid` alone.** `not_checked` is a problem with the connection, your API key or your plan, and says nothing about the user's key.
- **Build in an API key with the `licenses:validate` and `licenses:activate` scopes only.** Everyone who has your app can read it.
- **In a web page,** `@yard-sh/sdk/node` isn't there. Keep a `crypto.randomUUID()` in `localStorage` for the device's ID.

## Check for an update

```ts
import { downloadTo } from '@yard-sh/sdk/node';
import { compare } from 'semver';

const release = await yard.checkForUpdate({
  team: 'TEAM_ID',
  project: 'PROJECT_ID',
  licenseKey,
  currentVersion: 'v1.2.0',
  compareVersions: compare, // how your own versions sort
  channel, // the one the user picked, if any
});
const file = release?.files.find(({ filename }) => filename.endsWith('.zip'));
if (file) await downloadTo(yard, file, 'update.zip');
```

- **Yard doesn't read meaning into your versions,** so your app says how two of them sort.
- **`downloadTo` saves the file under its name once it is complete** and its SHA-256 is the one Yard has. Without Node.js, `yard.download(file)` answers the `Response`.

## Sign a user in

```ts
import { UserSession } from '@yard-sh/sdk/node';

const session = new UserSession({
  signInAddress: 'https://auth.yard.sh/PROJECT_ID',
  clientId: 'CLIENT_ID', // a "Desktop or phone app" client, which returns to http://127.0.0.1/callback
  store, // `load` and `save` a text in the system's keychain
});
const yard = new Yard({ accessToken: session.accessToken });

if (!(await session.isSignedIn())) await session.signIn();
const user = await yard.yardAuth.getUserInfo({ team, project, clientId });
```

- **The user signs in with their own browser.** The app never hears of one who closes the page, so offer a way to stop, with `signIn({ signal })`, or to begin again.
- **The access token is renewed by itself.** Each renewal ends the one before, so use one `UserSession`, in one process.
- **A `SignedOutError`** means the sign-in has ended. Sign the user in again.
- **[A `store`, written out](https://docs.yard.sh/sdks/javascript/sign-a-user-in).** Without one, the sign-in ends with your app.

## Read a webhook

```ts
import { readWebhook, WebhookSignatureError } from '@yard-sh/sdk';

export async function POST(request: Request) {
  try {
    const event = await readWebhook({
      body: await request.text(),
      signature: request.headers.get('Yard-Signature'),
      secret: process.env.YARD_WEBHOOK_SECRET!,
    });
    if (event.type === 'sale.completed') await grantAccess(event.data.transaction);
    return new Response();
  } catch (error) {
    if (error instanceof WebhookSignatureError) return new Response(null, { status: 401 });
    throw error;
  }
}
```

- **Pass the body as it arrived.** Parsed and written again, it no longer fits its signature.
- **Set the webhook to the SDK's own version,** `YARD_VERSION`, in its **Settings** tab.
- **An event this SDK doesn't know** has the type `unknown`. Answer it with a `2xx`, as any you don't handle.

## Call the API

Each group of the [API reference](https://docs.yard.sh/api/getting-started/introduction) is a property of `Yard`, and each endpoint a method of the group.

```ts
import { paginate, Yard, YardError } from '@yard-sh/sdk';

const yard = new Yard({ apiKey: process.env.YARD_API_KEY });

const sales = paginate((at) =>
  yard.transactions.listTransactions({ team: 'acme', status: 'completed', ...at }),
);
for await (const sale of sales) console.log(sale.transactionId, sale.totalCents);

try {
  await yard.releases.getRelease({ team: 'acme', project: 'my-app', releaseId });
} catch (error) {
  if (error instanceof YardError && error.code === 'release_not_found') return null;
  throw error;
}
```

- **Rate limits:** a call Yard asks to slow down is sent again after the wait it names, up to a minute each time and twice in all. `maxWaitSeconds` changes that.
- **Yard versions:** the SDK is written for one version of Yard, `YARD_VERSION`, and keeps getting that version's answers.
