import type { Metadata } from 'next';
import { BudgetScreen } from '@/components/screens/budget/BudgetScreen';

export const metadata: Metadata = { title: 'Budget Intelligence' };
export default function Page() { return <BudgetScreen />; }
