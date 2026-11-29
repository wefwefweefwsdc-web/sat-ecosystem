import { Component, DestroyRef, ElementRef, effect, inject, input, signal, untracked } from '@angular/core';
import { Bell } from 'lucide';
import { Icon } from '@ui';
import { catchError, of } from 'rxjs';
import { ApiClient } from '@core/api/api-client';
import { REPORT_REPLY_TYPE, ReportReplies } from '@core/support';
import { cn } from '@lib/utils';

interface NotifItem {
  id: number;
  title: string;
  message: string;
  type: string;
  is_read: boolean;
  created_at: string;
  action_url?: string;
}

interface NotifPage {
  notifications: NotifItem[];
  unread_count: number;
}

/** A tab coming back into view reloads, but not more often than this. */
const FOCUS_RELOAD_MS = 60_000;

/**
 * Header bell: the signed-in user's notifications from /analytics/notifications, polled.
 *
 * With `replies` on (the student header), a staff answer to one of the user's bug reports opens
 * in the answer popup instead of just being marked read, and any answer the page has not met yet
 * is handed to `ReportReplies`, so it pops up without a reload.
 */
@Component({
  selector: 'app-notification-bell',
  imports: [Icon],
  template: `
    <div class="relative">
      <button type="button" [class]="buttonClass()" aria-label="Notifications" [attr.aria-expanded]="open()" (click)="open.update(toggle)">
        <svg [appIcon]="Bell" [class]="iconClass()"></svg>
        @if (unread() > 0) {
          <span class="absolute -top-0.5 -right-0.5 h-4 min-w-4 px-0.5 rounded-full bg-red-500 text-[10px] font-bold text-white flex items-center justify-center">
            {{ unread() > 9 ? '9+' : unread() }}
          </span>
        }
      </button>

      @if (open()) {
        <div [class]="panelClass()">
          <div class="flex items-center justify-between px-4 py-2.5 border-b">
            <span class="text-sm font-semibold">Notifications</span>
            @if (unread() > 0) {
              <button type="button" class="text-xs text-primary hover:underline" (click)="markAll()">Mark all read</button>
            }
          </div>
          <div class="max-h-80 overflow-y-auto divide-y">
            @if (notifications().length === 0) {
              <p class="px-4 py-6 text-sm text-muted-foreground text-center">No notifications</p>
            } @else {
              @for (n of notifications(); track n.id) {
                <div [class]="itemClass(n)" role="button" tabindex="0" (click)="openItem(n)" (keydown.enter)="openItem(n)">
                  <p [class]="cn('font-medium truncate', !n.is_read && 'text-primary')">{{ n.title }}</p>
                  <p class="text-muted-foreground text-xs mt-0.5 line-clamp-2">{{ n.message }}</p>
                  <p class="text-muted-foreground text-[11px] mt-1">{{ formatDate(n.created_at) }}</p>
                </div>
              }
            }
          </div>
        </div>
      }
    </div>
  `,
  host: {
    '(document:mousedown)': 'onDocumentClick($event)',
    '(window:focus)': 'onFocus()',
  },
})
export class NotificationBell {
  private readonly api = inject(ApiClient);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly replyStore = inject(ReportReplies);

  /** How often to poll. The admin header keeps 30 s; the student header asks far less often. */
  readonly pollMs = input(30_000);
  /** True where staff answers to bug reports should open in the answer popup. */
  readonly replies = input(false);
  readonly buttonClass = input('relative p-1.5 rounded-lg hover:bg-muted transition-colors');
  readonly iconClass = input('h-5 w-5 text-muted-foreground');
  readonly panelClass = input('absolute right-0 top-9 w-80 bg-card border rounded-xl shadow-lg z-50 overflow-hidden');

  protected readonly Bell = Bell;
  protected readonly cn = cn;
  protected readonly open = signal(false);
  protected readonly notifications = signal<NotifItem[]>([]);
  protected readonly unread = signal(0);
  protected readonly toggle = (v: boolean) => !v;
  private lastLoad = 0;

  constructor() {
    let timer: ReturnType<typeof setInterval> | undefined;
    effect(() => {
      const every = this.pollMs();
      untracked(() => this.load());
      clearInterval(timer);
      timer = setInterval(() => this.load(), Math.max(every, 10_000));
    });
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    // The popup marked an answer read: the badge follows.
    effect(() => {
      if (this.replyStore.readVersion() > 0 && untracked(this.replies)) untracked(() => this.load());
    });
  }

  private load(): void {
    this.lastLoad = Date.now();
    this.api
      .get<NotifPage>('/analytics/notifications', { limit: 20 })
      .pipe(catchError(() => of(null)))
      .subscribe((page) => {
        if (!page) return;
        const items = page.notifications ?? [];
        this.notifications.set(items);
        this.unread.set(page.unread_count ?? 0);
        if (this.replies()) {
          this.replyStore.sync(items.filter((n) => n.type === REPORT_REPLY_TYPE && !n.is_read).map((n) => n.id));
        }
      });
  }

  protected markAll(): void {
    this.api.post('/analytics/notifications/read-all').pipe(catchError(() => of(null))).subscribe(() => this.load());
  }

  protected openItem(n: NotifItem): void {
    this.open.set(false);
    if (this.replies() && n.type === REPORT_REPLY_TYPE) {
      // The popup marks it read when it is closed.
      this.replyStore.open(n.id);
      return;
    }
    if (!n.is_read) {
      this.api.post('/analytics/notifications/' + n.id + '/read').pipe(catchError(() => of(null))).subscribe(() => this.load());
    }
  }

  protected itemClass(n: NotifItem): string {
    return cn('px-4 py-3 text-sm cursor-pointer hover:bg-muted/50 transition-colors outline-none focus-visible:bg-muted/50', !n.is_read && 'bg-primary/5');
  }

  protected formatDate(iso: string): string {
    return new Date(iso).toLocaleString();
  }

  protected onDocumentClick(event: MouseEvent): void {
    if (!this.host.nativeElement.contains(event.target as Node)) this.open.set(false);
  }

  protected onFocus(): void {
    if (Date.now() - this.lastLoad >= FOCUS_RELOAD_MS) this.load();
  }
}
