import { Activity, Bot, CalendarClock, FileBarChart, History, ListChecks, Radar, Settings, ShieldCheck, Wallet, Waypoints, Brain, FlaskConical, type LucideIcon } from 'lucide-react';

export interface NavItem { href: string; label: string; short: string; icon: LucideIcon; keywords: string; badge?: 'approvals' }
export const NAV: NavItem[] = [
  { href: '/', label: 'Mission Control', short: 'Mission', icon: Radar, keywords: 'home overview constellation dashboard' },
  { href: '/agents', label: 'Agents', short: 'Agents', icon: Bot, keywords: 'roster workers' },
  { href: '/workflows', label: 'Workflows', short: 'Flows', icon: Waypoints, keywords: 'studio graph pipeline' },
  { href: '/tasks', label: 'Tasks', short: 'Tasks', icon: ListChecks, keywords: 'work queue' },
  { href: '/runs', label: 'Live Runs', short: 'Runs', icon: Activity, keywords: 'executions stream' },
  { href: '/approvals', label: 'Approvals', short: 'Approve', icon: ShieldCheck, keywords: 'human in the loop review risk', badge: 'approvals' },
  { href: '/budget', label: 'Budget', short: 'Budget', icon: Wallet, keywords: 'cost spend ledger usd' },
  { href: '/memory', label: 'Memory', short: 'Memory', icon: Brain, keywords: 'knowledge notes' },
  { href: '/scheduler', label: 'Scheduler', short: 'Cron', icon: CalendarClock, keywords: 'cron schedule recurring' },
  { href: '/audit', label: 'Audit & Replay', short: 'Audit', icon: History, keywords: 'events replay log history' },
  { href: '/reports', label: 'Reports', short: 'Reports', icon: FileBarChart, keywords: 'weekly export csv' },
  { href: '/demo', label: 'Demo Playground', short: 'Demo', icon: FlaskConical, keywords: 'scenarios walkthrough guided launch simulation showcase' },
  { href: '/settings', label: 'Settings', short: 'Settings', icon: Settings, keywords: 'provider mode workspace' },
];
/** Items shown in the mobile bottom tab bar; the rest live in the drawer. */
export const MOBILE_PRIMARY = ['/', '/runs', '/approvals', '/agents'];

export const isActive = (pathname: string, href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));
