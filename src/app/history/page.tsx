import { redirect } from 'next/navigation';
import { isAuthenticated } from '@/lib/auth';
import { HistoryView } from '@/components/HistoryView';

export const dynamic = 'force-dynamic';

export default async function HistoryPage() {
  if (!(await isAuthenticated())) {
    redirect('/login');
  }
  return <HistoryView />;
}
