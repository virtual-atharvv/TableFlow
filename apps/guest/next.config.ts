import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@tableflow/shared', '@tableflow/ui'],
  poweredByHeader: false,
  eslint: {
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
