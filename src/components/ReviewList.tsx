'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronLeft, Check, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { safeRandomUUID } from '@/lib/uuid';

type Location = 'fridge' | 'freezer' | 'pantry';

interface DraftItem {
  id?: string;
  raw_name: string | null;
  name: string | null;
  quantity: number | null;
  unit: string | null;
  package_spec: string | null;
  location: Location | null;
  confidence?: number | null;
  warnings?: string[];
  selected: boolean;
  remember_alias: boolean;
}

const LOC_ORDER: Location[] = ['fridge', 'freezer', 'pantry'];
const LOC_META: Record<Location, { label: string; cls: string }> = {
  fridge: { label: '冷藏', cls: 'bg-[#eaf3fc] text-[#2563a8]' },
  freezer: { label: '冷冻', cls: 'bg-[#eef0fb] text-[#37429e]' },
  pantry: { label: '室温', cls: 'bg-[#fdf3e7] text-[#b25e09]' },
};

export function ReviewList({ batchId }: { batchId: string }) {
  const router = useRouter();
  const [version, setVersion] = useState(0);
  const [items, setItems] = useState<DraftItem[]>([]);
  const [images, setImages] = useState<Array<{ id: string; has_retained_image: boolean }>>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [duplicateConfirmOpen, setDuplicateConfirmOpen] = useState(false);
  const [error, setError] = useState('');

  const hydratedRef = useRef(false);
  const dirtyRef = useRef(false);
  const versionRef = useRef(0);
  const latestItemsRef = useRef<DraftItem[]>([]);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlightRef = useRef<Promise<{ version: number; items: DraftItem[] } | null> | null>(
    null
  );
  const pendingSaveRef = useRef(false);
  const lastSavedRef = useRef<{ version: number; items: DraftItem[] } | null>(null);

  versionRef.current = version;
  latestItemsRef.current = items;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/batches/${batchId}`, { cache: 'no-store' });
      if (res.status === 401) {
        router.push('/login');
        return;
      }
      if (!res.ok) {
        setError('草稿加载失败或已不存在');
        return;
      }
      const data = await res.json();
      setVersion(data.version);
      versionRef.current = data.version;
      const loadedItems = (data.items || []) as DraftItem[];
      setItems(loadedItems);
      latestItemsRef.current = loadedItems;
      lastSavedRef.current = { version: data.version, items: loadedItems };
      setImages(data.images || []);
      setWarnings(data.warnings || []);
      hydratedRef.current = true;
      dirtyRef.current = false;
      pendingSaveRef.current = false;
    } finally {
      setLoading(false);
    }
  }, [batchId, router]);

  useEffect(() => {
    void load();
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [load]);

  const sendPatchDraft = useCallback(
    async (draftItems: DraftItem[], curVersion: number) => {
      const res = await fetch(`/api/batches/${batchId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: curVersion,
          items: draftItems.map((it) => ({
            ...(it.id ? { id: it.id } : {}),
            raw_name: it.raw_name,
            name: it.name,
            quantity: it.quantity,
            unit: it.unit,
            package_spec: it.package_spec,
            location: it.location,
            selected: it.selected,
            remember_alias: it.remember_alias,
          })),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error?.message || '保存草稿失败');
      }
      const saved = { version: data.version as number, items: (data.items || []) as DraftItem[] };
      setVersion(saved.version);
      versionRef.current = saved.version;
      lastSavedRef.current = saved;
      return saved;
    },
    [batchId]
  );

  /**
   * Single-flight Promise serialization queue with pending dirty merge.
   * Ensures concurrent auto-save and manual submit never send stale `version` values.
   */
  const flushDraftSaves = useCallback(
    async (force = false): Promise<{ version: number; items: DraftItem[] }> => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      // Wait for any in-flight PATCH to finish first
      while (saveInFlightRef.current) {
        await saveInFlightRef.current.catch(() => null);
      }

      let result = lastSavedRef.current;

      while (dirtyRef.current || pendingSaveRef.current || (force && !result)) {
        force = false;
        pendingSaveRef.current = false;
        dirtyRef.current = false;

        const snapshot = latestItemsRef.current;
        const versionSnapshot = versionRef.current;
        setAutoSaveStatus('saving');

        const promise = sendPatchDraft(snapshot, versionSnapshot)
          .then((saved) => {
            // Merge server-assigned IDs for new rows without overwriting newer edits made mid-flight
            setItems((prev) => {
              if (!pendingSaveRef.current && !dirtyRef.current && prev.length === saved.items.length) {
                const merged = prev.map((row, idx) =>
                  row.id ? row : { ...row, id: saved.items[idx]?.id }
                );
                latestItemsRef.current = merged;
                return merged;
              }
              if (prev.length === snapshot.length) {
                const merged = prev.map((row, idx) =>
                  row.id ? row : { ...row, id: saved.items[idx]?.id }
                );
                latestItemsRef.current = merged;
                return merged;
              }
              return prev;
            });
            setAutoSaveStatus('saved');
            return saved;
          })
          .catch((err) => {
            dirtyRef.current = true;
            setAutoSaveStatus('error');
            throw err;
          })
          .finally(() => {
            saveInFlightRef.current = null;
          });

        saveInFlightRef.current = promise;
        result = await promise;
      }

      if (!result) {
        return { version: versionRef.current, items: latestItemsRef.current };
      }
      return result;
    },
    [sendPatchDraft]
  );

  // Debounced auto-save draft to server (800ms), routed through the single-flight queue
  useEffect(() => {
    if (!hydratedRef.current || !dirtyRef.current || saving) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void flushDraftSaves(false).catch(() => {});
    }, 800);
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [items, flushDraftSaves, saving]);

  function markDirtyAndUpdate(updater: (prev: DraftItem[]) => DraftItem[]) {
    dirtyRef.current = true;
    if (saveInFlightRef.current) {
      pendingSaveRef.current = true;
    }
    setItems((prev) => {
      const next = updater(prev);
      latestItemsRef.current = next;
      return next;
    });
  }

  function updateRow(idx: number, patch: Partial<DraftItem>) {
    markDirtyAndUpdate((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  }

  function cycleLocation(idx: number, current: Location | null) {
    const pos = current ? LOC_ORDER.indexOf(current) : -1;
    const next = LOC_ORDER[(pos + 1) % LOC_ORDER.length];
    updateRow(idx, { location: next });
  }

  function addManualRow() {
    markDirtyAndUpdate((prev) => [
      ...prev,
      {
        raw_name: '',
        name: '',
        quantity: 1,
        unit: '份',
        package_spec: null,
        location: 'fridge',
        selected: true,
        remember_alias: false,
      },
    ]);
  }

  async function saveAndCommit(allowDuplicate = false) {
    setError('');
    setSaving(true);
    try {
      const saved = await flushDraftSaves(dirtyRef.current);
      const selectedIds = saved.items.filter((it) => it.selected && it.id).map((it) => it.id!);

      if (selectedIds.length === 0) {
        setError('请至少勾选 1 项食材');
        setItems(saved.items);
        latestItemsRef.current = saved.items;
        return;
      }

      const commitRes = await fetch('/api/items/batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': safeRandomUUID(),
        },
        body: JSON.stringify({
          batch_id: batchId,
          version: saved.version,
          selected_ids: selectedIds,
          allow_duplicate: allowDuplicate,
        }),
      });
      const commitData = await commitRes.json().catch(() => null);
      if (commitRes.status === 409 && commitData?.error?.code === 'DUPLICATE_BATCH') {
        setItems(saved.items);
        latestItemsRef.current = saved.items;
        setDuplicateConfirmOpen(true);
        return;
      }
      if (!commitRes.ok) {
        setError(commitData?.error?.message || '批量入库失败，请检查必填项');
        setItems(saved.items);
        latestItemsRef.current = saved.items;
        return;
      }

      setDuplicateConfirmOpen(false);
      router.push('/');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setSaving(false);
    }
  }

  async function handleDiscard() {
    await fetch(`/api/batches/${batchId}`, { method: 'DELETE' });
    router.push('/capture');
  }

  const selectedCount = items.filter((i) => i.selected).length;
  const retainedImgs = images.filter((i) => i.has_retained_image);

  return (
    <div className="min-h-dvh pb-24">
      <header className="sticky top-0 z-20 flex items-center justify-between bg-[#f7f9f7]/95 px-4 pt-5 pb-3 backdrop-blur">
        <div className="flex items-center gap-2">
          <Link
            href="/capture"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-[#e6ece7] bg-white"
          >
            <ChevronLeft className="h-5 w-5" />
          </Link>
          <div>
            <h1 className="text-lg font-semibold">待确认清单</h1>
            <p className="text-xs text-[#66736a]">
              提取 {items.length} 项
              {autoSaveStatus === 'saving'
                ? ' · 自动保存中...'
                : autoSaveStatus === 'saved'
                  ? ' · 草稿已保存'
                  : autoSaveStatus === 'error'
                    ? ' · 草稿保存失败'
                    : '，请核对名称与分区'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleDiscard()}
          className="text-xs text-[#b42318]"
        >
          放弃
        </button>
      </header>

      <main className="px-4 space-y-3">
        {retainedImgs.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1">
            {retainedImgs.map((img) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={img.id}
                src={`/api/batches/${batchId}/images/${img.id}`}
                alt="保留原图"
                className="h-20 w-20 shrink-0 rounded-xl border border-[#e6ece7] object-cover"
              />
            ))}
          </div>
        )}

        {warnings.length > 0 && (
          <div className="flex items-start gap-2 rounded-2xl bg-[#fdf3e7] px-3.5 py-2.5 text-xs text-[#9a4d06]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>{warnings.join('；')}</div>
          </div>
        )}

        {duplicateConfirmOpen && (
          <div className="rounded-2xl border border-[#f5c791] bg-[#fdf3e7] p-3.5 text-xs text-[#8f4704]">
            <p className="font-semibold">检测到疑似重复入库</p>
            <p className="mt-1">该批次图片或指纹与已入库记录高度重合。确认仍要强制写入库存吗？</p>
            <div className="mt-2.5 flex gap-2">
              <button
                type="button"
                onClick={() => void saveAndCommit(true)}
                className="rounded-lg bg-[#b25e09] px-3 py-1.5 font-medium text-white"
              >
                确认仍要入库
              </button>
              <button
                type="button"
                onClick={() => setDuplicateConfirmOpen(false)}
                className="rounded-lg border border-[#e2be94] bg-white px-3 py-1.5 text-[#526056]"
              >
                先再看看
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="rounded-2xl border border-[#e6ece7] bg-white p-8 text-center text-sm text-[#66736a]">
            正在加载草稿...
          </div>
        ) : (
          <div className="space-y-2.5">
            {items.map((item, idx) => {
              const locMeta = item.location ? LOC_META[item.location] : null;
              return (
                <div
                  key={item.id || `new-${idx}`}
                  className="rounded-2xl border border-[#e6ece7] bg-white p-3.5"
                >
                  <div className="flex items-start gap-2.5">
                    <button
                      type="button"
                      onClick={() => updateRow(idx, { selected: !item.selected })}
                      className={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                        item.selected
                          ? 'border-[#4e8c62] bg-[#4e8c62] text-white'
                          : 'border-[#c8d4cb] bg-white'
                      }`}
                    >
                      {item.selected && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                    </button>

                    <div className="min-w-0 flex-1 space-y-2">
                      <input
                        value={item.name || ''}
                        onChange={(e) => updateRow(idx, { name: e.target.value })}
                        placeholder="食材标准名称（必填）"
                        className="w-full rounded-lg border border-transparent bg-[#f7f9f7] px-2.5 py-1.5 text-sm font-medium outline-none focus:border-[#4e8c62] focus:bg-white"
                      />

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => cycleLocation(idx, item.location)}
                          className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                            locMeta ? locMeta.cls : 'bg-[#fdf0ef] text-[#b42318]'
                          }`}
                        >
                          {locMeta ? locMeta.label : '选择分区'}
                        </button>

                        <div className="flex items-center rounded-lg border border-[#e6ece7] bg-[#f9fbf9] px-1.5 py-0.5 text-xs">
                          <input
                            type="number"
                            step="0.001"
                            min="0.001"
                            value={item.quantity ?? ''}
                            onChange={(e) =>
                              updateRow(idx, {
                                quantity: e.target.value ? Number(e.target.value) : null,
                              })
                            }
                            className="w-14 bg-transparent text-center outline-none"
                          />
                          <input
                            value={item.unit || ''}
                            onChange={(e) => updateRow(idx, { unit: e.target.value })}
                            placeholder="单位"
                            className="w-10 border-l border-[#e6ece7] bg-transparent pl-1.5 outline-none"
                          />
                        </div>

                        <label className="ml-auto flex items-center gap-1 text-[11px] text-[#66736a]">
                          <input
                            type="checkbox"
                            checked={item.remember_alias}
                            onChange={(e) => updateRow(idx, { remember_alias: e.target.checked })}
                            className="accent-[#4e8c62]"
                          />
                          记住别名
                        </label>

                        <button
                          type="button"
                          onClick={() => {
                            markDirtyAndUpdate((prev) => prev.filter((_, i) => i !== idx));
                          }}
                          aria-label="删除行"
                          className="text-[#9aa69e] hover:text-[#b42318]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              onClick={addManualRow}
              className="flex w-full items-center justify-center gap-1 rounded-2xl border border-dashed border-[#c8d5cb] bg-white py-2.5 text-xs font-medium text-[#4e8c62]"
            >
              <Plus className="h-4 w-4" />
              手动补录一行
            </button>
          </div>
        )}

        {error && (
          <p className="rounded-xl bg-[#fdf0ef] px-3.5 py-2.5 text-xs text-[#b42318]">
            {error}
          </p>
        )}
      </main>

      <div className="fixed bottom-0 left-1/2 z-30 w-full max-w-[480px] -translate-x-1/2 border-t border-[#e6ece7] bg-white/95 px-4 pt-3 backdrop-blur pb-safe">
        <button
          type="button"
          disabled={saving || selectedCount === 0}
          onClick={() => void saveAndCommit(false)}
          className="w-full rounded-2xl bg-[#4e8c62] py-3.5 text-sm font-medium text-white transition hover:bg-[#417752] disabled:opacity-50"
        >
          {saving ? '正在入库...' : `批量入库 (${selectedCount}项)`}
        </button>
      </div>
    </div>
  );
}
