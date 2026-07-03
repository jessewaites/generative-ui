import { describe, expect, test, vi } from "vitest";

const { mockFalConfig, mockFalConnect } = vi.hoisted(() => ({
  mockFalConfig: vi.fn(),
  mockFalConnect: vi.fn(() => ({ send: vi.fn(), close: vi.fn() })),
}));

vi.mock("@fal-ai/client", () => ({
  fal: {
    config: mockFalConfig,
    realtime: { connect: mockFalConnect },
  },
}));

import { imageToDataUri, createFalClient } from "../../app/javascript/fal_client.js";

// JPEG magic bytes FF D8 FF E0 — this is exactly the form fal's realtime WS
// returns in result.images[0].content (raw bytes, not a base64 string).
const JPEG_BYTES = [255, 216, 255, 224, 0, 16];
const JPEG_BASE64 = "/9j/4AAQ"; // btoa of the bytes above

describe("imageToDataUri", () => {
  test("returns null for missing or empty images", () => {
    expect(imageToDataUri(null)).toBe(null);
    expect(imageToDataUri(undefined)).toBe(null);
    expect(imageToDataUri({})).toBe(null);
  });

  test("passes through a hosted url", () => {
    expect(imageToDataUri({ url: "https://cdn.fal.ai/x.jpg" })).toBe(
      "https://cdn.fal.ai/x.jpg"
    );
  });

  test("base64-encodes a raw number[] content", () => {
    expect(imageToDataUri({ content: JPEG_BYTES, content_type: "image/jpeg" })).toBe(
      `data:image/jpeg;base64,${JPEG_BASE64}`
    );
  });

  test("base64-encodes a Uint8Array content", () => {
    expect(
      imageToDataUri({ content: new Uint8Array(JPEG_BYTES), content_type: "image/jpeg" })
    ).toBe(`data:image/jpeg;base64,${JPEG_BASE64}`);
  });

  test("defaults content_type to image/jpeg", () => {
    expect(imageToDataUri({ content: JPEG_BYTES })).toBe(
      `data:image/jpeg;base64,${JPEG_BASE64}`
    );
  });

  test("passes through an already-base64 string content", () => {
    expect(imageToDataUri({ content: JPEG_BASE64, content_type: "image/jpeg" })).toBe(
      `data:image/jpeg;base64,${JPEG_BASE64}`
    );
  });
});

describe("createFalClient", () => {
  test("forwards config to fal.config when provided", () => {
    mockFalConfig.mockClear();
    createFalClient({ onResult() {}, onError() {}, config: { proxyUrl: "/fal/proxy" } });
    expect(mockFalConfig).toHaveBeenCalledWith({ proxyUrl: "/fal/proxy" });
  });

  test("does not call fal.config when no config is provided", () => {
    mockFalConfig.mockClear();
    createFalClient({ onResult() {}, onError() {} });
    expect(mockFalConfig).not.toHaveBeenCalled();
  });
});
