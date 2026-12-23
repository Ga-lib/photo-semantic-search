import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";

const PASSWORD = "correct-horse-battery";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const VECTOR = Array(768).fill(0.1);
const ID = "8200000000000-00000000-0000-4000-8000-000000000000";

class FakeKV {
  items = new Map();
  async put(key, value, { metadata }) { this.items.set(key, { value, metadata }); }
  async delete(key) { this.items.delete(key); }
  async getWithMetadata(key) { return this.items.get(key) || { value: null, metadata: null }; }
  async list({ prefix, limit, cursor }) {
    const start = Number(cursor || 0);
    const names = [...this.items.keys()].filter((key) => key.startsWith(prefix)).sort();
    const keys = names.slice(start, start + limit).map((name) => ({ name, metadata: this.items.get(name).metadata }));
    return { keys, list_complete: start + limit >= names.length, cursor: String(start + limit) };
  }
}

let env;
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  env = {
    APP_PASSWORD: PASSWORD,
    PHOTOS: new FakeKV(),
    AI: { run: vi.fn(async () => ({ data: [{ embedding: VECTOR }] })) },
    VECTORS: {
      upsert: vi.fn(async () => {}),
      deleteByIds: vi.fn(async () => {}),
      query: vi.fn(async () => ({ matches: [{ id: ID, score: 0.7, metadata: { name: "beach.jpg" } }] })),
    },
  };
});

async function call(path, options = {}) {
  const headers = { "X-App-Password": PASSWORD, ...options.headers };
  const response = await worker.fetch(new Request(`https://photos.test${path}`, { ...options, headers }), env);
  const isJson = response.headers.get("Content-Type")?.includes("json");
  return { status: response.status, headers: response.headers, body: isJson ? await response.json() : response };
}

function upload({ photo = JPEG, preview = JPEG, name = "beach.jpg", type = "image/jpeg" } = {}) {
  const form = new FormData();
  if (photo) form.append("photo", new File([photo], "p", { type }));
  if (preview) form.append("preview", new File([preview], "t", { type }));
  form.append("name", name);
  return call("/api/photos", { method: "POST", body: form });
}

const search = (body) => call("/api/search", { method: "POST", body: JSON.stringify(body) });

