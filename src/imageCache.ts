function generationKey(cachePrefix: string, id: string): string {
  // Keep the marker outside the lifecycle prefix for variant objects.
  return `${cachePrefix}/cache-generations/v2/${id}`;
}

function variantPrefix(
  cachePrefix: string,
  id: string,
  generation?: string,
): string {
  const prefix = `${cachePrefix}/v2/${id}/`;
  return generation ? `${prefix}${generation}/` : prefix;
}

async function readGeneration(
  bucket: R2Bucket,
  key: string,
): Promise<string | undefined> {
  const marker = await bucket.head(key);
  if (!marker) {
    return undefined;
  }
  const generation = marker.customMetadata?.generation;
  if (!generation || !/^[0-9a-f-]{36}$/.test(generation)) {
    throw new Error("Invalid image cache generation");
  }
  return generation;
}

export async function activeVariantPrefix(
  bucket: R2Bucket,
  cachePrefix: string,
  id: string,
): Promise<string | null> {
  try {
    const generation = await readGeneration(
      bucket,
      generationKey(cachePrefix, id),
    );
    return variantPrefix(cachePrefix, id, generation);
  } catch (error) {
    console.error("Error reading image cache generation:", {
      imageId: id,
      cachePrefix,
      error,
    });
    return null;
  }
}

export async function purgeCachedVariants(
  bucket: R2Bucket,
  cachePrefix: string,
  id: string,
): Promise<void> {
  const key = generationKey(cachePrefix, id);
  // In-flight requests can finish writing to the old generation. R2's
  // read-after-write consistency keeps later requests on the new generation.
  await bucket.put(key, "", {
    customMetadata: { generation: crypto.randomUUID() },
  });

  const prefix = variantPrefix(cachePrefix, id);
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix, cursor });
    cursor = listed.truncated ? listed.cursor : undefined;
    if (listed.objects.length === 0) {
      continue;
    }

    // Read the marker after listing. Listed variants were written under an
    // already published generation, and retired generations never reactivate.
    const active = await readGeneration(bucket, key);
    if (!active) {
      throw new Error("Image cache generation missing during purge");
    }
    const activePrefix = variantPrefix(cachePrefix, id, active);
    const keys = listed.objects
      .map((object) => object.key)
      .filter((key) => !key.startsWith(activePrefix));
    if (keys.length > 0) {
      await bucket.delete(keys);
    }
  } while (cursor);
}
