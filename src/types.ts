/**
 * Environment variables and bindings for the Cloudflare Worker.
 */
export interface Env {
  R2_IMAGES_BUCKET: R2Bucket;
  API_TOKEN: string;
  CACHE_PURGE_TOKEN?: string;
  ACCOUNT_ID: string;
  ACCOUNT_HASH: string;
  LIVE_SOURCE_URL: string;
  LIVE_PUBLIC_DOMAIN: string;
  /** Only bound when rate limiting is enabled (RATELIMIT_ENABLED). */
  RATE_LIMITER?: RateLimit;
  RATELIMIT_ENABLED: boolean;
  CACHE_KEY_PREFIX: string;
  UPLOAD_FROM_SOURCE: boolean;
}

/**
 * Interface for the response from Cloudflare Images API.
 */
export interface CloudflareImageResponse {
  result: {
    id: string;
    filename: string;
    uploaded: string;
    requireSignedURLs: boolean;
    variants: string[];
  };
  success: boolean;
  errors: any[];
  messages: any[];
}

/**
 * Interface for the cache strategy.
 */
export interface CacheStrategy {
  /**
   * Retrieves an item from the cache.
   * @param bucket - The R2 bucket to use for caching.
   * @param key - The cache key.
   * @returns The cached item, or null if not found.
   */
  get(bucket: R2Bucket, key: string): Promise<R2ObjectBody | null>;

  /**
   * Stores an item in the cache.
   * @param bucket - The R2 bucket to use for caching.
   * @param key - The cache key.
   * @param value - The value to cache.
   */
  set(bucket: R2Bucket, key: string, value: Response): Promise<void>;
}

/**
 * Interface for metrics tracking.
 */
export interface Metrics {
  /**
   * Increments a counter metric.
   * @param name - The name of the metric.
   * @param value - The value to increment by (default: 1).
   */
  incrementCounter(name: string, value?: number): void;

  /**
   * Records a timing metric.
   * @param name - The name of the metric.
   * @param value - The timing value in milliseconds.
   */
  recordTiming(name: string, value: number): void;
}

/**
 * Configuration options for the worker.
 */
export interface Config {
  CLOUDFLARE_API_BASE: string;
  IMAGE_DELIVERY_URL: string;
  DEFAULT_CACHE_TTL: number;
  SIZELESS_VARIANT: string;
}

export interface ParsedImageUrl {
  id: string;
  originalPath: string;
  width?: number;
  height?: number;
  extension: string;
  variant: string;
  /** True when the URL had no `-WxH` suffix; `variant` is then CONFIG.SIZELESS_VARIANT. */
  sizeless: boolean;
}