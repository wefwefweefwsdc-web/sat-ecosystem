import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { ChevronDown, ChevronRight, type IconNode, LogOut, PanelLeft, PanelLeftClose } from 'lucide';
import { AuthStore } from '@core/auth';
import { Avatar, Button, Icon, Tooltip } from '@ui';
import { cn } from '@lib/utils';
import { currentPath } from './current-path';
import { type NavEntry, type NavGroup, type NavLink, isGroup, linkActive } from './nav.types';

/**
 * The collapsible sidebar + top bar that AdminLayout, TeacherLayout and CounselorLayout
 * each re-implemented in React. The three differ only in branding, navigation, colours
 * and the page-title map, so those are inputs and this component owns the behaviour once:
 * collapse/expand, group toggling, tooltips when collapsed, logout.
 */
@Component({
  selector: 'app-sidebar-shell',
  imports: [RouterLink, RouterOutlet, Icon, Avatar, Button, Tooltip],
  templateUrl: './sidebar-shell.html',
})
export class SidebarShell {
  readonly navigation = input.required<NavEntry[]>();
  readonly pageTitle = input.required<string>();
  readonly logoIcon = input.required<IconNode>();
  readonly logoClass = input.required<string>();
  readonly title = input.required<string>();
  readonly titleClass = input<string>('text-sm font-bold text-foreground truncate');
  readonly subtitle = input<string>('');
  readonly subtitleClass = input<string>('text-[10px] text-muted-foreground truncate');
  /** Classes of the active nav link (e.g. `bg-primary text-primary-foreground shadow-md`). */
  readonly activeClass = input.required<string>();
  readonly groupActiveClass = input<string>('text-primary bg-primary/10');
  readonly avatarUrl = input<string | null | undefined>(null);
  readonly avatarFallbackClass = input<string>('bg-primary/10 text-primary');
  readonly sidebarInitials = input.required<string>();
  readonly headerInitials = input.required<string>();
  readonly displayName = input.required<string>();
  readonly headerPadding = input<string>('px-4');
  readonly mainClass = input<string>('p-6 max-w-6xl mx-auto w-full');
  readonly initiallyOpenGroups = input<string[]>([]);
  /**
   * The footer's two words and the rail's width. Admin speaks Uzbek and needs the extra 32px for
   * its group names; the teacher and counselor portals are English and their flat links never
   * did, so they keep the 14rem rail and their page keeps the width.
   */
  readonly collapseLabel = input<string>('Collapse');
  readonly logoutLabel = input<string>('Logout');
  readonly wide = input<boolean>(false);

  private readonly store = inject(AuthStore);
  private readonly router = inject(Router);
  protected readonly path = currentPath();
  protected readonly user = this.store.user;
  protected readonly collapsed = signal(false);
  /**
   * Currently expanded group names. On navigation the set is reset to the active page's
   * group so the active section stays open when the user moves between its sub-pages.
   * A manual toggle overrides that state (accordion): opening another group collapses
   * everything else, including the active page's group.
   */
  private readonly toggled = signal<Set<string>>(new Set());

  constructor() {
    effect(() => {
      const open = this.initiallyOpenGroups();
      this.toggled.update((set) => {
        if (open.some((name) => set.has(name))) return set;
        return new Set(open);
      });
    });
  }

  protected readonly ChevronDown = ChevronDown;
  protected readonly ChevronRight = ChevronRight;
  protected readonly LogOut = LogOut;
  protected readonly PanelLeft = PanelLeft;
  protected readonly PanelLeftClose = PanelLeftClose;
  protected readonly isGroup = isGroup;

