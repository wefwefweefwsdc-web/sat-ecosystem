import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Subscription } from 'rxjs';
import { Ban, Copy, Link2, Loader2, Plus, RefreshCw, TriangleAlert, X } from 'lucide';
import {
  ALERT_DIALOG,
  Badge,
  Button,
  CARD,
  Icon,
  Input,
  Label,
  Select,
  TABLE,
  ToastService,
  type BadgeVariant,
  type SelectOption,
} from '@ui';
import { apiErrorMessage } from '@core/api/api-error';
import { formatTashkent } from '@lib/tashkent-time';
import { InvestorService } from './investor.service';
import {
  DEFAULT_INVESTOR_LINK_DAYS,
  INVESTOR_LINK_EXPIRY_DAYS,
  type InvestorLinkCreated,
  type InvestorLinkOut,
  type InvestorLinkStatus,
} from './investor.types';

/**
 * The contract's cap on a label. The server measures it after trimming, so a box capped at the
 * same length can never hold a label the server would refuse for its length.
 */
const LABEL_MAX = 120;

const EXPIRY_OPTIONS: SelectOption[] = INVESTOR_LINK_EXPIRY_DAYS.map((days) => ({
  value: String(days),
  label: days + ' days',
}));

interface StatusBadge {
  label: string;
  variant: BadgeVariant;
  class: string;
}

/** Navy for a link that still opens the dashboard; the two that no longer do stay quiet. */
const STATUS_BADGES: Record<InvestorLinkStatus, StatusBadge> = {
  active: {
    label: 'Active',
    variant: 'outline',
    class: 'border-transparent bg-primary/10 text-primary',
  },
  expired: { label: 'Expired', variant: 'secondary', class: '' },
  revoked: { label: 'Revoked', variant: 'outline', class: 'text-muted-foreground' },
};

/** Every string a row shows, worked out once per list change rather than per change detection. */
interface LinkRow {
  link: InvestorLinkOut;
  createdBy: string;
  created: string;
  expires: string;
  status: StatusBadge;
  /** `Revoked 2 Oct 2026, 19:33` as a revoked link's tooltip; the table has no column for it. */
  statusTitle: string | null;
  lastOpened: string;
  views: string;
  canRevoke: boolean;
}

/**
 * The row as the table keeps it: the create answer copied field by field, so the token - and
 * the URL built from it - cannot ride along into the list and outlive the box that shows them.
 */
function listRow(created: InvestorLinkCreated): InvestorLinkOut {
  return {
    id: created.id,
    label: created.label,
    created_by_name: created.created_by_name,
    created_at: created.created_at,
    expires_at: created.expires_at,
    revoked_at: created.revoked_at,
    last_opened_at: created.last_opened_at,
    open_count: created.open_count,
    status: created.status,
  };
}

/**
 * The Share links tab: make a read-only link to the investor dashboard, and see or revoke the
 * links already made.
 *
 * The server keeps only a hash of a link's token, so after a create the URL exists in exactly
 * one place - the answer to that request. It is shown here once, in `fresh`, until the admin
 * closes the box. No row, toast or log carries it, and nothing can ask for it again: a lost link
 * is revoked and replaced, never recovered.
 */
