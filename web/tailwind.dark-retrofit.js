/**
 * Dark mode for markup that was written light.
 *
 * The student area was ported with hundreds of literal light classes — `bg-white`,
 * `text-gray-900`, `bg-emerald-50 text-emerald-700` — that never went through the theme
 * tokens. Rewriting each one is a long diff with a light-mode regression risk in every line;
 * this plugin instead tells Tailwind what each of them means on a dark ground, and only while
 * `<html data-theme="dark">` is set (core/theme/theme.store.ts — the student shell only).
 * Light mode is not touched: every rule here is scoped under that attribute.
 *
 * Why it works without a word in the components:
 * - These are `addComponents` rules, so Tailwind emits one only when its class appears in the
 *   source, and applies the class's variants to it as well — `hover:bg-white`,
 *   `group-hover:bg-gray-100` and `data-[state=active]:bg-white` get their dark twin for free.
 * - The component layer sits before the utility layer, so these win on specificity alone:
 *   `[data-theme] .bg-white` (0,2,0) beats the stock `.bg-white` (0,1,0).
 * - Markup that already says what it wants in the dark (`bg-white dark:bg-gray-900`) is left
 *   alone, property by property: every rule carries `:not([class*="dark:bg-"])` for its own
 *   prefix. Without that the retrofit would rewrite the `dark:` class itself — variants are
 *   applied to these rules too, one class more specific than the stock variant — so
 *   `dark:bg-white` would come out as a card and `dark:border-gray-700` near-white.
 * - The scope is an attribute, not the `.dark` class, so these rules are keyed only by the
 *   colour class. Keyed by `.dark` too, the one `dark` in the source would pull in every rule.
 *
 * Mapping, in one line each: light tints (50–300) become a low-alpha wash of the hue's 500;
 * dark text shades (600–950) step up to the hue's 400/300/200; neutrals map onto the theme
 * tokens, so they follow whatever `.dark` in styles.css says.
 */
const plugin = require('tailwindcss/plugin');
const palette = require('tailwindcss/colors');

const SCOPE = '[data-theme="dark"]';

const HUES = [
  'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky',
  'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose',
];
const NEUTRALS = ['slate', 'gray', 'zinc', 'neutral', 'stone'];

/** The `/NN` opacity modifiers worth a twin. A bare class is alpha 100. */
const ALPHAS = [100, 5, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 95];

