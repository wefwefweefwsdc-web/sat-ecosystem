import { DestroyRef, Injectable, computed, signal } from '@angular/core';

export type ThemeMode = 'dark' | 'light';

/** The student's pick, per browser. Absent means they never touched the toggle: light. */
const STORAGE_KEY = 'sat-theme';

function readMode(): ThemeMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/**
 * Light or dark, for the parts of the app that have both. Light is the default; dark is a
 * student's opt-in from the shell's sun/moon button.
 *
 * Only the student shell does (it calls `scope()`); everything else — the exam, whose Bluebook
 * look is deliberately light, the public pages, the teacher/counselor/admin shells — draws
 * light whatever the student picked, because the theme is switched off the moment the shell
 * that asked for it is destroyed.
 *
 * "Dark" is two marks on `<html>`: the `.dark` class, which turns on the tokens in styles.css
 * and every hand-written `dark:` variant, and `data-theme="dark"`, which turns on the
 * retrofit for literal light classes (tailwind.dark-retrofit.js). Both live on `<html>` rather
 * than on the shell's own element so CDK overlays — dialogs, dropdowns, toasts, which attach to
 * `<body>` — are inside them too.
 *
 * The DOM is written in the same call that changes the state, not from an effect: an effect
 * would run after the shell's first render, and a refresh on /dashboard would flash white.
 */
@Injectable({ providedIn: 'root' })
export class ThemeStore {
  private readonly _mode = signal<ThemeMode>(readMode());
  /** How many themed shells are mounted. A count, so a route transition's overlap is harmless. */
  private readonly _scopes = signal(0);

  readonly mode = this._mode.asReadonly();
  /** True only while dark is actually on screen — what canvas code should draw for. */
  readonly dark = computed(() => this._scopes() > 0 && this._mode() === 'dark');

  /** Turn theming on for as long as the caller lives. */
  scope(destroyRef: DestroyRef): void {
    this._scopes.update((n) => n + 1);
    this.paint();
    destroyRef.onDestroy(() => {
      this._scopes.update((n) => Math.max(0, n - 1));
      this.paint();
    });
  }

  toggle(): void {
    this.set(this._mode() === 'dark' ? 'light' : 'dark');
  }

  set(mode: ThemeMode): void {
    this._mode.set(mode);
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // Private mode or blocked storage: the pick holds for this tab and resets on reload.
    }
    this.paint();
  }

  private paint(): void {
    const root = document.documentElement;
    const dark = this.dark();
    root.classList.toggle('dark', dark);
    if (dark) root.dataset['theme'] = 'dark';
    else delete root.dataset['theme'];
  }
}
