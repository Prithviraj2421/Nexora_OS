/** every top-level section of the app (docs/DESIGN_SYSTEM.md, lib/nav.ts) */
export const NAV_ROUTES = [
  { path: '/', label: 'Mission Control' }, { path: '/agents', label: 'Agents' }, { path: '/workflows', label: 'Workflows' }, { path: '/tasks', label: 'Tasks' },
  { path: '/runs', label: 'Live Runs' }, { path: '/approvals', label: 'Approvals' }, { path: '/budget', label: 'Budget' }, { path: '/memory', label: 'Memory' },
  { path: '/scheduler', label: 'Scheduler' }, { path: '/audit', label: 'Audit & Replay' }, { path: '/reports', label: 'Reports' }, { path: '/demo', label: 'Demo Playground' },
  { path: '/settings', label: 'Settings' },
] as const;
