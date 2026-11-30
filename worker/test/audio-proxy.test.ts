import { env, fetchMock, SELF } from "cloudflare:test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apiFetch } from "./helpers";
import { audioSigningSecret, signAudio } from "../src/lib/audio-signature";

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterAll(() => fetchMock.deactivate());

beforeEach(async () => {
  fetchMock.assertNoPendingInterceptors();
  await env.DB.exec("DELETE FROM article_states; DELETE FROM articles; DELETE FROM feeds; DELETE FROM categories; DELETE FROM settings;");
});

interface SeedOptions {
  audioUrl?: string | null;
  proxy?: boolean;
}

async function seed(opts: SeedOptions = {}): Promise<{ feedId: number; id: number }> {
  const feed = await env.DB.prepare("INSERT INTO feeds (url, title, audio_proxy) VALUES (?, '播客源', ?)")
    .bind(`https://pod.example.com/${crypto.randomUUID()}`, opts.proxy === false ? 0 : 1)
    .run();
  const feedId = Number(feed.meta.last_row_id);
  const audioUrl = opts.audioUrl === undefined ? "https://cdn.example.com/e1.mp3" : opts.audioUrl;
  const art = await env.DB.prepare(
    "INSERT INTO articles (feed_id, guid, title, published_at, audio_url, audio_type) VALUES (?, 'e1', '单集', '2025-10-12T08:00:00.000Z', ?, 'audio/mpeg')"
  )
    .bind(feedId, audioUrl)
    .run();
  return { feedId, id: Number(art.meta.last_row_id) };
}

async function signedPath(id: number, expiresInSec = 3600): Promise<string> {
  const expires = Math.floor(Date.now() / 1000) + expiresInSec;
  const signature = await signAudio(audioSigningSecret(env.AUTH_TOKEN), id, expires);
  return `/api/articles/${id}/audio?expires=${expires}&signature=${signature}`;
}

