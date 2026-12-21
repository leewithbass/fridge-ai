import { redirect } from 'next/navigation';
import { isAuthenticated } from '@/lib/auth';
import { CaptureForm } from '@/components/CaptureForm';

export const dynamic = 'force-dynamic';

export default async function CapturePage() {
  if (!(await isAuthenticated())) {
    redirect('/login');
  }
  return <CaptureForm />;
}