@Component({
  selector: 'app-investor-links',
  imports: [Badge, Button, Icon, Input, Label, Select, ...CARD, ...TABLE, ...ALERT_DIALOG],
  host: { class: 'block space-y-6' },
  template: `
    <div appCard>
      <div appCardHeader>
        <h2 appCardTitle class="flex items-center gap-2">
          <svg [appIcon]="Link2" class="h-4 w-4 text-primary"></svg>
          Create a share link
        </h2>
        <p appCardDescription>
          Anyone with the link can view the investor dashboard, and nothing else, without signing
          in, until it expires or is revoked. Label it with who it is for.
        </p>
      </div>
      <div appCardContent class="space-y-4">
        <form
          class="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem_auto] sm:items-end"
          (submit)="create($event)"
        >
          <div class="space-y-1.5">
            <label appLabel for="investor-link-label">Label</label>
            <input
              #labelInput
              appInput
              id="investor-link-label"
              autocomplete="off"
              required
              placeholder="e.g. Acme Ventures"
              [maxLength]="labelMax"
              [value]="label()"
              [attr.aria-invalid]="labelError() ? true : null"
              [attr.aria-describedby]="labelError() ? 'investor-link-label-error' : null"
              (input)="setLabel($any($event.target).value)"
            />
          </div>
          <div class="space-y-1.5">
            <!-- A bound id, so it lands on the combobox and not on the app-select host too. -->
            <label appLabel for="investor-link-expiry">Expires after</label>
            <app-select
              [id]="'investor-link-expiry'"
              [options]="expiryOptions"
              [value]="days()"
              (valueChange)="setDays($event)"
            />
          </div>
          <button appButton type="submit" class="gap-2" [disabled]="creating()">
            @if (creating()) {
              <svg
                [appIcon]="Loader2"
                class="h-4 w-4 animate-spin motion-reduce:animate-none"
              ></svg>
            } @else {
              <svg [appIcon]="Plus" class="h-4 w-4"></svg>
            }
            Create link
          </button>
        </form>

        @if (labelError(); as message) {
          <p id="investor-link-label-error" role="alert" class="text-sm text-destructive">
            {{ message }}
          </p>
        }

        @if (fresh(); as f) {
          <div class="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-4">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <p class="font-medium">Share link created</p>
                <p class="truncate text-sm text-muted-foreground" [title]="f.label">
                  For {{ f.label }}
                </p>
              </div>
              <button
                appButton
                type="button"
                variant="ghost"
                size="icon"
                class="-mr-2 -mt-2 shrink-0"
                aria-label="Dismiss the new link"
                (click)="dismiss()"
              >
                <svg [appIcon]="X" class="h-4 w-4"></svg>
              </button>
            </div>
            <div class="flex flex-col gap-2 sm:flex-row">
              <input
                appInput
                readonly
                class="bg-background font-mono"
                aria-label="Share link"
                [value]="f.url"
                (focus)="$any($event.target).select()"
              />
              <button
                #copyButton
                appButton
                type="button"
                class="shrink-0 gap-2"
                (click)="copy(f.url)"
              >
                <svg [appIcon]="Copy" class="h-4 w-4"></svg>
                Copy link
              </button>
            </div>
            <p
              class="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-900"
            >
              <svg [appIcon]="TriangleAlert" class="mt-0.5 h-4 w-4 shrink-0"></svg>
              <span>Copy it now - for security it is not shown again.</span>
            </p>
          </div>
        }
      </div>
    </div>

    <div appCard>
      <div appCardHeader class="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div class="space-y-1.5">
          <h2
            #linksHeading
            appCardTitle
            tabindex="-1"
            class="flex items-center gap-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            Share links
            @if (links(); as list) {
              <span appBadge variant="secondary">{{ list.length }}</span>
            }
          </h2>
          <p appCardDescription>
            Newest first. A view is one load of the dashboard through the link, and changing its
            period counts as another.
          </p>
        </div>
        <!-- Never disabled: a second press restarts the read, and a disabled button drops its focus. -->
        <button appButton type="button" variant="outline" size="sm" class="gap-2" (click)="load()">
          <svg
            [appIcon]="RefreshCw"
            class="h-4 w-4 motion-reduce:animate-none"
            [class.animate-spin]="loading()"
          ></svg>
          Refresh
        </button>
      </div>
      <div appCardContent>
        @if (loadError(); as message) {
          <div
            class="flex flex-col items-center gap-3 rounded-xl border border-destructive/40 bg-destructive/5 px-6 py-10 text-center"
          >
            <svg [appIcon]="TriangleAlert" class="h-6 w-6 text-destructive"></svg>
            <div>
              <p class="font-medium">Could not load the share links</p>
              <p class="text-sm text-muted-foreground">{{ message }}</p>
            </div>
            <button appButton type="button" variant="outline" class="gap-2" (click)="load()">
              <svg [appIcon]="RefreshCw" class="h-4 w-4"></svg>
              Try again
            </button>
          </div>
        } @else if (links() === null) {
          <div class="space-y-2">
            @for (i of skeletons; track i) {
              <div class="h-12 animate-pulse rounded-xl bg-muted motion-reduce:animate-none"></div>
            }
          </div>
        } @else if (rows().length === 0) {
          <div
            class="rounded-2xl border-2 border-dashed border-muted-foreground/20 py-12 text-center"
          >
            <svg [appIcon]="Link2" class="mx-auto mb-3 h-10 w-10 text-muted-foreground/40"></svg>
            <p class="font-semibold text-muted-foreground">No share links yet</p>
            <p class="mt-1 text-sm text-muted-foreground">
              Create one above to give an investor read-only access to the dashboard.
            </p>
          </div>
        } @else {
          <div
            appTableWrapper
            class="rounded-xl border transition-opacity"
            [class.opacity-60]="loading()"
            [attr.aria-busy]="loading()"
          >
            <table appTable>
              <thead appTableHeader class="bg-muted/50">
                <tr appTableRow class="hover:bg-transparent">
                  <th appTableHead class="px-4">Label</th>
                  <th appTableHead class="px-4">Created by</th>
                  <th appTableHead class="px-4">Created</th>
                  <th appTableHead class="px-4">Expires</th>
                  <th appTableHead class="px-4">Status</th>
                  <th appTableHead class="px-4">Last opened</th>
                  <th appTableHead class="px-4 text-right">Views</th>
                  <th appTableHead class="px-4"><span class="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody appTableBody>
                @for (r of rows(); track r.link.id) {
                  <tr appTableRow>
                    <td appTableCell class="max-w-[16rem] px-4 py-3">
                      <p class="truncate font-medium" [title]="r.link.label">{{ r.link.label }}</p>
                    </td>
                    <td appTableCell class="px-4 py-3">{{ r.createdBy }}</td>
                    <td appTableCell class="whitespace-nowrap px-4 py-3">{{ r.created }}</td>
                    <td appTableCell class="whitespace-nowrap px-4 py-3">{{ r.expires }}</td>
                    <td appTableCell class="px-4 py-3">
                      <span
                        appBadge
                        [variant]="r.status.variant"
                        [class]="r.status.class"
                        [attr.title]="r.statusTitle"
                        >{{ r.status.label }}</span
                      >
                    </td>
                    <td appTableCell class="whitespace-nowrap px-4 py-3">{{ r.lastOpened }}</td>
                    <td appTableCell class="px-4 py-3 text-right tabular-nums">{{ r.views }}</td>
                    <td appTableCell class="px-4 py-3 text-right">
                      @if (r.canRevoke) {
                        <button
                          appButton
                          type="button"
                          variant="ghost"
                          size="sm"
                          class="gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
                          [attr.aria-label]="'Revoke ' + r.link.label"
                          (click)="askRevoke(r.link)"
                        >
                          <svg [appIcon]="Ban" class="h-4 w-4"></svg>
                          Revoke
                        </button>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </div>
    </div>

    <app-alert-dialog [(open)]="confirmOpen">
      @if (pending(); as link) {
        <div appAlertDialogHeader>
          <h2 appAlertDialogTitle>Revoke "{{ link.label }}"?</h2>
          <p appAlertDialogDescription>
            Whoever has this link will no longer be able to open the dashboard with it. This cannot
            be undone: to share the dashboard again, create a new link.
          </p>
        </div>
        <div appAlertDialogFooter>
          <button
            appAlertDialogCancel
            type="button"
            [disabled]="revoking()"
            (click)="confirmOpen.set(false)"
          >
            Cancel
          </button>
          <button
            appAlertDialogAction
            type="button"
            [class]="'bg-destructive text-destructive-foreground hover:bg-destructive/90'"
            [disabled]="revoking()"
            (click)="revoke()"
          >
            {{ revoking() ? 'Revoking…' : 'Revoke link' }}
          </button>
        </div>
      }
    </app-alert-dialog>
  `,
})
export class InvestorLinksComponent {
  private readonly investor = inject(InvestorService);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);

  protected readonly Ban = Ban;
  protected readonly Copy = Copy;
  protected readonly Link2 = Link2;
  protected readonly Loader2 = Loader2;
  protected readonly Plus = Plus;
  protected readonly RefreshCw = RefreshCw;
  protected readonly TriangleAlert = TriangleAlert;
  protected readonly X = X;

  protected readonly skeletons = [1, 2, 3];
  protected readonly expiryOptions = EXPIRY_OPTIONS;
  protected readonly labelMax = LABEL_MAX;

  private readonly labelInput = viewChild<ElementRef<HTMLInputElement>>('labelInput');
  private readonly copyButton = viewChild<ElementRef<HTMLButtonElement>>('copyButton');
  private readonly linksHeading = viewChild<ElementRef<HTMLHeadingElement>>('linksHeading');

  /** Null until the first answer. A failed refresh keeps the table that was already there. */
  protected readonly links = signal<InvestorLinkOut[] | null>(null);
  protected readonly loading = signal(true);
  /** Why there is no table at all; a refresh that fails over an existing one only toasts. */
  protected readonly loadError = signal<string | null>(null);
  /** A newer read supersedes the one still in flight, so a slow old answer never lands last. */
  private listRequest: Subscription | null = null;

  protected readonly label = signal('');
  protected readonly days = signal(String(DEFAULT_INVESTOR_LINK_DAYS));
  protected readonly labelError = signal<string | null>(null);
  protected readonly creating = signal(false);
  /** The new link, shown once: set by a create, dropped when the admin closes the box. */
  protected readonly fresh = signal<{ label: string; url: string } | null>(null);

  protected readonly pending = signal<InvestorLinkOut | null>(null);
  protected readonly confirmOpen = signal(false);
  protected readonly revoking = signal(false);

  protected readonly rows = computed<LinkRow[]>(() =>
    (this.links() ?? []).map((link) => ({
      link,
      createdBy: link.created_by_name ?? '—',
      created: formatTashkent(link.created_at),
      expires: formatTashkent(link.expires_at),
      status: STATUS_BADGES[link.status],
      statusTitle: link.revoked_at ? 'Revoked ' + formatTashkent(link.revoked_at) : null,
      lastOpened: link.last_opened_at ? formatTashkent(link.last_opened_at) : 'Never',
      views: link.open_count.toLocaleString('en-US'),
      canRevoke: link.status === 'active',
    })),
  );

  constructor() {
    this.load();
  }

  protected load(): void {
    this.listRequest?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(null);
    this.listRequest = this.investor
      .listLinks()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (links) => {
          this.links.set(links);
          this.loading.set(false);
        },
        error: (err: unknown) => {
          this.loading.set(false);
          const message = apiErrorMessage(err, 'Please try again in a moment.');
          if (this.links() === null) {
            this.loadError.set(message);
            return;
          }
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not refresh the share links',
            description: message,
          });
        },
      });
  }

  protected setLabel(value: string): void {
    this.label.set(value);
    if (this.labelError()) this.labelError.set(null);
  }

  protected setDays(value: string | null): void {
    if (value && EXPIRY_OPTIONS.some((o) => o.value === value)) this.days.set(value);
  }

  protected create(event: Event): void {
    event.preventDefault();
    if (this.creating()) return;
    // `required` stops an empty box before this runs; a box of spaces gets here and is caught.
    const label = this.label().trim();
    if (!label) {
      this.labelError.set('Give the link a label, such as who it is for.');
      return;
    }
    this.creating.set(true);
    this.investor
      .createLink({ label, expires_in_days: Number(this.days()) })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (created) => {
          this.creating.set(false);
          this.fresh.set({ label: created.label, url: created.url });
          this.label.set('');
          this.upsert(listRow(created));
          // The create button was disabled while the request was out, which dropped its focus
          // to the body; the copy button is where the admin's next press belongs.
          afterNextRender(() => this.copyButton()?.nativeElement.focus(), {
            injector: this.injector,
          });
        },
        error: (err: unknown) => {
          this.creating.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not create the link',
            description: apiErrorMessage(err, '') || undefined,
          });
        },
      });
  }

  /** "Link copied" only once the browser has actually taken the text. */
  protected async copy(url: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      this.toast.toast({ title: 'Link copied' });
    } catch {
      this.toast.toast({
        variant: 'destructive',
        title: 'Could not copy',
        description: 'The browser blocked the clipboard. Select the link and copy it by hand.',
      });
    }
  }

  /** The URL goes for good; focus goes back to the form rather than to the body. */
  protected dismiss(): void {
    this.fresh.set(null);
    afterNextRender(() => this.labelInput()?.nativeElement.focus(), { injector: this.injector });
  }

  protected askRevoke(link: InvestorLinkOut): void {
    this.pending.set(link);
    this.confirmOpen.set(true);
  }

  protected revoke(): void {
    const link = this.pending();
    if (!link || this.revoking()) return;
    this.revoking.set(true);
    this.investor
      .revokeLink(link.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (row) => {
          this.revoking.set(false);
          this.confirmOpen.set(false);
          this.upsert(row);
          this.toast.toast({ title: 'Link revoked', description: row.label });
          // The dialog hands focus back to the Revoke button, which a revoked row no longer has,
          // so it would fall to the body; the list's own heading keeps the admin in place.
          afterNextRender(() => this.linksHeading()?.nativeElement.focus(), {
            injector: this.injector,
          });
        },
        error: (err: unknown) => {
          this.revoking.set(false);
          this.confirmOpen.set(false);
          this.toast.toast({
            variant: 'destructive',
            title: 'Could not revoke the link',
            description: apiErrorMessage(err, '') || undefined,
          });
        },
      });
  }

  /**
   * The server's row after a create or a revoke: a new link goes to the top, where the
   * newest-first list would have put it, and an existing one is replaced where it stands. A read
   * still in flight left before this write and would land without it, so it is asked again - as
   * is a list that never loaded, now that the server has just answered.
   */
  private upsert(row: InvestorLinkOut): void {
    const list = this.links();
    if (list) {
      const known = list.some((l) => l.id === row.id);
      this.links.set(known ? list.map((l) => (l.id === row.id ? row : l)) : [row, ...list]);
    }
    if (this.loading() || !list) this.load();
  }
}
