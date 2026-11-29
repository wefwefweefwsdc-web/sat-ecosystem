/**
 * `/api/v1/email/*`: leaving and rejoining the bulk emails (the discount offer, the free-week
 * reminder, the admin broadcast). Password resets and score reports are never affected.
 */

/** What the site's /unsubscribe page shows for the token in its link. */
export interface EmailSubscriptionStatus {
  /** The account's address with most of the name hidden: `a***z@gmail.com`. */
  email_hint: string;
  /** True while the account is on the opt-out list. */
  unsubscribed: boolean;
}
