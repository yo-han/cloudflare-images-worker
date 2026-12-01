import { CONFIG } from './config';
import { Env } from './types';

const IMAGE_NOT_FOUND_CODE = 5404;

export class CloudflareApiError extends Error {
  constructor(message: string, public status: number, public responseBody: string) {
    super(message);
    this.name = 'CloudflareApiError';
  }
}

function imagesEndpoint(env: Env): string {
  return `${CONFIG.CLOUDFLARE_API_BASE}/accounts/${env.ACCOUNT_ID}/images/v1`;
}

export async function isImageMissing(env: Env, id: string): Promise<boolean> {
  const response = await fetch(`${imagesEndpoint(env)}/${encodeURIComponent(id)}`, {
    redirect: 'error',
    headers: { Authorization: `Bearer ${env.API_TOKEN}` },
  });

  if (response.ok) {
    await response.body?.cancel();
    return false;
  }
  if (response.status !== 404) {
    throw new CloudflareApiError('Failed to check whether the image exists', response.status, await response.text());
  }

  const result = await response.json<{ success?: unknown; errors?: unknown }>().catch(() => null);
  return result?.success === false && Array.isArray(result.errors) &&
    result.errors.some((error) => error?.code === IMAGE_NOT_FOUND_CODE);
}

export async function uploadToCloudflareImages(env: Env, sourceUrl: string, id: string): Promise<void> {
  const formData = new FormData();
  formData.append('url', sourceUrl);
  formData.append('id', id);

  const response = await fetch(imagesEndpoint(env), {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${env.API_TOKEN}` },
    body: formData,
  });

  if (!response.ok) {
    throw new CloudflareApiError('Failed to upload image', response.status, await response.text());
  }
  await response.body?.cancel();
}
