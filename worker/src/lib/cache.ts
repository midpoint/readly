// 响应短 TTL 缓存:本应用为单用户部署(AUTH_TOKEN / greader_auth 均单账号),
// 缓存 key 无需按用户区分,仅需区分接口路径与影响结果的 query。
const store = new Map<string, { expires: number; value: unknown }>();

export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && hit.expires > Date.now()) return hit.value as T;
  const value = await fn();
  // 先写入再检查:fn 抛错时不缓存;过期条目惰性清除,避免无限增长
  store.set(key, { expires: Date.now() + ttlMs, value });
  if (store.size > 256) {
    const now = Date.now();
    for (const [k, v] of store) if (v.expires <= now) store.delete(k);
  }
  return value;
}

export function clearResponseCache(): void {
  store.clear();
}