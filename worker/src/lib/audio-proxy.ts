import { DEFAULT_UA } from "./http";
import { assertSafeUrl } from "./ssrf";

const MAX_REDIRECTS = 5;
const HEADER_TIMEOUT_MS = 20_000;

export interface FetchAudioOptions {
  method?: "GET" | "HEAD";
  range?: string;
  fetchFn?: typeof globalThis.fetch;
}

/**
 * 流式抓取音频。与 `fetchText` 不同:不缓冲响应体、不施加整体大小限制,
 * 只对「连接并收到响应头」阶段计时,收到头后即清除计时器,避免中断长音频流。
 * 初始地址与每次重定向都会做 SSRF 校验。
 */
export async function fetchAudio(initialUrl: string, opts: FetchAudioOptions = {}): Promise<Response> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const method = opts.method ?? "GET";
  let current = assertSafeUrl(initialUrl).toString();

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const headers: Record<string, string> = {
      "User-Agent": DEFAULT_UA,
      Accept: "audio/*, application/ogg, application/octet-stream, */*;q=0.1",
    };
    if (opts.range) headers.Range = opts.range;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetchFn(current, { method, headers, redirect: "manual", signal: controller.signal });
    } catch (e) {
      clearTimeout(timer);
      const name = (e as { name?: string } | null)?.name;
      if (name === "AbortError" || name === "TimeoutError") throw new Error("音频请求超时");
      throw new Error("音频网络请求失败");
    }
    clearTimeout(timer);

    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const location = res.headers.get("Location");
      try {
        await res.body?.cancel();
      } catch {
        // 忽略取消异常
      }
      if (!location) throw new Error("重定向缺少目标地址");
      if (hop === MAX_REDIRECTS) throw new Error("重定向次数过多");
      let next: string;
      try {
        next = new URL(location, current).toString();
      } catch {
        throw new Error("重定向目标地址无效");
      }
      assertSafeUrl(next);
      current = next;
      continue;
    }
    return res;
  }
  throw new Error("重定向次数过多");
}
