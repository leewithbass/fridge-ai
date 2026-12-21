'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Camera, ChevronLeft, Trash2, Sparkles } from 'lucide-react';
import { safeRandomUUID } from '@/lib/uuid';
import { BottomNav } from './BottomNav';

type SourceType = 'food_photo' | 'paper_receipt' | 'app_screenshot';

interface PreviewItem {
  id: string;
  file: File;
  url: string;
}

const SOURCES: Array<{ key: SourceType; label: string }> = [
  { key: 'food_photo', label: '食物本体' },
  { key: 'paper_receipt', label: '纸质小票' },
  { key: 'app_screenshot', label: 'App订单截图' },
];

export function CaptureForm() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [sourceType, setSourceType] = useState<SourceType>('app_screenshot');
  const [previews, setPreviews] = useState<PreviewItem[]>([]);
  const [pendingBatches, setPendingBatches] = useState<
    Array<{ id: string; merchant: string | null; created_at: string }>
  >([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void fetch('/api/batches?status=pending')
      .then((r) => (r.ok ? r.json() : { batches: [] }))
      .then((d) => setPendingBatches(d.batches || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      previews.forEach((p) => URL.revokeObjectURL(p.url));
    };
  }, [previews]);

  function onSelectFiles(e: React.ChangeEvent<HTMLInputElement>) {
    setError('');
    const picked = Array.from(e.target.files || []);
    if (picked.length === 0) return;
    const remaining = 5 - previews.length;
    if (remaining <= 0) {
      setError('每次最多上传 5 张图片');
      return;
    }
    const added = picked.slice(0, remaining).map((file) => ({
      id: safeRandomUUID(),
      file,
      url: URL.createObjectURL(file),
    }));
    setPreviews((prev) => [...prev, ...added]);
    if (inputRef.current) inputRef.current.value = '';
  }

  function removePreview(id: string) {
    setPreviews((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((p) => p.id !== id);
    });
  }

  async function handleRecognize() {
    if (previews.length === 0) return;
    setError('');
    setLoading(true);
    try {
      const fd = new FormData();
      fd.set('source_type', sourceType);
      for (const p of previews) {
        fd.append('files', p.file);
      }

      const res = await fetch('/api/recognize', {
        method: 'POST',
        headers: { 'Idempotency-Key': safeRandomUUID() },
        body: fd,
      });

      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        router.push('/login');
        return;
      }
      if (!res.ok) {
        setError(data?.error?.message || '识别失败，请重试');
        return;
      }
      router.push(`/ingest/${data.batch_id}`);
    } catch {
      setError('网络请求异常，预览已保留，可重试');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-dvh pb-24">
      <header className="flex items-center gap-2 px-4 pt-5 pb-3">
        <Link
          href="/"
          className="flex h-9 w-9 items-center justify-center rounded-full border border-[#e6ece7] bg-white"
        >
          <ChevronLeft className="h-5 w-5" />
        </Link>
        <div>
          <h1 className="text-lg font-semibold">拍照入库</h1>
          <p className="text-xs text-[#66736a]">AI 识别快速录入（最多 5 张）</p>
        </div>
      </header>

      <main className="px-4 space-y-4">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="flex w-full flex-col items-center justify-center rounded-3xl border-2 border-dashed border-[#c8d5cb] bg-white py-12 text-center transition hover:border-[#4e8c62]"
        >
          <Camera className="mb-2 h-9 w-9 text-[#78887c]" strokeWidth={1.6} />
          <span className="text-sm font-medium text-[#3b473e]">点击拍照或上传图片</span>
          <span className="mt-1 text-xs text-[#7c8880]">
            支持 JPEG / PNG / WebP · 图像会发送至所配 AI 服务
          </span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          onChange={onSelectFiles}
          className="hidden"
        />

        <div className="flex flex-wrap gap-2">
          {SOURCES.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => setSourceType(s.key)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                sourceType === s.key
                  ? 'bg-[#eaf3ec] text-[#2f6541] ring-1 ring-[#4e8c62]/30'
                  : 'border border-[#e6ece7] bg-white text-[#526056]'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {previews.length > 0 && (
          <div className="rounded-2xl border border-[#e6ece7] bg-white p-3.5">
            <div className="mb-2.5 flex items-center justify-between text-xs">
              <span className="font-medium text-[#1e2821]">已选预览（{previews.length}/5）</span>
              <button
                type="button"
                onClick={() => {
                  previews.forEach((p) => URL.revokeObjectURL(p.url));
                  setPreviews([]);
                }}
                className="text-[#4e8c62]"
              >
                清空重选
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {previews.map((p) => (
                <div key={p.id} className="relative overflow-hidden rounded-xl border border-[#e6ece7]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.url} alt="预览图" className="h-24 w-full object-cover" />
                  <button
                    type="button"
                    onClick={() => removePreview(p.id)}
                    aria-label="删除"
                    className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {error && (
          <p className="rounded-xl bg-[#fdf0ef] px-3.5 py-2.5 text-xs text-[#b42318]">
            {error}
          </p>
        )}

        <button
          type="button"
          disabled={loading || previews.length === 0}
          onClick={() => void handleRecognize()}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[#4e8c62] py-3.5 text-sm font-medium text-white shadow-sm transition hover:bg-[#417752] disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4" />
          {loading ? '正在 AI 识别...' : '开始 AI 识别'}
        </button>

        {pendingBatches.length > 0 && (
          <div className="rounded-2xl border border-[#e6ece7] bg-white p-3.5">
            <p className="mb-2 text-xs font-medium text-[#526056]">继续未完成的待确认草稿</p>
            <div className="space-y-1.5">
              {pendingBatches.map((b) => (
                <Link
                  key={b.id}
                  href={`/ingest/${b.id}`}
                  className="flex items-center justify-between rounded-xl bg-[#f7f9f7] px-3 py-2 text-xs"
                >
                  <span className="truncate font-medium text-[#1e2821]">
                    {b.merchant || '未命名批次'}
                  </span>
                  <span className="text-[#4e8c62]">继续确认 →</span>
                </Link>
              ))}
            </div>
          </div>
        )}
      </main>

      <BottomNav />
    </div>
  );
}
