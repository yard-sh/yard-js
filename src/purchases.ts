import type { FulfillmentsApi, YardAuthApi } from './generated/apis/index.js';
import type { PendingFulfillment } from './generated/models/index.js';
import { YardError } from './error.js';
import { paginate } from './paginate.js';

/** A purchase of a consumable that its buyer hasn't got yet. */
export type UndeliveredPurchase = Pick<
  PendingFulfillment,
  'transactionId' | 'productKey' | 'productName' | 'quantity' | 'purchasedAt'
>;

interface Delivery<P> {
  /** Your team's ID, which never changes, or its username. */
  team: string;
  /** The project's ID, which never changes, or its slug. */
  project: string;
  /**
   * Gives a purchase to its buyer, all of its `quantity`, and throws when it can't. The same
   * purchase can come again, as when your app stopped before Yard heard of it, so save its
   * `transactionId` with what you gave and give nothing the second time.
   */
  deliver: (purchase: P) => void | Promise<void>;
}

export interface DeliverPurchasesRequest extends Delivery<PendingFulfillment> {
  /** The sandbox whose purchases to deliver, in place of the project's own. */
  sandbox?: string;
}

export interface DeliverMyPurchasesRequest extends Delivery<UndeliveredPurchase> {
  /** The ID of the client your user signed in to your app with. */
  clientId: string;
}

/** What became of each purchase there was to deliver. */
export interface Deliveries<P> {
  /** Those you gave, which Yard now has as delivered. */
  delivered: P[];
  /** Those that were refunded while you gave them. Take them back. */
  refunded: P[];
  /** Those you couldn't give, or Yard couldn't mark, with what was thrown. They come again. */
  failed: { purchase: P; error: unknown }[];
}

export async function deliverPurchases(
  fulfillments: FulfillmentsApi,
  { team, project, sandbox, deliver }: DeliverPurchasesRequest,
): Promise<Deliveries<PendingFulfillment>> {
  const pending: PendingFulfillment[] = [];
  const pages = paginate((at) =>
    fulfillments.listPendingFulfillments({ team, project, sandbox, ...at }),
  );
  for await (const purchase of pages) pending.push(purchase);
  return deliverEach(pending, deliver, (transactionId) =>
    fulfillments.fulfillPurchase({ team, project, sandbox, transactionId }),
  );
}

export async function deliverMyPurchases(
  yardAuth: YardAuthApi,
  { team, project, clientId, deliver }: DeliverMyPurchasesRequest,
): Promise<Deliveries<UndeliveredPurchase>> {
  const { items } = await yardAuth.listMyProducts({ team, project, clientId });
  const pending = items.flatMap(({ transactionId, status, key, name, quantity, acquiredAt }) =>
    transactionId && status === 'unfulfilled'
      ? [{ transactionId, productKey: key, productName: name, quantity, purchasedAt: acquiredAt }]
      : [],
  );
  return deliverEach(pending, deliver, (transactionId) =>
    yardAuth.fulfillMyPurchase({ team, project, clientId, transactionId }),
  );
}

async function deliverEach<P extends UndeliveredPurchase>(
  pending: P[],
  deliver: (purchase: P) => void | Promise<void>,
  markDelivered: (transactionId: string) => Promise<unknown>,
): Promise<Deliveries<P>> {
  const done: Deliveries<P> = { delivered: [], refunded: [], failed: [] };
  for (const purchase of pending) {
    try {
      await deliver(purchase);
    } catch (error) {
      done.failed.push({ purchase, error });
      continue;
    }
    try {
      await markDelivered(purchase.transactionId);
      done.delivered.push(purchase);
    } catch (error) {
      if (error instanceof YardError && error.code === 'purchase_refunded') {
        done.refunded.push(purchase);
      } else {
        done.failed.push({ purchase, error });
      }
    }
  }
  return done;
}