function media(path: string, opts: { method?: string } = {}): Promise<Response> {
  // <audio> 无法附加 Bearer:媒体端点靠签名放行,这里刻意不带 Authorization
  return SELF.fetch(`http://example.com${path}`, { method: opts.method ?? "GET" });
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

describe("GET /api/articles/:id/audio-url", () => {
  it("需 Bearer;不存在/无音频/未启用代理分别报 404/404/409", async () => {
    const noAuth = await SELF.fetch("http://example.com/api/articles/1/audio-url");
    expect(noAuth.status).toBe(401);

    expect((await apiFetch("/api/articles/999/audio-url")).status).toBe(404);

    const silent = await seed({ audioUrl: null });
    const noAudio = await apiFetch(`/api/articles/${silent.id}/audio-url`);
    expect(noAudio.status).toBe(404);
    expect(await errorCode(noAudio)).toBe("no_audio");

    const plain = await seed({ proxy: false });
    const disabled = await apiFetch(`/api/articles/${plain.id}/audio-url`);
    expect(disabled.status).toBe(409);
    expect(await errorCode(disabled)).toBe("proxy_disabled");
  });

  it("启用代理时签发短时地址,且该地址可流式取回音频", async () => {
    const { id } = await seed();
    const res = await apiFetch(`/api/articles/${id}/audio-url`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; expiresAt: string };
    expect(body.url).toMatch(new RegExp(`^/api/articles/${id}/audio\\?expires=\\d+&signature=[0-9a-f]{64}$`));
    const ttl = new Date(body.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(5 * 3600 * 1000);

    fetchMock
      .get("https://cdn.example.com")
      .intercept({ path: "/e1.mp3" })
      .reply(200, "ID3-audio", { headers: { "Content-Type": "audio/mpeg", "Content-Length": "9", "Accept-Ranges": "bytes" } });

    const audio = await media(body.url);
    expect(audio.status).toBe(200);
    expect(audio.headers.get("Content-Type")).toBe("audio/mpeg");
    expect(audio.headers.get("Content-Length")).toBe("9");
    expect(audio.headers.get("Cache-Control")).toBe("private, no-store");
    expect(audio.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await audio.text()).toBe("ID3-audio");
  });
});

describe("GET /api/articles/:id/audio 签名校验", () => {
  it("缺失/格式非法/伪造/过期/跨文章签名一律 401,且不发出上游请求", async () => {
    const { id } = await seed();

    const missing = await media(`/api/articles/${id}/audio`);
    expect(missing.status).toBe(401);
    expect(await errorCode(missing)).toBe("invalid_signature");

    const malformed = await media(`/api/articles/${id}/audio?expires=${Math.floor(Date.now() / 1000) + 60}&signature=abc`);
    expect(malformed.status).toBe(401);

    const forged = await media(`/api/articles/${id}/audio?expires=${Math.floor(Date.now() / 1000) + 60}&signature=${"0".repeat(64)}`);
    expect(forged.status).toBe(401);

    const expired = await media(await signedPath(id, -10));
    expect(expired.status).toBe(401);

    // 其他文章的合法签名挪用到本文章 ID:签名绑定 ID,必须拒绝
    const other = await seed();
    const expires = Math.floor(Date.now() / 1000) + 60;
    const foreignSig = await signAudio(audioSigningSecret(env.AUTH_TOKEN), other.id, expires);
    const cross = await media(`/api/articles/${id}/audio?expires=${expires}&signature=${foreignSig}`);
    expect(cross.status).toBe(401);
    expect(fetchMock.pendingInterceptors()).toHaveLength(0);
  });

  it("签名有效但源未启用代理 → 403;文章无音频 → 404", async () => {
    const plain = await seed({ proxy: false });
    const disabled = await media(await signedPath(plain.id));
    expect(disabled.status).toBe(403);
    expect(await errorCode(disabled)).toBe("proxy_disabled");

    const silent = await seed({ audioUrl: null });
    const noAudio = await media(await signedPath(silent.id));
    expect(noAudio.status).toBe(404);
    expect(await errorCode(noAudio)).toBe("no_audio");
  });
});

describe("音频代理转发", () => {
  it("Range 请求透传 206 与 Content-Range;HEAD 无响应体", async () => {
    const { id } = await seed();
    fetchMock
      .get("https://cdn.example.com")
      .intercept({ path: "/e1.mp3", method: "GET" })
      .reply(206, "abc", {
        headers: {
          "Content-Type": "audio/mpeg",
          "Content-Range": "bytes 0-2/100",
          "Content-Length": "3",
          "Accept-Ranges": "bytes",
        },
      });
    const res = await media(await signedPath(id), { method: "GET" });
    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Range")).toBe("bytes 0-2/100");
    expect(await res.text()).toBe("abc");

    fetchMock
      .get("https://cdn.example.com")
      .intercept({ path: "/e1.mp3", method: "HEAD" })
      .reply(200, "", { headers: { "Content-Type": "audio/mpeg", "Content-Length": "100" } });
    const head = await media(await signedPath(id), { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Length")).toBe("100");
    expect(await head.text()).toBe("");
  });

  it("上游 416 原样透传;上游 5xx 归为 502", async () => {
    const { id } = await seed();
    fetchMock
      .get("https://cdn.example.com")
      .intercept({ path: "/e1.mp3" })
      .reply(416, "", { headers: { "Content-Range": "bytes */100" } });
    const res = await media(await signedPath(id));
    expect(res.status).toBe(416);
    expect(res.headers.get("Content-Range")).toBe("bytes */100");

    fetchMock.get("https://cdn.example.com").intercept({ path: "/e1.mp3" }).reply(500, "boom", { headers: { "Content-Type": "text/plain" } });
    const bad = await media(await signedPath(id));
    expect(bad.status).toBe(502);
    expect(await errorCode(bad)).toBe("audio_fetch_failed");
  });

  it("上游返回 HTML 时拒绝为 502,不冒充音频", async () => {
    const { id } = await seed();
    fetchMock
      .get("https://cdn.example.com")
      .intercept({ path: "/e1.mp3" })
      .reply(200, "<html>login</html>", { headers: { "Content-Type": "text/html; charset=utf-8" } });
    const res = await media(await signedPath(id));
    expect(res.status).toBe(502);
    expect(await errorCode(res)).toBe("invalid_audio_content");
  });

  it("初始地址为内网时 SSRF 拦截,不发网络请求", async () => {
    const { id } = await seed({ audioUrl: "http://127.0.0.1/e1.mp3" });
    const res = await media(await signedPath(id));
    expect(res.status).toBe(502);
    expect(await errorCode(res)).toBe("audio_fetch_failed");
    expect(fetchMock.pendingInterceptors()).toHaveLength(0);
  });

  it("重定向到内网地址被拦截", async () => {
    const { id } = await seed();
    fetchMock
      .get("https://cdn.example.com")
      .intercept({ path: "/e1.mp3" })
      .reply(302, "", { headers: { Location: "http://169.254.169.254/latest/meta-data" } });
    const res = await media(await signedPath(id));
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe("不允许访问内网地址");
  });

  it("重定向到公网地址可继续取流", async () => {
    const { id } = await seed();
    fetchMock
      .get("https://cdn.example.com")
      .intercept({ path: "/e1.mp3" })
      .reply(302, "", { headers: { Location: "https://media.example.net/e1.mp3" } });
    fetchMock
      .get("https://media.example.net")
      .intercept({ path: "/e1.mp3" })
      .reply(200, "audio-bytes", { headers: { "Content-Type": "audio/mpeg" } });
    const res = await media(await signedPath(id));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("audio-bytes");
  });
});
