import { describe, expect, test } from "vitest";
import { STYLES } from "../../app/javascript/styles.js";

describe("STYLES", () => {
  test("is a non-empty array", () => {
    expect(Array.isArray(STYLES)).toBe(true);
    expect(STYLES.length).toBeGreaterThan(0);
  });

  test("every entry has a unique id and non-empty label + prompt", () => {
    const ids = new Set();
    for (const s of STYLES) {
      expect(typeof s.id).toBe("string");
      expect(s.id.length).toBeGreaterThan(0);
      expect(ids.has(s.id)).toBe(false);
      ids.add(s.id);
      expect(s.label.trim().length).toBeGreaterThan(0);
      expect(s.prompt.trim().length).toBeGreaterThan(0);
    }
  });

  test("defaults, when present, stay within the model's ranges", () => {
    for (const s of STYLES) {
      const d = s.defaults ?? {};
      if (d.steps !== undefined) expect(d.steps).toBeGreaterThanOrEqual(1);
      if (d.steps !== undefined) expect(d.steps).toBeLessThanOrEqual(8);
      if (d.feedback !== undefined) expect(d.feedback).toBeGreaterThanOrEqual(0);
      if (d.feedback !== undefined) expect(d.feedback).toBeLessThanOrEqual(1);
      if (d.scheduleMu !== undefined) expect(d.scheduleMu).toBeGreaterThanOrEqual(0.3);
      if (d.scheduleMu !== undefined) expect(d.scheduleMu).toBeLessThanOrEqual(2.5);
    }
  });
});
