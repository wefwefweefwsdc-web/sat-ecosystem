import { Component } from '@angular/core';

/**
 * Three rows of an answer sheet, one bubble per row pencilled in after another. The same
 * picture as the boot splash in index.html, for the waits that happen after boot.
 */
@Component({
  selector: 'app-bubble-loader',
  template: `
    <div class="bubble-sheet" role="presentation">
      @for (row of rows; track row.n) {
        <div class="bubble-row">
          <span class="bubble-num">{{ row.n }}</span>
          @for (letter of letters; track letter) {
            <span class="bubble" [class.bubble-mark]="letter === row.mark" [style.--d]="row.delay">
              {{ letter }}
            </span>
          }
        </div>
      }
    </div>
  `,
  styles: `
    .bubble-sheet {
      display: grid;
      gap: 10px;
      padding: 18px 20px;
      border-radius: 14px;
      border: 1px solid hsl(var(--border));
      background: hsl(var(--card));
      box-shadow: var(--shadow-md);
    }
    .bubble-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .bubble-num {
      width: 14px;
      font: 600 11px/1 'JetBrains Mono', ui-monospace, monospace;
      color: hsl(var(--muted-foreground));
    }
    .bubble {
      position: relative;
      display: grid;
      place-items: center;
      width: 26px;
      height: 26px;
      border-radius: 9999px;
      border: 1.5px solid hsl(var(--border-strong));
      font: 600 11px/1 Inter, system-ui, sans-serif;
      color: hsl(var(--muted-foreground));
      isolation: isolate;
    }
    .bubble-mark::before {
      content: '';
      position: absolute;
      inset: 2px;
      z-index: -1;
      border-radius: inherit;
      background: hsl(var(--primary));
      transform: scale(0);
      animation: bubble-fill 2.4s cubic-bezier(0.3, 0.7, 0.2, 1) infinite;
      animation-delay: var(--d);
    }
    .bubble-mark {
      animation: bubble-ink 2.4s steps(1, end) infinite;
      animation-delay: var(--d);
    }
    @keyframes bubble-fill {
      0% { transform: scale(0); }
      14%, 78% { transform: scale(1); }
      90%, 100% { transform: scale(0); }
    }
    @keyframes bubble-ink {
      0% { color: hsl(var(--muted-foreground)); }
      8%, 84% { color: hsl(var(--primary-foreground)); }
      90% { color: hsl(var(--muted-foreground)); }
    }
    @media (prefers-reduced-motion: reduce) {
      .bubble-mark::before { animation: none; transform: scale(1); }
      .bubble-mark { animation: none; color: hsl(var(--primary-foreground)); }
    }
  `,
})
export class BubbleLoader {
  protected readonly letters = ['A', 'B', 'C', 'D'];
  protected readonly rows = [
    { n: 1, mark: 'B', delay: '0s' },
    { n: 2, mark: 'D', delay: '0.35s' },
    { n: 3, mark: 'A', delay: '0.7s' },
  ];
}
