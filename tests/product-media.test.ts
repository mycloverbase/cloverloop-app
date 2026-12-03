import { describe, expect, it } from "vitest";
import { parseProductVideoUrl } from "@/lib/storefront/product-media";

describe("product video URL validation", () => {
  it.each([
    ["https://www.youtube.com/watch?v=abcdefghijk", "youtube"],
    ["https://youtu.be/abcdefghijk", "youtube"],
    ["https://www.youtube.com/shorts/abcdefghijk", "youtube"],
    ["https://www.youtube-nocookie.com/embed/abcdefghijk", "youtube"],
    ["https://www.instagram.com/reel/AbC_123-xYz/", "instagram"],
    ["https://www.instagram.com/p/AbC_123-xYz/?utm_source=share", "instagram"],
  ])("normalizes supported video URL %s", (url, provider) => {
    const result = parseProductVideoUrl(url);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.provider).toBe(provider);
      expect(result.value.videoId).toBe(provider === "youtube" ? "abcdefghijk" : "AbC_123-xYz");
      expect(result.value.originalUrl).toMatch(/^https:\/\//);
    }
  });

  it.each([
    "https://vimeo.com/123456",
    "javascript:alert(1)",
    "https://www.youtube.com/watch?v=short",
    "https://www.instagram.com/accounts/login/",
    "http://www.youtube.com/watch?v=abcdefghijk",
  ])("rejects unsupported or malformed URL %s", (url) => {
    expect(parseProductVideoUrl(url).ok).toBe(false);
  });
});
