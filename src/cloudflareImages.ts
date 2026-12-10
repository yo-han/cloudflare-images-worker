import { CONFIG } from "./config";
import { Env } from "./types";

const IMAGE_NOT_FOUND_CODE = 5404;

export class CloudflareApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public responseBody: string,
  ) {
    super(message);
    this.name = "CloudflareApiError";
  }
}

function imagesEndpoint(env: Env): string {
  return `${CONFIG.CLOUDFLARE_API_BASE}/accounts/${env.ACCOUNT_ID}/images/v1`;
}

type ImageState = "present" | "missing" | "unknown";

async function imageState(env: Env, id: string): Promise<ImageState> {
  const response = await fetch(
    `${imagesEndpoint(env)}/${encodeURIComponent(id)}`,
    {
      redirect: "error",
      headers: { Authorization: `Bearer ${env.API_TOKEN}` },
    },
  );

  if (response.status !== 404 && !response.ok) {
    throw new CloudflareApiError(
      "Failed to check whether the image exists",
      response.status,
      await response.text(),
    );
  }

  const result = await response
    .json<{
      success?: unknown;
      result?: { id?: unknown; draft?: unknown };
      errors?: unknown;
    }>()
    .catch((error) => {
      // Error messages from JSON parsing can include response content.
      console.error("Error reading image details response:", {
        imageId: id,
        status: response.status,
        errorType: error instanceof Error ? error.name : undefined,
      });
      return null;
    });
  if (
    response.ok &&
    result?.success === true &&
    result.result?.id === id &&
    result.result.draft !== true
  ) {
    return "present";
  }
  if (
    response.status === 404 &&
    result?.success === false &&
    Array.isArray(result.errors) &&
    result.errors.some((error) => error?.code === IMAGE_NOT_FOUND_CODE)
  ) {
    return "missing";
  }
  return "unknown";
}

export async function isImageMissing(env: Env, id: string): Promise<boolean> {
  return (await imageState(env, id)) === "missing";
}

export async function uploadToCloudflareImages(
  env: Env,
  sourceUrl: string,
  id: string,
): Promise<void> {
  const formData = new FormData();
  formData.append("url", sourceUrl);
  formData.append("id", id);

  const response = await fetch(imagesEndpoint(env), {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${env.API_TOKEN}` },
    body: formData,
  });

  if (!response.ok) {
    const body = await response.text().catch((error) => {
      console.error("Error reading image upload response:", {
        imageId: id,
        status: response.status,
        error,
      });
      return "";
    });
    // Both requests can observe absence before either upload completes.
    if (response.status === 409) {
      const state = await imageState(env, id).catch((error) => {
        console.error("Error confirming image after upload conflict:", {
          imageId: id,
          error,
        });
        return "unknown";
      });
      if (state === "present") {
        return;
      }
    }
    throw new CloudflareApiError(
      "Failed to upload image",
      response.status,
      body,
    );
  }
  await response.body?.cancel();
}
