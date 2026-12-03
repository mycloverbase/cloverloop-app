export type ProductVideoProvider = "youtube" | "instagram";

export type ProductVideoMedia = {
  type: "video";
  provider: ProductVideoProvider;
  videoId: string;
  originalUrl: string;
  position: number;
};

export type ProductImageMedia = {
  type: "image";
  path: string;
  url: string;
  position: number;
};

export type ProductMedia = ProductImageMedia | ProductVideoMedia;

export type ProductVideoUrlResult =
  | { ok: true; value: Omit<ProductVideoMedia, "position"> }
  | { ok: false; message: string };

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const INSTAGRAM_SHORTCODE = /^[A-Za-z0-9_-]{5,15}$/;

export function parseProductVideoUrl(input: string): ProductVideoUrlResult {
  const raw = input.trim();
  if (!raw) {
    return { ok: false, message: "Enter a YouTube or Instagram video URL." };
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, message: "Enter a valid YouTube or Instagram video URL." };
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return { ok: false, message: "Use a public HTTPS YouTube or Instagram video URL." };
  }

  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  if (host === "youtu.be" && segments.length === 1 && YOUTUBE_ID.test(segments[0])) {
    return {
      ok: true,
      value: {
        type: "video",
        provider: "youtube",
        videoId: segments[0],
        originalUrl: `https://www.youtube.com/watch?v=${segments[0]}`,
      },
    };
  }
  if (host === "www.youtube.com" && segments[0] === "watch") {
    const videoId = url.searchParams.get("v") ?? "";
    if (segments.length === 1 && YOUTUBE_ID.test(videoId)) {
      return {
        ok: true,
        value: {
          type: "video",
          provider: "youtube",
          videoId,
          originalUrl: `https://www.youtube.com/watch?v=${videoId}`,
        },
      };
    }
  }
  if (
    (host === "www.youtube.com" && segments[0] === "shorts" ||
      host === "www.youtube-nocookie.com" && segments[0] === "embed") &&
    segments.length === 2 &&
    YOUTUBE_ID.test(segments[1])
  ) {
    const videoId = segments[1];
    return {
      ok: true,
      value: {
        type: "video",
        provider: "youtube",
        videoId,
        originalUrl: `https://www.youtube.com/watch?v=${videoId}`,
      },
    };
  }
  if ((host === "www.instagram.com" || host === "instagram.com") && segments.length === 2) {
    const route = segments[0];
    const videoId = segments[1];
    if (
      (route === "p" || route === "reel" || route === "reels") &&
      INSTAGRAM_SHORTCODE.test(videoId)
    ) {
      const normalizedRoute = route === "p" ? "p" : "reel";
      return {
        ok: true,
        value: {
          type: "video",
          provider: "instagram",
          videoId,
          originalUrl: `https://www.instagram.com/${normalizedRoute}/${videoId}/`,
        },
      };
    }
  }

  return {
    ok: false,
    message: "Use a supported YouTube video, Short, or public Instagram Reel or video post URL.",
  };
}
