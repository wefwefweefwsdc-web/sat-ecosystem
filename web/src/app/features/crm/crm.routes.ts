/** The CRM, under /kassa: one shell, a page per menu item. The shell's guard is in app.routes.ts. */
import type { Routes } from '@angular/router';

const students = () => import('./pages/students-page').then((m) => m.CrmStudentsPage);

export const CRM_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./crm-shell').then((m) => m.CrmShell),
    children: [
      {
        path: '',
        pathMatch: 'full',
        data: { title: 'nav_dashboard' },
        loadComponent: () => import('./pages/dashboard-page').then((m) => m.CrmDashboardPage),
      },
      { path: 'orders', data: { title: 'nav_orders' }, loadComponent: () => import('./pages/orders-page').then(m => m.CrmOrdersPage) },
      {
        path: 'unpaid',
        data: { title: 'nav_unpaid' },
        loadComponent: () => import('./pages/unpaid-page').then((m) => m.CrmUnpaidPage),
      },
      { path: 'paid-accounts', data: { title: 'nav_paid' }, loadComponent: () => import('./pages/paid-accounts-page').then(m => m.PaidAccountsPage) },
      { path: 'students', data: { title: 'nav_students' }, loadComponent: students },
      { path: 'mine', data: { title: 'nav_mine', mine: true }, loadComponent: students },
      {
        path: 'students/:id',
        data: { title: 'nav_profile' },
        loadComponent: () => import('./pages/student-page').then((m) => m.CrmStudentPage),
      },
      {
        path: 'trials',
        data: { title: 'nav_trials' },
        loadComponent: () => import('./pages/trials-page').then((m) => m.CrmTrialsPage),
      },
      {
        path: 'today',
        data: { title: 'nav_today' },
        loadComponent: () => import('./pages/today-page').then((m) => m.CrmTodayPage),
      },
      {
        path: 'month',
        data: { title: 'nav_month' },
        loadComponent: () => import('./pages/month-page').then((m) => m.CrmMonthPage),
      },
      {
        path: 'ledger',
        data: { title: 'nav_ledger' },
        loadComponent: () => import('./pages/ledger-page').then((m) => m.CrmLedgerPage),
      },
      {
        path: 'managers',
        data: { title: 'nav_managers' },
        loadComponent: () => import('./pages/managers-page').then((m) => m.CrmManagersPage),
      },
      {
        path: 'products',
        data: { title: 'nav_products' },
        loadComponent: () => import('./pages/products-page').then((m) => m.CrmProductsPage),
      },
      { path: '**', redirectTo: '' },
    ],
  },
];
