/** PhotoMind API: private photo storage in KV and search by meaning with Vectorize. */

const MODEL = "@cf/google/embeddinggemma-2";
const DIMENSIONS = 768;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 400 * 1024;
const MIN_PASSWORD_LENGTH = 12;
const PAGE_SIZE = 24;
const MAX_RESULTS = 48;
const NEWEST = 9999999999999;
const PHOTO_ID = /^\d{13}-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** An error whose message is safe to show to the user. */
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

const digest = (text) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));

async function samePassword(supplied, expected) {
  // Hashing first makes both sides the same length, so timing reveals nothing.
  const [a, b] = (await Promise.all([digest(supplied), digest(expected)])).map((hash) => new Uint8Array(hash));
  return a.reduce((difference, byte, i) => difference | (byte ^ b[i]), 0) === 0;
}

async function limitRequests(request, env) {
  const key = request.headers.get("CF-Connecting-IP") || "unknown";
  if (env.LIMITER && !(await env.LIMITER.limit({ key })).success) {
    throw new ApiError(429, "Too many requests. Wait a minute.");
  }
}

async function authorize(request, env) {
  const expected = env.APP_PASSWORD || "";
  if (!expected) throw new ApiError(503, "APP_PASSWORD is not configured on the server.");
  if (expected.length < MIN_PASSWORD_LENGTH) {
    throw new ApiError(503, `APP_PASSWORD must have at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  if (!(await samePassword(request.headers.get("X-App-Password") || "", expected))) {
    throw new ApiError(401, "Wrong app password.");
  }
}

/** Detect the type from the first bytes, because the browser's label can be wrong. */
function imageType(bytes) {
  const startsWith = (...signature) => signature.every((value, i) => bytes[i] === value);
  if (startsWith(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  const text = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  return null;
}

async function readImage(form, field, maxBytes) {
  const file = form.get(field);
  if (!file || typeof file === "string") throw new ApiError(400, "Choose an image.");
  if (file.size > maxBytes) throw new ApiError(413, "The image is too large.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = imageType(bytes);
  if (!type) throw new ApiError(415, "Use a JPG, PNG or WebP image.");
  return { bytes, type };
}

function toBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function embed(env, input) {
  let result;
  try {
    result = await env.AI.run(MODEL, input);
  } catch (error) {
    console.error("Embedding failed", error);
    throw new ApiError(503, "Image search is not available. The free daily AI allowance may be used up.");
  }
  const vector = result?.data?.[0]?.embedding;
  if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
    throw new ApiError(502, "The search model returned an unexpected answer.");
  }
  return vector;
}

const embedImage = (env, { bytes, type }) => embed(env, {
  messages: [[{
    role: "user",
    content: [{ type: "image_url", image_url: { url: `data:${type};base64,${toBase64(bytes)}` } }],
  }]],
});

const embedQuery = (env, query) => embed(env, { input: `task: search result | query: ${query}` });

const deleteFiles = (env, id) => Promise.all([env.PHOTOS.delete(`photo/${id}`), env.PHOTOS.delete(`thumb/${id}`)]);

async function uploadPhoto(request, env) {
  if (Number(request.headers.get("Content-Length")) > MAX_PHOTO_BYTES + MAX_PREVIEW_BYTES + 10_000) {
    throw new ApiError(413, "The image is too large.");
  }
  let form;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "The upload could not be read.");
  }
  const photo = await readImage(form, "photo", MAX_PHOTO_BYTES);
  // A small preview is enough for the model and keeps the work inside the free CPU limit.
  const preview = await readImage(form, "preview", MAX_PREVIEW_BYTES);
  const name = String(form.get("name") || "").replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 120) || "Photo";
  const vector = await embedImage(env, preview);

  // KV lists keys in order, so counting down puts the newest photo first.
  const now = Date.now();
  const id = `${String(NEWEST - now).padStart(13, "0")}-${crypto.randomUUID()}`;
  const metadata = { name, uploadedAt: new Date(now).toISOString() };
  try {
    await env.PHOTOS.put(`photo/${id}`, photo.bytes, { metadata: { type: photo.type } });
    await env.PHOTOS.put(`thumb/${id}`, preview.bytes, { metadata: { ...metadata, type: preview.type } });
    await env.VECTORS.upsert([{ id, values: vector, metadata }]);
  } catch (error) {
    console.error("Saving failed", error);
    await deleteFiles(env, id).catch(() => {});
    throw new ApiError(503, "The photo could not be saved. A free daily limit may be used up.");
  }
  return json({ id, ...metadata }, 201);
}

async function listPhotos(url, env) {
  const cursor = url.searchParams.get("cursor") || undefined;
  const page = await env.PHOTOS.list({ prefix: "thumb/", limit: PAGE_SIZE, cursor });
  return json({
    photos: page.keys.map(({ name, metadata }) => ({
      id: name.slice("thumb/".length), name: metadata?.name || "Photo", uploadedAt: metadata?.uploadedAt,
    })),
    cursor: page.list_complete ? null : page.cursor,
  });
}

async function searchPhotos(request, env) {
  const body = await request.json().catch(() => null);
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (!query || query.length > 300) throw new ApiError(400, "Describe the photo in 1 to 300 characters.");
  const limit = Math.min(Math.max(Math.trunc(Number(body.limit)) || 12, 1), MAX_RESULTS);
  const vector = await embedQuery(env, query);
  const { matches = [] } = await env.VECTORS.query(vector, { topK: limit, returnMetadata: "all" });
  return json({
    photos: matches.map(({ id, score, metadata }) => ({
      id, score, name: metadata?.name || "Photo", uploadedAt: metadata?.uploadedAt,
    })),
  });
}

async function sendImage(env, key) {
  const { value, metadata } = await env.PHOTOS.getWithMetadata(key, { type: "stream" });
  if (!value) throw new ApiError(404, "Photo not found.");
  return new Response(value, {
    headers: {
      "Content-Type": metadata?.type || "application/octet-stream",
      "Cache-Control": "private, max-age=86400, immutable",
      "Vary": "X-App-Password",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

async function deletePhoto(env, id) {
  // Remove the vector first, so a half-finished delete never shows up in search.
  await env.VECTORS.deleteByIds([id]);
  await deleteFiles(env, id);
  return json({ deleted: id });
}

/** The demo needs no password. It only gets its own storage, so it cannot reach the private photos. */
async function routeDemo(request, env, path) {
  if (!env.DEMO_PHOTOS || !env.DEMO_VECTORS) throw new ApiError(404, "The demo is not available.");
  const demo = { AI: env.AI, PHOTOS: env.DEMO_PHOTOS, VECTORS: env.DEMO_VECTORS };
  if (path === "/photos" && request.method === "GET") return listPhotos(new URL(request.url), demo);
  if (path === "/search" && request.method === "POST") {
    // All visitors share this limit, because every search uses the free AI allowance.
    if (env.DEMO_LIMITER && !(await env.DEMO_LIMITER.limit({ key: "search" })).success) {
      throw new ApiError(429, "The demo is busy. Try again in a minute.");
    }
    return searchPhotos(request, demo);
  }
  const [, id, size] = path.match(/^\/photos\/([^/]+)\/(photo|thumb)$/) || [];
  if (id && PHOTO_ID.test(id) && request.method === "GET") return sendImage(demo, `${size}/${id}`);
  throw new ApiError(404, "Not found.");
}

async function route(request, env) {
  const url = new URL(request.url);
  const { method } = request;
  const path = url.pathname;
  if (path === "/health") {
    return json({
      status: "ok", service: "photomind", configured: (env.APP_PASSWORD || "").length >= MIN_PASSWORD_LENGTH,
    });
  }
  await limitRequests(request, env);
  if (path.startsWith("/api/demo/")) return routeDemo(request, env, path.slice("/api/demo".length));
  await authorize(request, env);
  if (path === "/api/photos" && method === "GET") return listPhotos(url, env);
  if (path === "/api/photos" && method === "POST") return uploadPhoto(request, env);
  if (path === "/api/search" && method === "POST") return searchPhotos(request, env);

  const [, id, size] = path.match(/^\/api\/photos\/([^/]+)(?:\/(photo|thumb))?$/) || [];
  if (id && PHOTO_ID.test(id)) {
    if (size && method === "GET") return sendImage(env, `${size}/${id}`);
    if (!size && method === "DELETE") return deletePhoto(env, id);
  }
  throw new ApiError(404, "Not found.");
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof ApiError) return json({ error: error.message }, error.status);
      console.error(error);
      return json({ error: "Something went wrong. Try again." }, 500);
    }
  },
};
