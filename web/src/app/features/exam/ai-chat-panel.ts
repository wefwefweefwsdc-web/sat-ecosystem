import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Send, Sparkles, X } from 'lucide';
import { Icon } from '@ui';
import { AiChatService, type ChatMessage, type QuestionContext } from '@core/ai-chat';
import { cn } from '../../lib/utils';

/**
 * Port of frontend/src/components/features/exam/AiChatPanel.tsx — "Domla", the tutor that
 * only knows the question in front of the student.
 *
 * Deviation: React's TypewriterText is a sibling component here, driven by a chain of
 * setTimeout calls rather than a re-render per word.
 */

/** Reveals an answer word by word, the way the React component did. */
@Component({
  selector: 'app-typewriter-text',
  template: `
    <span class="whitespace-pre-wrap">
      {{ shownText() }}
      @if (!finished()) {
        <span class="ml-0.5 inline-block h-3.5 w-0.5 animate-pulse bg-gray-400 align-middle"></span>
      }
    </span>
  `,
  host: { class: 'contents' },
})
export class TypewriterText {
  readonly text = input.required<string>();
  readonly done = output<void>();

  private readonly shown = signal(0);
  private readonly words = computed(() => this.text().split(' '));

  protected readonly shownText = computed(() => this.words().slice(0, this.shown()).join(' '));
  protected readonly finished = computed(() => this.shown() >= this.words().length);

  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    const destroyRef = inject(DestroyRef);
    effect(() => {
      // A new answer starts over from the first word. The chain below is untracked: it
      // reads `shown`, which it also writes, and an effect that did both would loop.
      this.text();
      untracked(() => {
        this.shown.set(0);
        this.tick();
      });
    });
    destroyRef.onDestroy(() => this.clear());
  }

  private tick(): void {
    this.clear();
    if (untracked(this.finished)) {
      this.done.emit();
      return;
    }
    const delay = untracked(this.shown) === 0 ? 0 : 18 + Math.random() * 14;
    this.timer = setTimeout(() => {
      this.shown.update((s) => s + 1);
      this.tick();
    }, delay);
  }

  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

interface Bubble {
  role: 'user' | 'assistant';
  content: string;
  /** Only the newest answer is typed out; the rest are already on screen. */
  typing: boolean;
  classes: string;
  rowClasses: string;
}

@Component({
  selector: 'app-ai-chat-panel',
  imports: [Icon, TypewriterText],
  template: `
    <div [class]="classes()">
      <!-- Header -->
      <div
        class="flex shrink-0 items-center gap-2.5 border-b border-gray-100 px-4 py-3 dark:border-gray-800"
      >
        <div class="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-800">
          <svg [appIcon]="Sparkles" class="h-3.5 w-3.5 text-white"></svg>
        </div>
        <div class="min-w-0 flex-1">
          <p class="text-sm font-semibold leading-none">Domla</p>
          <p class="mt-0.5 text-[11px] text-muted-foreground">
            AI Assistant — scoped to this question
          </p>
        </div>
        <button
          type="button"
          class="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-gray-100 hover:text-foreground dark:hover:bg-gray-800"
          (click)="close.emit()"
        >
          <svg [appIcon]="X" class="h-3.5 w-3.5"></svg>
        </button>
      </div>

      <!-- Messages -->
      <div class="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
        @if (empty()) {
          <div class="space-y-2 px-2 py-6 text-center">
            <div
              class="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl bg-brand-100/40 dark:bg-brand-900/20"
            >
              <svg [appIcon]="Sparkles" class="h-5 w-5 text-brand-600"></svg>
            </div>
            <p class="text-sm font-medium">Ask Domla about this question</p>
            <p class="text-xs leading-relaxed text-muted-foreground">
              Domla can explain options, walk through the reasoning, or clarify any concept.
            </p>
          </div>
        }

        @for (msg of bubbles(); track $index) {
          <div [class]="msg.rowClasses">
            @if (msg.role === 'assistant') {
              <div
                class="mb-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-600"
              >
                <svg [appIcon]="Sparkles" class="h-3 w-3 text-white"></svg>
              </div>
            }
            <div [class]="msg.classes">
              @if (msg.typing) {
                <app-typewriter-text [text]="msg.content" (done)="scrollToBottom()" />
              } @else {
                <span class="whitespace-pre-wrap">{{ msg.content }}</span>
              }
            </div>
          </div>
        }

        @if (loading()) {
          <div class="flex items-end gap-2">
            <div
              class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-600"
            >
              <svg [appIcon]="Sparkles" class="h-3 w-3 text-white"></svg>
            </div>
            <div
              class="flex items-center gap-1 rounded-2xl rounded-bl-none bg-gray-100 px-3 py-2 dark:bg-gray-800"
            >
              @for (dot of dots; track dot) {
                <span
                  class="h-1.5 w-1.5 animate-bounce rounded-full bg-gray-400"
                  [style.animationDelay]="dot * 0.15 + 's'"
                ></span>
              }
            </div>
          </div>
        }
        <div #bottom></div>
      </div>

      <!-- Quick prompts — only on empty state -->
      @if (empty()) {
        <div class="flex shrink-0 flex-wrap gap-1.5 px-3 pb-2">
          @for (prompt of quickPrompts(); track prompt) {
            <button
              type="button"
              class="rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-700 transition-colors hover:bg-gray-200 disabled:opacity-40 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700"
              [disabled]="loading()"
              (click)="send(prompt)"
            >
              {{ prompt }}
            </button>
          }
        </div>
      }

      <!-- Input -->
      <div class="shrink-0 border-t border-gray-100 px-3 pb-3 pt-1 dark:border-gray-800">
        <div
          class="flex items-end gap-2 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 transition-colors focus-within:border-brand-400 dark:border-gray-700 dark:bg-gray-800 dark:focus-within:border-brand-600"
        >
          <textarea
            #field
            rows="1"
            placeholder="Ask anything…"
            class="max-h-24 flex-1 resize-none bg-transparent text-sm leading-relaxed outline-none placeholder:text-gray-400 disabled:opacity-50"
            [value]="draft()"
            [disabled]="loading()"
            (input)="onInput($event)"
            (keydown.enter)="onEnter($event)"
          ></textarea>
          <button
            type="button"
            class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-800 text-white transition-colors hover:bg-brand-900 disabled:opacity-30"
            [disabled]="!draft().trim() || loading()"
            (click)="send(draft())"
          >
            <svg [appIcon]="Send" class="h-3.5 w-3.5"></svg>
          </button>
        </div>
        <p class="mt-1 text-center text-[10px] text-muted-foreground">
          Enter to send · Shift+Enter for newline
        </p>
      </div>
    </div>
  `,
  host: { class: 'contents' },
})
export class AiChatPanel {
  readonly context = input.required<QuestionContext>();
  readonly userClass = input<string>('', { alias: 'class' });
  readonly close = output<void>();

