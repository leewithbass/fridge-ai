import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: '我的冰箱 — AI 食材管理',
    short_name: '我的冰箱',
    description: '自托管 AI 冰箱食材管理',
    start_url: '/',
    display: 'standalone',
    background_color: '#f7f9f7',
    theme_color: '#4e8c62',
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
      },
    ],
  };
}
