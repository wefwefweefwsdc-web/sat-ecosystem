import { Component, model } from '@angular/core';
import { Bookmark, Clock, HelpCircle, Keyboard, Lightbulb, MessageSquare } from 'lucide';
import { DIALOG, Icon } from '@ui';

/**
 * Port of frontend/src/components/features/exam/HelpModal.tsx — the static "Exam Help" sheet
 * behind the header's More ▸ Help item. Pure content; the only state is whether it is open.
 */
@Component({
  selector: 'app-help-modal',
  imports: [Icon, ...DIALOG],
  template: `
    <app-dialog [(open)]="open" class="max-w-2xl max-h-[85vh] overflow-y-auto">
      <div appDialogHeader>
        <h2 appDialogTitle class="flex items-center gap-2">
          <svg [appIcon]="HelpCircle" class="w-5 h-5 text-primary"></svg>
          Exam Help
        </h2>
      </div>

      <div class="space-y-6 py-4">
        <!-- Keyboard Shortcuts -->
        <section class="space-y-3">
          <h3 class="font-semibold flex items-center gap-2">
            <svg [appIcon]="Keyboard" class="w-4 h-4"></svg>
            Keyboard Shortcuts
          </h3>
          <div class="grid grid-cols-2 gap-3 text-sm">
            @for (shortcut of SHORTCUTS; track shortcut.key) {
              <div class="flex justify-between items-center p-2 bg-muted/50 rounded">
                <span>{{ shortcut.label }}</span>
                <kbd class="px-2 py-1 bg-background border rounded text-xs font-mono">{{ shortcut.key }}</kbd>
              </div>
            }
          </div>
        </section>

        <!-- Timer -->
        <section class="space-y-3">
          <h3 class="font-semibold flex items-center gap-2">
            <svg [appIcon]="Clock" class="w-4 h-4"></svg>
            Timer
          </h3>
          <div class="text-sm text-muted-foreground space-y-2">
            <p>The timer at the top shows your remaining time for the current module.</p>
            <ul class="list-disc list-inside space-y-1 ml-2">
              <li>Use the Hide/Show button under the timer to hide or show it</li>
              <li>Warning appears at 5 minutes remaining</li>
              <li>Module auto-submits when time expires</li>
              <li>Extended time users see adjusted times</li>
            </ul>
          </div>
        </section>

        <!-- Marking Questions -->
        <section class="space-y-3">
          <h3 class="font-semibold flex items-center gap-2">
            <svg [appIcon]="Bookmark" class="w-4 h-4"></svg>
            Mark for Review
          </h3>
          <div class="text-sm text-muted-foreground space-y-2">
            <p>Use the Mark for Review button above each question to bookmark it before you submit.</p>
            <ul class="list-disc list-inside space-y-1 ml-2">
              <li>Marked questions show a bookmark in the question navigator (open it from the "Question N of M" button)</li>
              <li>Marking does not affect your score</li>
            </ul>
          </div>
        </section>

        <!-- Exam Tools -->
        <section class="space-y-3">
          <h3 class="font-semibold flex items-center gap-2">
            <svg [appIcon]="Lightbulb" class="w-4 h-4"></svg>
            Exam Tools
          </h3>
          <div class="text-sm text-muted-foreground space-y-2">
            <ul class="list-disc list-inside space-y-1 ml-2">
              <li><strong>Calculator</strong>: Available during Math section. Opens the Desmos graphing calculator.</li>
              <li><strong>Reference Sheet</strong>: Math formulas reference (Math section only)</li>
              <li><strong>Zoom In/Out</strong>: Adjust text size for better readability</li>
              <li><strong>Highlights &amp; Notes</strong>: Select text in a passage or question, then pick a highlight color, underline it or add a note. Click a highlight to change its color, edit its note or delete it.</li>
            </ul>
          </div>
        </section>

        <!-- Getting Help -->
        <section class="space-y-3">
          <h3 class="font-semibold flex items-center gap-2">
            <svg [appIcon]="MessageSquare" class="w-4 h-4"></svg>
            Need More Help?
          </h3>
          <div class="text-sm text-muted-foreground space-y-2">
            <p>For technical issues during your exam:</p>
            <ul class="list-disc list-inside space-y-1 ml-2">
              <li>Do NOT close this window during an exam</li>
              <li>Your answers are saved automatically</li>
              <li>If you experience issues, take a screenshot</li>
              <li>Contact support after completing your module</li>
            </ul>
          </div>
        </section>
      </div>
    </app-dialog>
  `,
})
export class HelpModal {
  readonly open = model(false);

  protected readonly HelpCircle = HelpCircle;
  protected readonly Keyboard = Keyboard;
  protected readonly Clock = Clock;
  protected readonly Bookmark = Bookmark;
  protected readonly Lightbulb = Lightbulb;
  protected readonly MessageSquare = MessageSquare;

  /** The six rows React spelled out one by one. */
  protected readonly SHORTCUTS = [
    { label: 'Next Question', key: '→' },
    { label: 'Previous Question', key: '←' },
    { label: 'Select Option A', key: 'A' },
    { label: 'Select Option B', key: 'B' },
    { label: 'Select Option C', key: 'C' },
    { label: 'Select Option D', key: 'D' },
  ];
}