  /**
   * Collapse never unmounts anything: the rail animates its width while every other
   * animated property interpolates between explicit numeric endpoints on the *same*
   * `duration-200 ease-in-out` curve. Properties that cannot interpolate (`none` ↔ a
   * length, `flex-1` ↔ `flex-none`, `justify-content` keywords) are kept constant
   * instead — that is what makes the toggle jump-free.
   */
  protected readonly asideClass = computed(() =>
    cn('bg-card border-r shadow-sm flex flex-col fixed h-full z-40 overflow-hidden transition-[width] duration-200 ease-in-out', this.collapsed() ? 'w-16' : this.wide() ? 'w-64' : 'w-56'),
  );
  /**
   * `justify-start` anchors the logo box at x=`p-4` in both states. `justify-center` was
   * off by half a pixel when collapsed: the aside's 1px `border-r` leaves a 31px content
   * box for a 32px logo box, and centering re-distributes that −1px. Start-anchoring makes
   * x a function of padding only — the same invariant every nav/footer icon relies on.
   * The `gap` only spaces the box from the (fading) label and never moves the box.
   */
  protected readonly logoRowClass = computed(() =>
    cn('p-4 border-b flex items-center justify-start shrink-0 overflow-hidden transition-[gap] duration-200 ease-in-out', this.collapsed() ? 'gap-0' : 'gap-2'),
  );
  /**
   * Footer buttons: `px-4` overrides size-sm's `px-3` so the 16px icon lands at x=24
   * (rail centre) in both states, and `justify-start` makes x a function of padding only —
   * with `justify-center` the icon re-centres whenever leftover space appears mid-transition.
   */
  protected readonly logoutClass = 'w-full justify-start px-4 text-destructive hover:text-destructive hover:bg-destructive/10 transition-all duration-200 ease-in-out';
  protected readonly collapseBtnClass = 'w-full justify-start px-4 transition-all duration-200 ease-in-out';
  /**
   * One label everywhere (nav links, group names, logo title, footer buttons): constant
   * `flex-1` + `truncate`, animating only `max-width`, `max-height` and `opacity` between
   * explicit endpoints. Because the text is `nowrap`, height only changes via `max-h`
   * (which interpolates `16 ↔ 0`, unlike `none ↔ 0`), so the label never reflows or snaps.
   * Group names truncate with an ellipsis rather than wrapping precisely because a
   * wrapping label reflows (and changes height) as its width animates; the active child's
   * name is shown as the subheading line instead.
   */
  protected readonly labelClass = computed(() =>
    cn(
      'min-w-0 flex-1 text-left truncate transition-[max-width,max-height,opacity] duration-200 ease-in-out',
      this.collapsed() ? 'max-w-0 max-h-0 opacity-0' : 'max-w-[220px] max-h-16 opacity-100',
    ),
  );
  /** Both endpoints are explicit lengths (`max-h-24` ↔ `max-h-0`), so the chip slides instead of snapping. */
  protected readonly userChipClass = computed(() =>
    cn('overflow-hidden transition-[max-height,opacity] duration-200 ease-in-out', this.collapsed() ? 'max-h-0 opacity-0' : 'max-h-24 opacity-100'),
  );
  /**
   * `min-w-0` removes the flex item's automatic minimum width. Without it a single page whose
   * content reports a large min-content width — a chart canvas carrying an inline pixel width,
   * a wide table — grows this wrapper past the space the sidebar left it, and `mx-auto` inside
   * `<main>` then pushes the page off the right of a viewport that `body { overflow-x: hidden }`
   * gives no scrollbar to reach.
   */
  protected readonly mainWrapperClass = computed(() =>
    cn('flex-1 min-w-0 flex flex-col min-h-screen transition-[margin] duration-200 ease-in-out', this.collapsed() ? 'ml-16' : this.wide() ? 'ml-64' : 'ml-56'),
  );
  protected readonly headerClass = computed(() =>
    cn('bg-card border-b h-12 flex items-center justify-between sticky top-0 z-30 shrink-0', this.headerPadding()),
  );
  protected readonly mainClasses = computed(() => cn('flex-1', this.mainClass()));

  protected groupOpen(name: string): boolean {
    return this.toggled().has(name);
  }

  protected toggleGroup(name: string): void {
    this.toggled.update((set) => {
      if (set.has(name)) return new Set();
      return new Set([name]);
    });
  }

