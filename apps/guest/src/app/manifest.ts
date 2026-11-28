import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'TableFlow Guest Menu',
    short_name: 'TableFlow',
    description: 'Order, pay, and play from your restaurant table.',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#b45309',
  };
}
