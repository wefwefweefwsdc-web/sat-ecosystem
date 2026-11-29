import { Component, DestroyRef, inject, input, linkedSignal, model, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Trash2 } from 'lucide';
import { Button, DIALOG, Icon, Input, Label, ToastService } from '@ui';
import { CounselorService, type CounselorClass } from '@core/counselor';
import { apiErrorMessage } from '@core/api/api-error';

/**
 * Rename a class, retitle it, or retire it — the counterpart of the create dialog on the
 * dashboard, and deliberately the same shape so the two read as one control.
 *
 * Deleting is what the API calls a soft delete: the class drops out of the list, but its join
 * code and its members survive, so the copy says "arxivlash" rather than promising erasure.
 * The confirmation is a second state of this same dialog rather than a second dialog, because
 * a dialog opened over a dialog traps focus in the wrong one.
 */
@Component({
  selector: 'app-class-edit-dialog',
  imports: [Button, Icon, Input, Label, ...DIALOG],
  template: `
    <app-dialog [(open)]="open" class="sm:max-w-sm">
      <div appDialogHeader>
        <h2 appDialogTitle>{{ confirming() ? 'Sinfni arxivlash' : 'Sinfni tahrirlash' }}</h2>
      </div>

      @if (confirming()) {
        <div class="space-y-4 pt-2">
          <p class="text-sm text-muted-foreground">
            <span class="font-semibold text-foreground">{{ cls()?.name }}</span>
            ro'yxatingizdan olib tashlanadi. Talabalar va qo'shilish kodi saqlanib qoladi.
          </p>
          <div class="flex gap-2">
            <button appButton variant="outline" class="flex-1" (click)="confirming.set(false)">
              Bekor qilish
            </button>
            <button
              appButton
              variant="destructive"
              class="flex-1"
              [disabled]="isBusy()"
              (click)="remove()"
            >
              {{ isBusy() ? 'Arxivlanmoqda…' : 'Arxivlash' }}
            </button>
          </div>
        </div>
      } @else {
        <div class="space-y-4 pt-2">
          <div class="space-y-1.5">
            <label appLabel>Sinf nomi *</label>
            <input
              appInput
              placeholder="masalan: 11-A SAT guruh"
              [value]="name()"
              (input)="name.set($any($event.target).value)"
            />
          </div>
          <div class="space-y-1.5">
            <label appLabel>Tavsif (ixtiyoriy)</label>
            <input
              appInput
              placeholder="masalan: Toshkent shahri, 2026 September"
              [value]="description()"
              (input)="description.set($any($event.target).value)"
            />
          </div>
          <div class="flex items-center gap-2">
            <button
              appButton
              variant="ghost"
              class="gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
              (click)="confirming.set(true)"
            >
              <svg [appIcon]="Trash2" class="h-4 w-4"></svg>
              Arxivlash
            </button>
            <button
              appButton
              class="ml-auto bg-brand-800 text-white hover:bg-brand-700"
              [disabled]="isBusy() || !name().trim()"
              (click)="save()"
            >
              {{ isBusy() ? 'Saqlanmoqda…' : 'Saqlash' }}
            </button>
          </div>
        </div>
      }
    </app-dialog>
  `,
})
export class ClassEditDialog {
  private readonly counselor = inject(CounselorService);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  readonly cls = input<CounselorClass | null>(null);
  readonly open = model(false);
  /** The updated class, straight from the PATCH response — the caller patches its own copy. */
  readonly saved = output<CounselorClass>();
  /** The archived class's id. The row is gone from the list; the page decides where to go. */
  readonly deleted = output<number>();

  protected readonly Trash2 = Trash2;
  protected readonly isBusy = signal(false);
  protected readonly confirming = signal(false);

  /**
   * Seeded from the class and re-seeded when a different class is opened — keyed on the id, so
   * a refetch that hands back the same class does not wipe what is being typed.
   */
  protected readonly name = linkedSignal<number | undefined, string>({
    source: () => this.cls()?.id,
    computation: () => this.cls()?.name ?? '',
  });
  protected readonly description = linkedSignal<number | undefined, string>({
    source: () => this.cls()?.id,
    computation: () => this.cls()?.description ?? '',
  });

  protected save(): void {
    const cls = this.cls();
    if (!cls) return;
    this.isBusy.set(true);
    this.counselor
      .updateClass(cls.id, { name: this.name().trim(), description: this.description() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.isBusy.set(false);
          this.open.set(false);
          this.saved.emit(updated);
          this.toasts.toast({ title: 'Saqlandi', description: updated.name });
        },
        error: (err: unknown) => this.fail(err),
      });
  }

  protected remove(): void {
    const cls = this.cls();
    if (!cls) return;
    this.isBusy.set(true);
    this.counselor
      .deleteClass(cls.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.isBusy.set(false);
          this.confirming.set(false);
          this.open.set(false);
          this.deleted.emit(cls.id);
          this.toasts.toast({ title: 'Sinf arxivlandi', description: cls.name });
        },
        error: (err: unknown) => this.fail(err),
      });
  }

  private fail(err: unknown): void {
    this.isBusy.set(false);
    this.toasts.toast({
      variant: 'destructive',
      title: 'Xatolik',
      description: apiErrorMessage(err, ''),
    });
  }
}
