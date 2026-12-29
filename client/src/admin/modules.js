import {
  CreditCard,
  Crown,
  LayoutDashboard,
  Map,
  Megaphone,
  MessageSquareText,
  ScrollText,
  Users
} from 'lucide-react';
import { lazy } from 'react';

const AdminOverviewPage = lazy(() => import('./pages/AdminOverviewPage.jsx'));
const AdminUsersPage = lazy(() => import('./pages/AdminUsersPage.jsx'));
const AdminUserDetailPage = lazy(() => import('./pages/AdminUserDetailPage.jsx'));
const AdminTripsPage = lazy(() => import('./pages/AdminTripsPage.jsx'));
const AdminFeedbackPage = lazy(() => import('./pages/AdminFeedbackPage.jsx'));
const AdminPaymentsPage = lazy(() => import('./pages/AdminPaymentsPage.jsx'));
const AdminSubscriptionsPage = lazy(() => import('./pages/AdminSubscriptionsPage.jsx'));
const AdminNotificationsPage = lazy(() => import('./pages/AdminNotificationsPage.jsx'));
const AdminAuditLogPage = lazy(() => import('./pages/AdminAuditLogPage.jsx'));

export const ADMIN_MODULES = Object.freeze([
  {
    id: 'overview',
    path: '',
    index: true,
    to: '/admin',
    i18nKey: 'admin.nav.overview',
    icon: LayoutDashboard,
    component: AdminOverviewPage
  },
  {
    id: 'users',
    path: 'users',
    to: '/admin/users',
    i18nKey: 'admin.nav.users',
    icon: Users,
    component: AdminUsersPage,
    childRoutes: [
      {
        id: 'user-detail',
        path: 'users/:id',
        component: AdminUserDetailPage
      }
    ]
  },
  {
    id: 'trips',
    path: 'trips',
    to: '/admin/trips',
    i18nKey: 'admin.nav.trips',
    icon: Map,
    component: AdminTripsPage
  },
  {
    id: 'feedback',
    path: 'feedback',
    to: '/admin/feedback',
    i18nKey: 'admin.nav.feedback',
    icon: MessageSquareText,
    component: AdminFeedbackPage
  },
  {
    id: 'payments',
    path: 'payments',
    to: '/admin/payments',
    i18nKey: 'admin.nav.payments',
    icon: CreditCard,
    component: AdminPaymentsPage
  },
  {
    id: 'subscriptions',
    path: 'subscriptions',
    to: '/admin/subscriptions',
    i18nKey: 'admin.nav.subscriptions',
    icon: Crown,
    component: AdminSubscriptionsPage
  },
  {
    id: 'notifications',
    path: 'notifications',
    to: '/admin/notifications',
    i18nKey: 'admin.nav.notifications',
    icon: Megaphone,
    component: AdminNotificationsPage
  },
  {
    id: 'audit',
    path: 'audit',
    to: '/admin/audit',
    i18nKey: 'admin.nav.audit',
    icon: ScrollText,
    component: AdminAuditLogPage
  }
]);
