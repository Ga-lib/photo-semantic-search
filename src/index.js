const MODEL = "@cf/google/embeddinggemma-2";
const MAX_BYTES = 5 * 1024 * 1024;
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type,Cf-Access-Jwt-Assertion" };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...cors } });
}
function b64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}
async function authorized(request, env) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return false;
  const [head, body, sig] = token.split(".");
  if (!head || !body || !sig) return false;
  try {
    const decode = value => {
      const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
      return atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
    };
    const header = JSON.parse(decode(head));
    const claims = JSON.parse(decode(body));
    const issuer = env.ACCESS_TEAM_DOMAIN.replace(/\/$/, "");
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (header.alg !== "RS256" || claims.iss !== issuer ||
        !audiences.includes(env.ACCESS_AUD) || claims.exp * 1000 < Date.now() ||
        (claims.nbf && claims.nbf * 1000 > Date.now())) return false;
    const jwks = await fetch(issuer + "/cdn-cgi/access/certs").then(r => r.json());
    const jwk = jwks.keys.find(k => k.kid === header.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const data = new TextEncoder().encode(head + "." + body);
    const signature = Uint8Array.from(atob(sig.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, data);
  } catch { return false; }
}
async function embedImage(env, dataUri) {
  const result = await env.AI.run(MODEL, { messages: [[{ role: "user", content: [{ type: "image_url", image_url: { url: dataUri } }] }]] });
  return result.data[0].embedding;
}
async function embedText(env, query) {
  const result = await env.AI.run(MODEL, { messages: [[{ role: "user", content: "task: search result | query: " + query.slice(0, 500) }]] });
  return result.data[0].embedding;
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const url = new URL(request.url);
    if (url.pathname === "/health") return json({ status: "ok", service: "photomind" });
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/image/")) {
      if (!(await authorized(request, env))) return json({ error: "Sign in through the configured Cloudflare Access application." }, 401);
    }
    try {
      if (url.pathname === "/api/upload" && request.method === "POST") {
        const form = await request.formData();
        const file = form.get("photo");
        if (!file || typeof file.arrayBuffer !== "function") return json({ error: "Choose an image." }, 400);
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > MAX_BYTES) return json({ error: "Use JPG, PNG, or WebP up to 5 MB." }, 400);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const id = crypto.randomUUID();
        const key = "photos/" + id;
        if (!env.AI || !env.PHOTOS || !env.VECTORS) return json({ error: "Cloudflare AI, R2, or Vectorize binding is missing." }, 503);
        const vector = await embedImage(env, "data:" + file.type + ";base64," + b64(bytes));
        if (!Array.isArray(vector) || vector.length !== 768) throw new Error("Embedding model returned an unexpected vector.");
        await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: file.type } });
        try {
          await env.VECTORS.upsert([{ id, values: vector, metadata: { key, name: file.name.slice(0, 180), type: file.type, uploadedAt: new Date().toISOString() } }]);
        } catch (error) {
          await env.PHOTOS.delete(key);
          throw error;
        }
        return json({ id, name: file.name, message: "Photo indexed successfully." }, 201);
      }
      if (url.pathname === "/api/search" && request.method === "POST") {
        const body = await request.json();
        const query = String(body.query || "").trim();
        if (!query || query.length > 500) return json({ error: "Enter a search description (1–500 characters)." }, 400);
        if (!env.AI || !env.VECTORS) return json({ error: "Cloudflare AI or Vectorize binding is missing." }, 503);
        const vector = await embedText(env, query);
        if (!Array.isArray(vector) || vector.length !== 768) throw new Error("Embedding model returned an unexpected vector.");
        const result = await env.VECTORS.query(vector, { topK: Math.min(Math.max(Number(body.limit) || 12, 1), 30), returnMetadata: "all" });
        return json({ results: (result.matches || []).map(m => ({ id: m.id, score: m.score, name: m.metadata?.name || "Photo" })) });
      }
      if (url.pathname.startsWith("/image/") && request.method === "GET") {
        const id = url.pathname.split("/").pop();
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "Invalid photo id." }, 400);
        const result = await env.PHOTOS.get("photos/" + id);
        if (!result) return json({ error: "Photo not found." }, 404);
        return new Response(result.body, { headers: { "Content-Type": result.httpMetadata?.contentType || "application/octet-stream", "Cache-Control": "private, max-age=300", ...cors } });
      }
      return json({ error: "Not found." }, 404);
    } catch (error) {
      return json({ error: error.message || "Request failed." }, 500);
    }
  }
};