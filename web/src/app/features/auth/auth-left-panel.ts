import { Component } from '@angular/core';

interface Symbol {
  text: string;
  size: string;
  top: string;
  left: string;
}

/** The navy panel with faint maths symbols on the left of Login/Register (AuthLeftPanel.tsx). */
const SYMBOLS: Symbol[] = [
  { text: 'x²', size: '6rem', top: '4%', left: '6%' },
  { text: 'π', size: '9rem', top: '10%', left: '38%' },
  { text: '√n', size: '5rem', top: '16%', left: '66%' },
  { text: '∫', size: '8rem', top: '26%', left: '4%' },
  { text: 'Σ', size: '7rem', top: '22%', left: '52%' },
  { text: 'Δ', size: '5rem', top: '38%', left: '28%' },
  { text: '1600', size: '3.5rem', top: '42%', left: '58%' },
  { text: 'θ', size: '6rem', top: '50%', left: '12%' },
  { text: '∞', size: '5rem', top: '52%', left: '72%' },
  { text: 'f(x)', size: '4rem', top: '62%', left: '40%' },
  { text: '≥', size: '5.5rem', top: '66%', left: '70%' },
  { text: 'log', size: '4rem', top: '70%', left: '6%' },
  { text: 'SAT', size: '5.5rem', top: '76%', left: '52%' },
  { text: 'sin²θ', size: '3rem', top: '82%', left: '20%' },
  { text: '∂', size: '6rem', top: '86%', left: '72%' },
  { text: 'n!', size: '4rem', top: '90%', left: '42%' },
];

@Component({
  selector: 'app-auth-left-panel',
  template: `
    @for (s of symbols; track s.text + s.top) {
      <span
        class="absolute font-black select-none pointer-events-none text-white/[0.07]"
        [style.fontSize]="s.size"
        [style.top]="s.top"
        [style.left]="s.left"
        >{{ s.text }}</span
      >
    }
  `,
  host: {
    class: 'hidden lg:block w-5/12 relative overflow-hidden flex-shrink-0',
    style: 'background: radial-gradient(ellipse at 35% 40%, #0B4A8F 0%, #001222 100%)',
  },
})
export class AuthLeftPanel {
  protected readonly symbols = SYMBOLS;
}
