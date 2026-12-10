import { CacheStrategy } from "./types";
import { CONFIG } from "./config";

export const cacheStrategy: CacheStrategy = {
  async get(bucket: R2Bucket, key: string): Promise<R2ObjectBody | null> {
    const object = await bucket.get(key);
    if (
      !object ||
      Date.now() - object.uploaded.getTime() >= CONFIG.DEFAULT_CACHE_TTL * 1000
    ) {
      return null;
    }
    return object;
  },

  async set(bucket: R2Bucket, key: string, value: Response): Promise<void> {
    try {
      await bucket.put(key, await value.arrayBuffer(), {
        httpMetadata: value.headers,
      });
    } catch (error) {
      console.error("Error caching image variant:", { key, error });
    }
  },
};
