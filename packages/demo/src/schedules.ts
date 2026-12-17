import type { MissedRunPolicy } from '@nexora/contracts';
import type { WorkflowKey } from './workflows';

export interface DemoScheduleSpec {
  key: string; name: string; workflowKey: WorkflowKey; cron: string; timezone: string;
  enabled: boolean; missedRunPolicy: MissedRunPolicy; inputs: Record<string, string>;
}

export const DEMO_SCHEDULES: readonly DemoScheduleSpec[] = [
  {
    key: 'weekly-market-intelligence', name: 'Weekly market intelligence', workflowKey: 'market-intelligence',
    cron: '0 9 * * 1', timezone: 'Europe/London', enabled: true, missedRunPolicy: 'run_once',
    inputs: { market: 'business intelligence and market research', focus: 'competitor pricing and positioning' },
  },
  {
    // disabled by default: enabling it is a deliberate operator action; next_run_at is null while disabled
    key: 'daily-customer-insight', name: 'Daily customer insight digest', workflowKey: 'customer-insight',
    cron: '30 8 * * *', timezone: 'UTC', enabled: false, missedRunPolicy: 'skip',
    inputs: { segment: 'all', detail: 'detailed' },
  },
];
