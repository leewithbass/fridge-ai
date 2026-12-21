'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, Eye, EyeOff, Trash2 } from 'lucide-react';

interface AliasRow {
  id: number;
  raw_pattern: string;
  canonical_name: string;
  default_location: string | null;
  hit_count: number;
}

export function SettingsForm() {
  const [version, setVersion] = useState(0);
  const [customApiEnabled, setCustomApiEnabled] = useState(false);
  const [savedOrigin, setSavedOrigin] = useState('');
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [apiKeyMasked, setApiKeyMasked] = useState('');
  const [hasApiKey, setHasApiKey] = useState(false);
  const [newApiKey, setNewApiKey] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [visionModel, setVisionModel] = useState('gemini-2.5-flash');
  const [autoDeleteImage, setAutoDeleteImage] = useState(true);
  const [keepNameAliases, setKeepNameAliases] = useState(true);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null);
  const [aliases, setAliases] = useState<AliasRow[]>([]);

  const [testState, setTestState] = useState<{
    loading: boolean;
    ok?: boolean;
    text?: string;
  }>({ loading: false });
  const [saveMsg, setSaveMsg] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const [sRes, aRes] = await Promise.all([
      fetch('/api/settings', { cache: 'no-store' }),
      fetch('/api/aliases?limit=100', { cache: 'no-store' }),
    ]);
    if (sRes.status === 401) {
      window.location.href = '/login';
      return;
    }
    if (sRes.ok) {
      const s = await sRes.json();
      setVersion(s.version ?? 0);
      setCustomApiEnabled(Boolean(s.custom_api_enabled));
      setApiBaseUrl(s.api_base_url || '');
      try {
        setSavedOrigin(s.api_base_url ? new URL(s.api_base_url).origin : '');
      } catch {
        setSavedOrigin('');
      }
      setApiKeyMasked(s.api_key_masked || '');
      setHasApiKey(Boolean(s.has_api_key));
      setVisionModel(s.vision_model || 'gemini-2.5-flash');
      setAutoDeleteImage(Boolean(s.auto_delete_image));
      setKeepNameAliases(Boolean(s.keep_name_aliases));
      setLastBackupAt(s.last_backup_at || null);
    }
    if (aRes.ok) {
      const a = await aRes.json();
      setAliases(a.aliases || []);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const currentOrigin = (() => {
    try {
      return apiBaseUrl.trim() ? new URL(apiBaseUrl.trim()).origin : '';
    } catch {
      return '';
    }
  })();

  const canReuseSavedKey = hasApiKey && !clearApiKey && savedOrigin !== '' && savedOrigin === currentOrigin;

  async function handleTest() {
    setError('');
    setTestState({ loading: true });
    try {
      const res = await fetch('/api/settings/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_base_url: apiBaseUrl.trim(),
          vision_model: visionModel.trim(),
          ...(newApiKey.trim() ? { api_key: newApiKey.trim() } : {}),
          use_saved_key: !newApiKey.trim() && canReuseSavedKey,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setTestState({
          loading: false,
          ok: false,
          text: data?.error?.message || '连接测试失败',
        });
        return;
      }
      if (data.ok) {
        setTestState({
          loading: false,
          ok: true,
          text: `连接正常 · ${data.latency_ms}ms`,
        });
      } else {
        setTestState({
          loading: false,
          ok: false,
          text: `失败（${data.error_code || 'ERR'}）· ${data.latency_ms}ms`,
        });
      }
    } catch {
      setTestState({ loading: false, ok: false, text: '网络错误' });
    }
  }

  async function handleSave() {
    setError('');
    setSaveMsg('');
    const res = await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        version,
        custom_api_enabled: customApiEnabled,
        api_base_url: apiBaseUrl.trim(),
        ...(newApiKey.trim() ? { api_key: newApiKey.trim() } : {}),
        ...(clearApiKey ? { clear_api_key: true } : {}),
        vision_model: visionModel.trim(),
        auto_delete_image: autoDeleteImage,
        keep_name_aliases: keepNameAliases,
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      setError(data?.error?.message || '保存失败');
      return;
    }
    setNewApiKey('');
    setClearApiKey(false);
    setSaveMsg('设置已保存');
    void load();
  }

  async function handleDeleteAlias(id: number) {
    const res = await fetch(`/api/aliases/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setAliases((prev) => prev.filter((a) => a.id !== id));
    }
  }

  return (
    <div className="min-h-dvh pb-28">
      <header className="flex items-center gap-2 px-4 pt-5 pb-3">
        <Link
          href="/"
          className="flex h-9 w-9 items-center justify-center rounded-full border border-[#e6ece7] bg-white"
        >
          <ChevronLeft className="h-5 w-5" />
        </Link>
        <div>
          <h1 className="text-lg font-semibold">设置</h1>
          <p className="text-xs text-[#66736a]">AI 模型与系统配置</p>
        </div>
      </header>

      <main className="px-4 space-y-4">
        <section className="rounded-3xl border border-[#e6ece7] bg-white p-4 space-y-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">AI 识别接口 (OpenAI 兼容)</h2>
          </div>

          <label className="flex items-center justify-between text-sm">
            <span>启用自定义 API</span>
            <input
              type="checkbox"
              checked={customApiEnabled}
              onChange={(e) => setCustomApiEnabled(e.target.checked)}
              className="h-5 w-5 accent-[#4e8c62]"
            />
          </label>

          <div>
            <label className="mb-1 block text-xs text-[#66736a]">API Base URL</label>
            <input
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
              placeholder="https://api.example.com/v1"
              className="w-full rounded-xl border border-[#d7e0d9] px-3 py-2.5 text-sm outline-none focus:border-[#4e8c62]"
            />
            {hasApiKey && currentOrigin && savedOrigin && currentOrigin !== savedOrigin && (
              <p className="mt-1 text-[11px] text-[#b25e09]">
                检测到地址 origin 变更，测试或保存时需重新输入 API Key。
              </p>
            )}
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-xs text-[#66736a]">
              <span>API Key（三态：不填保留 / 输入替换）</span>
              {hasApiKey && !clearApiKey && (
                <button
                  type="button"
                  onClick={() => {
                    setClearApiKey(true);
                    setNewApiKey('');
                  }}
                  className="text-[#b42318]"
                >
                  清除已存 Key
                </button>
              )}
            </div>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={newApiKey}
                onChange={(e) => {
                  setNewApiKey(e.target.value);
                  setClearApiKey(false);
                }}
                placeholder={
                  clearApiKey
                    ? '保存后将清除已存 Key'
                    : hasApiKey
                      ? `已保存：${apiKeyMasked}（留空保持不变）`
                      : '输入新的 API Key'
                }
                className="w-full rounded-xl border border-[#d7e0d9] py-2.5 pl-3 pr-10 text-sm outline-none focus:border-[#4e8c62]"
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                aria-label="切换显示"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#66736a]"
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs text-[#66736a]">视觉模型名称</label>
            <input
              value={visionModel}
              onChange={(e) => setVisionModel(e.target.value)}
              placeholder="gemini-2.5-flash"
              className="w-full rounded-xl border border-[#d7e0d9] px-3 py-2.5 text-sm outline-none focus:border-[#4e8c62]"
            />
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              disabled={testState.loading}
              onClick={() => void handleTest()}
              className="rounded-xl border border-[#4e8c62] px-3.5 py-2 text-xs font-medium text-[#4e8c62] disabled:opacity-50"
            >
              {testState.loading ? '测试中...' : '测试连接'}
            </button>
            {testState.text && (
              <span
                className={`text-xs font-medium ${
                  testState.ok ? 'text-[#2f6541]' : 'text-[#b42318]'
                }`}
              >
                {testState.ok ? '● ' : '× '}
                {testState.text}
              </span>
            )}
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ece7] bg-white p-4 space-y-3">
          <h2 className="text-sm font-semibold">识别与安全</h2>
          <label className="flex items-center justify-between text-sm">
            <span>识别后自动删除原图</span>
            <input
              type="checkbox"
              checked={autoDeleteImage}
              onChange={(e) => setAutoDeleteImage(e.target.checked)}
              className="h-5 w-5 accent-[#4e8c62]"
            />
          </label>
          <label className="flex items-center justify-between text-sm">
            <span>保留历史别名映射</span>
            <input
              type="checkbox"
              checked={keepNameAliases}
              onChange={(e) => setKeepNameAliases(e.target.checked)}
              className="h-5 w-5 accent-[#4e8c62]"
            />
          </label>
          <p className="text-xs text-[#66736a]">
            API Key 仅加密保存在后端本地 SQLite，不会暴露给前端。最近备份：{lastBackupAt ? lastBackupAt.slice(0, 10) : '暂无'}
          </p>
        </section>

        <section className="rounded-3xl border border-[#e6ece7] bg-white p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">已记住别名（{aliases.length}）</h2>
          </div>
          {aliases.length === 0 ? (
            <p className="text-xs text-[#66736a]">暂无别名记录</p>
          ) : (
            <div className="divide-y divide-[#eef2ef]">
              {aliases.map((a) => (
                <div key={a.id} className="flex items-center justify-between py-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-medium text-[#1e2821]">{a.canonical_name}</span>
                    <span className="ml-2 text-[#66736a]">← {a.raw_pattern}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteAlias(a.id)}
                    aria-label="删除别名"
                    className="ml-2 text-[#9aa69e] hover:text-[#b42318]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {error && <p className="rounded-xl bg-[#fdf0ef] px-3.5 py-2 text-xs text-[#b42318]">{error}</p>}
        {saveMsg && <p className="rounded-xl bg-[#eaf3ec] px-3.5 py-2 text-xs text-[#2f6541]">{saveMsg}</p>}
      </main>

      <div className="fixed bottom-0 left-1/2 z-30 w-full max-w-[480px] -translate-x-1/2 border-t border-[#e6ece7] bg-white/95 px-4 pt-3 backdrop-blur pb-safe">
        <button
          type="button"
          onClick={() => void handleSave()}
          className="w-full rounded-2xl bg-[#4e8c62] py-3.5 text-sm font-medium text-white hover:bg-[#417752]"
        >
          保存设置
        </button>
      </div>
    </div>
  );
}
