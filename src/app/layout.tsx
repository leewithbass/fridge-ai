import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '我的冰箱 — 自托管 AI 食材管理',
  description: '单容器自托管 AI 家庭冰箱食材管理（无保质期预测，专注库存与录入）',
  manifest: '/manifest.webmanifest',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#f7f9f7',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body className="min-h-dvh bg-[#f7f9f7] text-[#1e2821]">
        <div className="mx-auto min-h-dvh w-full max-w-[480px] bg-[#f7f9f7] shadow-[0_0_0_1px_#e6ece7]">
          {children}
        </div>
      </body>
    </html>
  );
}
