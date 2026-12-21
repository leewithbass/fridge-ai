'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Search, Settings, Plus, Check, X, RotateCcw } from 'lucide-react';
import { safeRandomUUID } from '@/lib/uuid';
import { BottomNav } from './BottomNav';

type Location = 'fridge' | 'freezer' | 'pantry';

interface InventoryItem {
  id: string;
  name: string;
  raw_name: string | null;
  quantity: number;
  unit: string;
  package_spec: string | null;
  location: Location;
  purchased_at: string | null;
  status: string;
  version: number;
  created_at: string;
}

const LOC_META: Record<Location, { label: string; cls: string }> = {
  fridge: { label: '冷藏', cls: 'bg-[#eaf3fc] text-[#2563a8]' },
  freezer: { label: '冷冻', cls: 'bg-[#eef0fb] text-[#37429e]' },
  pantry: { label: '室温', cls: 'bg-[#fdf3e7] text-[#b25e09]' },
};

const FILTER_TABS: Array<{ key: 'all' | Location; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'fridge', label: '冷藏' },
  { key: 'freezer', label: '冷冻' },
  { key: 'pantry', label: '室温' },
];

export function InventoryList() {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [counts, setCounts] = useState({ all: 0, fridge: 0, freezer: 0, pantry: 0 });
  const [location, setLocation] = useState<'all' | Location>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{
    message: string;
    itemId?: string;
    opId?: string;
    nextVersion?: number;
  } | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualForm, setManualForm] = useState({
    name: '',
    quantity: '1',
    unit: '份',
    package_spec: '',
    location: 'fridge' as Location,
  });

  const load = useCallback(
    async (cursor?: string | null) => {
      if (cursor) setLoadingMore(true);
      else setLoading(true);
      try {
        const sp = new URLSearchParams({ status: 'active', location, limit: '50' });
        if (query.trim()) sp.set('q', query.trim());
        if (cursor) sp.set('cursor', cursor);
        const res = await fetch(`/api/items?${sp.toString()}`, { cache: 'no-store' });
        if (res.status === 401) {
          window.location.href = '/login';
          return;
        }
        const data = await res.json();
        const pageItems = (data.items || []) as InventoryItem[];
        setItems((prev) => (cursor ? [...prev, ...pageItems] : pageItems));
        setNextCursor(data.next_cursor || null);
        if (data.counts) setCounts(data.counts);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [location, query]
  );

  useEffect(() => {
    const t = setTimeout(() => {
      void load(null);
    }, 150);
    return () => clearTimeout(t);
  }, [load]);

  async function handleConsumeAll(item: InventoryItem) {
    const prev = items;
    setItems((cur) => cur.filter((x) => x.id !== item.id));
    try {
      const res = await fetch(`/api/items/${item.id}/consume`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': safeRandomUUID(),
        },
        body: JSON.stringify({
          action: 'consume_all',
          version: item.version,
        }),
      });
      if (!res.ok) {
        setItems(prev);
        await load(null);
        return;
      }
      const data = await res.json();
      setToast({
        message: `已标记「${item.name}」用完`,
        itemId: item.id,
        opId: data.operation_id,
        nextVersion: data.item?.version,
      });
      void load(null);
    } catch {
      setItems(prev);
    }
  }

  async function handleUndo() {
    if (!toast?.itemId || !toast.opId || toast.nextVersion === undefined) return;
    const res = await fetch(`/api/items/${toast.itemId}/consume`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': safeRandomUUID(),
      },
      body: JSON.stringify({
        action: 'restore',
        operation_id: toast.opId,
        version: toast.nextVersion,
      }),
    });
    setToast(null);
    if (res.ok) {
      void load(null);
    }
  }

  async function handleManualAdd(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/items', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': safeRandomUUID(),
      },
      body: JSON.stringify({
        name: manualForm.name.trim(),
        quantity: Number(manualForm.quantity),
        unit: manualForm.unit.trim(),
        package_spec: manualForm.package_spec.trim() || null,
        location: manualForm.location,
      }),
    });
    if (res.ok) {
      setManualOpen(false);
      setManualForm({ name: '', quantity: '1', unit: '份', package_spec: '', location: 'fridge' });
      void load(null);
    }
  }

  return (
    <div className="min-h-dvh pb-24">
      <header className="sticky top-0 z-20 bg-[#f7f9f7]/95 px-4 pt-5 pb-3 backdrop-blur">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold text-[#1e2821]">我的冰箱</h1>
            <p className="text-xs text-[#66736a]">
              在库 {counts.all} 项 · 冷藏 {counts.fridge} · 冷冻 {counts.freezer} · 室温 {counts.pantry}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setManualOpen(true)}
              aria-label="手动添加"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-[#e6ece7] bg-white text-[#4e8c62]"
            >
              <Plus className="h-5 w-5" />
            </button>
            <Link
              href="/settings"
              aria-label="系统设置"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-[#e6ece7] bg-white text-[#4b574f]"
            >
              <Settings className="h-5 w-5" />
            </Link>
          </div>
        </div>

        <div className="mt-3 relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7c8880]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索食材名称、规格或别名..."
            className="w-full rounded-xl border border-[#e6ece7] bg-white py-2.5 pl-9 pr-3 text-sm outline-none focus:border-[#4e8c62]"
          />
        </div>

        <div className="mt-3 flex gap-2 overflow-x-auto pb-0.5">
          {FILTER_TABS.map((tab) => {
            const active = location === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setLocation(tab.key)}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'bg-[#4e8c62] text-white'
                    : 'border border-[#e6ece7] bg-white text-[#526056]'
                }`}
              >
                {tab.label} ({counts[tab.key]})
              </button>
            );
          })}
        </div>
      </header>

      <main className="px-4 pt-2 space-y-2.5">
        {loading && items.length === 0 ? (
          <div className="rounded-2xl border border-[#e6ece7] bg-white p-8 text-center text-sm text-[#66736a]">
            正在加载库存...
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#cfd9d1] bg-white p-8 text-center">
            <p className="text-sm text-[#526056]">当前分区暂无在库食材</p>
            <Link
              href="/capture"
              className="mt-3 inline-flex items-center gap-1 rounded-xl bg-[#4e8c62] px-4 py-2 text-xs font-medium text-white"
            >
              拍照识别录入
            </Link>
          </div>
        ) : (
          <>
            {items.map((item) => {
              const meta = LOC_META[item.location] || LOC_META.fridge;
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-3 rounded-2xl border border-[#e6ece7] bg-white px-4 py-3.5"
                >
                  <button
                    type="button"
                    onClick={() => void handleConsumeAll(item)}
                    title="标记已用完"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 border-[#c2cec5] text-transparent transition hover:border-[#4e8c62] hover:bg-[#eaf3ec] hover:text-[#4e8c62]"
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={2.8} />
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[15px] font-medium text-[#1e2821]">
                        {item.name}
                      </span>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${meta.cls}`}>
                        {meta.label}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-[#66736a]">
                      {item.quantity} {item.unit}
                      {item.package_spec ? ` · ${item.package_spec}` : ''}
                      {item.purchased_at ? ` · 购于 ${item.purchased_at}` : ''}
                    </p>
                  </div>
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

      {toast && (
        <div className="fixed bottom-18 left-1/2 z-40 flex w-[calc(100%-32px)] max-w-[448px] -translate-x-1/2 items-center justify-between rounded-xl bg-[#1e2821] px-4 py-2.5 text-xs text-white shadow-lg">
          <span>{toast.message}</span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void handleUndo()}
              className="inline-flex items-center gap-1 font-medium text-[#8ad19f]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              撤销
            </button>
            <button type="button" onClick={() => setToast(null)} aria-label="关闭">
              <X className="h-3.5 w-3.5 opacity-70" />
            </button>
          </div>
        </div>
      )}

      {manualOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4">
          <form
            onSubmit={handleManualAdd}
            className="w-full max-w-[480px] rounded-t-3xl bg-white p-5 sm:rounded-3xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold">手动添加食材</h2>
              <button type="button" onClick={() => setManualOpen(false)} aria-label="关闭">
                <X className="h-5 w-5 text-[#66736a]" />
              </button>
            </div>
            <div className="space-y-3">
              <input
                required
                value={manualForm.name}
                onChange={(e) => setManualForm({ ...manualForm, name: e.target.value })}
                placeholder="食材名称（必填）"
                className="w-full rounded-xl border border-[#d7e0d9] px-3.5 py-2.5 text-sm outline-none focus:border-[#4e8c62]"
              />
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  required
                  type="number"
                  step="0.001"
                  min="0.001"
                  value={manualForm.quantity}
                  onChange={(e) => setManualForm({ ...manualForm, quantity: e.target.value })}
                  placeholder="数量"
                  className="w-full rounded-xl border border-[#d7e0d9] px-3.5 py-2.5 text-sm outline-none focus:border-[#4e8c62]"
                />
                <input
                  required
                  value={manualForm.unit}
                  onChange={(e) => setManualForm({ ...manualForm, unit: e.target.value })}
                  placeholder="单位（份/袋/个/g）"
                  className="w-full rounded-xl border border-[#d7e0d9] px-3.5 py-2.5 text-sm outline-none focus:border-[#4e8c62]"
                />
              </div>
              <input
                value={manualForm.package_spec}
                onChange={(e) => setManualForm({ ...manualForm, package_spec: e.target.value })}
                placeholder="包装规格（可选，如 300g/袋）"
                className="w-full rounded-xl border border-[#d7e0d9] px-3.5 py-2.5 text-sm outline-none focus:border-[#4e8c62]"
              />
              <div className="grid grid-cols-3 gap-2">
                {(['fridge', 'freezer', 'pantry'] as Location[]).map((loc) => (
                  <button
                    key={loc}
                    type="button"
                    onClick={() => setManualForm({ ...manualForm, location: loc })}
                    className={`rounded-xl py-2 text-xs font-medium border ${
                      manualForm.location === loc
                        ? 'border-[#4e8c62] bg-[#eaf3ec] text-[#356744]'
                        : 'border-[#e6ece7] bg-white text-[#526056]'
                    }`}
                  >
                    {LOC_META[loc].label}
                  </button>
                ))}
              </div>
              <button
                type="submit"
                className="mt-2 w-full rounded-xl bg-[#4e8c62] py-3 text-sm font-medium text-white hover:bg-[#417752]"
              >
                加入库存
              </button>
            </div>
          </form>
        </div>
      )}

      <BottomNav />
    </div>
  );
}
