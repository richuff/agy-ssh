import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createHash } from "node:crypto";
const source = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
const CHUNK = 1024 * 1024, RAW_CHUNK = CHUNK * 3 / 4;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function payload(size) { const data = Buffer.alloc(size); for (let i = 0; i < size; i++) data[i] = i % 256; return data; }
function harness(native, scheduler = true, response) {
  const counts = { native: [], legacy: [], yields: 0, timerYields: 0, clicks: 0 }, blobs = [], toasts = [], calls = [], revokes = [];
  class Bytes extends Uint8Array {}
  Object.defineProperty(Bytes, "fromBase64", { value: native ? (text) => {
    counts.native.push(text.length); return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } : undefined });
  const ctx = vm.createContext({ Uint8Array: Bytes, atob: (text) => { counts.legacy.push(text.length); return atob(text); },
    scheduler: scheduler ? { yield() { counts.yields++; return new Promise(setImmediate); } } : undefined,
    setTimeout(fn, ms) { if (ms === 0) { counts.timerYields++; return setImmediate(fn); } revokes.push(fn); return 0; },
    current: { name: "A" }, serviceAvailable: true, Blob,
    showToast: (...args) => toasts.push(args), fileCredentialPayload: (server) => ({ server }),
    api: async (url, opts) => { calls.push({ url, opts }); return typeof response === "function" ? response(url, opts) : response; },
    URL: { createObjectURL(blob) { blobs.push(blob); return "blob:test"; }, revokeObjectURL() {} },
    document: { body: { appendChild() {} }, createElement: () => ({ click() { counts.clicks++; }, remove() {} }) } });
  vm.runInContext(section("  async function downloadRemoteFile(", "  function promptNewFolder(") + "this.decode=decodeDownloadBase64;this.download=downloadRemoteFile;", ctx);
  return { ctx, counts, blobs, toasts, calls, revokes };
}
for (const native of [false, true]) {
  const name = native ? "native byte API" : "legacy atob fallback";
  test(`${name}: preserves all byte values and final-chunk padding at chunk boundaries`, async () => {
    for (const size of [0, 1, 2, 3, 256, RAW_CHUNK - 1, RAW_CHUNK, RAW_CHUNK + 1, RAW_CHUNK * 2 + 2]) {
      const h = harness(native), data = payload(size), encoded = data.toString("base64");
      const decoded = await h.ctx.decode(encoded);
      assert.equal(decoded.length, size); assert.equal(hash(decoded), hash(data));
      assert.equal(h.counts.yields, Math.max(0, Math.ceil(encoded.length / CHUNK) - 1));
      assert.equal(h.counts.timerYields, 0);
      assert.ok([...h.counts.native, ...h.counts.legacy].every((n) => n <= CHUNK));
      assert.equal(native ? h.counts.legacy.length : h.counts.native.length, 0);
    }
  });
  test(`${name}: accepts atob-compatible whitespace and unpadded tails`, async () => {
    for (const text of ["", " \t\r\n\f", "YQ==", "YQ", "YWI", "Y W\tJ\rj\n", "YQ= ="]) {
      const h = harness(native); assert.deepEqual([...await h.ctx.decode(text)], [...atob(text)].map((c) => c.charCodeAt(0)));
    }
    const data = payload(RAW_CHUNK + 2), encoded = data.toString("base64").replace(/.{1000}/g, "$& \t\r\n\f");
    assert.equal(hash(await harness(native).ctx.decode(encoded)), hash(data));
  });
  test(`${name}: malformed Base64 and padding in non-final chunks reject`, async () => {
    for (const text of ["A", "A===", "AA=", "====", "YQ==!", "-_==", "YQ\v==", "YQ==" + "A".repeat(CHUNK), "A".repeat(CHUNK) + "!"]) {
      await assert.rejects(harness(native).ctx.decode(text));
    }
  });
  test(`${name}: timer fallback yields between chunks when scheduler is unavailable`, async () => {
    const h = harness(native, false), data = payload(RAW_CHUNK * 2 + 1);
    assert.equal(hash(await h.ctx.decode(data.toString("base64"))), hash(data));
    assert.equal(h.counts.timerYields, 2); assert.equal(h.counts.yields, 0);
  });
  test(`${name}: yields to other tasks before the full payload is decoded`, async () => {
    const h = harness(native), promise = h.ctx.decode(payload(RAW_CHUNK * 3).toString("base64"));
    assert.equal(h.counts.native.length + h.counts.legacy.length, 1);
    let done = false; promise.then(() => { done = true; }); await new Promise(setImmediate);
    assert.equal(done, false); await promise;
    assert.equal(h.counts.native.length + h.counts.legacy.length, 3);
  });
}
test("the download action builds a byte-identical Blob and preserves literal remote paths", async () => {
  const data = payload(RAW_CHUNK + 2), h = harness(true, true, { ok: true, filename: "binary", contentBase64: data.toString("base64") });
  await h.ctx.download("/exact/file \t", "binary");
  assert.equal(h.calls[0].opts.body.path, "/exact/file \t"); assert.equal(h.calls[0].opts.body.server, "A");
  assert.equal(h.blobs.length, 1); assert.equal(hash(Buffer.from(await h.blobs[0].arrayBuffer())), hash(data));
  assert.equal(h.counts.clicks, 1); assert.equal(h.toasts.at(-1)[1], "ok"); assert.equal(h.revokes.length, 1);
});
test("empty downloads still create a zero-byte Blob", async () => {
  const h = harness(false, true, { ok: true, contentBase64: "" }); await h.ctx.download("/empty", "empty");
  assert.equal(h.blobs[0].size, 0); assert.equal(h.counts.clicks, 1); assert.equal(h.counts.legacy.length, 0);
});
test("decode failure never creates an object URL or starts a partial download", async () => {
  const h = harness(true, true, { ok: true, contentBase64: "A".repeat(CHUNK) + "!" });
  await h.ctx.download("/broken", "broken");
  assert.equal(h.blobs.length, 0); assert.equal(h.counts.clicks, 0); assert.equal(h.toasts.at(-1)[1], "error");
});
test("legacy download endpoint fallbacks still produce the same file", async () => {
  const h = harness(false, true, (url) => url.includes("?") ? { ok: true, contentBase64: "YWJj" } : { ok: false, error: "Not found" });
  await h.ctx.download("/file ", "file");
  assert.equal(h.calls.length, 3); assert.match(h.calls[1].url, /\/api\/files\/read$/);
  assert.match(h.calls[2].url, /path=%2Ffile%20$/); assert.equal(await h.blobs[0].text(), "abc");
});
test("offline or unselected downloads make no API calls", async () => {
  for (const field of ["current", "serviceAvailable"]) {
    const h = harness(true); h.ctx[field] = null; await h.ctx.download("/file", "file"); assert.equal(h.calls.length, 0);
  }
});
test("concurrent chunked decodes keep independent offsets and output buffers", async () => {
  const h = harness(true), first = payload(RAW_CHUNK * 2 + 1), second = Buffer.alloc(RAW_CHUNK + 2, 255);
  const [a, b] = await Promise.all([h.ctx.decode(first.toString("base64")), h.ctx.decode(second.toString("base64"))]);
  assert.equal(hash(a), hash(first)); assert.equal(hash(b), hash(second)); assert.notEqual(a.buffer, b.buffer);
});
