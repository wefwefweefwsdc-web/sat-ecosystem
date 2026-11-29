import { Component, computed, input } from '@angular/core';
import type { QuestionOption } from '@core/exam/exam.types';
import { Input, Label, RichContent, SafeImage, ScrollArea } from '@ui';
import { cn, getFullImageUrl } from '@lib/utils';
import { optionImageStyle } from '@lib/option-image';

/**
 * Port of frontend/src/components/features/admin/TestBuilder/QuestionEditor/LivePreview.tsx.
 *
 * A static mock of the Bluebook exam chrome so an author can see the question the way a
 * student will. Nothing here is interactive — the clock, the Hide, Highlights & Notes and More buttons and
 * the Next button are decoration, exactly as in React.
 */

/** The editor's in-progress question shape, looser than the saved `Question`. */
export interface LivePreviewQuestion {
  question_text?: string;
  question_type?: string;
  options?: QuestionOption[];
  correct_answer?: string[];
  passage?: {
    title?: string;
    content?: string;
    source?: string;
  };
}

@Component({
  selector: 'app-live-preview',
  imports: [Input, Label, RichContent, SafeImage, ScrollArea],
  host: { class: 'block' },
  template: `
    <div class="flex flex-col h-[600px] border rounded-lg overflow-hidden bg-white shadow-sm">
      <!-- Bluebook Header Mock -->
      <div class="h-12 bg-white border-b flex items-center justify-between px-4 text-sm font-medium">
        <span>Section 1: Reading and Writing</span>
        <div class="flex items-center gap-2">
          <span class="font-mono">12:45</span>
          <button type="button" class="px-3 py-1 border rounded-full text-xs hover:bg-gray-50">
            Hide
          </button>
        </div>
        <div class="flex gap-2">
          <button type="button" class="px-2 py-1 hover:bg-gray-50 rounded">Highlights &amp; Notes</button>
          <button type="button" class="px-2 py-1 hover:bg-gray-50 rounded">More</button>
        </div>
      </div>

      <div class="flex-1 flex overflow-hidden">
        <!-- Left Pane (Passage/Stimulus) -->
        @if (hasPassage()) {
          <div class="flex-1 p-8 overflow-y-auto border-r">
            @if (question().passage?.title) {
              <p class="font-semibold mb-2">{{ question().passage?.title }}</p>
            }
            @if (question().passage?.source) {
              <p class="text-sm text-muted-foreground italic mb-4">{{ question().passage?.source }}</p>
            }
            <app-rich-content [content]="passageContent() || ''" class="prose prose-sm max-w-none" />
          </div>
        }

        <!-- Right Pane (Question) -->
        <div [class]="rightPaneClass()">
          <div appScrollArea class="flex-1 p-8">
            <div class="flex gap-4 mb-6">
              <div
                class="bg-black text-white w-6 h-6 flex items-center justify-center text-xs font-bold rounded-sm shrink-0 mt-1"
              >
                1
              </div>
              <app-rich-content
                [content]="questionText()"
                class="prose prose-sm max-w-none flex-1"
              />
            </div>

            <div class="pl-10">
              @if (isChoice()) {
                <div class="space-y-3">
                  @for (option of options(); track $index) {
                    <div
                      class="flex items-start gap-3 p-3 border rounded-lg hover:bg-gray-50 cursor-pointer group"
                    >
                      <div
                        class="w-6 h-6 rounded-full border flex items-center justify-center text-sm font-medium group-hover:border-black flex-shrink-0"
                      >
                        {{ option.id }}
                      </div>
                      <div class="flex-1">
                        @if (option.image_url) {
                          <app-safe-image
                            [src]="fullUrl(option.image_url)"
                            [alt]="option.image_alt || 'Option ' + option.id"
                            class="rounded-lg border mb-2"
                            [style]="optionImageStyle(option.image_width)"
                            fallbackClass="w-40 h-24 mb-2"
                          />
                        }
                        <app-rich-content [content]="option.text" class="text-sm pt-0.5" />
                      </div>
                    </div>
                  }
                  @if (options().length === 0) {
                    <div class="text-muted-foreground text-sm italic">Add options to see preview</div>
                  }
                </div>
              } @else {
                <div class="space-y-2">
                  <label appLabel>Answer</label>
                  <input appInput placeholder="Enter your answer" class="max-w-[200px]" />
                </div>
              }
            </div>
          </div>

          <!-- Bluebook Footer Mock -->
          <div class="h-16 border-t flex items-center justify-between px-6 bg-white">
            <span class="font-bold text-sm">Student Name</span>
            <div class="flex gap-2">
              <button
                type="button"
                class="px-6 py-2 bg-[#0077c8] text-white rounded-full text-sm font-medium hover:bg-[#0062a3]"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `,
})
export class LivePreview {
  protected readonly optionImageStyle = optionImageStyle;
  readonly question = input.required<LivePreviewQuestion>();
  /** Kept for the same backward compatibility the React component had. */
  readonly passage = input<string | undefined>(undefined);

  protected readonly passageContent = computed(
    () => this.question().passage?.content || this.passage(),
  );
  protected readonly hasPassage = computed(() => !!this.passageContent());
  protected readonly rightPaneClass = computed(() =>
    cn('flex-1 flex flex-col', !this.hasPassage() && 'max-w-3xl mx-auto'),
  );
  protected readonly questionText = computed(
    () => this.question().question_text || 'Question text will appear here...',
  );
  protected readonly options = computed(() => this.question().options ?? []);
  protected readonly isChoice = computed(() => {
    const type = this.question().question_type;
    return type === 'multiple_choice' || type === 'multiple_choice_math';
  });

  protected fullUrl(url: string | null | undefined): string {
    return getFullImageUrl(url) || '';
  }
}
