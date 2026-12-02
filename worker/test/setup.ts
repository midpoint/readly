import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach } from "vitest";
import { clearResponseCache } from "../src/lib/cache";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// 缓存是模块级单例;每个用例前清空,避免相互污染(stats/unread-count 测试共享 120s TTL)
beforeEach(() => {
  clearResponseCache();
});