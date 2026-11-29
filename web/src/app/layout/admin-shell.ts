import { Component, computed, inject } from '@angular/core';
import {
  Activity, BookBookmark, BookOpen, Calculator, CalendarCheck, ChartColumn, ClipboardList, Download, FileBraces, FileText, FlaskConical, GraduationCap,
  LayoutDashboard, Library, Presentation, QrCode, Receipt, School, Smartphone, Tag, TrendingUp, Trophy, UserPlus, Users, UsersRound, WandSparkles,
} from 'lucide';
import { AuthStore } from '@core/auth';
import { currentPath } from './current-path';
import { type NavEntry, isGroup, linkActive } from './nav.types';
import { NotificationBell } from './notification-bell';
import { SidebarShell } from './sidebar-shell';
import { initials } from './social-links';

const NAVIGATION: NavEntry[] = [
  {
    name: 'Boshqaruv va Tahlil',
    icon: ChartColumn,
    children: [
      { name: 'Boshqaruv paneli', href: '/admin', icon: LayoutDashboard, match: 'exact' },
      { name: 'Natijalar tahlili', href: '/admin/score-analytics', icon: ChartColumn },
      { name: 'Saytga kirishlar', href: '/admin/traffic', icon: Activity },
      { name: 'Obuna statistikasi', href: '/admin/subscription-stats', icon: TrendingUp },
      { name: 'Investor Dashboard', href: '/admin/investor', icon: Presentation },
      { name: 'Uy vazifa reytingi', href: '/admin/weekly-rating', icon: Trophy },
      { name: 'Hisobotlar', href: '/admin/reports', icon: ClipboardList },
      { name: 'Natijalar eksporti', href: '/admin/mock-results', icon: Download },
    ],
  },
  {
    name: 'Akademik kontent',
    icon: GraduationCap,
    children: [
      { name: "Testlar va bo'limlar", href: '/admin/tests', icon: FileText },
      { name: 'Checker workspace', href: '/checker', icon: BookOpen },
      { name: 'Savollar bazasi', href: '/admin/questions', icon: BookOpen },
      { name: "Ingliz tili lug'ati", href: '/admin/vocabulary', icon: Library },
      { name: "Matematika lug'ati", href: '/admin/math-vocab', icon: Calculator },
      { name: 'Kurslar', href: '/admin/courses', icon: GraduationCap },
      { name: 'Mobil ilova', href: '/admin/mobile-app', icon: Smartphone },
    ],
  },
  {
    name: 'Foydalanuvchilar va Tashkilotlar',
    icon: Users,
    children: [
      { name: 'Foydalanuvchilar', href: '/admin/users', icon: Users },
      { name: 'Test foydalanuvchilari', href: '/admin/testers', icon: FlaskConical },
      { name: 'Akkaunt generatori', href: '/admin/account-generator', icon: UserPlus },
      { name: 'Guruhlar', href: '/admin/groups', icon: UsersRound },
      { name: 'Katta kuratorlar', href: '/admin/counselors', icon: School },
      { name: 'Imtihon kunlari', href: '/admin/mock-sessions', icon: CalendarCheck },
    ],
  },
  {
    name: 'Marketing va Sotuv',
    icon: Tag,
    children: [
      { name: 'Promokodlar', href: '/admin/promo-codes', icon: Tag },
      { name: 'QR-kodlar', href: '/admin/qr-codes', icon: QrCode },
      { name: "Qo'lda sotuvlar", href: '/admin/manual-sales', icon: Receipt },
    ],
  },
  {
    name: 'Tizim va Import',
    icon: WandSparkles,
    children: [
      { name: 'AI mavzu tegleri', href: '/admin/ai-tagger', icon: WandSparkles },
      { name: 'Rasmiy savollar importi', href: '/admin/official-importer', icon: BookBookmark },
      { name: 'JSON / PDF Import', href: '/admin/json-import', icon: FileBraces },
    ],
  },
];

