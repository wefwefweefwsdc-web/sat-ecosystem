import { HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';
import { PUBLIC_REQUEST } from '../auth';

/**
 * Port of the two `fetch` calls LandingPage.tsx made against `/orders/book` — the landing
 * page's only write. There was no React service file for it: the page posted raw JSON.
 *
 * The route is public and takes two different shapes through one endpoint. The server picks
 * the template by looking at `full_name`: when it is a non-empty string the message is the
 * "Sayt Hero" callback request, otherwise it is a book order and `first_name`/`last_name`/
 * `address`/`book_title` are read instead. That is why the two methods here never mix their
 * fields — sending `full_name: ''` alongside a book would post the book down the hero branch
 * and lose the title.
 *
 * The endpoint answers 200 whether or not Telegram is reachable, so a resolved call means
 * "accepted", not "delivered" — the React page made the same assumption.
 */

/** One cart line: a book id from `data/books.ts` and how many copies. The server sets the price. */
export interface BookOrderItem {
  book_id: string;
  qty: number;
}

export interface BookOrder {
  first_name: string;
  last_name: string;
  phone: string;
  address: string;
  /** A readable summary; when `items` is sent the server rewrites it from them. */
  book_title: string;
  /** The cart. Absent on the old single-book shape, which the API still takes. */
  items?: BookOrderItem[];
  notes?: string | null;
}

export interface CallbackRequest {
  full_name: string;
  phone: string;
  role: string;
  need: string;
  notes: string;
}

/**
 * A lead from the ad landing page (/kurs). `source` is what sends it down the server's
 * "Reklama" card and marks it as an ad lead in the Kassa inbox; the utm_* fields are copied
 * from the ad's link so the managers can see which campaign brought it.
 */
export interface AdLead {
  full_name: string;
  phone: string;
  age: string;
  city: string;
  need: string;
  source: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
}

@Injectable({ providedIn: 'root' })
export class OrdersService {
  private readonly api = inject(ApiClient);

  /** No bearer: a visitor ordering a book has no account yet. */
  private guest(): HttpContext {
    return new HttpContext().set(PUBLIC_REQUEST, true);
  }

  orderBook(order: BookOrder): Observable<{ ok: boolean }> {
    return this.api.post<{ ok: boolean }>('/orders/book', order, undefined, this.guest());
  }

  requestCallback(request: CallbackRequest): Observable<{ ok: boolean }> {
    return this.api.post<{ ok: boolean }>('/orders/book', request, undefined, this.guest());
  }

  submitLead(lead: AdLead): Observable<{ ok: boolean }> {
    return this.api.post<{ ok: boolean }>('/orders/book', lead, undefined, this.guest());
  }
}
