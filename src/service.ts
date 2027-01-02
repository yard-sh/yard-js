import type { Entitlement } from './generated/models/index.js';

/** Who a request to a service hosted on Yard is from. */
export interface ServiceUser {
  /** The user's ID on your project, which stays the same. Use it as your database key. */
  userId: string;
  /** Null when their account has none. */
  email: string | null;
  /** Anything but `none` has access. `team` is a member of your own team, who has all of it. */
  entitlement: Entitlement;
  /** The key of the tier they hold, which stays the same when you rename it. Null without one. */
  tierKey: string | null;
  /** That tier's name, to show. Null without one. */
  tierName: string | null;
  /** The client whose access token came with the request. Null for a browser on your site. */
  clientId: string | null;
}

/**
 * The user a request to your service is from, or null when nobody is signed in.
 *
 * Only for a [service hosted on Yard](https://docs.yard.sh/platform/services/overview), where Yard
 * writes these headers and takes out any that a visitor sends. On any other server, anyone could
 * send them and be whoever they like.
 */
export function readUser(headers: Headers): ServiceUser | null {
  const userId = headers.get('Yard-User-Id');
  if (!userId) return null;
  return {
    userId,
    email: headers.get('Yard-Email'),
    entitlement: (headers.get('Yard-Entitlement') ?? 'none') as Entitlement,
    tierKey: headers.get('Yard-Tier-Key'),
    tierName: headers.get('Yard-Tier-Name'),
    clientId: headers.get('Yard-Client-Id'),
  };
}
