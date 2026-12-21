import { ReviewList } from '@/components/ReviewList';

export const dynamic = 'force-dynamic';

export default async function IngestPage({
  params,
}: {
  params: Promise<{ batchId: string }>;
}) {
  const { batchId } = await params;
  return <ReviewList batchId={batchId} />;
}
