import { Injectable, computed, inject, signal } from '@angular/core';
import { catchError, of } from 'rxjs';
import { ApiClient } from '@core/api/api-client';

/** The notification type an answer is stored under; the bell opens these in the popup. */
export const REPORT_REPLY_TYPE = 'report_reply';

/** One staff answer to a report the signed-in user filed: `GET /reports/replies`. */
export interface ReportReply {
  /** The notification's id; `POST /analytics/notifications/:id/read` marks it seen. */
  id: number;
  report_id: number;
  subject: string;
  /** What the user wrote, clipped to 300 characters by the API. */
  report_message: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

/**
 * The full-screen student popup on screen right now, by name. Two never stack: each one shows
 * only while this is null or its own name, and gives it back when it closes.
 */
export const popupOnScreen = signal<string | null>(null);

export function claimPopup(name: string): void {
  if (popupOnScreen() === null) popupOnScreen.set(name);
}

export function releasePopup(name: string): void {
  if (popupOnScreen() === name) popupOnScreen.set(null);
}

/**
 * True while a staff answer is waiting to be read on this visit. The dashboard's own popups
 * (what's new, connect Telegram) give way to it: an answer to the user's own report comes first.
 */
export const replyWaiting = signal(false);

/**
 * Staff answers to the user's bug reports. An answer is a notification, so the bell lists it;
 * this holds the ones the popup still has to show, oldest first, and the one opened from the bell.
 */
@Injectable({ providedIn: 'root' })
export class ReportReplies {
  private readonly api = inject(ApiClient);

  /** Unread answers, oldest first. The popup shows the head. */
  readonly queue = signal<ReportReply[]>([]);
  /** An answer opened from the bell: shown even when it was already read. */
  readonly opened = signal<ReportReply | null>(null);
  readonly current = computed(() => this.opened() ?? this.queue()[0] ?? null);
  /** How many are waiting, the one on screen included, for "1 of 3". */
  readonly total = computed(() => (this.opened() ? 1 : this.queue().length));
  /** Bumped when the popup marks one read, so the bell refreshes its badge. */
  readonly readVersion = signal(0);

  private userId: number | null = null;
  /** Every answer id this page load has queued or shown, so a poll never re-queues one. */
  private readonly known = new Set<number>();

  /** Once per signed-in user per page load: the unread answers, for the popup. */
  start(userId: number): void {
    if (this.userId === userId) return;
    this.userId = userId;
    this.known.clear();
    this.queue.set([]);
    this.opened.set(null);
    replyWaiting.set(false);
    this.fetchUnread();
  }

  /** The bell saw these unread answer ids; any this page has not met yet are fetched and queued. */
  sync(unreadIds: number[]): void {
    if (this.userId !== null && unreadIds.some((id) => !this.known.has(id))) this.fetchUnread();
  }

  /** From the bell: show this answer in the popup, read or not. */
  open(id: number): void {
    const queued = this.queue().find((r) => r.id === id);
    if (queued) {
      this.opened.set(queued);
      return;
    }
    this.api
      .get<{ replies: ReportReply[] }>('/reports/replies')
      .pipe(catchError(() => of(null)))
      .subscribe((page) => {
        const reply = page?.replies?.find((r) => r.id === id);
        if (reply) this.opened.set(reply);
      });
  }

  /** "Got it": marks the answer on screen read and moves to the next one. */
  dismiss(): void {
    const reply = this.current();
    if (!reply) return;
    this.known.add(reply.id);
    this.opened.set(null);
    this.queue.update((q) => q.filter((r) => r.id !== reply.id));
    replyWaiting.set(this.queue().length > 0);
    if (reply.is_read) return;
    this.api
      .post('/analytics/notifications/' + reply.id + '/read')
      .pipe(catchError(() => of(null)))
      .subscribe(() => this.readVersion.update((n) => n + 1));
  }

  private fetchUnread(): void {
    const forUser = this.userId;
    this.api
      .get<{ replies: ReportReply[] }>('/reports/replies', { unread_only: true })
      .pipe(catchError(() => of(null)))
      .subscribe((page) => {
        if (!page || this.userId !== forUser) return;
        const fresh = (page.replies ?? []).filter((r) => !this.known.has(r.id)).reverse();
        for (const r of fresh) this.known.add(r.id);
        if (fresh.length) this.queue.update((q) => [...q, ...fresh]);
        replyWaiting.set(this.queue().length > 0);
      });
  }
}
