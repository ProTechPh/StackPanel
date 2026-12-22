import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyTheme, initialDark, persistTheme, THEME_KEY } from "./theme";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.style.colorScheme = "";
});

describe("initialDark", () => {
  it("defaults to light when nothing is stored", () => {
    expect(initialDark()).toBe(false);
  });

  it("is dark only for a stored dark choice", () => {
    localStorage.setItem(THEME_KEY, "dark");
    expect(initialDark()).toBe(true);
  });

  it("treats any other stored value as light", () => {
    localStorage.setItem(THEME_KEY, "light");
    expect(initialDark()).toBe(false);
  });

  it("falls back to light when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(initialDark()).toBe(false);
    vi.restoreAllMocks();
  });
});

describe("applyTheme", () => {
  it("adds the dark class and color-scheme", () => {
    applyTheme(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("removes the dark class for light", () => {
    applyTheme(true);
    applyTheme(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
  });
});

describe("persistTheme", () => {
  it("stores the explicit choice", () => {
    persistTheme(true);
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
    persistTheme(false);
    expect(localStorage.getItem(THEME_KEY)).toBe("light");
  });

  it("does not crash when storage throws", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(() => persistTheme(true)).not.toThrow();
    vi.restoreAllMocks();
  });
});
