import { Component, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { create as createQr } from 'qrcode';
import { Check, Copy, ExternalLink, Pencil, Plus, QrCode, Trash2 } from 'lucide';
import { Button, Icon, Input, ToastService } from '@ui';
import { ApiClient } from '@core/api/api-client';

/**
 * Port of frontend/src/pages/admin/QRCodesPage.tsx — `/admin/qr-codes`.
 *
 * React's three sub-components (CopyButton, QRModal, EditRow) fold into this one: each held
 * a couple of `useState`s that become a signal here, and the preview "modal" was always a
 * hand-rolled overlay rather than the dialog primitive, so it stays hand-rolled.
 *
 * `react-qr-code` is replaced by the `qrcode` package's encoder plus the same SVG shape the
 * React component emitted: a background rect path and one foreground path of 1×1 runs, drawn
 * with `shape-rendering="crispEdges"` on a viewBox of one unit per module.
 */

interface QRCodeItem {
  id: number;
  slug: string;
  title: string;
  destination_url: string;
  scan_count: number;
}

@Component({
  selector: 'app-admin-qr-codes-page',
  imports: [Button, Icon, Input],
  host: { class: 'block' },
  template: `
    <div class="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 class="text-2xl font-bold">QR Codes</h1>
        <p class="mt-1 text-sm text-muted-foreground">
          Permanent QR codes — update the destination URL anytime without reprinting.
        </p>
      </div>

      <!-- Create form -->
      <div class="space-y-3 rounded-xl border bg-card p-4">
        <h2 class="text-sm font-semibold">Create New QR Code</h2>
        <div class="flex gap-2">
          <input
            appInput
            class="w-48"
            placeholder="Title (e.g. Book 1 Chapter 3)"
            [value]="newTitle()"
            (input)="newTitle.set($any($event.target).value)"
          />
          <input
            appInput
            class="flex-1"
            placeholder="Destination URL (https://...)"
            [value]="newUrl()"
            (input)="newUrl.set($any($event.target).value)"
            (keydown.enter)="create()"
          />
          <button
            appButton
            (click)="create()"
            [disabled]="creating() || !newTitle().trim() || !newUrl().trim()"
          >
            <svg [appIcon]="Plus" class="mr-1 h-4 w-4"></svg>
            Create
          </button>
        </div>
      </div>

      <!-- Table -->
      <div class="overflow-hidden rounded-xl border">
        @if (loading()) {
          <div class="p-8 text-center text-muted-foreground">Loading...</div>
        } @else if (qrCodes().length === 0) {
          <div class="p-8 text-center text-muted-foreground">No QR codes yet.</div>
        } @else {
          <table class="w-full text-sm">
            <thead class="border-b bg-muted/40">
              <tr>
                <th class="px-4 py-3 text-left font-medium">Title</th>
                <th class="px-4 py-3 text-left font-medium">Redirect URL</th>
                <th class="px-4 py-3 text-left font-medium">Destination</th>
                <th class="px-4 py-3 text-right font-medium">Scans</th>
                <th class="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody class="divide-y">
              @for (qr of qrCodes(); track qr.id) {
                <tr class="hover:bg-muted/20">
                  <td class="px-4 py-3 font-medium">{{ qr.title }}</td>
                  <td class="px-4 py-3">
                    @if (editId() === qr.id) {
                      <div class="flex items-center gap-2">
                        <input
                          appInput
                          class="w-32"
                          placeholder="Title"
                          [value]="editTitle()"
                          (input)="editTitle.set($any($event.target).value)"
                        />
                        <input
                          appInput
                          class="flex-1"
                          placeholder="https://..."
                          [value]="editUrl()"
                          (input)="editUrl.set($any($event.target).value)"
                        />
                        <button appButton size="sm" (click)="saveEdit(qr)" [disabled]="saving()">
                          Save
                        </button>
                        <button appButton size="sm" variant="outline" (click)="editId.set(null)">
                          Cancel
                        </button>
                      </div>
                    } @else {
                      <div class="flex items-center gap-2">
                        <code class="rounded bg-muted px-1.5 py-0.5 text-xs">/r/{{ qr.slug }}</code>
                        <button
                          type="button"
                          class="text-muted-foreground transition-colors hover:text-foreground"
                          title="Copy URL"
                          (click)="copy(qr)"
                        >
                          @if (copiedId() === qr.id) {
                            <svg [appIcon]="Check" class="h-4 w-4 text-green-500"></svg>
                          } @else {
                            <svg [appIcon]="Copy" class="h-4 w-4"></svg>
                          }
                        </button>
                      </div>
                    }
                  </td>
                  @if (editId() !== qr.id) {
                    <td class="max-w-[200px] px-4 py-3">
                      <div class="flex min-w-0 items-center gap-1">
                        <span class="truncate text-xs text-muted-foreground">
                          {{ qr.destination_url }}
                        </span>
                        <a
                          [href]="qr.destination_url"
                          target="_blank"
                          rel="noopener noreferrer"
                          class="shrink-0 text-muted-foreground hover:text-foreground"
                        >
                          <svg [appIcon]="ExternalLink" class="h-3 w-3"></svg>
                        </a>
                      </div>
                    </td>
                    <td class="px-4 py-3 text-right tabular-nums">{{ qr.scan_count }}</td>
                    <td class="px-4 py-3">
                      <div class="flex items-center justify-end gap-1">
                        <button
                          appButton
                          variant="ghost"
                          size="icon"
                          class="h-7 w-7"
                          title="Show QR"
                          (click)="preview(qr)"
                        >
                          <svg [appIcon]="QrCode" class="h-4 w-4"></svg>
                        </button>
                        <button
                          appButton
                          variant="ghost"
                          size="icon"
                          class="h-7 w-7"
                          title="Edit"
                          (click)="startEdit(qr)"
                        >
                          <svg [appIcon]="Pencil" class="h-4 w-4"></svg>
                        </button>
                        <button
                          appButton
                          variant="ghost"
                          size="icon"
                          class="h-7 w-7 text-destructive hover:text-destructive"
                          title="Delete"
                          (click)="remove(qr.id)"
                        >
                          <svg [appIcon]="Trash2" class="h-4 w-4"></svg>
                        </button>
                      </div>
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        }
      </div>
    </div>

    @if (previewQr(); as qr) {
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
        (click)="previewQr.set(null)"
      >
        <div
          class="w-full max-w-xs rounded-xl bg-background p-6 shadow-xl"
          (click)="$event.stopPropagation()"
        >
          <h2 class="mb-1 text-lg font-semibold">{{ qr.title }}</h2>
          <p class="mb-4 break-all text-xs text-muted-foreground">{{ redirectUrl(qr.slug) }}</p>
          <div class="mb-4 flex justify-center rounded-lg bg-white p-4">
            <svg
              #qrSvg
              [attr.width]="180"
              [attr.height]="180"
              [attr.viewBox]="'0 0 ' + qrCells() + ' ' + qrCells()"
              xmlns="http://www.w3.org/2000/svg"
              shape-rendering="crispEdges"
            >
              <path fill="#FFFFFF" [attr.d]="qrBackground()"></path>
              <path fill="#000000" [attr.d]="qrPath()"></path>
            </svg>
          </div>
          <p class="mb-4 text-center text-xs text-muted-foreground">
            Scans: <strong>{{ qr.scan_count }}</strong>
          </p>
          <div class="flex gap-2">
            <button appButton variant="outline" class="flex-1" (click)="download(qr)">
              Download SVG
            </button>
            <button appButton variant="outline" class="flex-1" (click)="previewQr.set(null)">
              Close
            </button>
          </div>
        </div>
      </div>
    }
  `,
})
export class AdminQrCodesPage {
  private readonly api = inject(ApiClient);
  private readonly toast = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Check = Check;
  protected readonly Copy = Copy;
  protected readonly ExternalLink = ExternalLink;
  protected readonly Pencil = Pencil;
  protected readonly Plus = Plus;
  protected readonly QrCode = QrCode;
  protected readonly Trash2 = Trash2;

  protected readonly qrCodes = signal<QRCodeItem[]>([]);
  protected readonly loading = signal(true);
  protected readonly creating = signal(false);
  protected readonly saving = signal(false);

  protected readonly newTitle = signal('');
  protected readonly newUrl = signal('');

  protected readonly editId = signal<number | null>(null);
  protected readonly editTitle = signal('');
  protected readonly editUrl = signal('');

  protected readonly copiedId = signal<number | null>(null);
  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly qrSvg = viewChild<ElementRef<SVGSVGElement>>('qrSvg');
  protected readonly previewQr = signal<QRCodeItem | null>(null);
  protected readonly qrCells = signal(21);
  protected readonly qrPath = signal('');
  protected readonly qrBackground = signal('M0,0 h21v21H0z');

  constructor() {
    this.load();
    this.destroyRef.onDestroy(() => clearTimeout(this.copiedTimer));
  }

  private load(): void {
    this.api
      .get<QRCodeItem[]>('/qr-codes')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (items) => {
          this.qrCodes.set(items);
          this.loading.set(false);
        },
        error: () => this.loading.set(false),
      });
  }

  protected redirectUrl(slug: string): string {
    return `${window.location.origin}/r/${slug}`;
  }

  protected create(): void {
    if (this.creating() || !this.newTitle().trim() || !this.newUrl().trim()) return;
    this.creating.set(true);
    this.api
      .post<QRCodeItem>('/qr-codes', { title: this.newTitle(), destination_url: this.newUrl() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.creating.set(false);
          this.newTitle.set('');
          this.newUrl.set('');
          this.toast.toast({ title: 'QR code created' });
          this.load();
        },
        error: () => {
          this.creating.set(false);
          this.toast.toast({ title: 'Failed to create', variant: 'destructive' });
        },
      });
  }

  protected startEdit(qr: QRCodeItem): void {
    this.editId.set(qr.id);
    this.editTitle.set(qr.title);
    this.editUrl.set(qr.destination_url);
  }

  protected saveEdit(qr: QRCodeItem): void {
    if (this.saving()) return;
    this.saving.set(true);
    this.api
      .patch<QRCodeItem>(`/qr-codes/${qr.id}`, {
        title: this.editTitle(),
        destination_url: this.editUrl(),
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.toast.toast({ title: 'Updated' });
          this.editId.set(null);
          this.load();
        },
        error: () => {
          this.saving.set(false);
          this.toast.toast({ title: 'Failed to update', variant: 'destructive' });
        },
      });
  }

  protected remove(id: number): void {
    if (!confirm('Delete this QR code?')) return;
    this.api
      .delete(`/qr-codes/${id}`)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.toast.toast({ title: 'Deleted' });
          this.load();
        },
        error: () => this.toast.toast({ title: 'Failed to delete', variant: 'destructive' }),
      });
  }

  protected copy(qr: QRCodeItem): void {
    void navigator.clipboard.writeText(this.redirectUrl(qr.slug));
    this.copiedId.set(qr.id);
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copiedId.set(null), 1500);
  }

  protected preview(qr: QRCodeItem): void {
    const { cells, path } = encodeQr(this.redirectUrl(qr.slug));
    this.qrCells.set(cells);
    this.qrPath.set(path);
    this.qrBackground.set(`M0,0 h${cells}v${cells}H0z`);
    this.previewQr.set(qr);
  }

  /**
   * React serialized the live <svg> node and saved it as a blob. Same here — a view child
   * instead of a per-row DOM id, since only the open preview's svg is ever mounted.
   */
  protected download(qr: QRCodeItem): void {
    const svg = this.qrSvg()?.nativeElement;
    if (!svg) return;
    const svgData = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([svgData], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `qr-${qr.slug}.svg`;
    a.click();
  }
}

/**
 * One horizontal run of dark modules per `M…h…v1H…z` segment — the shape `react-qr-code`
 * produced, so the printed codes are byte-comparable at the pixel level.
 */
function encodeQr(value: string): { cells: number; path: string } {
  const qr = createQr(value, { errorCorrectionLevel: 'L' });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const ops: string[] = [];
  for (let y = 0; y < size; y++) {
    let run = 0;
    for (let x = 0; x < size; x++) {
      const dark = data[y * size + x] === 1;
      if (dark) {
        run++;
        continue;
      }
      if (run) {
        ops.push(`M${x - run},${y}h${run}v1H${x - run}z`);
        run = 0;
      }
    }
    if (run) ops.push(`M${size - run},${y}h${run}v1H${size - run}z`);
  }
  return { cells: size, path: ops.join('') };
}
