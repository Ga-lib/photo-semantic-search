/**
 * One-off Worker that fills the demo library. See "Demo library" in the README.
 * It only writes to the demo storage. Opening it twice writes the same photos again.
 */
const SOURCE = "https://raw.githubusercontent.com/Ga-lib/photo-semantic-search/main/demo";
const MODEL = "@cf/google/embeddinggemma-2";
const BATCH = 6; // Free Workers may make 50 requests per call.

async function download(path) {
  const response = await fetch(`${SOURCE}/${path}`);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response;
}

async function add({ id, file, name }, env) {
  const [photo, preview] = await Promise.all([`photos/${file}.jpg`, `photos/${file}-preview.jpg`]
    .map(async (path) => new Uint8Array(await (await download(path)).arrayBuffer())));
  const url = `data:image/jpeg;base64,${btoa(Array.from(preview, (byte) => String.fromCharCode(byte)).join(""))}`;
  const result = await env.AI.run(MODEL, {
    messages: [[{ role: "user", content: [{ type: "image_url", image_url: { url } }] }]],
  });
  const metadata = { name };
  await env.DEMO_PHOTOS.put(`photo/${id}`, photo, { metadata: { type: "image/jpeg" } });
  await env.DEMO_PHOTOS.put(`thumb/${id}`, preview, { metadata: { ...metadata, type: "image/jpeg" } });
  return { id, values: result.data[0].embedding, metadata };
}

export default {
  async fetch(request, env) {
    const batch = Number(new URL(request.url).searchParams.get("batch")) || 0;
    const photos = (await (await download("photos.json")).json()).slice(batch * BATCH, (batch + 1) * BATCH);
    const vectors = [];
    for (const photo of photos) vectors.push(await add(photo, env));
    if (vectors.length) await env.DEMO_VECTORS.upsert(vectors);
    return Response.json({ batch, added: photos.map(({ name }) => name) });
  },
};
