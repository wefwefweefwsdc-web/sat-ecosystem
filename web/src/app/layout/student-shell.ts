import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import {
  BookOpen, Compass, Crown, GraduationCap, LayoutDashboard, Library, LogOut, Menu, Moon, Send, Settings, Sparkles, Sun, Trophy, User,
  Users, X,
} from 'lucide';
import type { IconNode } from 'lucide';
import { AuthStore, planBadgeText, planStanding, type PlanStanding } from '@core/auth';
import { ThemeStore } from '@core/theme';
import { Avatar, Badge, Button, DROPDOWN_MENU, Icon } from '@ui';
import { Instagram, Youtube } from './brand-icons';
import { currentPath } from './current-path';
import { GroundSpotlight } from './ground-spotlight';
import { HelpDialog } from './help-dialog';
import { NotificationBell } from './notification-bell';
import { ReportReplyPopup } from './report-reply-popup';
import { RouteFade } from './route-fade';
import { UnpaidFeedbackPrompt } from './unpaid-feedback-prompt';
import { SiteTour } from '../features/shared/site-tour';
import { UpgradeModal } from '../features/student/upgrade-modal';
import { SOCIAL_LINKS } from './social-links';

interface StudentNavItem {
  href: string;
  label: string;
  icon: IconNode;
}

const NAV_ITEMS: StudentNavItem[] = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/courses', label: 'Courses', icon: GraduationCap },
  { href: '/classes', label: 'Classes', icon: Users },
  { href: '/study-plan', label: 'AI Plan', icon: Sparkles },
  { href: '/leaderboard', label: 'Top', icon: Trophy },
  { href: '/vocabulary', label: 'Vocab', icon: BookOpen },
  { href: '/questions', label: 'Questions', icon: Library },
];

const BOTTOM_NAV_ITEMS: StudentNavItem[] = [
  { href: '/dashboard', label: 'Home', icon: LayoutDashboard },
  { href: '/courses', label: 'Courses', icon: GraduationCap },
  { href: '/study-plan', label: 'AI Plan', icon: Sparkles },
  { href: '/vocabulary', label: 'Vocab', icon: BookOpen },
  { href: '/leaderboard', label: 'Top', icon: Trophy },
];

/** Port of frontend/src/components/layout/StudentLayout.tsx: top bar, mobile drawer, bottom tabs, footer. */
@Component({
  selector: 'app-student-shell',
  imports: [
    RouterLink, RouterOutlet, Icon, Avatar, Badge, Button, HelpDialog, RouteFade, GroundSpotlight, NotificationBell,
    ReportReplyPopup, UnpaidFeedbackPrompt, SiteTour, UpgradeModal, ...DROPDOWN_MENU,
  ],
  templateUrl: './student-shell.html',
})
export class StudentShell {
  private readonly store = inject(AuthStore);
  private readonly router = inject(Router);
  protected readonly theme = inject(ThemeStore);

  protected readonly navItems = NAV_ITEMS;
  protected readonly bottomNavItems = BOTTOM_NAV_ITEMS;
  protected readonly social = SOCIAL_LINKS;
  protected readonly year = new Date().getFullYear();
  protected readonly Send = Send;
  protected readonly Instagram = Instagram;
  protected readonly Youtube = Youtube;
  protected readonly LayoutDashboard = LayoutDashboard;
  protected readonly User = User;
  protected readonly Settings = Settings;
  protected readonly LogOut = LogOut;
  protected readonly Menu = Menu;
  protected readonly X = X;
  protected readonly Crown = Crown;
  protected readonly Compass = Compass;
  protected readonly Moon = Moon;
  protected readonly Sun = Sun;

  protected readonly user = this.store.user;
  protected readonly path = currentPath();
  protected readonly mobileOpen = signal(false);
  protected readonly helpOpen = signal(false);
  /** The site tour: opens by itself once for a new account, and from the avatar menu or footer. */
  protected readonly tourOpen = signal(false);
  /** The plans modal, for the tour's last step and the menu's "Buy a plan". */
  protected readonly upgradeOpen = signal(false);
  protected readonly avatarFallback = computed(() => this.user()?.full_name?.charAt(0).toUpperCase() || 'S');

  constructor() {
    // The student area is the one part of the app with a dark mode; leaving it switches it off.
    this.theme.scope(inject(DestroyRef));
  }

  /**
   * The plan, in the avatar menu, so it is answerable from any page rather than only the
   * dashboard. No request: AuthStore already holds the subscription GET /users/me sends.
   */
  protected readonly plan = computed(() => planStanding(this.user()?.subscription));
  protected readonly planBadgeText = planBadgeText;

  /** The surface twin of the dashboard's: this one sits on the dropdown card, light or dark. */
  protected planBadgeClass(p: PlanStanding): string {
    const base = 'w-fit gap-1.5 ';
    if (p.expired) return base + 'border-red-200 bg-red-50 text-red-700';
    if (p.endingSoon) return base + 'border-amber-200 bg-amber-50 text-amber-700';
    return base + 'border-primary/20 bg-primary/5 text-primary';
  }

  protected navClass(href: string): string {
    const active = this.path() === href;
    return (
      'flex items-center gap-1.5 xl:gap-2 px-2.5 xl:px-4 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ' +
      (active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground hover:bg-muted')
    );
  }

  protected mobileNavClass(href: string): string {
    const active = this.path() === href;
    return (
      'flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors ' +
      (active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground hover:bg-muted')
    );
  }

  protected bottomNavClass(href: string): string {
    const active = this.path().startsWith(href);
    return (
      'flex flex-col items-center gap-0.5 px-4 py-1.5 text-xs font-medium rounded-lg transition-colors ' +
      (active ? 'text-primary' : 'text-muted-foreground')
    );
  }

  protected logout(): void {
    this.store.logout();
    void this.router.navigateByUrl('/login');
  }
}
