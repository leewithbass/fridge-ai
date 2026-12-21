'use client';

import { useCallback, useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { safeRandomUUID } from '@/lib/uuid';
import { BottomNav } from './BottomNav';

interface HistoryEvent {
  id: string;
  item_id: string;
  item_name: string;
  action: string;
  delta: number;
  current_item_version: number;
  can_restore: boolean;
  created_at: string;
}

const ACTION_LABEL: Record<string, { text: string; cls: string }> = {
  add: { text: '入库', cls: 'bg-[#eaf3ec] text-[#2f6541]' },
  edit: { text: '编辑', cls: 'bg-[#eaf3fc] text-[#2563a8]' },
  deduct: { text: '扣减', cls: 'bg-[#fdf3e7] text-[#b25e09]' },
  consume_all: { text: '用完', cls: 'bg-[#f1f3f1] text-[#4b574f]' },
  discard: { text: '丢弃', cls: 'bg-[#fdf0ef] text-[#b42318]' },
  restore: { text: '恢复', cls: 'bg-[#eef0fb] text-[#37429e]' },
};

export function HistoryView() {
  const [events, setEvents] = useState<HistoryEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (cursor?: string | null) => {
    if (cursor) setLoadingMore(true);
    else setLoading(true);
    try {
      const sp = new URLSearchParams({ limit: '50' });
      if (cursor) sp.set('cursor', cursor);
      const res = await fetch(`/api/history?${sp.toString()}`, { cache: 'no-store' });
      if (res.status === 401) {
        window.location.href = '/login';
        return;
      }
      const data = await res.json();
      const pageEvents = (data.events || []) as HistoryEvent[];
      setEvents((prev) => (cursor ? [...prev, ...pageEvents] : pageEvents));
      setNextCursor(data.next_cursor || null);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    void load(null);
  }, [load]);

  async function handleRestore(ev: HistoryEvent) {
    setError('');
    const res = await fetch(`/api/items/${ev.item_id}/consume`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': safeRandomUUID(),
      },
      body: JSON.stringify({
        action: 'restore',
        operation_id: ev.id,
        version: ev.current_item_version,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(data?.error?.message || '恢复失败');
    }
    void load(null);
  }

  return (
    <div className="min-h-dvh pb-24">
      <header className="px-4 pt-5 pb-3">
        <h1 className="text-xl font-semibold">操作历史</h1>
        <p className="text-xs text-[#66736a]">仅可恢复最新且未被后续操作覆盖的变更记录</p>
      </header>

      <main className="px-4 space-y-2.5">
        {error && (
          <p className="rounded-xl bg-[#fdf0ef] px-3.5 py-2 text-xs text-[#b42318]">
            {error}
          </p>
        )}

        {loading && events.length === 0 ? (
          <div className="rounded-2xl border border-[#e6ece7] bg-white p-8 text-center text-sm text-[#66736a]">
            正在加载历史...
          </div>
        ) : events.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#cfd9d1] bg-white p-8 text-center text-sm text-[#66736a]">
            暂无操作记录
          </div>
        ) : (
          <>
            {events.map((ev) => {
              const meta = ACTION_LABEL[ev.action] || {
                text: ev.action,
                cls: 'bg-[#f1f3f1] text-[#4b574f]',
              };
              return (
                <div
                  key={ev.id}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-[#e6ece7] bg-white px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${meta.cls}`}>
                        {meta.text}
                      </span>
                      <span className="truncate text-sm font-medium text-[#1e2821]">
                        {ev.item_name}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#66736a]">
                      变动 {ev.delta > 0 ? `+${ev.delta}` : ev.delta} · {ev.created_at} UTC
                    </p>
                  </div>

                  {ev.can_restore && (
                    <button
                      type="button"
                      onClick={() => void handleRestore(ev)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[#d7e0d9] px-2.5 py-1.5 text-xs font-medium text-[#4e8c62]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      恢复
                    </button>
                  )}
                </div>
              );
            })}
            {nextCursor && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void load(nextCursor)}
                className="w-full rounded-xl border border-[#e6ece7] bg-white py-2.5 text-xs font-medium text-[#4e8c62] disabled:opacity-50"
              >
                {loadingMore ? '加载中...' : '加载更多'}
              </button>
            )}
          </>
        )}
      </main>

      <BottomNav />
    </div>
  );
}