function rgb(hex, alpha = 1) {
  const n = parseInt(hex.slice(1), 16);
  const a = Math.round(alpha * 1000) / 1000;
  return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${a})`;
}

/** `hsl(var(--x))` at an alpha, for the token-backed neutrals. */
function token(name, alpha = 1) {
  return alpha >= 1 ? `hsl(var(--${name}))` : `hsl(var(--${name}) / ${Math.round(alpha * 1000) / 1000})`;
}

/** Gradient stops in Tailwind 3.4's own variable shape, so `from-`/`via-`/`to-` keep composing. */
const STOP = {
  from: (c) => ({ '--tw-gradient-from': `${c} var(--tw-gradient-from-position)` }),
  via: (c) => ({
    '--tw-gradient-stops': `var(--tw-gradient-from), ${c} var(--tw-gradient-via-position), var(--tw-gradient-to)`,
  }),
  to: (c) => ({ '--tw-gradient-to': `${c} var(--tw-gradient-to-position)` }),
};

module.exports = plugin(({ addComponents }) => {
  const rules = {};

  /** The scoped selector for one class, minus elements that state their own dark colour. */
  const sel = (name) => {
    const prop = name.split('-')[0];
    const own = ['dark:', 'dark:hover:'].map((v) => `:not([class*="${v}${prop}-"])`).join('');
    return `${SCOPE} .${name.replace('/', '\\/')}${own}`;
  };

  /**
   * `cls` and every `cls/NN` twin. `color(alpha)` gets the modifier as 0–1 and returns the dark
   * colour; `decl(color)` turns it into declarations.
   */
  const put = (cls, color, decl) => {
    for (const a of ALPHAS) {
      const name = a === 100 ? cls : `${cls}/${a}`;
      rules[sel(name)] = decl(color(a / 100));
    }
  };
  const bg = (c) => ({ backgroundColor: c });
  const text = (c) => ({ color: c });
  const border = (c) => ({ borderColor: c });
  const ring = (c) => ({ '--tw-ring-color': c });
  const divide = (c) => ({ '& > :not([hidden]) ~ :not([hidden])': { borderColor: c } });

  for (const hue of HUES) {
    const p = palette[hue];
    // Washes. The alpha scales with the light class's own modifier: bg-red-50/50 is half a wash.
    put(`bg-${hue}-50`, (a) => rgb(p[500], 0.1 * a), bg);
    put(`bg-${hue}-100`, (a) => rgb(p[500], 0.16 * a), bg);
    put(`bg-${hue}-200`, (a) => rgb(p[500], 0.24 * a), bg);
    put(`bg-${hue}-300`, (a) => rgb(p[400], 0.35 * a), bg);
    for (const [shade, alpha] of [[50, 0.1], [100, 0.16], [200, 0.22]]) {
      for (const kind of ['from', 'via', 'to']) {
        put(`${kind}-${hue}-${shade}`, (a) => rgb(p[500], alpha * a), STOP[kind]);
      }
    }
    // Ink. Light-mode text sits 600–950 for contrast on white; on a dark ground it steps up.
    put(`text-${hue}-600`, (a) => rgb(p[400], a), text);
    put(`text-${hue}-700`, (a) => rgb(p[300], a), text);
    put(`text-${hue}-800`, (a) => rgb(p[200], a), text);
    put(`text-${hue}-900`, (a) => rgb(p[200], a), text);
    put(`text-${hue}-950`, (a) => rgb(p[100], a), text);
    // Edges.
    put(`border-${hue}-100`, (a) => rgb(p[500], 0.18 * a), border);
    put(`border-${hue}-200`, (a) => rgb(p[500], 0.28 * a), border);
    put(`border-${hue}-300`, (a) => rgb(p[400], 0.4 * a), border);
    put(`ring-${hue}-100`, (a) => rgb(p[500], 0.3 * a), ring);
    put(`ring-${hue}-200`, (a) => rgb(p[500], 0.3 * a), ring);
  }

  for (const n of NEUTRALS) {
    put(`bg-${n}-50`, (a) => token('muted', 0.55 * a), bg);
    put(`bg-${n}-100`, (a) => token('muted', a), bg);
    put(`bg-${n}-200`, (a) => token('subtle', a), bg);
    put(`bg-${n}-300`, (a) => token('border-strong', a), bg);
    for (const [shade, alpha] of [[50, 0.55], [100, 1], [200, 1]]) {
      for (const kind of ['from', 'via', 'to']) {
        put(`${kind}-${n}-${shade}`, (a) => token(shade === 200 ? 'subtle' : 'muted', alpha * a), STOP[kind]);
      }
    }
    // 400 is left alone: mid-grey reads the same on both grounds.
    put(`text-${n}-300`, (a) => token('border-strong', a), text);
    put(`text-${n}-500`, (a) => token('muted-foreground', a), text);
    put(`text-${n}-600`, (a) => token('subtle-foreground', 0.9 * a), text);
    put(`text-${n}-700`, (a) => token('subtle-foreground', a), text);
    for (const s of [800, 900, 950]) put(`text-${n}-${s}`, (a) => token('foreground', a), text);
    put(`border-${n}-100`, (a) => token('border', a), border);
    put(`border-${n}-200`, (a) => token('border', a), border);
    put(`border-${n}-300`, (a) => token('border-strong', a), border);
    for (const s of [700, 800, 900]) put(`border-${n}-${s}`, (a) => token('foreground', 0.8 * a), border);
    put(`divide-${n}-100`, (a) => token('border', a), divide);
    put(`divide-${n}-200`, (a) => token('border', a), divide);
    put(`ring-${n}-800`, (a) => token('foreground', a), ring);
    put(`ring-${n}-900`, (a) => token('foreground', a), ring);
  }

  // White is a surface, never ink here: text-white sits on colour and stays white. Low-alpha
  // white (/5–/30) is glass on a coloured hero and stays too — only the near-opaque twins move.
  rules[sel('bg-white')] = bg(token('card'));
  for (const a of [50, 60, 70, 75, 80, 90, 95]) rules[sel(`bg-white/${a}`)] = bg(token('card', a / 100));
  rules[sel('border-white')] = border(token('card'));
  for (const kind of ['from', 'via', 'to']) rules[sel(`${kind}-white`)] = STOP[kind](token('card'));
  rules[sel('text-black')] = text(token('foreground'));

  // The navy ramp. As ink it is navy-on-near-black, so it lifts to the ramp's light end; as a
  // tint (brand-100) it becomes a navy wash. Navy *surfaces* (bg-brand-800) stay navy.
  put('text-brand-600', (a) => token('brand-400', a), text);
  for (const s of [700, 800, 900, 950]) put(`text-brand-${s}`, (a) => `hsl(209 72% 74% / ${a})`, text);
  put('bg-brand-100', (a) => token('brand-600', 0.18 * a), bg);
  put('border-brand-100', (a) => token('brand-600', 0.3 * a), border);
  for (const kind of ['from', 'via', 'to']) put(`${kind}-brand-100`, (a) => token('brand-600', 0.18 * a), STOP[kind]);

  addComponents(rules);
});
