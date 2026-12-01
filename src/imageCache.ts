function generationKey(cachePrefix: string, id: string): string {
  // Keep the marker outside the lifecycle prefix for variant objects.
  return `${cachePrefix}/cache-generations/v2/${id}`;
}

function variantPrefix(cachePrefix: string, id: string, generation?: string): string {
  const prefix = `${cachePrefix}/v2/${id}/`;
  return generation ? `${prefix}${generation}/` : prefix;
}

async function readGeneration(bucket: R2Bucket, key: string): Promise<string | undefined> {
  const marker = await bucket.head(key);
  if (!marker) {
    return undefined;
  }
  const generation = marker.customMetadata?.generation;
  if (!generation || !/^[0-9a-f-]{36}$/.test(generation)) {
    throw new Error('Invalid image cache generation');
  }
  return generation;
}

export async function activeVariantPrefix(bucket: R2Bucket, cachePrefix: string, id: string): Promise<string> {
  const generation = await readGeneration(bucket, generationKey(cachePrefix, id));
  return variantPrefix(cachePrefix, id, generation);
}

export async function purgeCachedVariants(bucket: R2Bucket, cachePrefix: string, id: string): Promise<void> {
  const key = generationKey(cachePrefix, id);
  const previous = await readGeneration(bucket, key);
  // In-flight requests can finish writing to the old generation. R2's
  // read-after-write consistency keeps later requests on the new generation.
  await bucket.put(key, '', { customMetadata: { generation: crypto.randomUUID() } });

  const prefix = variantPrefix(cachePrefix, id, previous);
  let cursor: string | undefined;
  do {
    // At the legacy prefix, only list direct variants. Other generations can
    // be filling concurrently in subdirectories of that same prefix.
    const listed = await bucket.list({ prefix, delimiter: '/', cursor });
    const keys = listed.objects.map((object) => object.key);
    if (keys.length > 0) {
      await bucket.delete(keys);
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}
