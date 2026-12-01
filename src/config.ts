import { Config } from './types';

export const CONFIG: Config = {
  CLOUDFLARE_API_BASE: 'https://api.cloudflare.com/client/v4',
  IMAGE_DELIVERY_URL: 'https://imagedelivery.net',
  
  // Cache configuration
  DEFAULT_CACHE_TTL: 31536000, // 1 year in seconds

  // Named variant (metadata: none) that serves a size-less URL (`<name>.<ext>`).
  // The original upload is never served: it carries the uploader's EXIF, GPS
  // included.
  SIZELESS_VARIANT: '2048x0',
};