import { describe, expect, it } from "vitest";
import { formatDuration } from "@/modules/time";

describe("formatDuration", () => {
  it("按 h:mm:ss / m:ss 输出", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(5)).toBe("0:05");
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(10 * 60)).toBe("10:00");
    expect(formatDuration(3723)).toBe("1:02:03");
  });

  it("非整数四舍五入;非法/负数返回空串", () => {
    expect(formatDuration(59.6)).toBe("1:00");
    expect(formatDuration(-1)).toBe("");
    expect(formatDuration(Number.NaN)).toBe("");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("");
    expect(formatDuration(null)).toBe("");
    expect(formatDuration(undefined)).toBe("");
  });
});
