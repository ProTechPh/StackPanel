import { describe, expect, it } from "vitest";
import { fmtBytes, fmtDate, fmtUptime, statusTone } from "./ui";

describe("fmtBytes", () => {
  it("handles zero, negative and non-finite values", () => {
    expect(fmtBytes(0)).toBe("0 B");
    expect(fmtBytes(-5)).toBe("0 B");
    expect(fmtBytes(Number.NaN)).toBe("0 B");
  });

  it("uses 1024-based units", () => {
    expect(fmtBytes(512)).toBe("512 B");
    expect(fmtBytes(1024)).toBe("1.0 KB");
    expect(fmtBytes(1024 ** 2)).toBe("1.0 MB");
    expect(fmtBytes(1024 ** 3)).toBe("1.0 GB");
  });
});

describe("fmtUptime", () => {
  it("returns a dash for zero", () => {
    expect(fmtUptime(0)).toBe("—");
  });

  it("formats hours and minutes", () => {
    expect(fmtUptime(3 * 3600 + 25 * 60)).toBe("3h 25m");
  });

  it("formats days and hours", () => {
    expect(fmtUptime(2 * 86400 + 5 * 3600)).toBe("2d 5h");
  });
});

describe("fmtDate", () => {
  it("returns a dash for empty input", () => {
    expect(fmtDate()).toBe("—");
    expect(fmtDate("")).toBe("—");
  });

  it("passes through unparseable input", () => {
    expect(fmtDate("not-a-date")).toBe("not-a-date");
  });

  it("formats a valid date", () => {
    expect(fmtDate("2026-12-22T10:30:00Z")).not.toBe("2026-12-22T10:30:00Z");
  });
});

describe("statusTone", () => {
  it("maps known statuses", () => {
    expect(statusTone("online")).toBe("green");
    expect(statusTone("PENDING")).toBe("amber");
    expect(statusTone("failed")).toBe("red");
    expect(statusTone("whatever")).toBe("slate");
    expect(statusTone("")).toBe("slate");
  });
});
