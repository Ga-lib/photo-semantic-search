import { describe, expect, it } from "vitest";
import worker from "../src/index.js";

describe("PhotoMind Worker", () => {
  it("exposes a public health endpoint", async () => {
    const response = await worker.fetch(new Request("https://example.test/health"), {});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok", service: "photomind" });
  });

  it("answers preflight requests", async () => {
    const response = await worker.fetch(new Request("https://example.test/api/search", {
      method: "OPTIONS",
    }), {});
    expect(response.status).toBe(200);
  });

  it("rejects unauthenticated API calls", async () => {
    const response = await worker.fetch(new Request("https://example.test/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "sunset" }),
    }), {});
    expect(response.status).toBe(401);
  });
});
