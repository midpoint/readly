import { describe, expect, it, vi } from "vitest";
import { cached, clearResponseCache } from "../src/lib/cache";

describe("cached", () => {
  it("TTL 内 fn 只执行一次,清缓存后重新执行", async () => {
    clearResponseCache();
    const fn = vi.fn(async () => 42);

    expect(await cached("k", 120_000, fn)).toBe(42);
    expect(await cached("k", 120_000, fn)).toBe(42);
    expect(fn).toHaveBeenCalledTimes(1);

    clearResponseCache();
    expect(await cached("k", 120_000, fn)).toBe(42);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("不同 key 互不影响", async () => {
    clearResponseCache();
    const a = vi.fn(async () => "a");
    const b = vi.fn(async () => "b");
    await cached("x", 120_000, a);
    await cached("y", 120_000, b);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("fn 抛错时不缓存,下次重试", async () => {
    clearResponseCache();
    const fn = vi.fn(async () => {
      throw new Error("boom");
    });
    await expect(cached("e", 120_000, fn)).rejects.toThrow("boom");
    await expect(cached("e", 120_000, fn)).rejects.toThrow("boom");
    expect(fn).toHaveBeenCalledTimes(2);
  });
});