  /**
   * Icon x is a function of padding only: `p-2` nav + `px-3.5` = 22px = rail centre when
   * the 64px rail is collapsed, and `justify-start` (never `justify-center`) means the icon
   * never re-centres as leftover space appears mid-transition. The label's `flex-1`
   * absorbs every width change to the right of the icon. `py-2.5` is what makes a row 40px
   * tall: the teacher and counselor portals are made of nothing but these links.
   */
  protected linkClass(link: NavLink): string {
    return cn(
      'flex items-center justify-start px-3.5 py-2.5 text-sm font-medium rounded-md transition-all duration-200 ease-in-out',
      linkActive(link, this.path()) ? this.activeClass() : 'text-muted-foreground hover:bg-muted hover:text-foreground',
    );
  }

  protected groupButtonClass(group: NavGroup): string {
    const anyActive = group.children.some((c) => linkActive(c, this.path()));
    return cn(
      'w-full flex items-center justify-start px-3.5 py-2.5 text-sm font-medium rounded-md transition-all duration-200 ease-in-out',
      anyActive ? this.groupActiveClass() : 'text-muted-foreground hover:bg-muted hover:text-foreground',
    );
  }

  /** Nav/group icon: fixed `mr-3` — the label shrinks and fades in place instead of sliding toward the icon. */
  protected iconClass(): string {
    return 'h-5 w-5 shrink-0 mr-3';
  }

  /**
   * The chevron rides the right edge, so width/margin must follow the rail — but it must
   * look static. Opacity therefore leads the motion: a 50ms fade-out on collapse (gone
   * before it has travelled ~10px) and a 150ms-delayed 50ms fade-in on expand (it appears
   * only once it has nearly settled). Width/margin stay on the shared 200ms curve.
   */
  protected chevronClass(): string {
    return this.collapsed()
      ? 'h-4 shrink-0 overflow-hidden w-0 ml-0 opacity-0 [transition:width_0.2s_ease-in-out,margin_0.2s_ease-in-out,opacity_0.05s]'
      : 'h-4 shrink-0 overflow-hidden w-4 ml-2 opacity-100 [transition:width_0.2s_ease-in-out,margin_0.2s_ease-in-out,opacity_0.05s_linear_0.15s]';
  }

  /** The child link matching the current path, if any — drives the "current subpage" subheading. */
  protected activeChild(group: NavGroup): NavLink | undefined {
    const p = this.path();
    return group.children.find((c) => linkActive(c, p));
  }

  /**
   * Accordion body animation. The grid-template-rows 0fr -> 1fr trick animates height without
   * ever measuring content in JS, so it stays cheap and smooth even on a cold SPA start.
   * `min-height: 0` on the inner wrapper is what lets the row actually collapse. `visibility`
   * flips only after the close transition finishes, so a closed body is fully out of the a11y
   * tree and not keyboard-focusable, but the slide still animates both ways.
   */
  protected groupBodyClass(open: boolean): string {
    return open
      ? 'grid grid-rows-[1fr] opacity-100 visible [transition:grid-template-rows_0.2s_ease-in-out,opacity_0.2s_ease-in-out,visibility_0s]'
      : 'grid grid-rows-[0fr] opacity-0 invisible [transition:grid-template-rows_0.2s_ease-in-out,opacity_0.2s_ease-in-out,visibility_0s_linear_0.2s]';
  }

  protected childLinkClass(link: NavLink): string {
    return cn(
      // nowrap keeps each child at one line while the rail width interpolates; without it the
      // text re-wraps mid-collapse and the group body swells before grid-rows brings it to 0.
      'flex items-center px-3 py-2 text-sm font-medium rounded-md whitespace-nowrap transition-all duration-200 ease-in-out',
      linkActive(link, this.path()) ? this.activeClass() : 'text-muted-foreground hover:bg-muted hover:text-foreground',
    );
  }

  /**
   * In the collapsed rail the group button is icon-only; clicking it expands the rail
   * with exactly that group open instead of toggling the accordion in place.
   */
  protected onGroupClick(name: string): void {
    if (this.collapsed()) this.expandAndOpen(name);
    else this.toggleGroup(name);
  }

  protected expandAndOpen(name: string): void {
    this.collapsed.set(false);
    this.toggled.set(new Set([name]));
  }

  protected logout(): void {
    this.store.logout();
    void this.router.navigate(['/login']);
  }
}