  private readonly ai = inject(AiChatService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly Sparkles = Sparkles;
  protected readonly Send = Send;
  protected readonly X = X;
  protected readonly dots = [0, 1, 2];

  private readonly bottom = viewChild.required<ElementRef<HTMLElement>>('bottom');
  private readonly field = viewChild.required<ElementRef<HTMLTextAreaElement>>('field');

  protected readonly messages = signal<ChatMessage[]>([]);
  protected readonly draft = signal('');
  protected readonly loading = signal(false);

  protected readonly classes = computed(() =>
    cn(
      'flex flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-lg dark:border-gray-700 dark:bg-gray-900',
      this.userClass(),
    ),
  );

  protected readonly empty = computed(() => this.messages().length === 0 && !this.loading());

  protected readonly bubbles = computed<Bubble[]>(() => {
    const messages = this.messages();
    return messages.map((msg, i) => ({
      role: msg.role,
      content: msg.content,
      typing: msg.role === 'assistant' && i === messages.length - 1,
      rowClasses: cn('flex items-end gap-2', msg.role === 'user' && 'flex-row-reverse'),
      classes: cn(
        'max-w-[85%] rounded-2xl px-3 py-2 text-sm leading-relaxed',
        msg.role === 'assistant'
          ? 'rounded-bl-none bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-100'
          : 'whitespace-pre-wrap rounded-br-none bg-brand-800 text-white',
      ),
    }));
  });

  protected readonly quickPrompts = computed(() => {
    const context = this.context();
    const prompts = ['Explain the correct answer'];
    if (context.is_correct === false) prompts.push('Why is my answer wrong?');
    for (const option of context.options?.slice(0, 4) ?? []) {
      prompts.push(`Explain option ${option.id}`);
    }
    return prompts.slice(0, 5);
  });

  constructor() {
    // A different question is a different conversation.
    effect(() => {
      this.context().question_text;
      this.messages.set([]);
      this.draft.set('');
    });
    // Follow the newest message down.
    effect((onCleanup) => {
      this.messages();
      this.loading();
      // A timeout, not a microtask: the bubble has to be in the DOM to be scrolled to.
      const scroll = setTimeout(() => this.scrollToBottom());
      onCleanup(() => clearTimeout(scroll));
    });
    const focus = setTimeout(() => this.field().nativeElement.focus(), 150);
    this.destroyRef.onDestroy(() => clearTimeout(focus));
  }

  protected scrollToBottom(): void {
    this.bottom().nativeElement.scrollIntoView({ behavior: 'smooth' });
  }

  /** The textarea grows with what is typed into it, up to the CSS max-height. */
  protected onInput(event: Event): void {
    const field = event.target as HTMLTextAreaElement;
    this.draft.set(field.value);
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  }

  protected onEnter(event: Event): void {
    const key = event as KeyboardEvent;
    if (key.shiftKey) return;
    key.preventDefault();
    this.send(this.draft());
  }

  protected send(text: string): void {
    const trimmed = text.trim();
    if (!trimmed || this.loading()) return;
    const history = this.messages();
    this.messages.set([...history, { role: 'user', content: trimmed }]);
    this.draft.set('');
    this.resetFieldHeight();
    this.loading.set(true);
    // The history sent is what was on screen *before* this message, as in React — its last ten
    // messages: the API takes 24 at most, and a long chat used to fail every message after that.
    this.ai
      .sendChatMessage(trimmed, history.slice(-10), this.context())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (reply) => {
          this.loading.set(false);
          this.messages.update((msgs) => [...msgs, { role: 'assistant', content: reply }]);
        },
        error: (err: { status?: number }) => {
          this.loading.set(false);
          const content =
            err?.status === 503
              ? 'AI Companion is not available right now. Please try again later.'
              : 'Something went wrong. Please try again.';
          this.messages.update((msgs) => [...msgs, { role: 'assistant', content }]);
        },
      });
  }

  private resetFieldHeight(): void {
    this.field().nativeElement.style.height = 'auto';
  }
}