describe("access", () => {
  it("shows public health without secrets", async () => {
    const { status, body } = await call("/health", { headers: { "X-App-Password": "" } });
    expect([status, body]).toEqual([200, { status: "ok", service: "photomind", configured: true }]);
    env.APP_PASSWORD = "short";
    expect((await call("/health")).body.configured).toBe(false);
  });

  it.each([
    ["GET", "/api/photos"], ["POST", "/api/photos"], ["POST", "/api/search"],
    ["GET", `/api/photos/${ID}/photo`], ["DELETE", `/api/photos/${ID}`], ["GET", "/api/unknown"],
  ])("rejects %s %s without the right password", async (method, path) => {
    for (const password of ["", "wrong", `${PASSWORD}x`]) {
      expect((await call(path, { method, headers: { "X-App-Password": password } })).status).toBe(401);
    }
  });

  it("stays locked when the password is missing or too short", async () => {
    for (const value of [undefined, "", "short"]) {
      env.APP_PASSWORD = value;
      expect((await call("/api/photos", { headers: { "X-App-Password": value || "" } })).status).toBe(503);
    }
  });

  it("limits requests per address before it checks the password", async () => {
    env.LIMITER = { limit: vi.fn(async () => ({ success: false })) };
    expect((await call("/api/photos", { headers: { "CF-Connecting-IP": "203.0.113.5" } })).status).toBe(429);
    expect(env.LIMITER.limit).toHaveBeenCalledWith({ key: "203.0.113.5" });
  });

  it("does not allow other websites to read the API", async () => {
    const { headers } = await call("/api/photos", { headers: { Origin: "https://evil.test" } });
    expect(headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});

describe("upload", () => {
  it("stores the photo, a preview and the vector", async () => {
    const { status, body } = await upload({ name: " be\nach.jpg " });
    expect(status).toBe(201);
    expect(body.name).toBe("beach.jpg");
    expect([...env.PHOTOS.items.keys()]).toEqual([`photo/${body.id}`, `thumb/${body.id}`]);
    expect(env.VECTORS.upsert.mock.calls[0][0][0]).toMatchObject({ id: body.id, values: VECTOR });
    expect(body.id.length).toBeLessThanOrEqual(64);
    const [model, input] = env.AI.run.mock.calls[0];
    expect(model).toBe("@cf/google/embeddinggemma-2");
    expect(input.messages[0][0].content[0].image_url.url).toBe(`data:image/jpeg;base64,${Buffer.from(JPEG).toString("base64")}`);
  });

  it.each([
    ["png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    ["webp", [...Buffer.from("RIFF0000WEBP")]],
  ])("accepts %s", async (kind, bytes) => {
    const { body } = await upload({ photo: new Uint8Array(bytes) });
    expect(env.PHOTOS.items.get(`photo/${body.id}`).metadata.type).toBe(`image/${kind}`);
  });

  it("trusts the file content, not its label", async () => {
    const html = new TextEncoder().encode("<script>alert(1)</script>");
    expect((await upload({ photo: html })).status).toBe(415);
    expect(env.PHOTOS.items.size).toBe(0);
  });

  it("rejects missing, large and unreadable files", async () => {
    expect((await upload({ photo: null })).status).toBe(400);
    expect((await upload({ preview: new Uint8Array(500_000).fill(255) })).status).toBe(413);
    expect((await call("/api/photos", { method: "POST", body: "text" })).status).toBe(400);
    expect((await call("/api/photos", { method: "POST", body: "x", headers: { "Content-Length": "9000000" } })).status).toBe(413);
  });

  it("removes the files when indexing fails", async () => {
    env.VECTORS.upsert.mockRejectedValue(new Error("internal detail"));
    const { status, body } = await upload();
    expect(status).toBe(503);
    expect(body.error).not.toContain("internal detail");
    expect(env.PHOTOS.items.size).toBe(0);
  });

  it("stores nothing when the model fails", async () => {
    env.AI.run.mockRejectedValueOnce(new Error("quota"));
    expect((await upload()).status).toBe(503);
    env.AI.run.mockResolvedValueOnce({ data: [{ embedding: [1, 2] }] });
    expect((await upload()).status).toBe(502);
    expect(env.PHOTOS.items.size).toBe(0);
  });
});

describe("library", () => {
  it("lists the newest photos first, in pages", async () => {
    vi.useFakeTimers();
    for (let i = 0; i < 30; i += 1) {
      vi.setSystemTime(1_800_000_000_000 + i * 1000);
      await upload({ name: `${i}.jpg` });
    }
    vi.useRealTimers();
    const first = (await call("/api/photos")).body;
    expect(first.photos).toHaveLength(24);
    expect(first.photos[0].name).toBe("29.jpg");
    const second = (await call(`/api/photos?cursor=${first.cursor}`)).body;
    expect(second.photos.at(-1).name).toBe("0.jpg");
    expect(second.cursor).toBeNull();
  });

  it("serves images privately", async () => {
    const { id } = (await upload()).body;
    const { status, headers, body } = await call(`/api/photos/${id}/photo`);
    expect(status).toBe(200);
    expect(new Uint8Array(await body.arrayBuffer())).toEqual(JPEG);
    expect(headers.get("Content-Type")).toBe("image/jpeg");
    expect(headers.get("Cache-Control")).toContain("private");
    expect(headers.get("Vary")).toBe("X-App-Password");
  });

  it("deletes the vector and both files", async () => {
    const { id } = (await upload()).body;
    expect((await call(`/api/photos/${id}`, { method: "DELETE" })).status).toBe(200);
    expect(env.VECTORS.deleteByIds).toHaveBeenCalledWith([id]);
    expect(env.PHOTOS.items.size).toBe(0);
    expect((await call(`/api/photos/${id}/thumb`)).status).toBe(404);
  });

  it("rejects invalid ids and methods", async () => {
    for (const path of ["/api/photos/abc", "/api/photos/..%2Fx/photo", `/api/photos/${ID}`, `/api/photos/${ID}/raw`]) {
      expect((await call(path)).status).toBe(404);
    }
  });
});

describe("search", () => {
  it("embeds the query with the search prefix and returns matches", async () => {
    const { body } = await search({ query: " a beach ", limit: 500 });
    expect(body.photos).toEqual([{ id: ID, score: 0.7, name: "beach.jpg" }]);
    expect(env.AI.run.mock.calls[0][1]).toEqual({ input: "task: search result | query: a beach" });
    expect(env.VECTORS.query.mock.calls[0][1]).toEqual({ topK: 48, returnMetadata: "all" });
  });

  it("rejects empty, long and malformed queries", async () => {
    for (const body of [{}, { query: " " }, { query: "x".repeat(301) }, { query: 5 }, null]) {
      expect((await search(body)).status).toBe(400);
    }
    expect((await call("/api/search", { method: "POST", body: "{" })).status).toBe(400);
  });

  it("hides internal errors", async () => {
    env.VECTORS.query.mockRejectedValue(new Error("internal detail"));
    expect(await search({ query: "x" })).toMatchObject({ status: 500, body: { error: "Something went wrong. Try again." } });
  });
});

describe("demo", () => {
  const open = (path, options = {}) => call(`/api/demo${path}`, { ...options, headers: { "X-App-Password": "" } });

  beforeEach(async () => {
    env.DEMO_PHOTOS = new FakeKV();
    env.DEMO_VECTORS = { query: vi.fn(async () => ({ matches: [{ id: ID, score: 0.5, metadata: { name: "Lion" } }] })) };
    for (const size of ["photo", "thumb"]) {
      await env.DEMO_PHOTOS.put(`${size}/${ID}`, JPEG, { metadata: { name: "Lion", type: "image/jpeg" } });
    }
  });

  it("shows only the sample photos, without a password", async () => {
    const { body: secret } = await upload({ name: "private.jpg" });
    expect((await open("/photos")).body.photos.map(({ name }) => name)).toEqual(["Lion"]);
    expect((await open("/search", { method: "POST", body: '{"query":"cat"}' })).body.photos[0].name).toBe("Lion");
    expect(env.VECTORS.query).not.toHaveBeenCalled();
    expect((await open(`/photos/${ID}/photo`)).status).toBe(200);
    expect((await open(`/photos/${secret.id}/photo`)).status).toBe(404);
  });

  it.each([
    ["POST", "/photos"], ["DELETE", `/photos/${ID}`], ["DELETE", `/photos/${ID}/photo`], ["GET", "/../photos"],
    ["GET", "/photos/..%2F..%2Fphotos/photo"], ["GET", "/search"],
  ])("cannot change or escape the demo with %s %s", async (method, path) => {
    expect([401, 404]).toContain((await open(path, { method })).status);
    expect(env.DEMO_PHOTOS.items.size).toBe(2);
  });

  it("limits searches for all visitors together", async () => {
    env.DEMO_LIMITER = { limit: vi.fn(async () => ({ success: false })) };
    expect((await open("/search", { method: "POST", body: '{"query":"cat"}' })).status).toBe(429);
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("is off when it has no storage of its own", async () => {
    delete env.DEMO_PHOTOS;
    expect((await open("/photos")).status).toBe(404);
  });
});