const TITLES: [string, string][] = [
  ['/admin/tests', "Testlar va bo'limlar"],
  ['/admin/questions', 'Savollar bazasi'],
  ['/admin/users', 'Foydalanuvchilar'],
  ['/admin/testers', 'Test foydalanuvchilari'],
  ['/admin/account-generator', 'Akkaunt generatori'],
  ['/admin/score-analytics', 'Natijalar tahlili'],
  ['/admin/traffic', 'Saytga kirishlar'],
  ['/admin/subscription-stats', 'Obuna statistikasi'],
  ['/admin/investor', 'Investor Dashboard'],
  ['/admin/json-import', 'JSON / PDF Import'],
  ['/admin/courses', 'Kurslar'],
  ['/admin/mobile-app', 'Mobil ilova'],
  ['/admin/groups', 'Guruhlar'],
  ['/admin/counselors', 'Katta kuratorlar'],
  ['/admin/mock-sessions', 'Imtihon kunlari'],
  ['/admin/mock-results', 'Natijalar eksporti'],
  ['/admin/vocabulary', "Ingliz tili lug'ati"],
  ['/admin/math-vocab', "Matematika lug'ati"],
  ['/admin/promo-codes', 'Promokodlar'],
  ['/admin/manual-sales', "Qo'lda sotuvlar"],
  ['/admin/qr-codes', 'QR-kodlar'],
  ['/admin/weekly-rating', 'Uy vazifa reytingi'],
  ['/admin/reports', 'Hisobotlar'],
  ['/admin/ai-tagger', 'AI mavzu tegleri'],
  ['/admin/official-importer', 'Rasmiy savollar importi'],
];

const FULL_WIDTH = ['/import', '/create-test', '/ocr', '/json-import', '/admin/courses', '/admin/vocabulary', '/admin/math-vocab', '/admin/manual-sales', '/admin/investor'];

/** Port of frontend/src/components/layout/AdminLayout.tsx. */
@Component({
  selector: 'app-admin-shell',
  imports: [SidebarShell, NotificationBell],
  template: `
    <app-sidebar-shell
      [navigation]="navigation"
      [pageTitle]="pageTitle()"
      [logoIcon]="BookOpen"
      logoClass="bg-primary text-primary-foreground p-1.5 rounded-md shrink-0"
      title="SAT Ecosystem"
      titleClass="text-sm font-serif font-bold text-primary tracking-tight truncate"
      activeClass="bg-primary text-primary-foreground shadow-md"
      avatarFallbackClass="bg-primary/10 text-primary"
      [sidebarInitials]="initials()"
      [headerInitials]="initials()"
      [displayName]="displayName()"
      [mainClass]="mainClass()"
      [initiallyOpenGroups]="openGroup()"
      [wide]="true"
      collapseLabel="Yig'ish"
      logoutLabel="Chiqish"
    >
      <app-notification-bell shellHeaderExtra />
    </app-sidebar-shell>
  `,
})
export class AdminShell {
  private readonly user = inject(AuthStore).user;
  private readonly path = currentPath();
  protected readonly navigation = NAVIGATION;
  protected readonly BookOpen = BookOpen;
  protected readonly initials = computed(() => initials(this.user()?.full_name, 'AD'));
  protected readonly displayName = computed(() => this.user()?.full_name || 'Admin');
  /** Only the group holding the current page starts open, so the sidebar stays short. */
  protected readonly openGroup = computed(() => {
    const p = this.path();
    const hit = NAVIGATION.filter(isGroup).find((g) => g.children.some((c) => linkActive(c, p)));
    return hit ? [hit.name] : [];
  });
  protected readonly pageTitle = computed(() => {
    const p = this.path();
    if (p === '/admin') return 'Boshqaruv paneli';
    return TITLES.find(([prefix]) => p.startsWith(prefix))?.[1] ?? 'Admin';
  });
  protected readonly mainClass = computed(() => {
    const p = this.path();
    const fullWidth = FULL_WIDTH.some((part) => p.includes(part));
    return fullWidth ? 'overflow-hidden' : 'overflow-hidden p-6 max-w-6xl mx-auto w-full';
  });
}
