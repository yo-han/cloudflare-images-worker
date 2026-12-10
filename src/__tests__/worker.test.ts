import worker, { handleImageRequest } from "../index";
import { Env } from "../types";

// Mock console.warn and console.error
const originalWarn = console.warn;
const originalError = console.error;

const ACCOUNT_HASH = "mock-account-hash";
const CACHE_KEY_PREFIX = "mock-cache-key-prefix";
const IMAGES_API =
  "https://api.cloudflare.com/client/v4/accounts/mock-account-id/images/v1";
const missingImage = () =>
  Response.json(
    {
      success: false,
      errors: [{ code: 5404, message: "Image not found" }],
    },
    { status: 404 },
  );

// Stand-ins for the two kinds of bytes Cloudflare can hand out: the raw upload
// (full EXIF, GPS included) and a named variant with metadata: none.
const ORIGINAL_BYTES = "ORIGINAL-UPLOAD-WITH-EXIF";
const VARIANT_BYTES = "STRIPPED-VARIANT";

const variantUrl = (id: string, variant: string) =>
  `https://imagedelivery.net/${ACCOUNT_HASH}/${id}/${variant}`;

describe("handleImageRequest", () => {
  let mockEnv: Env;
  let mockRequest: Request;

  const fetchMock = () => globalThis.fetch as jest.Mock;
  const fetchedUrls = () => fetchMock().mock.calls.map(([url]) => String(url));
  const r2Keys = (method: "get" | "put") =>
    (mockEnv.R2_IMAGES_BUCKET[method] as unknown as jest.Mock).mock.calls.map(
      ([key]) => key,
    );

  /**
   * Routes every outgoing fetch. The `/blob` endpoint answers with the original
   * bytes, so any code path that still reaches it would serve them.
   */
  const routeFetch = (routes: { variantOk: boolean; uploadOk?: boolean }) => {
    fetchMock().mockImplementation(
      async (input: RequestInfo, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/blob")) {
          return new Response(ORIGINAL_BYTES, {
            status: 200,
            headers: { "content-type": "image/jpeg" },
          });
        }
        if (url.startsWith("https://imagedelivery.net/")) {
          return routes.variantOk
            ? new Response(VARIANT_BYTES, {
                status: 200,
                headers: { "content-type": "image/jpeg" },
              })
            : new Response("Not Found", { status: 404 });
        }
        if (url.includes("/images/v1/") && !init?.method) {
          return missingImage();
        }
        if (url.endsWith("/images/v1")) {
          return routes.uploadOk
            ? new Response('{"success":true}', { status: 200 })
            : new Response('{"success":false}', { status: 409 });
        }
        throw new Error(`Unexpected fetch in test: ${url}`);
      },
    );
  };

  beforeAll(() => {
    console.warn = jest.fn();
    console.error = jest.fn();
  });

  afterAll(() => {
    console.warn = originalWarn;
    console.error = originalError;
  });

  beforeEach(() => {
    mockEnv = {
      R2_IMAGES_BUCKET: {
        head: jest.fn().mockResolvedValue(null),
        get: jest.fn().mockResolvedValue(null),
        put: jest.fn(),
      } as unknown as R2Bucket,
      API_TOKEN: "mock-api-token",
      ACCOUNT_ID: "mock-account-id",
      ACCOUNT_HASH,
      LIVE_SOURCE_URL: "https://mock-source.com",
      LIVE_PUBLIC_DOMAIN: "https://mock-public.com",
      RATELIMIT_ENABLED: false,
      UPLOAD_FROM_SOURCE: true,
      CACHE_KEY_PREFIX,
    };

    mockRequest = new Request("https://worker.dev/test-image-thumbnail.jpg");

    // Mock fetch to simulate Cloudflare API response
    globalThis.fetch = jest
      .fn()
      .mockImplementation(
        async () => new Response("Not Found", { status: 404 }),
      );
  });

  it("should return a 400 response when id or variant is missing", async () => {
    const badRequest = new Request("https://worker.dev/");
    const response = await handleImageRequest(badRequest, mockEnv);
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Invalid image URL");
  });

  it("preserves R2 HTTP metadata when serving a cached image", async () => {
    const headers = {
      "Content-Type": "image/png",
      "Cache-Control": "max-age=300",
      "Content-Disposition": "inline",
      "Content-Language": "nl",
      Expires: "Tue, 01 Jan 2030 00:00:00 GMT",
    };
    (mockEnv.R2_IMAGES_BUCKET.get as jest.Mock).mockResolvedValue({
      body: "cached image",
      uploaded: new Date(),
      httpMetadata: { contentType: "image/png", cacheControl: "max-age=300" },
      writeHttpMetadata(target: Headers) {
        for (const [name, value] of Object.entries(headers)) {
          target.set(name, value);
        }
      },
    });

    const response = await worker.fetch(
      new Request("https://worker.dev/cached.png"),
      mockEnv,
    );

    expect(response.headers.get("x-r2-cache")).toBe("HIT");
    expect(await response.text()).toBe("cached image");
    for (const [name, value] of Object.entries(headers)) {
      expect(response.headers.get(name)).toBe(value);
    }
    expect(fetchMock()).not.toHaveBeenCalled();
  });

  it.each(["unavailable", "invalid"])(
    "bypasses R2 when the image cache generation is %s",
    async (state) => {
      const head = mockEnv.R2_IMAGES_BUCKET.head as jest.Mock;
      if (state === "unavailable") {
        head.mockRejectedValueOnce(new Error("R2 metadata unavailable"));
      } else {
        head.mockResolvedValueOnce({
          customMetadata: { generation: "invalid" },
        });
      }
      routeFetch({ variantOk: true });

      const response = await worker.fetch(
        new Request("https://worker.dev/ridge.png"),
        mockEnv,
      );

      expect(response.status).toBe(200);
      expect(await response.text()).toBe(VARIANT_BYTES);
      expect(response.headers.get("x-r2-cache")).toBe("MISS");
      expect(mockEnv.R2_IMAGES_BUCKET.get).not.toHaveBeenCalled();
      expect(mockEnv.R2_IMAGES_BUCKET.put).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(
        "Error reading image cache generation:",
        expect.objectContaining({
          imageId: "ridge",
          cachePrefix: CACHE_KEY_PREFIX,
        }),
      );
    },
  );

  it("should attempt to fetch from cache first", async () => {
    await handleImageRequest(mockRequest, mockEnv);
    expect(mockEnv.R2_IMAGES_BUCKET.get).toHaveBeenCalled();
  });

  it("serves the Cloudflare variant when R2 cannot store it", async () => {
    const failure = new Error("R2 write unavailable");
    (mockEnv.R2_IMAGES_BUCKET.put as jest.Mock).mockRejectedValueOnce(failure);
    fetchMock().mockResolvedValueOnce(
      new Response(VARIANT_BYTES, {
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "max-age=300",
        },
      }),
    );

    const response = await worker.fetch(
      new Request("https://worker.dev/ridge.png"),
      mockEnv,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("Cache-Control")).toBe("max-age=300");
    expect(response.headers.get("x-r2-cache")).toBe("MISS");
    expect(await response.text()).toBe(VARIANT_BYTES);
    expect(console.error).toHaveBeenCalledWith("Error caching image variant:", {
      key: `${CACHE_KEY_PREFIX}/v2/ridge/2048x0`,
      error: failure,
    });
    expect(fetchMock()).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 429, 503])(
    "does not upload after a delivery %s",
    async (status) => {
      fetchMock()
        .mockResolvedValueOnce(new Response("delivery error", { status }))
        .mockResolvedValueOnce(
          new Response("unexpected upload", { status: 409 }),
        );

      const response = await handleImageRequest(mockRequest, mockEnv);

      expect(response.status).toBe(status);
      expect(fetchMock()).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [200, 404],
    [403, 403],
    [503, 503],
  ])(
    "does not upload when delivery returns 404 and the image lookup returns %s",
    async (lookupStatus, responseStatus) => {
      fetchMock()
        .mockResolvedValueOnce(new Response("unknown variant", { status: 404 }))
        .mockResolvedValueOnce(
          new Response("lookup result", { status: lookupStatus }),
        );

      const response = await handleImageRequest(mockRequest, mockEnv);

      expect(response.status).toBe(responseStatus);
      expect(fetchMock()).toHaveBeenCalledTimes(2);
      expect(fetchMock()).toHaveBeenNthCalledWith(
        2,
        `${IMAGES_API}/test-image-thumbnail`,
        {
          redirect: "error",
          headers: { Authorization: "Bearer mock-api-token" },
        },
      );
    },
  );

  it.each([
    ["a plain 404", "Not Found"],
    [
      "an unrelated API error",
      JSON.stringify({ success: false, errors: [{ code: 7003 }] }),
    ],
    [
      "an invalid error envelope",
      JSON.stringify({ success: true, errors: [{ code: 5404 }] }),
    ],
  ])(
    "does not upload when image details return %s",
    async (_description, body) => {
      fetchMock()
        .mockResolvedValueOnce(new Response("unknown variant", { status: 404 }))
        .mockResolvedValueOnce(new Response(body, { status: 404 }));

      const response = await handleImageRequest(mockRequest, mockEnv);

      expect(response.status).toBe(404);
      expect(await response.text()).toBe(
        "Cloudflare API Error: Failed to fetch image variant",
      );
      expect(fetchMock()).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["stats", "keys", "variants", "batch_token"])(
    "uses an image ID that cannot hit the /images/v1/%s API endpoint",
    async (stem) => {
      fetchMock()
        .mockResolvedValueOnce(new Response("unknown variant", { status: 404 }))
        .mockImplementationOnce(async (input) =>
          String(input) === `${IMAGES_API}/${stem}`
            ? Response.json({ success: true, result: {} })
            : missingImage(),
        )
        .mockResolvedValueOnce(Response.json({ success: true }));

      const response = await handleImageRequest(
        new Request(`https://worker.dev/${stem}.png`),
        mockEnv,
      );

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        `https://mock-public.com/${stem}.png`,
      );
      const form = fetchMock().mock.calls[2][1].body as FormData;
      const id = String(form.get("id"));
      expect(id).toMatch(/^~p_[\w-]{27}$/);
      expect(form.get("url")).toBe(`https://mock-source.com/${stem}.png`);
      expect(fetchedUrls()).toEqual([
        variantUrl(id, "2048x0"),
        `${IMAGES_API}/${id}`,
        IMAGES_API,
      ]);
      expect(r2Keys("get")).toEqual([`${CACHE_KEY_PREFIX}/v2/${id}/2048x0`]);
    },
  );

  it("accepts an upload conflict after a concurrent request has created the same image", async () => {
    const requestUrl = "https://worker.dev/ridge.png";
    const imageDetails = `${IMAGES_API}/ridge`;
    let lookups = 0;
    let uploads = 0;
    let finishFirst!: () => void;
    const bothUploadsStarted = new Promise<void>((resolve) => {
      finishFirst = resolve;
    });
    fetchMock().mockImplementation(
      async (input: RequestInfo, init?: RequestInit) => {
        const url = String(input);
        if (url === variantUrl("ridge", "2048x0")) {
          return new Response("missing variant", { status: 404 });
        }
        if (url === imageDetails) {
          lookups++;
          if (lookups <= 2) {
            return missingImage();
          }
          return Response.json({ success: true, result: { id: "ridge" } });
        }
        if (url === IMAGES_API && init?.method === "POST") {
          uploads++;
          if (uploads === 1) {
            await bothUploadsStarted;
            return Response.json({ success: true });
          }
          finishFirst();
          return Response.json({ success: false }, { status: 409 });
        }
        throw new Error(`Unexpected fetch in test: ${url}`);
      },
    );

    const responses = await Promise.all(
      [requestUrl, requestUrl].map((url) =>
        worker.fetch(new Request(url), mockEnv),
      ),
    );

    expect(responses.map((response) => response.status)).toEqual([302, 302]);
    expect(
      responses.map((response) => response.headers.get("Location")),
    ).toEqual([
      "https://mock-public.com/ridge.png",
      "https://mock-public.com/ridge.png",
    ]);
    expect(lookups).toBe(3);
    expect(uploads).toBe(2);
  });

  it.each([
    ["image still missing", () => missingImage()],
    ["generic 404", () => new Response("Not Found", { status: 404 })],
    [
      "another image",
      () => Response.json({ success: true, result: { id: "other" } }),
    ],
    [
      "a pending draft",
      () =>
        Response.json({ success: true, result: { id: "ridge", draft: true } }),
    ],
  ] as const)(
    "leaves an upload conflict visible when the recheck reports %s",
    async (_label, details) => {
      fetchMock()
        .mockResolvedValueOnce(new Response("missing variant", { status: 404 }))
        .mockResolvedValueOnce(missingImage())
        .mockResolvedValueOnce(new Response("conflict", { status: 409 }))
        .mockResolvedValueOnce(details());

      const response = await worker.fetch(
        new Request("https://worker.dev/ridge.png"),
        mockEnv,
      );

      expect(response.status).toBe(409);
      expect(response.headers.get("Location")).toBeNull();
      expect(fetchMock()).toHaveBeenCalledTimes(4);
    },
  );

  it("preserves the original upload conflict if the metadata lookup fails", async () => {
    fetchMock()
      .mockResolvedValueOnce(new Response("missing variant", { status: 404 }))
      .mockResolvedValueOnce(missingImage())
      .mockResolvedValueOnce(new Response("conflict", { status: 409 }))
      .mockResolvedValueOnce(
        new Response("temporarily unavailable", { status: 503 }),
      );

    const response = await worker.fetch(
      new Request("https://worker.dev/ridge.png"),
      mockEnv,
    );

    expect(response.status).toBe(409);
    expect(response.headers.get("Location")).toBeNull();
    expect(console.error).toHaveBeenCalledWith(
      "Error confirming image after upload conflict:",
      { imageId: "ridge", error: expect.objectContaining({ status: 503 }) },
    );
  });

  it("can confirm the image when the conflict body cannot be read", async () => {
    const failure = new Error("conflict body interrupted");
    const body = new ReadableStream({
      start(controller) {
        controller.error(failure);
      },
    });
    fetchMock()
      .mockResolvedValueOnce(new Response("missing variant", { status: 404 }))
      .mockResolvedValueOnce(missingImage())
      .mockResolvedValueOnce(new Response(body, { status: 409 }))
      .mockResolvedValueOnce(
        Response.json({ success: true, result: { id: "ridge" } }),
      );

    const response = await worker.fetch(
      new Request("https://worker.dev/ridge.png"),
      mockEnv,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(
      "https://mock-public.com/ridge.png",
    );
    expect(console.error).toHaveBeenCalledWith(
      "Error reading image upload response:",
      { imageId: "ridge", status: 409, error: failure },
    );
  });

  it("logs unreadable details without replacing the upload conflict", async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.error(new TypeError("details body interrupted"));
      },
    });
    fetchMock()
      .mockResolvedValueOnce(new Response("missing variant", { status: 404 }))
      .mockResolvedValueOnce(missingImage())
      .mockResolvedValueOnce(new Response("conflict", { status: 409 }))
      .mockResolvedValueOnce(new Response(body, { status: 200 }));

    const response = await worker.fetch(
      new Request("https://worker.dev/ridge.png"),
      mockEnv,
    );

    expect(response.status).toBe(409);
    expect(console.error).toHaveBeenCalledWith(
      "Error reading image details response:",
      { imageId: "ridge", status: 200, errorType: "TypeError" },
    );
  });

  it("should handle CloudflareApiError when the variant is missing and the upload from source fails", async () => {
    routeFetch({ variantOk: false, uploadOk: false });
    const response = await handleImageRequest(mockRequest, mockEnv);
    expect(response.status).toBe(409);
    expect(await response.text()).toContain(
      "Cloudflare API Error: Failed to upload image",
    );
  });

  it("serves a sized URL from its own named variant and cache key", async () => {
    routeFetch({ variantOk: true });

    const response = await handleImageRequest(
      new Request("https://worker.dev/mountain-view-1001-200x150.jpeg"),
      mockEnv,
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(VARIANT_BYTES);
    expect(fetchedUrls()).toEqual([
      variantUrl("mountain-view-1001", "200x150"),
    ]);
    expect(r2Keys("get")).toEqual([
      `${CACHE_KEY_PREFIX}/v2/mountain-view-1001/200x150`,
    ]);
    expect(r2Keys("put")).toEqual([
      `${CACHE_KEY_PREFIX}/v2/mountain-view-1001/200x150`,
    ]);
  });

  it("keeps a nested path separate from its former flattened ID", async () => {
    routeFetch({ variantOk: true });

    for (const path of [
      "/north/ridge-200x150.png",
      "/north-ridge-200x150.png",
    ]) {
      const response = await worker.fetch(
        new Request(`https://worker.dev${path}`),
        mockEnv,
      );
      expect(response.status).toBe(200);
      await response.text();
    }

    expect(fetchedUrls()[1]).toBe(variantUrl("north-ridge", "200x150"));
    expect(fetchedUrls()[0]).not.toBe(fetchedUrls()[1]);
    expect(new Set(r2Keys("put")).size).toBe(2);
  });

  it("uses the same custom ID for delivery and upload and preserves the encoded source path", async () => {
    routeFetch({ variantOk: false, uploadOk: true });

    const response = await worker.fetch(
      new Request("https://worker.dev/north/caf%C3%A9%20ridge.PNG"),
      mockEnv,
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(
      "https://mock-public.com/north/caf%C3%A9%20ridge.PNG",
    );
    const upload = fetchMock().mock.calls.find(
      ([, options]) => options?.method === "POST",
    );
    const form = upload?.[1].body as FormData;
    expect(form.get("url")).toBe(
      "https://mock-source.com/north/caf%C3%A9%20ridge.PNG",
    );
    expect(form.get("id")).toBe("~p_F0Jomi3_Cy-ET-hW3Ml2F8_4S1Q");
    expect(fetchedUrls()[0]).toBe(variantUrl(String(form.get("id")), "2048x0"));
  });

  it.each([
    ["/north/ridge%2D200x150.png", "ridge.png"],
    ["/north/ridge-200x150-2048x0.png", "ridge-200x150.png"],
  ])(
    "keeps the same image and variant after an upload redirect for %s",
    async (path, file) => {
      routeFetch({ variantOk: false, uploadOk: true });
      mockEnv.LIVE_SOURCE_URL = "https://mock-source.com/assets/";
      mockEnv.LIVE_PUBLIC_DOMAIN = "https://mock-public.com/images/";

      const response = await worker.fetch(
        new Request(`https://worker.dev${path}`),
        mockEnv,
      );

      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("Location")!);
      expect(location.pathname).toBe(`/images${path}`);
      const originalVariantUrl = fetchedUrls()[0];
      const upload = fetchMock().mock.calls.find(
        ([, options]) => options?.method === "POST",
      );
      expect((upload?.[1].body as FormData).get("url")).toBe(
        `https://mock-source.com/assets/north/${file}`,
      );

      routeFetch({ variantOk: true });
      fetchMock().mockClear();
      // Cloudflare can decode unreserved characters while retaining the public prefix.
      location.pathname = decodeURI(location.pathname);
      const redirected = await worker.fetch(new Request(location), mockEnv);

      expect(redirected.status).toBe(200);
      expect(fetchedUrls()).toEqual([originalVariantUrl]);
    },
  );

  it("keeps the redirect prefix single for a request already on the public URL", async () => {
    mockEnv.LIVE_PUBLIC_DOMAIN = "https://mock-public.com/%69mages/";
    routeFetch({ variantOk: false, uploadOk: true });

    const response = await worker.fetch(
      new Request("https://mock-public.com/images/ridge.png"),
      mockEnv,
    );

    expect(response.status).toBe(302);
    expect(new URL(decodeURI(response.headers.get("Location")!)).pathname).toBe(
      "/images/ridge.png",
    );
    expect(fetchedUrls()[0]).toBe(variantUrl("ridge", "2048x0"));
    const form = fetchMock().mock.calls[2][1].body as FormData;
    expect(form.get("url")).toBe("https://mock-source.com/ridge.png");
  });

  it("only strips the public mount from requests below it", async () => {
    mockEnv.LIVE_PUBLIC_DOMAIN = "https://mock-public.com/ridge.png";
    routeFetch({ variantOk: true });

    const response = await worker.fetch(
      new Request(mockEnv.LIVE_PUBLIC_DOMAIN),
      mockEnv,
    );

    expect(response.status).toBe(200);
    expect(fetchedUrls()).toEqual([variantUrl("ridge", "2048x0")]);
  });

  it("stops before uploading if a direct deployment uses an invalid public mount", async () => {
    mockEnv.LIVE_PUBLIC_DOMAIN = "https://mock-public.com/a%2Fb/";
    routeFetch({ variantOk: false, uploadOk: true });

    const response = await worker.fetch(
      new Request("https://worker.dev/ridge.png"),
      mockEnv,
    );

    expect(response.status).toBe(500);
    expect(fetchMock()).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledWith(
      "Error processing request:",
      expect.objectContaining({
        message: "LIVE_PUBLIC_DOMAIN has an invalid public path prefix",
      }),
    );
  });

  it.each(["/north%2Fridge.png", "/north%5Cridge.png", "/bad%zz.png"])(
    "rejects ambiguous or malformed path %s without accessing upstream services",
    async (path) => {
      const response = await worker.fetch(
        new Request(`https://worker.dev${path}`),
        mockEnv,
      );
      expect(response.status).toBe(400);
      expect(fetchMock()).not.toHaveBeenCalled();
      expect(mockEnv.R2_IMAGES_BUCKET.get).not.toHaveBeenCalled();
    },
  );

  // A size-less URL used to serve the uploaded bytes, EXIF and GPS included.
  // It must only ever serve a metadata-stripped variant.
  describe("never serves original bytes", () => {
    it("serves a size-less URL from the stripped 2048x0 variant", async () => {
      routeFetch({ variantOk: true });

      const response = await handleImageRequest(
        new Request("https://worker.dev/mountain-view-1001.jpeg"),
        mockEnv,
      );

      expect(response.status).toBe(200);
      expect(await response.text()).toBe(VARIANT_BYTES);
      expect(fetchedUrls()).toEqual([
        variantUrl("mountain-view-1001", "2048x0"),
      ]);
      expect(r2Keys("get")).toEqual([
        `${CACHE_KEY_PREFIX}/v2/mountain-view-1001/2048x0`,
      ]);
      expect(r2Keys("put")).toEqual([
        `${CACHE_KEY_PREFIX}/v2/mountain-view-1001/2048x0`,
      ]);
    });

    it.each([
      ["/mountain-view-1001.jpeg", "original"],
      ["/mountain-view-1001.jpeg", "2048x0"],
      ["/mountain-view-1001-400x300.jpeg", "400x300"],
    ])(
      "ignores legacy original bytes for %s under the old %s key",
      async (path, oldVariant) => {
        const legacyKey = `${CACHE_KEY_PREFIX}/mountain-view-1001/${oldVariant}`;
        (mockEnv.R2_IMAGES_BUCKET.get as jest.Mock).mockImplementation(
          async (key: string) =>
            key === legacyKey ? { body: ORIGINAL_BYTES } : null,
        );
        routeFetch({ variantOk: true });

        const response = await handleImageRequest(
          new Request(`https://worker.dev${path}`),
          mockEnv,
        );

        expect(response.status).toBe(200);
        expect(response.headers.get("x-r2-cache")).toBe("MISS");
        expect(await response.text()).toBe(VARIANT_BYTES);
        expect(r2Keys("get")).not.toContain(legacyKey);
      },
    );

    // Every branch after a failed variant fetch. The old worker fell back to
    // `/images/v1/<id>/blob` in all of them, for sized URLs too.
    it.each([
      { path: "/mountain-view-1001.jpeg", upload: false, uploadOk: false },
      {
        path: "/mountain-view-1001-400x300.jpeg",
        upload: false,
        uploadOk: false,
      },
      { path: "/mountain-view-1001.jpeg", upload: true, uploadOk: true },
      {
        path: "/mountain-view-1001-400x300.jpeg",
        upload: true,
        uploadOk: true,
      },
      { path: "/mountain-view-1001.jpeg", upload: true, uploadOk: false },
    ])(
      "never fetches the original when the variant fails ($path, upload=$upload, uploadOk=$uploadOk)",
      async ({ path, upload, uploadOk }) => {
        mockEnv.UPLOAD_FROM_SOURCE = upload;
        routeFetch({ variantOk: false, uploadOk });

        const response = await handleImageRequest(
          new Request(`https://worker.dev${path}`),
          mockEnv,
        );

        expect(fetchedUrls().filter((url) => url.endsWith("/blob"))).toEqual(
          [],
        );
        expect(
          fetchedUrls().filter((url) => url.endsWith("/original")),
        ).toEqual([]);
        expect(response.status).not.toBe(200);
        expect(await response.text()).not.toContain(ORIGINAL_BYTES);
        expect(mockEnv.R2_IMAGES_BUCKET.put).not.toHaveBeenCalled();
      },
    );

    it("returns the variant error status when the variant fails and upload from source is off", async () => {
      mockEnv.UPLOAD_FROM_SOURCE = false;
      routeFetch({ variantOk: false });

      const response = await handleImageRequest(
        new Request("https://worker.dev/mountain-view-1001.jpeg"),
        mockEnv,
      );

      expect(response.status).toBe(404);
      expect(await response.text()).toBe(
        "Cloudflare API Error: Failed to fetch image variant",
      );
    });

    it.each([
      [
        "/mountain-view-1001.jpeg",
        "https://mock-public.com/mountain-view-1001.jpeg",
      ],
      [
        "/mountain-view-1001-400x300.jpeg",
        "https://mock-public.com/mountain-view-1001-400x300.jpeg",
      ],
    ])(
      "redirects an upload from source back to the requested URL form (%s)",
      async (path, location) => {
        routeFetch({ variantOk: false, uploadOk: true });

        const response = await handleImageRequest(
          new Request(`https://worker.dev${path}`),
          mockEnv,
        );

        expect(response.status).toBe(302);
        expect(response.headers.get("location")).toBe(location);
        expect(fetchMock()).toHaveBeenCalledTimes(3);
        expect(fetchMock()).toHaveBeenNthCalledWith(
          3,
          "https://api.cloudflare.com/client/v4/accounts/mock-account-id/images/v1",
          expect.objectContaining({ method: "POST" }),
        );
      },
    );
  });

  // #151: image names keep the extension exactly as uploaded (`JPG`, `HEIC`,
  // `heif`, `jfif`), and URLs are built from them as-is. Raw and archive
  // formats (dng/ARW/zip) are not servable images.
  it.each([
    ["before", 365 * 86400 * 1000 - 1, "HIT", "cached image"],
    ["at", 365 * 86400 * 1000, "MISS", VARIANT_BYTES],
  ])(
    "handles an R2 entry %s the one-year expiration boundary",
    async (_when, age, cache, body) => {
      const now = Date.UTC(2026, 11, 1);
      const clock = jest.spyOn(Date, "now").mockReturnValue(now);
      (mockEnv.R2_IMAGES_BUCKET.get as jest.Mock).mockResolvedValue({
        body: "cached image",
        uploaded: new Date(now - age),
        writeHttpMetadata() {},
      });
      routeFetch({ variantOk: true });

      try {
        const response = await worker.fetch(
          new Request("https://worker.dev/expiring.png"),
          mockEnv,
        );

        expect(response.status).toBe(200);
        expect(response.headers.get("x-r2-cache")).toBe(cache);
        expect(await response.text()).toBe(body);
        expect(fetchMock()).toHaveBeenCalledTimes(cache === "MISS" ? 1 : 0);
        expect(mockEnv.R2_IMAGES_BUCKET.put).toHaveBeenCalledTimes(
          cache === "MISS" ? 1 : 0,
        );
      } finally {
        clock.mockRestore();
      }
    },
  );

  describe("extension check", () => {
    it.each(["JPG", "JPEG", "PNG", "HEIC", "heic", "heif", "jfif"])(
      "serves a .%s URL from its variant",
      async (ext) => {
        routeFetch({ variantOk: true });

        const response = await handleImageRequest(
          new Request(`https://worker.dev/forest-trail-1002-200x150.${ext}`),
          mockEnv,
        );

        expect(response.status).toBe(200);
        expect(await response.text()).toBe(VARIANT_BYTES);
        expect(fetchedUrls()).toEqual([
          variantUrl("forest-trail-1002", "200x150"),
        ]);
      },
    );

    it.each(["bmp", "dng", "ARW", "zip"])(
      "rejects a .%s URL without fetching anything",
      async (ext) => {
        routeFetch({ variantOk: true });

        const response = await handleImageRequest(
          new Request(`https://worker.dev/forest-trail-1002-200x150.${ext}`),
          mockEnv,
        );

        expect(response.status).toBe(400);
        expect(await response.text()).toBe("Invalid image extension");
        expect(fetchedUrls()).toEqual([]);
      },
    );

    it("keeps the extension case in the source URL and the redirect", async () => {
      // The source origin may be case-sensitive: `foo.JPG` is not `foo.jpg` there.
      routeFetch({ variantOk: false, uploadOk: true });

      const response = await handleImageRequest(
        new Request("https://worker.dev/forest-trail-1002-200x150.JPG"),
        mockEnv,
      );

      const uploadCall = fetchMock().mock.calls.find(([url]) =>
        String(url).endsWith("/images/v1"),
      );
      expect((uploadCall?.[1]?.body as FormData).get("url")).toBe(
        "https://mock-source.com/forest-trail-1002.JPG",
      );
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(
        "https://mock-public.com/forest-trail-1002-200x150.JPG",
      );
    });
  });

  // robots.txt, DELETE (cache purge) and method handling.
  describe("request routing", () => {
    const cachePurgeToken = "purge-token-fixture";
    const workerFetch = (request: Request) => worker.fetch(request, mockEnv);
    const purge = (path: string) =>
      workerFetch(
        new Request(`https://worker.dev${path}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${cachePurgeToken}` },
        }),
      );
    const bucket = () =>
      mockEnv.R2_IMAGES_BUCKET as unknown as {
        list: jest.Mock;
        delete: jest.Mock;
      };

    beforeAll(() => {
      // Node's Web Crypto lacks this Cloudflare extension.
      Object.defineProperty(crypto.subtle, "timingSafeEqual", {
        configurable: true,
        value: (left: ArrayBuffer, right: ArrayBuffer) => {
          const leftBytes = new Uint8Array(left);
          const rightBytes = new Uint8Array(right);
          return (
            leftBytes.length === rightBytes.length &&
            leftBytes.every((value, index) => value === rightBytes[index])
          );
        },
      });
    });

    afterAll(() => {
      Reflect.deleteProperty(crypto.subtle, "timingSafeEqual");
    });

    beforeEach(() => {
      mockEnv.CACHE_PURGE_TOKEN = cachePurgeToken;
      Object.assign(mockEnv.R2_IMAGES_BUCKET, {
        list: jest.fn(),
        delete: jest.fn(),
      });
      const markers = new Map<string, Record<string, string>>();
      (mockEnv.R2_IMAGES_BUCKET.head as jest.Mock).mockImplementation(
        async (key: string) => {
          const customMetadata = markers.get(key);
          return customMetadata ? { customMetadata } : null;
        },
      );
      (mockEnv.R2_IMAGES_BUCKET.put as jest.Mock).mockImplementation(
        async (key: string, _value: unknown, options?: R2PutOptions) => {
          if (options?.customMetadata?.generation) {
            markers.set(key, options.customMetadata);
          }
        },
      );
    });

    it("answers /robots.txt with an empty 200", async () => {
      const response = await workerFetch(
        new Request("https://worker.dev/robots.txt"),
      );

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
      expect(fetchMock()).not.toHaveBeenCalled();
    });

    it.each(["POST", "DELETE", "HEAD", "OPTIONS"])(
      "rejects %s on /robots.txt",
      async (method) => {
        const response = await workerFetch(
          new Request("https://worker.dev/robots.txt", { method }),
        );

        expect(response.status).toBe(405);
        expect(response.headers.get("Allow")).toBe("GET");
        expect(fetchMock()).not.toHaveBeenCalled();
        expect(bucket().list).not.toHaveBeenCalled();
      },
    );

    it("routes GET through the image handler", async () => {
      routeFetch({ variantOk: true });

      const response = await workerFetch(
        new Request("https://worker.dev/hill-view-200x150.png"),
      );

      expect(response.status).toBe(200);
      expect(await response.text()).toBe(VARIANT_BYTES);
    });

    it.each([
      ["missing authorization", {}],
      ["a malformed bearer header", { Authorization: "Bearer" }],
      ["an incorrect token", { Authorization: "Bearer wrong-token-fixture" }],
    ] as const)(
      "rejects a purge with %s before accessing R2",
      async (_label, headers) => {
        bucket().list.mockResolvedValue({
          objects: [{ key: "cached-variant" }],
          truncated: false,
        });

        const response = await workerFetch(
          new Request("https://worker.dev/hill-view.png", {
            method: "DELETE",
            headers,
          }),
        );

        expect(response.status).toBe(401);
        expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
        expect(mockEnv.R2_IMAGES_BUCKET.head).not.toHaveBeenCalled();
        expect(mockEnv.R2_IMAGES_BUCKET.put).not.toHaveBeenCalled();
        expect(bucket().list).not.toHaveBeenCalled();
        expect(bucket().delete).not.toHaveBeenCalled();
      },
    );

    it("disables purge when the secret is not configured", async () => {
      delete mockEnv.CACHE_PURGE_TOKEN;

      const response = await purge("/hill-view.png");

      expect(response.status).toBe(503);
      expect(bucket().list).not.toHaveBeenCalled();
      expect(bucket().delete).not.toHaveBeenCalled();
    });

    // A client calls DELETE after it replaces an image in Cloudflare Images, so
    // the next GET fetches the new variants instead of a year-old R2 copy.
    it("deletes every cached variant of an image across list pages", async () => {
      bucket()
        .list.mockResolvedValueOnce({
          objects: [
            { key: `${CACHE_KEY_PREFIX}/v2/hill-view/200x150` },
            { key: `${CACHE_KEY_PREFIX}/v2/hill-view/2048x0` },
          ],
          truncated: true,
          cursor: "page-2",
        })
        .mockResolvedValueOnce({
          objects: [{ key: `${CACHE_KEY_PREFIX}/v2/hill-view/original` }],
          truncated: false,
        });

      const response = await purge("/hill-view.png");

      expect(response.status).toBe(200);
      expect(await response.text()).toBe("All variants deleted successfully");
      // Trailing slash: `hill-view/` must not also match `hill-view-south/`.
      expect(bucket().list.mock.calls).toEqual([
        [{ prefix: `${CACHE_KEY_PREFIX}/v2/hill-view/` }],
        [{ prefix: `${CACHE_KEY_PREFIX}/v2/hill-view/`, cursor: "page-2" }],
      ]);
      expect(bucket().delete.mock.calls).toEqual([
        [
          [
            `${CACHE_KEY_PREFIX}/v2/hill-view/200x150`,
            `${CACHE_KEY_PREFIX}/v2/hill-view/2048x0`,
          ],
        ],
        [[`${CACHE_KEY_PREFIX}/v2/hill-view/original`]],
      ]);
      expect(fetchMock()).not.toHaveBeenCalled();
    });

    it("clears all variants when the DELETE names a sized URL, and skips an empty delete", async () => {
      bucket().list.mockResolvedValueOnce({ objects: [], truncated: false });

      const response = await purge("/hill-view-200x150.png");

      expect(response.status).toBe(200);
      expect(bucket().list.mock.calls).toEqual([
        [{ prefix: `${CACHE_KEY_PREFIX}/v2/hill-view/` }],
      ]);
      expect(bucket().delete).not.toHaveBeenCalled();
    });

    it("can clean up retired variants on retry after R2 fails to delete them", async () => {
      const oldKey = `${CACHE_KEY_PREFIX}/v2/ridge/2048x0`;
      bucket().list.mockImplementation(async ({ prefix }) => ({
        objects: oldKey.startsWith(prefix) ? [{ key: oldKey }] : [],
        truncated: false,
      }));
      bucket().delete.mockRejectedValueOnce(new Error("R2 delete unavailable"));

      expect((await purge("/ridge.png")).status).toBe(500);
      expect((await purge("/ridge.png")).status).toBe(200);
      expect(bucket().delete.mock.calls).toEqual([[[oldKey]], [[oldKey]]]);
    });

    it("keeps variants filled after a concurrent purge published a newer generation", async () => {
      const activeGeneration = "8c8fdb07-6ef7-4af4-9c51-80356610c506";
      const previousGeneration = "82e71315-d19f-4225-b0a2-88fa6ae2cc05";
      const prefix = `${CACHE_KEY_PREFIX}/v2/ridge/`;
      const activeKey = `${prefix}${activeGeneration}/2048x0`;
      const retiredKey = `${prefix}${previousGeneration}/2048x0`;
      bucket().list.mockImplementationOnce(async () => {
        (mockEnv.R2_IMAGES_BUCKET.head as jest.Mock).mockResolvedValueOnce({
          customMetadata: { generation: activeGeneration },
        });
        return {
          objects: [{ key: retiredKey }, { key: activeKey }],
          truncated: false,
        };
      });

      expect((await purge("/ridge.png")).status).toBe(200);
      expect(bucket().delete.mock.calls).toEqual([[[retiredKey]]]);
    });

    it("does not serve a cache fill that finishes after a successful purge", async () => {
      const objects = new Map<
        string,
        { body: string; customMetadata?: Record<string, string> }
      >();
      Object.assign(mockEnv.R2_IMAGES_BUCKET, {
        head: jest.fn(async (key: string) => objects.get(key) ?? null),
        get: jest.fn(async (key: string) => {
          const value = objects.get(key);
          return value
            ? { ...value, uploaded: new Date(), writeHttpMetadata() {} }
            : null;
        }),
        put: jest.fn(
          async (
            key: string,
            value: ArrayBuffer | string,
            options?: R2PutOptions,
          ) => {
            const body =
              typeof value === "string"
                ? value
                : new TextDecoder().decode(value);
            objects.set(key, { body, customMetadata: options?.customMetadata });
            return { key };
          },
        ),
        list: jest.fn().mockResolvedValue({ objects: [], truncated: false }),
      });

      let finishDelivery!: (response: Response) => void;
      const oldVariant = new Promise<Response>((resolve) => {
        finishDelivery = resolve;
      });
      let signalStart!: () => void;
      const deliveryStarted = new Promise<void>((resolve) => {
        signalStart = resolve;
      });
      fetchMock()
        .mockImplementationOnce(() => {
          signalStart();
          return oldVariant;
        })
        .mockResolvedValueOnce(new Response("new variant"));

      const request = () => new Request("https://worker.dev/ridge.png");
      const pending = workerFetch(request());
      await deliveryStarted;
      try {
        expect((await purge("/ridge.png")).status).toBe(200);
      } finally {
        finishDelivery(new Response("old variant"));
        await pending;
      }

      const refreshed = await workerFetch(request());
      expect(await refreshed.text()).toBe("new variant");
      expect(refreshed.headers.get("x-r2-cache")).toBe("MISS");
      const cached = await workerFetch(request());
      expect(await cached.text()).toBe("new variant");
      expect(cached.headers.get("x-r2-cache")).toBe("HIT");
      expect(fetchMock()).toHaveBeenCalledTimes(2);
    });

    it("purges a nested path without touching its former flattened cache prefix", async () => {
      routeFetch({ variantOk: true });
      const response = await workerFetch(
        new Request("https://worker.dev/north/ridge-200x150.png"),
      );
      expect(response.status).toBe(200);
      const [writtenKey] = r2Keys("put");
      const nestedPrefix = writtenKey.replace(/200x150$/, "");

      bucket().list.mockResolvedValueOnce({
        objects: [{ key: writtenKey }],
        truncated: false,
      });
      const deleted = await purge("/north/ridge.png");

      expect(deleted.status).toBe(200);
      expect(bucket().list).toHaveBeenCalledWith({ prefix: nestedPrefix });
      expect(nestedPrefix).not.toBe(`${CACHE_KEY_PREFIX}/v2/north-ridge/`);
      expect(bucket().delete).toHaveBeenCalledWith([writtenKey]);
    });

    it("purges the same cache entry on the public path and leaves that path intact on other hosts", async () => {
      mockEnv.LIVE_PUBLIC_DOMAIN = "https://mock-public.com/images";
      routeFetch({ variantOk: true });
      await workerFetch(new Request("https://worker.dev/images/ridge.png"));
      await workerFetch(
        new Request("https://mock-public.com/images/ridge.png"),
      );
      await workerFetch(
        new Request("https://mock-public.com/images-old/ridge.png"),
      );

      expect(fetchedUrls()[1]).toBe(variantUrl("ridge", "2048x0"));
      expect(fetchedUrls()[0]).not.toBe(fetchedUrls()[1]);
      expect(fetchedUrls()[2]).not.toBe(fetchedUrls()[1]);
      const key = `${CACHE_KEY_PREFIX}/v2/ridge/2048x0`;
      bucket().list.mockResolvedValueOnce({
        objects: [{ key }],
        truncated: false,
      });

      const response = await workerFetch(
        new Request("https://mock-public.com/images/ridge.png", {
          method: "DELETE",
          headers: { Authorization: `Bearer ${cachePurgeToken}` },
        }),
      );

      expect(response.status).toBe(200);
      expect(bucket().list).toHaveBeenCalledWith(
        expect.objectContaining({ prefix: `${CACHE_KEY_PREFIX}/v2/ridge/` }),
      );
      expect(bucket().delete).toHaveBeenCalledWith([key]);
    });

    it("rejects a DELETE without a parsable image URL", async () => {
      const response = await purge("/");

      expect(response.status).toBe(400);
      expect(await response.text()).toBe("Invalid image URL");
      expect(bucket().list).not.toHaveBeenCalled();
    });

    it("returns 500 and logs the image and cache prefix when R2 fails during a DELETE", async () => {
      bucket().list.mockRejectedValueOnce(new Error("R2 unavailable"));

      const response = await purge("/hill-view.png");

      expect(response.status).toBe(500);
      expect(console.error).toHaveBeenCalledWith(
        "Error deleting variants:",
        expect.objectContaining({
          imageId: "hill-view",
          cachePrefix: CACHE_KEY_PREFIX,
        }),
      );
    });

    it.each(["POST", "PUT", "PATCH"])(
      "rejects %s with 405 and names the allowed methods",
      async (method) => {
        const response = await workerFetch(
          new Request("https://worker.dev/hill-view.png", { method }),
        );

        expect(response.status).toBe(405);
        expect(response.headers.get("Allow")).toBe("GET, DELETE");
        expect(bucket().list).not.toHaveBeenCalled();
      },
    );
  });

  describe("rate limiting binding", () => {
    const requestWithIp = () =>
      new Request("https://worker.dev/hill-view-200x150.png", {
        headers: { "CF-Connecting-IP": "203.0.113.7" },
      });

    it("serves without a rate limiting binding when rate limiting is off", async () => {
      routeFetch({ variantOk: true });

      const response = await handleImageRequest(requestWithIp(), mockEnv);

      expect(response.status).toBe(200);
    });

    it("fails loudly when rate limiting is on but no rate limiting binding exists", async () => {
      mockEnv.RATELIMIT_ENABLED = true;
      routeFetch({ variantOk: true });

      const response = await handleImageRequest(requestWithIp(), mockEnv);

      expect(response.status).toBe(500);
      expect(fetchMock()).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(
        "Error processing request:",
        expect.objectContaining({
          message:
            "RATELIMIT_ENABLED is true but no RATE_LIMITER binding is configured",
        }),
      );
    });

    it("allows an image burst below the limit and returns 429 when the binding denies the next request", async () => {
      const limit = jest
        .fn()
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValueOnce({ success: false });
      mockEnv.RATELIMIT_ENABLED = true;
      mockEnv.RATE_LIMITER = { limit };
      routeFetch({ variantOk: true });

      const allowed = await Promise.all([
        worker.fetch(requestWithIp(), mockEnv),
        worker.fetch(requestWithIp(), mockEnv),
      ]);
      const denied = await worker.fetch(requestWithIp(), mockEnv);

      expect(allowed.map((response) => response.status)).toEqual([200, 200]);
      expect(denied.status).toBe(429);
      expect(limit.mock.calls).toEqual([
        [{ key: "mock-cache-key-prefix:203.0.113.7" }],
        [{ key: "mock-cache-key-prefix:203.0.113.7" }],
        [{ key: "mock-cache-key-prefix:203.0.113.7" }],
      ]);
      expect(fetchMock()).toHaveBeenCalledTimes(2);
    });
  });
});
