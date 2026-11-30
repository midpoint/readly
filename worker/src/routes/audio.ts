import { Hono } from "hono";
import type { Env } from "../env";
import { fail, ok } from "../respond";
import { audioSigningSecret, signAudio, verifyAudioSignature } from "../lib/audio-signature";
import { fetchAudio } from "../lib/audio-proxy";

const audio = new Hono<{ Bindings: Env }>();

const SIGNED_TTL_SEC = 6 * 3600;
const PASS_HEADERS = [
  "Content-Type",
  "Content-Range",
  "Accept-Ranges",
  "ETag",
  "Last-Modified",
] as const;

interface AudioRow {
  audio_url: string | null;
  audio_proxy: number;
}

async function loadAudioRow(db: D1Database, id: number): Promise<AudioRow | null> {
  return db
    .prepare(
      `SELECT a.audio_url, f.audio_proxy
       FROM articles a JOIN feeds f ON f.id = a.feed_id
       WHERE a.id = ?`
    )
    .bind(id)
    .first<AudioRow>();
}

// 需正常 Bearer 鉴权:客户端在启用代理时请求短时播放地址。
audio.get("/articles/:id/audio-url", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return fail(c, 400, "invalid_id", "文章 ID 非法");
  const row = await loadAudioRow(c.env.DB, id);
  if (!row) return fail(c, 404, "not_found", "文章不存在");
  if (!row.audio_url) return fail(c, 404, "no_audio", "该文章没有音频");
  if (row.audio_proxy !== 1) return fail(c, 409, "proxy_disabled", "该订阅源未启用音频代理");

  const expires = Math.floor(Date.now() / 1000) + SIGNED_TTL_SEC;
  const signature = await signAudio(audioSigningSecret(c.env.AUTH_TOKEN), id, expires);
  return ok(c, {
    url: `/api/articles/${id}/audio?expires=${expires}&signature=${signature}`,
    expiresAt: new Date(expires * 1000).toISOString(),
  });
});

// 媒体端点:由 HMAC 签名保护(见 auth.ts 精确放行),<audio> 无需 Bearer。
audio.on(["GET", "HEAD"], "/articles/:id/audio", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return fail(c, 400, "invalid_id", "文章 ID 非法");

  const expires = Number(c.req.query("expires"));
  const signature = c.req.query("signature") ?? "";
  if (!Number.isSafeInteger(expires) || expires <= 0) return fail(c, 401, "invalid_signature", "签名无效");
  const valid = await verifyAudioSignature(audioSigningSecret(c.env.AUTH_TOKEN), id, expires, signature);
  if (!valid) return fail(c, 401, "invalid_signature", "签名无效或已过期");

  const row = await loadAudioRow(c.env.DB, id);
  if (!row) return fail(c, 404, "not_found", "文章不存在");
  if (!row.audio_url) return fail(c, 404, "no_audio", "该文章没有音频");
  if (row.audio_proxy !== 1) return fail(c, 403, "proxy_disabled", "该订阅源未启用音频代理");

  const method = c.req.method === "HEAD" ? "HEAD" : "GET";
  let upstream: Response;
  try {
    upstream = await fetchAudio(row.audio_url, {
      method,
      range: c.req.header("Range") ?? undefined,
    });
  } catch (e) {
    return fail(c, 502, "audio_fetch_failed", e instanceof Error ? e.message : "音频抓取失败");
  }

  const ctype = (upstream.headers.get("Content-Type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (ctype === "text/html" || ctype === "application/xhtml+xml") {
    try {
      await upstream.body?.cancel();
    } catch {
      // 忽略
    }
    return fail(c, 502, "invalid_audio_content", "音频源返回了网页内容");
  }

  const headers = new Headers();
  for (const name of PASS_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  // 有内容编码时 Content-Length 是压缩前长度,转发会与实际流不符
  const encoding = upstream.headers.get("Content-Encoding");
  if (!encoding) {
    const length = upstream.headers.get("Content-Length");
    if (length) headers.set("Content-Length", length);
  }
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");

  if (upstream.status === 416) {
    try {
      await upstream.body?.cancel();
    } catch {
      // 忽略
    }
    return new Response(null, { status: 416, headers });
  }
  if (upstream.status < 200 || upstream.status >= 300) {
    try {
      await upstream.body?.cancel();
    } catch {
      // 忽略
    }
    return fail(c, 502, "audio_fetch_failed", `音频源返回 HTTP ${upstream.status}`);
  }

  return new Response(method === "HEAD" ? null : upstream.body, { status: upstream.status, headers });
});

export default audio;
