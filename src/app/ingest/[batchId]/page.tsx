import { redirect } from 'next/navigation';
import { isAuthenticated } from '@/lib/auth';
import { ReviewList } from '@/components/ReviewList';

export const dynamic = 'force-dynamic';

export default async function IngestPage({
  params,
}: {
  params: Promise<{ batchId: string }>;
}) {
  if (!(await isAuthenticated())) {
    redirect('/login');
  }
  const { batchId } = await params;
  return <ReviewList batchId={batchId} />;
}
