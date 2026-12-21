'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Lock } from 'lucide-react';

export default function LoginPage() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error?.message || '登录失败');
        return;
      }
      router.push('/');
      router.refresh();
    } catch {
      setError('网络错误，请重试');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-dvh flex-col justify-center px-6 py-10">
      <div className="rounded-3xl border border-[#e6ece7] bg-white p-7 shadow-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#eaf3ec] text-[#4e8c62]">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-semibold text-[#1e2821]">我的冰箱</h1>
          <p className="mt-1 text-sm text-[#66736a]">请输入家庭访问口令继续</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="访问口令（APP_ACCESS_TOKEN）"
            autoComplete="current-password"
            required
            className="w-full rounded-xl border border-[#d7e0d9] bg-[#f9fbf9] px-4 py-3 text-sm outline-none focus:border-[#4e8c62] focus:bg-white"
          />
          {error && (
            <p className="rounded-xl bg-[#fdf0ef] px-3 py-2 text-xs text-[#b42318]">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-[#4e8c62] py-3 text-sm font-medium text-white transition hover:bg-[#417752] disabled:opacity-60"
          >
            {loading ? '正在验证...' : '进入冰箱'}
          </button>
        </form>
      </div>
    </main>
  );
}
