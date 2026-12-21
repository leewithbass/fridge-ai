import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  serverExternalPackages: ['better-sqlite3', 'sharp', 'undici'],
  outputFileTracingIncludes: {
    '/**': [
      './drizzle/**/*',
      './node_modules/better-sqlite3/**/*',
      './node_modules/sharp/**/*',
    ],
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
